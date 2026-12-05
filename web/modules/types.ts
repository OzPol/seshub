export type SettingKey = 'bpm' | 'seconds' | 'bassHits' | 'accentHits' | 'beats' | 'bassHz' | 'flutterHz' | 'level'
  | 'swing' | 'transpose' | 'cutoffHz' | 'echo' | 'room' | 'transitionMs'
  | 'reverbOn' | 'reverbProfile' | 'reverbSize' | 'reverbWidth' | 'reverbDamp' | 'reverbLowCut' | 'reverbHighCut'
  | 'clarityOn' | 'clarityProfile' | 'clarity' | 'presence'
  | 'duckOn' | 'duckProfile' | 'duckAmount' | 'duckBeats'
  | 'rotaryOn' | 'rotaryTreble' | 'rotaryBass' | 'rotaryBalance' | 'rotaryMix'
  | 'crushOn' | 'crushBits' | 'crushRate';
export type Settings = Record<SettingKey, number>;
export type Hit = readonly [position: number, strength: number, voice?: string];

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

export interface NoteScore {
  voice: string;
  notes: readonly (readonly [start: number, length: number, midi: number, strength: number])[];
}

export interface ScoreLayer extends LayerBase {
  kind: 'score';
  score: NoteScore;
}

export interface NoteVoice {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
  partials: readonly (readonly [ratio: number, gain: number, damping?: number])[];
  vibrato?: { hz: number; depth: number };
  formants?: readonly (readonly [hz: number, width: number, gain: number])[];
}

export type Layer = HitLayer | ToneLayer | NoiseLayer | ScoreLayer;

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
  phraseCycles?: number;
  mix?: Record<string, number>;
  patterns?: Record<string, readonly Hit[]>;
  scores?: Record<string, NoteScore>;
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
  choices?: readonly (readonly [value: number, label: string])[];
}

export interface StudioConfig {
  audio: { sampleRate: number; seed: number; ceiling: number; rootHz: number };
  capture: { maxSeconds: number; maxBytes: number };
  analysis: { minBpm: number; maxBpm: number; scopeSeconds: number };
  controls: Control[];
  layerLevels: { max: number; enabled: number };
  layers: Layer[];
  voices: Record<string, PercussionVoice>;
  noteVoices: Record<string, NoteVoice>;
  effects: {
    echoBeats: number;
    echoWeights: number[];
    roomTaps: readonly (readonly [seconds: number, gain: number])[];
    rack: { id: string; label: string; toggle: SettingKey; controls: SettingKey[] }[];
  };
  presets: Preset[];
}

export interface MixState {
  settings: Settings;
  levels: Record<string, number>;
  muted: Record<string, boolean>;
  presetId: string;
  phraseCycles: number;
  scores: Record<string, NoteScore>;
}

export interface Timing {
  cycleFrames: number;
  repeats: number;
  frames: number;
  seconds: number;
}

export type Samples = Float32Array<ArrayBuffer>;
export type Stereo = readonly [left: Samples, right: Samples];

export interface AudioClip {
  samples: Samples;
  sampleRate: number;
  stereo?: Stereo;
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
