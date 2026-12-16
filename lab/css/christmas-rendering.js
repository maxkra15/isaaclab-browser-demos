// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

export async function loadChristmasRenderer(canvas) {
  const THREE = await import('../vendor/three.webgpu.min.js');
  const forceWebGL = new URLSearchParams(location.search).get('graphics') === 'webgl';
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: true, powerPreference: 'high-performance', forceWebGL });
  try {
    await renderer.init();
  } catch (error) {
    renderer.dispose();
    throw error;
  }
  canvas.dataset.renderer = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
  return { THREE, renderer };
}

function winterSky(THREE) {
  const width = 192;
  const height = 96;
  const data = new Uint16Array(width * height * 4);
  const high = new THREE.Color('#3e6292');
  const horizon = new THREE.Color('#a4bace');
  const low = new THREE.Color('#e8eefa');
  const sunset = new THREE.Color('#ffb277');
  const color = new THREE.Color();
  for (let y = 0; y < height; y += 1) {
    const elevation = Math.sin(((y + 0.5) / height - 0.5) * Math.PI);
    for (let x = 0; x < width; x += 1) {
      const longitude = (x + 0.5) / width * Math.PI * 2;
      const glow = 0.46 * Math.max(0, Math.cos(longitude - 1.3)) ** 8 * Math.exp(-8 * Math.abs(elevation));
      color.copy(horizon).lerp(elevation > 0 ? high : low, Math.abs(elevation) ** 0.56).lerp(sunset, glow);
      const offset = (y * width + x) * 4;
      data[offset] = THREE.DataUtils.toHalfFloat(color.r);
      data[offset + 1] = THREE.DataUtils.toHalfFloat(color.g);
      data[offset + 2] = THREE.DataUtils.toHalfFloat(color.b);
      data[offset + 3] = THREE.DataUtils.toHalfFloat(1);
    }
  }
  const sky = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  sky.colorSpace = THREE.LinearSRGBColorSpace;
  sky.mapping = THREE.EquirectangularReflectionMapping;
  sky.minFilter = sky.magFilter = THREE.LinearFilter;
  sky.needsUpdate = true;
  return sky;
}

// Keep the orbit controls independent of short-lived obstructions. Work in
// native Z-up coordinates so the door can use the measured hinge transform.
class VillageCamera {
  constructor(THREE, demo, leaf) {
    this.boxes = demo.village.obstacles.map(([x, y, z, u, v, w]) =>
      new THREE.Box3(new THREE.Vector3(x, y, z), new THREE.Vector3(u, v, w)));
    const [width, depth, height] = demo.door.size;
    this.leaf = leaf;
    this.panel = new THREE.Box3(new THREE.Vector3(0, -depth, -height / 2), new THREE.Vector3(width, 0, height / 2));
    this.ray = new THREE.Ray();
    this.point = new THREE.Vector3();
    this.rotation = new THREE.Quaternion();
    this.distance = Infinity;
  }

  update(target, camera, dt) {
    const { ray, point, leaf } = this;
    const requested = camera.position.distanceTo(target);
    let distance = requested;
    ray.origin.set(target.x, -target.z, target.y);
    ray.direction.set(camera.position.x, -camera.position.z, camera.position.y).sub(ray.origin).normalize();
    for (const box of this.boxes) {
      if (ray.intersectBox(box, point)) distance = Math.min(distance, ray.origin.distanceTo(point) - 0.08);
    }
    this.rotation.copy(leaf.quaternion).invert();
    ray.origin.sub(leaf.position).applyQuaternion(this.rotation);
    ray.direction.applyQuaternion(this.rotation);
    if (ray.intersectBox(this.panel, point)) distance = Math.min(distance, ray.origin.distanceTo(point) - 0.08);
    this.distance = Math.max(0.32, Math.min(distance, this.distance + dt * 1.9));
    camera.position.lerp(target, 1 - this.distance / requested);
  }
}

// The brim sits on the shell's local +X crown, so even a head turn or fall
// leaves the knitted cap and pom-pom aligned with the MicroDuck.
function dressDuck(THREE, torso, head) {
  const wool = new THREE.MeshStandardMaterial({ color: '#b71332', roughness: 0.94 });
  const cream = new THREE.MeshStandardMaterial({ color: '#fff0d4', roughness: 1 });
  const sphere = new THREE.SphereGeometry(1, 20, 12);
  const cone = new THREE.CylinderGeometry(0.008, 0.041, 0.056, 24);
  const parts = [];
  const add = (parent, geometry, material, position, scale) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(...position);
    mesh.scale.set(...scale);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
    parts.push(mesh);
    return mesh;
  };
  add(torso, sphere, wool, [0.025, 0, 0.038], [0.028, 0.036, 0.009]);
  if (head) {
    add(head, sphere, cream, [0.041, 0, -0.016], [0.011, 0.05, 0.055]);
    add(head, cone, wool, [0.069, 0, -0.009], [1, 1, 1.13]).rotation.set(0, -0.25, -Math.PI / 2);
    add(head, sphere, cream, [0.096, 0, -0.002], [0.012, 0.012, 0.012]);
  }
  return () => {
    for (const mesh of parts) mesh.removeFromParent();
    for (const resource of [sphere, cone, wool, cream]) resource.dispose();
  };
}

