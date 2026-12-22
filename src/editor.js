// Editor: draw/align shapes, assign effects per group, tempo, audio, scenes.
// It is the single source of truth and pushes state to the output window.
import { Renderer } from './renderer.js';
import { EFFECTS, MAX_VERTS, BLEND_MODES } from './shaders.js';
import { pointInPolygon, closestOnSegment, centroid, squareToQuad, ellipseOutline, ellipseCorners } from './geometry.js';
import { decodePhoto, detectCorners } from './photo.js';
import { drawTestPattern } from './testpattern.js';
import { now, beatsAt, retime } from './clock.js';
import { AudioInput, AUDIO_BANDS } from './audio.js';
import { BeatTracker } from './beat.js';
import { channel } from './sync.js';
import { MediaManager, putFile, getFile, cleanupFiles, mediaFolderName, saveToMediaFolder, checkExport, importZip, listCameras, requestCameraAccess, listMediaFolder, VIDEO_EXT, IMAGE_EXT, folderUrl } from './media.js';
import {
  defaultProject, normalizeProject, loadProject, saveProject,
  makeGroup, makeShape, quadAt, newId, SPEEDS, LOOK_KEYS, PHOTO_DEFAULTS,
} from './project.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

// ---------------------------------------------------------------- state
let state = loadProject() || defaultProject();
let outputSize = { w: 1920, h: 1080 };
let outputConnected = false;
let outputFullscreen = false; // last reported by the output window
const view = { calib: false, testPattern: false, blackout: false, selectedId: null, selectedIds: [], selectedVertex: -1 };
let selectedGroupId = state.groups[0].id;
let groupFocused = false; // true when the group itself was clicked (so Delete targets the group)
let photoSelected = false; // the reference photo row is selected
let activeSceneDirty = false; // live look differs from the active scene
// Safety nets for scene edits, kept while the editor is open (not saved in the project):
// - drafts: unsaved edits parked with a scene when switching away from it (auto-update off)
// - restorePoints: a scene's stored look from before its latest editing visit (auto-update on)
const sceneDrafts = new Map();
const restorePoints = new Map();
let visitEdited = null; // id of the scene already edited during the current visit

// The active scene (last recalled / saved / updated) lives in the project state,
// so undo and redo restore it together with the look it belongs to.
const activeScene = () => state.scenes.find((sc) => sc.id === state.activeScene) || null;
function setActiveScene(st, id) {
  st.activeScene = id;
  activeSceneDirty = false; // re-checked within a few frames
}
// One-time migration from the earlier per-browser setting.
try {
  const old = localStorage.getItem('projection-mapper/active-scene');
  if (old && !state.activeScene && state.scenes.some((sc) => sc.id === old)) state.activeScene = old;
  localStorage.removeItem('projection-mapper/active-scene');
} catch { /* ignore */ }
let mode = 'select'; // 'select' | 'draw'
let drawPts = [];
let mouseNorm = null;
const undoStack = [];
const redoStack = [];
const mic = new AudioInput();
const media = new MediaManager();
let cameras = [];

const snapshot = () => JSON.stringify(state);

function pushUndo(before) {
  undoStack.push(before);
  if (undoStack.length > 200) undoStack.shift();
  redoStack.length = 0;
}

let saveTimer;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveProject(state), 250);
}

const broadcastState = () => channel.send('state', { state });
const broadcastView = () => {
  if (!view.selectedId) view.selectedIds = []; // the shape list only counts while there is a primary shape
  channel.send('view', { view: { ...view, selectedIds: selShapes().map((s) => s.id) } });
};

/** Mutate state through here so undo, saving and output sync all happen. */
function change(fn, { history = true, rebuild = true } = {}) {
  const before = history ? snapshot() : null;
  fn(state);
  if (history) pushUndo(before);
  persist();
  broadcastState();
  if (rebuild) renderPanels();
}

function replaceState(next, { history = true } = {}) {
  if (history) pushUndo(snapshot());
  state = next;
  if (!state.shapes.some((s) => s.id === view.selectedId)) { view.selectedId = null; view.selectedVertex = -1; }
  if (!state.groups.some((g) => g.id === selectedGroupId)) selectedGroupId = state.groups[0].id;
  persist();
  broadcastState();
  broadcastView();
  renderPanels();
}

function undo() {
  if (!undoStack.length) return;
  redoStack.push(snapshot());
  const prev = undoStack.pop();
  replaceState(normalizeProject(JSON.parse(prev)), { history: false });
}

function redo() {
  if (!redoStack.length) return;
  undoStack.push(snapshot());
  replaceState(normalizeProject(JSON.parse(redoStack.pop())), { history: false });
}

const selShape = () => state.shapes.find((s) => s.id === view.selectedId) || null;
/** All selected shapes (multi-select), in list order. `selectedId` is the primary one. */
function selShapes() {
  if (!view.selectedId) return [];
  const ids = new Set(view.selectedIds.includes(view.selectedId) ? view.selectedIds : [view.selectedId]);
  return state.shapes.filter((s) => ids.has(s.id));
}

/** ⇧-click / ⌘-click: add a shape to the selection or remove it. */
function toggleSelect(id) {
  const ids = selShapes().map((s) => s.id);
  const i = ids.indexOf(id);
  if (i >= 0) ids.splice(i, 1); else ids.push(id);
  setSelection(ids, i >= 0 ? ids[ids.length - 1] : id);
}

function setSelection(ids, primary = ids[ids.length - 1]) {
  view.selectedIds = ids;
  view.selectedId = primary || null;
  view.selectedVertex = -1;
  const s = selShape();
  if (s) selectedGroupId = s.group;
  groupFocused = false;
  photoSelected = false;
  broadcastView();
  renderPanels();
}
const selGroup = () => state.groups.find((g) => g.id === selectedGroupId) || state.groups[0];

function select(id, vertex = -1) {
  view.selectedId = id;
  view.selectedIds = id ? [id] : [];
  view.selectedVertex = vertex;
  const s = selShape();
  if (s) selectedGroupId = s.group;
  groupFocused = false;
  photoSelected = false;
  broadcastView();
  renderPanels();
}

/** Visible shapes in layer order: front (top of the list) first. */
function frontToBack() {
  const out = [];
  for (const g of state.groups) {
    if (g.hidden) continue;
    for (const s of state.shapes) if (s.group === g.id && !s.hidden) out.push(s);
  }
  return out;
}

function setView(patch) {
  Object.assign(view, patch);
  broadcastView();
  syncControls();
}

// ---------------------------------------------------------------- stage
const stage = $('#stage');
const stageInner = $('#stage-inner');
const overlay = $('#overlay');
const ctx = overlay.getContext('2d');
let renderer = null;
try {
  renderer = new Renderer($('#preview'), { alpha: true });
} catch (err) {
  $('#stage').prepend(el('div', { class: 'error' }, `Renderer failed: ${err.message}`));
  console.error(err);
}

// ---- Stage view: the canvases fill the whole stage; the output area is placed in
// it by `fit` (output fitted with a margin) scaled by `zoom` and moved by `pan`.
const ZOOM_MIN = 0.25, ZOOM_MAX = 32;
const fit = { W: 1, H: 1, w: 1, h: 1 }; // stage size and fitted output size, CSS px
let zoom = 1, panX = 0, panY = 0;
/** Editor preferences (settings menu in the top bar), remembered per browser. */
const canvasPrefs = { names: true, snap: true, autoScenes: false };
try { Object.assign(canvasPrefs, JSON.parse(localStorage.getItem('projection-mapper/canvas-prefs')) || {}); } catch { /* defaults */ }

function layoutStage() {
  const r = stage.getBoundingClientRect();
  const aw = Math.max(r.width - 48, 10), ah = Math.max(r.height - 48, 10);
  // While aligning the reference photo, the stage shows the photo instead of the output area.
  const ar = align ? align.bitmap.width / align.bitmap.height : outputSize.w / outputSize.h;
  let w = aw, h = aw / ar;
  if (h > ah) { h = ah; w = ah * ar; }
  Object.assign(fit, { W: r.width, H: r.height, w, h });
  const dpr = window.devicePixelRatio || 1;
  overlay.width = Math.round(r.width * dpr);
  overlay.height = Math.round(r.height * dpr);
}
new ResizeObserver(layoutStage).observe(stage);

/** The output area on the stage, in CSS px relative to the stage's top-left. */
function outRect() {
  const w = fit.w * zoom, h = fit.h * zoom;
  return { x: fit.W / 2 - w / 2 + panX, y: fit.H / 2 - h / 2 + panY, w, h };
}

function updateZoomLabel() {
  $('#zoom-label').textContent = `${Math.round(zoom * 100)}%`;
}

/** Zoom so that the output point under stage position (sx, sy) stays put. */
function zoomAt(newZoom, sx, sy) {
  const o = outRect();
  const u = (sx - o.x) / o.w, v = (sy - o.y) / o.h;
  zoom = clamp(newZoom, ZOOM_MIN, ZOOM_MAX);
  panX = sx - u * fit.w * zoom - fit.W / 2 + (fit.w * zoom) / 2;
  panY = sy - v * fit.h * zoom - fit.H / 2 + (fit.h * zoom) / 2;
  updateZoomLabel();
}

/** Zoom buttons / keys: on the selected corner, else the center of the selected shape,
 *  else the stage center. A selected corner or shape is brought to the middle of the stage. */
function zoomBy(factor) {
  const s = align ? null : selShape();
  const v = !s ? null : view.selectedVertex >= 0 ? s.verts[view.selectedVertex] : centroid(s.verts);
  const [sx, sy] = v ? toPx(v) : [fit.W / 2, fit.H / 2];
  zoomAt(zoom * factor, sx, sy);
  if (v) { // and bring that point to the middle of the stage
    const [nx, ny] = toPx(v);
    panX += fit.W / 2 - nx;
    panY += fit.H / 2 - ny;
  }
}

function zoomFit() {
  zoom = 1;
  panX = panY = 0;
  updateZoomLabel();
}

const stageRect = () => overlay.getBoundingClientRect();
function evtStage(e) {
  const r = stageRect();
  return [e.clientX - r.left, e.clientY - r.top];
}
function evtNorm(e) {
  const [sx, sy] = evtStage(e), o = outRect();
  return [(sx - o.x) / o.w, (sy - o.y) / o.h];
}
function toPx(p) {
  const o = outRect();
  return [o.x + p[0] * o.w, o.y + p[1] * o.h];
}
function pxDist(a, b) {
  const [ax, ay] = toPx(a), [bx, by] = toPx(b);
  return Math.hypot(ax - bx, ay - by);
}

/** The outline of a shape as a polygon: its corners, or points along its ellipse. */
const outlineOf = (s) => (s.ellipse ? ellipseOutline(s.verts) : s.verts);

function hitTest(p) {
  const visible = frontToBack();
  const order = visible.slice();
  const sel = selShape();
  if (sel) { const i = order.indexOf(sel); if (i >= 0) order.splice(i, 1); order.unshift(sel); }
  for (const s of order) {
    for (let i = 0; i < s.verts.length; i++) if (pxDist(p, s.verts[i]) < 9) return { shape: s, vertex: i };
  }
  for (const s of visible) if (pointInPolygon(p, outlineOf(s))) return { shape: s, vertex: -1 };
  return null;
}

let drag = null;

// ---- Panning: Space + drag, middle-mouse drag, or two-finger scroll; zoom: pinch / ⌘ + scroll
let spaceDown = false;
let panDrag = null; // { x, y } last pointer position in stage px

overlay.addEventListener('pointerdown', (e) => {
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    e.preventDefault();
    panDrag = { x: e.clientX, y: e.clientY };
    overlay.setPointerCapture(e.pointerId);
    overlay.style.cursor = 'grabbing';
  }
}, true);
overlay.addEventListener('pointermove', (e) => {
  if (!panDrag) return;
  panX += e.clientX - panDrag.x;
  panY += e.clientY - panDrag.y;
  panDrag = { x: e.clientX, y: e.clientY };
  e.stopImmediatePropagation();
}, true);
overlay.addEventListener('pointerup', (e) => {
  if (!panDrag) return;
  panDrag = null;
  overlay.style.cursor = spaceDown ? 'grab' : '';
  e.stopImmediatePropagation();
}, true);

stage.addEventListener('wheel', (e) => {
  if (e.target.closest('.keys-help')) return;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    // Trackpad pinch arrives as ctrl + wheel with small deltas; a mouse wheel with ⌘ has large ones.
    const d = clamp(e.deltaY, -60, 60);
    const [sx, sy] = evtStage(e);
    zoomAt(zoom * Math.exp(-d * 0.01), sx, sy);
  } else {
    panX -= e.deltaX;
    panY -= e.deltaY;
  }
}, { passive: false });

overlay.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || panDrag || align) return;
  stopSlideshow(); // selecting on the stage, like selecting in Layers, ends the slideshow
  const p = evtNorm(e);
  if (mode === 'draw') {
    if (drawPts.length >= 3 && pxDist(p, drawPts[0]) < 12) finishPolygon();
    else if (drawPts.length < MAX_VERTS) drawPts.push(p);
    return;
  }
  // Transform box handles (scale / rotate) come first.
  const targets = transformTargets();
  const box = transformBox(targets);
  const [sx, sy] = evtStage(e);
  const handle = box && handleAt(box, sx, sy);
  if (handle) {
    drag = {
      kind: handle.kind, corner: handle.corner, box, angle: 0, start: [sx, sy], before: snapshot(), moved: false,
      orig: new Map(targets.map((t) => [t.id, structuredClone(t.verts)])),
    };
    overlay.setPointerCapture(e.pointerId);
    return;
  }
  const hit = hitTest(p);
  const multi = selShapes();
  const moveAll = (ids) => {
    drag = { kind: 'multi', ids, last: p, before: snapshot(), moved: false,
      raw: new Map(ids.map((id) => [id, structuredClone(state.shapes.find((x) => x.id === id).verts)])) };
    overlay.setPointerCapture(e.pointerId);
  };
  const toggleId = hit && e.shiftKey && multi.length ? hit.shape.id : null; // ⇧-click (no drag) toggles
  // Pressing on a shape of a multi-selection (body or near a corner, which has no handle) moves them all.
  if (hit && multi.length >= 2 && multi.includes(hit.shape)) {
    moveAll(multi.map((x) => x.id));
    Object.assign(drag, { toggleId, down: p });
    return;
  }
  if (!hit) {
    // Empty space inside the transform box moves its shapes; elsewhere: rubber-band selection.
    if (box && sx > box.x0 && sx < box.x1 && sy > box.y0 && sy < box.y1) { moveAll(targets.map((t) => t.id)); return; }
    drag = { kind: 'band', start: p, cur: p, additive: e.shiftKey };
    overlay.setPointerCapture(e.pointerId);
    return;
  }
  if (e.altKey && hit.vertex >= 0) {
    if (hit.shape.verts.length > 3 && !hit.shape.ellipse) change(() => hit.shape.verts.splice(hit.vertex, 1));
    select(hit.shape.id, -1);
    return;
  }
  // ⇧ on a shape outside the selection: keep the selection until we know it's a click (toggle) or a drag.
  const deferSelect = toggleId && !multi.includes(hit.shape);
  if (!deferSelect) select(hit.shape.id, hit.vertex);
  drag = {
    kind: hit.vertex >= 0 ? 'vertex' : 'shape', shapeId: hit.shape.id, vi: hit.vertex, last: p, before: snapshot(), moved: false,
    raw: structuredClone(hit.shape.verts), // unsnapped positions; snapping is applied on top
    toggleId, deferSelect, down: p,
  };
  overlay.setPointerCapture(e.pointerId);
});

overlay.addEventListener('pointermove', (e) => {
  if (align) return;
  const p = evtNorm(e);
  mouseNorm = p;
  if (!drag) { updateCursor(p); return; }
  if (drag.kind === 'band') { drag.cur = p; return; }
  // A ⇧-press only becomes a drag after a few pixels; before that it's a click that toggles the selection.
  if (drag.toggleId && !drag.armed) {
    if (pxDist(p, drag.down) < 4) return;
    drag.armed = true;
  }
  if (drag.kind === 'multi') { dragMulti(e, p); return; }
  if (drag.kind === 'scale' || drag.kind === 'rotate') { dragTransform(e); return; }
  const s = state.shapes.find((x) => x.id === drag.shapeId);
  if (!s) return;
  const k = e.shiftKey ? 0.2 : 1; // Shift = fine adjustment
  const dx = (p[0] - drag.last[0]) * k, dy = (p[1] - drag.last[1]) * k;
  drag.last = p;
  const move = (v) => { v[0] = clamp(v[0] + dx, -0.5, 1.5); v[1] = clamp(v[1] + dy, -0.5, 1.5); };
  const moving = drag.kind === 'vertex' ? [drag.vi] : drag.raw.map((_, i) => i);
  moving.forEach((i) => move(drag.raw[i]));
  // Snap (⌘ held = no snapping): the moving corner(s) to corners/edges of other shapes.
  const snap = canvasPrefs.snap && !e.metaKey && !e.ctrlKey ? findSnap(s, moving.map((i) => drag.raw[i])) : null;
  const off = snap ? snap.offset : [0, 0];
  moving.forEach((i) => { s.verts[i] = [drag.raw[i][0] + off[0], drag.raw[i][1] + off[1]]; });
  snapMark = snap ? snap.point : null;
  drag.moved = true;
  broadcastState();
});

overlay.addEventListener('pointerup', () => {
  if (drag?.kind === 'band') finishBand(drag);
  else if (drag?.moved) {
    pushUndo(drag.before); persist();
    if (drag.deferSelect) select(drag.shapeId, drag.vi); else renderLayers();
  } else if (drag?.toggleId) toggleSelect(drag.toggleId);
  drag = null;
  snapMark = null;
});

// ---- Multi-select and the transform box
/** Shapes the transform box acts on: a multi-selection, a single shape (not while a corner is
 *  selected, so corner editing stays uncluttered), or the visible shapes of a selected group. */
function transformTargets() {
  if (mode === 'draw') return [];
  const sel = selShapes();
  if (sel.length >= 2) return sel;
  if (sel.length === 1) return view.selectedVertex < 0 ? sel : [];
  if (groupFocused && !photoSelected) {
    const g = selGroup();
    return g && !g.hidden ? state.shapes.filter((s) => s.group === g.id && !s.hidden) : [];
  }
  return [];
}

const BOX_PAD = 10, ROT_OFFSET = 26; // screen px

/** Axis-aligned box around the shapes in stage px (plus padding), with the rotate handle above it. */
function transformBox(targets) {
  if (!targets.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const t of targets) for (const v of t.verts) {
    const [x, y] = toPx(v);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const inner = { x0, y0, x1, y1 };
  return { inner, x0: x0 - BOX_PAD, y0: y0 - BOX_PAD, x1: x1 + BOX_PAD, y1: y1 + BOX_PAD, rot: [(x0 + x1) / 2, y0 - BOX_PAD - ROT_OFFSET] };
}

const boxCorners = (b) => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];

