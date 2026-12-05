import type {
  AudioClip, DspRequests, DspResponse, DspResults, DspTask, MixState,
  PlotMode, Recording, SettingKey, SignalRecord, SignalSource, StudioConfig
} from './modules/types.ts';
import { encodeWav, presetState, rhythmPattern, trackTiming } from './modules/synth.ts';
import { Transport, decodeClip, startMicrophone } from './modules/audio.ts';
import { drawSignal, waveformOverview } from './modules/plot.ts';
import { mountControls, showRhythm } from './modules/controls.ts';
import {
  makeSavedMix, maxSettingsBytes, parseSettings, readSavedMixes, restoreSavedMix, settingsFilename, writeSavedMixes
} from './modules/saved.ts';
import type { SavedMix } from './modules/saved.ts';

const byId = <ElementType extends HTMLElement = HTMLElement>(id: string): ElementType => {
  const element = document.getElementById(id);
  if (!element) throw new Error('Missing studio control: ' + id);
  return element as ElementType;
};
const button = (id: string) => byId<HTMLButtonElement>(id);
const input = (id: string) => byId<HTMLInputElement>(id);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const plot = byId<HTMLCanvasElement>('plot');
const transport = new Transport();
const records: Record<SignalSource, SignalRecord | null> = { mix: null, clip: null };
const offsets = { mix: 0, clip: 0 };
let config: StudioConfig;
let state: MixState;
let syncControls: (state: MixState) => void;
let view: SignalSource = 'mix';
let plotMode: PlotMode = 'wave';
let playing: SignalSource | null = null;
let playRequest = 0;
let renderVersion = 0;
let renderTimer: ReturnType<typeof setTimeout> | undefined;
let rendering = false;
let renderNext: { revision: number; requestedPlay: number | null } | null = null;
let recorder: Recording | null = null;
let captureKind: 'upload' | 'mic' | null = null;
let modified = false;
let savedTitle: string | null = null;
let savedMixes: SavedMix[] = [];
let saveDraft: SavedMix | null = null;
let worker: Worker;

interface PendingRequest {
  type: DspTask;
  resolve: (response: DspResults[DspTask]) => void;
  reject: (error: Error) => void;
}

const pending = new Map<number, PendingRequest>();
let requestId = 0;

function startWorker() {
  worker = new Worker(new URL('./modules/worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<DspResponse>) => {
    const request = pending.get(data.id);
    pending.delete(data.id);
    if (!request) return;
    if ('error' in data) request.reject(new Error(data.error));
    else if (data.type === request.type) request.resolve(data);
    else request.reject(new Error('The audio worker returned an unexpected result.'));
  };
  worker.onerror = () => {
    for (const job of pending.values()) job.reject(new Error('The audio worker could not run.'));
    pending.clear();
  };
}

function analyze<Task extends DspTask>(type: Task, data: DspRequests[Task]): Promise<DspResults[Task]> {
  const id = ++requestId;
  return new Promise<DspResults[Task]>((resolve, reject) => {
    pending.set(id, { type, resolve: result => resolve(result as DspResults[Task]), reject });
    worker.postMessage({ ...data, id, type });
  });
}

function status(id: string, message: string, error = false) {
  const node = byId(id);
  node.textContent = message;
  node.dataset.error = String(error);
}

function loadTheme() {
  const key = 'sideband-theme';
  const button = byId<HTMLButtonElement>('theme');
  let mode = 'light';
  try { mode = localStorage.getItem(key) === 'dark' ? 'dark' : 'light'; } catch {}
  const display = () => {
    document.documentElement.dataset.theme = mode;
    const label = mode === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
    button.setAttribute('aria-label', label);
    button.title = label;
  };
  button.addEventListener('click', () => {
    mode = mode === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(key, mode); } catch {}
    display();
    redraw();
  });
  display();
}

