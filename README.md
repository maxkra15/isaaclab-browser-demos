<!--
Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
All rights reserved.

SPDX-License-Identifier: BSD-3-Clause
-->

# Isaac Lab browser demos

Generated previews of 21 Isaac Lab demos. Newton physics runs locally through
CPU WebAssembly, policies run in the browser, and Three.js renders the scenes.
Dominoes also has an experimental Steel WebGPU mode with a CPU fallback.

[Open the gallery](https://maxkra15.github.io/isaaclab-browser-demos/lab/) ·
[Play MicroDuck Christmas Village](https://maxkra15.github.io/isaaclab-browser-demos/lab/?demo=christmas_microduck) ·
[Try Steel WebGPU Dominoes](https://maxkra15.github.io/isaaclab-browser-demos/lab/?demo=dominoes&backend=webgpu) ·
[Try snowball impact](https://maxkra15.github.io/isaaclab-browser-demos/lab/?demo=mpm_impact) ·
[Try the pulley workshop](https://maxkra15.github.io/isaaclab-browser-demos/lab/?demo=pulley&rope=newton&wheels=4)
· [Try AlphaNIST insertions](https://maxkra15.github.io/isaaclab-browser-demos/lab/?demo=alphanist)

The gallery includes tuning, policy inference, and scripted manipulation. Its
pulley workshop compares massless ropes, VBD cables, and native Newton tendons.
All three use 200 g wheels and the same ideal static force reference.
Search or filter the gallery, and choose a light or dark theme. Only the selected
simulation loads. Playback and scene controls stay in the viewer; MPM material
sliders apply during simulation. Use **All demos** to return to the gallery.

In **MicroDuck Christmas Village**, click the scene and follow the boardwalk.
Use W/S to walk, A/D to sidestep, Q/E to turn, F by the chalet door and R to
restart. The duck and the hinged door share a WebAssembly contact solver.
The scenery uses 373 static collision shapes. Snowfall is visual. The viewer
uses WebGPU when available with a WebGL 2 fallback.

Snowball impact uses 2,176 particles and Newton's implicit MPM solver on CPU.
Snow, packed snow, clay and sand presets are qualitative material references.
Material settings update live; launch speed applies on restart. The compact
fixed-plate scene adapts the larger CUDA snowball-smash example, without dynamic
crate coupling.

AlphaNIST uses the published pretrained actor through ONNX Runtime for three
simple insertions: one round and two rectangular pegs. All three start loose,
dynamic, and draggable. Small convex peg colliders preserve the native tip
chamfers; compound socket walls retain the measured clearances. The native
completion criteria remain. Full CAD geometry, normals, and materials show the
other 16 assemblies already seated as display objects. Orbit and zoom focus on
the board center. Drag a loose part to perturb the policy, Shift-drag or
right-drag to pan, and double-click to recenter. The full ten-part benchmark
remains in native Isaac Lab.

![Pulley workshop](lab/demos/pulley/preview.jpg)

## Embed and preview

Use `lab/?embed=1&demos=all`, or provide a comma-separated list of demo IDs.
The embedding page can synchronize its theme and size through the gallery bridge.

For local preview, serve this checkout over HTTP:

```bash
python -m http.server 8805
```

Open `http://localhost:8805/lab/`. GitHub Pages serves the `pages` branch.
Publish a reviewed, self-contained static export under `lab/`, retaining its
asset and policy license notices. Older gallery entry points redirect to it.

## Reference implementations

The [original source PR](https://github.com/isaac-sim/IsaacLab/pull/7974) and
[published snapshots](https://github.com/isaac-sim/IsaacLab/releases/tag/interactive-demos)
record earlier exporters and scene adaptations. Native tasks and guides live in
[Isaac Lab documentation](https://isaac-sim.github.io/IsaacLab/).
