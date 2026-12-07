// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { GPUSession } from './gpu-session.js';
import { sceneControls } from './scene-controls.js';

import { loadCatalog, populatePicker, cpuSource, hasWebGPU } from './catalog.js';
import { setupGallery } from './gallery.js';
import { createPlaybackControls, setPlaybackButton } from './viewer/css/playback-controls.js';

let scenes = Object.create(null);
const $ = (selector) => document.querySelector(selector);
const transport = createPlaybackControls();
const [play, reset] = transport.children;
play.disabled = reset.disabled = true;
$('#gpu-host .browser-demo-viewport').append(transport);
const backend = $('#backend');
const preview = window.preview = { ready: false, failed: false, running: false, busy: false, tick: 0 };
let active, pending, animation, loading, epoch = 0, lastStep = 0, clearControls;
let transition = Promise.resolve(), clearWidget, renderGallery;
let route = null, lastCard;
const report = (message) => { $('#status').textContent = message; };
function playback(running) {
  preview.running = running;
  setPlaybackButton(play, running);
  const status = $('#playback-state');
  status.dataset.playback = running ? 'playing' : 'paused';
  status.textContent = running ? 'Running' : 'Paused';
}
const update = () => {
  preview.tick = active?.tick || 0;
  preview.positions = active?.values.particle_q;
  $('#frame').textContent = preview.tick;
  $('#time').textContent = (preview.tick * (active?.manifest.timestep || 0)).toFixed(3);
};
const fail = (error) => {
  preview.failed = true; playback(false);
  report(error.message || String(error)); $('#use-cpu').hidden = preview.backend === 'wasm';
};

async function dispose() {
  loading?.abort(); cancelAnimationFrame(animation); playback(false);
  try { await pending; } catch { /* The failed update is already reported. */ }
  active?.dispose(); active = null; clearControls?.(); clearControls = null;
  clearWidget?.(); clearWidget = null;
  $('#cpu-host').replaceChildren();
  preview.ready = false; preview.busy = false;
  preview.replay = preview.viewer = preview.device = preview.widget = null;
  preview.positions = null; preview.controls = {};
}

async function advance(count = 1) {
  if (!active || preview.busy) throw Error('A simulation update is already in flight.');
  const session = active;
  preview.busy = true;
  try {
    for (let i = 0; i < count; i++) await session.step();
    if (session === active) update();
  } finally { preview.busy = false; }
}
preview.advance = advance;
preview.setMaterial = (values) => active.set('material', values);
preview.setLaunchSpeed = (value) => active.set('launch_speed', [value]);
preview.reset = () => {
  const session = active, previous = pending, generation = epoch;
  playback(false); play.disabled = reset.disabled = true;
  pending = (async () => {
    try {
      await previous;
      if (!session || generation !== epoch) return;
      await session.reset();
      if (generation !== epoch) return;
      update(); preview.failed = false; report('');
    } catch (error) { if (generation === epoch) fail(error); }
    finally { if (session === active) play.disabled = reset.disabled = false; }
  })();
  return pending;
};
play.addEventListener('click', () => {
  if (preview.ready && !preview.failed) playback(!preview.running);
});
reset.addEventListener('click', preview.reset);
$('#use-cpu').addEventListener('click', () => navigate(preview.scene, 'wasm'));
backend.addEventListener('change', () => navigate(preview.scene, backend.value));
$('#scene').addEventListener('change', (event) => navigate(event.target.value, preview.requestedBackend || backend.value));

$('#gpu-host').addEventListener('keydown', (event) => {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || event.target !== $('#gpu-host canvas') || event.code !== 'Space' || play.disabled) return;
  event.preventDefault();
  play.click();
});

function galleryURL() {
  const url = new URL(location.href);
  for (const key of ['demo', 'backend', 'rope', 'wheels']) url.searchParams.delete(key);
  url.hash = '';
  return url;
}

function navigate(id, mode, { focus = false, keepVariant = true } = {}) {
  const url = keepVariant ? new URL(location.href) : galleryURL();
  if (id !== preview.scene) {
    url.searchParams.delete('rope');
    url.searchParams.delete('wheels');
  }
  url.searchParams.set('demo', id);
  if (mode === 'auto') url.searchParams.delete('backend');
  else url.searchParams.set('backend', mode);
  history.pushState({}, '', url);
  void fromURL(focus);
}

function load(id, mode) {
  const generation = ++epoch;
  loading?.abort();
  transition = transition.catch(() => {}).then(() => {
    if (generation !== epoch) return;
    return id ? open(id, mode, generation) : dispose();
  });
  return transition;
}

