import { encodeWav, presetState, rhythmPattern, trackTiming } from './modules/synth.js';
import { Transport, decodeClip, startMicrophone } from './modules/audio.js';
import { drawSignal, waveformOverview } from './modules/plot.js';
import { mountControls, showRhythm } from './modules/controls.js';

const byId = id => document.getElementById(id);
const plot = byId('plot');
const transport = new Transport();
const records = { mix: null, clip: null };
const offsets = { mix: 0, clip: 0 };
let config;
let state;
let syncControls;
let view = 'mix';
let plotMode = 'wave';
let playing = null;
let playRequest = 0;
let renderVersion = 0;
let renderTimer;
let recorder;
let captureKind;
let modified = false;
let worker;

const pending = new Map();
let requestId = 0;

function startWorker() {
  worker = new Worker(new URL('./modules/worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) request?.reject(new Error(data.error));
    else request?.resolve(data);
  };
  worker.onerror = () => {
    for (const job of pending.values()) job.reject(new Error('The audio worker could not run.'));
    pending.clear();
  };
}

function analyze(type, data) {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...data, id, type });
  });
}

function status(id, message, error = false) {
  const node = byId(id);
  node.textContent = message;
  node.dataset.error = String(error);
}

function loadTheme() {
  const key = 'sideband-theme';
  const button = byId('theme');
  let mode = 'light';
  try { mode = localStorage.getItem(key) === 'dark' ? 'dark' : 'light'; } catch {}
  const display = () => {
    document.documentElement.dataset.theme = mode;
    button.textContent = mode === 'dark' ? 'Light mode' : 'Dark mode';
  };
  button.addEventListener('click', () => {
    mode = mode === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(key, mode); } catch {}
    display();
    redraw();
  });
  display();
}

const activePreset = () => config.presets.find(preset => preset.id === state.presetId);
const secs = value => value.toFixed(2) + ' s';
const dB = value => value ? (20 * Math.log10(value)).toFixed(1) + ' dBFS' : 'Silence';

function addOverview(data) {
  return { ...data, overview: waveformOverview(data.samples), cursor: data.window.startSeconds };
}

function redraw() {
  const playhead = playing === view ? transport.position() : null;
  drawSignal(plot, records[view], plotMode, playhead, config?.analysis.scopeSeconds ?? 0.14, byId('show-fit').checked);
}

function playButtons() {
  const active = playing === 'mix';
  byId('play-mix').dataset.playing = String(active);
  byId('play-mix-label').textContent = active ? 'Pause mix' : 'Play mix';
  byId('play-mix').disabled = !records.mix || captureKind === 'mic';
  byId('play-clip').textContent = playing === 'clip' ? 'Pause clip' : 'Play clip';
  byId('play-clip').hidden = view !== 'clip' || !records.clip;
  byId('play-clip').disabled = Boolean(captureKind);
}

function drawEquation(record) {
  const node = byId('equation');
  node.replaceChildren();
  const components = record?.window.components ?? [];
  if (!components.length) {
    node.textContent = record ? 'No strong tones in this window.' : '—';
    return;
  }
  const prefix = document.createElement('span');
  prefix.textContent = 'x(t) ≈';
  node.append(prefix);
  for (const [i, term] of components.entries()) {
    const atom = document.createElement('span');
    const phase = (term.phase < 0 ? ' − ' : ' + ') + Math.abs(term.phase).toFixed(2);
    atom.textContent = (i ? '+ ' : '') + term.amplitude.toFixed(3)
      + ' cos(2π·' + term.hz.toFixed(1) + 't' + phase + ')';
    node.append(atom);
  }
}

