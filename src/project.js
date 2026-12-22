// Project model, defaults and persistence.
import { now } from './clock.js';
import { EFFECTS } from './shaders.js';

const STORAGE_KEY = 'projection-mapper/project/v1';

export const SPEEDS = [0.25, 0.5, 1, 2, 4];
export const LOOK_KEYS = ['effect', 'colorA', 'colorB', 'speed', 'intensity', 'audio', 'border', 'hidden', 'media', 'fit', 'span', 'videoFx', 'fxDepth', 'tail', 'blend', 'opacity', 'audioBand', 'direction', 'image', 'randomEvery', 'angle', 'rings'];

export const newId = (prefix) => prefix + Math.random().toString(36).slice(2, 9);

const GROUP_DEFAULTS = {
  name: 'Group', effect: 'pulse', colorA: '#00e5ff', colorB: '#ff2bd6',
  speed: 1, intensity: 1, audio: 0, border: 6, hidden: false,
  audioBand: 'off', // 'off' or the frequency band the group follows, see AUDIO_BANDS in audio.js
  blend: 'normal', // how the group combines with the layers below it, see BLEND_MODES in shaders.js
  opacity: 1,       // 0..1: lets the layers below show through
  media: null,   // video source, see media.js
  image: null,   // photo effect: { type: 'file', id, name } (IndexedDB) | { type: 'folder', name } | { type: 'random' }
  randomEvery: 8, // random photo / video: a new one every N bars (0 = only at scene start)
  fit: 'cover',  // stretch | cover | contain
  span: 'shape', // shape: video per shape (perspective) | group: one video across the group
  videoFx: 'none', // beat effect on top of video: none | pulse | strobe
  fxDepth: 0.8,    // 0..1, how dark the video gets between flashes
  tail: 0.35,      // edge tracer: tail length, fraction of the shape's outline
  angle: 135,      // stripes, gradient, rainbow: where they move to, in degrees as seen on the output (0 up, 90 right, as in CSS)
  rings: 'out',     // rings: out (grow from the center) | in (close in from the edge)
  direction: 'cw', // edge tracer: cw | ccw, as seen on the wall (whatever order the corners were drawn in)
};

export function makeGroup(name, effect = 'pulse', colorA = '#00e5ff', colorB = '#ff2bd6') {
  return { ...GROUP_DEFAULTS, id: newId('g'), name, effect, colorA, colorB };
}

/** A shape: a polygon of `verts`, or with `ellipse` the ellipse inside its 4 corners
 *  (TL, TR, BR, BL; moving one corner gives the ellipse perspective, like a circle on an angled wall). */
export function makeShape(verts, group, name, { ellipse = false } = {}) {
  return { id: newId('s'), name, group, verts: verts.map((v) => [v[0], v[1]]), ...(ellipse ? { ellipse: true } : {}) };
}

export function quadAt(cx, cy, w, h) {
  return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
}

export function defaultProject() {
  const edges = makeGroup('Edges', 'tracer', '#00e5ff', '#ff2bd6');
  const faces = makeGroup('Faces', 'pulse', '#ff2bd6', '#00e5ff');
  // Through normalizeProject, so a new project gets every default (crossfade, slideshow duration, …).
  return normalizeProject({
    version: 1,
    master: 1,
    tempo: { bpm: 120, origin: now() },
    groups: [edges, faces],
    shapes: [
      makeShape(quadAt(0.3, 0.5, 0.25, 0.4), edges.id, 'Shape 1'),
      makeShape(quadAt(0.7, 0.5, 0.25, 0.4), faces.id, 'Shape 2'),
    ],
    scenes: [],
  });
}

/**
 * Scene crossfade in progress? `project.fade` = { from: {groups, shapes}, start, dur } is set when a
 * scene is recalled; `from` holds the look before the recall. Returns the outgoing project and
 * how much of it still shows (1 → 0), or null when no fade is running.
 */
export function fadeFrom(project, t) {
  const f = project.fade;
  if (!f || !(f.dur > 0) || t >= f.start + f.dur || t < f.start - 100) return null;
  const k = Math.min(Math.max((t - f.start) / f.dur, 0), 1);
  const alpha = 1 - k * k * (3 - 2 * k); // smooth in and out
  return {
    alpha,
    project: {
      ...project,
      groups: project.groups.map((g) => ({ ...g, ...(f.from.groups?.[g.id] || {}) })),
      shapes: project.shapes.map((s) => ({ ...s, ...(f.from.shapes?.[s.id] || {}) })),
    },
  };
}

