// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import * as THREE from '../vendor/three.module.min.js';
import { addIsaacLabGround } from './browser-ground.js';
import { OrbitCamera } from './browser-orbit.js';

export class RigidViewer {
  static async load(canvas, simulation) {
    const viewer = new RigidViewer(canvas, simulation);
    try {
      viewer.disposeGround = await addIsaacLabGround(viewer.scene);
      return viewer;
    } catch (error) {
      viewer.dispose();
      throw error;
    }
  }

  constructor(canvas, simulation) {
    this.canvas = canvas;
    this.simulation = simulation;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.35;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#eef3f5');
    this.scene.fog = new THREE.Fog('#eef3f5', 9, 24);
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#a2b1b9', 1.4));
    const key = new THREE.DirectionalLight('#fffdf7', 2.6);
    key.position.set(3, 7, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4;
    key.shadow.camera.right = 4;
    key.shadow.camera.top = 4;
    key.shadow.camera.bottom = -4;
    this.scene.add(key);

    this.stage = new THREE.Group();
    this.stage.rotation.x = -Math.PI / 2;
    this.scene.add(this.stage);
    const visualization = simulation.manifest.visualization;
    this.bodies = Array.from({ length: visualization.bodyCount }, () => new THREE.Group());
    this.bodies.forEach((body) => this.stage.add(body));
    this.geometries = [];
    this.materials = [];
    const groundIsRaised = visualization.ground && (Math.abs(visualization.ground.transform[2]) > 1e-4
      || visualization.ground.transform.slice(3, 6).some((value) => Math.abs(value) > 1e-4));
    if (groundIsRaised) {
      const ground = visualization.ground;
      const thickness = 0.08;
      const geometry = new THREE.BoxGeometry(ground.size[0], ground.size[1], thickness);
      const material = new THREE.MeshStandardMaterial({ color: '#87959b', roughness: 0.67, metalness: 0.08 });
      const ramp = new THREE.Mesh(geometry, material);
      ramp.position.fromArray(ground.transform.slice(0, 3));
      ramp.quaternion.fromArray(ground.transform.slice(3));
      ramp.translateZ(-thickness / 2);
      ramp.castShadow = true;
      ramp.receiveShadow = true;
      this.stage.add(ramp);
      this.geometries.push(geometry);
      this.materials.push(material);
    }
    for (const shape of [...visualization.shapes, ...(simulation.manifest.isaacLabDemo.fixtures || [])]) {
      if (!['box', 'capsule'].includes(shape.type)) throw new Error(`Unsupported rigid shape: ${shape.type}`);
      const geometry = shape.type === 'capsule'
        ? new THREE.CapsuleGeometry(shape.radius, shape.length, 6, 12)
        : new THREE.BoxGeometry(...shape.size);
      if (shape.type === 'capsule') geometry.rotateX(Math.PI / 2);
      const material = new THREE.MeshStandardMaterial({ color: shape.color, roughness: 0.35, metalness: 0.12 });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.fromArray(shape.transform.slice(0, 3));
      mesh.quaternion.fromArray(shape.transform.slice(3));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      (shape.body === undefined || shape.body < 0 ? this.stage : this.bodies[shape.body]).add(mesh);
      this.geometries.push(geometry);
      this.materials.push(material);
    }
    if (simulation.manifest.isaacLabDemo.kind === 'joint_pd') {
      const { pivotHeight, linkLengths } = simulation.manifest.isaacLabDemo;
      const supportMaterial = new THREE.MeshStandardMaterial({ color: '#54656d', metalness: 0.35, roughness: 0.35 });
      const ghostMaterial = new THREE.MeshStandardMaterial({ color: '#e68838', transparent: true, opacity: 0.4, depthWrite: false });
      const supportGeometry = new THREE.BoxGeometry(0.08, 0.08, pivotHeight);
      const support = new THREE.Mesh(supportGeometry, supportMaterial);
      support.position.set(0, -0.28, pivotHeight / 2);
      support.castShadow = true;
      this.stage.add(support);
      const axleGeometry = new THREE.CylinderGeometry(0.11, 0.11, 0.44, 24);
      const axle = new THREE.Mesh(axleGeometry, supportMaterial);
      axle.position.set(0, -0.1, pivotHeight);
      axle.castShadow = true;
      this.stage.add(axle);
      this.targetGhost = new THREE.Group();
      this.targetGhost.position.z = pivotHeight;
      this.targetLinks = [];
      let parent = this.targetGhost;
      linkLengths.forEach((length, index) => {
        const targetLink = new THREE.Group();
        if (index) targetLink.position.z = -linkLengths[index - 1];
        parent.add(targetLink);
        const ghostGeometry = new THREE.BoxGeometry(0.15 - index * 0.02, 0.19 - index * 0.02, length);
        const ghost = new THREE.Mesh(ghostGeometry, ghostMaterial);
        ghost.position.z = -length / 2;
        targetLink.add(ghost);
        this.targetLinks.push(targetLink);
        this.geometries.push(ghostGeometry);
        parent = targetLink;
        if (index) {
          const jointGeometry = new THREE.SphereGeometry(0.095 - index * 0.01, 20, 12);
          const jointMesh = new THREE.Mesh(jointGeometry, supportMaterial);
          this.bodies[index].add(jointMesh);
          this.geometries.push(jointGeometry);
        }
      });
      this.stage.add(this.targetGhost);
      this.geometries.push(supportGeometry, axleGeometry);
      this.materials.push(supportMaterial, ghostMaterial);
    }
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 35);
    const jointPd = simulation.manifest.isaacLabDemo.kind === 'joint_pd';
    const demo = simulation.manifest.isaacLabDemo;
    this.target = new THREE.Vector3(...(demo.cameraTarget || [0, jointPd ? 1.1 : 0.85, 0]));
    this.orbit = new OrbitCamera(canvas, this.camera, demo.cameraAzimuth ?? (jointPd ? Math.PI / 2 : 1.25), demo.cameraElevation ?? (jointPd ? 0.12 : 0.35), demo.cameraRadius ?? (jointPd ? 4.2 : 5.2));
  }

