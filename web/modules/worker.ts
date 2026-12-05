import { renderMix } from './synth.ts';
import { estimateTempo, inspectWindow, signalStats, suggestPreset } from './analysis.ts';
import type { DspRequest, DspResponse } from './types.ts';

const scope = self as unknown as DedicatedWorkerGlobalScope;
function respond(message: DspResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

scope.onmessage = ({ data }: MessageEvent<DspRequest>) => {
  const { id, type } = data;
  try {
    switch (type) {
      case 'render': {
        const mix = renderMix(data.config, data.state);
        const window = inspectWindow(mix.samples, mix.sampleRate, 0.02);
        const buffers = [mix.samples.buffer, ...(mix.stereo?.map(channel => channel.buffer) ?? [])];
        respond({ id, type, ...mix, window, stats: signalStats(mix.samples) }, buffers);
        break;
      }
      case 'analyze': {
        const { samples, sampleRate, config } = data;
        const window = inspectWindow(samples, sampleRate, samples.length / sampleRate * 0.52);
        const stats = signalStats(samples);
        const tempos = estimateTempo(samples, sampleRate, config.analysis);
        const suggestion = suggestPreset({ window, stats, tempos }, config);
        respond({ id, type, window, stats, tempos, suggestion });
        break;
      }
      case 'window':
        respond({ id, type, window: inspectWindow(data.samples, data.sampleRate, data.fromSeconds) });
    }
  } catch (error) {
    respond({ id, error: error instanceof Error ? error.message : 'Signal processing failed.' });
  }
};
