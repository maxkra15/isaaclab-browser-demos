// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { demos } from '../demos.js';
import { loadGroundViewer } from './browser-ground.js';
import { loadBinaryFiles, loadSimulation } from './browser-simulation.js';

function actionIcon(name) {
  const paths = {
    play: '<path d="m8 5 11 7-11 7z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8 5v14M16 5v14" stroke-width="3.5"/>',
    reset: '<path d="M4 10a8 8 0 1 1 1 8M4 4v6h6"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('browser-demo-icon');
  svg.dataset.icon = name;
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = paths[name];
  return svg;
}

function rotateInverse(q, v) {
  const [x, y, z, w] = q;
  const tx = 2 * (-y * v[2] + z * v[1]);
  const ty = 2 * (-z * v[0] + x * v[2]);
  const tz = 2 * (-x * v[1] + y * v[0]);
  return [v[0] + w * tx - y * tz + z * ty,
    v[1] + w * ty - z * tx + x * tz,
    v[2] + w * tz - x * ty + y * tx];
}

class DensePolicy {
  static async load(url, description) {
    const chunks = (await loadBinaryFiles(url, description.files || [description.file], 'Policy'))
      .map((data) => new Float32Array(data));
    const weights = new Float32Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
    let cursor = 0;
    for (const chunk of chunks) { weights.set(chunk, cursor); cursor += chunk.length; }
    const final = description.layers.at(-1);
    if (weights.length !== final.offset + final.rows * (final.columns + 1)) {
      throw new Error('Policy weight size does not match its manifest');
    }
    return new DensePolicy(weights, description.layers);
  }

  constructor(weights, layers) {
    this.weights = weights;
    this.layers = layers;
  }

  run(observation) {
    let input = observation;
    for (let index = 0; index < this.layers.length; index += 1) {
      const { rows, columns, offset } = this.layers[index];
      if (input.length !== columns) throw new Error('Policy observation shape mismatch');
      const output = new Float32Array(rows);
      const biasOffset = offset + rows * columns;
      for (let row = 0; row < rows; row += 1) {
        let sum = this.weights[biasOffset + row];
        for (let column = 0; column < columns; column += 1) {
          sum += this.weights[offset + row * columns + column] * input[column];
        }
        output[row] = index === this.layers.length - 1 ? sum : (sum > 0 ? sum : Math.expm1(sum));
      }
      input = output;
    }
    return input;
  }
}

class IsaacLabBrowserDemo extends HTMLElement {
  connectedCallback() {
    if (this.observer) return;
    this.generation = (this.generation || 0) + 1;
    this.policyEpoch = (this.policyEpoch || 0) + 1;
    const generation = this.generation;
    this.visible = false;
    this.observer = new IntersectionObserver(([entry]) => {
      if (generation !== this.generation || !this.isConnected) return;
      this.visible = entry.isIntersecting;
      this.updateVisibility();
    });
    this.visibilityChanged = () => this.updateVisibility();
    document.addEventListener('visibilitychange', this.visibilityChanged);
    this.observer.observe(this);
  }

  updateVisibility() {
    if (!this.isConnected || !this.visible || document.hidden) {
      this.policyEpoch += 1;
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
      this.releaseControls?.();
      this.viewer?.releasePush?.();
      return;
    }
    if (!this.loading) this.loading = this.load(this.generation);
    else if (this.ready && !this.failed && !this.frameId && !this.inPolicyFrame) {
      this.previousTime = performance.now();
      this.frameId = requestAnimationFrame((time) => this.frame(time));
    }
  }

  disconnectedCallback() {
    this.generation += 1;
    this.policyEpoch += 1;
    this.ready = false;
    this.loadAbort?.abort();
    this.observer?.disconnect();
    this.observer = null;
    document.removeEventListener('visibilitychange', this.visibilityChanged);
    this.visibilityChanged = null;
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.releaseControls?.();
    window.removeEventListener('blur', this.releaseControls);
    this.releaseControls = null;
    this.plot?.dispose();
    this.plot = null;
    this.viewer?.dispose();
    this.viewer = null;
    this.policy?.dispose?.().catch(console.error);
    this.policy = null;
    this.simulation?.dispose();
    this.simulation = null;
    this.loading = null;
  }

  async load(generation) {
    this.dataset.state = 'loading';
    this.loadAbort?.abort();
    this.loadAbort = new AbortController();
    this.releaseControls?.();
    window.removeEventListener('blur', this.releaseControls);
    this.releaseControls = null;
    this.viewport = null;
    this.ready = false;
    this.failed = false;
    this.innerHTML = '<section class="browser-demo"><div class="browser-demo-head"><strong>Newton simulation</strong><span role="status">Loading…</span></div><div class="browser-demo-viewport"><canvas aria-label="Interactive Isaac Lab simulation" tabindex="0"></canvas></div><div class="browser-demo-controls"></div></section>';
    this.status = this.querySelector('[role="status"]');
    this.canvas = this.querySelector('canvas');
    this.viewport = this.querySelector('.browser-demo-viewport');
    try {
      const simulation = await loadSimulation(this.getAttribute('src'), this.getAttribute('wasm-src'), {
        signal: this.loadAbort.signal,
        webgpuSource: this.getAttribute('webgpu-src'),
      });
      if (this.generation !== generation) {
        simulation.dispose();
        return;
      }
      this.simulation = simulation;
      this.demo = this.simulation.manifest.isaacLabDemo;
      if (!this.demo || !demos.some((item) => item.id === this.demo.kind)) throw new Error('Unknown Isaac Lab demo');
      this.isManipulation = Boolean(this.demo.manualControl || demos.find((item) => item.id === this.demo.kind).manualControl);
      this.querySelector('.browser-demo').classList.add(`browser-demo-${this.demo.kind}`, `browser-demo-scene-${this.demo.scene || "default"}`);
      const title = this.getAttribute('demo-title') || this.demo.title;
      this.querySelector('.browser-demo-head strong').textContent = title;
      this.canvas.setAttribute('aria-label', `${title} interactive simulation`);
      if (this.demo.kind === 'pulley') {
        const { PulleyViewer } = await import('./pulley-viewer.js');
        const viewer = await PulleyViewer.load(this.canvas, this.simulation);
        if (this.generation !== generation) {
          viewer.dispose();
          return;
        }
        this.viewer = viewer;
      } else if (this.demo.viewer === 'rigid' || this.demo.kind === 'rigid_friction' || this.demo.kind === 'joint_pd') {
        const { RigidViewer } = await import('./rigid-viewer.js');
        const viewer = await loadGroundViewer(RigidViewer, this.canvas, this.simulation);
        if (this.generation !== generation) {
          viewer.dispose();
          return;
        }
        this.viewer = viewer;
        if (this.demo.kind === 'joint_pd') {
          const { JointPdPlot } = await import('./joint-pd-plot.js');
          if (this.generation !== generation) return;
          this.plot = new JointPdPlot(this.viewport);
        }
      } else if (this.demo.kind === 'cartpole') {
        const [{ CartpoleViewer }, policy] = await Promise.all([
          import('./cartpole-viewer.js'), DensePolicy.load(this.simulation.url, this.demo.policy),
        ]);
        if (this.generation !== generation) return;
        this.policy = policy;
        const viewer = await loadGroundViewer(CartpoleViewer, this.canvas, this.simulation);
        if (this.generation !== generation) {
          viewer.dispose();
          return;
        }
        this.viewer = viewer;
      } else if (!['stiffness', 'cloth_bending', 'mpm'].includes(this.demo.kind)) {
        const { RobotViewer } = await import('./robot-viewer.js');
        if (this.generation !== generation) return;
        const description = this.demo.policy;
        const policy = description?.format === 'onnx'
          ? await import('../policy.js').then(({ Policy }) => Policy.load(description, simulation.url, simulation))
          : description ? await DensePolicy.load(simulation.url, description) : null;
        if (this.generation !== generation) {
          await policy?.dispose?.();
          return;
        }
        this.policy = policy;
        const viewer = await RobotViewer.load(this.canvas, this.simulation);
        if (this.generation !== generation) {
          viewer.dispose();
          return;
        }
        this.viewer = viewer;
        if (!this.isManipulation && this.demo.policy?.format !== 'onnx') {
          this.command = this.demo.policyType === 'microduck' ? this.simulation.binding('command') : new Float32Array(3);
          this.previousAction = new Float32Array(this.demo.actionIndices?.length || this.demo.jointNames.length);
        }
      } else {
        const { StiffnessViewer } = await import('./stiffness-viewer.js');
        // A catch tub, when present, sits on the ground beneath its inner floor.
        const groundHeight = this.demo.kind === 'mpm' ? -(this.demo.tub?.thickness || 0) : 0;
        const viewer = await loadGroundViewer(StiffnessViewer, this.canvas, this.simulation, groundHeight);
        if (this.generation !== generation) {
          viewer.dispose();
          return;
        }
        this.viewer = viewer;
      }
      if (this.isManipulation) {
        const { FrankaControl } = await import('./franka-control.js');
        const catalogSource = demos.find((item) => item.id === this.demo.kind).manualControl;
        const source = this.demo.manualControl || !catalogSource
          ? new URL(this.demo.manualControl || 'manual-control.json', this.simulation.url)
          : new URL(catalogSource, new URL('../', import.meta.url));
        const control = await FrankaControl.load(this.simulation, source);
        if (this.generation !== generation) return;
        this.franka = control;
        this.controlMode = this.policy ? 'policy' : 'scripted';
        this.settleFranka();
      }
      this.tick = 0;
      this.elapsed = 0;
      if (this.demo.softDrag || this.demo.bodyDrag || this.franka) {
        const hint = document.createElement('small');
        hint.className = 'browser-demo-viewer-hint';
        hint.textContent = this.demo.bodyDrag
          ? this.demo.cameraPan ? 'Drag part · Drag background to orbit · Shift-drag to pan · Double-click to center'
            : 'Drag a loose part · Drag the background to orbit'
          : 'Drag the object to pull · Drag the scene to orbit';
        if (!this.franka) this.viewport.append(hint);
      }
      this.setupControls();
      this.assemblyComplete = false;
      this.assemblyProgress = null;
      if (this.demo.assemblyStatus) {
        this.assemblyProgress = document.createElement('output');
        this.assemblyProgress.className = 'browser-demo-assembly-progress';
        this.assemblyProgress.setAttribute('role', 'status');
        this.assemblyProgress.setAttribute('aria-live', 'polite');
        this.viewport.append(this.assemblyProgress);
      }
      if (this.demo.boundaryNote) {
        const note = document.createElement('small');
        note.className = 'browser-demo-boundary-note';
        note.textContent = this.demo.boundaryNote;
        this.append(note);
        this.boundaryNote = note;
      }
      this.setRunning(!this.demo.startPaused);
      this.previousTime = performance.now();
      this.render();
      this.ready = true;
      this.dataset.state = 'ready';
      this.updateVisibility();
      this.dispatchEvent(new CustomEvent('browser-demo-ready', { bubbles: true }));
    } catch (error) {
      if (this.generation !== generation) return;
      this.failed = true;
      this.dataset.state = 'error';
      this.plot?.dispose();
      this.plot = null;
      this.viewer?.dispose();
      this.viewer = null;
      this.policy?.dispose?.().catch(console.error);
      this.policy = null;
      this.simulation?.dispose();
      this.simulation = null;
      this.status.textContent = `Could not start: ${error.message}`;
      this.status.classList.add('browser-demo-error');
      this.dispatchEvent(new CustomEvent('browser-demo-error', { bubbles: true, detail: { message: error.message } }));
      const retry = document.createElement('button');
      retry.textContent = 'Retry loading';
      retry.addEventListener('click', () => { this.loading = this.load(this.generation); });
      this.querySelector('.browser-demo-controls').replaceChildren(retry);
      console.error(error);
    }
  }

  setupControls() {
    const panel = this.querySelector('.browser-demo-controls');
    if (this.demo.kind === 'pulley') {
      this.viewer.setupControls(this, panel);
    } else if (this.franka) {
      this.setupFrankaControls(panel);
    } else if (this.demo.controls === 'parameters') {
      for (const parameter of this.simulation.manifest.parameters) {
        const logarithmic = this.demo.logParameters?.includes(parameter.binding);
        const physical = (value) => logarithmic ? 10 ** value : value;
        this.addSlider(panel, parameter.label,
          logarithmic ? Math.log10(parameter.minimum) : parameter.minimum,
          logarithmic ? Math.log10(parameter.maximum) : parameter.maximum,
          logarithmic ? 0.01 : parameter.step,
          logarithmic ? Math.log10(this.simulation.binding(parameter.binding)[parameter.index]) : this.simulation.binding(parameter.binding)[parameter.index],
          (value) => { this.simulation.binding(parameter.binding)[parameter.index] = physical(value); },
          (value) => Number(physical(value)).toPrecision(3));
      }
      for (const action of this.demo.actions || (this.demo.action ? [this.demo.action] : [])) {
        const button = document.createElement('button');
        button.textContent = action.label;
        button.addEventListener('click', () => {
          if (action.reset) this.resetSimulation();
          else this.simulation.binding(action.binding)[0] = action.value;
          this.setRunning(true);
        });
        panel.append(button);
      }
    } else if (this.demo.controls === 'heading') {
      this.addVelocityControls();
    } else if (this.demo.kind === 'stiffness') {
      this.setupStiffnessControls(panel);
    } else if (this.demo.kind === 'cloth_bending' || this.demo.kind === 'rigid_friction') {
      const legend = document.createElement('div');
      legend.className = 'browser-demo-legend';
      const references = this.demo.kind === 'cloth_bending'
        ? [['Reference · 0.001 N·m', '#297ad9'], ['Adjustable · 1.00 N·m', '#9154d9'], ['Reference · 10 N·m', '#e37a38']]
        : [['Reference · μ 0.05', '#236bdb'], ['Adjustable · μ 0.15', '#8648ce'], ['Reference · μ 0.8', '#e34c31']];
      for (const [label, color] of references) {
        const item = document.createElement('span');
        const dot = document.createElement('i');
        dot.style.background = color;
        const value = document.createElement('span');
        value.textContent = label;
        item.append(dot, value);
        legend.append(item);
        if (label.startsWith('Adjustable')) this.middleLegend = value;
      }
      panel.append(legend);
      const selected = (this.getAttribute('parameters') || (this.demo.kind === 'cloth_bending'
        ? 'bending,gravity' : 'middle_friction')).split(',');
      for (const name of selected) {
        const parameter = this.simulation.manifest.parameters.find((item) => item.binding === name);
        if (!parameter) throw new Error(`Unknown simulation parameter: ${name}`);
        const logarithmic = name === 'bending' && this.demo.bendingScale === 'log10';
        const physical = (value) => logarithmic ? 10 ** value : value;
        const format = name === 'bending' ? (value) => `${value < 0.01 ? value.toFixed(3) : value.toFixed(2)} N·m`
            : name === 'middle_friction' ? (value) => `μ ${value.toFixed(2)}`
          : name === 'gravity' ? (value) => `${value.toFixed(1)} m/s²`
            : (value) => value.toFixed(1);
        this.addSlider(panel, parameter.label,
          logarithmic ? Math.log10(parameter.minimum) : parameter.minimum,
          logarithmic ? Math.log10(parameter.maximum) : parameter.maximum,
          logarithmic ? 0.01 : parameter.step,
          logarithmic ? Math.log10(this.simulation.binding(parameter.binding)[parameter.index])
            : this.simulation.binding(parameter.binding)[parameter.index], (input) => {
            const value = physical(input);
            this.simulation.binding(parameter.binding)[parameter.index] = value;
            if (name !== 'gravity') this.middleLegend.textContent = `Adjustable · ${format(value)}`;
          }, (value) => format(physical(value)));
      }
    } else if (this.demo.kind === 'mpm') {
      this.pendingMaterial = Float32Array.from(this.simulation.binding('material'));
      const hint = document.createElement('small');
      hint.className = 'browser-demo-material-hint';
      hint.textContent = this.demo.materialHint
        || `${this.demo.particleCount.toLocaleString()} particles · Qualitative material references.`;
      panel.append(hint);
      const references = document.createElement('div');
      references.className = 'browser-demo-material-presets';
      references.setAttribute('role', 'group');
      references.setAttribute('aria-label', 'Material references');
      const presetTitle = document.createElement('span');
      presetTitle.className = 'browser-demo-presets-title';
      presetTitle.textContent = 'Presets · restart and play';
      references.append(presetTitle);
      const presetButtons = [];
      const sliders = [];
      for (const [index, preset] of this.demo.materialPresets.entries()) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = preset.label;
        button.title = `Restart with the ${preset.label.toLowerCase()} reference`;
        button.setAttribute('aria-pressed', String(index === 0));
        button.style.setProperty('--material-color', preset.color);
        button.addEventListener('click', () => {
          this.pendingMaterial.set(preset.values);
          for (const { parameter, slider, logarithmic, format } of sliders) {
            const value = preset.values[parameter.index];
            slider.value = logarithmic ? Math.log10(value) : value;
            this.refreshSlider(slider, format(value));
          }
          for (const item of presetButtons) item.setAttribute('aria-pressed', String(item === button));
          this.viewer.setParticleColor(preset.color);
          this.resetSimulation();
          this.setRunning(true);
        });
        presetButtons.push(button);
        references.append(button);
      }
      panel.append(references);
      const liveHint = document.createElement('small');
      liveHint.className = 'browser-demo-control-hint';
      liveHint.textContent = 'Material parameters update while playing.';
      panel.append(liveHint);
      for (const parameter of this.simulation.manifest.parameters) {
        if (parameter.binding !== 'material') {
          this.addSlider(panel, `${parameter.label} · on restart`, parameter.minimum, parameter.maximum, parameter.step,
            this.simulation.binding(parameter.binding)[parameter.index],
            (value) => { this.simulation.binding(parameter.binding)[parameter.index] = value; },
            (value) => `${value.toFixed(1)} m/s`);
          continue;
        }
        const logarithmic = parameter.index < 2;
        const physical = (value) => logarithmic ? 10 ** value : value;
        const format = (value) => parameter.index < 2 || parameter.index === 3
          ? `${Number((value / 1000).toPrecision(3))} kPa` : value.toFixed(2);
        const slider = this.addSlider(panel, parameter.label,
          logarithmic ? Math.log10(parameter.minimum) : parameter.minimum,
          logarithmic ? Math.log10(parameter.maximum) : parameter.maximum,
          logarithmic ? 0.01 : parameter.step,
          logarithmic ? Math.log10(this.pendingMaterial[parameter.index]) : this.pendingMaterial[parameter.index],
          (value) => {
            this.pendingMaterial[parameter.index] = physical(value);
            for (const button of presetButtons) button.setAttribute('aria-pressed', 'false');
          },
          (value) => format(physical(value)));
        sliders.push({ parameter, slider, logarithmic, format });
      }
    } else if (this.demo.kind === 'joint_pd') {
      this.setupJointPdControls(panel);
    } else if (this.demo.kind === 'cartpole') {
      this.policyForce = 0;
      this.perturbation = 0;
      const forceCard = document.createElement('div');
      forceCard.className = 'browser-demo-force';
      const slider = this.addSlider(forceCard, 'Push cart', -this.demo.perturbationLimit,
        this.demo.perturbationLimit, 5, 0, (value) => {
          this.perturbation = -value;
          this.updateCartpoleForce();
        }, (value) => `${value < 0 ? '+' : value > 0 ? '−' : ''}${Math.abs(value).toFixed(0)} N`);
      slider.setAttribute('aria-label', 'Cart perturbation force; release to stop pushing');
      const scale = document.createElement('div');
      scale.className = 'browser-demo-force-scale';
      for (const label of [`+${this.demo.perturbationLimit} N`, '0', `−${this.demo.perturbationLimit} N`]) {
        const mark = document.createElement('span');
        mark.textContent = label;
        scale.append(mark);
      }
      forceCard.append(scale);
      const release = () => {
        slider.value = 0;
        slider.dispatchEvent(new Event('input'));
      };
      for (const name of ['pointerup', 'pointercancel', 'keyup', 'blur']) slider.addEventListener(name, release);
      this.resetSticks = release;
      const hint = document.createElement('small');
      hint.textContent = 'Hold to perturb the cart. Release to see the policy respond.';
      forceCard.append(hint);
      panel.append(forceCard);
    } else if (this.demo.policy?.format !== 'onnx') {
      this.addVelocityControls();
    }
    if (panel.children.length) {
      const heading = document.createElement('h3');
      heading.className = 'browser-demo-settings-title';
      heading.textContent = ['stiffness', 'mpm'].includes(this.demo.kind) ? 'Material' : 'Controls';
      panel.prepend(heading);
    }
    const buttons = document.createElement('div');
    buttons.className = 'browser-demo-buttons browser-demo-transport';
    buttons.setAttribute('role', 'group');
    buttons.setAttribute('aria-label', 'Playback controls');
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'browser-demo-pause';
    const pauseLabel = document.createElement('span');
    pauseLabel.className = 'browser-demo-button-label';
    pause.append(actionIcon('pause'), actionIcon('play'), pauseLabel);
    pause.addEventListener('click', () => this.setRunning(!this.running));
    const reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'browser-demo-reset';
    const resetLabel = document.createElement('span');
    resetLabel.className = 'browser-demo-button-label';
    resetLabel.textContent = 'Restart';
    reset.append(actionIcon('reset'), resetLabel);
    reset.title = 'Restart with current settings; keep playback state';
    reset.setAttribute('aria-label', reset.title);
    reset.addEventListener('click', () => this.resetSimulation());
    const state = document.createElement('span');
    state.className = 'browser-demo-playback-state';
    state.setAttribute('aria-hidden', 'true');
    buttons.append(state, pause, reset);
    this.viewport.append(buttons);
    this.canvas.addEventListener('keydown', (event) => {
      if (event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      this.setRunning(!this.running);
    });
  }

  setRunning(running) {
    this.running = running;
    this.policyEpoch += 1;
    if (!running) {
      this.viewer?.releasePush?.();
      this.franka?.stop();
    }
    const pause = this.querySelector('.browser-demo-pause');
    pause.dataset.running = String(running);
    pause.querySelector('.browser-demo-button-label').textContent = running ? 'Pause' : 'Play';
    for (const icon of pause.querySelectorAll('[data-icon]')) icon.toggleAttribute('hidden', icon.dataset.icon !== (running ? 'pause' : 'play'));
    pause.title = `${running ? 'Pause' : 'Play'} simulation`;
    pause.setAttribute('aria-label', pause.title);
    const state = this.querySelector('.browser-demo-playback-state');
    state.textContent = running ? 'Running' : 'Paused';
    state.dataset.running = String(running);
    if (!this.failed) this.status.textContent = running ? 'Running in your browser' : 'Paused';
  }

  setupStiffnessControls(panel) {
    const presets = demos.find((item) => item.id === this.demo.kind).parameterPresets;
    const hint = document.createElement('p');
    hint.className = 'browser-demo-material-hint';
    hint.textContent = 'Tune the middle cube. The side cubes are soft and firm references.';
    panel.append(hint);
    const group = document.createElement('div');
    group.className = 'browser-demo-presets';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'VBD material presets');
    const title = document.createElement('span');
    title.className = 'browser-demo-presets-title';
    title.textContent = 'Presets · replay the drop';
    group.append(title);
    const sliders = new Map();
    const buttons = [];
    const update = () => {
      for (const { preset, button } of buttons) {
        const selected = Object.entries(preset.values).every(([name, value]) =>
          Math.abs(this.simulation.binding(name)[0] - value) <= Math.max(1, Math.abs(value)) * 1e-6);
        button.setAttribute('aria-pressed', String(selected));
      }
    };
    for (const preset of presets) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'browser-demo-preset';
      const label = document.createElement('strong');
      label.textContent = preset.label;
      const detail = document.createElement('span');
      detail.textContent = preset.description;
      button.append(label, detail);
      button.addEventListener('click', () => {
        for (const [name, value] of Object.entries(preset.values)) this.simulation.binding(name)[0] = value;
        for (const [name, { slider, logarithmic, format }] of sliders) {
          const value = this.simulation.binding(name)[0];
          slider.value = logarithmic ? Math.log10(value) : value;
          this.refreshSlider(slider, format(value));
        }
        update();
        this.resetSimulation();
        this.setRunning(true);
      });
      buttons.push({ preset, button });
      group.append(button);
    }
    panel.append(group);
    const advanced = document.createElement('details');
    advanced.className = 'browser-demo-advanced';
    const summary = document.createElement('summary');
    summary.textContent = 'Advanced';
    const fields = document.createElement('div');
    fields.className = 'browser-demo-advanced-fields';
    const shared = document.createElement('small');
    shared.textContent = 'Damping and gravity affect all three cubes.';
    advanced.append(summary, fields, shared);
    const selected = (this.getAttribute('parameters') || 'shear,volume,damping,gravity').split(',');
    for (const name of selected) {
      const parameter = this.simulation.manifest.parameters.find((item) => item.binding === name);
      if (!parameter) throw new Error(`Unknown simulation parameter: ${name}`);
      const logarithmic = name === 'shear' || name === 'volume';
      const format = (value) => logarithmic ? `${Number((value / 1000).toPrecision(3))} kPa`
        : name === 'gravity' ? `${value.toFixed(1)} m/s²` : value.toFixed(1);
      const physical = (value) => logarithmic ? 10 ** value : value;
      const label = name === 'shear' ? 'Shear stiffness' : name === 'volume' ? 'Volume stiffness'
        : name === 'damping' ? 'Damping' : 'Gravity';
      const slider = this.addSlider(logarithmic ? panel : fields, label,
        logarithmic ? Math.log10(parameter.minimum) : parameter.minimum,
        logarithmic ? Math.log10(parameter.maximum) : parameter.maximum,
        logarithmic ? .01 : parameter.step,
        logarithmic ? Math.log10(this.simulation.binding(name)[0]) : this.simulation.binding(name)[0],
        (value) => { this.simulation.binding(name)[0] = physical(value); update(); },
        (value) => format(physical(value)));
      sliders.set(name, { slider, logarithmic, format });
    }
    panel.append(advanced);
    update();
  }

  setupFrankaControls(panel) {
    const toolbar = document.createElement('div');
    toolbar.className = 'browser-demo-franka-mode';
    toolbar.setAttribute('role', 'group');
    toolbar.setAttribute('aria-label', 'Arm controller');
    this.modeButtons = [];
    const modes = this.demo.drawerControl ? ['policy', 'return', 'manual'] : [this.policy ? 'policy' : 'scripted', 'manual'];
    for (const mode of modes) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = this.demo.drawerControl && mode === 'policy' ? 'Open'
        : mode === 'return' ? 'Close' : mode[0].toUpperCase() + mode.slice(1);
      button.title = mode === 'manual' ? 'Control the end effector with keyboard IK'
        : mode === 'return' ? 'Close with a physical return controller; the policy only learns opening'
          : mode === 'scripted' ? 'Restart the stacking sequence' : 'Let the pretrained policy take control';
      button.addEventListener('click', () => {
        if (this.demo.drawerControl) { this.startDrawer(mode); return; }
        if (this.controlMode === mode) return;
        this.policyEpoch += 1;
        this.controlMode = mode;
        if (mode === 'scripted') this.resetSimulation();
        else if (mode === 'manual') this.franka.takeover();
        else { this.franka.keys.clear(); this.tick = 0; }
        if (this.simulation.manifest.bindings.release) this.simulation.binding('release')[0] = 0;
        this.updateFrankaControls();
        if (mode === 'manual') this.canvas.focus({ preventScroll: true });
        this.render();
      });
      toolbar.append(button);
      this.modeButtons.push({ mode, button });
    }
    this.viewport.append(toolbar);
    this.canvas.tabIndex = 0;
    this.viewport.addEventListener('pointerdown', (event) => {
      if (event.target === this.canvas && this.controlMode === 'manual') this.canvas.focus({ preventScroll: true });
    });
    this.frankaHelp = document.createElement('small');
    this.frankaHelp.className = 'browser-demo-franka-help';
    this.viewport.append(this.frankaHelp);
    this.gripButton = document.createElement('button');
    this.gripButton.type = 'button';
    this.gripButton.className = 'browser-demo-franka-grip';
    this.gripLabel = document.createElement('span');
    const shortcut = document.createElement('kbd');
    shortcut.className = 'browser-demo-franka-shortcut';
    shortcut.textContent = 'G';
    this.gripButton.append(this.gripLabel, shortcut);
    this.gripButton.setAttribute('aria-keyshortcuts', 'G');
    this.gripButton.addEventListener('click', () => {
      this.franka.gripOpen = !this.franka.gripOpen;
      this.updateFrankaControls();
    });
    this.viewport.append(this.gripButton);
    const keys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'KeyQ', 'KeyE',
      'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'KeyG', 'Escape']);
    this.viewport.addEventListener('keydown', (event) => {
      if (this.controlMode !== 'manual' || !keys.has(event.code)) return;
      event.preventDefault();
      if (event.code === 'Escape') this.franka.stop();
      else if (event.code === 'KeyG') {
        if (!event.repeat && this.franka.description.gripper !== 'none') this.franka.gripOpen = !this.franka.gripOpen;
        this.updateFrankaControls();
      } else if (this.running) this.franka.keys.add(event.code);
    });
    this.viewport.addEventListener('keyup', (event) => {
      if (this.franka.release(event.code)) event.preventDefault();
    });
    this.viewport.addEventListener('focusout', (event) => {
      if (!this.viewport.contains(event.relatedTarget)) this.releaseControls();
    });
    this.frankaPad = document.createElement('div');
    this.frankaPad.className = 'browser-demo-franka-pad';
    this.frankaPad.setAttribute('role', 'group');
    this.frankaPad.setAttribute('aria-label', 'Hold to move the end effector');
    for (const [code, label, title] of [
      ['KeyA', '←', 'Move left'], ['KeyW', '↑', 'Move away from the camera'], ['KeyD', '→', 'Move right'],
      ['KeyF', 'Down', 'Lower the gripper'], ['KeyS', '↓', 'Move toward the camera'], ['KeyR', 'Up', 'Raise the gripper'],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.key = code;
      button.textContent = label;
      button.setAttribute('aria-label', title);
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        if (this.running) this.franka.keys.add(code);
        button.setPointerCapture(event.pointerId);
      });
      for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        button.addEventListener(name, () => this.franka.release(code));
      }
      this.frankaPad.append(button);
    }
    this.viewport.append(this.frankaPad);
    this.resetSticks = () => this.franka.keys.clear();
    this.releaseControls = () => {
      this.franka.keys.clear();
      if (this.ready && !this.failed) this.franka.stop();
    };
    window.addEventListener('blur', this.releaseControls);

    this.frankaAutoSettings = document.createElement('div');
    this.frankaAutoSettings.className = 'browser-demo-franka-settings';
    if (this.demo.commandRange) {
      const heading = document.createElement('strong');
      heading.textContent = 'Policy target';
      this.frankaAutoSettings.append(heading);
      for (const [axis, label] of ['Target x [m]', 'Target y [m]', 'Target height [m]'].entries()) {
        const [min, max] = this.demo.commandRange[axis];
        this.addSlider(this.frankaAutoSettings, label, min, max, .01, this.simulation.binding('command')[axis],
          (value) => { this.simulation.binding('command')[axis] = value; this.render(); });
      }
    }
    for (const parameter of this.simulation.manifest.parameters || []) {
      if (this.demo.commandRange && parameter.binding === 'command') continue;
      let container = this.frankaAutoSettings;
      if (parameter.binding === 'material') {
        const details = document.createElement('details');
        details.className = 'browser-demo-franka-material';
        const summary = document.createElement('summary');
        summary.textContent = 'Material settings';
        details.append(summary);
        panel.append(details);
        container = document.createElement('div');
        details.append(container);
      }
      const logarithmic = this.demo.logParameters?.includes(parameter.binding);
      const physical = (value) => logarithmic ? 10 ** value : value;
      this.addSlider(container, parameter.label, logarithmic ? Math.log10(parameter.minimum) : parameter.minimum,
        logarithmic ? Math.log10(parameter.maximum) : parameter.maximum, logarithmic ? .01 : parameter.step,
        logarithmic ? Math.log10(this.simulation.binding(parameter.binding)[parameter.index]) : this.simulation.binding(parameter.binding)[parameter.index],
        (value) => { this.simulation.binding(parameter.binding)[parameter.index] = physical(value); },
        (value) => Number(physical(value)).toPrecision(3));
    }
    if (this.frankaAutoSettings.children.length) panel.prepend(this.frankaAutoSettings);
    this.frankaPanel = panel;
    if (this.demo.drawerControl) this.resetDrawerControl();
    this.updateFrankaControls();
  }

  resetDrawerControl() {
    this.controlMode = 'hold';
    this.drawerPath = [this.drawerCurrentTarget()];
    this.simulation.binding('manual_target').set(this.drawerPath[0]);
    this.drawerReturnIndex = 0;
  }

  drawerCurrentTarget() {
    const q = this.simulation.binding('joint_q');
    return Float32Array.from(this.franka.description.qIndices, (index) => q[index]);
  }

  startDrawer(mode) {
    if (mode === this.controlMode) {
      if (!this.running) this.querySelector('.browser-demo-pause').click();
      return;
    }
    this.policyEpoch += 1;
    this.franka.keys.clear();
    if (mode === 'manual') {
      this.drawerPath = [];
      this.franka.takeover();
    } else if (mode === 'policy') {
      if (this.controlMode === 'return') this.drawerPath.length = Math.max(1, Math.ceil(this.drawerReturnIndex) + 1);
      if (!this.drawerPath.length) this.drawerPath = [this.drawerCurrentTarget()];
    } else {
      if (this.drawerPath.length < 2) return;
      this.drawerReturnIndex = this.drawerPath.length - 1;
    }
    this.controlMode = mode;
    this.updateFrankaControls();
    if (!this.running) this.querySelector('.browser-demo-pause').click();
    if (mode === 'manual') this.canvas.focus({ preventScroll: true });
    this.render();
  }

  stepDrawerReturn() {
    const cursor = Math.max(0, this.drawerReturnIndex);
    const lower = Math.floor(cursor), upper = Math.ceil(cursor), fraction = cursor - lower;
    const target = this.simulation.binding('manual_target');
    for (let joint = 0; joint < target.length; joint++) {
      target[joint] = this.drawerPath[lower][joint] * (1 - fraction) + this.drawerPath[upper][joint] * fraction;
    }
    this.drawerReturnIndex -= .5;
  }

  sampleDrawer() {
    if (this.controlMode === 'policy') {
      this.drawerPath.push(Float32Array.from(this.simulation.binding('arm_target')));
      if (this.drawerPath.length === 2) this.updateFrankaControls();
    }
    const position = this.simulation.binding('joint_q')[this.demo.drawerCoordinate];
    const open = this.controlMode === 'policy' && position >= this.demo.drawerOpenPosition;
    const velocity = this.simulation.binding('joint_qd')[this.demo.drawerVelocityIndex];
    const closed = this.controlMode === 'return' && this.drawerReturnIndex <= 0
      && Math.abs(position) <= .005 && Math.abs(velocity) <= .01;
    const exhausted = this.controlMode === 'policy' && this.drawerPath.length > 16 / this.simulation.manifest.timestep
      || this.controlMode === 'return' && this.drawerReturnIndex < -1 / this.simulation.manifest.timestep;
    if (open || closed || exhausted) {
      if (this.running) this.querySelector('.browser-demo-pause').click();
      this.status.textContent = open ? 'Top drawer open' : closed ? 'Top drawer closed' : 'Motion finished · use Manual or Reset';
      this.simulation.binding('manual_target').set(this.simulation.binding('arm_target'));
      this.controlMode = 'hold';
      if (closed) this.drawerPath = [];
      this.updateFrankaControls();
    }
  }

  settleFranka() {
    this.franka.takeover();
    // Move out of the legacy drawer reset overlap using the same IK and physics,
    // before displaying the scene. Never overwrite joint or rigid-body poses.
    for (const [index, axis] of ['x', 'y', 'z'].entries()) this.franka.target[axis] += this.franka.description.homeOffset[index];
    for (let i = 0; i < this.franka.description.settleSteps; i++) {
      this.franka.step(this.viewer.camera, this.simulation.manifest.timestep);
      this.simulation.step();
    }
    this.franka.takeover();
  }

  updateFrankaControls() {
    const manual = this.controlMode === 'manual';
    const gripper = this.franka.description.gripper !== 'none';
    this.viewport.dataset.controlMode = this.controlMode;
    for (const { mode, button } of this.modeButtons) {
      button.setAttribute('aria-pressed', String(mode === this.controlMode));
      button.disabled = mode === 'return' && this.drawerPath.length < 2;
      if (this.demo.drawerControl && mode === 'policy') button.disabled = this.controlMode === 'hold'
        && this.simulation.binding('joint_q')[this.demo.drawerCoordinate] >= this.demo.drawerOpenPosition;
    }
    this.gripButton.hidden = !manual || !gripper;
    this.gripLabel.textContent = `${this.franka.gripOpen ? 'Close' : 'Open'} gripper`;
    this.gripButton.setAttribute('aria-label', this.gripLabel.textContent);
    this.frankaPad.hidden = !manual;
    this.frankaAutoSettings.hidden = manual;
    this.frankaPanel.hidden = !this.frankaPanel.children.length
      || (manual && !this.frankaPanel.querySelector('.browser-demo-franka-material'));
    this.frankaHelp.textContent = manual
      ? 'WASD / arrows move · R/F height · Q/E turn · Shift precision · Esc stop'
      : this.demo.softDrag ? 'Drag the object to pull · Drag the scene to orbit' : 'Drag to orbit · Scroll to zoom';
    this.viewer.manualTarget = manual ? this.franka.target : null;
    if (this.boundaryNote) this.boundaryNote.textContent = manual
      ? 'Manual control · Keyboard or touch · Live contact physics' : this.demo.boundaryNote;
    if (this.franka.description.modeBinding) this.simulation.binding(this.franka.description.modeBinding)[0]
      = Number(manual || this.demo.drawerControl && this.controlMode !== 'policy');
  }

  setupJointPdControls(panel) {
    this.selectedJoint = 0;
    this.driveMode = 'step';
    this.commandAmplitude = this.simulation.binding('target_q')[0];
    this.frequency = 0.7;
    const toolbar = document.createElement('div');
    toolbar.className = 'browser-demo-pd-toolbar';
    const addSelect = (label, options, onChange) => {
      const row = document.createElement('label');
      const select = document.createElement('select');
      for (const [value, title] of options) {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = title;
        select.append(option);
      }
      select.addEventListener('change', () => onChange(select.value));
      row.append(label, select);
      toolbar.append(row);
    };
    addSelect('Tune joint', this.demo.jointNames.map((name, index) => [String(index), name]), (value) => {
      this.selectedJoint = Number(value);
      for (const name of ['stiffness', 'damping']) {
        const slider = this.gainSliders[name];
        const gain = this.simulation.binding(name)[this.selectedJoint];
        slider.value = gain;
        this.refreshSlider(slider, gain.toFixed(name === 'damping' ? 1 : 0));
      }
      this.resetSimulation();
    });
    addSelect('Command', [['step', 'Step'], ['sine', 'Sine wave']], (value) => {
      this.driveMode = value;
      this.frequencyRow.hidden = value !== 'sine';
      this.resetSimulation();
    });
    panel.append(toolbar);
    const command = this.simulation.manifest.parameters.find((item) => item.binding === 'target_q');
    this.addSlider(panel, 'Target / amplitude [rad]', command.minimum, command.maximum, command.step, this.commandAmplitude,
      (value) => { this.commandAmplitude = value; this.updateJointPdTarget(); },
      (value) => value.toFixed(2));
    const frequency = this.addSlider(panel, 'Frequency [Hz]', 0.2, 2.0, 0.1, this.frequency,
      (value) => { this.frequency = value; }, (value) => value.toFixed(1));
    this.frequencyRow = frequency.parentElement;
    this.frequencyRow.hidden = true;
    this.gainSliders = {};
    for (const name of ['stiffness', 'damping']) {
      const parameter = this.simulation.manifest.parameters.find((item) => item.binding === name);
      this.gainSliders[name] = this.addSlider(panel, parameter.label, parameter.minimum, parameter.maximum,
        parameter.step, this.simulation.binding(name)[0],
        (value) => { this.simulation.binding(name)[this.selectedJoint] = value; },
        (value) => value.toFixed(name === 'damping' ? 1 : 0));
    }
    this.updateJointPdTarget();
  }

  updateJointPdTarget() {
    const target = this.simulation.binding('target_q');
    target.fill(0);
    target[this.selectedJoint] = this.driveMode === 'sine'
      ? this.commandAmplitude * Math.sin(2 * Math.PI * this.frequency * this.tick * this.simulation.manifest.timestep)
      : this.commandAmplitude;
  }

  resetSimulation() {
    this.policyEpoch += 1;
    if (this.simulation.disposed) {
      this.viewer?.dispose();
      this.viewer = null;
      this.simulation = null;
      this.loading = this.load(this.generation);
      return this.loading;
    }
    const recovering = this.failed;
    if (this.pendingMaterial) this.simulation.binding('material').set(this.pendingMaterial);
    const simulation = this.simulation;
    const reset = simulation.reset();
    if (simulation.async) {
      this.tick = 0;
      this.elapsed = 0;
      this.status.textContent = 'Resetting…';
      return reset.then((completed) => {
        if (!completed || simulation !== this.simulation || !this.isConnected) return;
        this.finishReset(recovering);
        this.status.textContent = this.running ? 'Running in your browser' : 'Paused';
      }).catch((error) => {
        if (simulation === this.simulation && this.isConnected) this.failFrame(error);
      });
    }
    this.finishReset(recovering);
  }

  finishReset(recovering) {
    this.policy?.reset?.();
    this.viewer.releasePush?.();
    if (this.demo.policyType === 'microduck') this.command = this.simulation.binding('command');
    this.previousAction?.fill(0);
    if (this.demo.kind === 'cartpole') this.policyForce = 0;
    this.resetSticks?.();
    this.tick = 0;
    this.elapsed = 0;
    if (this.franka) {
      this.settleFranka();
      if (this.demo.drawerControl) {
        this.resetDrawerControl();
        if (this.running) this.querySelector('.browser-demo-pause').click();
        this.status.textContent = 'Choose Open to start';
      }
      this.updateFrankaControls();
    }
    if (this.demo.kind === 'joint_pd') {
      this.plot.reset();
      this.updateJointPdTarget();
    }
    if (this.demo.kind === 'pulley') this.viewer.reset();
    this.render();
    if (recovering) {
      this.failed = false;
      this.dataset.state = 'ready';
      this.status.classList.remove('browser-demo-error');
      this.querySelector('.browser-demo-pause').disabled = false;
      this.setRunning(this.running);
      this.updateVisibility();
    }
  }

  addSlider(panel, label, min, max, step, initial, onInput, formatValue = (value) => Number(value).toFixed(step < 1 ? 2 : 0)) {
    const row = document.createElement('label');
    row.className = 'browser-demo-slider';
    const text = document.createElement('span');
    const value = document.createElement('output');
    text.textContent = label;
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.setAttribute('aria-label', label);
    Object.assign(slider, { min, max, step, value: initial });
    slider.addEventListener('input', () => {
      const number = Number(slider.value);
      this.refreshSlider(slider, formatValue(number));
      onInput(number);
    });
    row.append(text, slider, value);
    panel.append(row);
    this.refreshSlider(slider, formatValue(initial));
    return slider;
  }

  refreshSlider(slider, formatted) {
    const progress = (Number(slider.value) - Number(slider.min)) / (Number(slider.max) - Number(slider.min));
    slider.style.setProperty('--range-progress', `${100 * progress}%`);
    slider.setAttribute('aria-valuetext', formatted);
    slider.parentElement.querySelector('output').value = formatted;
  }

  addVelocityControls() {
    this.classList.add('locomotion');
    const hint = document.createElement('small');
    hint.className = 'browser-demo-viewer-hint';
    hint.textContent = this.demo.scene === 'christmas'
      ? 'W/S walk · A/D strafe · Q/E turn · F door · R restart · Drag to orbit'
      : this.demo.pushMaxForce
      ? 'Drag robot to push · Drag scene to rotate'
      : 'Drag scene to rotate · Scroll to zoom';
    this.viewport.append(hint);
    const controls = document.createElement('div');
    controls.className = 'browser-demo-joysticks';
    if (this.demo.controls === 'heading') {
      controls.classList.add('browser-demo-steering');
      const stick = this.addStick(controls, 'Steer', 'Left / right · Pause to stop walking', false,
        (x, _y, readout) => {
          const angle = -x * Math.PI / 4;
          this.simulation.binding('heading')[0] = angle;
          readout.value = x ? `${Math.round(angle * 180 / Math.PI)}°` : 'Straight · Pause to stop';
        });
      const pad = controls.querySelector('.browser-demo-stick');
      pad.title = 'Steer left or right. Drag to the edge to lock; pull back or press Escape to straighten. Pause stops walking.';
      pad.setAttribute('aria-label', pad.title);
      this.resetSticks = () => stick.reset();
    } else {
      const requested = new Float32Array(3);
      let linear;
      let travelReadout;
      const updateCommand = () => {
        const assist = this.demo.turnForwardSpeed && requested[2] && !requested[0] && !requested[1]
          ? this.demo.turnForwardSpeed : 0;
        this.command[0] = requested[0] || assist;
        this.command[1] = requested[1];
        this.command[2] = requested[2];
        const scale = this.demo.velocityScale || (this.demo.policyType === 'wbc_agile_g1'
          ? [this.command[0] >= 0 ? 0.8 : 0.6, 0.5, 1] : [1, 1, 1]);
        linear?.show(-this.command[1] / scale[1], -this.command[0] / scale[0]);
        if (travelReadout) travelReadout.value = assist ? `${assist.toFixed(2)} m/s · assist`
          : requested[0] || requested[1] ? `${Math.hypot(requested[0], requested[1]).toFixed(2)} m/s` : 'Edge locks · pull back';
      };
      linear = this.addStick(controls, 'Move', 'Forward / back · left / right', true,
        (x, y, readout) => {
          const scale = this.demo.velocityScale || (this.demo.policyType === 'wbc_agile_g1' ? [y < 0 ? 0.8 : 0.6, 0.5, 1] : [1, 1, 1]);
          requested[0] = -y * scale[0];
          requested[1] = -x * scale[1];
          travelReadout = readout;
          updateCommand();
        });
      const yaw = this.addStick(controls, 'Turn', 'Yaw left / right', false,
        (x, _y, readout) => {
          requested[2] = -x * (this.demo.velocityScale?.[2] || 1);
          readout.value = x ? `${Math.abs(requested[2]).toFixed(2)} rad/s` : 'Edge locks · pull back';
          updateCommand();
        });
      this.resetSticks = () => { linear.reset(); yaw.reset(); };
      this.setVelocityCommand = ([x, y, turn]) => {
        const scale = this.demo.velocityScale || [1, 1, 1];
        linear.move(-y / scale[1], -x / scale[0]);
        yaw.move(-turn / scale[2], 0);
      };
    }
    this.viewport.append(controls);
    const keys = new Set();
    this.releaseControls = () => { keys.clear(); this.resetSticks(); };
    if (this.demo.scene === 'christmas') {
      this.viewer.atmosphere.addDoorControl(this.viewport, this.canvas, hint);
      const walkingKeys = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE']);
      const update = (event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (event.code === 'KeyR' && event.type === 'keydown' && !event.repeat) {
          event.preventDefault();
          this.releaseControls();
          this.resetSimulation();
          return;
        }
        if (!walkingKeys.has(event.code) || event.repeat) return;
        event.preventDefault();
        if (event.type === 'keydown') keys.add(event.code);
        else keys.delete(event.code);
        const axis = (positive, negative) => Number(keys.has(positive)) - Number(keys.has(negative));
        this.setVelocityCommand([
          0.30 * axis('KeyW', 'KeyS'),
          0.22 * axis('KeyA', 'KeyD'),
          0.65 * axis('KeyQ', 'KeyE'),
        ]);
      };
      this.canvas.addEventListener('pointerdown', () => this.canvas.focus({ preventScroll: true }), { capture: true });
      this.canvas.addEventListener('keydown', update);
      this.canvas.addEventListener('keyup', update);
      this.canvas.addEventListener('blur', () => { if (keys.size) this.releaseControls(); });
    }
    this.canvas.tabIndex = 0;
    this.viewport.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        this.releaseControls();
        this.viewer.releasePush?.();
      }
    });
    window.addEventListener('blur', this.releaseControls);
  }

  addStick(panel, label, hint, linear, apply) {
    const section = document.createElement('section');
    section.className = 'browser-demo-stick-section';
    const heading = document.createElement('div');
    heading.className = 'browser-demo-stick-heading';
    const readout = document.createElement('output');
    heading.append(document.createTextNode(label), readout);
    const pad = document.createElement('div');
    pad.className = `browser-demo-stick ${linear ? 'browser-demo-stick-linear' : 'browser-demo-stick-yaw'}`;
    pad.tabIndex = 0;
    pad.setAttribute('role', 'group');
    pad.setAttribute('aria-roledescription', 'joystick');
    pad.title = `${label}: ${hint}. Drag to the edge to lock; pull back or press Escape to stop. Arrow keys are momentary.`;
    pad.setAttribute('aria-label', `${label}: drag to the edge to lock; pull back or press Escape to stop. Arrow keys are momentary.`);
    for (const [side, glyph] of linear
      ? [['top', '↑'], ['right', '→'], ['bottom', '↓'], ['left', '←']]
      : [['left', '↶'], ['right', '↷']]) {
      const mark = document.createElement('span');
      mark.className = `browser-demo-stick-mark browser-demo-stick-mark-${side}`;
      mark.textContent = glyph;
      pad.append(mark);
    }
    const knob = document.createElement('span');
    knob.className = 'browser-demo-stick-knob';
    pad.append(knob);
    const description = document.createElement('small');
    description.textContent = hint;
    section.append(pad, heading, description);
    panel.append(section);
    let activePointer = null;
    let latched = false;
    let atEdge = false;
    const keys = new Set();
    const show = (x, y) => {
      knob.style.transform = `translate(${x * pad.clientWidth * 0.32}px, ${y * pad.clientWidth * 0.32}px)`;
    };
    const move = (x, y) => {
      if (!linear) y = 0;
      const radius = Math.max(1, Math.hypot(x, y));
      x /= radius;
      y /= radius;
      show(x, y);
      apply(x, y, readout);
    };
    const reset = () => {
      const id = activePointer;
      activePointer = null;
      if (id !== null && pad.hasPointerCapture(id)) pad.releasePointerCapture(id);
      latched = atEdge = false;
      keys.clear();
      pad.classList.remove('active', 'latched');
      move(0, 0);
    };
    const pointerMove = (event) => {
      const box = pad.getBoundingClientRect();
      const travel = box.width * 0.32;
      const x = (event.clientX - box.left - box.width / 2) / travel;
      const y = linear ? (event.clientY - box.top - box.height / 2) / travel : 0;
      const radius = Math.hypot(x, y);
      if (latched && radius < 0.7) { reset(); return; }
      atEdge = radius >= 0.98;
      move(x, y);
    };
    pad.addEventListener('pointerdown', (event) => {
      if (activePointer !== null || event.button !== 0) return;
      event.preventDefault();
      activePointer = event.pointerId;
      pad.setPointerCapture(event.pointerId);
      if (event.pointerType !== 'touch') pad.focus({ preventScroll: true });
      pad.classList.add('active');
      pointerMove(event);
    });
    pad.addEventListener('pointermove', (event) => { if (event.pointerId === activePointer) pointerMove(event); });
    pad.addEventListener('pointerup', (event) => {
      if (event.pointerId !== activePointer) return;
      if (atEdge || latched) {
        activePointer = null;
        latched = true;
        pad.classList.remove('active');
        pad.classList.add('latched');
      } else reset();
    });
    for (const name of ['pointercancel', 'lostpointercapture']) {
      pad.addEventListener(name, (event) => { if (event.pointerId === activePointer) reset(); });
    }
    const applyKeys = () => move(
      Number(keys.has('ArrowRight')) - Number(keys.has('ArrowLeft')),
      Number(keys.has('ArrowDown')) - Number(keys.has('ArrowUp')),
    );
    pad.addEventListener('keydown', (event) => {
      if (!event.key.startsWith('Arrow')) return;
      event.preventDefault();
      if (latched) reset();
      keys.add(event.key);
      pad.classList.add('active');
      applyKeys();
    });
    pad.addEventListener('keyup', (event) => {
      if (!event.key.startsWith('Arrow')) return;
      event.preventDefault();
      keys.delete(event.key);
      keys.size ? applyKeys() : reset();
    });
    pad.addEventListener('blur', () => { if (!latched) reset(); });
    reset();
    return { reset, move, show };
  }

  applyController() {
    if (this.pendingMaterial) this.simulation.binding('material').set(this.pendingMaterial);
    if (this.demo.drawerControl && this.controlMode === 'return') this.stepDrawerReturn();
    else if (this.demo.drawerControl && this.controlMode === 'hold') return;
    else if (this.franka && this.controlMode === 'manual') this.franka.step(this.viewer.camera, this.simulation.manifest.timestep);
    else if (this.policy && this.tick % this.demo.decimation === 0) {
      this.demo.kind === 'cartpole' ? this.applyCartpolePolicy() : this.applyPolicy();
    }
  }

  applyPolicy() {
    if (this.isManipulation || this.demo.policyType === 'microduck' || this.demo.policyType === 'captured') {
      const observation = this.simulation.binding('observation');
      if (this.demo.policyType === 'microduck') observation.set(this.command, 48);
      const action = this.policy.run(observation);
      if (!action.every(Number.isFinite)) throw new Error('Policy produced a non-finite action');
      this.simulation.binding('action').set(action);
      return;
    }
    if (this.demo.policyType === 'wbc_agile_g1') {
      this.applyAgileG1Policy();
      return;
    }
    const { jointNames, jointDefaults, rootBody, actionScale } = this.demo;
    const count = jointNames.length;
    const pose = this.simulation.binding('body_q');
    const velocity = this.simulation.binding('body_qd');
    const joints = this.simulation.binding('joint_q');
    const jointVelocity = this.simulation.binding('joint_qd');
    const base = rootBody * 7;
    const speed = rootBody * 6;
    const quaternion = pose.subarray(base + 3, base + 7);
    const observation = new Float32Array(12 + 3 * count);
    observation.set(rotateInverse(quaternion, velocity.subarray(speed, speed + 3)), 0);
    observation.set(rotateInverse(quaternion, velocity.subarray(speed + 3, speed + 6)), 3);
    observation.set(rotateInverse(quaternion, [0, 0, -1]), 6);
    observation.set(this.command, 9);
    for (let index = 0; index < count; index += 1) {
      observation[12 + index] = joints[7 + index] - jointDefaults[index];
      observation[12 + count + index] = jointVelocity[6 + index];
    }
    observation.set(this.previousAction, 12 + 2 * count);
    const action = this.policy.run(observation);
    const target = this.simulation.binding('target_q');
    for (let index = 0; index < count; index += 1) {
      if (!Number.isFinite(action[index])) throw new Error('Policy produced a non-finite action');
      target[7 + index] = jointDefaults[index] + actionScale * action[index];
    }
    this.previousAction.set(action);
  }

  applyAgileG1Policy() {
    const { jointDefaults, observationIndices, actionIndices, rootBody, actionScale } = this.demo;
    const pose = this.simulation.binding('body_q');
    const velocity = this.simulation.binding('body_qd');
    const joints = this.simulation.binding('joint_q');
    const jointVelocity = this.simulation.binding('joint_qd');
    const quaternion = pose.subarray(rootBody * 7 + 3, rootBody * 7 + 7);
    const speed = rootBody * 6;
    const observation = new Float32Array(83);
    observation.set(this.command, 0);
    observation.set(rotateInverse(quaternion, velocity.subarray(speed, speed + 3)), 4);
    observation.set(rotateInverse(quaternion, velocity.subarray(speed + 3, speed + 6)), 7);
    observation.set(rotateInverse(quaternion, [0, 0, -1]), 10);
    for (let index = 0; index < observationIndices.length; index += 1) {
      const joint = observationIndices[index];
      observation[13 + index] = joints[7 + joint] - jointDefaults[joint];
      observation[42 + index] = 0.1 * jointVelocity[6 + joint];
    }
    for (let index = 0; index < this.previousAction.length; index += 1) {
      observation[71 + index] = Math.max(-10, Math.min(10, this.previousAction[index]));
    }
    const action = this.policy.run(observation);
    const target = this.simulation.binding('target_q');
    for (let index = 0; index < actionIndices.length; index += 1) {
      if (!Number.isFinite(action[index])) throw new Error('Policy produced a non-finite action');
      const joint = actionIndices[index];
      target[7 + joint] = Math.max(-4, Math.min(4, jointDefaults[joint] + actionScale * action[index]));
    }
    this.previousAction.set(action);
  }

  applyCartpolePolicy() {
    const position = this.simulation.binding('joint_q');
    const velocity = this.simulation.binding('joint_qd');
    const action = this.policy.run(new Float32Array([position[0], position[1], velocity[0], velocity[1]]))[0];
    if (!Number.isFinite(action)) throw new Error('Cartpole policy produced a non-finite action');
    this.policyForce = this.demo.actionScale * action;
    this.updateCartpoleForce();
  }

  updateCartpoleForce() {
    this.simulation.binding('force')[0] = this.policyForce + this.perturbation;
  }

  async framePolicy(time) {
    this.frameId = 0;
    if (this.inPolicyFrame || !this.ready || this.failed || !this.isConnected || !this.visible || document.hidden) return;
    this.inPolicyFrame = true;
    const epoch = this.policyEpoch;
    const generation = this.generation;
    const simulation = this.simulation;
    const policy = this.policy;
    try {
      if (this.running) {
        const timestep = simulation.manifest.timestep;
        const maxSteps = this.demo.maxStepsPerFrame || 4;
        const frameTimeLimit = Math.max(.05, maxSteps * timestep);
        this.elapsed = Math.min(this.elapsed + Math.min((time - this.previousTime) / 1000, frameTimeLimit), maxSteps * timestep);
        const steps = Math.min(maxSteps, Math.floor(this.elapsed / timestep));
        for (let index = 0; index < steps; index += 1) {
          const manual = this.franka && this.controlMode === 'manual';
          const result = manual ? null : await policy.evaluate(simulation);
          if (epoch !== this.policyEpoch || generation !== this.generation || !this.isConnected
              || !this.visible || document.hidden || !this.running) return;
          if (manual) this.franka.step(this.viewer.camera, timestep);
          else policy.apply(result, simulation);
          simulation.step();
          this.tick += 1;
          this.elapsed -= timestep;
          const fallen = this.demo.terminationHeight !== undefined
            && !(simulation.binding('body_q')[this.demo.rootBody * 7 + 2] >= this.demo.terminationHeight);
          if ((this.demo.cycleSteps && this.tick >= this.demo.cycleSteps) || fallen) {
            this.resetSimulation();
            break;
          }
        }
      }
      if (!this.demo.renderFPS || time - (this.lastRenderTime || 0) >= 1000 / this.demo.renderFPS) {
        this.render();
        this.lastRenderTime = time;
      }
      this.previousTime = time;
    } catch (error) {
      if (epoch === this.policyEpoch && generation === this.generation && this.isConnected) this.failFrame(error);
    } finally {
      this.inPolicyFrame = false;
      if (this.ready && !this.failed && this.isConnected && this.visible && !document.hidden && !this.frameId) {
        this.frameId = requestAnimationFrame((next) => this.frame(next));
      }
    }
  }

  frameWorker(time) {
    this.frameId = 0;
    if (!this.ready || this.failed || !this.isConnected || !this.visible || document.hidden) return;
    const simulation = this.simulation;
    const generation = this.generation;
    try {
      const timestep = simulation.manifest.timestep;
      this.elapsed = this.running ? Math.min(this.elapsed + (time - this.previousTime) / 1000, timestep) : 0;
      if (this.running && !simulation.busy && this.elapsed >= timestep) {
        this.elapsed = 0;
        this.applyController();
        simulation.step().then((completed) => {
          if (!completed || generation !== this.generation || simulation !== this.simulation || !this.isConnected) return;
          this.tick += 1;
          if (this.demo.cycleSteps && this.tick >= this.demo.cycleSteps) this.resetSimulation();
        }).catch((error) => {
          if (generation === this.generation && simulation === this.simulation && this.isConnected) this.failFrame(error);
        });
      }
      if (!this.demo.renderFPS || time - (this.lastRenderTime || 0) >= 1000 / this.demo.renderFPS) {
        this.render();
        this.lastRenderTime = time;
      }
      this.previousTime = time;
      this.frameId = requestAnimationFrame((next) => this.frame(next));
    } catch (error) { this.failFrame(error); }
  }

  frame(time) {
    if (this.simulation?.async) return this.frameWorker(time);
    if (this.policy?.evaluate) return this.framePolicy(time);
    if (!this.isConnected || !this.visible || document.hidden) {
      this.frameId = 0;
      return;
    }
    try {
      if (this.running && this.visible) {
        const maxSteps = this.demo.maxStepsPerFrame || 12;
        const frameTimeLimit = Math.max(0.05, (this.demo.maxStepsPerFrame || 0) * this.simulation.manifest.timestep);
        this.elapsed = Math.min(this.elapsed + Math.min((time - this.previousTime) / 1000, frameTimeLimit),
          Math.max(0.06, frameTimeLimit));
        const steps = Math.min(maxSteps, Math.floor(this.elapsed / this.simulation.manifest.timestep));
        let resetDuringFrame = false;
        for (let index = 0; index < steps; index += 1) {
          this.applyController();
          if (this.demo.kind === 'joint_pd') this.updateJointPdTarget();
          this.simulation.step();
          this.tick += 1;
          if (this.demo.drawerControl) {
            this.sampleDrawer();
            if (!this.running) { this.elapsed = 0; resetDuringFrame = true; break; }
          }
          if (this.demo.kind === 'pulley') this.viewer.sample(this.tick * this.simulation.manifest.timestep);
          if (this.demo.kind === 'joint_pd') {
            this.plot.add(this.tick * this.simulation.manifest.timestep,
              this.simulation.binding('target_q')[this.selectedJoint],
              this.simulation.binding('joint_q')[this.selectedJoint]);
          }
          const fallen = this.demo.terminationHeight !== undefined
            && !(this.simulation.binding('body_q')[this.demo.rootBody * 7 + 2] >= this.demo.terminationHeight);
          if ((this.controlMode !== 'manual' && this.demo.cycleSteps && this.tick >= this.demo.cycleSteps) || fallen) {
            this.resetSimulation();
            resetDuringFrame = true;
            break;
          }
          if (this.demo.kind === 'cartpole'
              && Math.abs(this.simulation.binding('joint_q')[0]) > this.demo.maxCartPosition) {
            this.resetSimulation();
            resetDuringFrame = true;
            break;
          }
        }
        if (!resetDuringFrame) this.elapsed -= steps * this.simulation.manifest.timestep;
      }
      if (!this.demo.renderFPS || time - (this.lastRenderTime || 0) >= 1000 / this.demo.renderFPS) {
        this.render();
        this.lastRenderTime = time;
      }
      this.previousTime = time;
      this.frameId = requestAnimationFrame((next) => this.frame(next));
    } catch (error) {
      this.failFrame(error);
    }
  }

  failFrame(error) {
    this.failed = true;
    this.dataset.state = 'error';
    cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.viewer.releasePush?.();
    this.status.textContent = `Simulation stopped: ${error.message}`;
    this.status.classList.add('browser-demo-error');
    this.querySelector('.browser-demo-pause').disabled = true;
    this.querySelector('.browser-demo-playback-state').textContent = 'Stopped';
    this.querySelector('.browser-demo-playback-state').dataset.running = 'false';
    if (this.simulation?.disposed) {
      const retry = this.querySelector('.browser-demo-reset');
      retry.textContent = 'Retry loading';
      retry.title = retry.textContent;
      retry.setAttribute('aria-label', retry.title);
    }
    this.dispatchEvent(new CustomEvent('browser-demo-error', { bubbles: true, detail: { message: error.message } }));
    console.error(error);
  }

  render() {
    this.viewer.render();
    this.plot?.draw();
    if (this.assemblyProgress) {
      const { binding, total } = this.demo.assemblyStatus;
      const flags = this.simulation.binding(binding);
      if (flags.length !== total || flags.some((flag) => flag !== 0 && flag !== 1)) {
        throw new Error('Invalid assembly progress');
      }
      const count = flags.reduce((sum, flag) => sum + flag, 0);
      const complete = count === total;
      const label = `Assembled ${count} / ${total}`;
      if (this.assemblyProgress.textContent !== label) this.assemblyProgress.textContent = label;
      this.assemblyProgress.dataset.complete = String(complete);
      if (complete && !this.assemblyComplete) {
        if (this.running) this.querySelector('.browser-demo-pause').click();
        this.status.textContent = 'Assembly complete';
      } else if (!complete && this.assemblyComplete) {
        this.status.textContent = this.running ? 'Running in your browser' : 'Paused';
      }
      this.assemblyComplete = complete;
    }
  }

}

customElements.define('isaaclab-browser-demo', IsaacLabBrowserDemo);
