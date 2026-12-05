export type SettingKey = 'bpm' | 'seconds' | 'bassHits' | 'accentHits' | 'beats' | 'bassHz' | 'flutterHz' | 'level';
export type Settings = Record<SettingKey, number>;
export type Hit = readonly [position: number, strength: number];

interface LayerBase {
  id: string;
  label: string;
  detail: string;
  color: string;
  rms: number;
  level: number;
}

export interface HitLayer extends LayerBase {
  kind: 'hits';
  control: 'bassHits' | 'accentHits';
  voice: string;
  pickup?: { voice: string; offset: number; gain: number };
}

export interface ToneLayer extends LayerBase {
  kind: 'tones';
  partials: readonly (readonly [hz: number, gain: number, phase: number])[];
  swellSeconds: number;
  swellDepth: number;
  beatDepth?: number;
  flutterControl?: SettingKey;
  flutterDepth?: number;
  transpose?: boolean;
}

export interface NoiseLayer extends LayerBase {
  kind: 'noise';
  cutoffHz: number;
}

export type Layer = HitLayer | ToneLayer | NoiseLayer;

interface PartialOscillator {
  hz?: number;
  ratio?: number;
  phase?: number;
  drop: number;
  tau: number;
  gain: number;
  attack: number;
  decay: number;
}

export interface PercussionVoice {
  seconds: number;
  partials: PartialOscillator[];
  noise?: { lowHz: number; highHz: number; gain: number; attack: number; decay: number };
}

export interface Preset {
  id: string;
  name: string;
  tag: string;
  color: string;
  detail: string;
  settings: Partial<Settings>;
  mix?: Record<string, number>;
  patterns?: Record<string, readonly Hit[]>;
  match: { toneHz: number; periodic: boolean };
}

interface Control {
  id: SettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  unit?: string;
}

export interface StudioConfig {
  audio: { sampleRate: number; seed: number; ceiling: number; rootHz: number };
  capture: { maxSeconds: number; maxBytes: number };
  analysis: { minBpm: number; maxBpm: number; scopeSeconds: number };
  controls: Control[];
  layerLevels: { max: number; enabled: number };
  layers: Layer[];
  voices: Record<string, PercussionVoice>;
  presets: Preset[];
}

export interface MixState {
  settings: Settings;
  levels: Record<string, number>;
  muted: Record<string, boolean>;
  presetId: string;
}

export interface Timing {
  cycleFrames: number;
  repeats: number;
  frames: number;
  seconds: number;
}

export type Samples = Float32Array<ArrayBuffer>;

export interface AudioClip {
  samples: Samples;
  sampleRate: number;
  originalSeconds?: number;
}

export interface Recording {
  stop(): void;
  result: Promise<AudioClip>;
}

export interface Component {
  hz: number;
  amplitude: number;
  phase: number;
}

export interface SpectrumWindow {
  startSeconds: number;
  seconds: number;
  dc: number;
  components: Component[];
  magnitude: Samples;
  hzPerBin: number;
  centroid: number;
}

export interface SignalStats {
  peak: number;
  rms: number;
}

export interface TempoCandidate {
  bpm: number;
  score: number;
}

export interface AnalysisResult {
  window: SpectrumWindow;
  stats: SignalStats;
  tempos: TempoCandidate[];
  suggestion: string | null;
}

export interface RenderedAudio extends AudioClip {
  timing: Timing;
}

export interface WaveformOverview {
  lower: Samples;
  upper: Samples;
}

export interface SignalRecord extends AudioClip {
  window: SpectrumWindow;
  stats: SignalStats;
  overview: WaveformOverview;
  cursor: number;
  name?: string;
  tempos?: TempoCandidate[];
  suggestion?: string | null;
}

export type SignalSource = 'mix' | 'clip';
export type PlotMode = 'wave' | 'scope' | 'spectrum';

export interface DspRequests {
  render: { config: StudioConfig; state: MixState };
  analyze: AudioClip & { config: StudioConfig };
  window: AudioClip & { fromSeconds: number };
}

export interface DspResults {
  render: RenderedAudio & { window: SpectrumWindow; stats: SignalStats };
  analyze: AnalysisResult;
  window: { window: SpectrumWindow };
}

export type DspTask = keyof DspRequests;
export type DspRequest = {
  [Task in DspTask]: DspRequests[Task] & { id: number; type: Task };
}[DspTask];

export type DspResponse = {
  [Task in DspTask]: DspResults[Task] & { id: number; type: Task };
}[DspTask] | { id: number; error: string };
