// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

import { JointPdPlot } from './viewer/css/joint-pd-plot.js';

// Same command timing and selected-joint semantics as the reference CPU widget.
export class JointPdController {
  constructor(session, viewport) {
    this.session = session;
    this.plot = new JointPdPlot(viewport);
    this.selected = 0;
    this.mode = 'step';
    this.amplitude = session.controls.target_q[0];
    this.frequency = .7;
    this.update();
  }

  update() {
    const values = new Float32Array(this.session.controls.target_q.length);
    values[this.selected] = this.mode === 'sine'
      ? this.amplitude * Math.sin(2*Math.PI*this.frequency*this.session.tick*this.session.manifest.timestep)
      : this.amplitude;
    this.session.set('target_q', values);
  }

  sample() {
    this.plot.add(this.session.tick*this.session.manifest.timestep,
      this.session.controls.target_q[this.selected],this.session.values.joint_q[this.selected]);
  }

  reset() { this.plot.reset(); this.update(); }
  dispose() { this.plot.dispose(); }

  mount(host, slider, restart) {
    const toolbar = document.createElement('div'); toolbar.className = 'browser-demo-pd-toolbar';
    const select = (label, options, change) => {
      const row = document.createElement('label'); row.append(document.createTextNode(label));
      const input = document.createElement('select');
      for (const [value, text] of options) {
        const option = document.createElement('option'); option.value = value; option.textContent = text; input.append(option);
      }
      input.addEventListener('change', () => change(input.value)); row.append(input); toolbar.append(row);
    };
    const gains = new Map();
    select('Tune joint', this.session.demo.jointNames.map((name,index) => [String(index),name]), (value) => {
      this.selected = Number(value);
      for (const [name, control] of gains) {
        control.input.value = this.session.controls[name][this.selected]; control.refresh();
      }
      void restart();
    });
    select('Command', [['step','Step'],['sine','Sine wave']], (value) => {
      this.mode = value; frequency.input.parentElement.hidden = value !== 'sine'; void restart();
    });
    host.append(toolbar);
    const parameters = this.session.parameters;
    const command = parameters.find((p) => p.binding === 'target_q');
    slider('Target / amplitude [rad]',this.amplitude,command.minimum,command.maximum,command.step,
      (value) => { this.amplitude = value; this.update(); }, (value) => value.toFixed(2));
    const frequency = slider('Frequency [Hz]',this.frequency,.2,2,.1,
      (value) => { this.frequency = value; }, (value) => value.toFixed(1));
    frequency.input.parentElement.hidden = true;
    for (const name of ['stiffness','damping']) {
      const p = parameters.find((item) => item.binding === name);
      gains.set(name,slider(p.label,this.session.controls[name][this.selected],p.minimum,p.maximum,p.step,(value) => {
        const values = this.session.controls[name].slice(); values[this.selected] = value; this.session.set(name,values);
      }, (value) => value.toFixed(name === 'damping' ? 1 : 0)));
    }
  }
}
