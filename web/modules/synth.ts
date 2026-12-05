import type {
  Hit, HitLayer, Layer, MixState, NoiseLayer, NoteVoice, PercussionVoice,
  Preset, RenderedAudio, Samples, ScoreLayer, Settings, Stereo, StudioConfig, Timing, ToneLayer
} from './types.ts';
import { duckEnvelope, periodicLowpass, transformMix } from './effects.ts';

const TAU = 2 * Math.PI;
const wrap = (position: number, length: number) => ((position % length) + length) % length;

export function presetState(config: StudioConfig, preset: Preset): MixState {
  const settings = Object.fromEntries(config.controls.map(({ id, value }) => [id, value])) as Settings;
  const levels = Object.fromEntries(config.layers.map(({ id, level }) => [id, level]));
  Object.assign(settings, preset.settings);
  Object.assign(levels, preset.mix);
  return { settings, levels, muted: {}, presetId: preset.id, phraseCycles: preset.phraseCycles ?? 1, scores: preset.scores ?? {} };
}

export function rhythmPattern(layer: HitLayer, state: MixState, config: StudioConfig): readonly Hit[] {
  const preset = config.presets.find(({ id }) => id === state.presetId);
  const count = state.settings[layer.control];
  const assigned = preset?.patterns?.[layer.id];
  const hits: readonly Hit[] = assigned?.length === count ? assigned
    : Array.from({ length: count }, (_, i) => [i / count, i === 0 ? 1 : 0.85]);
  const swing = state.settings.swing / 100;
  if (swing === 0) return hits;
  return hits.map((hit, index): Hit => {
    if (index % 2 === 0) return hit;
    const [position, strength, voice] = hit;
    const next = hits[index + 1]?.[0] ?? hits[0][0] + 1;
    return [wrap(position + (next - position) * swing, 1), strength, voice];
  }).sort((a, b) => a[0] - b[0]);
}

export function trackTiming(settings: Settings, sampleRate: number, phraseCycles = 1): Timing {
  const cycleFrames = Math.round(sampleRate * settings.beats * 60 / settings.bpm);
  const repeats = phraseCycles * Math.max(1, Math.round(settings.seconds * sampleRate / (cycleFrames * phraseCycles)));
  const frames = cycleFrames * repeats;
  return { cycleFrames, repeats, frames, seconds: frames / sampleRate };
}

function seededNoise(seed: number) {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 2147483648 - 1;
  };
}

function damping(t: number, attack: number, decay: number) {
  return -Math.expm1(-t / attack) * Math.exp(-t / decay);
}

function synthHit(voice: PercussionVoice, bassHz: number, rate: number, seed: number): Samples {
  const count = Math.round(rate * voice.seconds);
  const hit = new Float32Array(count);
  for (const part of voice.partials) {
    const hz = part.hz ?? (part.ratio ?? 1) * bassHz;
    for (let i = 0; i < count; i++) {
      const t = i / rate;
      const phase = TAU * (hz * t - part.drop * part.tau * Math.expm1(-t / part.tau));
      hit[i] += part.gain * damping(t, part.attack, part.decay) * Math.sin(phase + (part.phase ?? 0));
    }
  }

  const noise = voice.noise;
  if (noise) {
    const random = seededNoise(seed);
    const fast = -Math.expm1(-TAU * noise.highHz / rate);
    const slow = -Math.expm1(-TAU * noise.lowHz / rate);
    let upper = 0;
    let lower = 0;
    for (let i = 0; i < count; i++) {
      const white = random();
      upper += fast * (white - upper);
      lower += slow * (white - lower);
      hit[i] += 5 * noise.gain * (upper - lower) * damping(i / rate, noise.attack, noise.decay);
    }
  }

  const taper = Math.min(count, Math.round(rate * 0.012));
  for (let i = 0; i < taper; i++) hit[count - 1 - i] *= i / taper;
  return hit;
}

function addHit(cycle: Samples, hit: Samples, start: number, strength: number) {
  let index = wrap(start, cycle.length);
  for (const sample of hit) {
    cycle[index] += strength * sample;
    index++;
    if (index === cycle.length) index = 0;
  }
}