function handleAt(box, sx, sy) {
  if (Math.hypot(sx - box.rot[0], sy - box.rot[1]) < 9) return { kind: 'rotate' };
  const i = boxCorners(box).findIndex(([x, y]) => Math.abs(sx - x) < 8 && Math.abs(sy - y) < 8);
  return i >= 0 ? { kind: 'scale', corner: i } : null;
}

function fromPx([x, y]) {
  const o = outRect();
  return [(x - o.x) / o.w, (y - o.y) / o.h];
}

function dragMulti(e, p) {
  const k = e.shiftKey ? 0.2 : 1;
  const dx = (p[0] - drag.last[0]) * k, dy = (p[1] - drag.last[1]) * k;
  drag.last = p;
  const shapes = drag.ids.map((id) => state.shapes.find((x) => x.id === id)).filter(Boolean);
  for (const sh of shapes) drag.raw.get(sh.id).forEach((v) => { v[0] = clamp(v[0] + dx, -0.5, 1.5); v[1] = clamp(v[1] + dy, -0.5, 1.5); });
  const pts = shapes.flatMap((sh) => drag.raw.get(sh.id));
  const snap = canvasPrefs.snap && !e.metaKey && !e.ctrlKey ? findSnap(new Set(shapes), pts) : null;
  const off = snap ? snap.offset : [0, 0];
  for (const sh of shapes) sh.verts = drag.raw.get(sh.id).map(([x, y]) => [x + off[0], y + off[1]]);
  snapMark = snap ? snap.point : null;
  drag.moved = true;
  broadcastState();
}

/** Scale (corner handles: ⇧ proportional, ⌥ from the center) or rotate (⇧ = 15° steps). */
function dragTransform(e) {
  const [mx, my] = evtStage(e);
  const b = drag.box, inner = b.inner;
  const cx = (inner.x0 + inner.x1) / 2, cy = (inner.y0 + inner.y1) / 2;
  let map;
  if (drag.kind === 'scale') {
    const corners = boxCorners(b), innerCorners = boxCorners(inner);
    const [hx, hy] = corners[drag.corner];
    // Anchor: the opposite corner (or the center with ⌥)
    const [ax, ay] = e.altKey ? [cx, cy] : corners[(drag.corner + 2) % 4];
    const [ix, iy] = e.altKey ? [cx, cy] : innerCorners[(drag.corner + 2) % 4];
    const safe = (v) => (Math.abs(v) < 0.02 ? Math.sign(v || 1) * 0.02 : v);
    let fx = safe((mx - ax) / (hx - ax || 1)), fy = safe((my - ay) / (hy - ay || 1));
    if (e.shiftKey) { const f = Math.abs(fx) > Math.abs(fy) ? fx : fy; fx = Math.sign(fx) * Math.abs(f); fy = Math.sign(fy) * Math.abs(f); }
    map = ([x, y]) => [ix + (x - ix) * fx, iy + (y - iy) * fy];
  } else {
    let a = Math.atan2(my - cy, mx - cx) - Math.atan2(drag.start[1] - cy, drag.start[0] - cx);
    if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
    drag.angle = a;
    const c = Math.cos(a), sn = Math.sin(a);
    map = ([x, y]) => [cx + (x - cx) * c - (y - cy) * sn, cy + (x - cx) * sn + (y - cy) * c];
  }
  // Transform in screen space (true proportions), then back to output coordinates.
  for (const [id, verts] of drag.orig) {
    const sh = state.shapes.find((x) => x.id === id);
    if (sh) sh.verts = verts.map((v) => fromPx(map(toPx(v))));
  }
  drag.moved = true;
  broadcastState();
}

/** Rubber band: select the visible shapes it touches (⇧ adds to the selection). */
function finishBand(band) {
  const [ax, ay] = toPx(band.start), [bx, by] = toPx(band.cur);
  if (Math.hypot(bx - ax, by - ay) < 4) { if (!band.additive) select(null); return; } // a click on empty space
  const r = { x0: Math.min(band.start[0], band.cur[0]), y0: Math.min(band.start[1], band.cur[1]),
    x1: Math.max(band.start[0], band.cur[0]), y1: Math.max(band.start[1], band.cur[1]) };
  const hits = frontToBack().filter((sh) => polygonTouchesRect(outlineOf(sh), r)).map((sh) => sh.id);
  const ids = band.additive ? [...new Set([...selShapes().map((x) => x.id), ...hits])] : hits;
  if (ids.length) setSelection(ids); else select(null);
}

function polygonTouchesRect(verts, r) {
  const inR = ([x, y]) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  if (verts.some(inR)) return true;
  const rc = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  if (rc.some((c) => pointInPolygon(c, verts))) return true;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const meets = (p1, p2, q1, q2) => cross(p1, p2, q1) * cross(p1, p2, q2) < 0 && cross(q1, q2, p1) * cross(q1, q2, p2) < 0;
  return verts.some((a, i) => { const b = verts[(i + 1) % verts.length]; return rc.some((c, j) => meets(a, b, c, rc[(j + 1) % 4])); });
}

// ---- Snapping: within SNAP_PX screen pixels, corners snap to corners of other
// visible shapes, otherwise to their edges. Works for any zoom level.
const SNAP_PX = 8;
let snapMark = null; // snapped-to point, drawn on the overlay while dragging

/** Best snap for a set of moving points → { offset, point } or null. */
function findSnap(exclude, points) {
  const skip = exclude instanceof Set ? exclude : new Set([exclude]);
  const others = frontToBack().filter((o) => !skip.has(o));
  let best = null;
  const consider = (p, q, d, corner) => {
    // Corners win over edges when both are in range.
    const score = d - (corner ? SNAP_PX : 0);
    if (d <= SNAP_PX && (!best || score < best.score)) best = { score, offset: [q[0] - p[0], q[1] - p[1]], point: q };
  };
  for (const p of points) {
    for (const o of others) {
      const line = outlineOf(o); // an ellipse: its curve (its corners are off the shape)
      line.forEach((v, i) => {
        if (!o.ellipse) consider(p, v, pxDist(p, v), true);
        const edge = closestOnSegment(p, v, line[(i + 1) % line.length]);
        consider(p, edge.point, pxDist(p, edge.point), false);
      });
    }
  }
  return best;
}

overlay.addEventListener('pointerleave', () => { mouseNorm = null; });

overlay.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (mode === 'draw' || align) return;
  const hit = hitTest(evtNorm(e));
  if (!hit) { closeMenu(); return; }
  if (!selShapes().includes(hit.shape)) select(hit.shape.id); // keep a multi-selection it belongs to
  openMenu(e.clientX, e.clientY, hit.shape.id);
});

overlay.addEventListener('dblclick', (e) => {
  if (align) return;
  if (mode === 'draw') { finishPolygon(); return; }
  const s = selShape();
  if (!s || s.ellipse || s.verts.length >= MAX_VERTS) return;
  const p = evtNorm(e);
  // Double-click on an edge of the selected shape inserts a vertex there.
  let best = null;
  s.verts.forEach((a, i) => {
    const b = s.verts[(i + 1) % s.verts.length];
    const c = closestOnSegment(toPx(p), toPx(a), toPx(b));
    if (!best || c.dist < best.dist) best = { ...c, i };
  });
  if (best && best.dist < 8) {
    const a = s.verts[best.i], b = s.verts[(best.i + 1) % s.verts.length];
    const np = [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t];
    change(() => s.verts.splice(best.i + 1, 0, np));
    select(s.id, best.i + 1);
  }
});

function updateCursor(p) {
  if (spaceDown) { overlay.style.cursor = 'grab'; return; }
  if (mode === 'draw') { overlay.style.cursor = 'crosshair'; return; }
  const box = transformBox(transformTargets());
  const h = box && handleAt(box, ...toPx(p));
  if (h) { overlay.style.cursor = h.kind === 'rotate' ? 'grab' : h.corner % 2 === 0 ? 'nwse-resize' : 'nesw-resize'; return; }
  const hit = hitTest(p);
  overlay.style.cursor = !hit ? 'default' : hit.vertex >= 0 ? 'pointer' : 'move';
}

function setMode(m) {
  mode = m;
  drawPts = [];
  const badge = $('#mode-badge');
  badge.hidden = m !== 'draw';
  badge.textContent = 'Click to add points · click first point / double-click / Enter to close · Esc to cancel';
  $('#draw-poly').classList.toggle('active', m === 'draw');
}

function finishPolygon() {
  const pts = drawPts.filter((p, i) => i === 0 || pxDist(p, drawPts[i - 1]) > 4);
  setMode('select');
  if (pts.length >= 3) addShape(pts);
}

// ---------------------------------------------------------------- shapes
function nextShapeName() {
  const nums = state.shapes.map((s) => +(/^Shape (\d+)$/.exec(s.name)?.[1] || 0));
  return `Shape ${Math.max(0, ...nums) + 1}`;
}

function addShape(verts, name = nextShapeName(), opts) {
  const shape = makeShape(verts, selGroup().id, name, opts);
  change((st) => {
    // New shapes go to the top (front) of their group.
    const first = st.shapes.findIndex((x) => x.group === shape.group);
    st.shapes.splice(first >= 0 ? first : st.shapes.length, 0, shape);
  });
  select(shape.id);
}

const aspect = () => outputSize.w / outputSize.h;

function addQuad() { addShape(quadAt(0.5, 0.5, 0.3 / aspect() * 1.4, 0.4)); }
function addTriangle() {
  const h = 0.4, w = (h / aspect()) * 1.15;
  addShape([[0.5, 0.5 - h / 2], [0.5 + w / 2, 0.5 + h / 2], [0.5 - w / 2, 0.5 + h / 2]]);
}
function addCircle() { addShape(quadAt(0.5, 0.5, 0.4 / aspect(), 0.4), undefined, { ellipse: true }); }

const COPY_OFFSET = [0.03, 0.03]; // copies are nudged slightly so both stay visible
const shifted = (verts, [dx, dy]) => verts.map(([x, y]) => [x + dx, y + dy]);

/** Copies get the same per-scene visibility as their originals. */
function copySceneShapeLooks(st, pairs) {
  st.scenes.forEach((sc) => {
    if (!sc.shapes) return;
    for (const [from, to] of pairs) if (sc.shapes[from]) sc.shapes[to] = structuredClone(sc.shapes[from]);
  });
}

function duplicateShape() {
  const s = selShape();
  if (!s) return;
  const copy = { ...makeShape(shifted(s.verts, COPY_OFFSET), s.group, `${s.name} copy`, { ellipse: s.ellipse }), hidden: !!s.hidden };
  change((st) => {
    st.shapes.splice(st.shapes.indexOf(s), 0, copy); // just above the original in the list
    copySceneShapeLooks(st, [[s.id, copy.id]]);
  });
  select(copy.id);
}

function duplicateGroup(g) {
  const shapes = state.shapes.filter((s) => s.group === g.id);
  const copy = { ...structuredClone(g), id: newId('g'), name: `${g.name} copy` };
  const copies = shapes.map((s) => ({ ...makeShape(shifted(s.verts, COPY_OFFSET), copy.id, s.name, { ellipse: s.ellipse }), hidden: !!s.hidden }));
  change((st) => {
    st.groups.splice(st.groups.indexOf(g), 0, copy); // just above the original in the list
    st.shapes.push(...copies);
    // Scenes that set the original group's look set the copy's look too.
    st.scenes.forEach((sc) => { if (sc.groups?.[g.id]) sc.groups[copy.id] = structuredClone(sc.groups[g.id]); });
    copySceneShapeLooks(st, shapes.map((sh, i) => [sh.id, copies[i].id]));
  });
  setCollapsed(copy.id, collapsed.has(g.id));
  selectGroup(copy.id);
}

/** Duplicate button / ⌘D: the selected shape, or the group if the group itself is selected. */
function duplicateSelection() {
  const multi = selShapes();
  if (multi.length >= 2) {
    const copies = multi.map((sh) => ({ ...makeShape(shifted(sh.verts, COPY_OFFSET), sh.group, `${sh.name} copy`, { ellipse: sh.ellipse }), hidden: !!sh.hidden }));
    change((st) => {
      multi.forEach((sh, i) => st.shapes.splice(st.shapes.indexOf(sh), 0, copies[i])); // each just above its original
      copySceneShapeLooks(st, multi.map((sh, i) => [sh.id, copies[i].id]));
    });
    setSelection(copies.map((c) => c.id));
  } else if (selShape()) duplicateShape();
  else if (groupFocused) duplicateGroup(selGroup());
}

function deleteShape() {
  const ids = new Set(selShapes().map((x) => x.id));
  if (!ids.size) return;
  change((st) => { st.shapes = st.shapes.filter((x) => !ids.has(x.id)); });
  select(null);
}

function nudge(dx, dy) {
  const s = selShape();
  const targets = transformTargets();
  if (!s && !targets.length) return;
  const sx = 1 / outputSize.w, sy = 1 / outputSize.h;
  change(() => {
    const vs = s && view.selectedVertex >= 0 ? [s.verts[view.selectedVertex]] : targets.flatMap((t) => t.verts);
    vs.forEach((v) => { v[0] += dx * sx; v[1] += dy * sy; });
  }, { rebuild: false });
}

/** Move a shape into a group, either before/after a target shape or at the end of the group. */
function moveShape(id, groupId, targetId = null, after = false) {
  if (id === targetId) return;
  change((st) => {
    const i = st.shapes.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [s] = st.shapes.splice(i, 1);
    s.group = groupId;
    let j;
    if (targetId) {
      j = st.shapes.findIndex((x) => x.id === targetId) + (after ? 1 : 0);
    } else {
      // Dropped on the group itself: becomes the top (front-most) shape of that group.
      const first = st.shapes.findIndex((x) => x.group === groupId);
      j = first >= 0 ? first : st.shapes.length;
    }
    st.shapes.splice(j, 0, s);
  });
  selectedGroupId = groupId;
  setCollapsed(groupId, false);
  renderPanels();
}

function moveGroup(id, targetId, after) {
  if (id === targetId) return;
  change((st) => {
    const i = st.groups.findIndex((g) => g.id === id);
    if (i < 0) return;
    const [g] = st.groups.splice(i, 1);
    const j = st.groups.findIndex((x) => x.id === targetId) + (after ? 1 : 0);
    st.groups.splice(j, 0, g);
  });
}

function selectGroup(gid) {
  selectedGroupId = gid;
  groupFocused = true;
  photoSelected = false;
  view.selectedId = null;
  view.selectedVertex = -1;
  broadcastView();
  renderPanels();
}

function deleteGroup(g) {
  if (!g || state.groups.length < 2) return;
  const n = state.shapes.filter((s) => s.group === g.id).length;
  if (n && !confirm(`Delete group "${g.name}" and its ${n} shape${n === 1 ? '' : 's'}? (You can undo this.)`)) return;
  change((st) => {
    st.groups = st.groups.filter((x) => x.id !== g.id);
    st.shapes = st.shapes.filter((s) => s.group !== g.id);
  }, { rebuild: false });
  selectedGroupId = state.groups[0].id;
  groupFocused = false;
  if (!selShape()) { view.selectedId = null; view.selectedVertex = -1; broadcastView(); }
  renderPanels();
}

const multiGroupSelection = () => new Set(selShapes().map((x) => x.group)).size > 1;

/** Delete button / key: the selected shape, or the group if the group itself is selected. */
function renameSelection() {
  const s = selShape();
  if (s) renameShape(s);
  else if (groupFocused) renameGroup(selGroup());
}

/** Is the selected shape (or focused group) already at the front / back of its list? */
function selectionAt(end) {
  const s = selShape();
  const list = s ? state.shapes.filter((x) => x.group === s.group) : groupFocused ? state.groups : null;
  const item = s || (groupFocused ? selGroup() : null);
  if (!list || !item) return true;
  return end === 'front' ? list[0] === item : list[list.length - 1] === item;
}

/** Bring to front / send to back. Shapes move within their group (the group's order decides the rest). */
function reorderSelection(end) {
  if (selectionAt(end)) return;
  const s = selShape();
  if (s) {
    change((st) => {
      st.shapes.splice(st.shapes.indexOf(s), 1);
      const same = st.shapes.map((x) => x.group === s.group);
      const at = end === 'front' ? same.indexOf(true) : same.lastIndexOf(true) + 1;
      st.shapes.splice(at, 0, s);
    });
  } else if (groupFocused) {
    const g = selGroup();
    change((st) => {
      st.groups.splice(st.groups.indexOf(g), 1);
      if (end === 'front') st.groups.unshift(g); else st.groups.push(g);
    });
  }
}

function deleteSelection() {
  if (photoSelected) removePhoto();
  else if (selShape()) deleteShape();
  else if (groupFocused) deleteGroup(selGroup());
}

function toggleHidden(obj) {
  change(() => { obj.hidden = !obj.hidden; });
}

// ---------------------------------------------------------------- tempo
let taps = [];
function setBpm(bpm) {
  bpm = clamp(Math.round(bpm * 10) / 10, 20, 300);
  if (!Number.isFinite(bpm)) return;
  change((s) => { s.tempo = retime(s.tempo, bpm); }, { history: false, rebuild: false });
  $('#bpm').value = bpm;
}

/** Tap tempo. The first tap of a series is the downbeat (beat 1); later taps set the
 *  tempo (average of the last 8) and keep the beat phase on the latest tap. */
let tapCount = 0; // taps in the current series
/**
 * When a key or click really happened: its event's own timestamp, on the same clock as now().
 * The handler can run a little later when the app is busy drawing (e.g. copying a 4K video frame).
 */
const pressTime = (e) => (e?.timeStamp > 0 ? Math.min(performance.timeOrigin + e.timeStamp, now()) : now());

function tap(e) {
  setAutoTempo(false); // tapping takes over from automatic tempo
  const t = pressTime(e);
  if (taps.length && t - taps[taps.length - 1] > 2000) { taps = []; tapCount = 0; }
  taps.push(t);
  tapCount++;
  if (taps.length > 8) taps.shift();
  const bpm = clamp(taps.length >= 2
    ? Math.round((60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1))) * 10) / 10
    : state.tempo.bpm, 20, 300);
  // This tap is beat (tapCount - 1) counted from the first tap of the series.
  const origin = t - (tapCount - 1) * (60000 / bpm);
  change((s) => { s.tempo = { bpm, origin }; }, { history: false, rebuild: false });
  $('#bpm').value = +state.tempo.bpm.toFixed(1);
  flash($('#tap'));
}

/**
 * Downbeat (R): beat 1 is now. When the press lands close to a downbeat the clock expected,
 * at least 4 bars after the last R / tap, the difference also corrects the tempo (drift fix).
 * While Auto Tempo is locked, R instead makes the detected beat nearest the press the downbeat,
 * and keeps how far the press was off that beat as a timing offset (see autoResync).
 */
let downbeatPress = -Infinity; // time of the last R: dot 1 flashes right then, also when Auto Tempo moves the one
function resync(e) {
  downbeatPress = pressTime(e);
  if (autoTempo && auto.locked) { autoResync(downbeatPress); return; }
  const t = downbeatPress;
  const { bpm, origin } = state.tempo;
  const beats = beatsAt(state.tempo, t);
  const expected = Math.round(beats / 4) * 4;           // nearest downbeat the clock expected
  let next = bpm;
  if (expected >= 16 && Math.abs(beats - expected) <= 0.5) {
    const corrected = (expected * 60000) / (t - origin);  // tempo that puts that downbeat exactly here
    if (Math.abs(corrected / bpm - 1) < 0.05) next = Math.round(corrected * 10) / 10;
  }
  change((s) => { s.tempo = { bpm: next, origin: t }; }, { history: false, rebuild: false });
  $('#bpm').value = +state.tempo.bpm.toFixed(1);
  flash($('#resync'));
}

