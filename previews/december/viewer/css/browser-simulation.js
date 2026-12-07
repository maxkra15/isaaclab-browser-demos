// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

const arrayTypes = {
  float32: [Float32Array, 'HEAPF32'], float64: [Float64Array, 'HEAPF64'],
  int32: [Int32Array, 'HEAP32'], uint32: [Uint32Array, 'HEAPU32'],
};

export async function loadBinaryFiles(url, files, label, signal) {
  return Promise.all(files.map(async (file) => {
    const response = await fetch(new URL(file, url), { cache: 'no-cache', signal });
    if (!response.ok) throw new Error(`${label} request failed (${response.status})`);
    return response.arrayBuffer();
  }));
}

export class BrowserSimulation {
  static async load(source, wasmSource, manifest, signal) {
    const url = new URL(source, globalThis.document?.baseURI || globalThis.location.href);
    if (!manifest) {
      const response = await fetch(url, { cache: 'no-cache', signal });
      if (!response.ok) throw new Error(`Manifest request failed (${response.status})`);
      manifest = await response.json();
    }
    if (manifest.bundleVersion !== 1 || manifest.abiVersion !== 1) throw new Error('Unsupported simulation bundle');
    const moduleUrl = new URL(manifest.module, url);
    moduleUrl.search = url.search;
    const factory = (await import(moduleUrl.href)).default;
    const wasmUrl = new URL(wasmSource || manifest.wasm, url);
    const options = { locateFile: (name) => name.endsWith('.wasm') ? wasmUrl.href : new URL(name, url).href };
    const chunks = await loadBinaryFiles(url, wasmSource ? [wasmSource] : (manifest.wasmFiles || [manifest.wasm]), 'WebAssembly', signal);
    let stream = new Blob(chunks).stream();
    if (manifest.wasm.endsWith('.gz')) {
      if (!('DecompressionStream' in globalThis)) throw new Error('This browser cannot decompress the simulation bundle');
      stream = stream.pipeThrough(new DecompressionStream('gzip'));
    }
    options.wasmBinary = new Uint8Array(await new Response(stream).arrayBuffer());
    signal?.throwIfAborted();
    const module = await factory(options);
    const simulation = new BrowserSimulation(manifest, module);
    if (!simulation.init()) {
      simulation.dispose();
      throw new Error('Could not initialize WebAssembly simulation');
    }
    if (signal?.aborted) {
      simulation.dispose();
      signal.throwIfAborted();
    }
    simulation.url = url;
    return simulation;
  }

  constructor(manifest, module) {
    this.manifest = manifest;
    this.module = module;
    this.init = module.cwrap('newton_init', 'number', []);
    this.stepNative = module.cwrap('newton_step', 'number', []);
    this.resetNative = module.cwrap('newton_reset', 'number', []);
    this.disposeNative = module.cwrap('newton_dispose', null, []);
    this.pointer = module.cwrap('newton_get_param_ptr', 'number', ['string']);
    this.size = module.cwrap('newton_get_param_size', 'number', ['string']);
  }

  binding(name) {
    const metadata = this.manifest.bindings[name];
    if (!metadata) throw new Error(`Missing binding: ${name}`);
    const entry = arrayTypes[metadata.dtype];
    if (!entry) throw new Error(`Unsupported binding type: ${metadata.dtype}`);
    const [ArrayType, heap] = entry;
    const pointer = Number(this.pointer(name));
    if (!pointer || Number(this.size(name)) !== metadata.byteLength) throw new Error(`Invalid binding: ${name}`);
    return new ArrayType(this.module[heap].buffer, pointer, metadata.byteLength / ArrayType.BYTES_PER_ELEMENT);
  }

  step() { if (!this.stepNative()) throw new Error('Simulation step failed'); }
  set(name, values) { this.binding(name).set(values); }
  reset() { if (!this.resetNative()) throw new Error('Simulation reset failed'); }
  dispose() { this.disposeNative(); }
}