async function open(id, mode, generation) {
  // Serialize scene disposal, including an update already using mapped GPU data.
  await dispose();
  if (generation !== epoch) return;
  loading = new AbortController(); const signal = loading.signal;
  const current = () => generation === epoch && !signal.aborted;
  const useWebGPU = mode === 'webgpu' || (mode === 'auto' && scenes[id].defaultBackend === 'webgpu');
  preview.scene = id; preview.backend = useWebGPU ? 'webgpu' : 'wasm';
  preview.requestedBackend = mode; preview.failed = false; preview.tick = 0;
  backend.value = mode;
  $('#scene').value = id;
  backend.querySelector('[value=webgpu]').disabled = !hasWebGPU(scenes[id]);
  $('#use-cpu').hidden = true; play.disabled = reset.disabled = true;
  $('#gpu-host').hidden = !useWebGPU; $('#cpu-host').hidden = useWebGPU;
  $('#configuration').textContent = ''; $('#adapter').textContent = ''; update();
  if (!useWebGPU) { await mountWidget(id, current); return; }
  if (scenes[id].ropeModels) {
    await mountWidget(id, current, '', { variants: true });
    return;
  }
  if (scenes[id].webgpu && scenes[id].captureViewer === 'widget') {
    await mountWidget(id, current, '', { capture: scenes[id].webgpu });
    return;
  }
  if (!scenes[id].webgpu) {
    await mountWidget(id, current, scenes[id].steel ? '' : 'A WebGPU capture is not available for this example.', { steel: scenes[id].steel });
    return;
  }
  const session = new GPUSession();
  try {
    report('Loading generated kernels…');
    // A fresh canvas permits changing WebGL/2D contexts when switching scenes.
    const canvas = document.createElement('canvas'); canvas.tabIndex = 0;
    canvas.setAttribute('aria-label', `${scenes[id].title}. Drag to orbit, scroll to zoom.`);
    $('canvas').replaceWith(canvas);
    await session.load(new URL(scenes[id].webgpu, document.baseURI), canvas, signal, { hardwareOnly: mode === 'auto' });
    if (!current()) { session.dispose(); return; }
    $('#gpu-host').className = `browser-demo browser-demo-${session.demo.kind}`;
    active = session; preview.replay = session.replay; preview.viewer = session.viewer; preview.device = session.device;
    preview.controls = session.controls;
    const info = session.manifest.preview || {};
    $('#configuration').textContent = session.cartpole ? 'Pretrained policy · 120 Hz physics' :
      `${session.rigid ? `${session.values.body_q.length / 7} bodies` : `${info.particles || session.values.particle_q.length / 3} particles`}${info.iterations ? ` · ${info.iterations} solver iterations` : ''}`;
    $('#adapter').textContent = `${session.adapter.isFallbackAdapter ? 'Software WebGPU' : `WebGPU · ${session.adapter.vendor || 'local GPU'}`}${session.canvasFallback ? ' · 2D visualization' : ''}`;
    clearControls = sceneControls($('#controls'), session, report, preview.reset, scenes[id].parameterPresets);
    preview.ready = true; play.disabled = reset.disabled = false; update(); report('');
    session.device.addEventListener('uncapturederror', (event) => { if (current()) fail(event.error); });
    session.device.lost.then((info) => { if (current() && info.reason !== 'destroyed') fail(Error('The GPU session ended. Switch scene or use CPU to restart.')); });
    const minimumMs = session.adapter.isFallbackAdapter ? 50 : 1000 / 60;
    const stepsPerUpdate = session.adapter.isFallbackAdapter ? 1 : Math.max(1, Math.round((1 / 60) / session.manifest.timestep));
    const frame = (now) => {
      if (!current()) return;
      try { session.viewer.render(); session.controller?.plot.draw(); } catch (error) { fail(error); }
      if (preview.running && !preview.busy && !document.hidden && now - lastStep >= minimumMs) {
        if (info.maxSteps && session.tick >= info.maxSteps) { playback(false); report('Preview horizon reached. Reset to replay.'); }
        else {
          lastStep = now;
          pending = advance(Math.min(stepsPerUpdate, info.maxSteps ? info.maxSteps - session.tick : stepsPerUpdate))
            .catch((error) => { if (current()) fail(error); });
        }
      }
      animation = requestAnimationFrame(frame);
    };
    animation = requestAnimationFrame(frame);
  } catch (error) {
    session.dispose();
    if (current()) await mountWidget(id, current, error.message || String(error));
  }
}

