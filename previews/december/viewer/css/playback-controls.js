// Copyright (c) 2026, The Isaac Lab Project Developers (https://github.com/isaac-sim/IsaacLab/blob/main/CONTRIBUTORS.md).
// All rights reserved.
//
// SPDX-License-Identifier: BSD-3-Clause

export function createPlaybackControls() {
  const controls = document.createElement('div');
  controls.className = 'browser-demo-transport';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Playback controls');
  controls.innerHTML = `
    <button type="button" class="browser-demo-pause" aria-label="Play simulation" aria-keyshortcuts="Space">
      <svg class="browser-demo-icon" data-icon="play" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M8 5.2a.8.8 0 0 0-1.2.7v12.2a.8.8 0 0 0 1.2.7l10.6-6.1a.8.8 0 0 0 0-1.4z"/>
      </svg>
      <svg class="browser-demo-icon" data-icon="pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="6.5" y="5" width="3.5" height="14" rx="1.1"/>
        <rect x="14" y="5" width="3.5" height="14" rx="1.1"/>
      </svg>
    </button>
    <button type="button" class="browser-demo-reset" aria-label="Reset simulation">
      <svg class="browser-demo-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"
           stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M4 4v6h6M4.7 10a7.5 7.5 0 1 1 .8 7.2"/>
      </svg>
    </button>`;
  return controls;
}

export function setPlaybackButton(button, running) {
  button.dataset.running = String(running);
  button.setAttribute('aria-label', running ? 'Pause simulation' : 'Play simulation');
}
