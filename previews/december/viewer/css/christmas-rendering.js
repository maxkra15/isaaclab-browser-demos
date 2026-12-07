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

export class ChristmasAtmosphere {
  constructor(THREE, scene, torso) {
    this.sky = winterSky(THREE);
    scene.background = this.sky;
    scene.environment = this.sky;
    scene.environmentIntensity = 0.47;
    scene.fog = new THREE.Fog('#abc2d6', 4.5, 18);
    for (const [x, y, z, intensity, reach] of [
      [-1.75, 0.45, -2.16, 7, 1.8],
      [-1.92, 0.32, -3.06, 5, 1.0],
    ]) {
      const light = new THREE.PointLight('#ffad60', intensity, reach, 2);
      light.position.set(x, y, z);
      scene.add(light);
    }

    this.scarfMaterial = new THREE.MeshStandardMaterial({ color: '#ae1637', roughness: 0.86 });
    this.scarfGeometry = new THREE.SphereGeometry(1, 20, 12);
    this.scarf = new THREE.Mesh(this.scarfGeometry, this.scarfMaterial);
    this.scarf.position.set(0.025, 0, 0.038);
    this.scarf.scale.set(0.028, 0.036, 0.009);
    this.scarf.castShadow = this.scarf.receiveShadow = true;
    torso.add(this.scarf);

    this.geometry = new THREE.OctahedronGeometry(1, 0);
    this.material = new THREE.MeshBasicMaterial({ color: '#f0f7ff' });
    const count = 640;
    this.snow = new THREE.InstancedMesh(this.geometry, this.material, count);
    this.snow.frustumCulled = false;
    this.snow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.transform = new THREE.Object3D();
    let seed = 52673;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    this.flakes = Array.from({ length: count }, () => ({
      x: 10 * (random() - 0.5),
      y: 3.4 * random(),
      z: 10 * (random() - 0.57),
      speed: 0.23 + 0.23 * random(),
      phase: 6.28 * random(),
      size: 0.0015 + 0.003 * random(),
    }));
    this.started = performance.now();
    scene.add(this.snow);
  }

  update() {
    const t = (performance.now() - this.started) * 0.001;
    const cycle = 3.4;
    for (let i = 0; i < this.flakes.length; i += 1) {
      const flake = this.flakes[i];
      const y = ((flake.y - flake.speed * t) % cycle + cycle) % cycle;
      this.transform.position.set(
        flake.x + 0.14 * Math.sin(t * 0.6 + flake.phase),
        y,
        flake.z + 0.18 * Math.sin(t * 0.4 + flake.phase),
      );
      this.transform.scale.setScalar(flake.size);
      this.transform.updateMatrix();
      this.snow.setMatrixAt(i, this.transform.matrix);
    }
    this.snow.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.scarf.removeFromParent();
    this.scarfGeometry.dispose();
    this.scarfMaterial.dispose();
    this.sky.dispose();
    this.snow.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }
}
