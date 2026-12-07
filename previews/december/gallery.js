// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { hasWebGPU } from './catalog.js';

const filters = [
  ['all', 'All demos'],
  ['tuning', 'Tuning'],
  ['policy', 'Policies'],
  ['rigid', 'Rigid body'],
  ['vbd', 'VBD'],
  ['mpm', 'MPM'],
  ['webgpu', 'WebGPU'],
];
const physics = { rigid: 'Rigid body', vbd: 'VBD', mpm: 'MPM' };
const activity = { tuning: 'Tuning', policy: 'Policy', scripted: 'Scripted' };
const thumbnails = 'https://isaac-sim.github.io/IsaacLab-Web-Demos/demos/';

function matchesFilter(scene, filter) {
  if (filter === 'all') return true;
  if (filter === 'webgpu') return hasWebGPU(scene);
  return scene.activity === filter || scene.physics?.includes(filter);
}

function makeCard(scene, index) {
  const card = document.createElement('a');
  card.className = 'demo-card';
  card.dataset.demo = scene.id;
  card.innerHTML = `<div class="card-media"><img alt="" width="640" height="360"></div>
    <div class="card-content"><div class="card-meta"><span class="card-activity"></span><span class="card-engine"></span></div>
    <h3></h3><p></p></div>`;
  const image = card.querySelector('img');
  if (index >= 3) image.loading = 'lazy';
  image.decoding = 'async';
  image.addEventListener('error', () => { image.remove(); }, { once: true });
  image.src = scene.preview || `${thumbnails}${scene.id}/preview.jpg`;
  card.querySelector('.card-activity').textContent = activity[scene.activity] || '';
  card.querySelector('.card-engine').textContent = hasWebGPU(scene) ? 'WebGPU' : 'WASM';
  card.querySelector('.card-engine').classList.toggle('has-webgpu', hasWebGPU(scene));
  card.querySelector('h3').textContent = scene.title;
  card.querySelector('p').textContent = scene.description || '';
  return card;
}

export function setupGallery(scenes, updateURL) {
  const grid = document.querySelector('#demo-grid');
  const scope = document.querySelector('#filters');
  const search = document.querySelector('#search');
  const count = document.querySelector('#catalog-status');
  const empty = document.querySelector('#gallery-empty');
  const items = Object.values(scenes);
  const entries = items.map((scene, index) => ({
    scene,
    card: makeCard(scene, index),
    searchText: [scene.title, scene.description, activity[scene.activity],
      ...(scene.physics || []).map((id) => physics[id])].join(' ').toLowerCase(),
  }));
  const buttons = new Map();
  grid.replaceChildren(...entries.map(({ card }) => card));
  let currentFilter = 'all';

  for (const [id, label] of filters) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'filter-pill';
    button.textContent = label;
    button.addEventListener('click', () => change(id, search.value));
    buttons.set(id, button);
    scope.append(button);
  }
  search.addEventListener('input', () => change(currentFilter, search.value));
  document.querySelector('#clear-search').addEventListener('click', () => {
    change('all', '');
    search.focus();
  });

  function change(filter, query) {
    updateURL(filter, query);
    render(new URL(location.href));
  }

  function render(url) {
    const filter = url.searchParams.get('filter');
    const query = url.searchParams.get('q') || '';
    currentFilter = buttons.has(filter) ? filter : 'all';
    if (search.value !== query) search.value = query;
    for (const [id, button] of buttons) button.setAttribute('aria-pressed', String(id === currentFilter));
    const terms = query.trim().toLowerCase().split(/\s+/);
    let visible = 0;
    for (const { scene, card, searchText } of entries) {
      const href = new URL(url);
      href.searchParams.set('demo', scene.id);
      href.searchParams.delete('backend');
      href.searchParams.delete('rope');
      href.searchParams.delete('wheels');
      card.href = href;
      card.hidden = !matchesFilter(scene, currentFilter) || !terms.every((term) => searchText.includes(term));
      if (!card.hidden) visible++;
    }
    empty.hidden = visible !== 0;
    count.textContent = `${visible} ${visible === 1 ? 'demo' : 'demos'}`;
  }
  return render;
}
