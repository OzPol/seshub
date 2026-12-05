import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { StudioConfig } from '../web/modules/types.ts';
import { encodeWav, presetState, renderMix, rhythmPattern } from '../web/modules/synth.ts';
import { estimateTempo, inspectWindow, signalStats, suggestPreset } from '../web/modules/analysis.ts';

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
