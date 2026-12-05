import type { PlotMode, Samples, SignalRecord, WaveformOverview } from './types.ts';

type Tick = [position: number, label: string];

export function waveformOverview(samples: Samples, columns = 1400): WaveformOverview {
  const size = Math.min(columns, samples.length);
  const lower = new Float32Array(size);
  const upper = new Float32Array(size);
  for (let column = 0; column < size; column++) {
    const start = Math.floor(column * samples.length / size);
    const end = Math.floor((column + 1) * samples.length / size);
    let min = 1;
    let max = -1;
    for (let i = start; i < end; i++) {
      min = Math.min(min, samples[i]);
      max = Math.max(max, samples[i]);
    }
    lower[column] = min;
    upper[column] = max;
  }
  return { lower, upper };
}

function chart(canvas: HTMLCanvasElement) {
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const pixelWidth = Math.round(ratio * bounds.width);
  const pixelHeight = Math.round(ratio * bounds.height);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }

  const context = canvas.getContext('2d');
  if (!context) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  const css = getComputedStyle(canvas);
  const color = (name: string) => css.getPropertyValue('--' + name).trim();
  return {
    context,
    left: 42,
    top: 10,
    width: Math.max(1, bounds.width - 56),
    height: Math.max(1, bounds.height - 35),
    line: color('accent'),
    grid: color('border'),
    label: color('quiet'),
    wash: color('accent-bg'),
    marker: color('ochre')
  };
}

type Chart = NonNullable<ReturnType<typeof chart>>;

function axes(area: Chart, xTicks: Tick[], yTicks: Tick[]) {
  const { context: ctx, left, top, width, height } = area;
  ctx.font = '10px ui-monospace, monospace';
  ctx.lineWidth = 1;
  ctx.textBaseline = 'middle';
  for (const [value, label] of yTicks) {
    const y = top + height * value;
    ctx.strokeStyle = area.grid;
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(left + width, y);
    ctx.stroke();
    ctx.fillStyle = area.label;
    ctx.textAlign = 'right';
    ctx.fillText(label, left - 5, y);
  }
  for (const [value, label] of xTicks) {
    const x = left + width * value;
    ctx.strokeStyle = area.grid;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, top + height);
    ctx.stroke();
    ctx.fillStyle = area.label;
    ctx.textAlign = value === 1 ? 'right' : value === 0 ? 'left' : 'center';
    ctx.fillText(label, x, top + height + 13);
  }
}

function waveform(area: Chart, record: SignalRecord, detail: boolean, playhead: number | null, scopeSeconds: number, showFit: boolean) {
  const { context: ctx, left, top, width, height } = area;
  const seconds = record.samples.length / record.sampleRate;
  const span = detail ? Math.min(scopeSeconds, seconds - record.cursor) : seconds;
  const start = detail ? record.cursor : 0;
  const amp = Math.max(0.12, Math.ceil(record.stats.peak * 10) / 10);
  const x = (time: number) => left + width * (time - start) / span;
  const y = (value: number) => top + height * (0.5 - 0.5 * value / amp);
  if (!detail) {
    const visibleWidth = width * record.window.seconds / span;
    ctx.fillStyle = area.wash;
    ctx.fillRect(x(record.cursor), top, Math.min(visibleWidth, width), height);
  }

  const ticks = Array.from({ length: 5 }, (_, i): Tick => [i / 4, (start + span * i / 4).toFixed(detail ? 2 : 1) + 's']);
  axes(area, ticks, [[0, amp.toFixed(1)], [0.5, '0'], [1, '−' + amp.toFixed(1)]]);
  ctx.beginPath();
  ctx.strokeStyle = area.line;
  ctx.lineWidth = detail ? 1.35 : 1;

  if (detail) {
    const count = Math.max(2, Math.round(width * 1.6));
    for (let i = 0; i < count; i++) {
      const time = start + span * i / (count - 1);
      const value = record.samples[Math.min(record.samples.length - 1, Math.round(time * record.sampleRate))];
      if (i) ctx.lineTo(x(time), y(value));
      else ctx.moveTo(x(time), y(value));
    }
  } else {
    const { lower, upper } = record.overview;
    for (let i = 0; i < lower.length; i++) {
      const px = left + width * i / Math.max(1, lower.length - 1);
      ctx.moveTo(px, y(lower[i]));
      ctx.lineTo(px, y(upper[i]));
    }
  }
  ctx.stroke();

  if (detail && showFit && Math.abs(start - record.window.startSeconds) < 1 / record.sampleRate) {
    const points = Math.max(2, Math.round(width * 1.6));
    ctx.beginPath();
    ctx.strokeStyle = area.marker;
    ctx.setLineDash([4, 3]);
    for (let i = 0; i < points; i++) {
      const t = span * i / (points - 1);
      const sum = record.window.components.reduce((value, part) =>
        value + part.amplitude * Math.cos(2 * Math.PI * part.hz * t + part.phase), 0);
      if (i) ctx.lineTo(x(start + t), y(sum));
      else ctx.moveTo(x(start + t), y(sum));
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (playhead != null && playhead >= start && playhead <= start + span) {
    ctx.beginPath();
    ctx.strokeStyle = area.marker;
    ctx.lineWidth = 1.35;
    ctx.moveTo(x(playhead), top);
    ctx.lineTo(x(playhead), top + height);
    ctx.stroke();
  }
}

function spectrum(area: Chart, { window, sampleRate }: SignalRecord) {
  const { context: ctx, left, top, width, height } = area;
  const low = 25;
  const high = Math.min(14000, sampleRate / 2);
  const octaves = Math.log2(high / low);
  if (octaves <= 0) return;
  const x = (hz: number) => Math.log2(hz / low) / octaves;
  const freqTicks = [30, 100, 300, 1000, 3000, 10000].filter(hz => hz < high)
    .map((hz): Tick => [x(hz), hz >= 1000 ? hz / 1000 + 'k' : String(hz)]);
  axes(area, freqTicks, [[0, '0'], [.25, '−24'], [.5, '−48'], [.75, '−72'], [1, '−96']]);
  ctx.beginPath();
  ctx.moveTo(left, top + height);
  const size = Math.max(1, Math.round(width));
  for (let i = 0; i <= size; i++) {
    const hz = low * 2 ** (octaves * i / size);
    const bin = Math.min(window.magnitude.length - 1, Math.round(hz / window.hzPerBin));
    const db = Math.max(-96, Math.min(0, 20 * Math.log10(window.magnitude[bin] || 1e-10)));
    ctx.lineTo(left + width * i / size, top - height * db / 96);
  }
  ctx.lineTo(left + width, top + height);
  ctx.closePath();
  ctx.fillStyle = area.wash;
  ctx.fill();
  ctx.strokeStyle = area.line;
  ctx.stroke();
}

export function drawSignal(canvas: HTMLCanvasElement, record: SignalRecord | null, mode: PlotMode, playhead: number | null, scopeSeconds: number, showFit: boolean) {
  const area = chart(canvas);
  if (!area) return;
  if (!record) {
    axes(area, [[0, '0s'], [.5, ''], [1, '']], [[0, '1'], [.5, '0'], [1, '−1']]);
    return;
  }
  if (mode === 'spectrum') spectrum(area, record);
  else waveform(area, record, mode === 'scope', playhead, scopeSeconds, showFit);
}
