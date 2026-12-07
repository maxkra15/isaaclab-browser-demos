# Steel WebGPU engine

Source: <https://github.com/skild-ai/steel-webgpu>

Pinned revision: `f2f72c1e99aea7192cf2366eb918e630135afcf9`
(upstream package version `@skild-ai/steel-webgpu` 0.1.0).

`sim.js`, `wgsl.js`, `artwgsl.js`, `builder.js`, `loaders.js`, and `device.js`
come from `packages/steel-webgpu/src/` at that revision. They form the
dependency-free engine; no React, Three.js integration, scene/model assets,
source maps, or development dependencies are included. `index.js` exposes the
upstream JavaScript engine exports without its TypeScript-only type exports.

Copyright 2026 Skild AI and 2025 The Newton Developers. The upstream engine is
licensed under Apache-2.0; retain the accompanying `LICENSE.txt` when distributing.

Local portability changes:

- In `sim.js`, choose a power-of-two prepare workgroup within both the device's
  invocation and X-dimension limits. Cap the contact-sort block at twice that
  size: its kernel uses one invocation per two keys. A 256-invocation device
  therefore uses 512 keys instead of requesting 512 invocations.
- In `wgsl.js`, bound the small-contact direct sort by its allocated block size.
  This also keeps 256-key blocks valid when testing smaller sort blocks.
- `Sim.setFriction(value)` updates sliding friction uniformly across collision
  shapes, preserving motion and reduction groups. Repeated identical values do
  not write GPU buffers; reset retains the current coefficient. This is not a
  per-shape material-editing API.

These changes adjust dispatch capacity, not the contact law or solver settings.
The engine still requires WebGPU; it is a port of SolverSteel, not a general
Warp-kernel compiler or a replacement for Newton's VBD/MPM solvers.
