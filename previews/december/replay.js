// Browser runner for the generated Warp WebGPU APIC schedule.
// Physics remains in the producer's WGSL; this file only allocates and replays.
const integer = (value, label, max = 0xffffffff) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error(`Invalid ${label}`);
  return value;
};
const unbase64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const digest = async (data) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', data))]
  .map((n) => n.toString(16).padStart(2, '0')).join('');
const identity = (source, entry) => digest(new TextEncoder().encode(entry + '\0' + source));

// Decode the precompressed artifacts independently of the static server settings.
const decodeGzip = (response) =>
  new Response(response.body.pipeThrough(new DecompressionStream('gzip')));

export class WarpWebGPUReplay {
  static async load(url, options = {}) {
    const response = await fetch(url, { signal: options.signal });
    if (!response.ok) throw Error(`Schedule request failed (${response.status})`);
    const manifest = await decodeGzip(response).json();
    if (manifest.version !== 1 || !Array.isArray(manifest.commands)) throw Error('Unsupported replay manifest');
    const byteLength = integer(manifest.heap?.byteLength, 'heap size');
    if (byteLength < 16 || byteLength % 4) throw Error('Heap must contain aligned diagnostic/storage words');
    const initial = await fetch(new URL(manifest.heap.file, response.url), { signal: options.signal }).then((r) => {
      if (!r.ok) throw Error(`Heap request failed (${r.status})`);
      return decodeGzip(r).arrayBuffer();
    });
    if (initial.byteLength !== byteLength) throw Error('Heap snapshot size mismatch');
    if (manifest.heap.sha256 && await digest(initial) !== manifest.heap.sha256) throw Error('Heap snapshot checksum mismatch');
    let device = options.device;
    if (!device) {
      if (!navigator.gpu) throw Error('WebGPU is unavailable');
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw Error('No WebGPU adapter');
      if (byteLength > Math.min(adapter.limits.maxBufferSize, adapter.limits.maxStorageBufferBindingSize)) {
        throw Error('Captured heap exceeds the adapter storage limit');
      }
      device = await adapter.requestDevice({ requiredLimits: {
        maxStorageBufferBindingSize: Math.max(128 * 1024 * 1024, byteLength),
        maxBufferSize: Math.max(256 * 1024 * 1024, byteLength),
      } });
    }
    if (byteLength > Math.min(device.limits.maxBufferSize, device.limits.maxStorageBufferBindingSize)) {
      throw Error('Captured heap exceeds the negotiated device storage limit');
    }
    const replay = new WarpWebGPUReplay(device, manifest, initial, !options.device);
    try { await replay.prepare(options.signal); return replay; } catch (error) { replay.dispose(); throw error; }
  }