function flash(node) {
  node.classList.add('flash');
  setTimeout(() => node.classList.remove('flash'), 120);
}

// ---------------------------------------------------------------- scenes
function saveScene() {
  const scene = {
    id: newId('sc'),
    name: `Scene ${state.scenes.length + 1}`,
    ...sceneSnapshot(state),
  };
  change((s) => { s.scenes.push(scene); setActiveScene(s, scene.id); });
}

// ---- Toast: small self-dismissing message at the bottom of the window
let toastTimer;
function showToast(text, action) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const node = el('div', { class: 'toast', role: 'status' }, el('span', {}, text));
  if (action) {
    node.append(el('button', { class: 'toast-action', onclick: () => { node.remove(); action.run(); } }, action.label));
  }
  document.body.append(node);
  requestAnimationFrame(() => node.classList.add('show'));
  const hide = () => { node.classList.remove('show'); setTimeout(() => node.remove(), 300); };
  toastTimer = setTimeout(hide, 5000);
  node.addEventListener('pointerenter', () => clearTimeout(toastTimer));      // keep it while hovered
  node.addEventListener('pointerleave', () => { toastTimer = setTimeout(hide, 2000); });
}

/** Apply a stored look (a scene, a draft or a restore point) to the live groups and shapes. */
function applyLook(s, look) {
  s.groups.forEach((g) => { if (look.groups?.[g.id]) Object.assign(g, structuredClone(look.groups[g.id])); });
  s.shapes.forEach((sh) => { if (look.shapes?.[sh.id]) Object.assign(sh, structuredClone(look.shapes[sh.id])); });
}

function recallScene(i, { history = true } = {}) {
  const sc = state.scenes[i];
  if (!sc) return;
  const prev = activeScene();
  if (prev === sc) return; // already showing it (with any unsaved changes)
  // Unsaved changes to the scene we leave are parked as its draft, and come back with it.
  const parked = prev && sceneIsDirty(prev) ? prev : null;
  if (prev) { if (parked) sceneDrafts.set(prev.id, sceneSnapshot(state)); else sceneDrafts.delete(prev.id); }
  const draft = sceneDrafts.get(sc.id);
  sceneDrafts.delete(sc.id); // it becomes the live look (and is parked again if still unsaved)
  // Crossfade from the current look (renderer + output window read `fade`).
  const from = { ...sceneSnapshot(state), sceneStart: state.sceneStart }; // outgoing random photos keep their pick
  const dur = (state.sceneFade ?? 1) * 1000;
  change((s) => {
    const t = now();
    if (dur > 0) s.fade = { from, start: t, dur };
    else delete s.fade;
    s.sceneStart = t; // new random photos for the scene
    applyLook(s, sc);
    if (draft) applyLook(s, draft);
    setActiveScene(s, sc.id);
  }, { history });
  visitEdited = null;
  if (parked) showToast(`Unsaved changes kept with “${parked.name}”`);
}

const lookEquals = (a, b) => JSON.stringify({ g: a.groups, s: a.shapes ?? {} }) === JSON.stringify({ g: b.groups, s: b.shapes ?? {} });

/** What “Revert changes” would undo for this scene, or null. */
function revertTarget(sc) {
  if (sc.id === state.activeScene && sceneIsDirty(sc)) return 'unsaved'; // live edits, not stored yet
  if (sc.id !== state.activeScene && sceneDrafts.has(sc.id)) return 'draft'; // parked edits
  if (!canvasPrefs.autoScenes) return null; // restore points belong to auto-update
  const rp = restorePoints.get(sc.id);
  return rp && !lookEquals(rp, sc) ? 'restore' : null; // auto-updated edits
}

function revertScene(sc) {
  const what = revertTarget(sc);
  if (!what) return;
  sceneDrafts.delete(sc.id);
  if (what === 'draft') { renderScenes(); return; }
  const active = sc.id === state.activeScene;
  change((s) => {
    if (what === 'restore') Object.assign(sc, structuredClone(restorePoints.get(sc.id)));
    if (active) applyLook(s, sc);
  });
  if (active) visitEdited = null; // the next edit starts a new restore point
}

// ---------------------------------------------------------------- panels
function renderPanels() {
  renderLayers();
  renderGroupEditor();
  renderScenes();
  syncControls();
}

/** Sliders: the part left of the thumb is drawn from --fill (set from the value). */
function syncRange(input) {
  const min = +input.min || 0, max = +input.max || 100;
  input.style.setProperty('--fill', `${((+input.value - min) / (max - min || 1)) * 100}%`);
}
document.addEventListener('input', (e) => { if (e.target.matches?.('input[type="range"]')) syncRange(e.target); });
const syncAllRanges = () => document.querySelectorAll('input[type="range"]').forEach(syncRange);

/**
 * Compact number field (Sketch/Figma style): drag the label left/right to change the value
 * (⇧ = fine), click the number to type one (Enter/Esc, ↑/↓ to step), ▾ for preset values.
 * One undo step per drag, typed value or preset.
 *   o: { label, value, min, max, step, scale (display factor, e.g. 100 for %), unit, presets, apply(v) }
 */
function scrubField(o) {
  const { min, max, step, scale = 1, unit = '' } = o;
  let v = o.value, before = null, startV = v;
  const decimals = step * scale < 1 ? 1 : 0;
  const fmt = o.format || ((x) => `${(x * scale).toFixed(decimals)}${unit}`);
  const label = el('span', { class: 'scrub-label' }, o.label);
  const input = el('input', { type: 'text', class: 'scrub-value', value: fmt(v), spellcheck: false, autocomplete: 'off' });
  const presetBtn = o.presets?.length ? el('button', { class: 'scrub-presets', title: 'Presets', tabindex: -1 }, '▾') : null;
  // o.extra({ set, finish }) → an extra control inside the field (e.g. the direction dial); its update(v) follows the value
  let extra = null;
  const wrap = el('div', { class: 'scrub', title: o.hint || '' }, label, input); // hint: what the value does

  const set = (nv) => {
    nv = Math.round(nv / step) * step;
    nv = +(o.wrap ? min + ((((nv - min) % (max + step - min)) + (max + step - min)) % (max + step - min)) : clamp(nv, min, max)).toFixed(6); // wrap: 360° → 0°
    if (!before) { before = snapshot(); startV = v; }
    if (nv !== v) { v = nv; o.apply(v); persist(); broadcastState(); }
    input.value = fmt(v);
    extra?.update?.(v);
  };
  const finish = () => {
    if (before && v !== startV) pushUndo(before);
    before = null;
    renderLayers();
    syncControls();
  };

  // Drag on the label: the full range over ~200 px.
  let drag = null;
  label.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || input.disabled) return;
    e.preventDefault();
    label.setPointerCapture(e.pointerId);
    drag = { acc: 0, from: v };
    document.body.classList.add('scrubbing');
  });
  label.addEventListener('pointermove', (e) => {
    if (!drag) return;
    drag.acc += e.movementX * ((max - min) / 200) * (e.shiftKey ? 0.1 : 1);
    set(drag.from + drag.acc);
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('scrubbing');
    finish();
  };
  label.addEventListener('pointerup', endDrag);
  label.addEventListener('pointercancel', endDrag);

  // Typing a value
  const parse = () => {
    const n = o.parse ? o.parse(input.value) : parseFloat(input.value.replace(',', '.')) / scale;
    if (Number.isFinite(n)) set(n);
    input.value = fmt(v);
  };
  input.addEventListener('focus', () => setTimeout(() => input.select(), 0));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { parse(); input.blur(); }
    else if (e.key === 'Escape') { input.value = fmt(v); input.blur(); }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      set(v + (e.key === 'ArrowUp' ? 1 : -1) * step * (e.shiftKey ? 10 : 1));
      input.select();
    } else return;
    e.stopPropagation();
  });
  input.addEventListener('blur', () => { parse(); if (before) finish(); });
  if (o.extra) { extra = o.extra({ set, finish, input }); extra.update?.(v); wrap.append(extra); }
  if (presetBtn) wrap.append(presetBtn);

  presetBtn?.addEventListener('click', (e) => {
    if (input.disabled) return;
    const id = `scrub-${o.label}`;
    if (menuForId === id) { closeMenu(); return; }
    const r = e.currentTarget.getBoundingClientRect();
    openMenu(r.left, r.bottom + 4, id, o.presets.map((p) => ({
      label: o.presetLabel ? o.presetLabel(p) : fmt(p), checked: Math.abs(p - v) < 1e-9, action: () => { set(p); finish(); },
    })));
  });
  return wrap;
}
const PCT_PRESETS = [0, 0.25, 0.5, 0.75, 1];

// Boxed dropdown fields: clicking the label opens the list too (a <label> alone only focuses it).
document.addEventListener('click', (e) => {
  const span = e.target.closest?.('.field > span');
  const sel = span?.parentElement.querySelector(':scope > select');
  if (!sel || sel.disabled) return;
  e.preventDefault();
  try { sel.showPicker(); } catch { sel.focus(); }
});
const pctField = (label, value, apply, min = 0, hint = '') => scrubField({
  label, value, hint, min, max: 1, step: 0.01, scale: 100, unit: '%', presets: PCT_PRESETS.filter((p) => p >= min), apply,
});

/** Direction (degrees, 0 = up, 90 = right, as in CSS) with a dial inside the field: drag the dial to aim
 *  (snaps to 15°, Shift for 1°), drag the label or type for exact values, ▾ for the eight compass directions. */
const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];
const angleField = (label, value, apply, hint = '') => scrubField({
  label, value, hint, min: 0, max: 359, step: 1, unit: '°', wrap: true, apply,
  presets: [0, 45, 90, 135, 180, 225, 270, 315], presetLabel: (a) => `${ARROWS[a / 45]}  ${a}°`,
  extra: ({ set, finish, input }) => {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '-10 -10 20 20');
    svg.setAttribute('class', 'dial');
    svg.innerHTML = '<circle r="8.5"/><g><line y1="2" y2="-6.5"/><path d="M-2.6 -4.2 L0 -7.4 L2.6 -4.2"/></g>';
    const hand = svg.querySelector('g');
    let dragging = false;
    const aim = (e) => {
      const r = svg.getBoundingClientRect();
      const a = (Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) * 180) / Math.PI;
      const snap = e.shiftKey ? 1 : 15;
      set(Math.round(a / snap) * snap);
    };
    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || input.disabled) return;
      e.preventDefault();
      svg.setPointerCapture(e.pointerId);
      dragging = true;
      aim(e);
    });
    svg.addEventListener('pointermove', (e) => { if (dragging) aim(e); });
    const end = () => { if (!dragging) return; dragging = false; finish(); };
    svg.addEventListener('pointerup', end);
    svg.addEventListener('pointercancel', end);
    svg.update = (a) => hand.setAttribute('transform', `rotate(${a})`);
    return svg;
  },
});

function syncControls() {
  $('#calib').checked = view.calib;
  $('#scene-fade').value = String(state.sceneFade ?? 1);
  renderSlideTime();
  $('#test-pattern').checked = view.testPattern;
  $('#blackout').checked = view.blackout;
  $('#master').value = state.master;
  syncAllRanges();
  if (document.activeElement !== $('#bpm')) $('#bpm').value = +state.tempo.bpm.toFixed(1);
  $('#stage').classList.toggle('blackout', view.blackout);
  $('#undo').disabled = !undoStack.length;
  $('#redo').disabled = !redoStack.length;
}

// ---- Layers tree: group headers with their shapes underneath.
const COLLAPSE_KEY = 'projection-mapper/collapsed';
let collapsed;
try { collapsed = new Set(JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '[]')); } catch { collapsed = new Set(); }

function setCollapsed(gid, value) {
  if (value) collapsed.add(gid); else collapsed.delete(gid);
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed])); } catch { /* ignore */ }
}

let draggingShapeId = null;
let draggingGroupId = null;
let draggingSceneId = null;

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after, .drop-into')
    .forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-into'));
}

/**
 * Rename in place: the name in the list row becomes a text field (name selected). Enter or clicking
 * elsewhere saves, Esc cancels. While editing, that list is not redrawn (it would remove the field).
 */
let renaming = null; // { list: 'layers' | 'scenes', finish(save) } while a name is being edited
function renameInPlace(list, findRow, current, apply) {
  renaming?.finish(true); // a rename still open is saved first (this redraws its list)
  const row = findRow();
  const nameEl = row?.querySelector('.name');
  if (!nameEl) return;
  const input = el('input', { class: 'name-edit', type: 'text', value: current, spellcheck: false, 'aria-label': 'Name' });
  const stop = (e) => e.stopPropagation(); // clicks in the field don't select, recall or drag the row
  for (const t of ['click', 'dblclick', 'mousedown', 'pointerdown', 'contextmenu']) input.addEventListener(t, stop);
  row.draggable = false;
  nameEl.replaceWith(input);
  input.scrollIntoView({ block: 'nearest' });
  input.focus();
  input.select();
  const finish = (save) => {
    if (renaming?.input !== input) return;
    renaming = null;
    const name = input.value.trim();
    if (save && name && name !== current) change(() => apply(name));
    else if (list === 'layers') renderLayers(); else renderScenes();
  };
  renaming = { list, input, finish };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}
function renameShape(s) {
  if (collapsed.has(s.group)) { setCollapsed(s.group, false); renderLayers(); } // show its row first
  renameInPlace('layers', () => document.querySelector(`#layer-tree [data-shape-id="${s.id}"]`), s.name, (n) => { const x = state.shapes.find((y) => y.id === s.id); if (x) x.name = n; });
}
function renameGroup(g) {
  renameInPlace('layers', () => document.querySelector(`#layer-tree [data-group-id="${g.id}"]`), g.name, (n) => { const x = state.groups.find((y) => y.id === g.id); if (x) x.name = n; });
}
function renameScene(sc) {
  if ($('.scenes').classList.contains('folded')) setFolded($('.scenes'), false);
  renameInPlace('scenes', () => document.querySelector(`#scene-list [data-scene-id="${sc.id}"]`), sc.name, (n) => { const x = state.scenes.find((y) => y.id === sc.id); if (x) x.name = n; });
}

const halfAfter = (node, e) => {
  const r = node.getBoundingClientRect();
  return e.clientY > r.top + r.height / 2;
};

/**
 * Make a row accept drops. `handlers.shape(e)` / `handlers.group(e)` return
 * { cls, apply(draggedId) } (or null to refuse) for a dragged shape / group.
 */
function dropTarget(node, handlers) {
  const resolve = (e) => {
    if (draggingShapeId && handlers.shape) return handlers.shape(e);
    if (draggingGroupId && handlers.group) return handlers.group(e);
    if (draggingSceneId && handlers.scene) return handlers.scene(e);
    return null;
  };
  node.addEventListener('dragover', (e) => {
    const t = resolve(e);
    if (!t) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDropMarks();
    node.classList.add(t.cls);
  });
  node.addEventListener('dragleave', () => node.classList.remove('drop-before', 'drop-after', 'drop-into'));
  node.addEventListener('drop', (e) => {
    const t = resolve(e);
    if (!t) return;
    e.preventDefault();
    const id = draggingShapeId || draggingGroupId || draggingSceneId;
    draggingShapeId = draggingGroupId = draggingSceneId = null;
    clearDropMarks();
    t.apply(id);
  });
  return node;
}

const EYE = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M2 8s2.3-4 6-4 6 4 6 4-2.3 4-6 4-6-4-6-4z" opacity=".5"/><path d="M2.5 13.5l11-11"/></svg>';

// ---- Options menu ("…" on each layer row, or right-click a row or a shape on the stage)
let menuEl = null;
let menuForId = null;

function closeMenu() {
  menuEl?.remove();
  menuEl = null;
  menuForId = null;
  document.querySelectorAll('.more.open, #canvas-menu.open, #export.open').forEach((b) => b.classList.remove('open'));
}

// ---- Copy / Paste Properties: a group's whole look (effect, colors, mix, audio, video/photo source),
// not its name, shapes or visibility. Kept in memory, so it can be pasted in another scene too.
let copiedProps = null; // { from: group name, look }
/** The groups the selection stands for: the selected shapes' groups, or the selected group. */
function selectedGroups() {
  const shapes = selShapes();
  if (!shapes.length) return selGroup() ? [selGroup()] : [];
  return state.groups.filter((g) => shapes.some((s) => s.group === g.id));
}
function copyProperties() {
  const g = selShape() ? state.groups.find((x) => x.id === selShape().group) : selGroup();
  if (!g) return;
  const look = lookOf(g);
  delete look.hidden; // visibility belongs to the scene
  copiedProps = { from: g.name, look };
  showToast(`Copied the properties of “${g.name}”`);
}
function pasteProperties() {
  const targets = selectedGroups();
  if (!copiedProps || !targets.length) return;
  change(() => targets.forEach((g) => Object.assign(g, structuredClone(copiedProps.look))));
  showToast(targets.length > 1 ? `Pasted the properties of “${copiedProps.from}” to ${targets.length} groups` : `Pasted the properties of “${copiedProps.from}” to “${targets[0].name}”`);
}

// ---- Convert between ellipse and polygon (e.g. a hand-drawn circle into a true one)
function convertItem() {
  const shapes = selShapes();
  const toEllipse = shapes.some((sh) => !sh.ellipse);
  const n = shapes.filter((sh) => !!sh.ellipse !== toEllipse).length;
  return { label: `Convert ${n > 1 ? `${n} Shapes ` : ''}to ${toEllipse ? 'Ellipse' : 'Polygon'}`, action: () => convertShapes(toEllipse), disabled: !n };
}
function convertShapes(toEllipse) {
  const W = outputSize.w, H = outputSize.h;
  change(() => selShapes().forEach((sh) => {
    if (!!sh.ellipse === toEllipse) return;
    if (toEllipse) {
      // A quad keeps its corners (the ellipse fills it); other polygons get the ellipse that fits them best.
      if (sh.verts.length !== 4) sh.verts = ellipseCorners(sh.verts, W, H);
      sh.ellipse = true;
    } else {
      sh.verts = ellipseOutline(sh.verts, 24);
      delete sh.ellipse;
    }
  }));
}