async function mountWidget(id, current, reason = '', { steel, capture, variants } = {}) {
  const requested = steel || capture || variants ? 'webgpu' : 'wasm';
  preview.backend = requested; preview.gpuFailure = reason;
  preview.failed = false; preview.ready = false;
  $('#gpu-host').hidden = true; $('#cpu-host').hidden = false;
  report(`${reason ? `${reason} ` : ''}Loading ${steel || capture || variants ? 'WebGPU' : 'the CPU simulation'}…`);
  try {
    await import('./viewer/css/browser-demo.js');
    if (!current()) return;
    const host = $('#cpu-host');
    const onReady = (event) => {
      if (!current()) return;
      const widget = event.target;
      const gpu = widget.simulation?.backend === 'webgpu';
      preview.widget = widget; preview.ready = true; preview.failed = false;
      preview.backend = gpu ? 'webgpu' : 'wasm';
      const fallback = widget.simulation?.backendFallback || (variants && !gpu
        ? 'This pulley variant uses CPU; WebGPU remains preferred for supported variants.' : '');
      preview.gpuFailure = fallback || reason;
      const engine = gpu ? (steel ? 'Steel · WebGPU' : 'Captured Warp kernels · WebGPU') : 'CPU · WebAssembly';
      report(fallback || reason ? `${fallback || reason} ${engine}.` : engine);
    };
    const onError = (event) => { if (current()) fail(Error(event.detail.message)); };
    // Pulley controls replace their widget; bubbling events retain these listeners.
    host.addEventListener('browser-demo-ready', onReady);
    host.addEventListener('browser-demo-error', onError);
    clearWidget = () => {
      host.removeEventListener('browser-demo-ready', onReady);
      host.removeEventListener('browser-demo-error', onError);
    };
    const widget = document.createElement('isaaclab-browser-demo');
    widget.setAttribute('src', cpuSource(scenes[id], new URL(location.href).searchParams));
    widget.setAttribute('demo-title', scenes[id].title);
    if (steel) widget.setAttribute('webgpu-src', new URL(steel, document.baseURI));
    if (capture) widget.setAttribute('capture-src', new URL(capture, document.baseURI));
    if (variants) widget.setAttribute('capture-variants', id);
    host.append(widget); preview.widget = widget;
  } catch (error) { if (current()) fail(error); }
}

function fromURL(focus = false) {
  const params = new URL(location.href).searchParams;
  const requested = params.get('demo');
  const id = requested === 'franka_reach' ? 'ur10_reach' : requested;
  const selected = Object.hasOwn(scenes, id) ? id : null;
  const requestedBackend = params.get('backend');
  const mode = requestedBackend === 'wasm' || requestedBackend === 'webgpu' ? requestedBackend : 'auto';
  $('#gallery-page').hidden = Boolean(selected);
  $('#player-page').hidden = !selected;
  const target = galleryURL();
  for (const link of document.querySelectorAll('[data-gallery-link]')) link.href = target;
  document.title = selected ? `${scenes[selected].title} | Isaac Lab` : 'Interactive demos | Isaac Lab';
  if (selected) {
    $('#title').textContent = scenes[selected].title;
    $('#scope').textContent = scenes[selected].description || '';
    if (focus) {
      window.scrollTo(0, 0);
      $('#title').focus({ preventScroll: true });
    }
  } else {
    renderGallery?.(new URL(location.href));
    if (focus) (lastCard && !lastCard.hidden ? lastCard : $('#gallery-title')).focus();
  }
  const next = JSON.stringify([selected, mode, params.get('rope'), params.get('wheels')]);
  if (next === route) return transition;
  route = next;
  return load(selected, mode);
}

function updateFilters(filter, query) {
  const url = new URL(location.href);
  if (filter === 'all') url.searchParams.delete('filter');
  else url.searchParams.set('filter', filter);
  if (query) url.searchParams.set('q', query);
  else url.searchParams.delete('q');
  history.replaceState({}, '', url);
}

document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const link = event.target.closest('a[data-gallery-link], a[data-demo]');
  if (!link) return;
  if (link.dataset.demo && !Object.hasOwn(scenes, link.dataset.demo)) return;
  event.preventDefault();
  if (link.hasAttribute('data-gallery-link')) {
    if (!new URL(location.href).searchParams.has('demo')) return;
    history.pushState({}, '', galleryURL());
    void fromURL(true);
  } else {
    lastCard = link.matches('.demo-card') ? link : null;
    navigate(link.dataset.demo, 'auto', { focus: true, keepVariant: false });
  }
});

const theme = $('#theme-toggle');
function setTheme(value) {
  document.documentElement.dataset.theme = value;
  const label = value === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
  theme.setAttribute('aria-label', label);
  theme.title = label;
}
try {
  if (localStorage.getItem('isaaclab-web-theme') === 'dark') setTheme('dark');
} catch { /* The default theme is available without storage. */ }
theme.addEventListener('click', () => {
  const value = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  setTheme(value);
  try { localStorage.setItem('isaaclab-web-theme', value); } catch { /* Theme still applies for this page. */ }
});

addEventListener('popstate', () => { void fromURL(true); });
addEventListener('pagehide', () => {
  route = null;
  void load(null, 'auto');
});
addEventListener('pageshow', (event) => { if (event.persisted) void fromURL(); });

try {
  scenes = await loadCatalog(new URL('./catalog.json', import.meta.url));
  populatePicker($('#scene'), scenes);
  renderGallery = setupGallery(scenes, updateFilters);
  await fromURL();
} catch (error) {
  $('#catalog-status').textContent = error.message || String(error);
  fail(error);
}
