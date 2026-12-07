// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

export function sceneControls(host, session, report, restart, presets = []) {
  const { controls, manifest } = session;
  const disposers = [];
  const slider = (label, value, min, max, step, change, format = (n) => n.toFixed(1)) => {
    const row = document.createElement('label'); row.className = 'browser-demo-slider';
    const title = document.createElement('span'); title.textContent = label;
    const output = document.createElement('output');
    const input = document.createElement('input'); input.type = 'range';
    Object.assign(input, { min, max, step, value });
    const refresh = () => { output.value = format(Number(input.value)); };
    input.addEventListener('input', () => { refresh(); change(Number(input.value)); });
    refresh(); row.append(title, output, input); host.append(row);
    return { input, refresh };
  };
  const hint = (text) => { const node = document.createElement('small'); node.textContent = text; host.append(node); };
  if (controls.material) {
    const buttons = [], materialSliders = [], group = document.createElement('div'); group.className = 'browser-demo-material-presets';
    const sync = () => {
      for (const { button, values } of buttons) button.setAttribute('aria-pressed', String(values.every((n, i) =>
        Math.abs(n - controls.material[i]) <= 1e-6 * Math.max(1, Math.abs(n)))));
    };
    for (const preset of manifest.preview?.materialPresets || []) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = preset.name;
      button.style.setProperty('--material-color', preset.color || '#76b900');
      button.addEventListener('click', () => {
        session.set('material', preset.values); session.viewer.setParticleColor(preset.color || '#e8f0ec');
        for (const { control, index } of materialSliders) { control.input.value = controls.material[index]; control.refresh(); }
        sync();
        report('Material updated. Reset to repeat the shot.');
      });
      group.append(button); buttons.push({ button, values: preset.values });
    }
    host.append(group);
    const materialParameters = manifest.preview?.materialControls || [
      { label: 'Hardening', index: 4, minimum: 0, maximum: 5, step: .1 },
    ];
    for (const parameter of materialParameters) {
      const index = parameter.index;
      if (!Number.isInteger(index) || index < 0 || index >= controls.material.length) continue;
      const control = slider(parameter.label, controls.material[index], parameter.minimum ?? parameter.min,
        parameter.maximum ?? parameter.max, parameter.step, (value) => {
          const values = controls.material.slice(); values[index] = value; session.set('material', values); sync();
        }, (value) => value.toPrecision(3));
      materialSliders.push({ control, index });
    }
    sync();
  }
  if (controls.launch_speed) slider('Next shot speed (m/s)', controls.launch_speed[0], 0, 5, .1,
    (value) => session.set('launch_speed', [value]));
  const parameters = session.parameters.length ? session.parameters : [
    { binding: 'bending', label: 'Bending stiffness', min: .001, max: 10, step: .001, scale: 'log10' },
    { binding: 'gravity', label: 'Gravity (m/s²)', min: 0, max: 20, step: .1 },
  ];
  const presetGroup = document.createElement('div');
  const presetButtons = [], parameterSliders = new Map();
  const syncPresets = () => {
    for (const { button, values } of presetButtons) {
      const selected = Object.entries(values).every(([name, value]) =>
        Math.abs(controls[name][0] - value) <= Math.max(1, Math.abs(value)) * 1e-6);
      button.setAttribute('aria-pressed', String(selected));
    }
  };
  if (session.controller) session.controller.mount(host, slider, restart);
  for (const parameter of session.controller ? [] : parameters) {
    const { binding, label } = parameter;
    if (['material', 'launch_speed', 'force'].includes(binding) || !controls[binding]) continue;
    const index = parameter.index || 0;
    const min = parameter.min ?? parameter.minimum, max = parameter.max ?? parameter.maximum;
    const logarithmic = parameter.scale === 'log10';
    if (!Number.isFinite(min) || !Number.isFinite(max) || !(max > min) || (logarithmic && min <= 0)) continue;
    const control = slider(label || binding, logarithmic ? Math.log10(controls[binding][index]) : controls[binding][index],
      logarithmic ? Math.log10(min) : min, logarithmic ? Math.log10(max) : max,
      logarithmic ? .02 : parameter.step || (max-min)/100, (value) => {
        const values = controls[binding].slice(); values[index] = logarithmic ? 10 ** value : value;
        session.set(binding, values); syncPresets();
      }, (value) => (logarithmic ? 10 ** value : value).toPrecision(3));
    parameterSliders.set(binding, { ...control, logarithmic });
  }
  for (const { label, description, values } of presets) {
    const bindings = Object.entries(values);
    if (!bindings.every(([name, value]) => parameterSliders.has(name) && Number.isFinite(value))) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = description;
    button.addEventListener('click', () => {
      for (const [name, value] of bindings) {
        session.set(name, [value]);
        const control = parameterSliders.get(name);
        control.input.value = control.logarithmic ? Math.log10(value) : value;
        control.refresh();
      }
      syncPresets();
      void restart();
    });
    presetButtons.push({ button, values });
    presetGroup.append(button);
  }
  if (presetButtons.length) {
    presetGroup.className = 'browser-demo-material-presets';
    presetGroup.setAttribute('role', 'group');
    presetGroup.setAttribute('aria-label', 'Material presets');
    host.prepend(presetGroup);
  }
  syncPresets();
  if (session.demo.kind === 'cloth_bending') hint('Bending changes the middle cloth. The outer cloths are fixed references.');
  if (session.cartpole) {
    const limit = session.demo.perturbationLimit;
    const force = slider('Push cart', 0, -limit, limit, 5,
      (value) => { session.perturbation = -value; }, (value) => `${value < 0 ? '+' : value > 0 ? '−' : ''}${Math.abs(value)} N`);
    const release = () => { force.input.value = 0; session.perturbation = 0; force.refresh(); };
    for (const event of ['pointerup', 'pointercancel', 'keyup', 'blur']) force.input.addEventListener(event, release);
    disposers.push(release);
    hint('Hold to perturb the cart. Release to let the pretrained policy recover.');
  }
  return () => { disposers.forEach((dispose) => dispose()); host.replaceChildren(); };
}
