import { presetState } from './synth.ts';
import type { MixState, Settings, StudioConfig } from './types.ts';

const storageKey = 'sideband-saved-mixes-v1';
export const maxSettingsBytes = 128 * 1024;

export interface SavedMix {
  version: 1;
  id: string;
  name: string;
  createdAt: string;
  presetId: string;
  settings: Settings;
  levels: Record<string, number>;
  muted: Record<string, boolean>;
  loop: boolean;
}

export function makeSavedMix(name: string, state: MixState, loop: boolean): SavedMix {
  return {
    version: 1,
    id: Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join(''),
    name: name.trim().slice(0, 80),
    createdAt: new Date().toISOString(),
    presetId: state.presetId,
    settings: { ...state.settings },
    levels: { ...state.levels },
    muted: { ...state.muted },
    loop
  };
}

export function settingsFilename(mix: SavedMix): string {
  const stamp = new Date(mix.createdAt).toISOString().replace('T', '_').replace(/[:.]/g, '-');
  const label = mix.name.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'mix';
  return stamp + '_' + label + '_' + mix.id + '.json';
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Choose a Sideband settings file.');
  return value as Record<string, unknown>;
}

function numberValue(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error('This mix has a setting outside the supported range.');
  }
  return value;
}

function decodeMix(value: unknown, config: StudioConfig): SavedMix {
  const data = object(value);
  const { version, id, name, createdAt, presetId, loop } = data;
  if (version !== 1 || typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) ||
      typeof name !== 'string' || !name.trim() || name.length > 80 ||
      typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) || typeof loop !== 'boolean') {
    throw new Error('Choose a Sideband settings file.');
  }
  const preset = config.presets.find(item => item.id === presetId);
  if (!preset) throw new Error('This mix requires a different Sideband premix library.');
  const defaults = presetState(config, preset);
  const settings = object(data.settings);
  const levels = object(data.levels);
  const muted = object(data.muted);
  for (const { id: key, min, max } of config.controls) {
    defaults.settings[key] = numberValue(settings[key], defaults.settings[key], min, max);
  }
  for (const { id: key } of config.layers) {
    defaults.levels[key] = numberValue(levels[key], defaults.levels[key], 0, config.layerLevels.max);
    defaults.muted[key] = muted[key] === true;
  }
  return { version, id, name, createdAt, presetId: preset.id, loop,
    settings: defaults.settings, levels: defaults.levels, muted: defaults.muted };
}

export function parseSettings(json: string, config: StudioConfig): SavedMix {
  return decodeMix(JSON.parse(json) as unknown, config);
}

export function restoreSavedMix(saved: SavedMix, config: StudioConfig): MixState {
  const preset = config.presets.find(item => item.id === saved.presetId);
  if (!preset) throw new Error('This mix requires a different Sideband premix library.');
  return { ...presetState(config, preset), settings: { ...saved.settings }, levels: { ...saved.levels }, muted: { ...saved.muted } };
}

export function readSavedMixes(config: StudioConfig): SavedMix[] {
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as unknown;
    if (!Array.isArray(entries)) return [];
    return entries.flatMap(entry => {
      try { return [decodeMix(entry, config)]; }
      catch { return []; }
    });
  } catch {
    return [];
  }
}

export function writeSavedMixes(mixes: SavedMix[]): boolean {
  try {
    localStorage.setItem(storageKey, JSON.stringify(mixes));
    return true;
  } catch {
    return false;
  }
}