function showMeasurements(record) {
  const tempo = byId('tempo-value');
  tempo.replaceChildren();
  byId('tempo-label').textContent = view === 'mix' ? 'Tempo' : 'Tempo estimates';
  if (view === 'mix') tempo.textContent = state ? state.settings.bpm + ' BPM' : '—';
  else if (record?.tempos.length) {
    for (const { bpm } of record.tempos) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-button';
      button.textContent = bpm + ' BPM';
      button.title = 'Use ' + bpm + ' BPM in the studio';
      button.addEventListener('click', () => changeSetting('bpm', bpm));
      tempo.append(button, document.createTextNode(' '));
    }
  } else tempo.textContent = 'Unclear';
  const strongest = record?.window.components[0];
  byId('tone-value').textContent = strongest ? strongest.hz.toFixed(1) + ' Hz' : '—';
  byId('peak-value').textContent = record ? dB(record.stats.peak) : '—';
  byId('model-label').textContent = record ? secs(record.window.startSeconds) : 'Selected window';
  drawEquation(record);
}

function showSignal() {
  const record = records[view];
  byId('view-mix').setAttribute('aria-pressed', String(view === 'mix'));
  byId('view-clip').setAttribute('aria-pressed', String(view === 'clip'));
  byId('view-clip').disabled = !records.clip;
  byId('signal-source').textContent = record
    ? (view === 'mix' ? 'Studio mix' : record.name) + ' · ' + secs(record.samples.length / record.sampleRate)
    : 'Studio mix';
  const cursor = byId('window-start');
  cursor.disabled = !record;
  cursor.max = record ? Math.max(0, record.samples.length / record.sampleRate - record.window.seconds) : 0;
  cursor.value = record?.cursor ?? 0;
  byId('window-time').textContent = secs(Number(cursor.value));
  showMeasurements(record);

  const suggestion = view === 'clip' && config.presets.find(item => item.id === record?.suggestion);
  byId('suggestion').hidden = !suggestion;
  if (suggestion) byId('suggestion-name').textContent = suggestion.name;
  playButtons();
  redraw();
}

function showMixer() {
  syncControls(state);
  const timing = trackTiming(state.settings, config.audio.sampleRate);
  byId('active-preset').textContent = activePreset().name + (modified ? ' · Edited' : '');
  byId('mix-length').textContent = secs(timing.seconds);
  byId('cycle-info').textContent = secs(timing.cycleFrames / config.audio.sampleRate) + ' per cycle';
  const hits = config.layers.filter(layer => layer.kind === 'hits');
  showRhythm(byId('pulse-map'), hits.map(layer => ({
    layer, events: rhythmPattern(layer, state, config), muted: state.muted[layer.id] || !state.levels[layer.id]
  })));
}

function playRecord(key, position = 0, selectView = true) {
  const record = records[key];
  if (!record) return;
  const duration = record.samples.length / record.sampleRate;
  playing = key;
  if (selectView) view = key;
  transport.play(record, {
    loop: key === 'mix' && byId('loop').checked,
    offset: position % duration,
    onEnd: () => {
      offsets[key] = 0;
      playing = null;
      playButtons();
      redraw();
    }
  });
  showSignal();
}

function stopAudio(remember = true) {
  playRequest++;
  if (playing) offsets[playing] = remember ? transport.position() : 0;
  playing = null;
  transport.stop();
  playButtons();
  redraw();
}

async function togglePlay(key) {
  if (playing === key) {
    stopAudio();
    return;
  }
  if (!records[key]) return;
  stopAudio();
  const request = playRequest;
  try {
    await transport.unlock();
    if (request === playRequest) playRecord(key, offsets[key]);
  } catch (error) {
    status(key === 'mix' ? 'studio-status' : 'clip-status', error.message, true);
  }
}

function queueRender(immediate = false) {
  const revision = ++renderVersion;
  clearTimeout(renderTimer);
  byId('download').disabled = true;
  renderTimer = setTimeout(async () => {
    status('studio-status', 'Rendering mix…');
    try {
      const result = await analyze('render', { config, state });
      if (revision !== renderVersion) return;
      const position = playing === 'mix' ? transport.position() : null;
      records.mix = addOverview(result);
      if (position !== null) playRecord('mix', position, false);
      showSignal();
      status('studio-status', '');
      byId('download').disabled = false;
    } catch (error) {
      if (revision === renderVersion) status('studio-status', error.message, true);
    }
  }, immediate ? 0 : 110);
}