/**
 * Reference photo for tracing (editor only). The image itself is stored in IndexedDB under `id`;
 * `corners` are the positions of the output's corners (TL, TR, BR, BL) in the photo, 0..1.
 */
export const PHOTO_DEFAULTS = { opacity: 0.7, gray: true, hidden: false };
function normalizeRefPhoto(r) {
  if (!r || typeof r !== 'object' || !r.id) return null;
  const ok = Array.isArray(r.corners) && r.corners.length === 4 && r.corners.every((c) => Array.isArray(c) && c.length === 2);
  return {
    ...PHOTO_DEFAULTS,
    ...r,
    corners: ok ? r.corners.map(([x, y]) => [+x, +y]) : [[0, 0], [1, 0], [1, 1], [0, 1]],
  };
}

/** Fill in missing fields so older/imported files keep working. */
export function normalizeProject(p) {
  if (!p || typeof p !== 'object') throw new Error('Not a project file');
  const out = {
    version: 1,
    master: typeof p.master === 'number' ? p.master : 1,
    tempo: p.tempo && p.tempo.bpm ? { bpm: +p.tempo.bpm, origin: +p.tempo.origin || now() } : { bpm: 120, origin: now() },
    groups: (Array.isArray(p.groups) ? p.groups : []).map((g) => ({ ...GROUP_DEFAULTS, ...g, audioBand: g.audioBand ?? (g.audio > 0 ? 'bass' : 'off'), id: g.id || newId('g') })),
    shapes: [],
    scenes: Array.isArray(p.scenes) ? p.scenes : [],
    activeScene: null,
    sceneStart: +p.sceneStart || 0, // when the current scene was recalled (ms): seeds the random photos
    sceneFade: typeof p.sceneFade === 'number' ? p.sceneFade : 1, // crossfade time (s) when recalling a scene
    slideTime: typeof p.slideTime === 'number' ? Math.min(300, Math.max(4, p.slideTime)) : 10, // slideshow: seconds per scene
  };
  if (out.scenes.some((sc) => sc.id === p.activeScene)) out.activeScene = p.activeScene;
  if (!out.groups.length) out.groups.push(makeGroup('Group 1'));
  const validEffects = new Set(EFFECTS.map((e) => e.id));
  out.groups.forEach((g) => { if (!validEffects.has(g.effect)) g.effect = 'solid'; });
  const groupIds = new Set(out.groups.map((g) => g.id));
  out.shapes = (Array.isArray(p.shapes) ? p.shapes : [])
    .filter((s) => Array.isArray(s.verts) && s.verts.length >= 3)
    .map((s, i) => ({
      id: s.id || newId('s'),
      name: s.name || `Shape ${i + 1}`,
      group: groupIds.has(s.group) ? s.group : out.groups[0].id,
      hidden: !!s.hidden,
      verts: s.verts.map((v) => [+v[0], +v[1]]),
      ...(s.ellipse && s.verts.length === 4 ? { ellipse: true } : {}),
    }));
  out.refPhoto = normalizeRefPhoto(p.refPhoto);
  // Scenes saved before shape visibility was part of a scene: at that time visibility
  // was the same in every scene, so the shapes' current visibility is what they meant.
  // Before React To had 'Off', a group (or a scene's look of it) at Amount 0% didn't react: that is Off now.
  const reactOff = (look) => {
    if (!('audio' in look)) return;
    if (!(look.audio > 0)) look.audioBand = 'off';
    else if (!look.audioBand) look.audioBand = 'bass'; // saved before React To existed
  };
  out.groups.forEach(reactOff);
  out.scenes.forEach((sc) => Object.values(sc.groups || {}).forEach(reactOff));
  // Scenes saved before Direction existed: their stripes moved down-right (the default), not with whatever angle is current.
  out.scenes.forEach((sc) => Object.values(sc.groups || {}).forEach((look) => { if (look.effect && !('angle' in look)) look.angle = GROUP_DEFAULTS.angle; if (look.effect && !('rings' in look)) look.rings = GROUP_DEFAULTS.rings; }));
  out.scenes.forEach((sc) => {
    if (!sc.shapes) sc.shapes = Object.fromEntries(out.shapes.map((sh) => [sh.id, { hidden: sh.hidden }]));
  });
  return out;
}

export function loadProject() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeProject(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveProject(p) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(p)); } catch { /* storage full/blocked */ }
}