export class ChristmasAtmosphere {
  constructor(THREE, viewer) {
    const { scene, demo, bodies, simulation } = viewer;
    this.sky = winterSky(THREE);
    scene.background = this.sky;
    scene.environment = this.sky;
    scene.environmentIntensity = 0.48;
    scene.fog = new THREE.Fog('#b9c9dc', 4.5, 18);
    this.hearth = new THREE.PointLight('#ff9d45', 2.6, 1.45, 2);
    this.hearth.position.set(-1.75, 0.38, -3.62);
    const lamp = new THREE.PointLight('#ffb96b', 1.3, 1.9, 2);
    lamp.position.set(-1.73, 0.88, -1.53);
    scene.add(lamp, this.hearth);
    const head = demo.visuals[0].meshes.find((mesh) => mesh.name === 'top_head_shell');
    this.undress = dressDuck(THREE, bodies[demo.rootBody], head && bodies[head.body]);
    if (demo.door) {
      this.camera = new VillageCamera(THREE, demo, bodies[demo.door.body]);
      this.cabin = demo.village.cabin;
      this.door = demo.door;
      this.simulation = simulation;
    }

    // One draw and one matrix upload. Wrap in world space around the player so
    // walking beyond the village centre does not leave the snowstorm behind.
    this.geometry = new THREE.OctahedronGeometry(1, 0);
    this.material = new THREE.MeshBasicMaterial({ color: '#f9fcff', toneMapped: false });
    const count = 3200;
    this.snow = new THREE.InstancedMesh(this.geometry, this.material, count);
    this.snow.frustumCulled = false;
    this.snow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let seed = 52673;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    this.flakes = Array.from({ length: count }, () => ({
      x: 8 * random(), y: 3.4 * random(), z: 8 * random(),
      speed: 0.26 + 0.26 * random(), phase: 6.28 * random(),
      size: 0.0024 + 0.004 * random() ** 2,
    }));
    this.started = this.previous = performance.now();
    scene.add(this.snow);
  }

  addDoorControl(viewport, canvas, hint) {
    if (!this.door) return;
    const button = document.createElement('button');
    button.className = 'browser-demo-chalet-door';
    button.type = 'button';
    button.hidden = true;
    button.setAttribute('aria-keyshortcuts', 'F');
    viewport.append(button);
    this.button = button;
    this.hint = hint;
    this.controls = hint.textContent;
    button.addEventListener('click', () => {
      if (button.hidden || button.disabled) return;
      const target = this.simulation.binding('door_target');
      target[0] = target[0] ? 0 : this.door.openAngle;
      canvas.focus({ preventScroll: true });
    });
    this.onInteract = (event) => {
      if (event.code !== 'KeyF' || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return;
      event.preventDefault();
      button.click();
    };
    canvas.addEventListener('keydown', this.onInteract);
    this.canvas = canvas;
  }

  updateDoor(x, y) {
    const { button, door } = this;
    const dx = x - door.center[0];
    const dy = y - door.center[1];
    const nearby = Math.hypot(dx, dy) < 0.95;
    const home = Math.hypot(x - this.hearth.position.x, y + this.hearth.position.z) < 0.88;
    const hint = home ? 'Home by the fire!' : this.controls;
    if (this.hint.textContent !== hint) {
      this.hint.textContent = hint;
      this.hint.classList.toggle('at-hearth', home);
    }
    if (button.hidden === nearby) button.hidden = !nearby;
    if (!nearby) return;
    const open = this.simulation.binding('door_target')[0] > 0;
    // Leave room to open from the porch, and never command a swing onto the player.
    const inSweep = Math.hypot(x - door.hinge[0], y - door.hinge[1]) < door.size[0] + 0.12;
    const blocked = inSweep && dy > (open ? -0.13 : 0);
    const label = blocked ? 'Step clear of the door' : open ? 'Close door' : 'Open door';
    if (button.disabled !== blocked) button.disabled = blocked;
    if (button.textContent !== label) button.textContent = label;
  }

  update(target, camera) {
    const now = performance.now();
    const t = (now - this.started) * 0.001;
    this.camera?.update(target, camera, (now - this.previous) * 0.001);
    this.previous = now;
    if (this.button) this.updateDoor(target.x, -target.z);
    this.hearth.intensity = 2.6 + 0.14 * Math.sin(t * 11.4) + 0.1 * Math.sin(t * 17.6);
    const cabin = this.cabin;
    const matrix = this.snow.instanceMatrix.array;
    for (let i = 0; i < this.flakes.length; i += 1) {
      const flake = this.flakes[i];
      const y = ((flake.y - flake.speed * t) % 3.4 + 3.4) % 3.4;
      const u = flake.x + 0.14 * Math.sin(t * 0.6 + flake.phase);
      const v = flake.z + 0.18 * Math.sin(t * 0.4 + flake.phase);
      const x = u - 8 * Math.round((u - target.x) / 8);
      const z = v - 8 * Math.round((v - target.z) / 8);
      const sheltered = cabin && y < 2.3 && x > cabin[0] && x < cabin[2] && -z > cabin[1] && -z < cabin[3];
      const distance = (camera.position.x - x) ** 2 + (camera.position.y - y) ** 2 + (camera.position.z - z) ** 2;
      const size = sheltered ? 0 : flake.size * Math.min(1, distance * 5);
      const j = 16 * i;
      matrix[j] = matrix[j + 5] = matrix[j + 10] = size;
      matrix[j + 12] = x;
      matrix[j + 13] = y;
      matrix[j + 14] = z;
    }
    this.snow.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.canvas?.removeEventListener('keydown', this.onInteract);
    this.button?.remove();
    this.undress();
    this.sky.dispose();
    this.snow.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
