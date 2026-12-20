// Output window: fullscreen render on the projector, driven by the editor.
import { Renderer } from './renderer.js';
import { beatsAt } from './clock.js';
import { channel } from './sync.js';
import { loadProject } from './project.js';
import { MediaManager } from './media.js';
import { drawTestPattern } from './testpattern.js';

const canvas = document.getElementById('out');
const hint = document.getElementById('hint');
const renderer = new Renderer(canvas);
const media = new MediaManager();

let project = loadProject(); // show the last saved project even before the editor answers
let view = { calib: false, testPattern: false, blackout: false, selectedId: null, selectedVertex: -1 };
const pattern = document.getElementById('pattern');
const pctx = pattern.getContext('2d');
let energy = null; // audio levels { bass, mid, high } from the editor; null = no audio input (React has no effect)
let audioAt = 0;

channel.on((msg) => {
  if (msg.type === 'state') project = msg.state;
  else if (msg.type === 'view') view = msg.view;
  else if (msg.type === 'audio') { energy = msg.energy; audioAt = performance.now(); }
});

// In device pixels, as rendered: CSS pixels change with the browser zoom (Chrome keeps one zoom per
// site, so ⌘− in the editor also zooms this window), which would show 2133×1200 for a 1920×1080 projector.
function reportSize() {
  const dpr = window.devicePixelRatio || 1;
  channel.send('outputSize', {
    w: Math.round(window.innerWidth * dpr),
    h: Math.round(window.innerHeight * dpr),
    fullscreen: !!document.fullscreenElement,
  });
}
window.addEventListener('resize', reportSize);
document.addEventListener('fullscreenchange', reportSize);
window.addEventListener('beforeunload', () => channel.send('bye'));
channel.send('hello');
reportSize();

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}
window.addEventListener('dblclick', toggleFullscreen);
window.addEventListener('keydown', (e) => { if (e.key === 'f' || e.key === 'F') toggleFullscreen(); });

// Hide cursor and hint when idle.
let idleTimer;
function wake() {
  document.body.classList.remove('idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('idle'), 2500);
}
window.addEventListener('pointermove', wake);
wake();

/** Test pattern on its own canvas above the content (shown even during blackout). */
let patternShown = null;
function drawPattern() {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(window.innerWidth * dpr), h = Math.round(window.innerHeight * dpr);
  const key = view.testPattern ? `${w}x${h}` : '';
  if (key === patternShown) return; // static: redraw only when toggled or resized
  patternShown = key;
  pattern.width = w;
  pattern.height = h;
  pctx.clearRect(0, 0, w, h);
  if (view.testPattern) drawTestPattern(pctx, { x: 0, y: 0, w, h }, dpr, `${w} × ${h}`);
}

function frame() {
  if (project) {
    media.sync(project);
    // The editor sends the level every frame while the mic is on; if that stops (editor closed or reloaded), treat it as off.
    if (energy != null && performance.now() - audioAt > 1000) energy = null;
    renderer.render(project, { beats: beatsAt(project.tempo), audio: energy }, view, media);
  }
  drawPattern();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
hint.hidden = false;
