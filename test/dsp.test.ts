import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { StudioConfig } from '../web/modules/types.ts';
import { encodeWav, presetState, renderMix, rhythmPattern } from '../web/modules/synth.ts';
import { estimateTempo, inspectWindow, signalStats, suggestPreset } from '../web/modules/analysis.ts';
import { duckEnvelope, transformMix } from '../web/modules/effects.ts';
import { makeSavedMix, parseSettings, restoreSavedMix, settingsFilename } from '../web/modules/saved.ts';

const config = JSON.parse(await readFile(new URL('../web/studio.json', import.meta.url), 'utf8')) as StudioConfig;
const getPreset = (id: string) => {
  const preset = config.presets.find(item => item.id === id);
  assert.ok(preset);
  return preset;
};

test('the reference preset renders the four-against-three loop with safe peaks', () => {
  const state = presetState(config, getPreset('four-three'));
  const mix = renderMix(config, state);
  assert.equal(mix.timing.cycleFrames / mix.sampleRate, 1.5);
  assert.equal(mix.samples.length / mix.sampleRate, 24);
  assert.ok(signalStats(mix.samples).peak <= config.audio.ceiling + 1e-6);
  assert.ok(Math.abs(mix.samples[0] - mix.samples[mix.samples.length - 1]) < 0.03);
  const tempos = estimateTempo(mix.samples, mix.sampleRate, config.analysis);
  assert.ok(tempos.some(({ bpm }) => bpm === 120));
  assert.ok(tempos.some(({ bpm }) => bpm === 160));
  const window = inspectWindow(mix.samples, mix.sampleRate, 0.02);
  assert.equal(suggestPreset({ window, tempos, stats: signalStats(mix.samples) }, config), 'four-three');
});

test('an uneven grouping can be overridden by changing the hit count', () => {
  const state = presetState(config, getPreset('seven-eight'));
  const bass = config.layers.find(layer => layer.id === 'bass');
  assert.ok(bass?.kind === 'hits');
  assert.deepEqual(rhythmPattern(bass, state, config).map(([time]) => time), [0, 2 / 7, 4 / 7]);
  state.settings.bassHits = 2;
  assert.deepEqual(rhythmPattern(bass, state, config).map(([time]) => time), [0, 0.5]);
});

test('muting each voice produces digital silence and a valid PCM file', () => {
  const state = presetState(config, getPreset('four-three'));
  state.settings.seconds = 6;
  state.muted = Object.fromEntries(config.layers.map(layer => [layer.id, true]));
  const mix = renderMix(config, state);
  assert.equal(signalStats(mix.samples).peak, 0);
  assert.deepEqual(estimateTempo(mix.samples, mix.sampleRate, config.analysis), []);
  const wav = Buffer.from(encodeWav(mix.samples, mix.sampleRate));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), mix.sampleRate);
  assert.equal(wav.readUInt32LE(40), mix.samples.length * 2);
  assert.equal(wav.length, 44 + mix.samples.length * 2);
});

test('a single tone recovers its amplitude, frequency, and phase', () => {
  const rate = 44100;
  const tone = Float32Array.from({ length: rate }, (_, i) => 0.35 * Math.cos(2 * Math.PI * 443 * i / rate + 0.6));
  const { components } = inspectWindow(tone, rate, 0);
  assert.ok(Math.abs(components[0].hz - 443) < 0.15);
  assert.ok(Math.abs(components[0].amplitude - 0.35) < 0.01);
  assert.ok(Math.abs(components[0].phase - 0.6) < 0.13);
});

test('the arranged presets have audible, bounded output in whole phrases', () => {
  for (const preset of config.presets.filter(item => item.scores)) {
    const state = presetState(config, preset);
    const mix = renderMix(config, state);
    assert.equal(mix.timing.repeats % state.phraseCycles, 0, preset.id);
    assert.equal(mix.samples.length, mix.timing.frames);
    assert.ok(signalStats(mix.samples).rms > 0.02, preset.id);
    for (const channel of mix.stereo ?? [mix.samples]) {
      assert.ok(channel.every(Number.isFinite), preset.id);
      assert.ok(signalStats(channel).peak <= config.audio.ceiling + 1e-6, preset.id);
      assert.ok(Math.abs(channel[0] - channel[channel.length - 1]) < 0.08, preset.id);
    }
  }
});

test('the beat swing delays alternating hits and uses their assigned voices', () => {
  const state = presetState(config, getPreset('midnight-study'));
  const accent = config.layers.find(layer => layer.id === 'accent');
  assert.ok(accent?.kind === 'hits');
  state.settings.swing = 0;
  const straight = rhythmPattern(accent, state, config);
  state.settings.swing = 30;
  const swing = rhythmPattern(accent, state, config);
  assert.equal(swing[0][0], straight[0][0]);
  assert.ok(swing[1][0] > straight[1][0]);
  assert.equal(swing[1][2], 'rim');
  assert.equal(swing.length, straight.length);
});

test('the stereo effects keep both channels in the WAV export', () => {
  const mix = renderMix(config, presetState(config, getPreset('circular-glass')));
  assert.ok(mix.stereo);
  const [left, right] = mix.stereo;
  assert.ok(left.some((sample, i) => Math.abs(sample - right[i]) > 0.001));
  assert.ok(mix.samples.every((sample, i) => Math.abs(sample - (left[i] + right[i]) * 0.5) < 1e-6));
  const wav = new DataView(encodeWav(mix.samples, mix.sampleRate, mix.stereo));
  assert.equal(wav.getUint16(22, true), 2);
  assert.equal(wav.getUint32(40, true), mix.samples.length * 4);
});

test('ducking lowers accompaniment at hits and bitcrushing holds quantized values', () => {
  const state = presetState(config, getPreset('four-three'));
  state.settings.duckAmount = 70;
  const env = duckEnvelope(state.settings, [[0.25, 1]], 8000, 8000);
  assert.ok(Math.abs(env[2000] - 0.3) < 1e-6);
  assert.equal(env[7000], 1);
  state.settings.crushOn = 1;
  state.settings.crushBits = 4;
  state.settings.crushRate = 4;
  const samples = Float32Array.from([0.14, 0.8, 0.08, 0.2, -0.37, -0.2, -0.7, -0.1]);
  transformMix(samples, state.settings, config);
  assert.deepEqual(Array.from(samples), [0.125, 0.125, 0.125, 0.125, -0.375, -0.375, -0.375, -0.375]);
});

test('saving and reimporting a mix restores the sliders, mute state, and loop preference', () => {
  const state = presetState(config, getPreset('midnight-study'));
  state.settings.bpm = 91;
  state.settings.rotaryOn = 1;
  state.levels.bassline = 73;
  state.muted.shimmer = true;
  const saved = makeSavedMix('Midnight sketch', state, false);
  const decoded = parseSettings(JSON.stringify(saved), config);
  const restored = restoreSavedMix(decoded, config);
  assert.deepEqual(restored.settings, state.settings);
  assert.deepEqual(restored.levels, state.levels);
  assert.equal(restored.muted.shimmer, true);
  assert.equal(decoded.loop, false);
  assert.match(settingsFilename(decoded), /^\d{4}-\d{2}-\d{2}_.*_Midnight-sketch_[a-f0-9]{16}\.json$/);
  assert.notEqual(settingsFilename(makeSavedMix(saved.name, state, false)), settingsFilename(saved));
});
