// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { loadBinaryFiles } from './browser-simulation.js';

export class DensePolicy {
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
