// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { WarpWebGPUReplay } from '../../replay.js';

/** Adapt a captured Warp schedule to the existing policy, IK and robot renderer. */
export class CapturedSimulation {
  static async load(captureUrl, assetUrl, signal) {
    const replay = await WarpWebGPUReplay.load(captureUrl, { signal });
    let simulation;
    try {
      signal?.throwIfAborted();
      simulation = new CapturedSimulation(assetUrl, replay);
      await simulation.refresh(Object.keys(simulation.values));
      signal?.throwIfAborted();
      return simulation;
    } catch (error) {
      if (simulation) simulation.dispose();
      else replay.dispose();
      throw error;
    }
  }

  constructor(url, replay) {
    this.url = url;
    this.replay = replay;
    this.manifest = replay.manifest;
    this.backend = 'webgpu';
    this.async = true;
    this.epoch = 0;
    this.substeps = this.manifest.replaySubsteps ?? 1;
    if (!Number.isInteger(this.substeps) || this.substeps < 1) throw Error('Invalid capture substeps');
    this.values = Object.fromEntries(Object.entries(this.manifest.bindings).map(([name, binding]) => {
      if (!['float32', 'vec3f', 'transformf', 'spatial_vectorf'].includes(binding.dtype)) throw Error(`Unsupported captured binding type for ${name}`);
      return [name, new Float32Array(binding.byteLength / 4)];
    }));
    replay.device.addEventListener('uncapturederror', (event) => { this.failure = event.error; });
    replay.device.lost.then((reason) => {
      if (!this.disposed) this.failure = Error(`WebGPU device lost: ${reason.message}`);
    });
  }

  binding(name) {
    const value = this.values[name];
    if (!value) throw Error(`Unknown captured binding: ${name}`);
    return value;
  }

  set(name, values) { this.binding(name).set(values); }

  async refresh(names, epoch = this.epoch) {
    const buffers = await Promise.all(names.map((name) => this.replay.readBinding(name)));
    if (this.disposed || epoch !== this.epoch) return false;
    if (this.failure) throw this.failure;
    for (const [index, name] of names.entries()) {
      const values = new Float32Array(buffers[index]);
      if (!values.every(Number.isFinite)) throw Error(`Non-finite captured state: ${name}`);
      this.values[name].set(values);
    }
    return true;
  }

  async step() {
    if (this.disposed || this.busy) return false;
    if (this.failure) throw this.failure;
    const epoch = this.epoch;
    this.busy = true;
    try {
      for (const name of this.manifest.liveInputs || this.manifest.inputs) this.replay.writeBinding(name, this.binding(name));
      this.replay.step(this.substeps);
      return await this.refresh(this.manifest.outputs, epoch);
    } finally {
      if (epoch === this.epoch) this.busy = false;
    }
  }

  async reset() {
    const epoch = ++this.epoch;
    this.busy = true;
    try {
      this.replay.reset();
      for (const name of this.manifest.persistentInputs || []) {
        this.replay.writeBinding(name, this.binding(name));
      }
      return await this.refresh(Object.keys(this.values), epoch);
    } finally {
      if (epoch === this.epoch) this.busy = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.replay.dispose();
  }
}