const activePreset = () => config.presets.find(preset => preset.id === state.presetId) ?? config.presets[0];
const secs = (value: number) => value.toFixed(2) + ' s';
const dB = (value: number) => value ? (20 * Math.log10(value)).toFixed(1) + ' dBFS' : 'Silence';

function addOverview(data: AudioClip & Pick<SignalRecord, 'window' | 'stats' | 'name' | 'tempos' | 'suggestion'>): SignalRecord {
  return { ...data, overview: waveformOverview(data.samples), cursor: data.window.startSeconds };
}

function redraw() {
  const playhead = playing === view ? transport.position() : null;
  drawSignal(plot, records[view], plotMode, playhead, config?.analysis.scopeSeconds ?? 0.14, input('show-fit').checked);
}

function playButtons() {
  const active = playing === 'mix';
  button('play-mix').dataset.playing = String(active);
  byId('play-mix-label').textContent = active ? 'Pause mix' : 'Play mix';
  button('play-mix').disabled = !records.mix || captureKind === 'mic';
  button('play-clip').textContent = playing === 'clip' ? 'Pause clip' : 'Play clip';
  button('play-clip').hidden = view !== 'clip' || !records.clip;
  button('play-clip').disabled = Boolean(captureKind);
}

function drawEquation(record: SignalRecord | null) {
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

function showMeasurements(record: SignalRecord | null) {
  const tempo = byId('tempo-value');
  tempo.replaceChildren();
  byId('tempo-label').textContent = view === 'mix' ? 'Tempo' : 'Tempo estimates';
  if (view === 'mix') tempo.textContent = state ? state.settings.bpm + ' BPM' : '—';
  else if (record?.tempos?.length) {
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
  byId('peak-value').textContent = record ? dB(record.stats.peak) : '—';
  showWindow(record);
}

function showWindow(record: SignalRecord | null) {
  const strongest = record?.window.components[0];
  byId('tone-value').textContent = strongest ? strongest.hz.toFixed(1) + ' Hz' : '—';
  byId('model-label').textContent = record ? secs(record.window.startSeconds) : 'Selected window';
  drawEquation(record);
}

function showSignal() {
  const record = records[view];
  byId('view-mix').setAttribute('aria-pressed', String(view === 'mix'));
  button('view-clip').setAttribute('aria-pressed', String(view === 'clip'));
  button('view-clip').disabled = !records.clip;
  byId('signal-source').textContent = record
    ? (view === 'mix' ? 'Studio mix' : record.name) + ' · ' + secs(record.samples.length / record.sampleRate)
      + (record.stereo ? ' · Stereo' : '')
    : 'Studio mix';
  const cursor = input('window-start');
  cursor.disabled = !record;
  cursor.max = String(record ? Math.max(0, record.samples.length / record.sampleRate - record.window.seconds) : 0);
  cursor.value = String(record?.cursor ?? 0);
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
  const timing = trackTiming(state.settings, config.audio.sampleRate, state.phraseCycles);
  byId('active-preset').textContent = (savedTitle ?? activePreset().name) + (modified ? ' · Edited' : '');
  byId('mix-length').textContent = secs(timing.seconds);
  byId('cycle-info').textContent = secs(timing.cycleFrames / config.audio.sampleRate) + ' per cycle';
  const hits = config.layers.filter(layer => layer.kind === 'hits');
  showRhythm(byId('pulse-map'), hits.map(layer => ({
    layer, events: rhythmPattern(layer, state, config), muted: state.muted[layer.id] || !state.levels[layer.id]
  })));
}

function playRecord(key: SignalSource, position = 0, selectView = true) {
  const record = records[key];
  if (!record) return;
  const duration = record.samples.length / record.sampleRate;
  const crossfade = key === 'mix' && playing === 'mix';
  playing = key;
  if (selectView) view = key;
  transport.play(record, {
    loop: key === 'mix' && input('loop').checked,
    offset: position % duration,
    fadeSeconds: crossfade ? state.settings.transitionMs / 1000 : undefined,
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

async function togglePlay(key: SignalSource) {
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
    status(key === 'mix' ? 'studio-status' : 'clip-status', errorMessage(error), true);
  }
}

function queueRender(immediate = false, playWhenReady = false) {
  const revision = ++renderVersion;
  const requestedPlay = playWhenReady ? playRequest : null;
  clearTimeout(renderTimer);
  button('download').disabled = true;
  renderTimer = setTimeout(() => {
    renderNext = { revision, requestedPlay };
    void renderLatest();
  }, immediate ? 0 : 110);
}

async function renderLatest() {
  if (rendering || !renderNext) return;
  const { revision, requestedPlay } = renderNext;
  renderNext = null;
  if (revision !== renderVersion) return;
  rendering = true;
  status('studio-status', 'Rendering mix…');
  try {
    const result = await analyze('render', { config, state });
    if (revision !== renderVersion) return;
    const position = playing === 'mix' ? transport.position() : null;
    records.mix = addOverview(result);
    if (requestedPlay === playRequest) playRecord('mix');
    else if (position !== null) playRecord('mix', position, false);
    showSignal();
    status('studio-status', '');
    button('download').disabled = false;
  } catch (error) {
    if (revision === renderVersion) status('studio-status', errorMessage(error), true);
  } finally {
    rendering = false;
    if (renderNext) void renderLatest();
  }
}
function updateMixer() {
  modified = true;
  if (view !== 'mix') {
    view = 'mix';
    showSignal();
  }
  showMixer();
  queueRender();
}

function selectPreset(id: string) {
  const preset = config.presets.find(item => item.id === id);
  if (!preset) return;
  state = presetState(config, preset);
  savedTitle = null;
  modified = false;
  view = 'mix';
  showMixer();
  queueRender(true);
}

function changeSetting(id: SettingKey, value: number) {
  const definition = config.controls.find(field => field.id === id);
  if (!definition) return;
  state.settings[id] = Math.max(definition.min, Math.min(definition.max, value));
  updateMixer();
}

function selectPlot(mode: PlotMode) {
  const labels = { wave: 'Amplitude', scope: 'Amplitude', spectrum: 'dBFS · Hz' };
  plotMode = mode;
  byId('plot-units').textContent = labels[mode];
  byId('fit-control').hidden = mode !== 'scope';
  plot.setAttribute('aria-label', mode === 'spectrum' ? 'Signal spectrum versus frequency' : 'Signal amplitude versus time');
  plot.dataset.interactive = String(mode === 'wave');
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-plot]')) {
    button.setAttribute('aria-pressed', String(button.dataset.plot === mode));
  }
  redraw();
}

let windowRequest = 0;
async function inspectAt(seconds: number) {
  const record = records[view];
  if (!record) return;
  const cursor = input('window-start');
  cursor.value = String(seconds);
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
    showWindow(record);
    redraw();
  } catch (error) {
    status(view === 'mix' ? 'studio-status' : 'clip-status', errorMessage(error), true);
  }
}

function downloadFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function exportSettings(mix: SavedMix) {
  downloadFile(new Blob([JSON.stringify(mix, null, 2)], { type: 'application/json' }), settingsFilename(mix));
}

async function loadMix(mix: SavedMix, play: boolean) {
  try {
    if (play && captureKind === 'mic') throw new Error('Stop recording before playing a saved mix.');
    if (play) {
      await transport.unlock();
      stopAudio(false);
    }
    state = restoreSavedMix(mix, config);
    view = 'mix';
    savedTitle = mix.name;
    modified = false;
    offsets.mix = 0;
    input('loop').checked = mix.loop;
    showMixer();
    showSignal();
    queueRender(true, play);
  } catch (error) {
    status('studio-status', errorMessage(error), true);
  }
}

function showSavedMixes() {
  const list = byId<HTMLUListElement>('saved-list');
  list.replaceChildren();
  byId('saved-summary').textContent = 'Saved mixes' + (savedMixes.length ? ' · ' + savedMixes.length : '');
  byId('saved-empty').hidden = savedMixes.length > 0;
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  for (const mix of savedMixes) {
    const item = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'saved-meta';
    const title = document.createElement('strong');
    title.textContent = mix.name;
    const time = document.createElement('time');
    time.className = 'subtle';
    time.dateTime = mix.createdAt;
    time.textContent = dateFormat.format(new Date(mix.createdAt));
    meta.append(title, time);
    const actions = document.createElement('div');
    actions.className = 'source-row';
    for (const [label, run] of [
      ['Load', () => loadMix(mix, false)], ['Play', () => loadMix(mix, true)], ['Export JSON', () => exportSettings(mix)]
    ] as const) {
      const control = document.createElement('button');
      control.type = 'button';
      control.className = 'button small';
      control.textContent = label;
      control.setAttribute('aria-label', label + ' ' + mix.name);
      control.addEventListener('click', run);
      actions.append(control);
    }
    item.append(meta, actions);
    list.append(item);
  }
}

function rememberMix(mix: SavedMix) {
  const entries = new Map([...readSavedMixes(config), ...savedMixes].map(entry => [entry.id, entry]));
  entries.delete(mix.id);
  savedMixes = [mix, ...entries.values()];
  const persisted = writeSavedMixes(savedMixes);
  byId<HTMLDetailsElement>('saved-panel').open = true;
  showSavedMixes();
  status('studio-status', persisted ? 'Saved in this browser.' : 'Saved for this session. Export JSON to keep a copy.', !persisted);
}

function bindSavedMixes() {
  const dialog = byId<HTMLDialogElement>('save-dialog');
  const name = input('mix-name');
  const filename = byId('settings-filename');
  name.addEventListener('input', () => {
    if (saveDraft) filename.textContent = settingsFilename({ ...saveDraft, name: name.value.trim() });
  });
  button('save-mix').addEventListener('click', () => {
    saveDraft = makeSavedMix(savedTitle ?? activePreset().name, state, input('loop').checked);
    name.value = saveDraft.name;
    filename.textContent = settingsFilename(saveDraft);
    dialog.showModal();
    name.select();
  });
  button('cancel-save').addEventListener('click', () => dialog.close());
  byId<HTMLFormElement>('save-form').addEventListener('submit', (event: SubmitEvent) => {
    event.preventDefault();
    const label = name.value.trim();
    if (!saveDraft || !label) return;
    const saved = { ...saveDraft, name: label };
    rememberMix(saved);
    if ((event.submitter as HTMLButtonElement | null)?.value === 'export') exportSettings(saved);
    dialog.close();
  });
  button('settings-import').addEventListener('click', () => input('settings-input').click());
  input('settings-input').addEventListener('change', async () => {
    const field = input('settings-input');
    const file = field.files?.[0];
    field.value = '';
    if (!file) return;
    try {
      if (file.size > maxSettingsBytes) throw new Error('Choose a Sideband JSON settings file under 128 KB.');
      rememberMix(parseSettings(await file.text(), config));
    } catch (error) {
      status('studio-status', errorMessage(error), true);
    }
  });
  savedMixes = readSavedMixes(config);
  showSavedMixes();
  button('save-mix').disabled = false;
}

function captureState(kind: typeof captureKind) {
  captureKind = kind;
  button('upload').disabled = Boolean(kind);
  button('mic').disabled = Boolean(kind && !recorder);
  button('mic').dataset.recording = String(Boolean(recorder));
  playButtons();
}

async function readClip(data: AudioClip, name: string) {
  status('clip-status', 'Measuring the signal…');
  const result = await analyze('analyze', { config, samples: data.samples, sampleRate: data.sampleRate });
  records.clip = addOverview({ ...data, ...result, name });
  offsets.clip = 0;
  view = 'clip';
  showSignal();
  const duration = data.samples.length / data.sampleRate;
  const clipped = (data.originalSeconds ?? duration) - duration > 0.1;
  status('clip-status', clipped ? 'Analyzed the first ' + secs(duration) + ' of the clip.' : 'Clip analyzed locally.');
}

async function openClip(file: File | undefined) {
  if (!file || captureKind) return;
  stopAudio();
  captureState('upload');
  status('clip-status', 'Decoding clip…');
  try {
    const context = await transport.unlock();
    const clip = await decodeClip(file, context, config.capture, message => status('clip-status', message));
    await readClip(clip, file.name);
  } catch (error) {
    status('clip-status', errorMessage(error), true);
  } finally {
    captureState(null);
  }
}

async function recordClip() {
  if (recorder) {
    button('mic').disabled = true;
    recorder.stop();
    return;
  }
  if (captureKind) return;
  stopAudio();
  captureState('mic');
  status('clip-status', 'Requesting microphone access…');
  let timer: ReturnType<typeof setInterval> | undefined;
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
    const message = error instanceof DOMException && error.name === 'NotAllowedError'
      ? 'Microphone access was denied.' : errorMessage(error);
    status('clip-status', message, true);
  } finally {
    clearInterval(timer);
    recorder = null;
    captureState(null);
    byId('mic-label').textContent = 'Record mic';
  }
}