  constructor(device, manifest, initial, ownsDevice) {
    this.device = device;
    this.manifest = manifest;
    this.initial = initial;
    this.ownsDevice = ownsDevice;
    this.uniforms = [];
    this.commands = [];
    this.stats = { submissions: 0, dispatches: 0, replayedFrames: 0, readbacks: 0, uploadedBytes: 0 };
    this.heap = device.createBuffer({ size: initial.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.reset();
  }

  async prepare(signal) {
    const definitions = new Map();
    for (const node of this.manifest.commands) {
      signal?.throwIfAborted();
      if ('clear' in node) {
        if (!Array.isArray(node.clear) || node.clear.length !== 2) throw Error('Invalid clear command');
        const [offset, size] = node.clear.map((n) => integer(n, 'clear range'));
        if (offset % 4 || size % 4 || offset + size > this.initial.byteLength) throw Error('Invalid clear span');
        this.commands.push({ clear: [offset, size] });
        continue;
      }
      const id = node.pipeline;
      if (typeof id !== 'string' || id.length !== 64) throw Error('Invalid pipeline identity');
      if ('source' in node) {
        if (typeof node.source !== 'string' || !node.source || typeof node.entry !== 'string' || !node.entry) throw Error('Invalid shader definition');
        if (await identity(node.source, node.entry) !== id) throw Error('Shader identity mismatch');
        if (!definitions.has(id)) {
          const module = this.device.createShaderModule({ label: node.key, code: node.source });
          definitions.set(id, this.device.createComputePipelineAsync({ label: node.key, layout: 'auto',
            compute: { module, entryPoint: node.entry } }));
        }
      }
      if (!definitions.has(id)) throw Error('Undefined shader pipeline');
      if (!Array.isArray(node.count) || node.count.length !== 3) throw Error('Invalid workgroup dimensions');
      const count = node.count.map((n) => integer(n, 'workgroup count', this.device.limits.maxComputeWorkgroupsPerDimension));
      const params = unbase64(node.params);
      if (!params.byteLength || params.byteLength % 16 || params.byteLength > this.device.limits.maxUniformBufferBindingSize) throw Error('Invalid uniform byte length');
      const uniform = this.device.createBuffer({ size: params.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.uniforms.push(uniform);
      this.device.queue.writeBuffer(uniform, 0, params);
      const pipeline = await definitions.get(id);
      const group = this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.heap } }, { binding: 1, resource: { buffer: uniform } },
      ] });
      this.commands.push({ pipeline, group, count, key: node.key });
    }
    this.pipelineCount = definitions.size;
  }

  step(repetitions = 1) {
    integer(repetitions, 'replay count', 10000);
    if (!repetitions) return;
    let encoder = this.device.createCommandEncoder(), compute = null, encoded = 0, previous = null;
    const end = () => { if (compute) { compute.end(); compute = null; previous = null; } };
    const submit = () => { end(); this.device.queue.submit([encoder.finish()]); this.stats.submissions++; };
    for (let frame = 0; frame < repetitions; frame++) {
      for (const command of this.commands) {
        if (encoded === 256) { submit(); encoder = this.device.createCommandEncoder(); encoded = 0; }
        if (command.clear) { end(); encoder.clearBuffer(this.heap, ...command.clear); }
        else {
          if (!compute) compute = encoder.beginComputePass();
          if (command.pipeline !== previous) { compute.setPipeline(command.pipeline); previous = command.pipeline; }
          compute.setBindGroup(0, command.group);
          compute.dispatchWorkgroups(...command.count);
          this.stats.dispatches++;
        }
        encoded++;
      }
    }
    submit();
    this.stats.replayedFrames += repetitions;
  }

  binding(name) {
    const binding = this.manifest.bindings[name];
    if (!binding) throw Error(`Unknown binding: ${name}`);
    integer(binding.byteOffset, 'binding offset'); integer(binding.byteLength, 'binding length');
    if (binding.byteOffset % 4 || binding.byteLength % 4 || binding.byteOffset + binding.byteLength > this.initial.byteLength) throw Error('Invalid binding span');
    return binding;
  }

  writeBinding(name, value) {
    const binding = this.binding(name);
    if (!ArrayBuffer.isView(value) || value.byteLength !== binding.byteLength) throw Error('Input byte length mismatch');
    this.device.queue.writeBuffer(this.heap, binding.byteOffset, value);
    this.stats.uploadedBytes += value.byteLength;
  }

  async readBinding(name) {
    const binding = this.binding(name);
    const staging = this.device.createBuffer({ size: binding.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.heap, binding.byteOffset, staging, 0, binding.byteLength);
      this.device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const result = staging.getMappedRange().slice(0);
      staging.unmap(); this.stats.readbacks++;
      return result;
    } finally { staging.destroy(); }
  }

  reset() {
    this.device.queue.writeBuffer(this.heap, 0, this.initial);
    this.stats.uploadedBytes += this.initial.byteLength;
    this.stats.replayedFrames = 0;
  }

  dispose() {
    this.heap?.destroy(); this.uniforms.forEach((buffer) => buffer.destroy());
    this.uniforms = []; if (this.ownsDevice) this.device.destroy();
  }
}