function selectionMenuItems() {
  const isGroup = !selShape();
  const many = selShapes().length > 1; // rename and reorder work on one item
  const n = selectedGroups().length;
  return [
    { label: many ? `Duplicate ${selShapes().length} Shapes` : 'Duplicate', kbd: '⌘D', action: duplicateSelection },
    { label: 'Rename', kbd: '↩', action: renameSelection, disabled: many },
    'sep',
    { label: isGroup ? 'Copy Properties' : 'Copy Group Properties', kbd: '⌥⌘C', action: copyProperties },
    {
      label: copiedProps ? `Paste Properties from “${copiedProps.from}”${n > 1 ? ` to ${n} Groups` : ''}` : 'Paste Properties',
      kbd: '⌥⌘V', action: pasteProperties, disabled: !copiedProps,
    },
    'sep',
    ...(selShapes().length ? [convertItem(), 'sep'] : []), // (shapes only, not a group)
    { label: 'Bring to Front', kbd: '⌥⌘]', action: () => reorderSelection('front'), disabled: many || selectionAt('front') },
    { label: 'Send to Back', kbd: '⌥⌘[', action: () => reorderSelection('back'), disabled: many || selectionAt('back') },
    'sep',
    { label: many ? `Delete ${selShapes().length} Shapes` : 'Delete', kbd: '⌫', danger: true, action: deleteSelection, disabled: isGroup && state.groups.length < 2 },
  ];
}

function openMenu(x, y, forId, items = selectionMenuItems()) {
  closeMenu();
  menuForId = forId;
  menuEl = el('div', { class: 'menu', role: 'menu' }, items.map((it) => (it === 'sep'
    ? el('div', { class: 'menu-sep' })
    : el('button', {
      class: `menu-item${it.danger ? ' danger' : ''}`,
      role: 'menuitem',
      disabled: !!it.disabled,
      onclick: () => { closeMenu(); it.action(); },
    },
    // Menus with toggles get a checkmark column.
    items.some((i) => typeof i === 'object' && 'checked' in i) ? el('span', { class: 'check' }, it.checked ? '✓' : '') : null,
    el('span', {}, it.label), el('kbd', {}, it.kbd || '')))));
  document.body.append(menuEl);
  const r = menuEl.getBoundingClientRect();
  menuEl.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
  menuEl.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  document.querySelector(`[data-shape-id="${forId}"] .more, [data-group-id="${forId}"] .more, [data-scene-id="${forId}"] .more, [data-photo-id="${forId}"] .more`)?.classList.add('open');
}

// Close on any click outside the menu (the "…" buttons toggle it themselves).
document.addEventListener('pointerdown', (e) => {
  if (menuEl && !menuEl.contains(e.target) && !e.target.closest('.more, #canvas-menu, #export, .scrub-presets')) closeMenu();
}, true);
window.addEventListener('blur', closeMenu);

/** "…" button for a row. `selectIt` runs first (selects the row's shape or group);
 *  `items` builds the menu (default: the selection menu). */
function moreButton(id, selectIt, items = selectionMenuItems) {
  return el('button', {
    class: 'more',
    title: 'Options',
    draggable: false,
    innerHTML: '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg>',
    onclick: (e) => {
      e.stopPropagation();
      if (menuForId === id) { closeMenu(); return; }
      const r = e.currentTarget.getBoundingClientRect(); // read before the re-render below replaces the row
      selectIt();
      openMenu(r.left, r.bottom + 4, id, items());
    },
    ondblclick: (e) => e.stopPropagation(),
  });
}

function rowContextMenu(id, selectIt, items = selectionMenuItems) {
  return (e) => {
    e.preventDefault();
    selectIt();
    openMenu(e.clientX, e.clientY, id, items());
  };
}

function eyeButton(obj, what) {
  const b = el('button', {
    class: `eye${obj.hidden ? ' off' : ''}`,
    title: obj.hidden ? `Show ${what}` : `Hide ${what}`,
    draggable: false,
    onclick: (e) => { e.stopPropagation(); toggleHidden(obj); },
    ondblclick: (e) => e.stopPropagation(),
  });
  b.innerHTML = obj.hidden ? EYE_OFF : EYE;
  return b;
}

const FOLDER = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 3.5h4.2l1.5 1.6h7.3v7.4h-13z"/></svg>';
const FOLDER_OPEN = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 12.5v-9h4.2l1.5 1.6h5.8v2"/><path d="M1.5 12.5l2-5.4h11l-2 5.4z"/></svg>';

function folderIcon(open) {
  const span = el('span', { class: 'folder-icon' });
  span.innerHTML = open ? FOLDER_OPEN : FOLDER;
  return span;
}

function shapeRow(s, g) {
  // The row's menu acts on the whole selection when the row is part of it.
  const selectForMenu = () => { if (!selectedSet.has(s.id)) select(s.id); };
  const row = el('div', {
    class: `tree-row shape-row${selectedSet.has(s.id) ? ' selected' : ''}${s.hidden || g.hidden ? ' is-hidden' : ''}`,
    draggable: true,
    'data-shape-id': s.id,
    onclick: (e) => {
      if (e.shiftKey || e.metaKey) toggleSelect(s.id);
      else if (view.selectedId !== s.id || view.selectedIds.length > 1) select(s.id);
    },
    oncontextmenu: rowContextMenu(s.id, selectForMenu),
    ondragstart: (e) => {
      e.stopPropagation();
      draggingShapeId = s.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', s.id);
    },
    ondragend: () => { draggingShapeId = null; clearDropMarks(); },
    title: 'Click to select · double-click to rename · drag to move',
  },
  el('span', { class: 'shape-icon' }, s.ellipse ? '◯' : s.verts.length === 4 ? '▱' : s.verts.length === 3 ? '△' : s.verts.length > 12 ? '◯' : '⬠'),
  el('span', { class: 'name' }, s.name),
  moreButton(s.id, selectForMenu),
  eyeButton(s, 'shape'),
  );
  return dropTarget(row, {
    shape: (e) => {
      if (draggingShapeId === s.id) return null;
      const after = halfAfter(row, e);
      return { cls: after ? 'drop-after' : 'drop-before', apply: (id) => moveShape(id, s.group, s.id, after) };
    },
  });
}

let selectedSet = new Set();
function renderLayers() {
  if (renaming?.list === 'layers') return; // redrawn when the name is done
  const tree = $('#layer-tree');
  const sel = selShape();
  selectedSet = new Set(selShapes().map((x) => x.id));
  const nodes = [];
  for (const g of state.groups) {
    const shapes = state.shapes.filter((s) => s.group === g.id);
    const isOpen = !collapsed.has(g.id);
    const header = el('div', {
      class: `tree-row group-row${groupFocused && g.id === selectedGroupId && !sel ? ' selected' : ''}${sel?.group === g.id ? ' contains-selection' : ''}${g.hidden ? ' is-hidden' : ''}`,
      'data-group-id': g.id,
      draggable: true,
      onclick: () => { if (!groupFocused || selectedGroupId !== g.id || view.selectedId) selectGroup(g.id); },
      oncontextmenu: rowContextMenu(g.id, () => selectGroup(g.id)),
      ondragstart: (e) => {
        draggingGroupId = g.id;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', g.id);
      },
      ondragend: () => { draggingGroupId = null; clearDropMarks(); },
      title: 'Click to edit group · double-click to rename · drag to reorder',
    },
    el('button', {
      class: `twisty${isOpen ? ' open' : ''}`,
      title: `${isOpen ? 'Collapse' : 'Expand'} (⌥-click: ${isOpen ? 'collapse' : 'expand'} all groups)`,
      draggable: false,
      // ⌥-click: every group follows this one (like the Finder's ⌥-click on a disclosure triangle)
      onclick: (e) => { e.stopPropagation(); (e.altKey ? state.groups : [g]).forEach((x) => setCollapsed(x.id, isOpen)); renderLayers(); },
      ondblclick: (e) => e.stopPropagation(),
      innerHTML: '<svg viewBox="0 0 10 10" width="10" height="10"><path d="M3 1.5 8 5 3 8.5z" fill="currentColor"/></svg>',
    }),
    folderIcon(isOpen),
    el('span', { class: 'name' }, g.name),
    moreButton(g.id, () => selectGroup(g.id)),
    eyeButton(g, 'group'),
    );
    nodes.push(dropTarget(header, {
      shape: () => ({ cls: 'drop-into', apply: (id) => moveShape(id, g.id) }),
      group: (e) => {
        if (draggingGroupId === g.id) return null;
        const after = halfAfter(header, e);
        return { cls: after ? 'drop-after' : 'drop-before', apply: (id) => moveGroup(id, g.id, after) };
      },
    }));

    if (isOpen) {
      if (shapes.length) nodes.push(...shapes.map((s) => shapeRow(s, g)));
      else {
        const empty = el('div', { class: 'tree-row shape-row empty muted small' }, 'Empty — drag shapes here');
        nodes.push(dropTarget(empty, { shape: () => ({ cls: 'drop-into', apply: (id) => moveShape(id, g.id) }) }));
      }
    }
  }
  if (state.refPhoto) nodes.push(photoRow(state.refPhoto)); // at the bottom: behind everything
  tree.replaceChildren(...nodes);
  const g = selGroup();
  const showProps = !!sel || groupFocused;
  $('#group-title').replaceChildren(...(photoSelected && state.refPhoto
    ? ['Properties', el('span', { class: 'title-name' }, 'Reference Photo')]
    : showProps && !multiGroupSelection()
      ? ['Properties', el('span', { class: 'title-name', title: g.name }, g.name)]
      : ['Properties']));
}

// Rename via one delegated handler (rows are rebuilt on click, so per-row dblclick is unreliable).
$('#layer-tree').addEventListener('dblclick', (e) => {
  if (e.target.closest('.twisty, .eye, .more')) return;
  const shapeRowEl = e.target.closest('[data-shape-id]');
  const groupRowEl = e.target.closest('[data-group-id]');
  if (shapeRowEl) {
    const s = state.shapes.find((x) => x.id === shapeRowEl.dataset.shapeId);
    if (s) renameShape(s);
  } else if (groupRowEl) {
    const g = state.groups.find((x) => x.id === groupRowEl.dataset.groupId);
    if (g) renameGroup(g);
  }
});
$('#scene-list').addEventListener('dblclick', (e) => {
  if (e.target.closest('button, input')) return;
  const sc = state.scenes.find((x) => x.id === e.target.closest('[data-scene-id]')?.dataset.sceneId);
  if (sc) renameScene(sc);
});

/** Bind an input that edits the selected group live; one undo step per gesture. */
function liveField(input, apply) {
  let before = null;
  input.addEventListener('input', () => {
    if (!before) before = snapshot();
    apply(input);
    persist();
    broadcastState();
  });
  input.addEventListener('change', () => {
    if (before) { pushUndo(before); before = null; }
    renderLayers();
    syncControls();
  });
  return input;
}

/** Tooltip on a field: what the setting does. */
const hinted = (node, hint) => Object.assign(node, { title: hint });

function field(label, control, extra) {
  return el('label', { class: 'field' }, el('span', {}, label), control, extra);
}

async function refreshCameras() {
  try { cameras = await listCameras(); } catch { cameras = []; }
}

const FITS = [['cover', 'Fill (Crop)'], ['contain', 'Fit (Letterbox)'], ['stretch', 'Stretch']];
const SPANS = [['shape', 'Each Shape (Perspective)'], ['group', 'Across Group']];
const VIDEO_FX = [['none', 'None'], ['pulse', 'Pulse'], ['strobe', 'Strobe']];
const RANDOM_EVERY = [[0, 'Only at Scene Start'], [4, 'Every 4 Bars'], [8, 'Every 8 Bars'], [16, 'Every 16 Bars'], [32, 'Every 32 Bars']];

// A picked file goes into the media/ folder (unless it is there already: same name and size), and the
// group uses it from there: one place for all media, and a zip export takes it along. If the folder
// can't be written (an old server), the file is stored in the browser instead, as before.
async function pickedSource(file, kind) {
  const inFolder = await mediaFolderName(file);
  if (inFolder) { showToast(`Using “${inFolder}” from the media folder`); return { type: 'folder', name: inFolder }; }
  try {
    const name = await saveToMediaFolder(file, file.name);
    refreshMediaFolder(true);
    showToast(name === file.name ? `Copied “${name}” to the media folder`
      : `Copied to the media folder as “${name}” (a different “${file.name}” is there already)`);
    return { type: 'folder', name };
  } catch (err) {
    const id = newId('m');
    try {
      await putFile(id, file); // stored before the state change, so the output window can load it
    } catch (err2) {
      alert(`Could not store the ${kind}: ${err2.message}`);
      return null;
    }
    showToast(`Stored in the browser: couldn't copy it to the media folder (${err.message})`);
    return { type: 'file', id, name: file.name };
  }
}
let videoTargetGroupId = null;
$('#video-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const g = state.groups.find((x) => x.id === videoTargetGroupId);
  if (!file || !g) return;
  const m = await pickedSource(file, 'video');
  if (m) change(() => { g.media = m; });
});

// Photo effect: an image file per group, handled like video files.
let imageTargetGroupId = null;
$('#image-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const g = state.groups.find((x) => x.id === imageTargetGroupId);
  if (!file || !g) return;
  const m = await pickedSource(file, 'image');
  if (m) change(() => { g.image = m; });
});

// The media/ folder: its files are offered in the Source / Image menus (no file dialog needed).
// The list is re-read when a video or photo group is shown, and when the window gets focus.
let mediaFolder = [];
let mediaFolderRead = 0;
async function refreshMediaFolder(force = false) {
  if (!force && performance.now() - mediaFolderRead < 2000) return;
  mediaFolderRead = performance.now();
  const list = await listMediaFolder();
  if (list.join('\n') === mediaFolder.join('\n')) return;
  mediaFolder = list;
  const g = selGroup();
  if (g && (g.effect === 'video' || g.effect === 'photo') && !renaming) renderGroupEditor();
}
window.addEventListener('focus', () => refreshMediaFolder(true));
refreshMediaFolder(true);

/** Menu options for the media folder's files of one kind; the current one is selected (or shown as missing). */
function folderOptions(m, ext) {
  const files = mediaFolder.filter((n) => ext.test(n));
  const cur = m?.type === 'folder' ? m.name : null;
  const opts = files.map((n) => el('option', { value: `dir:${n}`, selected: n === cur }, n));
  if (cur && !files.includes(cur)) opts.push(el('option', { value: 'current', selected: true }, `${cur} (Not Found)`));
  return opts.length ? [el('optgroup', { label: 'Media Folder' }, ...opts)] : [];
}

function imageSelect(g) {
  const m = g.image;
  const sel = el('select', {}, [
    el('option', { value: 'none', selected: !m }, '— None —'),
    el('option', { value: 'random', selected: m?.type === 'random' }, '\u2684\uFE0E Random (Media Folder)'),
    ...folderOptions(m, IMAGE_EXT),
    m?.type === 'file' ? el('option', { value: 'current', selected: true }, `🖼 ${m.name}`) : null,
    el('option', { value: 'pick-file' }, 'Choose Image File…'),
  ].filter(Boolean));
  sel.addEventListener('change', () => {
    if (sel.value === 'none') change(() => { g.image = null; });
    else if (sel.value === 'random') change(() => { g.image = { type: 'random' }; });
    else if (sel.value.startsWith('dir:')) change(() => { g.image = { type: 'folder', name: sel.value.slice(4) }; });
    else if (sel.value === 'pick-file') {
      imageTargetGroupId = g.id;
      $('#image-file').click();
      renderGroupEditor(); // reset the select; the file input handler applies the choice
    }
  });
  return sel;
}

function sourceSelect(g) {
  const m = g.media;
  const opts = [
    el('option', { value: 'none', selected: !m }, '— None —'),
    el('option', { value: 'random', selected: m?.type === 'random' }, '\u2684\uFE0E Random (Media Folder)'),
    ...folderOptions(m, VIDEO_EXT),
  ];
  if (m?.type === 'file') opts.push(el('option', { value: 'current', selected: true }, `📁 ${m.name}`));
  const camIds = new Set();
  cameras.forEach((c, i) => {
    camIds.add(c.deviceId);
    opts.push(el('option', { value: `cam:${c.deviceId}`, selected: m?.type === 'camera' && m.deviceId === c.deviceId },
      `🎥 ${c.label || `Camera ${i + 1}`}`));
  });
  if (m?.type === 'camera' && !camIds.has(m.deviceId)) {
    opts.push(el('option', { value: 'current', selected: true }, `🎥 ${m.label || 'Camera'} (Not Found)`));
  }
  opts.push(el('option', { value: 'pick-file' }, 'Choose Video File…'));
  if (!cameras.length || cameras.some((c) => !c.label)) opts.push(el('option', { value: 'allow-cam' }, 'Show Cameras (Allow Access)…'));

  const sel = el('select', {}, opts);
  sel.addEventListener('change', async () => {
    const v = sel.value;
    if (v === 'none') change(() => { g.media = null; });
    else if (v === 'random') change(() => { g.media = { type: 'random' }; });
    else if (v.startsWith('dir:')) change(() => { g.media = { type: 'folder', name: v.slice(4) }; });
    else if (v === 'pick-file') {
      videoTargetGroupId = g.id;
      $('#video-file').click();
      renderGroupEditor(); // reset the select; the file input handler applies the choice
    } else if (v === 'allow-cam') {
      try { await requestCameraAccess(); } catch (err) { alert(`Camera access failed: ${err.message}`); }
      await refreshCameras();
      renderGroupEditor();
    } else if (v.startsWith('cam:')) {
      const cam = cameras.find((c) => `cam:${c.deviceId}` === v);
      change(() => { g.media = { type: 'camera', deviceId: cam.deviceId, label: cam.label }; });
    }
  });
  return sel;
}

function updateMediaStatus() {
  const node = document.getElementById('media-status');
  const g = selGroup();
  if (!node || !g || (g.effect !== 'video' && g.effect !== 'photo')) return;
  const text = media.groupStatus(g);
  if (node.textContent !== text) {
    node.textContent = text;
    node.classList.toggle('error', text.startsWith('Error'));
  }
}

