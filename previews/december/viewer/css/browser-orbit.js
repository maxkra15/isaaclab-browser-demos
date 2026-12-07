// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

export class OrbitCamera {
  constructor(canvas, camera, azimuth, elevation, distance, enablePan = false) {
    this.canvas = canvas;
    this.camera = camera;
    this.azimuth = azimuth;
    this.elevation = elevation;
    this.distance = distance;
    this.baseFov = camera.fov;
    this.referenceDistance = distance;
    this.fitDistance = distance;
    this.frameRight = [Math.sin(azimuth), 0, -Math.cos(azimuth)];
    this.frameUp = [-Math.sin(elevation) * Math.cos(azimuth), Math.cos(elevation), -Math.sin(elevation) * Math.sin(azimuth)];
    this.frameBack = [Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.sin(azimuth)];
    this.panOffset = camera.position.clone().set(0, 0, 0);
    this.focus = camera.position.clone();
    this.onPointerDown = (event) => {
      if (this.drag || (event.button !== 0 && !(enablePan && [1, 2].includes(event.button)))) return;
      event.preventDefault();
      this.drag = { x: event.clientX, y: event.clientY, id: event.pointerId,
        pan: enablePan && (event.button !== 0 || event.shiftKey) };
      canvas.setPointerCapture(event.pointerId);
    };
    this.onPointerMove = (event) => {
      if (!this.drag || event.pointerId !== this.drag.id) return;
      const dx = event.clientX - this.drag.x, dy = event.clientY - this.drag.y;
      if (this.drag.pan) {
        const scale = 2 * this.distance * Math.tan(camera.fov * Math.PI / 360) / canvas.clientHeight;
        const basis = camera.matrixWorld.elements;
        this.panOffset.x += scale * (-dx * basis[0] + dy * basis[4]);
        this.panOffset.y += scale * (-dx * basis[1] + dy * basis[5]);
        this.panOffset.z += scale * (-dx * basis[2] + dy * basis[6]);
      } else {
        this.azimuth += dx * 0.006;
        this.elevation = Math.max(0.05, Math.min(1.25, this.elevation + dy * 0.006));
      }
      this.drag.x = event.clientX;
      this.drag.y = event.clientY;
    };
    this.onPointerUp = (event) => { if (event.pointerId === this.drag?.id) this.drag = null; };
    this.onWheel = (event) => {
      event.preventDefault();
      const maximum = 6 * this.fitDistance / this.referenceDistance;
      this.distance = Math.max(0.35, Math.min(maximum, this.distance * Math.exp(event.deltaY * 0.001)));
    };
    this.onContextMenu = (event) => { if (enablePan) event.preventDefault(); };
    this.onDoubleClick = () => { if (enablePan) this.panOffset.set(0, 0, 0); };
    this.onBlur = () => {
      const id = this.drag?.id;
      this.drag = null;
      if (id !== undefined && canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    };
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('lostpointercapture', this.onPointerUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('contextmenu', this.onContextMenu);
    canvas.addEventListener('dblclick', this.onDoubleClick);
    window.addEventListener('blur', this.onBlur);
  }

  resize(width, height, minimumAspect = 0) {
    this.camera.aspect = width / height;
    const scale = minimumAspect > 0 ? Math.min(1, this.camera.aspect / minimumAspect) : 1;
    this.camera.fov = 2 * Math.atan(Math.tan(this.baseFov * Math.PI / 360) / scale) * 180 / Math.PI;
    this.camera.updateProjectionMatrix();
  }

  fit(bounds) {
    if (bounds.isEmpty()) return;
    const tangent = Math.tan(this.camera.fov * Math.PI / 360);
    let distance = this.referenceDistance;
    // Bounds are relative to the default focus. Keep manual zoom while refitting on resize.
    for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
      const horizontal = x * this.frameRight[0] + y * this.frameRight[1] + z * this.frameRight[2];
      const vertical = x * this.frameUp[0] + y * this.frameUp[1] + z * this.frameUp[2];
      const depth = x * this.frameBack[0] + y * this.frameBack[1] + z * this.frameBack[2];
      distance = Math.max(distance, depth + this.camera.near,
        depth + Math.abs(horizontal) / (tangent * this.camera.aspect * .84),
        depth + Math.abs(vertical) / (tangent * (vertical < 0 ? .76 : .84)));
    }
    this.distance *= distance / this.fitDistance;
    this.fitDistance = distance;
  }

  update(target) {
    this.focus.copy(target).add(this.panOffset);
    const horizontal = this.distance * Math.cos(this.elevation);
    this.camera.position.set(
      this.focus.x + horizontal * Math.cos(this.azimuth),
      this.focus.y + this.distance * Math.sin(this.elevation),
      this.focus.z + horizontal * Math.sin(this.azimuth),
    );
    this.camera.lookAt(this.focus);
  }

  dispose() {
    this.onBlur();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('lostpointercapture', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('dblclick', this.onDoubleClick);
    window.removeEventListener('blur', this.onBlur);
  }
}
