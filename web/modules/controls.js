const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

export function mountControls(config, onChange, onLevel, onMute, onPreset) {
  const rangeInputs = {};
  const layerInputs = {};
  const presets = {};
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
    value.htmlFor = input.id;
    header.append(el('span', '', field.label), value);
    label.append(header, input);
    input.addEventListener('input', () => onChange(field.id, input.valueAsNumber));
    (quickIds.has(field.id) ? quick : advanced).append(label);
    rangeInputs[field.id] = { input, value };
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
    value.htmlFor = input.id;
    row.append(label, input, value);
    document.getElementById('layers').append(row);
    layerInputs[layer.id] = { row, enabled, input, value };
  }

  for (const preset of config.presets) {
    const button = el('button', 'preset');
    button.type = 'button';
    button.style.setProperty('--layer-color', 'var(--' + preset.color + ')');
    button.title = preset.detail;
    button.append(el('span', 'preset-tag', preset.tag), el('strong', '', preset.name));
    button.addEventListener('click', () => onPreset(preset.id));
    document.getElementById('presets').append(button);
    presets[preset.id] = button;
  }

  return state => {
    for (const field of config.controls) {
      const { input, value } = rangeInputs[field.id];
      input.value = state.settings[field.id];
      value.textContent = input.value + (field.unit ? ' ' + field.unit : '');
    }
    for (const layer of config.layers) {
      const { row, enabled, input, value } = layerInputs[layer.id];
      input.value = state.levels[layer.id];
      enabled.checked = !state.muted[layer.id] && state.levels[layer.id] > 0;
      row.dataset.muted = String(!enabled.checked);
      value.textContent = input.value + '%';
    }
    for (const preset of config.presets) {
      presets[preset.id].setAttribute('aria-pressed', String(preset.id === state.presetId));
    }
  };
}

export function showRhythm(container, devices) {
  const rows = devices.map(({ layer, events, muted }) => {
    const row = el('div', 'rhythm-row');
    row.style.setProperty('--layer-color', 'var(--' + layer.color + ')');
    const track = el('div', 'track-line');
    track.setAttribute('aria-hidden', 'true');
    if (!muted) {
      for (const [position, strength] of events) {
        const dot = el('i', 'step-dot');
        dot.style.left = (100 * position) + '%';
        dot.style.opacity = 0.45 + 0.55 * strength;
        track.append(dot);
      }
    }
    const info = muted ? 'Muted' : String(events.length) + ' hits';
    row.append(el('span', 'subtle', layer.label + ' · ' + info), track);
    return row;
  });
  container.replaceChildren(...rows);
}