function renderGroupEditor() {
  const g = selGroup();
  const box = $('#group-editor');
  if (photoSelected && state.refPhoto) { renderPhotoEditor(box); return; }
  if (multiGroupSelection()) {
    const n = selShapes().length, groups = new Set(selShapes().map((x) => x.group)).size;
    box.replaceChildren(el('div', { class: 'muted small' }, `${n} shapes in ${groups} groups selected. Effects are set per group: select shapes of one group, or the group itself, to edit them.`));
    return;
  }
  if (!g || (!selShape() && !groupFocused)) {
    box.replaceChildren(el('div', { class: 'muted small' }, 'Select a group or shape to edit its group properties.'));
    return;
  }
  const effect = EFFECTS.find((e) => e.id === g.effect);
  const isPhoto = g.effect === 'photo';
  const isVideo = g.effect === 'video' || isPhoto; // photo has the same settings, with an image as its source
  // Settings the effect doesn't use stay in place (stable layout) but are dimmed and disabled.
  // Controls the current effect doesn't use are left out (their values are kept for when you switch back).
  const usedBy = (key, node) => (!effect?.uses || effect.uses.includes(key) ? node : null);

  const effectSel = el('select', {}, EFFECTS.map((e) => el('option', { value: e.id, selected: e.id === g.effect }, e.name)));
  // Effect changes rebuild the panel (video shows different controls).
  effectSel.addEventListener('change', () => change(() => { g.effect = effectSel.value; }));
  const videoFxSel = el('select', {}, VIDEO_FX.map(([v, label]) => el('option', { value: v, selected: v === (g.videoFx || 'none') }, label)));
  videoFxSel.addEventListener('change', () => change(() => { g.videoFx = videoFxSel.value; }));

  // Color swatch with its letter inside, black on light colors and white on dark ones.
  const swatch = (key, letter) => {
    const letterEl = el('span', { class: 'swatch-letter' }, letter);
    const contrast = (hex) => {
      const n = parseInt(hex.slice(1), 16);
      const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
      letterEl.style.color = lum > 0.6 ? '#000' : '#fff';
    };
    contrast(g[key]);
    const input = liveField(el('input', { type: 'color', value: g[key] }), (i) => { g[key] = i.value; contrast(i.value); });
    return el('label', { class: 'swatch', title: `Color ${letter}` }, input, letterEl);
  };
  const mkPct = (key, label, hint) => pctField(label, g[key] ?? 1, (v) => { g[key] = v; }, 0, hint);
  const pair = (...nodes) => (nodes.some(Boolean) ? el('div', { class: 'scrub-row' }, ...nodes.filter(Boolean)) : null);
  // Audio: React To (Off or a band) and its Amount on one row; Amount is greyed out while Off.
  // The amount is kept while Off, so switching back restores it.
  const reacts = (g.audioBand || 'off') !== 'off';
  const bandSel = el('select', {}, [{ id: 'off', name: 'Off' }, ...AUDIO_BANDS].map((b) =>
    el('option', { value: b.id, selected: b.id === (g.audioBand || 'off') }, b.name)));
  bandSel.addEventListener('change', () => change(() => {
    g.audioBand = bandSel.value;
    if (bandSel.value !== 'off' && !(g.audio > 0)) g.audio = 1; // first use: 0% would do nothing
  }));
  const reactSel = Object.assign(field('React To', bandSel), {
    title: ['Which part of the music the group follows.', '', 'Off: the group ignores the music.', ...AUDIO_BANDS.map((b) => `${b.name}: ${b.desc}`)].join('\n'),
  });
  const amount = mkPct('audio', 'Amount', 'How strongly the group follows the music: at 100% it is dark when that part of the music is quiet and at full brightness on every hit. Needs an audio input.');
  if (!reacts) {
    amount.classList.add('inactive');
    amount.querySelectorAll('input, button').forEach((n) => { n.disabled = true; });
    amount.title = 'Choose what to react to first.';
  }

  const mkSelect = (key, options) => liveField(
    el('select', {}, options.map(([v, label]) => el('option', { value: v, selected: v === g[key] }, label))),
    (i) => { g[key] = i.value; },
  );

  const specific = isVideo
    ? [
      (refreshMediaFolder(), null), // keep the media folder list current while a video / photo group is shown
      isPhoto
        ? hinted(field('Image', imageSelect(g)), 'The image to show: a file from the media folder (the app\'s media/ folder), or another JPEG, PNG or other image file. Large photos are scaled down to 2048 pixels on the longest side.')
        : hinted(field('Source', sourceSelect(g)), 'Where the video comes from: a file from the media folder (the app\'s media/ folder), another video file, or a camera or capture device.'),
      el('div', { class: 'muted small media-status', id: 'media-status' }, media.groupStatus(g)),
      (isPhoto ? g.image : g.media)?.type === 'random'
        ? hinted(field(isPhoto ? 'New Photo' : 'New Video', liveField(
          el('select', {}, RANDOM_EVERY.map(([v, label]) => el('option', { value: v, selected: v === (+g.randomEvery || 0) }, label))),
          (i) => { g.randomEvery = +i.value; },
        )), isPhoto
          ? 'A new random photo at every scene start, and then every few bars (with a short crossfade on the bar line). The reference photo (and any file whose name starts with “reference”) is never picked.'
          : 'A new random video at every scene start, and then every few bars (with a short crossfade on the bar line). Each video starts from its beginning.')
        : null,
      hinted(field('Fit', mkSelect('fit', FITS)), `How the ${isPhoto ? 'image' : 'video'} fills the shape: crop it to fill, fit it with black bars, or stretch it.`),
      hinted(field('Mapping', mkSelect('span', SPANS)), isPhoto
        ? 'Each Shape: the image in every shape, following its perspective. Across Group: one image spread over all shapes of the group.'
        : 'Each Shape: the video plays in every shape, following its perspective. Across Group: one video spread over all shapes of the group.'),
      hinted(field('Beat Effect', videoFxSel), `An effect on the beat on top of the ${isPhoto ? 'image' : 'video'}: Pulse flashes and fades, Strobe switches on and off.`),
      ...(g.videoFx && g.videoFx !== 'none' ? [
        hinted(field('Speed', liveField(el('select', {}, SPEEDS.map((sp) => el('option', { value: sp, selected: sp === g.speed }, `${sp}×`))), (i) => { g.speed = +i.value; })), 'How often the beat effect fires: 1× on every beat, 2× twice per beat, 0.5× every other beat.'),
        pair(mkPct('fxDepth', 'Depth', 'How strongly the beat effect darkens the video between beats.')),
      ] : []),
    ]
    : [
      ...[[
        usedBy('A', swatch('colorA', 'A')),
        usedBy('B', swatch('colorB', 'B')),
        usedBy('speed', hinted(field('Speed', liveField(el('select', {}, SPEEDS.map((sp) => el('option', { value: sp, selected: sp === g.speed }, `${sp}×`))), (i) => { g.speed = +i.value; })), 'Speed relative to the tempo: at 1× the effect follows the beat, 2× goes twice as fast, 0.5× half as fast.')),
      ].filter(Boolean)].filter((row) => row.length).map((row) => el('div', { class: 'color-row' }, ...row)),
    ];

  const section = (title) => el('h3', { class: 'prop-section' }, title);
  box.replaceChildren(...[
    // What the light looks like
    section('Effect'),
    Object.assign(field('Style', effectSel), { title: 'What the group shows: a fill, an outline or an animated pattern. Each style has its own settings below.' }),
    el('div', { class: 'muted small', id: 'effect-desc' }, effect?.desc || ''),
    ...specific,
    isVideo ? null : pair(
      usedBy('width', scrubField({ label: 'Line Width', hint: 'Thickness of the lines, in pixels on a 1080p output (scales with the projector resolution).', value: g.border, min: 1, max: 40, step: 1, unit: 'px', presets: [1, 2, 4, 8, 16], apply: (v) => { g.border = v; } })),
      effect?.uses?.includes('tail') ? scrubField({ label: 'Tail', hint: 'Length of the light\'s tail, as a share of the shape\'s outline.', value: g.tail ?? 0.35, min: 0.05, max: 0.95, step: 0.01, scale: 100, unit: '%', presets: [0.1, 0.25, 0.5, 0.75, 0.95], apply: (v) => { g.tail = v; } }) : null,
    ),
    effect?.uses?.includes('angle') ? pair(angleField('Direction', g.angle ?? 135, (v) => { g.angle = v; },
      `Where the ${{ gradient: 'gradient drifts', rainbow: 'colours move' }[g.effect] || 'stripes move'} to, as seen on the output: 0° up, 90° right, 180° down, 270° left. Drag the dial to aim (snaps to 15°, Shift for 1°).`)) : null,
    effect?.uses?.includes('rings') ? pair(Object.assign(field('Direction', liveField(el('select', {},
      [['out', 'Outward (from Center)'], ['in', 'Inward (to Center)']].map(([v, name]) => el('option', { value: v, selected: v === (g.rings || 'out') }, name))),
      (i) => { g.rings = i.value; })), { title: 'Outward: each ring grows out of the center. Inward: each ring starts at the edge and closes in on the center.' })) : null,
    effect?.uses?.includes('direction') ? pair(Object.assign(field('Direction', liveField(el('select', {},
      [['cw', '↻ Clockwise'], ['ccw', '↺ Counterclockwise']].map(([v, name]) => el('option', { value: v, selected: v === (g.direction || 'cw') }, name))),
      (i) => { g.direction = i.value; })), { title: 'Which way the light runs around each shape, as seen on the wall.' })) : null,
    // How strongly it ends up in the result, and how it combines with the groups below
    section('Mix'),
    // Brightness: the group's own light. Blend | Opacity: how it combines with the groups below.
    pair(mkPct('intensity', 'Brightness', 'How bright the group is. A dimmed group still covers the groups below it.')),
    pair(
      Object.assign(field('Blend', liveField(el('select', {},
        BLEND_MODES.map((m) => el('option', { value: m.id, selected: m.id === (g.blend || 'normal') }, m.name))), (i) => { g.blend = i.value; })), {
        title: ['How this group combines with the groups below it in the list.', '', ...BLEND_MODES.map((m) => `${m.name}: ${m.desc}`)].join('\n'),
      }),
      mkPct('opacity', 'Opacity', 'How much of the groups below shows through. At 100% they are covered completely.'),
    ),
    section('Audio'),
    pair(reactSel, amount),
    reacts && !mic.active ? el('div', { class: 'muted small' }, 'No effect while the audio input is off.') : null,
  ].filter(Boolean));
  box.querySelectorAll('input[type="range"]').forEach(syncRange);
}

const lookOf = (g) => Object.fromEntries(LOOK_KEYS.map((k) => [k, structuredClone(g[k])]));
/** Per-shape settings a scene stores (currently only visibility). */
const shapeLookOf = (sh) => ({ hidden: !!sh.hidden });
const sceneSnapshot = (st) => ({
  groups: Object.fromEntries(st.groups.map((g) => [g.id, lookOf(g)])),
  shapes: Object.fromEntries(st.shapes.map((sh) => [sh.id, shapeLookOf(sh)])),
});

function moveScene(sc, dir) {
  change((st) => {
    const i = st.scenes.indexOf(sc), j = i + dir;
    if (j < 0 || j >= st.scenes.length) return;
    [st.scenes[i], st.scenes[j]] = [st.scenes[j], st.scenes[i]];
  });
}

function updateScene(sc) {
  sceneDrafts.delete(sc.id);
  change((st) => {
    Object.assign(sc, sceneSnapshot(st));
    setActiveScene(st, sc.id);
  });
}

/** ⤓ on a scene that isn't showing: store its parked draft. */
function storeDraft(sc) {
  const draft = sceneDrafts.get(sc.id);
  if (!draft) return;
  sceneDrafts.delete(sc.id);
  change(() => { sc.groups = { ...sc.groups, ...draft.groups }; sc.shapes = { ...sc.shapes, ...draft.shapes }; });
}

/** Does the live look differ from what this scene stores? (Same rules as recall:
 *  a setting the scene doesn't store is ignored; a group it doesn't know counts as a change.) */
function sceneIsDirty(sc) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const groupsChanged = state.groups.some((g) => {
    const look = sc.groups?.[g.id];
    return !look || LOOK_KEYS.some((k) => k in look && !same(look[k], g[k]));
  });
  const shapesChanged = state.shapes.some((sh) => {
    const look = sc.shapes?.[sh.id];
    return !look || !same(look.hidden, !!sh.hidden);
  });
  return groupsChanged || shapesChanged;
}

/** Called every few frames: re-render the scene list when the active scene becomes (un)modified. */
function checkSceneDirty() {
  const sc = activeScene();
  let dirty = !!sc && sceneIsDirty(sc);
  if (dirty && canvasPrefs.autoScenes) {
    // The first edit of a visit sets the scene's restore point (for “Revert changes”).
    if (visitEdited !== sc.id) {
      restorePoints.set(sc.id, structuredClone({ groups: sc.groups, shapes: sc.shapes ?? {} }));
      visitEdited = sc.id;
    }
    // Auto-update: store the change in the active scene. No separate undo step: undoing the
    // edit restores the scene as it was before, too.
    change(() => { Object.assign(sc, sceneSnapshot(state)); }, { history: false, rebuild: false });
    renderScenes(); // “Revert changes” availability
    dirty = false;
  }
  if (dirty !== activeSceneDirty) { activeSceneDirty = dirty; renderScenes(); }
}

function sceneMenuItems(sc) {
  const i = state.scenes.indexOf(sc);
  return [
    { label: 'Rename', action: () => renameScene(sc) },
    // The active scene only has something to update after an edit; other scenes can always take the current look.
    { label: 'Update to Current Look', action: () => updateScene(sc), disabled: sc.id === state.activeScene && !sceneIsDirty(sc) },
    { label: canvasPrefs.autoScenes ? 'Restore Previous Look' : 'Discard Unsaved Changes', action: () => revertScene(sc), disabled: !revertTarget(sc) },
    {
      label: 'Duplicate',
      action: () => {
        const copy = { ...structuredClone(sc), id: newId('sc'), name: `${sc.name} copy` };
        change((st) => st.scenes.splice(st.scenes.indexOf(sc) + 1, 0, copy));
      },
    },
    'sep',
    { label: 'Move Up', action: () => moveScene(sc, -1), disabled: i === 0 },
    { label: 'Move Down', action: () => moveScene(sc, 1), disabled: i === state.scenes.length - 1 },
    'sep',
    {
      label: 'Delete', danger: true,
      action: () => change((st) => {
        st.scenes = st.scenes.filter((x) => x.id !== sc.id);
        sceneDrafts.delete(sc.id);
        if (st.activeScene === sc.id) setActiveScene(st, null);
      }),
    },
  ];
}