function updateMixer() {
  modified = true;
  showMixer();
  queueRender();
}

function selectPreset(id) {
  state = presetState(config, config.presets.find(item => item.id === id));
  modified = false;
  showMixer();
  queueRender(true);
}

function changeSetting(id, value) {
  const definition = config.controls.find(field => field.id === id);
  state.settings[id] = Math.max(definition.min, Math.min(definition.max, value));
  updateMixer();
}

function selectPlot(mode) {
  const labels = { wave: 'Amplitude', scope: 'Amplitude', spectrum: 'dBFS · Hz' };
  plotMode = mode;
  byId('plot-units').textContent = labels[mode];
  byId('fit-control').hidden = mode !== 'scope';
  plot.setAttribute('aria-label', mode === 'spectrum' ? 'Signal spectrum versus frequency' : 'Signal amplitude versus time');
  plot.dataset.interactive = String(mode === 'wave');
  for (const button of document.querySelectorAll('[data-plot]')) {
    button.setAttribute('aria-pressed', String(button.dataset.plot === mode));
  }
  redraw();
}

let windowRequest = 0;
async function inspectAt(seconds) {
  const record = records[view];
  if (!record) return;
  const cursor = byId('window-start');
  cursor.value = seconds;
  const frame = Math.round(Number(cursor.value) * record.sampleRate);
  const startSeconds = frame / record.sampleRate;
  const sampleCount = Math.round(0.32 * record.sampleRate);
  record.cursor = startSeconds;
  byId('window-time').textContent = secs(startSeconds);
  redraw();
  const revision = ++windowRequest;
  try {
    const { window } = await analyze('window', {
      samples: record.samples.slice(frame, frame + sampleCount),
      sampleRate: record.sampleRate,
      fromSeconds: 0
    });
    if (records[view] !== record || revision !== windowRequest) return;
    record.window = { ...window, startSeconds };
    showMeasurements(record);
    redraw();
  } catch (error) {
    status('clip-status', error.message, true);
  }
}

function captureState(kind) {
  captureKind = kind;
  byId('upload').disabled = Boolean(kind);
  byId('mic').disabled = Boolean(kind && !recorder);
  byId('mic').dataset.recording = String(Boolean(recorder));
  playButtons();
}

async function readClip(data, name) {
  status('clip-status', 'Measuring the signal…');
  const result = await analyze('analyze', { config, samples: data.samples, sampleRate: data.sampleRate });
  records.clip = addOverview({ ...data, ...result, name });
  offsets.clip = 0;
  view = 'clip';
  showSignal();
  const duration = data.samples.length / data.sampleRate;
  const clipped = data.originalSeconds - duration > 0.1;
  status('clip-status', clipped ? 'Analyzed the first ' + secs(duration) + ' of the clip.' : 'Clip analyzed locally.');
}

async function openClip(file) {
  if (!file || captureKind) return;
  stopAudio();
  captureState('upload');
  status('clip-status', 'Decoding clip…');
  try {
    const context = await transport.unlock();
    const clip = await decodeClip(file, context, config.capture, message => status('clip-status', message));
    await readClip(clip, file.name);
  } catch (error) {
    status('clip-status', error.message, true);
  } finally {
    captureState(null);
  }
}

