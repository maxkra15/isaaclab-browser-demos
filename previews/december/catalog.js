// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

export async function loadCatalog(url) {
  const response = await fetch(url);
  if (!response.ok) throw Error(`Example catalog request failed (${response.status}).`);
  const catalog = await response.json();
  if (!Array.isArray(catalog.demos) || !catalog.demos.length) throw Error('The example catalog is empty.');
  const scenes = Object.create(null);
  for (const scene of catalog.demos) {
    if (!/^[a-z0-9_]+$/.test(scene.id) || Object.hasOwn(scenes, scene.id)
        || typeof scene.title !== 'string' || typeof scene.wasm !== 'string') {
      throw Error('The example catalog contains an invalid or repeated entry.');
    }
    scenes[scene.id] = scene;
  }
  return scenes;
}

export const hasWebGPU = (scene) => Boolean(scene.webgpu || scene.steel ||
  scene.ropeModels?.some((model) => Object.keys(model.webgpuSources || {}).length));

export function populatePicker(select, scenes) {
  const groups = new Map();
  for (const scene of Object.values(scenes)) {
    const name = scene.group || 'Examples';
    if (!groups.has(name)) {
      const group = document.createElement('optgroup'); group.label = name;
      select.append(group); groups.set(name, group);
    }
    const option = document.createElement('option');
    option.value = scene.id;
    option.textContent = `${scene.title}${hasWebGPU(scene) ? ' · WebGPU' : ''}`;
    groups.get(name).append(option);
  }
  select.disabled = false;
}

export function cpuSource(scene, params) {
  if (!scene.ropeModels) return scene.wasm;
  const model = scene.ropeModels.find((entry) => entry.id === params.get('rope')) || scene.ropeModels[0];
  const sources = model?.sources;
  return sources?.[params.get('wheels')] || sources?.['4'] || Object.values(sources || {})[0] || scene.wasm;
}
