import type { Hit, HitLayer, MixState, SettingKey, StudioConfig } from './types.ts';

const el = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className?: string, text?: string) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function mountControls(
  config: StudioConfig,
  onChange: (id: SettingKey, value: number) => void,
  onLevel: (id: string, level: number) => void,
  onMute: (id: string, muted: boolean) => void,
  onPreset: (id: string) => void
) {
  const rangeInputs = new Map<SettingKey, { input: HTMLInputElement; value: HTMLOutputElement }>();
  const layerInputs = new Map<string, { row: HTMLDivElement; enabled: HTMLInputElement; input: HTMLInputElement; value: HTMLOutputElement }>();
  const presets = new Map<string, HTMLButtonElement>();
  const quickIds = new Set(['bpm', 'seconds']);
  const quick = document.getElementById('quick-controls');
  const advanced = document.getElementById('advanced-controls');
  for (const field of config.controls) {
    const label = el('label', 'range-card');
    const header = el('span', 'range-label');
    const input = el('input');
    input.type = 'range';
    input.id = 'control-' + field.id;
    Object.assign(input, { min: field.min, max: field.max, step: field.step, value: field.value });
    const value = el('output');
    value.htmlFor.value = input.id;
    header.append(el('span', '', field.label), value);
    label.append(header, input);
    input.addEventListener('input', () => onChange(field.id, input.valueAsNumber));
    (quickIds.has(field.id) ? quick : advanced)?.append(label);
    rangeInputs.set(field.id, { input, value });
  }

  for (const layer of config.layers) {
    const row = el('div', 'layer');
    row.style.setProperty('--layer-color', 'var(--' + layer.color + ')');
    const label = el('label', 'check');
    const enabled = el('input');
    enabled.type = 'checkbox';
    enabled.addEventListener('change', () => onMute(layer.id, !enabled.checked));
    label.append(enabled, el('span', 'layer-name', layer.label));
    label.title = layer.detail;
    const input = el('input');
    input.id = 'level-' + layer.id;
    input.type = 'range';
    Object.assign(input, { min: 0, max: config.layerLevels.max, step: 1 });
    input.setAttribute('aria-label', layer.label + ' level');
    input.addEventListener('input', () => onLevel(layer.id, input.valueAsNumber));
    const value = el('output');
    value.htmlFor.value = input.id;
    row.append(label, input, value);
    document.getElementById('layers')?.append(row);
    layerInputs.set(layer.id, { row, enabled, input, value });
  }

  for (const preset of config.presets) {
    const button = el('button', 'preset');
    button.type = 'button';
    button.style.setProperty('--layer-color', 'var(--' + preset.color + ')');
    button.title = preset.detail;
    button.append(el('span', 'preset-tag', preset.tag), el('strong', '', preset.name));
    button.addEventListener('click', () => onPreset(preset.id));
    document.getElementById('presets')?.append(button);
    presets.set(preset.id, button);
  }

  return (state: MixState) => {
    for (const field of config.controls) {
      const control = rangeInputs.get(field.id);
      if (!control) continue;
      const { input, value } = control;
      input.value = String(state.settings[field.id]);
      value.textContent = input.value + (field.unit ? ' ' + field.unit : '');
    }
    for (const layer of config.layers) {
      const control = layerInputs.get(layer.id);
      if (!control) continue;
      const { row, enabled, input, value } = control;
      input.value = String(state.levels[layer.id]);
      enabled.checked = !state.muted[layer.id] && state.levels[layer.id] > 0;
      row.dataset.muted = String(!enabled.checked);
      value.textContent = input.value + '%';
    }
    for (const preset of config.presets) {
      presets.get(preset.id)?.setAttribute('aria-pressed', String(preset.id === state.presetId));
    }
  };
}

export function showRhythm(container: HTMLElement, devices: { layer: HitLayer; events: readonly Hit[]; muted: boolean }[]) {
  const rows = devices.map(({ layer, events, muted }) => {
    const row = el('div', 'rhythm-row');
    row.style.setProperty('--layer-color', 'var(--' + layer.color + ')');
    const track = el('div', 'track-line');
    track.setAttribute('aria-hidden', 'true');
    if (!muted) {
      for (const [position, strength] of events) {
        const dot = el('i', 'step-dot');
        dot.style.left = (100 * position) + '%';
        dot.style.opacity = String(0.45 + 0.55 * strength);
        track.append(dot);
      }
    }
    const info = muted ? 'Muted' : String(events.length) + ' hits';
    row.append(el('span', 'subtle', layer.label + ' · ' + info), track);
    return row;
  });
  container.replaceChildren(...rows);
}
