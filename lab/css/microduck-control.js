// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

// Pollen's actors share the same 61 observations, including the previous
// *raw* action. Switching skills must not reset the robot or this history.
const tricks = {
  Digit1: ['kick_left', 'Kick left'], Digit2: ['kick_right', 'Kick right'],
  Digit3: ['roll', 'Roll'], Digit4: ['ground_pick', 'Reach down'],
};
const drive = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyQ', 'KeyE', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight']);
const poses = [
  ['KeyN', 'KeyM', 3, .16], ['KeyI', 'KeyK', 4, .36], ['KeyJ', 'KeyL', 5, .48],
  ['KeyU', 'KeyO', 6, .14], ['KeyV', 'KeyB', 10, .14], ['KeyT', 'KeyG', 11, .14],
];

function heading(pose, root) {
  const [x, y, z, w] = pose.subarray(root + 3, root + 7);
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

export class MicroDuckControl {
  static async load(simulation, DensePolicy) {
    const demo = simulation.manifest.isaacLabDemo;
    const entries = Object.entries({ walk: demo.policy, ...demo.microduckActions });
    const actors = await Promise.all(entries.map(async ([name, spec]) =>
      [name, await DensePolicy.load(simulation.url, spec)]));
    return new MicroDuckControl(simulation, Object.fromEntries(actors));
  }

  constructor(simulation, actors) {
    this.simulation = simulation;
    this.demo = simulation.manifest.isaacLabDemo;
    this.actors = actors;
    this.dt = simulation.manifest.timestep * this.demo.decimation;
    this.blend = -Math.expm1(-this.dt / .10);
    this.filtered = new Float32Array(13);
    this.keys = new Set();
    this.reset();
  }

  reset() {
    this.keys.clear();
    if (this.viewer) this.viewer.followHeading = false;
    this.heading = null;
    this.filtered.fill(0);
    this.mode = 'walk';
    this.pending = null;
    this.ticks = this.fallTicks = this.uprightTicks = 0;
    this.updateLabels();
  }

  request(skill) {
    if (this.mode === 'sit' && skill === 'sit') {
      this.mode = 'rise';
      this.ticks = 0;
    } else if (this.mode === 'walk') {
      this.pending = this.pending === skill ? null : skill;
    }
    this.updateLabels();
  }

  run(obs) {
    const sim = this.simulation;
    const root = this.demo.rootBody;
    const velocity = sim.binding('body_qd');
    const ready = this.pending && Math.hypot(...velocity.subarray(root * 6, root * 6 + 3)) < .055
      && Math.hypot(...obs.subarray(0, 3)) < .45;
    const up = -obs[5];
    const previous = this.mode;
    const specs = this.demo.microduckActions;
    const spec = specs?.[this.mode === 'rise' ? 'sitstand' : this.mode];
    if (spec && this.ticks >= Math.round(spec.duration / this.dt)) {
      this.mode = 'walk';
      this.ticks = 0;
    }
    if (this.mode === 'walk' || this.mode === 'sit') {
      // A deliberate roll must finish before normal fall handling resumes.
      this.fallTicks = up < Math.SQRT1_2 ? this.fallTicks + 1 : 0;
      if (this.fallTicks >= 10) {
        this.pending = null;
        this.mode = 'settle';
        this.ticks = this.fallTicks = 0;
      } else if (ready && up > .96) {
        this.mode = this.pending;
        this.pending = null;
        this.ticks = this.fallTicks = 0;
      }
    }
    if (this.mode === 'settle' && this.ticks >= 15) this.mode = 'recover';
    if (this.mode === 'recover') {
      const standing = up > .85 && sim.binding('body_q')[root * 7 + 2] > .08;
      this.uprightTicks = standing ? this.uprightTicks + 1 : 0;
      if (this.uprightTicks >= 50) {
        this.mode = 'walk';
        this.uprightTicks = 0;
      }
    }
    if (this.mode !== previous) this.updateLabels();
    const elapsed = this.ticks++ * this.dt;
    const move = this.mode === 'walk' && !this.pending;
    const target = obs.subarray(48);
    if (!move) target.fill(0, 0, 3);
    // Regulate yaw only while strafing. Never edit root transforms or velocities.
    if (move && target[1] && !target[2]) {
      const yaw = heading(sim.binding('body_q'), root * 7);
      this.heading ??= yaw;
      const error = this.heading - yaw;
      target[2] = Math.max(-.35, Math.min(.35, 3 * Math.atan2(Math.sin(error), Math.cos(error))));
    } else this.heading = null;
    const lean = move && !target[0] && !target[1] && !target[2];
    for (const [plus, minus, slot, scale] of poses) {
      target[slot] = slot < 7 || lean ? this.axis(plus, minus) * scale : 0;
    }
    for (let i = 0; i < target.length; ++i) {
      const delta = target[i] - this.filtered[i];
      this.filtered[i] = Math.abs(delta) < .002 ? target[i] : this.filtered[i] + this.blend * delta;
    }
    target.set(this.filtered);
    if (this.mode === 'walk') return this.actors.walk.run(obs);
    if (this.mode === 'sit' || this.mode === 'rise') {
      target.fill(0, 0, 3);
      target[0] = Number(this.mode === 'sit');
      return this.actors.sitstand.run(obs);
    }
    target.fill(0);
    if (this.mode === 'settle') return obs.subarray(34, 48);
    if (this.mode === 'recover') return this.actors.walk.run(obs);
    if (this.mode === 'ground_pick') {
      const phase = 2 * Math.PI * elapsed / specs.ground_pick.phasePeriod;
      target[0] = Math.cos(phase);
      target[1] = Math.sin(phase);
    }
    return this.actors[this.mode].run(obs);
  }

  lateralCommand(axis) {
    // The learned gait barely steps below 0.35. Keep a small neutral region,
    // then ramp through the threshold, preserving fine control near centre.
    const amount = Math.abs(axis);
    const ramp = Math.max(0, Math.min(1, (amount - .06) / .19));
    return Math.sign(axis) * ramp * (.36 + (this.demo.velocityScale[1] - .36) * amount);
  }

  axis(positive, negative) {
    return Number(this.keys.has(positive)) - Number(this.keys.has(negative));
  }

  connect(player, hint) {
    const { canvas, viewport } = player;
    this.viewer = player.viewer;
    this.viewer.followHeading = false;
    let last = performance.now();
    this.viewer.updateHeading = (pose, root, orbit) => {
      const now = performance.now();
      const alpha = -Math.expm1(-Math.min(100, now - last) / 200);
      last = now;
      if (!this.viewer.followHeading) return;
      if (orbit.drag) {
        this.viewer.followHeading = false;
        return;
      }
      const delta = Math.PI - heading(pose, root) - orbit.azimuth;
      orbit.azimuth += alpha * Math.atan2(Math.sin(delta), Math.cos(delta));
    };
    if (this.actors.sitstand) this.addButtons(player);
    hint.textContent = 'WASD move · Q/E turn · Shift run · C camera';
    player.viewer.atmosphere?.addDoorControl(viewport, canvas, hint);
    const release = () => { this.keys.clear(); player.resetSticks(); };
    const handle = (event) => {
      const code = event.code;
      const down = event.type === 'keydown';
      if (down && (event.ctrlKey || event.metaKey || event.altKey)) return;
      if (down && event.repeat) {
        if (drive.has(code)) event.preventDefault();
        return;
      }
      if (down && code === 'KeyC') {
        this.viewer.followHeading = !this.viewer.followHeading;
        player.render();
      } else if (down && code === 'KeyR') {
        release();
        player.resetSimulation();
      } else if (down && this.actors.sitstand && (code === 'KeyX' || Object.hasOwn(tricks, code))) {
        this.request(code === 'KeyX' ? 'sit' : tricks[code][0]);
      } else if (drive.has(code) || poses.some(([a, b]) => code === a || code === b)) {
        if (down) this.keys.add(code);
        else this.keys.delete(code);
        if (drive.has(code)) {
          const fast = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
          const turn = this.axis('KeyQ', 'KeyE') || this.axis('ArrowLeft', 'ArrowRight');
          player.setVelocityCommand([(fast ? .38 : .26) * this.axis('KeyW', 'KeyS'),
            this.demo.velocityScale[1] * this.axis('KeyA', 'KeyD'), (fast ? 1 : .75) * turn]);
        }
      } else return;
      event.preventDefault();
    };
    canvas.addEventListener('pointerdown', () => canvas.focus({ preventScroll: true }), { capture: true });
    canvas.addEventListener('keydown', handle);
    canvas.addEventListener('keyup', handle);
    canvas.addEventListener('blur', () => { if (this.keys.size) release(); });
    return release;
  }

  addButtons(player) {
    const dock = document.createElement('div');
    dock.className = 'duck-actions';
    const menu = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Moves';
    const panel = document.createElement('div');
    menu.append(summary, panel);
    const button = (code, name, label) => {
      const node = document.createElement('button');
      node.type = 'button';
      const key = code.slice(-1);
      node.setAttribute('aria-keyshortcuts', key);
      node.textContent = label;
      node.addEventListener('click', () => {
        this.request(name);
        menu.open = false;
        player.canvas.focus({ preventScroll: true });
      });
      return node;
    };
    this.sit = button('KeyX', 'sit', 'Sit');
    for (const [code, [name, label]] of Object.entries(tricks)) panel.append(button(code, name, label));
    const help = document.createElement('dl');
    for (const [label, keys] of [['Head', 'I/K · J/L · U/O'], ['Neck', 'N/M'], ['Lean', 'T/G · V/B']]) {
      const name = document.createElement('dt');
      const shortcuts = document.createElement('dd');
      name.textContent = label;
      shortcuts.textContent = keys;
      help.append(name, shortcuts);
    }
    panel.append(help);
    this.message = document.createElement('span');
    this.message.setAttribute('role', 'status');
    dock.append(this.sit, menu, this.message);
    player.viewport.append(dock);
    player.viewport.addEventListener('pointerdown', (event) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
    menu.addEventListener('focusout', (event) => {
      if (event.relatedTarget && !menu.contains(event.relatedTarget)) menu.open = false;
    });
    player.viewport.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) {
        menu.open = false;
        player.canvas.focus({ preventScroll: true });
      }
    });
    this.updateLabels();
  }

  updateLabels() {
    if (!this.sit) return;
    const sitting = this.mode === 'sit';
    this.sit.disabled = !sitting && this.mode !== 'walk';
    this.sit.textContent = sitting ? 'Stand' : this.pending === 'sit' ? 'Cancel' : 'Sit';
    this.sit.setAttribute('aria-pressed', String(sitting));
    const label = Object.values(tricks).find(([name]) => name === this.mode)?.[1];
    this.message.textContent = this.pending ? 'Stopping…' : label ||
      ({ rise: 'Standing up', settle: 'Recovering', recover: 'Getting up' }[this.mode] || '');
    for (const item of this.sit.parentElement.querySelectorAll('details button')) item.disabled = this.mode !== 'walk';
  }
}
