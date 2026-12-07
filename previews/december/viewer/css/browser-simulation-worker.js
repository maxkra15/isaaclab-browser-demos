// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { BrowserSimulation } from './browser-simulation.js';

let simulation;
self.onmessage = async ({ data }) => {
  const { type, id, epoch, inputs } = data;
  try {
    if (type === 'load') {
      simulation = await BrowserSimulation.load(data.source, data.wasmSource, data.manifest);
    } else {
      for (const [name, values] of Object.entries(inputs)) simulation.set(name, values);
      if (type === 'step') simulation.step();
      else if (type === 'reset') simulation.reset();
      else throw new Error(`Unknown simulation worker request: ${type}`);
    }
    const names = type === 'step' ? simulation.manifest.outputs : Object.keys(simulation.manifest.bindings);
    const bindings = Object.fromEntries(names.map((name) => [name, simulation.binding(name).slice()]));
    self.postMessage({ id, epoch, bindings }, Object.values(bindings).map((value) => value.buffer));
  } catch (error) {
    self.postMessage({ id, epoch, error: error.message });
  }
};