function renderHits(layer: HitLayer, state: MixState, config: StudioConfig, timing: Timing, seed: number): Samples {
  const { cycleFrames, frames } = timing;
  const { sampleRate } = config.audio;
  const { bassHz } = state.settings;
  const hits = new Map<string, Samples>();
  const cycle = new Float32Array(cycleFrames);
  const pickup = layer.pickup;
  const ghost = pickup && synthHit(config.voices[pickup.voice], bassHz, sampleRate, seed + 1);

  for (const [position, strength, voice = layer.voice] of rhythmPattern(layer, state, config)) {
    let hit = hits.get(voice);
    if (!hit) {
      hit = synthHit(config.voices[voice], bassHz, sampleRate, seed + hits.size);
      hits.set(voice, hit);
    }
    addHit(cycle, hit, Math.round(position * cycleFrames), strength);
    if (pickup && ghost) {
      addHit(cycle, ghost, Math.round((position + pickup.offset) * cycleFrames), pickup.gain * strength);
    }
  }

  const result = new Float32Array(frames);
  for (let start = 0; start < frames; start += cycleFrames) result.set(cycle, start);
  return result;
}

function renderTones(layer: ToneLayer, state: MixState, config: StudioConfig, timing: Timing): Samples {
  const result = new Float32Array(timing.frames);
  const phaseStep = TAU / result.length;
  const key = layer.transpose ? state.settings.bassHz / config.audio.rootHz : 1;
  for (const [hz, gain, phase] of layer.partials) {
    const step = phaseStep * Math.round(hz * key * timing.seconds);
    for (let i = 0; i < result.length; i++) result[i] += gain * Math.sin(step * i + phase);
  }

  const swellStep = phaseStep * Math.max(1, Math.round(timing.seconds / layer.swellSeconds));
  const beatStep = phaseStep * Math.round(timing.repeats * state.settings.beats);
  const flutter = layer.flutterControl ? state.settings[layer.flutterControl] : 0;
  const flutterDepth = layer.flutterDepth ?? 0;
  const flutterStep = phaseStep * Math.round(timing.seconds * flutter);
  for (let i = 0; i < result.length; i++) {
    const swell = 1 - layer.swellDepth * (1 - Math.sin(i * swellStep));
    const beat = 1 - (layer.beatDepth ?? 0) * (1 + Math.cos(i * beatStep));
    const tremolo = flutter > 0 ? 1 - flutterDepth * (1 - Math.cos(i * flutterStep + 0.8)) : 1;
    result[i] *= swell * beat * tremolo;
  }
  return result;
}

function synthNote(voice: NoteVoice, midi: number, held: number, rate: number): Samples {
  const release = Math.max(2, Math.round(rate * voice.release));
  const attack = Math.max(1, Math.min(Math.round(voice.attack * rate), Math.floor(held / 2)));
  const result = new Float32Array(held + release);
  const envelope = Float32Array.from(result, (_, i) => {
    const rise = Math.min(1, i / attack);
    const fall = Math.max(0, i - attack) / rate;
    const gate = i < held ? 1 : 0.5 + 0.5 * Math.cos(Math.PI * (i - held) / (release - 1));
    return rise * rise * gate * (voice.sustain + (1 - voice.sustain) * Math.exp(-fall / voice.decay));
  });
  const vibrato = voice.vibrato;
  const phaseOffset = vibrato && Float32Array.from(result, (_, i) => {
    const t = i / rate;
    return vibrato.depth * Math.sin(TAU * vibrato.hz * t) * -Math.expm1(-5 * t);
  });
  const fundamental = 440 * 2 ** ((midi - 69) / 12);

  for (const [index, [ratio, gain, dampingPerSecond = 0]] of voice.partials.entries()) {
    const hz = fundamental * ratio;
    if (hz >= rate / 2) continue;
    const color = voice.formants ? voice.formants.reduce((sum, [center, width, weight]) =>
      sum + weight * Math.exp(-0.5 * ((hz - center) / width) ** 2), 0.23) : 1;
    const phaseStep = TAU * hz / rate;
    const decay = Math.exp(-dampingPerSecond / rate);
    let level = gain * color;
    for (let i = 0; i < result.length; i++) {
      result[i] += level * envelope[i] * Math.sin(phaseStep * i + index * 0.6 + ratio * (phaseOffset?.[i] ?? 0));
      level *= decay;
    }
  }
  return result;
}

