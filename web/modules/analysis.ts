import { presetState } from './synth.ts';
import type { Preset, Samples, SignalStats, SpectrumWindow, StudioConfig, TempoCandidate } from './types.ts';

const TAU = 2 * Math.PI;

function fft(real: Float64Array, imag: Float64Array) {
  const n = real.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    const angle = -TAU / size;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    for (let start = 0; start < n; start += size) {
      let wr = 1;
      let wi = 0;
      for (let i = start; i < start + half; i++) {
        const j = i + half;
        const r = wr * real[j] - wi * imag[j];
        const q = wr * imag[j] + wi * real[j];
        real[j] = real[i] - r;
        imag[j] = imag[i] - q;
        real[i] += r;
        imag[i] += q;
        const next = wr * cosine - wi * sine;
        wi = wr * sine + wi * cosine;
        wr = next;
      }
    }
  }
}

const hann = (i: number, count: number) => 0.5 - 0.5 * Math.cos(TAU * i / Math.max(1, count - 1));

export function signalStats(samples: Samples): SignalStats {
  let peak = 0;
  let power = 0;
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample));
    power += sample * sample;
  }
  return { peak, rms: Math.sqrt(power / Math.max(1, samples.length)) };
}

export function inspectWindow(samples: Samples, sampleRate: number, fromSeconds: number, seconds = 0.32): SpectrumWindow {
  const size = Math.min(samples.length, Math.max(32, Math.round(seconds * sampleRate)));
  const start = Math.max(0, Math.min(samples.length - size, Math.round(fromSeconds * sampleRate)));
  const nfft = 2 ** Math.ceil(Math.log2(Math.max(128, 2 * size)));
  const real = new Float64Array(nfft);
  const imag = new Float64Array(nfft);
  let windowSum = 0;
  let dc = 0;

  for (let i = 0; i < size; i++) {
    const weight = hann(i, size);
    dc += weight * samples[start + i];
    windowSum += weight;
  }
  dc /= windowSum || 1;
  for (let i = 0; i < size; i++) real[i] = hann(i, size) * (samples[start + i] - dc);
  fft(real, imag);

  const hzPerBin = sampleRate / nfft;
  const magnitude = new Float32Array(nfft / 2);
  const peaks: number[] = [];
  let power = 0;
  let weighted = 0;
  for (let i = 0; i < magnitude.length; i++) {
    const frequencyPower = real[i] ** 2 + imag[i] ** 2;
    power += frequencyPower;
    weighted += frequencyPower * i * hzPerBin;
    magnitude[i] = 2 * Math.sqrt(frequencyPower) / (windowSum || 1);
  }

  for (let i = Math.max(1, Math.ceil(25 / hzPerBin)); i < magnitude.length - 1; i++) {
    const mag = magnitude[i];
    if (mag > 0.0002 && mag > magnitude[i - 1] && mag >= magnitude[i + 1]) {
      peaks.push(i);
    }
  }
  peaks.sort((a, b) => magnitude[b] - magnitude[a]);

  const components = peaks.slice(0, 3).map(i => {
    const left = Math.log(magnitude[i - 1] || 1e-10);
    const middle = Math.log(magnitude[i]);
    const right = Math.log(magnitude[i + 1] || 1e-10);
    const offset = 0.5 * (left - right) / (left - 2 * middle + right);
    const hz = (i + offset) * hzPerBin;
    let r = 0;
    let q = 0;
    for (let j = 0; j < size; j++) {
      const sample = hann(j, size) * (samples[start + j] - dc);
      const angle = TAU * hz * j / sampleRate;
      r += sample * Math.cos(angle);
      q -= sample * Math.sin(angle);
    }
    return { hz, amplitude: 2 * Math.hypot(r, q) / windowSum, phase: Math.atan2(q, r) };
  });

  return {
    startSeconds: start / sampleRate,
    seconds: size / sampleRate,
    dc,
    components,
    magnitude,
    hzPerBin,
    centroid: power ? weighted / power : 0
  };
}

function downsample(samples: Samples, sourceRate: number, targetRate: number): Samples {
  const ratio = sourceRate / targetRate;
  const audio = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < audio.length; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.max(start + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += samples[j];
    audio[i] = sum / (end - start);
  }
  return audio;
}

