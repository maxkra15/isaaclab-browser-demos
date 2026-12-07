// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

// Resolve by the actual CPU source, so a cloned PulleyViewer keeps its preferred
// backend when it changes rope model or wheel count. Missing captures stay on CPU.
export function variantCapture(source, models, base = document.baseURI) {
  const identity = (value) => { const url = new URL(value, base); url.search = ''; url.hash = ''; return url.href; };
  const selected = identity(source);
  for (const model of models || []) {
    for (const [variant, cpu] of Object.entries(model.sources || {})) {
      if (identity(cpu) !== selected) continue;
      const capture = model.webgpuSources?.[variant];
      return capture ? new URL(capture, base).href : undefined;
    }
  }
  return undefined;
}