// ---- Slideshow: play the scenes one after another (Duration per scene, then the crossfade)
let slideshow = null; // { due: time of the next switch, hold: ms }
const fmtDuration = (sec) => (sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`);
function parseDuration(text) {
  const t = text.trim().toLowerCase();
  let m = t.match(/^(\d+):(\d{1,2})$/);
  if (m) return +m[1] * 60 + +m[2];
  m = t.match(/^(\d+(?:[.,]\d+)?)\s*(m|min)$/);
  if (m) return parseFloat(m[1].replace(',', '.')) * 60;
  return parseFloat(t.replace(',', '.'));
}
let slideTimeShown = null;
function renderSlideTime() {
  if (slideTimeShown === state.slideTime) return;
  slideTimeShown = state.slideTime;
  $('#slide-time').replaceChildren(scrubField({
    label: 'Duration', hint: 'How long each scene stays before the slideshow moves on (the crossfade comes after it).', value: state.slideTime, min: 4, max: 300, step: 1,
    format: fmtDuration, parse: parseDuration, presets: [4, 8, 15, 30, 60, 120, 300],
    apply: (v) => { state.slideTime = v; slideTimeShown = v; },
  }));
}
function startSlideshow() {
  if (state.scenes.length < 2) { showToast('Add at least two scenes to play a slideshow'); return; }
  if (selShape() || groupFocused || photoSelected) select(null); // nothing selected while playing
  slideshow = { due: now() + state.slideTime * 1000 };
  if (!activeScene()) {
    recallScene(0, { history: false });
    slideshow.due = now() + ((state.sceneFade ?? 1) + state.slideTime) * 1000;
  }
  updateSlideshowButton();
}
/** Previous / next scene (wraps around). A running slideshow keeps going from there, with a full Duration. */
function stepScene(dir) {
  const n = state.scenes.length;
  if (!n) { showToast('No scenes yet: save one with + Scene'); return; }
  const i = state.scenes.indexOf(activeScene());
  recallScene(i < 0 ? (dir > 0 ? 0 : n - 1) : (i + dir + n) % n, { history: !slideshow });
  if (slideshow) slideshow.due = now() + ((state.sceneFade ?? 1) + state.slideTime) * 1000;
  requestAnimationFrame(() => { const row = document.querySelector('#scene-list .row.active'); if (row) revealRow(row); });
}
function stopSlideshow() {
  if (!slideshow) return;
  slideshow = null;
  document.querySelector('#scene-list .row.playing')?.classList.remove('playing');
  updateSlideshowButton();
}
function updateSlideshowButton() {
  slideshowTag.hidden = !slideshow;
  placeSlideshowTag();
  const b = $('#slide-play');
  b.textContent = slideshow ? '■ Stop' : '▶ Play';
  b.classList.toggle('stop', !!slideshow); // red while running: stopping interrupts the show
  b.title = slideshow ? 'Stop the slideshow' : 'Play the scenes one after another, starting with the current one';
}
function tickSlideshow() {
  if (!slideshow) return;
  if (state.scenes.length < 2) { stopSlideshow(); return; }
  const t = now(), hold = state.slideTime * 1000;
  if (t >= slideshow.due) {
    const i = state.scenes.indexOf(activeScene());
    recallScene((i + 1) % state.scenes.length, { history: false });
    slideshow.due = t + (state.sceneFade ?? 1) * 1000 + hold;
  }
  // Progress on the scene that is showing (fills while it is held)
  const row = document.querySelector('#scene-list .row.active');
  if (row) {
    if (!row.classList.contains('playing')) revealRow(row); // a new scene: keep it in view to follow the show
    row.classList.add('playing');
    row.style.setProperty('--p', `${clamp(1 - (slideshow.due - t) / hold, 0, 1) * 100}%`);
  }
}

/** Scroll the list that holds `row` just enough to show it (only if it is out of view). Scrolls that
 *  list only: scrollIntoView would also shift the panels around it. */
function revealRow(row) {
  for (let box = row.parentElement; box; box = box.parentElement) {
    const o = getComputedStyle(box).overflowY;
    if ((o !== 'auto' && o !== 'scroll') || box.scrollHeight <= box.clientHeight) continue;
    const r = row.getBoundingClientRect(), b = box.getBoundingClientRect(), pad = 6;
    const dy = r.top < b.top + pad ? r.top - b.top - pad : r.bottom > b.bottom - pad ? r.bottom - b.bottom + pad : 0;
    if (dy) box.scrollBy({ top: dy, behavior: 'smooth' });
    return;
  }
}

/** “Slideshow running”, centered just above the output area while it plays. */
const slideshowTag = $('#slideshow-tag');
for (const t of ['pointerdown', 'mousedown', 'click']) slideshowTag.addEventListener(t, (e) => e.stopPropagation()); // hovering for the tooltip never stops the show
function placeSlideshowTag() {
  if (slideshowTag.hidden || align) { slideshowTag.style.visibility = align ? 'hidden' : ''; return; }
  slideshowTag.style.visibility = '';
  const o = outRect();
  const x = Math.round(clamp(o.x + o.w / 2 - slideshowTag.offsetWidth / 2, 4, Math.max(4, fit.W - slideshowTag.offsetWidth - 4)));
  const y = Math.round(clamp(o.y - slideshowTag.offsetHeight, 4, Math.max(4, fit.H - 24)));
  if (slideshowTag.style.left !== `${x}px`) slideshowTag.style.left = `${x}px`;
  if (slideshowTag.style.top !== `${y}px`) slideshowTag.style.top = `${y}px`;
}

/** Name of the scene being edited, shown just above the output area (plus ⤓ when it has unsaved changes). */
const sceneTag = $('#scene-tag');
sceneTag.querySelector('.scene-update').onclick = () => { const sc = activeScene(); if (sc) updateScene(sc); };
function updateSceneTag() {
  const sc = activeScene();
  sceneTag.hidden = !sc || !!align;
  if (sceneTag.hidden) return;
  sceneTag.querySelector('.scene-tag-name').textContent = sc.name;
  // The ⤓ keeps its space when not shown, so the tag doesn't change width. Never shown with auto-update on.
  sceneTag.querySelector('.scene-update').style.visibility = activeSceneDirty ? 'visible' : 'hidden';
}
function placeSceneTag() {
  if (sceneTag.hidden) return;
  // Left-aligned with the output area, just above it; kept inside the stage when zoomed or panned.
  const o = outRect();
  const x = Math.round(clamp(o.x, 4, Math.max(4, fit.W - sceneTag.offsetWidth - 4)));
  const y = Math.round(clamp(o.y - sceneTag.offsetHeight, 4, Math.max(4, fit.H - 24))); // bottom on the output's top edge
  if (sceneTag.style.left !== `${x}px`) sceneTag.style.left = `${x}px`;
  if (sceneTag.style.top !== `${y}px`) sceneTag.style.top = `${y}px`;
}

/** Drag a scene onto another: it lands before or after it (keys 1–9 follow the new order). */
function moveSceneTo(id, targetId, after) {
  if (id === targetId) return;
  change((st) => {
    const sc = st.scenes.find((x) => x.id === id);
    if (!sc) return;
    st.scenes.splice(st.scenes.indexOf(sc), 1);
    const t = st.scenes.findIndex((x) => x.id === targetId);
    st.scenes.splice(t < 0 ? st.scenes.length : t + (after ? 1 : 0), 0, sc);
  });
}

function renderScenes() {
  updateSceneTag();
  if (renaming?.list === 'scenes') return; // redrawn when the name is done
  const list = $('#scene-list');
  list.replaceChildren(...state.scenes.map((sc, i) => dropTarget(el('div', {
    class: `row${sc.id === state.activeScene ? ' active' : ''}`,
    'data-scene-id': sc.id,
    draggable: true,
    title: 'Click to recall · double-click to rename · drag to reorder · right-click for options',
    ondragstart: (e) => {
      draggingSceneId = sc.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', sc.id);
    },
    ondragend: () => { draggingSceneId = null; clearDropMarks(); },
    onclick: () => recallScene(i),
    oncontextmenu: rowContextMenu(sc.id, () => {}, () => sceneMenuItems(sc)),
  },
  el('kbd', {}, i < 9 ? String(i + 1) : '·'),
  el('span', { class: 'name' }, sc.name),
  sc.id === state.activeScene && activeSceneDirty ? el('button', {
    class: 'mini ghost scene-update',
    title: 'Unsaved changes — click to store the current look in this scene',
    onclick: (e) => { e.stopPropagation(); updateScene(sc); },
  }, '⤓') : sc.id !== state.activeScene && sceneDrafts.has(sc.id) ? el('button', {
    class: 'mini ghost scene-update',
    title: 'Unsaved changes kept with this scene — click to store them (or recall the scene to see them)',
    onclick: (e) => { e.stopPropagation(); storeDraft(sc); },
  }, '⤓') : null,
  moreButton(sc.id, () => {}, () => sceneMenuItems(sc)),
  ), {
    scene: (e) => {
      if (draggingSceneId === sc.id) return null;
      const after = halfAfter(e.currentTarget, e);
      return { cls: after ? 'drop-after' : 'drop-before', apply: (id) => moveSceneTo(id, sc.id, after) };
    },
  })));
  if (!state.scenes.length) list.append(el('div', { class: 'muted small' }, 'Save the current look of all groups, recall with keys 1–9.'));
}

// ---------------------------------------------------------------- output window
async function openOutput() {
  // Already open: only bring it to the front. Opening output.html again would reload it, which ends fullscreen.
  if (outputConnected) {
    const existing = window.open('', 'projection-output'); // same name, no URL: returns the open window as is
    if (existing && !existing.closed) { existing.focus(); return; }
  }
  let features = 'popup,width=960,height=540';
  try {
    if ('getScreenDetails' in window) {
      const sd = await window.getScreenDetails();
      const other = sd.screens.find((s) => s !== sd.currentScreen);
      if (other) features = `popup,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`;
    }
  } catch { /* permission denied – fall back to a normal popup */ }
  const win = window.open('output.html', 'projection-output', features);
  if (!win) alert('The popup was blocked. Allow popups for this page, or open output.html in a new window yourself.');
}

channel.on((msg) => {
  if (msg.type === 'hello') {
    broadcastState();
    broadcastView();
  } else if (msg.type === 'outputSize') {
    outputSize = { w: msg.w, h: msg.h };
    outputConnected = true;
    outputFullscreen = !!msg.fullscreen;
    // Warn when the projector isn't fullscreen (e.g. it dropped out): only a click + F in that window can fix it.
    const st = $('#output-status');
    st.textContent = msg.fullscreen
      ? `Output connected · ${msg.w}×${msg.h} · fullscreen`
      : `Output not fullscreen · ${msg.w}×${msg.h} — click the projector and press F`;
    st.classList.toggle('ok', !!msg.fullscreen);
    st.classList.toggle('warn', !msg.fullscreen);
    layoutStage();
  } else if (msg.type === 'bye') {
    outputConnected = false;
    $('#output-status').textContent = 'Output closed — preview only';
    $('#output-status').classList.remove('ok', 'warn');
  }
});

// ---------------------------------------------------------------- project files
// Export: the project alone (JSON), or a zip with the project and the media it uses (made by serve.py,
// streamed straight to Downloads). Import takes either; a zip's media go into the media/ folder.
function downloadJson() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: 'projection-map.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Every video / photo source in a project (live groups and all scenes) as [holder, key]. */
function mediaRefs(s) {
  const out = [];
  const add = (o) => ['media', 'image'].forEach((k) => { if (o?.[k]) out.push([o, k]); });
  s.groups.forEach(add);
  s.scenes.forEach((sc) => Object.values(sc.groups || {}).forEach(add));
  return out;
}

/** Files the project keeps in the browser (not in the media folder): [{ id, name, blob }]. */
async function storedMedia() {
  const ids = new Map();
  for (const [o, k] of mediaRefs(state)) if (o[k].type === 'file') ids.set(o[k].id, o[k].name);
  const list = [];
  for (const [id, name] of ids) {
    const blob = await getFile(id).catch(() => null);
    if (blob) list.push({ id, name, blob }); // (missing ones are looked up by name in the media folder already)
  }
  return list;
}

/** Copy the files stored in the browser to the media folder and use them from there. Resolves to how many.
 *  (Done at every start, and before a zip export. The browser's copies are deleted once nothing refers to them.) */
async function moveStoredMedia(list, { history = true } = {}) {
  const names = new Map();
  for (const f of list) names.set(f.id, (await mediaFolderName({ name: f.name, size: f.blob.size })) || await saveToMediaFolder(f.blob, f.name));
  // The reference photo stays as it is, but gets a copy in the folder, named "reference …"
  // so it is never a random photo (also not after it was replaced by another one).
  const ph = state.refPhoto;
  const phBlob = ph?.id && await getFile(ph.id).catch(() => null);
  const refName = ph && (/^reference/i.test(ph.name) ? ph.name : `reference ${ph.name}`);
  const phName = phBlob && ((await mediaFolderName({ name: refName, size: phBlob.size })) || await saveToMediaFolder(phBlob, refName));
  if (names.size || (phName && phName !== ph.name)) {
    change((s) => {
      for (const [o, k] of mediaRefs(s)) if (o[k].type === 'file' && names.has(o[k].id)) o[k] = { type: 'folder', name: names.get(o[k].id) };
      if (phName && s.refPhoto) s.refPhoto.name = phName;
    }, { history });
  }
  if (names.size || phName) refreshMediaFolder(true);
  return names.size;
}

/** Names of the media folder files the project uses (Random: all photos or all videos in the folder). */
async function usedFolderNames() {
  const names = new Set();
  const folder = await listMediaFolder();
  for (const [o, k] of mediaRefs(state)) {
    const m = o[k];
    if (m.type === 'folder' || m.type === 'file') names.add(m.name); // (a missing stored file is used by name from the folder)
    else if (m.type === 'random') folder.filter((n) => (k === 'image' ? IMAGE_EXT : VIDEO_EXT).test(n)).forEach((n) => names.add(n));
  }
  if (state.refPhoto?.name) names.add(state.refPhoto.name);
  return [...names];
}

const sizeText = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

async function exportZip() {
  try {
    const stored = await storedMedia();
    const storedIds = new Set(stored.map((f) => f.id));
    const folderNames = (await usedFolderNames()).filter((n) => !stored.some((f) => f.name === n && storedIds.has(f.id)));
    const check = await checkExport(folderNames);
    const count = check.count + stored.length;
    const bytes = check.bytes + stored.reduce((t, f) => t + f.blob.size, 0);
    let msg = `Export the project with ${count} media file${count === 1 ? '' : 's'} (${sizeText(bytes)}) as a zip?`;
    if (stored.length) msg += `\n\n${stored.length} of them ${stored.length > 1 ? 'are' : 'is'} stored in the browser, and will be moved to the media folder first.`;
    if (check.missing.length) {
      const list = check.missing.slice(0, 6).join(', ') + (check.missing.length > 6 ? `, and ${check.missing.length - 6} more` : '');
      msg += `\n\nNot in the media folder, so not in the zip: ${list}.`;
    }
    if (!confirm(msg)) return;
    if (stored.length) await moveStoredMedia(stored);
    const names = await usedFolderNames();
    let frame = $('#download-frame');
    if (!frame) { frame = el('iframe', { id: 'download-frame', name: 'download-frame', hidden: true }); document.body.append(frame); }
    const form = el('form', { method: 'POST', action: 'export-zip', target: 'download-frame', hidden: true },
      el('input', { type: 'hidden', name: 'project', value: JSON.stringify(state, null, 2) }),
      el('input', { type: 'hidden', name: 'names', value: JSON.stringify(names) }),
      el('input', { type: 'hidden', name: 'filename', value: 'projection-map.zip' }));
    document.body.append(form);
    form.submit();
    form.remove();
    showToast(`Exporting the project and ${names.length} media file${names.length === 1 ? '' : 's'} to your Downloads folder…`);
  } catch (err) {
    alert(`Could not export: ${err.message}`);
  }
}

const exportBtn = $('#export');
exportBtn.onclick = () => {
  if (menuEl && menuForId === 'export') { closeMenu(); return; }
  const r = exportBtn.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, 'export', [
    { label: 'Project Only (.json)', action: downloadJson },
    { label: 'Project with Media (.zip)…', action: exportZip },
  ]);
  exportBtn.classList.add('open');
};

async function importProject(file) {
  try {
    if (/\.zip$/i.test(file.name) || file.type.includes('zip')) {
      showToast(`Importing “${file.name}”…`);
      const r = await importZip(file);
      const project = normalizeProject(JSON.parse(r.project));
      // Media that had to get another name in the folder (a different file with that name was there).
      const renamed = r.renamed || {};
      for (const [o, k] of mediaRefs(project)) if (renamed[o[k].name]) o[k] = { ...o[k], name: renamed[o[k].name] };
      if (project.refPhoto && renamed[project.refPhoto.name]) project.refPhoto.name = renamed[project.refPhoto.name];
      replaceState(project);
      refreshMediaFolder(true);
      const added = r.added.length, had = r.skipped.length;
      showToast(!added && !had ? 'Imported (the zip has no media)'
        : !added ? `Imported. The media folder had all ${had} media file${had === 1 ? '' : 's'} already`
          : `Imported. ${added} media file${added === 1 ? '' : 's'} added to the media folder${had ? `, ${had} ${had === 1 ? 'was' : 'were'} there already` : ''}`);
      return;
    }
    replaceState(normalizeProject(JSON.parse(await file.text())));
  } catch (err) {
    alert(`Could not import: ${err.message}`);
  }
}

// ---------------------------------------------------------------- wiring
$('#add-quad').onclick = addQuad;
$('#add-tri').onclick = addTriangle;
$('#add-circle').onclick = addCircle;
$('#draw-poly').onclick = () => setMode(mode === 'draw' ? 'select' : 'draw');
$('#add-group').onclick = () => {
  const g = makeGroup(`Group ${state.groups.length + 1}`, 'solid', '#ffffff', '#ff2bd6');
  // Just above the selected group (or the group of the selected shape); at the top when nothing is selected.
  const anchor = groupFocused || selShape() ? selGroup() : null;
  change((s) => s.groups.splice(anchor ? s.groups.indexOf(anchor) : 0, 0, g));
  selectGroup(g.id);
};
$('#save-scene').onclick = saveScene;
$('#slide-play').onclick = () => (slideshow ? stopSlideshow() : startSlideshow());
$('#scene-prev').onclick = () => stepScene(-1);
$('#scene-next').onclick = () => stepScene(1);
// Any interaction in Layers or Scenes (not in the Slideshow panel itself) stops the slideshow.
// Folding a panel (its header, not its buttons) and dragging a list's scrollbar don't: they only change the view.
document.addEventListener('pointerdown', (e) => {
  const t = e.target;
  if (!slideshow || !t.closest?.('.panel.left') || t.closest('.slideshow-panel')) return;
  if (t.closest('.foldable > h2') && !t.closest('button')) return;
  if (t.matches('#scene-list, #layer-tree, .panel.left > section')) return; // the list's own box: its scrollbar or empty space
  stopSlideshow();
}, true);
$('#open-output').onclick = openOutput;
$('#calib').onchange = (e) => setView({ calib: e.target.checked });
$('#scene-fade').onchange = (e) => change((s) => { s.sceneFade = +e.target.value; }, { rebuild: false });
$('#test-pattern').onchange = (e) => setView({ testPattern: e.target.checked });
$('#blackout').onchange = (e) => setView({ blackout: e.target.checked });
$('#master').oninput = (e) => change((s) => { s.master = +e.target.value; }, { history: false, rebuild: false });
$('#bpm').onchange = (e) => { setAutoTempo(false); setBpm(+e.target.value); };
$('#tap').onclick = tap;
$('#resync').onclick = resync;
$('#undo').onclick = undo;
$('#redo').onclick = redo;
$('#import-btn').onclick = () => $('#import').click();
$('#import').onchange = (e) => { if (e.target.files[0]) importProject(e.target.files[0]); e.target.value = ''; };
$('#new-project').onclick = () => { if (confirm('Start a new project? (You can undo this.)')) replaceState(defaultProject()); };
// ---- Audio input (microphone or e.g. BlackHole) and automatic tempo
const AUDIO_INPUT_KEY = 'projection-mapper/audio-input';
const beatTracker = new BeatTracker();
let autoTempo = false;

async function startAudio() {
  let deviceId = '';
  try { deviceId = localStorage.getItem(AUDIO_INPUT_KEY) || ''; } catch { /* default */ }
  beatTracker.reset();
  try {
    await mic.start(deviceId, (o, t, hopMs, level, lo) => beatTracker.push(o, t, hopMs, level, lo));
  } catch (err) {
    if (deviceId && err.name === 'OverconstrainedError') { // the chosen device is gone: use the default
      await mic.start('', (o, t, hopMs, level, lo) => beatTracker.push(o, t, hopMs, level, lo));
    } else throw err;
  }
}
function stopAudio() {
  mic.stop();
  channel.send('audio', { energy: null }); // no audio input: React has no effect
  setAutoTempo(false);
}
function updateAudioUi() {
  $('#mic').setAttribute('aria-checked', String(mic.active));
  $('#mic').title = mic.active ? 'Audio input is on: click to turn it off' : 'Turn the audio input on';
  renderPanels(); // the React hint depends on the audio input
}
$('#mic').onclick = async () => {
  if (mic.active) stopAudio();
  else {
    try { await startAudio(); } catch (err) { alert(`Audio input unavailable: ${err.message}`); }
    refreshAudioInputs(); // device names are only available once access is granted
  }
  updateAudioUi();
};

async function refreshAudioInputs() {
  const sel = $('#audio-input');
  let saved = '';
  try { saved = localStorage.getItem(AUDIO_INPUT_KEY) || ''; } catch { /* default */ }
  let inputs = [];
  try { inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'); } catch { /* none */ }
  sel.replaceChildren(
    el('option', { value: '' }, 'Default'),
    ...inputs.map((d, i) => el('option', { value: d.deviceId, selected: d.deviceId === saved }, d.label || `Input ${i + 1}`)),
  );
  if (!inputs.some((d) => d.deviceId === saved)) sel.value = '';
}
$('#audio-input').onchange = async (e) => {
  try { localStorage.setItem(AUDIO_INPUT_KEY, e.target.value); } catch { /* not remembered */ }
  if (mic.active) { // switch while listening
    mic.stop();
    try { await startAudio(); } catch (err) { alert(`Audio input unavailable: ${err.message}`); }
    updateAudioUi();
  }
};
navigator.mediaDevices?.addEventListener?.('devicechange', refreshAudioInputs);
refreshAudioInputs();

// Auto tempo only touches the clock once it has a fix: for LOCK_TICKS checks in a row the beat is
// clear enough (both measures above their threshold, music not fading out) AND steady: the same
// tempo (within 1%) with the beat in the same place (within 6% of a beat). Real music is steady
// even when dense; random sound isn't. A different tempo (next song) needs the same. While the
// beat is unclear the tempo is held.
const MIN_CONFIDENCE = 4;
const MIN_CONTRAST = 7;
const LOCK_TICKS = 6; // × 0.5 s
const auto = { locked: false, candidate: null, count: 0, phaseMiss: 0, since: 0, offset: 0, presses: [] };
// Timing offset (ms) on top of the detected beat: where the beat is heard can differ a little from
// where it is detected (kick shape, the mix), and the projector may show the image late (AirPlay).
// Set by pressing R on the one; the presses of one series (less than 8 s apart) are averaged, a new
// series starts over. Kept across songs (the projector delay is the same for every song), so R only
// fine-tunes; cleared when Auto Tempo is turned off.
const OFFSET_SERIES_GAP = 8000;
// A whole beat earlier or later is the same timing: show and keep the offset within half a beat.
const wrapOffset = (ms, per) => ms - Math.round(ms / per) * per;
const fmtOffset = () => {
  const ms = Math.round(wrapOffset(auto.offset, 60000 / state.tempo.bpm));
  return `${ms >= 0 ? '+' : '−'}${Math.abs(ms)} ms`;
};

function autoResync(t = now()) {
  const per = 60000 / state.tempo.bpm;
  const k = Math.round(beatsAt(state.tempo, t));          // beat (as shown now) nearest the press
  let beatAt = state.tempo.origin - auto.offset + k * per; // where that beat was detected
  const last = auto.presses[auto.presses.length - 1];
  if (!last || t - last.t > OFFSET_SERIES_GAP) auto.presses = [];
  // Count this press against the same detected beat as the series' first press (a whole beat
  // apart is the same timing), so the average makes sense.
  let off = t - beatAt;
  if (auto.presses.length) {
    const m = Math.round((auto.presses[0].off - off) / per);
    off += m * per; beatAt -= m * per;
  }
  auto.presses.push({ t, off });
  if (auto.presses.length > 8) auto.presses.shift();
  const avg = auto.presses.reduce((a, p) => a + p.off, 0) / auto.presses.length;
  auto.offset = wrapOffset(avg, per);
  // That beat becomes the downbeat (beat 0), shifted by the offset.
  change((s) => { s.tempo = { bpm: state.tempo.bpm, origin: beatAt + avg }; }, { history: false, rebuild: false });
  flash($('#resync'));
  setAutoStatus(`Locked · ${fmtOffset()}`, autoInfo.textContent);
}

function setAutoTempo(on) {
  autoTempo = on;
  Object.assign(auto, { locked: false, candidate: null, count: 0, phaseMiss: 0, since: performance.now(), offset: 0, presses: [] });
  $('#auto-tempo').checked = on;
  setAutoStatus(on ? 'Listening…' : '', '');
}
// Details for the status show in a live info box on hover (a title tooltip would vanish
// every time the text updates, twice a second).
const autoInfo = el('div', { class: 'auto-info', hidden: true });
document.body.append(autoInfo);
function placeAutoInfo() {
  // Left of the panel, over the stage, so it covers nothing in the panel (like the BPM field)
  const r = $('#auto-status').getBoundingClientRect(), panel = $('.panel.right').getBoundingClientRect();
  autoInfo.style.right = `${innerWidth - panel.left + 8}px`;
  autoInfo.style.top = `${Math.max(8, Math.min(innerHeight - autoInfo.offsetHeight - 8, r.top + r.height / 2 - autoInfo.offsetHeight / 2))}px`;
}
$('#auto-status').addEventListener('mouseenter', () => {
  if (!autoInfo.textContent) return;
  autoInfo.hidden = false;
  placeAutoInfo(); // after showing it, so its height is known
});
$('#auto-status').addEventListener('mouseleave', () => { autoInfo.hidden = true; });
function setAutoStatus(text, info) {
  const st = $('#auto-status');
  st.textContent = text;
  st.classList.toggle('ok', text.startsWith('Locked'));
  autoInfo.textContent = info;
  if (!info || !text) autoInfo.hidden = true;
}
$('#auto-tempo').onchange = async (e) => {
  if (!e.target.checked) { setAutoTempo(false); return; }
  if (!mic.active) {
    try { await startAudio(); } catch (err) { alert(`Audio input unavailable: ${err.message}`); setAutoTempo(false); return; }
    refreshAudioInputs();
    updateAudioUi();
  }
  setAutoTempo(true);
};

/**
 * Every half second: follow the detected tempo and beat. Once locked, small tempo differences are
 * blended in and the beat is pulled onto the detected one; the beat count stays whole, so the
 * downbeat set with R is kept.
 */
setInterval(() => {
  if (!autoTempo || !mic.active) return;
  const est = beatTracker.estimate();
  const cur = state.tempo.bpm;
  const clear = est && !est.quiet && est.halvesAgree && est.confidence >= MIN_CONFIDENCE && est.contrast >= MIN_CONTRAST;
  const detail = est ? `Detected ${est.bpm.toFixed(1)} BPM · clarity ${est.confidence.toFixed(1)} / ${est.contrast.toFixed(1)} (needs ${MIN_CONFIDENCE} / ${MIN_CONTRAST})${est.quiet ? ' · fading out' : ''}${est.halvesAgree ? '' : ' · beat not steady'}` : 'Not enough sound yet: needs a few seconds of music.';
  const waiting = () => {
    if (auto.locked) setAutoStatus('Holding', `No clear beat: the tempo is held. ${detail}`);
    else if (performance.now() - auto.since < 10000) setAutoStatus('Listening…', detail);
    else setAutoStatus('No Clear Beat', `The tempo is not changed until a clear beat is found. ${detail}`);
  };
  if (!clear) { auto.count = 0; auto.candidate = null; waiting(); return; }
  // Same tempo and beat position as last time? Then it counts towards a fix.
  const prev = auto.candidate;
  let steady = false;
  if (prev) {
    const per = 60000 / est.bpm;
    const shift = Math.abs((((est.beatTime - prev.beatTime) / per) % 1 + 1.5) % 1 - 0.5);
    steady = Math.abs(est.bpm - prev.bpm) / prev.bpm < 0.01 && shift < 0.06;
  }
  auto.count = steady ? auto.count + 1 : 1;
  auto.candidate = { bpm: est.bpm, beatTime: est.beatTime };

  let bpm, snap;
  if (auto.locked && Math.abs(est.bpm - cur) / cur < 0.03) {
    bpm = cur + (est.bpm - cur) * 0.3; snap = 0.5; // follow
  } else if (auto.count >= LOCK_TICKS) {
    bpm = est.bpm; snap = 1; auto.locked = true; auto.phaseMiss = 0; // (new) fix
    auto.presses = []; // a new tempo is usually a new song: R starts a new series (the offset is kept)
  } else { waiting(); return; }
  const tempo = retime(state.tempo, bpm);
  const b = beatsAt(tempo, est.beatTime + auto.offset); // the beat as heard: detected + offset
  const err = b - Math.round(b); // how far the clock is off the detected beat (in beats)
  // While following, a big jump of the detected beat is usually a momentary flip to an off-beat
  // (the bass in house and trance): only accept it when it persists.
  if (snap < 1 && Math.abs(err) > 0.15) {
    if (++auto.phaseMiss >= LOCK_TICKS) { snap = 1; auto.phaseMiss = 0; } else snap = 0;
  } else auto.phaseMiss = 0;
  tempo.origin += err * (60000 / bpm) * snap;
  change((s) => { s.tempo = tempo; }, { history: false, rebuild: false });
  if (document.activeElement !== $('#bpm')) $('#bpm').value = bpm.toFixed(1);
  const off = auto.offset ? ` · ${fmtOffset()}` : '';
  setAutoStatus(`Locked${off}`, `Following the beat of the audio input${off ? `, shifted ${fmtOffset()} (set with R)` : ''}. Press R on the one to set the downbeat; this also fine-tunes the timing, which is kept for the next songs. ${detail}`);
}, 500);

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key;
  if (align) {
    // Aligning the reference photo: Enter = Done, Esc = Cancel; only panning and zoom otherwise.
    if (k === 'Enter') { e.preventDefault(); finishAlign(true); return; }
    if (k === 'Escape') { finishAlign(false); return; }
    const zoomKey = mod && ['=', '+', '-', '_', '0'].includes(k);
    if (k !== ' ' && !zoomKey) return;
  }
  if (k === ' ') {
    e.preventDefault(); // no page scroll / button click: Space is "hold to pan"
    if (!spaceDown) { spaceDown = true; if (!panDrag) overlay.style.cursor = 'grab'; }
    return;
  }
  if (tag === 'BUTTON' && k === 'Enter') return; // let the focused button handle it

  // Zoom: ⌘= / ⌘+ in, ⌘− out, ⌘0 fit (instead of the browser's page zoom)
  if (mod && (k === '=' || k === '+')) { e.preventDefault(); zoomBy(1.5); return; }
  if (mod && (k === '-' || k === '_')) { e.preventDefault(); zoomBy(1 / 1.5); return; }
  if (mod && k === '0') { e.preventDefault(); zoomFit(); return; }
  if (mod && k.toLowerCase() === 'a') { e.preventDefault(); setSelection(frontToBack().map((x) => x.id)); return; }
  if (mod && k.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (menuEl && k === 'Escape') { closeMenu(); return; }
  if (mod && k.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
  // ⌥⌘C / ⌥⌘V: copy / paste properties (e.code, because ⌥ changes e.key on a Mac keyboard)
  if (mod && e.altKey && e.code === 'KeyC') { e.preventDefault(); copyProperties(); return; }
  if (mod && e.altKey && e.code === 'KeyV') { e.preventDefault(); pasteProperties(); return; }
  // ⌥⌘] / ⌥⌘[ (e.code, because ⌥ changes e.key on a Mac keyboard)
  if (mod && e.altKey && e.code === 'BracketRight') { e.preventDefault(); reorderSelection('front'); return; }
  if (mod && e.altKey && e.code === 'BracketLeft') { e.preventDefault(); reorderSelection('back'); return; }
  if (mod) return;

  if (k === 'PageUp' || k === 'PageDown') { e.preventDefault(); stepScene(k === 'PageDown' ? 1 : -1); return; }
  if ((k === 'ArrowLeft' || k === 'ArrowRight') && !selShape() && !e.shiftKey) { e.preventDefault(); stepScene(k === 'ArrowRight' ? 1 : -1); return; }
  if (k.startsWith('Arrow')) {
    if (!selShape()) return;
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    nudge(k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
    return;
  }
  if (k === 'Tab' && selShape()) {
    if (selShapes().length > 1) { e.preventDefault(); return; } // corners are edited one shape at a time
    e.preventDefault();
    const n = selShape().verts.length;
    const vi = view.selectedVertex;
    setView({ selectedVertex: e.shiftKey ? (vi <= 0 ? n - 1 : vi - 1) : (vi + 1) % n });
    return;
  }
  if (k === 'Escape') {
    if (mode === 'draw') setMode('select');
    else if (selShape() && view.selectedVertex >= 0) setView({ selectedVertex: -1 }); // corner editing → the whole shape again
    else select(null);
    return;
  }
  if (k === 'Enter') { if (mode === 'draw') finishPolygon(); else renameSelection(); return; }
  if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); deleteSelection(); return; }
  if (/^[1-9]$/.test(k)) { stopSlideshow(); recallScene(+k - 1); return; }
  switch (k.toLowerCase()) {
    case 'c': setView({ calib: !view.calib }); break;
    case 'g': setView({ testPattern: !view.testPattern }); break;
    case 'b': setView({ blackout: !view.blackout }); break;
    case 't': tap(e); break;
    case 'r': resync(e); break;
    case 'q': addQuad(); break;
    case 'p': setMode(mode === 'draw' ? 'select' : 'draw'); break;
    case 'n': if (!mod) setCanvasPref('names', !canvasPrefs.names); break;
    case 's': if (!mod) setCanvasPref('snap', !canvasPrefs.snap); break;
    default:
  }
});

window.addEventListener('keyup', (e) => {
  if (e.key === ' ') { spaceDown = false; if (!panDrag) overlay.style.cursor = ''; }
});
window.addEventListener('blur', () => { spaceDown = false; });

// ---- Settings menu (editor preferences; remembered per browser)
const PREFS_KEY = 'projection-mapper/canvas-prefs';
function setCanvasPref(key, value) {
  canvasPrefs[key] = value;
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(canvasPrefs)); } catch { /* not persisted */ }
}
const canvasMenuItems = () => [
  { label: 'Show Shape Names', kbd: 'N', checked: canvasPrefs.names, action: () => setCanvasPref('names', !canvasPrefs.names) },
  { label: 'Snap to Corners and Edges', kbd: 'S', checked: canvasPrefs.snap, action: () => setCanvasPref('snap', !canvasPrefs.snap) },
  'sep',
  {
    label: 'Auto-update Scenes', checked: canvasPrefs.autoScenes,
    action: () => {
      // Restore points from an earlier auto-update period would be out of date after manual stores.
      restorePoints.clear();
      visitEdited = null;
      setCanvasPref('autoScenes', !canvasPrefs.autoScenes);
    },
  },
  'sep',
  { label: state.refPhoto ? 'Replace Reference Photo…' : 'Load Reference Photo…', action: pickPhoto },
];
const canvasBtn = $('#canvas-menu');
canvasBtn.onclick = () => {
  if (menuEl && menuForId === 'canvas-menu') { closeMenu(); return; }
  const r = canvasBtn.getBoundingClientRect();
  openMenu(r.left, r.bottom + 4, 'canvas-menu', canvasMenuItems());
  canvasBtn.classList.add('open');
};

$('#zoom-in').onclick = () => zoomBy(1.5);
$('#zoom-out').onclick = () => zoomBy(1 / 1.5);
$('#zoom-label').onclick = zoomFit;
updateZoomLabel();

// ---------------------------------------------------------------- reference photo
// A photo of the projected test pattern, warped into output space and shown behind the
// shapes for tracing (editor only). Loaded from the settings menu or by dropping it on the stage.
const PHOTO_DIM = 0.3;       // effects strength over the photo
let photoBitmap = null;      // decoded photo for state.refPhoto
let photoBitmapId = null;
let photoLoadingId = null;
let align = null;            // alignment mode: { id, name, bitmap, corners, isNew, view }

/** Keep the decoded photo (and its texture) in step with state.refPhoto (also after undo). */
function syncPhoto() {
  const id = state.refPhoto?.id || null;
  if (id === photoBitmapId || id === photoLoadingId) return;
  if (!id) { photoBitmap = null; photoBitmapId = null; renderer?.setPhoto(null); return; }
  photoLoadingId = id;
  const name = state.refPhoto.name;
  // Missing in this browser (e.g. an imported project): use the file with the same name from the media folder.
  const fromFolder = () => (name ? fetch(folderUrl(name)).then((r) => (r.ok ? r.blob() : null)).catch(() => null) : null);
  getFile(id).then((blob) => blob || fromFolder()).then((blob) => (blob ? decodePhoto(blob) : null)).then((bmp) => {
    if (photoLoadingId !== id) return;
    photoLoadingId = null;
    photoBitmap = bmp;
    photoBitmapId = id;
    renderer?.setPhoto(bmp);
  }).catch(() => { photoLoadingId = null; photoBitmapId = id; photoBitmap = null; });
}

function pickPhoto() { $('#photo-file').click(); }
$('#photo-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) loadPhotoFile(file);
});

// Drop a photo on the stage.
stage.addEventListener('dragover', (e) => {
  if (![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
});
stage.addEventListener('drop', (e) => {
  if (align) { e.preventDefault(); return; }
  const file = [...(e.dataTransfer?.files || [])].find((f) => f.type.startsWith('image/'));
  if (!file) return;
  e.preventDefault();
  loadPhotoFile(file);
});

async function loadPhotoFile(file) {
  let bitmap;
  try {
    bitmap = await decodePhoto(file);
  } catch {
    alert(`"${file.name}" can't be read by the browser. Use a JPEG or PNG (iPhone HEIC photos: export or share them as JPEG).`);
    return;
  }
  const id = newId('p');
  try {
    await putFile(id, file);
  } catch (err) {
    alert(`Could not store the photo: ${err.message}`);
    return;
  }
  const found = detectCorners(bitmap);
  startAlign({ id, name: file.name, bitmap, corners: found || [[0, 0], [1, 0], [1, 1], [0, 1]], isNew: true, found: !!found });
}