class WorkerSimulation {
  static async load(url, wasmSource, manifest, signal) {
    const simulation = new WorkerSimulation(url, manifest);
    const abort = () => simulation.dispose();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      signal?.throwIfAborted();
      if (!await simulation.request('load', { source: url.href, wasmSource, manifest })) {
        throw new DOMException('Simulation loading was cancelled', 'AbortError');
      }
      return simulation;
    } catch (error) {
      simulation.dispose();
      throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
    }
  }

  constructor(url, manifest) {
    this.url = url;
    this.manifest = manifest;
    this.async = true;
    this.epoch = 0;
    this.sequence = 0;
    this.pending = new Map();
    this.bindings = Object.fromEntries(Object.entries(manifest.bindings).map(([name, metadata]) => {
      const ArrayType = arrayTypes[metadata.dtype]?.[0];
      if (!ArrayType) throw new Error(`Unsupported binding type: ${metadata.dtype}`);
      return [name, new ArrayType(metadata.byteLength / ArrayType.BYTES_PER_ELEMENT)];
    }));
    // State that is both an input and output remains owned by the worker.
    this.inputNames = manifest.inputs.filter((name) => !manifest.outputs.includes(name));
    this.worker = new Worker(new URL('./browser-simulation-worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = ({ data }) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      if (data.epoch !== this.epoch) { pending.resolve(false); return; }
      if (data.error) { pending.reject(new Error(data.error)); return; }
      try {
        for (const [name, values] of Object.entries(data.bindings)) {
          if (values.byteLength !== this.bindings[name]?.byteLength) throw new Error(`Invalid worker binding: ${name}`);
          this.bindings[name].set(values);
        }
        pending.resolve(true);
      } catch (error) { pending.reject(error); }
    };
    const fail = (event) => {
      event.preventDefault?.();
      this.failure = new Error(event.message || 'Simulation worker failed');
      for (const pending of this.pending.values()) pending.reject(this.failure);
      this.pending.clear();
      this.dispose();
    };
    this.worker.onerror = fail;
    this.worker.onmessageerror = fail;
  }

  get busy() { return this.pending.size > 0; }
  binding(name) {
    if (!this.bindings[name]) throw new Error(`Missing binding: ${name}`);
    return this.bindings[name];
  }
  set(name, values) { this.binding(name).set(values); }

  request(type, details = {}) {
    if (this.disposed) return Promise.reject(this.failure || new Error('Simulation has been disposed'));
    const id = ++this.sequence;
    const inputs = Object.fromEntries(this.inputNames.map((name) => [name, this.binding(name).slice()]));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ type, id, epoch: this.epoch, inputs, ...details });
    });
  }

  step() { return this.busy ? Promise.resolve(false) : this.request('step'); }
  reset() {
    // The worker finishes its current atomic step, but its old result can no
    // longer overwrite the reset state or a more recent material selection.
    this.epoch += 1;
    for (const pending of this.pending.values()) pending.resolve(false);
    this.pending.clear();
    return this.request('reset');
  }
  dispose() {
    this.disposed = true;
    this.worker.terminate();
    for (const pending of this.pending.values()) pending.resolve(false);
    this.pending.clear();
  }
}

export async function loadSimulation(source, wasmSource, { signal, webgpuSource, captureSource } = {}) {
  const url = new URL(source, document.baseURI);
  let captureFailure;
  if (captureSource) {
    try {
      const { CapturedSimulation } = await import('./captured-simulation.js');
      return await CapturedSimulation.load(new URL(captureSource, document.baseURI), url, signal);
    } catch (error) {
      signal?.throwIfAborted();
      captureFailure = error.message;
    }
  }
  const response = await fetch(url, { cache: 'no-cache', signal });
  if (!response.ok) throw new Error(`Manifest request failed (${response.status})`);
  const manifest = await response.json();
  if (webgpuSource && manifest.isaacLabDemo?.kind === 'dominoes') {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(new Error('WebGPU startup timed out')), 20_000);
    try {
      const startup = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
      const { SteelDominoSimulation } = await import('./steel-simulation.js');
      startup.throwIfAborted();
      return await Promise.race([
        SteelDominoSimulation.load(webgpuSource, url, manifest, startup),
        new Promise((_, reject) => startup.addEventListener('abort', () => reject(startup.reason), { once: true })),
      ]);
    } catch (error) {
      signal?.throwIfAborted();
      const simulation = await BrowserSimulation.load(url, wasmSource, manifest, signal);
      simulation.backendFallback = error.message;
      return simulation;
    } finally {
      clearTimeout(timer);
    }
  }
  if (manifest.isaacLabDemo?.kind === 'mpm' && typeof Worker === 'function'
      && new URL(location.href).searchParams.get('worker') !== '0') {
    try { return await WorkerSimulation.load(url, wasmSource, manifest, signal); }
    catch (error) {
      if (signal?.aborted) throw error;
      console.warn('Simulation worker unavailable; using the local runtime.', error);
    }
  }
  const simulation = await BrowserSimulation.load(url, wasmSource, manifest, signal);
  if (captureFailure) simulation.backendFallback = captureFailure;
  return simulation;
}
