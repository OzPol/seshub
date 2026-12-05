import { renderMix } from './synth.js';
import { estimateTempo, inspectWindow, signalStats, suggestPreset } from './analysis.js';

self.onmessage = ({ data }) => {
  const { id, type, config, state, samples, sampleRate, fromSeconds } = data;
  try {
    if (type === 'render') {
      const mix = renderMix(config, state);
      const window = inspectWindow(mix.samples, mix.sampleRate, 0.02);
      self.postMessage({ id, ...mix, window, stats: signalStats(mix.samples) }, [mix.samples.buffer]);
    } else if (type === 'analyze') {
      const window = inspectWindow(samples, sampleRate, samples.length / sampleRate * 0.52);
      const stats = signalStats(samples);
      const tempos = estimateTempo(samples, sampleRate, config.analysis);
      const suggestion = suggestPreset({ window, stats, tempos }, config);
      self.postMessage({ id, window, stats, tempos, suggestion });
    } else if (type === 'window') {
      self.postMessage({ id, window: inspectWindow(samples, sampleRate, fromSeconds) });
    }
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : 'Signal processing failed.' });
  }
};
