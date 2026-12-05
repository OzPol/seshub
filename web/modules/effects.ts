import type { Hit, Samples, Settings, Stereo, StudioConfig } from './types.ts';

const TAU = 2 * Math.PI;

export function periodicLowpass(samples: Samples, pole: number, whiteNoise?: () => number) {
  let last = 0;
  for (let i = 0; i < samples.length; i++) {
    last = pole * last + (1 - pole) * (whiteNoise ? whiteNoise() : samples[i]);
    samples[i] = last;
  }
  // Solve for the steady-state starting value so the filter wraps at the seam.
  let correction = pole * last / (1 - Math.pow(pole, samples.length));
  for (let i = 0; i < samples.length; i++) {
    samples[i] += correction;
    correction *= pole;
  }
}

function lowpass(samples: Samples, hz: number, rate: number) {
  periodicLowpass(samples, Math.exp(-TAU * hz / rate));
}

function addDelay(destination: Samples, source: Samples, delay: number, gain: number) {
  let index = delay % source.length;
  for (let i = 0; i < source.length; i++) {
    destination[index] += source[i] * gain;
    index++;
    if (index === destination.length) index = 0;
  }
}

export function duckEnvelope(settings: Settings, hits: readonly Hit[], cycleFrames: number, rate: number): Samples {
  const envelope = new Float32Array(cycleFrames).fill(1);
  const amount = settings.duckAmount / 100;
  const attack = Math.max(1, Math.round(0.008 * rate));
  const release = Math.max(1, Math.round(settings.duckBeats * 60 / settings.bpm * rate));
  const curve = 1 + 0.65 * settings.duckProfile;
  for (const [position, strength] of hits) {
    const start = Math.round(position * cycleFrames);
    for (let t = -attack; t <= release; t++) {
      const shape = t < 0 ? 1 + t / attack : (1 - t / release) ** curve;
      const index = ((start + t) % cycleFrames + cycleFrames) % cycleFrames;
      envelope[index] = Math.min(envelope[index], 1 - amount * strength * shape);
    }
  }
  return envelope;
}

function boostClarity(samples: Samples, settings: Settings, rate: number) {
  const chest = samples.slice();
  const voice = samples.slice();
  const presence = samples.slice();
  lowpass(chest, 360, rate);
  lowpass(voice, 1450, rate);
  lowpass(presence, 4500, rate);
  const profile = 0.68 + 0.34 * settings.clarityProfile;
  const body = settings.clarity / 100 * profile;
  const edge = settings.presence / 100 * profile;
  for (let i = 0; i < samples.length; i++) {
    samples[i] += 0.23 * body * (voice[i] - chest[i]) - 0.42 * body * chest[i]
      + 0.58 * edge * (presence[i] - voice[i]);
  }
}

function sampleCircular(samples: Samples, position: number) {
  const before = Math.floor(position);
  const index = (before + samples.length) % samples.length;
  return samples[index] + (position - before) * (samples[(index + 1) % samples.length] - samples[index]);
}

function rotary(samples: Samples, settings: Settings, rate: number): Stereo {
  const bass = samples.slice();
  lowpass(bass, 760, rate);
  const treble = samples.map((sample, i) => sample - bass[i]);
  const left = new Float32Array(samples.length);
  const right = new Float32Array(samples.length);
  const bassStep = TAU * Math.round(settings.rotaryBass * samples.length / rate) / samples.length;
  const trebleStep = TAU * Math.round(settings.rotaryTreble * samples.length / rate) / samples.length;
  const balance = settings.rotaryBalance / 100;
  const wet = settings.rotaryMix / 100;

  for (let i = 0; i < samples.length; i++) {
    const panBass = Math.sin(i * bassStep + 0.45);
    const panTreble = Math.sin(i * trebleStep);
    const bassLevel = 2 * (1 - balance);
    const trebleLevel = 2 * balance;
    const bassDelay = (panBass * 0.0007 + 0.001) * rate;
    const trebleDelay = (panTreble * 0.0015 + 0.002) * rate;
    const dry = (1 - wet) * samples[i];
    left[i] = dry + wet * (
      bassLevel * (1 - 0.19 * panBass) * sampleCircular(bass, i - bassDelay)
      + trebleLevel * (1 - 0.42 * panTreble) * sampleCircular(treble, i - trebleDelay));
    right[i] = dry + wet * (
      bassLevel * (1 + 0.19 * panBass) * sampleCircular(bass, i - (0.002 * rate - bassDelay))
      + trebleLevel * (1 + 0.42 * panTreble) * sampleCircular(treble, i - (0.004 * rate - trebleDelay)));
  }
  return [left, right];
}

function roomReverb(dry: Samples, channel: Samples, settings: Settings, config: StudioConfig, side: number) {
  const wet = new Float32Array(dry.length);
  const { sampleRate: rate } = config.audio;
  const size = (0.54 + 1.55 * settings.reverbSize / 100) * (0.8 + 0.22 * settings.reverbProfile);
  const width = settings.reverbWidth / 100;
  for (const [i, [seconds, gain]] of config.effects.roomTaps.entries()) {
    const offset = side * width * (i % 2 === 0 ? 0.14 : -0.10);
    addDelay(wet, dry, Math.round(seconds * size * (1 + offset) * rate), gain);
  }
  const highCut = Math.max(420, settings.reverbHighCut * (1 - 0.76 * settings.reverbDamp / 100));
  lowpass(wet, highCut, rate);
  const low = wet.slice();
  lowpass(low, settings.reverbLowCut, rate);
  const mix = settings.room / 100;
  for (let i = 0; i < wet.length; i++) channel[i] = channel[i] * (1 - mix * 0.32) + mix * (wet[i] - low[i]);
}

function crush(samples: Samples, bits: number, downsample: number) {
  const levels = 2 ** (bits - 1);
  const steps = Math.max(1, Math.round(samples.length / downsample));
  for (let i = 0; i < steps; i++) {
    const start = Math.round(i * samples.length / steps);
    const end = Math.round((i + 1) * samples.length / steps);
    samples.fill(Math.round(samples[start] * levels) / levels, start, end);
  }
}

export function transformMix(samples: Samples, settings: Settings, config: StudioConfig): Stereo | undefined {
  const { sampleRate: rate } = config.audio;
  if (settings.echo) {
    const dry = samples.slice();
    const spacing = config.effects.echoBeats * 60 / settings.bpm;
    for (const [i, weight] of config.effects.echoWeights.entries()) {
      addDelay(samples, dry, Math.round(spacing * (i + 1) * rate), settings.echo / 100 * weight);
    }
  }
  if (settings.clarityOn) boostClarity(samples, settings, rate);

  let stereo = settings.rotaryOn && settings.rotaryMix ? rotary(samples, settings, rate) : undefined;
  if (settings.reverbOn && settings.room) {
    if (settings.reverbWidth && !stereo) stereo = [samples.slice(), samples.slice()];
    if (stereo) {
      roomReverb(samples, stereo[0], settings, config, -1);
      roomReverb(samples, stereo[1], settings, config, 1);
    } else roomReverb(samples, samples, settings, config, 0);
  }

  const bypass = config.controls.find(control => control.id === 'cutoffHz')?.max ?? settings.cutoffHz;
  for (const channel of stereo ?? [samples]) {
    if (settings.crushOn) crush(channel, settings.crushBits, settings.crushRate);
    if (settings.cutoffHz < bypass) lowpass(channel, settings.cutoffHz, rate);
  }
  if (stereo) {
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * (stereo[0][i] + stereo[1][i]);
  }
  return stereo;
}
