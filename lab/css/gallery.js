// Copyright (c) 2022-2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { demos, activities, physics } from '../demos.js';

const params = new URLSearchParams(location.search);
// Preserve documentation links when a robot replaces a gallery entry.
const resolveDemo = (id) => demos.find((demo) => demo.aliases?.includes(id))?.id || id;
if (params.has('demo')) params.set('demo', resolveDemo(params.get('demo')));
if (params.has('demos') && params.get('demos') !== 'all') {
  params.set('demos', params.get('demos').split(',').map((id) => resolveDemo(id.trim())).join(','));
}
const embedded = params.get('embed') === '1';
const contextual = embedded && params.has('demos') && params.get('demos') !== 'all';
const content = document.querySelector('#content');
const player = document.querySelector('#inline-player');
const playerHost = document.querySelector('#player-host');
const playerStatus = document.querySelector('#player-status');
let parentOrigin;
let highlightDemo;

function httpOrigin(value) {
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
}

if (embedded && window.parent !== window) {
  parentOrigin = httpOrigin(document.referrer) || httpOrigin(params.get('parentOrigin'));
}
function notify(type, fields = {}) {
  if (parentOrigin) window.parent.postMessage({ namespace: 'isaaclab-demos', type, ...fields }, parentOrigin);
}

// Natural content height avoids depending on the iframe height sent by its host.
let resizeFrame = 0;
let previousHeight = 0;
function resize() {
  if (!embedded || resizeFrame) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0;
    // Leave two pixels for fractional layout rounding at iframe boundaries.
    const height = Math.max(1, Math.ceil(document.body.getBoundingClientRect().height) + 2);
    if (height !== previousHeight) {
      previousHeight = height;
      notify('resize', { height });
    }
  });
}

if (embedded) {
  const observer = new ResizeObserver(resize);
  observer.observe(document.body);
  window.addEventListener('message', (event) => {
    if (!parentOrigin || event.source !== window.parent || event.origin !== parentOrigin
        || event.data?.namespace !== 'isaaclab-demos') return;
    if (event.data.type === 'theme' && ['light', 'dark'].includes(event.data.theme)) {
      document.documentElement.dataset.theme = event.data.theme;
      const properties = {
        background: ['bg', 'color'], surface: ['surface', 'color'],
        mutedSurface: ['muted-surface', 'color'], text: ['text', 'color'],
        muted: ['muted', 'color'], border: ['border', 'color'], accent: ['accent', 'color'],
        fontFamily: ['font-family', 'font-family'], fontSize: ['font-size', 'font-size'],
        lineHeight: ['line-height', 'line-height'],
      };
      for (const [key, [name, property]] of Object.entries(properties)) {
        const value = event.data.styles?.[key];
        if (typeof value === 'string' && CSS.supports(property, value)) {
          document.documentElement.style.setProperty(`--gallery-${name}`, value);
        }
      }
      resize();
    } else if (event.data.type === 'select' && typeof event.data.demo === 'string') {
      highlightDemo?.(event.data.demo, true);
    }
  });
  const preference = matchMedia('(prefers-color-scheme: dark)');
  document.documentElement.dataset.theme = preference.matches ? 'dark' : 'light';
} else {
  const toggle = document.querySelector('#theme-toggle');
  const preference = matchMedia('(prefers-color-scheme: dark)');
  let chosenTheme;
  try { chosenTheme = localStorage.getItem('isaaclab-demos-theme'); } catch {}
  const setTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    const label = `Use ${theme === 'dark' ? 'light' : 'dark'} theme`;
    toggle.setAttribute('aria-label', label);
    toggle.title = label;
    resize();
  };
  setTheme(document.documentElement.dataset.theme);
  toggle.addEventListener('click', () => {
    chosenTheme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem('isaaclab-demos-theme', chosenTheme); } catch {}
    setTheme(chosenTheme);
  });
  preference.addEventListener('change', () => {
    if (!['light', 'dark'].includes(chosenTheme)) setTheme(preference.matches ? 'dark' : 'light');
  });
}

function standaloneURL(demo, query = new URLSearchParams(location.search)) {
  const url = new URL(location.href);
  url.search = query.toString();
  for (const key of ['embed', 'demos', 'parentOrigin']) url.searchParams.delete(key);
  url.searchParams.set('demo', demo.id);
  if (!demo.ropeModels) for (const key of ['rope', 'wheels']) url.searchParams.delete(key);
  if (!demo.webgpuScene) url.searchParams.delete('backend');
  return url;
}