  render() {
    const poses = this.simulation.binding('body_q');
    this.bodies.forEach((body, index) => {
      const offset = index * 7;
      const position = poses.subarray(offset, offset + 3);
      if (!position.every(Number.isFinite)) throw new Error('Non-finite rigid body position');
      body.position.fromArray(position);
      body.quaternion.fromArray(poses.subarray(offset + 3, offset + 7));
    });
    if (this.targetLinks) {
      const targets = this.simulation.binding('target_q');
      this.targetLinks.forEach((link, index) => { link.rotation.y = targets[index]; });
    }
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const resized = this.canvas.width !== Math.round(width * ratio) || this.canvas.height !== Math.round(height * ratio);
    const firstFrame = !this.frameBounds;
    if (resized) {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
    }
    if (firstFrame) {
      this.stage.updateMatrixWorld(true);
      this.frameBounds = new THREE.Box3().setFromObject(this.stage);
      const demo = this.simulation.manifest.isaacLabDemo;
      if (demo.kind === 'rigid_friction') {
        const ground = this.simulation.manifest.visualization.ground;
        const surface = new THREE.Matrix4().compose(new THREE.Vector3().fromArray(ground.transform),
          new THREE.Quaternion().fromArray(ground.transform, 3), new THREE.Vector3(1, 1, 1)).premultiply(this.stage.matrixWorld);
        const course = new THREE.Box3();
        for (const body of this.bodies) course.expandByObject(body);
        course.applyMatrix4(surface.clone().invert());
        // The plane is context; frame the occupied lanes and their downhill runout.
        course.max.x = Math.max(course.max.x, ground.size[0] / 2 + course.getSize(new THREE.Vector3()).z / 2);
        course.min.z = Math.min(0, course.min.z);
        this.frameBounds = course.applyMatrix4(surface);
        if (!demo.cameraTarget) this.target.x = this.frameBounds.getCenter(new THREE.Vector3()).x;
      }
      if (demo.kind === 'dominoes') {
        // The last slab falls and slides beyond the initially upright row.
        this.frameBounds.max.x += 2 * Math.max(...this.simulation.manifest.visualization.shapes.map((shape) => shape.size[2]));
        this.target.x = this.frameBounds.getCenter(new THREE.Vector3()).x;
      }
      if (this.targetLinks) {
        const reach = demo.linkLengths.reduce((sum, length) => sum + length, 0);
        const target = this.simulation.manifest.parameters.find((parameter) => parameter.binding === 'target_q');
        const angle = Math.max(Math.abs(target.minimum), Math.abs(target.maximum));
        const width = reach * Math.sin(Math.min(angle, Math.PI / 2)) + .1;
        // Only the selected joint is commanded; leave space for its full target sweep.
        this.frameBounds.expandByPoint(new THREE.Vector3(-width, demo.pivotHeight - reach - .1, -.12));
        this.frameBounds.expandByPoint(new THREE.Vector3(width, demo.pivotHeight + .1, .12));
      }
      this.frameBounds.translate(this.target.clone().negate());
    }
    if (firstFrame || resized) {
      this.orbit.resize(width, height, this.simulation.manifest.isaacLabDemo.kind === 'rigid_friction' ? 1.5 : 1.1);
      this.orbit.fit(this.frameBounds);
    }
    this.orbit.update(this.target);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposeGround?.();
    this.orbit?.dispose();
    this.geometries?.forEach((geometry) => geometry.dispose());
    this.materials?.forEach((material) => material.dispose());
    this.renderer?.dispose();
  }
}
