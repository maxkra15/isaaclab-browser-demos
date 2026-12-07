// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { Sim, initDevice, loadScene } from '../vendor/steel/index.js';

const NO_FORCE = [0, 0, 0];

/** Adapt Steel's GPU solver to the existing Dominoes controls and renderer. */
export class SteelDominoSimulation {
  static async load(source, url, manifest, signal) {
    const device = await initDevice();
    const abort = () => device.destroy();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();
      const scene = await loadScene(source);
      signal?.throwIfAborted();
      const solver = await Sim.create(device, scene);
      const simulation = new SteelDominoSimulation(device, solver, url, manifest, scene.json.shapes[0].mu);
      await simulation.updateState(false);
      signal?.throwIfAborted();
      return simulation;
    } catch (error) {
      device.destroy();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  constructor(device, solver, url, manifest, friction) {
    this.device = device;
    this.solver = solver;
    this.topple = solver.scene.json.info.topple;
    this.url = url;
    this.manifest = manifest;
    this.backend = 'webgpu';
    this.async = true;
    this.revision = 0;
    this.busy = false;
    this.pushing = false;
    this.appliedFriction = Math.fround(friction);
    this.bindings = {
      body_q: new Float32Array(manifest.bindings.body_q.byteLength / Float32Array.BYTES_PER_ELEMENT),
      body_qd: new Float32Array(manifest.bindings.body_qd.byteLength / Float32Array.BYTES_PER_ELEMENT),
      trigger: new Float32Array(1),
      friction: Float32Array.of(friction),
    };
  }

  binding(name) {
    const values = this.bindings[name];
    if (!values) throw new Error(`Missing Steel binding: ${name}`);
    return values;
  }

  step() {
    return this.busy ? Promise.resolve(false) : this.updateState(true);
  }

  reset() {
    this.bindings.trigger[0] = 0;
    this.pushing = false;
    this.solver.reset();
    return this.updateState(false);
  }

  async updateState(advance) {
    if (this.disposed) return false;
    const revision = ++this.revision;
    this.busy = true;
    try {
      if (advance) {
        const friction = this.bindings.friction[0];
        if (friction !== this.appliedFriction) {
          this.solver.setFriction(friction);
          this.appliedFriction = friction;
        }
        const pushing = this.bindings.trigger[0] > 0;
        if (pushing !== this.pushing) {
          const { body, force, torque } = this.topple;
          this.solver.setBodyWrench(body, pushing ? force : NO_FORCE, pushing ? torque : NO_FORCE);
          this.pushing = pushing;
        }
        this.solver.step();
        this.bindings.trigger[0] = Math.max(0, this.bindings.trigger[0] - this.manifest.timestep);
      }
      const { bodyQ, bodyQd } = await this.solver.state();
      if (this.disposed || revision !== this.revision) return false;
      if (bodyQ.length !== this.bindings.body_q.length || bodyQd.length !== this.bindings.body_qd.length) {
        throw new Error('Steel scene does not match the Dominoes viewer');
      }
      this.bindings.body_q.set(bodyQ);
      this.bindings.body_qd.set(bodyQd);
      return true;
    } catch (error) {
      if (this.disposed || revision !== this.revision) return false;
      throw error;
    } finally {
      if (revision === this.revision) this.busy = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.device.destroy();
  }
}