function onsetBands(samples: Samples, sampleRate: number) {
  const rate = Math.min(8000, sampleRate);
  const audio = downsample(samples, sampleRate, rate);
  const n = 512;
  const hop = Math.max(1, Math.round(rate / 100));
  const frameRate = rate / hop;
  const frames = Math.max(0, Math.floor((audio.length - n) / hop) + 1);
  const boundaries = [30, 78, 160, 320, 680, 1450, 3000, 4000];
  const bands = boundaries.slice(1).map(() => new Float64Array(frames));
  const old = new Float64Array(bands.length);
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  const window = Float64Array.from(real, (_, i) => hann(i, n));
  for (let frame = 0; frame < frames; frame++) {
    imag.fill(0);
    const start = frame * hop;
    for (let i = 0; i < n; i++) real[i] = audio[start + i] * window[i];
    fft(real, imag);
    for (let band = 0; band < bands.length; band++) {
      const left = Math.ceil(boundaries[band] * n / rate);
      const right = Math.min(n / 2, Math.ceil(boundaries[band + 1] * n / rate));
      let power = 0;
      for (let i = left; i < right; i++) power += real[i] ** 2 + imag[i] ** 2;
      const energy = Math.log1p(0.9 * power);
      bands[band][frame] = frame === 0 ? 0 : Math.max(0, energy - old[band]);
      old[band] = energy;
    }
  }
  return { bands, frameRate };
}

function correlations(onsets: Float64Array, maxLag: number) {
  const mean = onsets.reduce((sum, value) => sum + value, 0) / onsets.length;
  const centered = onsets.map(value => value - mean);
  const result = new Float64Array(maxLag + 1);
  for (let lag = 1; lag <= maxLag; lag++) {
    let cross = 0;
    let left = 0;
    let right = 0;
    for (let i = lag; i < centered.length; i++) {
      const x = centered[i];
      const y = centered[i - lag];
      cross += x * y;
      left += x * x;
      right += y * y;
    }
    result[lag] = cross / (Math.sqrt(left * right) || 1);
  }
  return result;
}

export function estimateTempo(samples: Samples, sampleRate: number, { minBpm, maxBpm }: StudioConfig['analysis']): TempoCandidate[] {
  if (samples.length < 2.5 * sampleRate || signalStats(samples).rms < 0.0002) return [];
  const { bands, frameRate } = onsetBands(samples, sampleRate);
  const minLag = Math.floor(60 * frameRate / maxBpm);
  const maxLag = Math.ceil(60 * frameRate / minBpm);
  const curves = bands.map(band => correlations(band, 2 * maxLag + 1));
  const scores = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    const perBand = curves.map(curve => curve[lag] + 0.18 * (curve[2 * lag] || 0));
    perBand.sort((a, b) => b - a);
    scores[lag] = (perBand[0] + perBand[1] + perBand[2]) / 3;
  }

  const candidates: TempoCandidate[] = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    const score = scores[lag];
    if (score < 0.21 || score <= scores[lag - 1] || score < scores[lag + 1]) continue;
    const refined = lag + 0.5 * (scores[lag - 1] - scores[lag + 1])
      / (scores[lag - 1] - 2 * score + scores[lag + 1]);
    const bpm = Math.round(60 * frameRate / refined);
    if (bpm >= minBpm && bpm <= maxBpm) candidates.push({ bpm, score });
  }
  // A two- or three-hit repeat can score above the shorter pulse in an ACF.
  const independent = candidates.filter(item => !candidates.some(faster => {
    const ratio = faster.bpm / item.bpm;
    const multiple = Math.round(ratio);
    return multiple >= 2 && Math.abs(ratio - multiple) < 0.055 && faster.score >= 0.77 * item.score;
  }));
  independent.sort((a, b) => b.score - a.score);
  const distinct: TempoCandidate[] = [];
  for (const item of independent) {
    if (item.score >= 0.67 * independent[0].score &&
        distinct.every(other => Math.abs(item.bpm / other.bpm - 1) > 0.055)) distinct.push(item);
    if (distinct.length === 3) break;
  }
  return distinct;
}

export function suggestPreset(result: { window: SpectrumWindow; stats: SignalStats; tempos: TempoCandidate[] }, config: StudioConfig): string | null {
  if (result.stats.rms < 0.002) return null;
  const tone = result.window.components[0]?.hz;
  const periodic = result.tempos.length > 0;
  if (!tone && !periodic) return null;
  const options = config.presets.filter(preset => preset.match.periodic === periodic);
  const distance = (preset: Preset) => {
    const toneError = tone ? Math.abs(Math.log2(tone / preset.match.toneHz)) : 0;
    const { bpm, beats, bassHits, accentHits } = presetState(config, preset).settings;
    const pulseRates = [bpm, bpm * bassHits / beats, bpm * accentHits / beats];
    let tempoError = 0;
    for (const { bpm: estimate } of result.tempos) {
      tempoError += Math.min(...pulseRates.map(rate => Math.abs(Math.log2(estimate / rate))));
    }
    return 0.35 * toneError + tempoError / Math.max(1, result.tempos.length);
  };
  const sorted = options.sort((a, b) => distance(a) - distance(b));
  return sorted.length ? sorted[0].id : null;
}