function bindActions() {
  button('play-mix').addEventListener('click', () => togglePlay('mix'));
  button('play-clip').addEventListener('click', () => togglePlay('clip'));
  button('download').addEventListener('click', () => {
    const mix = records.mix;
    if (!mix) return;
    const { samples, sampleRate, stereo } = mix;
    downloadFile(new Blob([encodeWav(samples, sampleRate, stereo)], { type: 'audio/wav' }), 'sideband-' + state.presetId + '.wav');
  });
  byId('reset').addEventListener('click', () => selectPreset(state.presetId));
  input('loop').addEventListener('change', () => {
    if (playing === 'mix') playRecord('mix', transport.position(), false);
  });
  for (const key of ['mix', 'clip'] as const) {
    byId('view-' + key).addEventListener('click', () => { view = key; showSignal(); });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-plot]')) {
    button.addEventListener('click', () => selectPlot(button.dataset.plot as PlotMode));
  }
  input('show-fit').addEventListener('change', redraw);
  input('window-start').addEventListener('input', () => {
    input('follow-playback').checked = false;
    const value = input('window-start').valueAsNumber;
    const record = records[view];
    if (record) record.cursor = value;
    byId('window-time').textContent = secs(value);
    redraw();
  });
  input('window-start').addEventListener('change', () => inspectAt(input('window-start').valueAsNumber));
  plot.addEventListener('pointerup', event => {
    const record = records[view];
    if (plotMode !== 'wave' || !record) return;
    input('follow-playback').checked = false;
    const proportion = (event.offsetX - 42) / (plot.clientWidth - 56);
    inspectAt(proportion * record.samples.length / record.sampleRate);
  });
  button('upload').addEventListener('click', () => {
    transport.unlock().catch(() => {});
    input('clip-input').click();
  });
  input('clip-input').addEventListener('change', () => {
    const field = input('clip-input');
    const file = field.files?.[0];
    field.value = '';
    openClip(file);
  });
  button('mic').addEventListener('click', recordClip);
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
  config = await response.json() as StudioConfig;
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
  bindSavedMixes();
  new ResizeObserver(redraw).observe(plot);
  let lastDraw = 0;
  let lastMeasure = 0;
  let measuring = false;
  const animate = (time: number) => {
    if (playing === view && time - lastDraw >= 32) {
      redraw();
      lastDraw = time;
      if (input('follow-playback').checked && time - lastMeasure >= 220 && !measuring) {
        lastMeasure = time;
        measuring = true;
        void inspectAt(transport.position()).finally(() => { measuring = false; });
      }
    }
    requestAnimationFrame(animate);
  };
  requestAnimationFrame(animate);
}

main().catch(error => status('studio-status', errorMessage(error), true));