// Variants replace the widget, so observe its bubbling events on the persistent host.
playerHost.addEventListener('browser-demo-ready', (event) => {
  const fallback = event.target.simulation?.backendFallback;
  playerStatus.textContent = fallback ? `Using CPU WebAssembly. WebGPU unavailable: ${fallback}` : '';
  resize();
});
playerHost.addEventListener('browser-demo-error', (event) => {
  const message = event.detail?.message || 'Could not start this simulation.';
  playerStatus.textContent = embedded ? `${message} Try opening the full view.` : message;
  notify('error', { message });
  resize();
});

function simulationSource(demo, query) {
  const rope = demo.ropeModels?.find((model) => model.id === query.get('rope'));
  const source = rope?.sources[query.get('wheels')] || rope?.sources[1]
    || demo.manifest || `${demo.assetRoot || './demos'}/${demo.id}/manifest.json`;
  const url = new URL(source, new URL('../', import.meta.url));
  return url;
}

function showGallery(pool) {
  document.documentElement.classList.toggle('contextual', contextual);
  content.classList.toggle('single-demo', embedded && pool.length === 1);
  document.querySelector('#gallery-controls').hidden = false;
  const choices = { activity: activities, physics };
  const readFilters = () => {
    const query = new URLSearchParams(location.search);
    return {
      ...Object.fromEntries(Object.entries(choices).map(([key, values]) =>
        [key, values.some((item) => item.id === query.get(key)) ? query.get(key) : 'all'])),
      q: (query.get('q') || '').slice(0, 200),
    };
  };
  let filters = readFilters();
  let activeDemo = null;
  let highlighted = null;
  let loadGeneration = 0;
  let galleryPosition = history.state?.isaaclabGallery?.position || { x: 0, y: 0, focus: null };
  let viewerHistory = history.state;
  const cards = [];
  const sections = [];
  const buttons = [];
  const clear = document.querySelector('.clear-filters');
  const search = document.querySelector('#demo-search');
  const galleryLink = document.querySelector('#gallery-link');
  const fullView = document.querySelector('#player-standalone');
  const backend = document.querySelector('#player-backend');
  const engine = document.querySelector('#player-engine');
  const back = document.querySelector('#close-player');
  fullView.hidden = !embedded;
  if (embedded) back.textContent = 'Close';
  else history.scrollRestoration = 'manual';
  const searchText = new Map(pool.map((demo) => [demo.id, [demo.id, ...(demo.aliases || []), demo.title, demo.description, demo.group,
    activities.find((item) => item.id === demo.activity)?.label,
    ...demo.physics.map((id) => physics.find((item) => item.id === id)?.label),
    demo.manualControl ? 'manual control' : '',
  ].join(' ').toLocaleLowerCase()]));
  const matches = (demo, selection = filters) =>
    (selection.activity === 'all' || demo.activity === selection.activity)
    && (selection.physics === 'all' || demo.physics.includes(selection.physics))
    && (selection.q || '').toLocaleLowerCase().trim().split(/\s+/)
      .every((term) => searchText.get(demo.id).includes(term));

  function closePlayer() {
    loadGeneration += 1;
    playerHost.replaceChildren(); // disconnectedCallback releases WebGL, WASM and input listeners.
    player.hidden = true;
    document.documentElement.classList.remove('is-viewing');
    document.querySelector('.skip-link').href = '#content';
    document.title = 'Isaac Lab interactive demos';
    activeDemo = null;
    for (const { card } of cards) {
      card.classList.remove('is-playing');
      card.removeAttribute('aria-current');
    }
    resize();
  }

  function rememberGallery(focus = document.activeElement?.closest('.card')?.dataset.demo) {
    galleryPosition = { x: scrollX, y: scrollY, focus: focus || null };
    history.replaceState({ ...history.state, isaaclabGallery: { position: galleryPosition } }, '', location.href);
  }

  function restoreGallery() {
    requestAnimationFrame(() => {
      if (activeDemo) return;
      const card = cards.find(({ item }) => item.id === galleryPosition.focus)?.card;
      (card && !card.hidden ? card : content).focus({ preventScroll: true });
      scrollTo({ left: galleryPosition.x, top: galleryPosition.y, behavior: 'instant' });
    });
  }

  function returnToGallery() {
    if (!activeDemo) return;
    if (!embedded && viewerHistory?.isaaclabGallery?.fromGallery) {
      history.back();
      return;
    }
    const selected = activeDemo;
    const url = new URL(location.href);
    for (const key of ['demo', 'rope', 'wheels', 'backend']) url.searchParams.delete(key);
    if (embedded) history.replaceState(history.state, '', url);
    else history.pushState({ ...history.state, isaaclabGallery: { position: galleryPosition } }, '', url);
    closePlayer();
    if (embedded) cards.find(({ item }) => item.id === selected)?.card.focus({ preventScroll: true });
    else restoreGallery();
  }

  back.addEventListener('click', returnToGallery);
  backend.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const item = pool.find((entry) => entry.id === activeDemo);
    if (!item?.webgpuScene) return;
    const url = new URL(backend.href);
    history.replaceState(viewerHistory, '', url);
    startDemo(item, url.searchParams);
  });
  galleryLink.addEventListener('click', (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !activeDemo) return;
    event.preventDefault();
    returnToGallery();
  });
  playerHost.addEventListener('browser-demo-ready', (event) => {
    const item = pool.find((entry) => entry.id === activeDemo);
    if (!item || event.target !== playerHost.firstElementChild) return;
    const usingWebGPU = event.target.simulation?.backend === 'webgpu';
    engine.textContent = usingWebGPU ? 'Steel · WebGPU' : 'CPU · WebAssembly';
    engine.hidden = !item.webgpuScene;
    const url = new URL(location.href);
    url.searchParams.set('demo', item.id);
    if (item.ropeModels) {
      url.searchParams.set('rope', event.target.demo.ropeModel || 'tendon');
      url.searchParams.set('wheels', event.target.demo.supportingStrands);
    }
    // Pulley variants replace their element and URL; retain this app's return position.
    history.replaceState(viewerHistory, '', url);
    if (event.target.simulation?.backendFallback) {
      backend.textContent = 'Retry WebGPU';
      backend.href = url.href;
    }
    updateGallery();
    fullView.href = standaloneURL(item);
  });

  async function startDemo(item, selection) {
    closePlayer();
    activeDemo = item.id;
    viewerHistory = history.state;
    const generation = loadGeneration;
    const wantsWebGPU = item.webgpuScene && selection.get('backend') === 'webgpu';
    const switchBackend = new URL(location.href);
    if (wantsWebGPU) switchBackend.searchParams.delete('backend');
    else switchBackend.searchParams.set('backend', 'webgpu');
    backend.href = switchBackend.href;
    backend.textContent = wantsWebGPU ? 'CPU mode' : 'Try WebGPU';
    backend.hidden = !item.webgpuScene;
    engine.hidden = true;
    const card = cards.find((entry) => entry.item.id === item.id)?.card;
    card?.classList.add('is-playing');
    card?.setAttribute('aria-current', 'true');
    document.querySelector('#player-title').textContent = item.title;
    document.querySelector('#player-description').textContent = item.description;
    fullView.href = standaloneURL(item, selection);
    playerStatus.textContent = 'Loading simulation…';
    player.hidden = false;
    document.documentElement.classList.toggle('is-viewing', !embedded);
    document.querySelector('.skip-link').href = '#inline-player';
    document.title = `${item.title} · Isaac Lab`;
    player.focus({ preventScroll: true });
    if (embedded) player.scrollIntoView({ block: 'start', behavior: 'instant' });
    else scrollTo({ left: 0, top: 0, behavior: 'instant' });
    resize();
    try {
      await import('./browser-demo.js');
      if (generation !== loadGeneration) return;
      const widget = document.createElement('isaaclab-browser-demo');
      widget.setAttribute('src', simulationSource(item, selection));
      if (wantsWebGPU) widget.setAttribute('webgpu-src', new URL(item.webgpuScene, new URL('../', import.meta.url)).href);
      playerHost.append(widget);
    } catch (error) {
      if (generation !== loadGeneration) return;
      playerStatus.textContent = `Could not start: ${error.message}.${embedded ? ' Try opening the full view.' : ''}`;
      notify('error', { message: error.message });
      resize();
    }
  }

  for (const activity of activities) {
    const members = pool.filter((demo) => demo.activity === activity.id);
    if (!members.length) continue;
    const section = document.createElement('section');
    section.className = 'demo-section';
    const heading = document.createElement('h2');
    heading.id = `section-${activity.id}`;
    section.setAttribute('aria-labelledby', heading.id);
    heading.textContent = activity.label;
    const count = document.createElement('span');
    count.className = 'section-count';
    heading.append(count);
    const help = document.createElement('p');
    help.className = 'section-description';
    help.textContent = activity.description;
    const grid = document.createElement('div');
    grid.className = 'grid';
    for (const item of members) {
      const card = document.querySelector('#demo-card').content.firstElementChild.cloneNode(true);
      card.dataset.demo = item.id;
      card.id = `demo-${item.id}`;
      card.querySelector('img').src = item.preview || `${item.assetRoot || './demos'}/${item.id}/preview.jpg`;
      card.querySelector('strong').textContent = item.title;
      card.querySelector('p').textContent = item.description;
      if (embedded) card.querySelector('.card-arrow').textContent = '\u25B6\uFE0E';
      card.setAttribute('aria-label', `Run ${item.title}`);
      card.addEventListener('click', (event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const selection = new URL(card.href).searchParams;
        const url = new URL(location.href);
        url.searchParams.set('demo', item.id);
        for (const key of ['rope', 'wheels', 'backend']) {
          selection.has(key) ? url.searchParams.set(key, selection.get(key)) : url.searchParams.delete(key);
        }
        if (embedded) history.replaceState(history.state, '', url);
        else {
          rememberGallery(item.id);
          history.pushState({ ...history.state, isaaclabGallery: { position: galleryPosition, fromGallery: true } }, '', url);
        }
        startDemo(item, selection);
      });
      const tags = item.physics.map((id) => ({ label: physics.find((value) => value.id === id).label, className: 'badge' }));
      if (contextual) tags.unshift({ label: activity.label, className: 'badge' });
      if (item.manualControl) tags.push({ label: 'Manual control', className: 'badge badge-manual' });
      for (const tag of tags) {
        const badge = document.createElement('span');
        badge.className = tag.className;
        badge.textContent = tag.label;
        card.querySelector('.card-tags').append(badge);
      }
      grid.append(card);
      cards.push({ item, card });
    }
    section.append(heading, help, grid);
    content.append(section);
    sections.push({ activity, section, count });
  }
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = 'No demos found. Try another search or clear the filters.';
  content.append(empty);

  function updateGallery() {
    const selection = new URLSearchParams(location.search);
    const query = new URLSearchParams(selection);
    for (const key of ['demo', 'rope', 'wheels', 'backend']) query.delete(key);
    for (const key of Object.keys(choices)) {
      filters[key] === 'all' ? query.delete(key) : query.set(key, filters[key]);
    }
    filters.q.trim() ? query.set('q', filters.q.trim()) : query.delete('q');
    search.value = filters.q;
    galleryLink.href = `?${query}`;
    let count = 0;
    for (const { item, card } of cards) {
      card.hidden = !matches(item);
      if (!card.hidden) count += 1;
      const link = new URLSearchParams(query);
      if (item.ropeModels && item.id === selection.get('demo')) {
        for (const key of ['rope', 'wheels']) if (selection.has(key)) link.set(key, selection.get(key));
      }
      if (filters.physics === 'vbd' && item.ropeModels && !link.has('rope')) link.set('rope', 'vbd');
      card.href = standaloneURL(item, link);
    }
    for (const { activity, section, count: label } of sections) {
      const visible = pool.filter((item) => item.activity === activity.id && matches(item)).length;
      section.hidden = visible === 0;
      label.textContent = visible;
    }
    for (const { key, option, button, label } of buttons) {
      const available = pool.filter((item) => matches(item, { ...filters, [key]: option.id })).length;
      button.setAttribute('aria-pressed', String(filters[key] === option.id));
      button.setAttribute('aria-label', `${option.label}: ${available} ${available === 1 ? 'demo' : 'demos'}`);
      button.disabled = available === 0 && option.id !== 'all' && filters[key] !== option.id;
      label.textContent = available;
    }
    document.querySelector('#result-count').textContent = `${count} of ${pool.length} demos${embedded && !contextual ? ' · Select one to run' : ''}`;
    clear.hidden = filters.activity === 'all' && filters.physics === 'all' && !filters.q;
    document.querySelector('#gallery-controls').hidden = contextual
      && document.querySelector('.filters').hidden && count === pool.length;
    empty.hidden = count > 0;
    if (embedded && activeDemo && !matches(pool.find((item) => item.id === activeDemo))) closePlayer();
    resize();
    return query;
  }
  for (const [key, values] of Object.entries(choices)) {
    const available = values.filter((value) => pool.some((item) => key === 'physics' ? item.physics.includes(value.id) : item.activity === value.id));
    const row = document.querySelector(`#${key}-filters`).closest('.filter-row');
    row.hidden = embedded && available.length < 2;
    for (const option of [{ id: 'all', label: 'All' }, ...(embedded ? available : values)]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'filter-pill';
      button.textContent = option.label;
      if (option.description) button.title = option.description;
      const label = document.createElement('span');
      label.className = 'filter-count';
      button.append(label);
      button.addEventListener('click', () => {
        if (filters[key] === option.id) return;
        if (!embedded) rememberGallery();
        filters[key] = option.id;
        history.pushState({ ...history.state, isaaclabGallery: { position: galleryPosition } }, '', `?${updateGallery()}`);
      });
      document.querySelector(`#${key}-filters`).append(button);
      buttons.push({ key, option, button, label });
    }
  }
  document.querySelector('.filters').hidden = embedded
    && [...document.querySelectorAll('.filter-row')].every((row) => row.hidden);
  search.addEventListener('input', () => {
    if (!embedded) rememberGallery();
    filters.q = search.value.slice(0, 200);
    history.replaceState(history.state, '', `?${updateGallery()}`);
  });
  search.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !search.value) return;
    event.preventDefault();
    search.value = '';
    search.dispatchEvent(new Event('input'));
  });
  clear.addEventListener('click', () => {
    if (!embedded) rememberGallery();
    filters = { activity: 'all', physics: 'all', q: '' };
    history.pushState({ ...history.state, isaaclabGallery: { position: galleryPosition } }, '', `?${updateGallery()}`);
  });
  window.addEventListener('popstate', () => {
    filters = readFilters();
    updateGallery();
    const selection = new URLSearchParams(location.search);
    const selected = pool.find((item) => item.id === resolveDemo(selection.get('demo')));
    if (!embedded && selected) startDemo(selected, selection);
    else {
      closePlayer();
      galleryPosition = history.state?.isaaclabGallery?.position || galleryPosition;
      if (embedded && selected) highlightDemo(selected.id);
      else if (!embedded) restoreGallery();
    }
  });

  highlightDemo = (id, scroll = false) => {
    id = resolveDemo(id);
    const selected = cards.find(({ item }) => item.id === id);
    if (!selected) return;
    if (activeDemo && activeDemo !== id) closePlayer();
    if (!matches(selected.item)) {
      filters = { activity: 'all', physics: 'all', q: '' };
      history.replaceState(null, '', `?${updateGallery()}`);
    }
    highlighted?.classList.remove('is-highlighted');
    highlighted = selected.card;
    highlighted.classList.add('is-highlighted');
    highlighted.focus({ preventScroll: true });
    if (scroll) highlighted.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    resize();
  };
  updateGallery();
  const selected = pool.find((item) => item.id === params.get('demo'));
  if (selected) {
    if (embedded) highlightDemo(selected.id);
    else startDemo(selected, params);
  } else if (!embedded && history.state?.isaaclabGallery?.position) restoreGallery();
}

try {
  let pool = demos;
  if (params.has('demos') && params.get('demos') !== 'all') {
    const ids = new Set(params.get('demos').split(',').map((id) => id.trim()).filter(Boolean));
    const unknown = [...ids].filter((id) => !demos.some((item) => item.id === id));
    if (!ids.size || unknown.length) throw new Error(`Unknown demo selection${unknown.length ? `: ${unknown.join(', ')}` : ''}`);
    pool = demos.filter((demo) => ids.has(demo.id));
  }
  showGallery(pool);
  notify('ready');
  resize();
} catch (error) {
  const message = document.createElement('p');
  message.className = 'empty gallery-error';
  message.setAttribute('role', 'alert');
  message.textContent = `Could not load the demo gallery: ${error.message}`;
  content.replaceChildren(message);
  notify('error', { message: error.message });
  resize();
}