async function recordClip() {
  if (recorder) {
    byId('mic').disabled = true;
    recorder.stop();
    return;
  }
  if (captureKind) return;
  stopAudio();
  captureState('mic');
  status('clip-status', 'Requesting microphone access…');
  let timer;
  try {
    const context = await transport.unlock();
    recorder = await startMicrophone(context, config.capture.maxSeconds);
    captureState('mic');
    byId('mic-label').textContent = 'Stop recording';
    const start = context.currentTime;
    status('clip-status', 'Recording…');
    timer = setInterval(() => {
      const elapsed = Math.min(config.capture.maxSeconds, context.currentTime - start);
      status('clip-status', 'Recording ' + elapsed.toFixed(1) + ' / ' + config.capture.maxSeconds + ' s');
    }, 500);
    const data = await recorder.result;
    clearInterval(timer);
    recorder = null;
    captureState('mic');
    byId('mic-label').textContent = 'Record mic';
    if (data.samples.length < data.sampleRate * 0.15) throw new Error('Record a little longer to inspect the signal.');
    await readClip(data, 'Microphone recording');
  } catch (error) {
    const message = error.name === 'NotAllowedError' ? 'Microphone access was denied.' : error.message;
    status('clip-status', message, true);
  } finally {
    clearInterval(timer);
    recorder = null;
    captureState(null);
    byId('mic-label').textContent = 'Record mic';
  }
}

function bindActions() {
  byId('play-mix').addEventListener('click', () => togglePlay('mix'));
  byId('play-clip').addEventListener('click', () => togglePlay('clip'));
  byId('download').addEventListener('click', () => {
    const { samples, sampleRate } = records.mix;
    const url = URL.createObjectURL(new Blob([encodeWav(samples, sampleRate)], { type: 'audio/wav' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'sideband-' + state.presetId + '.wav';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  });
  byId('reset').addEventListener('click', () => selectPreset(state.presetId));
  byId('loop').addEventListener('change', () => {
    if (playing === 'mix') playRecord('mix', transport.position(), false);
  });
  for (const key of ['mix', 'clip']) {
    byId('view-' + key).addEventListener('click', () => { view = key; showSignal(); });
  }
  for (const button of document.querySelectorAll('[data-plot]')) {
    button.addEventListener('click', () => selectPlot(button.dataset.plot));
  }
  byId('show-fit').addEventListener('change', redraw);
  byId('window-start').addEventListener('input', event => {
    const value = event.target.valueAsNumber;
    if (records[view]) records[view].cursor = value;
    byId('window-time').textContent = secs(value);
    redraw();
  });
  byId('window-start').addEventListener('change', event => inspectAt(event.target.valueAsNumber));
  plot.addEventListener('pointerup', event => {
    if (plotMode !== 'wave' || !records[view]) return;
    const proportion = (event.offsetX - 42) / (plot.clientWidth - 56);
    inspectAt(proportion * records[view].samples.length / records[view].sampleRate);
  });
  byId('upload').addEventListener('click', () => {
    transport.unlock().catch(() => {});
    byId('clip-input').click();
  });
  byId('clip-input').addEventListener('change', event => {
    const file = event.target.files[0];
    event.target.value = '';
    openClip(file);
  });
  byId('mic').addEventListener('click', recordClip);
  byId('apply-suggestion').addEventListener('click', () => {
    const id = records.clip?.suggestion;
    if (!id) return;
    stopAudio();
    view = 'mix';
    selectPreset(id);
    showSignal();
  });
}

async function main() {
  loadTheme();
  const response = await fetch(new URL('./studio.json', import.meta.url));
  if (!response.ok) throw new Error('The studio configuration could not load.');
  config = await response.json();
  startWorker();
  syncControls = mountControls(config, changeSetting, (id, level) => {
    state.levels[id] = level;
    if (level > 0) state.muted[id] = false;
    updateMixer();
  }, (id, muted) => {
    state.muted[id] = muted;
    if (!muted && !state.levels[id]) state.levels[id] = config.layerLevels.enabled;
    updateMixer();
  }, selectPreset);
  bindActions();
  status('clip-status', 'Audio or video · Up to ' + config.capture.maxSeconds + ' s analyzed locally');
  selectPlot('wave');
  selectPreset(config.presets[0].id);
  new ResizeObserver(redraw).observe(plot);
  let lastDraw = 0;
  const animate = time => {
    if (playing === view && time - lastDraw >= 32) {
      redraw();
      lastDraw = time;
    }
    requestAnimationFrame(animate);
  };
  requestAnimationFrame(animate);
}

main().catch(error => status('studio-status', error.message, true));