function renderScore(layer: ScoreLayer, state: MixState, config: StudioConfig, timing: Timing): Samples {
  const score = state.scores[layer.id] ?? layer.score;
  const phrase = new Float32Array(state.phraseCycles * timing.cycleFrames);
  for (const [start, length, midi, strength] of score.notes) {
    const note = synthNote(config.noteVoices[score.voice], midi + state.settings.transpose,
      Math.max(1, Math.round(length * phrase.length)), config.audio.sampleRate);
    addHit(phrase, note, Math.round(start * phrase.length), strength);
  }
  const result = new Float32Array(timing.frames);
  for (let i = 0; i < timing.frames; i += phrase.length) result.set(phrase, i);
  return result;
}

function renderNoise(layer: NoiseLayer, config: StudioConfig, timing: Timing, seed: number): Samples {
  const result = new Float32Array(timing.frames);
  const pole = Math.exp(-TAU * layer.cutoffHz / config.audio.sampleRate);
  periodicLowpass(result, pole, seededNoise(seed));
  return result;
}

function renderLayer(layer: Layer, state: MixState, config: StudioConfig, timing: Timing, seed: number): Samples {
  switch (layer.kind) {
    case 'hits': return renderHits(layer, state, config, timing, seed);
    case 'tones': return renderTones(layer, state, config, timing);
    case 'noise': return renderNoise(layer, config, timing, seed);
    case 'score': return renderScore(layer, state, config, timing);
  }
}

function addAtRms(output: Samples, input: Samples, level: number, duck?: Samples) {
  let sum = 0;
  for (const sample of input) sum += sample;
  const average = sum / input.length;
  let power = 0;
  for (const sample of input) power += (sample - average) ** 2;
  const rms = Math.sqrt(power / input.length);
  if (rms === 0) return;
  const gain = level / rms;
  for (let i = 0; i < input.length; i++) output[i] += gain * (input[i] - average) * (duck ? duck[i % duck.length] : 1);
}

export function renderMix(config: StudioConfig, state: MixState): RenderedAudio {
  const timing = trackTiming(state.settings, config.audio.sampleRate, state.phraseCycles);
  const samples = new Float32Array(timing.frames);
  const trigger = config.layers.find(layer => layer.kind === 'hits' && layer.control === 'bassHits');
  const duck = trigger?.kind === 'hits' && state.settings.duckOn && state.settings.duckAmount
    ? duckEnvelope(state.settings, rhythmPattern(trigger, state, config), timing.cycleFrames, config.audio.sampleRate)
    : undefined;
  for (const [index, layer] of config.layers.entries()) {
    const level = state.muted[layer.id] ? 0 : state.levels[layer.id] / 100;
    if (level === 0) continue;
    const voice = renderLayer(layer, state, config, timing, config.audio.seed + index * 61);
    addAtRms(samples, voice, level * layer.rms, layer.kind === 'hits' ? undefined : duck);
  }
  const stereo = transformMix(samples, state.settings, config);

  let peak = 0;
  for (const channel of stereo ?? [samples]) {
    for (const sample of channel) peak = Math.max(peak, Math.abs(sample));
  }
  const gain = Math.min(state.settings.level / 100, config.audio.ceiling / (peak || 1));
  for (let i = 0; i < samples.length; i++) samples[i] *= gain;
  for (const channel of stereo ?? []) {
    for (let i = 0; i < samples.length; i++) channel[i] *= gain;
  }
  return { samples, sampleRate: config.audio.sampleRate, timing, stereo };
}

export function encodeWav(samples: Samples, sampleRate: number, stereo?: Stereo): ArrayBuffer {
  const channels = stereo ?? [samples];
  const frameBytes = 2 * channels.length;
  const bytes = new ArrayBuffer(44 + frameBytes * samples.length);
  const view = new DataView(bytes);
  const writeText = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeText(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  writeText(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * frameBytes, true);
  view.setUint16(32, frameBytes, true);
  view.setUint16(34, 16, true);
  writeText(36, 'data');
  view.setUint32(40, samples.length * frameBytes, true);
  for (let i = 0; i < samples.length; i++) {
    for (let channel = 0; channel < channels.length; channel++) {
      const value = Math.max(-1, Math.min(1, channels[channel][i]));
      view.setInt16(44 + i * frameBytes + channel * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    }
  }
  return bytes;
}
