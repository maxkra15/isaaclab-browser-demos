// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

// Rendering-only fallback: every moving vertex comes from captured physics state.
import * as THREE from './viewer/vendor/three.module.min.js';
import { OrbitCamera } from './viewer/css/browser-orbit.js';

const point = (x, y, z) => new THREE.Vector3(x, z, -y);
const boxFaces = [[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]];
const boxVertices = (size, center, quaternion = new THREE.Quaternion()) => {
  const vertices = [];
  for (const x of [-1,1]) for (const y of [-1,1]) for (const z of [-1,1]) {
    const v = new THREE.Vector3(x*size[0]/2,y*size[1]/2,z*size[2]/2).applyQuaternion(quaternion).add(center);
    vertices.push(point(v.x,v.y,v.z));
  }
  return vertices;
};

export class CanvasSimulationViewer {
  constructor(canvas, simulation) {
    this.canvas = canvas; this.context = canvas.getContext('2d', { alpha: false }); this.simulation = simulation;
    if (!this.context) throw Error('No compatible visualization context.');
    this.demo = simulation.manifest.isaacLabDemo; this.cartpole = this.demo.kind === 'cartpole';
    this.rigid = !this.cartpole && Boolean(simulation.manifest.visualization.bodyCount);
    this.color = new THREE.Color('#e8f0ec'); this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42,1,.02,100);
    this.target = new THREE.Vector3(...(this.demo.cameraTarget || (this.cartpole ? [0,2.35,0] : [0,.35,0])));
    this.orbit = new OrbitCamera(canvas,this.camera,this.demo.cameraAzimuth ?? (this.cartpole ? .2 : 1.57),
      this.demo.cameraElevation ?? .3,this.demo.cameraRadius ?? (this.cartpole ? 3.2 : 2),true);
    this.bounds = new THREE.Box3(); this.staticFaces = [];
    const addFaces = (vertices, color, frame = true) => {
      if (frame) for (const v of vertices) this.bounds.expandByPoint(v);
      for (const indices of boxFaces) this.staticFaces.push({ vertices: indices.map((i) => vertices[i]), color });
    };
    for (const box of this.demo.supportBoxes || []) addFaces(boxVertices(box.size,new THREE.Vector3(...box.position)),box.color || '#647b87');
    const cylinders = this.demo.cylinder ? [this.demo.cylinder] : this.demo.supports || [];
    for (const support of cylinders) {
      const rings = [-1,1].map((side) => Array.from({length:24},(_,i) => {
        const angle = i*Math.PI/12;
        return point(support.position[0]+support.radius*Math.cos(angle),support.position[1]+side*support.height/2,
          support.position[2]+support.radius*Math.sin(angle));
      }));
      for (const ring of rings) {
        this.staticFaces.push({vertices:ring,color:'#9aadb5'});
        for (const v of ring) this.bounds.expandByPoint(v);
      }
      for (let i=0;i<24;i++) this.staticFaces.push({vertices:[rings[0][i],rings[0][(i+1)%24],rings[1][(i+1)%24],rings[1][i]],color:'#a7b7bd'});
    }
    const ground = simulation.manifest.visualization.ground;
    if (ground && (Math.abs(ground.transform[2]) > 1e-4 || ground.transform.slice(3,6).some((n) => Math.abs(n)>1e-4))) {
      const rotation = new THREE.Quaternion(...ground.transform.slice(3));
      const center = new THREE.Vector3(0,0,-.04).applyQuaternion(rotation).add(new THREE.Vector3(...ground.transform.slice(0,3)));
      addFaces(boxVertices([...ground.size,.08],center,rotation),'#87959b',false);
    }
    if (this.demo.kind === 'joint_pd') {
      const height = this.demo.pivotHeight;
      addFaces(boxVertices([.08,.08,height],new THREE.Vector3(0,-.28,height/2)),'#54656d');
    }
    if (this.demo.tub) {
      const { halfWidth: w, halfDepth: d, height: h, thickness: t } = this.demo.tub;
      addFaces(boxVertices([2*(w+t),2*(d+t),t],new THREE.Vector3(0,0,-t/2)),'#bdcbd0');
      for (const side of [-1,1]) {
        addFaces(boxVertices([t,2*(d+t),h],new THREE.Vector3(side*(w+t/2),0,h/2)),'#bed0d744');
        addFaces(boxVertices([2*w,t,h],new THREE.Vector3(0,side*(d+t/2),h/2)),'#bed0d744');
      }
    }
    if (this.cartpole) {
      for (const shape of this.demo.shapes.filter((s) => s.body < 0)) {
        addFaces(boxVertices(shape.halfExtents.map((n) => 2*n),new THREE.Vector3(...shape.position),new THREE.Quaternion(...shape.quaternion)),'#647b87',false);
      }
      // Keep the full rail visible where it crosses the viewport, without fitting
      // all eight metres at the expense of the cart and pole.
      this.bounds.expandByPoint(new THREE.Vector3(-.4,1.8,-.8));
      this.bounds.expandByPoint(new THREE.Vector3(.4,3.1,.8));
    } else if (this.rigid) {
      this.rigidShapes = [...simulation.manifest.visualization.shapes, ...(this.demo.fixtures || [])];
      for (const shape of this.rigidItems()) {
        const vertices = shape.vertices || [shape.a, shape.b];
        for (const v of vertices) this.bounds.expandByPoint(v);
        if (shape.radius) this.bounds.expandByScalar(shape.radius);
      }
    } else {
      const q = simulation.binding('particle_q');
      for (let i=0;i<q.length;i+=3) this.bounds.expandByPoint(point(q[i],q[i+1],q[i+2]));
      this.bounds.expandByScalar(this.demo.particleRadius || .008);
    }
    if (!this.cartpole && this.demo.ground !== false) this.bounds.min.y = Math.min(0,this.bounds.min.y);
    this.bounds.translate(this.target.clone().negate());
  }

  rigidItems() {
    const q = this.simulation.binding('body_q'), items = [];
    for (const shape of this.rigidShapes) {
      const local = shape.transform;
      const center = new THREE.Vector3(...local.slice(0,3));
      const rotation = new THREE.Quaternion(...local.slice(3));
      if (shape.body >= 0) {
        const offset = shape.body*7, bodyRotation = new THREE.Quaternion(...q.slice(offset+3,offset+7));
        center.applyQuaternion(bodyRotation).add(new THREE.Vector3(...q.slice(offset,offset+3)));
        rotation.premultiply(bodyRotation);
      }
      if (shape.type === 'box') {
        const vertices = boxVertices(shape.size,center,rotation);
        for (const indices of boxFaces) items.push({ vertices: indices.map((i) => vertices[i]), color: shape.color });
      } else if (shape.type === 'capsule') {
        const ends = [-1,1].map((side) => {
          const p = new THREE.Vector3(0,0,side*shape.length/2).applyQuaternion(rotation).add(center);
          return point(p.x,p.y,p.z);
        });
        items.push({ a: ends[0], b: ends[1], radius: shape.radius, color: shape.color });
      } else throw Error(`Unsupported canvas rigid shape: ${shape.type}`);
    }
    return items;
  }

  setParticleColor(color) { this.color.set(color); }

  render() {
    const width=this.canvas.clientWidth,height=this.canvas.clientHeight,ratio=Math.min(devicePixelRatio || 1,2);
    if (!width || !height) return;
    if (this.canvas.width!==Math.round(width*ratio) || this.canvas.height!==Math.round(height*ratio)) {
      this.canvas.width=Math.round(width*ratio); this.canvas.height=Math.round(height*ratio);
      this.orbit.resize(width,height,this.demo.kind==='cloth_bending' ? 1.25 : 1); this.orbit.fit(this.bounds);
    }
    if (this.cartpole) { const q=this.simulation.binding('body_q'); this.target.x=q[0]; this.target.z=-q[1]; }
    this.orbit.update(this.target); this.camera.updateMatrixWorld(true);
    const ctx=this.context;
    ctx.setTransform(ratio,0,0,ratio,0,0); ctx.fillStyle='#f3f6f7'; ctx.fillRect(0,0,width,height);
    const project=(v) => { const p=v.clone().project(this.camera); return {x:(p.x+1)*width/2,y:(1-p.y)*height/2,visible:p.z>-1 && p.z<1}; };
    const polygon=(vertices,color) => {
      const points=vertices.map(project); if (points.some((p) => !p.visible)) return;
      ctx.beginPath(); points.forEach((p,i) => i ? ctx.lineTo(p.x,p.y) : ctx.moveTo(p.x,p.y)); ctx.closePath();
      ctx.fillStyle=color; ctx.fill(); ctx.strokeStyle='#61798244'; ctx.lineWidth=.6; ctx.stroke();
    };
    if (this.demo.ground !== false) {
      polygon([[-3,0,-3],[3,0,-3],[3,0,3],[-3,0,3]].map((v) => new THREE.Vector3(...v)),'#e7ecee');
      ctx.strokeStyle='#b9c5ca66'; ctx.lineWidth=.7;
      for (let i=-12;i<=12;i++) for (const axis of [0,1]) {
        const a=project(new THREE.Vector3(axis?-3:i*.25,0,axis?i*.25:-3));
        const b=project(new THREE.Vector3(axis?3:i*.25,0,axis?i*.25:3));
        if (a.visible && b.visible) { ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y); ctx.stroke(); }
      }
    }
    const items=[...this.staticFaces];
    if (this.cartpole) {
      const q=this.simulation.binding('body_q');
      for (const shape of this.demo.shapes.filter((s) => s.body>=0)) {
        const offset=shape.body*7,rotation=new THREE.Quaternion(...q.slice(offset+3,offset+7));
        const center=new THREE.Vector3(...shape.position).applyQuaternion(rotation).add(new THREE.Vector3(...q.slice(offset,offset+3)));
        rotation.multiply(new THREE.Quaternion(...shape.quaternion));
        const vertices=boxVertices(shape.halfExtents.map((n) => 2*n),center,rotation);
        for (const indices of boxFaces) items.push({vertices:indices.map((i) => vertices[i]),color:shape.body===1?'#76b900':'#455961'});
      }
    } else if (this.rigid) {
      items.push(...this.rigidItems());
    } else {
      const q=this.simulation.binding('particle_q');
      const vertices=Array.from({length:q.length/3},(_,i) => point(q[i*3],q[i*3+1],q[i*3+2]));
      const meshes=this.simulation.manifest.visualization.softMeshes || [];
      for (const mesh of meshes) for (let i=0;i<mesh.indices.length;i+=3) {
        items.push({vertices:mesh.indices.slice(i,i+3).map((index) => vertices[mesh.particles[index]]),color:mesh.color});
      }
      for (const cloud of this.simulation.manifest.visualization.particleClouds || []) for (const index of cloud.particles) {
        items.push({point:vertices[index],index});
      }
    }
    for (const item of items) {
      const center=item.point || (item.a ? item.a.clone().add(item.b).multiplyScalar(.5) :
        item.vertices.reduce((v,p) => v.add(p),new THREE.Vector3()).multiplyScalar(1/item.vertices.length));
      item.distance=center.distanceToSquared(this.camera.position);
    }
    items.sort((a,b) => b.distance-a.distance);
    for (const item of items) {
      if (item.vertices) { polygon(item.vertices,item.color); continue; }
      if (item.a) {
        const a=project(item.a),b=project(item.b); if (!a.visible || !b.visible) continue;
        const center=item.a.clone().add(item.b).multiplyScalar(.5);
        const depth=-center.applyMatrix4(this.camera.matrixWorldInverse).z;
        ctx.beginPath(); ctx.moveTo(a.x,a.y); ctx.lineTo(b.x,b.y); ctx.lineCap='round';
        ctx.lineWidth=Math.max(1,item.radius*height/(Math.tan(this.camera.fov*Math.PI/360)*depth));
        ctx.strokeStyle=item.color || '#76b900'; ctx.stroke(); ctx.lineCap='butt'; continue;
      }
      const p=project(item.point); if (!p.visible) continue;
      const depth=-item.point.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
      const radius=Math.max(1,(this.demo.particleRadius || .008)*height/(2*Math.tan(this.camera.fov*Math.PI/360)*depth));
      const color=this.color.clone().multiplyScalar(.82+.18*((item.index*37)%101)/100);
      ctx.beginPath(); ctx.arc(p.x,p.y,radius,0,2*Math.PI); ctx.fillStyle='#'+color.getHexString(); ctx.fill();
      ctx.strokeStyle='#5d727a50'; ctx.lineWidth=.5; ctx.stroke();
    }
  }

  dispose() { this.orbit.dispose(); }
}