function startAlign(a) {
  closeMenu();
  setMode('select');
  align = { ...a, view: { zoom, panX, panY } };
  zoom = 1; panX = panY = 0;
  layoutStage();
  updateZoomLabel();
  $('#preview').style.visibility = 'hidden';
  $('#align-text').textContent = a.found === false
    ? 'No test pattern found: drag the four corners onto the corners of the projected image.'
    : 'Check the four corners: each should sit on a corner of the projected test pattern.';
  $('#align-bar').hidden = false;
  setAlignLock(true);
}

/** While aligning, everything except the zoom controls and the alignment bar is dimmed and inert. */
const ALIGN_LOCKED = ['.shape-tools', '.canvas-tools', '.top-actions', '.panel.left', '.panel.right', '#keys-help'];
function setAlignLock(on) {
  document.body.classList.toggle('aligning', on);
  for (const sel of ALIGN_LOCKED) document.querySelectorAll(sel).forEach((n) => { n.inert = on; });
  updateSceneTag(); // hidden while aligning the photo
}

function realignPhoto() {
  const ph = state.refPhoto;
  if (!ph || !photoBitmap || photoBitmapId !== ph.id) return;
  startAlign({ id: ph.id, name: ph.name, bitmap: photoBitmap, corners: structuredClone(ph.corners), isNew: false });
}

function finishAlign(apply) {
  const a = align;
  if (!a) return;
  align = null;
  ({ zoom, panX, panY } = a.view);
  layoutStage();
  updateZoomLabel();
  $('#preview').style.visibility = '';
  $('#align-bar').hidden = true;
  setAlignLock(false);
  if (!apply) { if (a.isNew) a.bitmap.close?.(); return; }
  if (a.isNew) {
    photoBitmap = a.bitmap; // already decoded
    photoBitmapId = a.id;
    renderer?.setPhoto(a.bitmap);
  }
  change((st) => {
    st.refPhoto = a.isNew
      ? { ...PHOTO_DEFAULTS, ...(st.refPhoto ? { opacity: st.refPhoto.opacity, gray: st.refPhoto.gray } : {}), id: a.id, name: a.name, corners: a.corners }
      : { ...st.refPhoto, corners: a.corners };
  });
  photoSelected = true;
  groupFocused = false;
  view.selectedId = null;
  renderPanels();
}
$('#align-done').onclick = () => finishAlign(true);
$('#align-cancel').onclick = () => finishAlign(false);

function removePhoto() {
  if (!state.refPhoto) return;
  change((st) => { st.refPhoto = null; }, { rebuild: false });
  photoSelected = false;
  renderPanels();
}

function selectPhoto() {
  photoSelected = true;
  groupFocused = false;
  view.selectedId = null;
  view.selectedVertex = -1;
  broadcastView();
  renderPanels();
}

const photoMenuItems = () => [
  { label: 'Re-align Corners', action: realignPhoto },
  { label: 'Replace Photo…', action: pickPhoto },
  'sep',
  { label: 'Remove', kbd: '⌫', danger: true, action: removePhoto },
];

const PHOTO_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><circle cx="5.5" cy="6" r="1.3"/><path d="M1.5 11.5l4-3.5 3 2.5 2.5-2 3.5 3"/></svg>';

function photoRow(ph) {
  const icon = el('span', { class: 'folder-icon' });
  icon.innerHTML = PHOTO_ICON;
  return el('div', {
    class: `tree-row group-row photo-row${photoSelected ? ' selected' : ''}${ph.hidden ? ' is-hidden' : ''}`,
    'data-photo-id': 'photo',
    title: `${ph.name} · tracing reference, not projected`,
    onclick: () => { if (!photoSelected) selectPhoto(); },
    oncontextmenu: rowContextMenu('photo', selectPhoto, photoMenuItems),
  },
  el('span', { class: 'twisty-space' }),
  icon,
  el('span', { class: 'name' }, 'Reference Photo'),
  moreButton('photo', selectPhoto, photoMenuItems),
  eyeButton(ph, 'photo'),
  );
}

function renderPhotoEditor(box) {
  const ph = state.refPhoto;
  const opacity = el('div', { class: 'scrub-row' }, pctField('Opacity', ph.opacity, (v) => { ph.opacity = v; }, 0.1, 'How visible the photo is behind the shapes (editor only).'));
  const gray = el('input', { type: 'checkbox', checked: ph.gray });
  gray.addEventListener('change', () => change(() => { ph.gray = gray.checked; }));
  box.replaceChildren(
    el('div', { class: 'muted small photo-name' }, ph.name),
    opacity,
    el('label', { class: 'check' }, gray, ' Grayscale'),
    el('div', { class: 'muted small' }, `Shown in the editor only, never projected. Effects are dimmed while the photo is visible.`),
    el('div', { class: 'row-actions' },
      el('button', { onclick: realignPhoto }, 'Re-align Corners'),
      el('button', { onclick: pickPhoto }, 'Replace…')),
    el('div', { class: 'row-actions' }, el('button', { class: 'danger', onclick: removePhoto }, 'Remove Photo')),
  );
  box.querySelectorAll('input[type="range"]').forEach(syncRange);
}

