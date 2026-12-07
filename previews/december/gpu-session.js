// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { WarpWebGPUReplay } from './replay.js';

// One captured scene owns one device. All rendering/inference reads happen between
// complete captured steps, never between individual generated kernel dispatches.
export class GPUSession {
  constructor() {
    this.values = {};
    this.controls = {};
    this.tick = 0;
    this.disposed = false;
    this.perturbation = 0;
    this.policyForce = 0;
  }

  async load(url, canvas, signal, { hardwareOnly = false } = {}) {
    if (!navigator.gpu) throw Error('WebGPU is unavailable in this browser.');
    const adapter = await navigator.gpu.requestAdapter(hardwareOnly ? undefined : { powerPreference: 'high-performance' });
    signal.throwIfAborted();
    if (!adapter) throw Error('No WebGPU adapter is available.');
    if (hardwareOnly && adapter.info.isFallbackAdapter) throw Error('Only software WebGPU is available.');
    this.adapter = adapter.info;
    this.device = await adapter.requestDevice();
    signal.throwIfAborted();
    this.replay = await WarpWebGPUReplay.load(url, { device: this.device, signal });
    this.manifest = this.replay.manifest;
    this.demo = { kind: 'mpm', ...this.manifest.viewer, ...this.manifest.isaacLabDemo };
    this.cartpole = this.demo.kind === 'cartpole';
    this.rigid = !this.cartpole && 'body_q' in this.manifest.bindings && !('particle_q' in this.manifest.bindings);
    this.outputs = this.cartpole ? ['body_q', 'joint_q', 'joint_qd'] : [this.rigid ? 'body_q' : 'particle_q'];
    if (this.demo.kind === 'joint_pd') this.outputs.push('joint_q');
    this.parameters = this.manifest.preview?.parameters || this.manifest.parameters || [];
    await this.read();
    const inputNames = new Set(['material', 'launch_speed', 'bending', 'gravity', ...this.parameters.map((p) => p.binding)]);
    for (const name of inputNames) {
      if (name in this.manifest.bindings) {
        this.controls[name] = new Float32Array(await this.replay.readBinding(name));
      }
    }
    signal.throwIfAborted();
    if (this.cartpole) {
      const { DensePolicy } = await import('./viewer/css/dense-policy.js');
      if (!this.demo.policy || !Number.isInteger(this.demo.decimation) || this.demo.decimation < 1) {
        throw Error('The Cartpole policy or control timing metadata is missing.');
      }
      this.policy = await DensePolicy.load(url, this.demo.policy);
    }
    const count = (this.values.particle_q?.length || 0) / 3;
    const visualization = this.manifest.visualization || { softMeshes: [], particleClouds: [
      { particles: Array.from({ length: count }, (_, i) => i), color: '#e8f0ec' },
    ] };
    const simulation = { manifest: { isaacLabDemo: this.demo, visualization }, binding: (name) => this.values[name] || this.controls[name] };
    // A separate probe avoids claiming a canvas with one context before fallback.
    const probe = document.createElement('canvas');
    const context = probe.getContext('webgl2');
    const webgl = Boolean(context);
    context?.getExtension('WEBGL_lose_context')?.loseContext();
    if (webgl) {
      const { addIsaacLabGround } = await import('./viewer/css/browser-ground.js');
      const { CartpoleViewer } = this.cartpole ? await import('./viewer/css/cartpole-viewer.js') : {};
      const { RigidViewer } = this.rigid ? await import('./viewer/css/rigid-viewer.js') : {};
      const { StiffnessViewer } = !this.cartpole && !this.rigid ? await import('./viewer/css/stiffness-viewer.js') : {};
      signal.throwIfAborted();
      this.viewer = new (this.cartpole ? CartpoleViewer : this.rigid ? RigidViewer : StiffnessViewer)(canvas, simulation);
      if (this.demo.ground !== false) this.viewer.disposeGround = await addIsaacLabGround(this.viewer.scene, -(this.demo.tub?.thickness || 0));
    } else {
      const { CanvasSimulationViewer } = await import('./canvas-viewer.js');
      signal.throwIfAborted();
      this.viewer = new CanvasSimulationViewer(canvas, simulation);
      this.canvasFallback = true;
    }
    if (this.demo.kind === 'joint_pd') {
      const { JointPdController } = await import('./joint-pd.js');
      signal.throwIfAborted();
      this.controller = new JointPdController(this, canvas.parentElement);
    }
    signal.throwIfAborted();
    return this;
  }

  async read() {
    for (const name of this.outputs) {
      const value = new Float32Array(await this.replay.readBinding(name));
      if (!value.every(Number.isFinite)) throw Error(`Non-finite ${name} state.`);
      this.values[name] = value;
    }
  }

  set(name, value) {
    if (!value.every(Number.isFinite)) throw Error('Expected finite simulation inputs.');
    this.controls[name] = Float32Array.from(value);
    this.replay.writeBinding(name, this.controls[name]);
  }

  async step() {
    this.controller?.update();
    if (this.cartpole) {
      if (this.tick % this.demo.decimation === 0) {
        const q = this.values.joint_q, qd = this.values.joint_qd;
        const action = this.policy.run(new Float32Array([q[0], q[1], qd[0], qd[1]]))[0];
        if (!Number.isFinite(action)) throw Error('The Cartpole policy returned a non-finite action.');
        this.policyForce = this.demo.actionScale * action;
      }
      this.replay.writeBinding('force', new Float32Array([this.policyForce + this.perturbation]));
    }
    this.replay.step();
    await this.read();
    this.tick++;
    this.controller?.sample();
  }

  async reset() {
    this.replay.reset();
    for (const [name, value] of Object.entries(this.controls)) this.replay.writeBinding(name, value);
    this.tick = 0;
    this.policyForce = 0;
    this.controller?.reset();
    await this.read();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.controller?.dispose();
    this.viewer?.dispose();
    this.replay?.dispose();
    this.device?.destroy();
  }
}