// Alignment view: the photo itself, with the four output corners as handles.
let alignDrag = -1;
overlay.addEventListener('pointerdown', (e) => {
  if (!align || panDrag || e.button !== 0) return;
  e.stopImmediatePropagation();
  const [sx, sy] = evtStage(e);
  let best = -1, bestD = 16;
  align.corners.forEach((c, i) => {
    const [px, py] = toPx(c);
    const d = Math.hypot(px - sx, py - sy);
    if (d < bestD) { bestD = d; best = i; }
  });
  alignDrag = best;
  if (best >= 0) overlay.setPointerCapture(e.pointerId);
}, true);
overlay.addEventListener('pointermove', (e) => {
  if (!align) return;
  mouseNorm = evtNorm(e);
  if (alignDrag < 0) {
    if (!panDrag) {
      const [sx, sy] = evtStage(e);
      const near = align.corners.some((c) => { const [px, py] = toPx(c); return Math.hypot(px - sx, py - sy) < 16; });
      overlay.style.cursor = spaceDown ? 'grab' : near ? 'move' : 'default';
    }
    return;
  }
  const p = evtNorm(e);
  align.corners[alignDrag] = [clamp(p[0], -0.25, 1.25), clamp(p[1], -0.25, 1.25)];
});
overlay.addEventListener('pointerup', () => { alignDrag = -1; });

function drawAlignOverlay() {
  const W = overlay.width, H = overlay.height;
  const dpr = W / (stageRect().width || 1);
  const o = outRect();
  const X = (x) => (o.x + x * o.w) * dpr, Y = (y) => (o.y + y * o.h) * dpr;
  ctx.clearRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(align.bitmap, X(0), Y(0), o.w * dpr, o.h * dpr);
  // The output's outline as it will be mapped
  ctx.beginPath();
  align.corners.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
  ctx.closePath();
  ctx.lineWidth = 1.5 * dpr;
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
  ctx.setLineDash([6 * dpr, 4 * dpr]);
  ctx.stroke();
  ctx.setLineDash([]);
  const labels = ['Top left', 'Top right', 'Bottom right', 'Bottom left'];
  ctx.font = `600 ${11 * dpr}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  align.corners.forEach(([x, y], i) => {
    const cx = X(x), cy = Y(y);
    ctx.beginPath();
    ctx.arc(cx, cy, 9 * dpr, 0, Math.PI * 2);
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = '#38bdf8';
    ctx.stroke();
    ctx.beginPath(); // crosshair for precise placement
    ctx.moveTo(cx - 5 * dpr, cy); ctx.lineTo(cx + 5 * dpr, cy);
    ctx.moveTo(cx, cy - 5 * dpr); ctx.lineTo(cx, cy + 5 * dpr);
    ctx.lineWidth = 1 * dpr;
    ctx.stroke();
    const left = i === 0 || i === 3, top = i < 2;
    ctx.textAlign = left ? 'left' : 'right';
    const tx = cx + (left ? 14 : -14) * dpr, ty = cy + (top ? 18 : -18) * dpr;
    const tw = ctx.measureText(labels[i]).width;
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(left ? tx - 4 * dpr : tx - tw - 4 * dpr, ty - 9 * dpr, tw + 8 * dpr, 18 * dpr);
    ctx.fillStyle = '#e0f2fe';
    ctx.fillText(labels[i], tx, ty);
  });
}

// ---------------------------------------------------------------- frame loop
function drawOverlay() {
  if (align) { drawAlignOverlay(); return; }
  const W = overlay.width, H = overlay.height;
  const dpr = W / (stageRect().width || 1);
  const o = outRect();
  const X = (x) => (o.x + x * o.w) * dpr; // normalized output → overlay canvas px
  const Y = (y) => (o.y + y * o.h) * dpr;
  ctx.clearRect(0, 0, W, H);
  // Output area border
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = dpr;
  ctx.strokeRect(X(0) - dpr / 2, Y(0) - dpr / 2, o.w * dpr + dpr, o.h * dpr + dpr);
  // Test pattern, as on the projector (scaled to the preview)
  if (view.testPattern) {
    drawTestPattern(ctx, { x: X(0), y: Y(0), w: o.w * dpr, h: o.h * dpr }, dpr * Math.max(0.5, zoom * 0.5),
      `${outputSize.w} × ${outputSize.h}`);
    ctx.font = `${11 * dpr}px system-ui, sans-serif`; // restore overlay text settings
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }
  ctx.lineJoin = 'round';
  ctx.font = `${11 * dpr}px system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const path = (verts) => {
    ctx.beginPath();
    verts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    ctx.closePath();
  };

  // Back to front, selected last so its handles are on top. A hidden but
  // selected shape is still outlined (dashed) so it can be found and edited.
  const visible = frontToBack();
  const list = visible.slice().reverse();
  const selected = selShape();
  const selSet = new Set(selShapes());
  const single = selSet.size === 1;
  for (const s of selSet) { const i = list.indexOf(s); if (i >= 0) list.splice(i, 1); list.push(s); }
  if (selected && !list.includes(selected)) list.push(selected);
  for (const s of list) {
    const sel = selSet.has(s);
    const hidden = !visible.includes(s);
    if (s.ellipse && sel && single) { // the corners that shape the ellipse, faintly
      path(s.verts);
      ctx.lineWidth = dpr;
      ctx.strokeStyle = 'rgba(255, 210, 31, 0.35)';
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    path(outlineOf(s));
    ctx.lineWidth = (sel ? 2 : 1) * dpr;
    ctx.strokeStyle = sel ? '#ffd21f' : 'rgba(255,255,255,0.45)';
    ctx.setLineDash(hidden ? [6 * dpr, 4 * dpr] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    const [cx, cy] = centroid(s.verts);
    ctx.fillStyle = sel ? '#ffd21f' : 'rgba(255,255,255,0.55)';
    if (canvasPrefs.names) ctx.fillText(s.name, X(cx), Y(cy));
    if (sel && single) {
      s.verts.forEach(([x, y], i) => {
        const r = (i === view.selectedVertex ? 6 : 4.5) * dpr;
        ctx.fillStyle = i === view.selectedVertex ? '#ffd21f' : '#111';
        ctx.strokeStyle = '#ffd21f';
        ctx.lineWidth = 1.5 * dpr;
        ctx.beginPath();
        ctx.rect(X(x) - r, Y(y) - r, r * 2, r * 2);
        ctx.fill();
        ctx.stroke();
      });
    }
  }

  if (mode === 'draw' && drawPts.length) {
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    drawPts.forEach(([x, y], i) => (i ? ctx.lineTo(X(x), Y(y)) : ctx.moveTo(X(x), Y(y))));
    if (mouseNorm) {
      ctx.setLineDash([5 * dpr, 4 * dpr]);
      ctx.lineTo(X(mouseNorm[0]), Y(mouseNorm[1]));
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#4ade80';
    drawPts.forEach(([x, y], i) => {
      ctx.beginPath();
      ctx.arc(X(x), Y(y), (i === 0 ? 6 : 3.5) * dpr, 0, Math.PI * 2);
      ctx.fill();
    });
  }
  // Transform box (scale corners + rotate handle)
  const targets = drag?.kind === 'vertex' || drag?.kind === 'band' ? [] : transformTargets();
  const box = transformBox(targets);
  if (box) {
    ctx.save();
    ctx.scale(dpr, dpr);
    if (drag?.kind === 'rotate') { // show the box turning with the shapes
      const cx = (drag.box.inner.x0 + drag.box.inner.x1) / 2, cy = (drag.box.inner.y0 + drag.box.inner.y1) / 2;
      ctx.translate(cx, cy); ctx.rotate(drag.angle); ctx.translate(-cx, -cy);
      Object.assign(box, { x0: drag.box.x0, y0: drag.box.y0, x1: drag.box.x1, y1: drag.box.y1, rot: drag.box.rot });
    }
    ctx.strokeStyle = 'rgba(255, 210, 31, 0.75)';
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    ctx.beginPath();
    ctx.moveTo(box.rot[0], box.y0); ctx.lineTo(box.rot[0], box.rot[1] + 6);
    ctx.stroke();
    ctx.fillStyle = '#16181d';
    ctx.strokeStyle = '#ffd21f';
    ctx.lineWidth = 1.5;
    for (const [x, y] of boxCorners(box)) { ctx.fillRect(x - 4, y - 4, 8, 8); ctx.strokeRect(x - 4, y - 4, 8, 8); }
    ctx.beginPath();
    ctx.arc(box.rot[0], box.rot[1], 6, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }
  if (drag?.kind === 'band') {
    const [ax, ay] = toPx(drag.start), [bx, by] = toPx(drag.cur);
    ctx.fillStyle = 'rgba(255, 210, 31, 0.07)';
    ctx.strokeStyle = 'rgba(255, 210, 31, 0.7)';
    ctx.lineWidth = dpr;
    ctx.setLineDash([4 * dpr, 3 * dpr]);
    ctx.fillRect(Math.min(ax, bx) * dpr, Math.min(ay, by) * dpr, Math.abs(bx - ax) * dpr, Math.abs(by - ay) * dpr);
    ctx.strokeRect(Math.min(ax, bx) * dpr, Math.min(ay, by) * dpr, Math.abs(bx - ax) * dpr, Math.abs(by - ay) * dpr);
    ctx.setLineDash([]);
  }
  if (snapMark) {
    ctx.beginPath();
    ctx.arc(X(snapMark[0]), Y(snapMark[1]), 7 * dpr, 0, Math.PI * 2);
    ctx.strokeStyle = '#fb923c';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }
}

const beatDots = [...document.querySelectorAll('#beat-dots i')]; // beats 1–4 of the bar
const foldDots = []; // the same four dots in the folded Tempo & Audio header (filled in below)
// Level meters: 16-segment LED strips with a peak-hold segment. Collapsible (remembered per browser).
const SEGMENTS = 16, PEAK_HOLD = 300, PEAK_FALL = 40; // ms
const metersBox = $('#meters-box');
const meters = AUDIO_BANDS.map((b) => {
  const row = document.querySelector(`#meters [data-band="${b.id}"]`);
  return { id: b.id, fill: row.querySelector('i'), peakEl: row.querySelector('b'), lit: -1, peak: 0, held: 0, peakAt: 0, shownPeak: -1 };
});
try { metersBox.open = localStorage.getItem('projection-mapper/meters-open') !== '0'; } catch { metersBox.open = true; }
metersBox.addEventListener('toggle', () => {
  try { localStorage.setItem('projection-mapper/meters-open', metersBox.open ? '1' : '0'); } catch { /* ignore */ }
});
function updateMeters(levels) {
  if (!metersBox.open) return;
  const t = performance.now();
  for (const m of meters) {
    const lit = Math.round((levels?.[m.id] ?? 0) * SEGMENTS);
    if (lit !== m.lit) { m.lit = lit; m.fill.style.clipPath = `inset(0 ${100 - (lit / SEGMENTS) * 100}% 0 0)`; }
    // Peak: jumps up with the level, stays PEAK_HOLD ms, then falls one segment per PEAK_FALL ms.
    if (lit >= m.peak) { m.peak = lit; m.peakAt = t; m.held = lit; }
    else if (t - m.peakAt > PEAK_HOLD) m.peak = Math.max(lit, m.held - Math.floor((t - m.peakAt - PEAK_HOLD) / PEAK_FALL));
    if (m.peak !== m.shownPeak) {
      m.shownPeak = m.peak;
      m.peakEl.style.display = m.peak > 0 ? 'block' : 'none';
      m.peakEl.style.left = `${((m.peak - 1) / SEGMENTS) * 100}%`;
    }
  }
}
let lastBeat = -1;
let frameCount = 0;

function frame() {
  const beats = beatsAt(state.tempo);
  const levels = mic.update(); // { bass, mid, high } or null
  if (levels) channel.send('audio', { energy: levels });

  media.sync(state);
  syncPhoto();
  const ph = state.refPhoto;
  const showPhoto = !!(ph && !ph.hidden && photoBitmap && photoBitmapId === ph.id);
  if (!align) {
    renderer?.render(state, { beats, audio: levels }, {
      ...view, calib: false, blackout: false,
      photo: showPhoto ? { H: squareToQuad(ph.corners), opacity: ph.opacity, gray: ph.gray } : null,
      dim: showPhoto ? PHOTO_DIM : 1,
    }, media, outRect());
  }
  updateMediaStatus();
  if (++frameCount % 10 === 0) checkSceneDirty();
  tickSlideshow();
  drawOverlay();
  placeSceneTag();
  placeSlideshowTag();

  // One dot per beat of the bar: the current one flashes on the beat, then fades out quickly; the downbeat (white) also swells.
  const beat = Math.floor(beats);
  const bi = ((beat % 4) + 4) % 4;
  const cur = beatDots[bi];
  if (beat !== lastBeat) {
    lastBeat = beat;
    for (const d of [...beatDots, ...foldDots]) d.style.opacity = d.style.transform = '';
  }
  // Full brightness for the first 60 ms (so the hit reads as instant), then a quick fade, the same at every tempo.
  const ms = (beats - beat) * 60000 / state.tempo.bpm;
  const env = ms < 60 ? 1 : Math.exp(-(ms - 60) / 110);
  cur.style.opacity = (0.2 + 0.8 * env).toFixed(2);
  if (cur === beatDots[0]) cur.style.transform = `scale(${(1 + 0.6 * env).toFixed(2)})`;
  // R: dot 1 flashes at the press itself, so you see it right away (with Auto Tempo the one moves to the
  // nearest detected beat, which may have just passed or still be coming).
  const sincePress = now() - downbeatPress;
  if (sincePress < 600) {
    const penv = sincePress < 60 ? 1 : Math.exp(-(sincePress - 60) / 110);
    const d0 = beatDots[0];
    const o = Math.max(cur === d0 ? 0.2 + 0.8 * env : 0.2, 0.2 + 0.8 * penv);
    d0.style.opacity = o.toFixed(2);
    d0.style.transform = `scale(${(1 + 0.6 * ((o - 0.2) / 0.8)).toFixed(2)})`;
    if (foldDots[0]?.offsetParent) { foldDots[0].style.opacity = d0.style.opacity; foldDots[0].style.transform = d0.style.transform; }
  }
  const fcur = foldDots[bi];
  if (fcur && fcur.offsetParent) { fcur.style.opacity = cur.style.opacity; fcur.style.transform = cur.style.transform; }
  if (frameCount % 6 === 0) updateFoldSummaries();
  updateMeters(levels);
  requestAnimationFrame(frame);
}

// Keys help: remember whether it is open.
const keysHelp = $('#keys-help');
try { keysHelp.open = localStorage.getItem('projection-mapper/keys-open') === '1'; } catch { /* ignore */ }
keysHelp.addEventListener('toggle', () => {
  try { localStorage.setItem('projection-mapper/keys-open', keysHelp.open ? '1' : '0'); } catch { /* ignore */ }
});

layoutStage();
renderPanels();
refreshCameras().then(renderGroupEditor);
navigator.mediaDevices?.addEventListener?.('devicechange', () => refreshCameras().then(renderGroupEditor));
// Media still stored in the browser (older projects, or picked while the folder couldn't be written)
// move to the media folder; then the stored files nothing refers to any more are dropped.
(async () => {
  try {
    const n = await moveStoredMedia(await storedMedia(), { history: false });
    if (n) showToast(`Moved ${n} media file${n > 1 ? 's' : ''} stored in the browser to the media folder`);
  } catch (err) {
    showToast(`Media stored in the browser could not be moved to the media folder (${err.message})`);
  }
  await cleanupFiles(state).catch(() => {});
})();
broadcastState();
broadcastView();
requestAnimationFrame(frame);

// Foldable panels: clicking a header (not a control in it) folds the panel down to its header.
// Remembered per browser. A folded header hides its buttons (+ Scene) and shows a summary instead.
const FOLD_KEY = 'projection-mapper/folded-panels';
const FOLDABLE = ['scenes', 'slideshow-panel', 'tempo-panel', 'output-panel'];
let foldedPanels;
try { foldedPanels = new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch { foldedPanels = new Set(); }
function setFolded(section, folded) {
  const name = FOLDABLE.find((c) => section.classList.contains(c));
  section.classList.toggle('folded', folded);
  section.querySelector(':scope > h2').title = folded ? 'Click to open' : 'Click to fold away';
  if (folded) foldedPanels.add(name); else foldedPanels.delete(name);
  try { localStorage.setItem(FOLD_KEY, JSON.stringify([...foldedPanels])); } catch { /* not remembered */ }
}
for (const name of FOLDABLE) {
  const section = document.querySelector(`section.${name}`);
  section.classList.add('foldable');
  setFolded(section, foldedPanels.has(name));
  section.querySelector(':scope > h2').addEventListener('click', (e) => {
    if (e.target.closest('button, input, select, label, a')) return;
    setFolded(section, !section.classList.contains('folded'));
  });
}

// What a folded panel still shows in its header, so nothing important is hidden.
const foldSummary = {};
for (const name of FOLDABLE) {
  const h2 = document.querySelector(`section.${name} > h2`);
  foldSummary[name] = el('span', { class: 'fold-summary' });
  h2.insertBefore(foldSummary[name], h2.querySelector(':scope > button')); // before + Scene
}
{
  const dots = $('#beat-dots').cloneNode(true);
  dots.removeAttribute('id');
  foldDots.push(...dots.querySelectorAll('i'));
  foldSummary['tempo-panel'].before(dots);
  dots.classList.add('fold-dots');
}
function setSummary(name, text, cls = '') {
  const s = foldSummary[name];
  if (s.textContent !== text) s.textContent = text;
  if (s.dataset.cls !== cls) { s.dataset.cls = cls; s.className = `fold-summary ${cls}`.trim(); }
}
function updateFoldSummaries() {
  if (!foldedPanels.size) return;
  const sc = activeScene();
  setSummary('scenes', sc ? sc.name + (activeSceneDirty ? ' (changed)' : '') : '');
  // Seconds padded with figure spaces to the longest value of this show, so the right-aligned text doesn't jiggle.
  const secs = slideshow ? String(Math.max(0, Math.ceil((slideshow.due - now()) / 1000))) : '';
  const width = String(Math.ceil(state.slideTime + (state.sceneFade ?? 1))).length;
  setSummary('slideshow-panel', slideshow ? `▶ Next in ${secs.padStart(width, '\u2007')} s` : '', slideshow ? 'ok' : '');
  setSummary('tempo-panel', `${state.tempo.bpm.toFixed(1)} BPM${autoTempo ? (auto.locked ? ' · Auto' : ' · Auto (listening)') : ''}`);
  const out = !outputConnected ? 'Preview only' : outputFullscreen ? `${outputSize.w}×${outputSize.h}` : 'Not fullscreen';
  const flags = [view.blackout && 'Blackout', view.testPattern && 'Test Pattern', view.calib && 'Calibration'].filter(Boolean);
  setSummary('output-panel', [out, ...flags].join(' · '), !outputConnected ? '' : outputFullscreen ? 'ok' : 'warn'); // green when on the projector, orange when fullscreen was lost
}
