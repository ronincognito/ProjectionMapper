// Video and photo sources for groups, shared by the editor and the output window.
//
//   group.media = { type: 'file',   id, name }        → video file stored in IndexedDB
//               | { type: 'camera', deviceId, label } → live camera / capture device
//   group.image = { type: 'file',   id, name }        → image file stored in IndexedDB (Photo effect)
//   either one  = { type: 'folder', name }            → file in the app's media/ folder, read from the local server
//                                                       (picked files are copied there by serve.py; 'file' is for older projects
//                                                       and for when the folder can't be written)
//   group.image / group.media = { type: 'random' }    → a random photo / video from the media/ folder (never the
//                                                       reference photo): a new one at each scene start and every `randomEvery` bars
//
// A stored file that is missing in this browser (e.g. after importing a project) is looked up by its
// name in the media/ folder, so it doesn't have to be chosen again.
//
// Both windows run their own MediaManager. Video files live in IndexedDB
// (same origin, so the output window can read what the editor stored, and
// they survive reloads). Cameras are opened by device id in each window.
import { now, beatsAt } from './clock.js';

const DB_NAME = 'projection-mapper-media';
const STORE = 'files';
let dbPromise = null;

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const putFile = (id, file) => tx('readwrite', (s) => s.put(file, id));
export const getFile = (id) => tx('readonly', (s) => s.get(id));
export const deleteFile = (id) => tx('readwrite', (s) => s.delete(id));
export const listFileIds = () => tx('readonly', (s) => s.getAllKeys());

/** Remove stored files that no group or scene refers to any more. */
export async function cleanupFiles(project) {
  const used = new Set();
  const note = (m) => { if (m?.type === 'file') used.add(m.id); };
  project.groups.forEach((g) => { note(g.media); note(g.image); });
  if (project.refPhoto?.id) used.add(project.refPhoto.id);
  project.scenes.forEach((sc) => Object.values(sc.groups || {}).forEach((l) => { note(l.media); note(l.image); }));
  for (const id of await listFileIds()) if (!used.has(id)) await deleteFile(id);
}

// ---- The media/ folder next to index.html (served by the local server; one flat list of files)
export const MEDIA_DIR = 'media/';
export const VIDEO_EXT = /\.(mp4|m4v|mov|webm|ogv|mkv)$/i;
export const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
export const folderUrl = (name) => MEDIA_DIR + encodeURIComponent(name);

/** File names in the media/ folder (read from the server's folder listing), or [] if there is none. */
export async function listMediaFolder() {
  try {
    const r = await fetch(MEDIA_DIR, { cache: 'no-store' });
    if (!r.ok) return [];
    const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
    return [...doc.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))
      .filter((h) => !h.includes('/') && !h.startsWith('.') && !h.startsWith('?')) // files only, no subfolders
      .map((h) => decodeURIComponent(h))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
  } catch { return []; }
}

/** The media/ folder's name for a picked file when that folder holds the same file (same name and size,
 *  or a numbered copy like "clip (2).mp4" made when the name was taken), else null.
 *  The browser doesn't say where a picked file came from, so name + size is the test. */
export async function mediaFolderName(file) {
  const want = file.name.normalize('NFC'); // macOS may hand out names in either Unicode form
  const dot = want.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [want.slice(0, dot), want.slice(dot)] : [want, ''];
  const isCopy = (n) => n === want || (n.startsWith(`${stem} (`) && n.endsWith(`)${ext}`) && /^\d+$/.test(n.slice(stem.length + 2, n.length - ext.length - 1)));
  for (const name of (await listMediaFolder()).filter((n) => isCopy(n.normalize('NFC')))) {
    try {
      const r = await fetch(folderUrl(name), { method: 'HEAD', cache: 'no-store' });
      if (r.ok && Number(r.headers.get('Content-Length')) === file.size) return name;
    } catch { /* try the next */ }
  }
  return null;
}

// ---- Writing to the media/ folder (done by serve.py, for the app's own page only)
const SERVER_HEADERS = { 'X-Projection-Mapper': '1' };
async function serverCall(url, init) {
  let r;
  try { r = await fetch(url, { ...init, headers: { ...SERVER_HEADERS, ...init.headers } }); } catch { throw new Error('the local server is not running'); }
  // An older serve.py (or python's plain http.server) doesn't know these requests.
  if (r.status === 501 || r.status === 405 || (r.status === 404 && !(r.headers.get('Content-Type') || '').includes('json'))) {
    throw new Error('the local server is out of date: stop it and start run.sh again');
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `server error ${r.status}`);
  return data;
}

/** Save a file into the media/ folder; resolves to the name it got there (a new name like
 *  "clip (2).mp4" when the name is taken: a file in the folder is never overwritten). */
export async function saveToMediaFolder(blob, name) {
  return (await serverCall(folderUrl(name), { method: 'PUT', body: blob })).name;
}

/** { count, bytes, missing } for media/ folder files to put in a zip export. */
export const checkExport = (names) => serverCall('export-check', { method: 'POST', body: JSON.stringify(names) });

/** Unpack a project zip: its media go into the media/ folder. Resolves to { project (JSON text), added, skipped, renamed }. */
export const importZip = (file) => serverCall('import-zip', { method: 'POST', body: file });

/** A stored file's contents, else the file with the same name from the media/ folder. */
async function fileOrFolder(m, kind) {
  if (m.type === 'file') {
    const blob = await getFile(m.id);
    if (blob) return { blob };
  }
  const r = await fetch(folderUrl(m.name), { method: 'HEAD' }).catch(() => null);
  if (r?.ok) return { url: folderUrl(m.name), folder: true };
  throw new Error(m.type === 'folder'
    ? `“${m.name}” is no longer in the media folder`
    : `${kind} file not found in this browser or in the media folder — choose it again`);
}

export async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices.filter((d) => d.kind === 'videoinput');
}

/** Ask for camera permission once so device labels become visible. */
export async function requestCameraAccess() {
  const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  s.getTracks().forEach((t) => t.stop());
}

const mediaKey = (m) => (!m ? null : m.type === 'file' ? `file:${m.id}` : m.type === 'camera' ? `cam:${m.deviceId}`
  : m.type === 'folder' ? `dir:${m.name}` : null);
const imageKey = (m) => (m?.type === 'file' || m?.type === 'folder' ? `img:${mediaKey(m)}` : null);
const MAX_IMAGE = 2048; // longest side of a photo texture: plenty for a 1080p projector; bigger makes scene changes stutter
const PHOTO_CACHE = 8;  // recently closed photos kept decoded, so going back to a scene shows them at once

// Photos are decoded and shrunk in a worker: on the main thread a large JPEG freezes the animation for up to half a second.
let photoWorker = null, photoJobs = new Map(), photoJobId = 0;
function decodePhoto(blob) {
  if (!photoWorker) {
    try {
      photoWorker = new Worker(new URL('./photo-worker.js', import.meta.url));
      photoWorker.onmessage = ({ data }) => {
        const job = photoJobs.get(data.id);
        photoJobs.delete(data.id);
        if (data.error) job?.reject(new Error(data.error)); else job?.resolve(data);
      };
    } catch { photoWorker = false; } // no workers: decode here instead
  }
  if (!photoWorker) return decodeHere(blob);
  const id = ++photoJobId;
  return new Promise((resolve, reject) => {
    photoJobs.set(id, { resolve, reject });
    photoWorker.postMessage({ id, blob, max: MAX_IMAGE });
  });
}
async function decodeHere(blob) {
  let bmp = await createImageBitmap(blob);
  const size = `${bmp.width}×${bmp.height}`;
  const scale = MAX_IMAGE / Math.max(bmp.width, bmp.height);
  if (scale < 1) {
    const small = await createImageBitmap(bmp, { resizeWidth: Math.round(bmp.width * scale), resizeHeight: Math.round(bmp.height * scale), resizeQuality: 'high' });
    bmp.close();
    bmp = small;
  }
  return { image: bmp, size };
}
// ---- Random photo: the same pick in the editor and the output window, from the project alone
// (group id + scene start + the beat), so nothing about the pick has to be sent between windows.
const RANDOM_FADE = 1; // beats: crossfade from one random photo to the next
const isRandom = (g) => (g.effect === 'photo' ? g.image : g.effect === 'video' ? g.media : null)?.type === 'random';
function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function shuffled(list, seed) { // the same order for the same seed
  const a = [...list];
  let x = seed || 1;
  for (let i = a.length - 1; i > 0; i--) {
    x = (x ^ (x << 13)) >>> 0; x = (x ^ (x >>> 17)) >>> 0; x = (x ^ (x << 5)) >>> 0;
    const j = x % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const inFolder = (name) => ({ type: 'folder', name });
/** Key + descriptor of a folder file as the group's kind of source (photo or video). */
const folderSource = (g, name) => (g.effect === 'photo' ? [imageKey(inFolder(name)), inFolder(name)] : [mediaKey(inFolder(name)), inFolder(name)]);

/** What a group shows from the media manager: its video, or its image for the Photo effect. */
const sourceOf = (g) => (g.effect === 'video' ? [mediaKey(g.media), g.media] : g.effect === 'photo' ? [imageKey(g.image), g.image] : [null]);

export class MediaManager {
  constructor() {
    this.entries = new Map(); // key → { video, stream, url, status }
    this.photoCache = new Map(); // key → closed photo entry, oldest first (see PHOTO_CACHE)
    this.photos = [];            // image files in the media folder, for Random
    this.videos = [];            // video files in the media folder, for Random
    this.project = null;         // last project seen by sync(), for the status text
    const loadList = async () => {
      const files = await listMediaFolder();
      this.photos = files.filter((n) => IMAGE_EXT.test(n));
      this.videos = files.filter((n) => VIDEO_EXT.test(n));
      this.onchange?.();
    };
    loadList();
    setInterval(loadList, 15000); // pick up photos added to the folder
    this.onchange = null;
    // Keep videos in the DOM (invisible) so the browser never throttles decoding.
    this.holder = document.createElement('div');
    this.holder.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden';
    document.body.append(this.holder);
  }

  /** Open sources used by video groups; close the ones no longer used. */
  /**
   * Random photo / video: which folder file a group shows now (cur), the one it is fading from (prev, while k < 1)
   * and the next one (loaded ahead). Null when the folder has none.
   */
  randomPick(project, g, t = now()) {
    // Never the reference photo: by its name, and any file named "reference…" (the stored name can be outdated).
    const list = g.effect === 'video' ? this.videos
      : this.photos.filter((n) => n !== project.refPhoto?.name && !/^reference/i.test(n));
    if (!list.length) return null;
    const start = project.sceneStart ?? 0;
    const order = shuffled(list, hashStr(`${g.id}|${start}`));
    const at = (i) => order[((i % order.length) + order.length) % order.length];
    const bars = +g.randomEvery || 0;
    let c = 0, k = 1;
    if (bars > 0 && project.tempo) {
      const period = bars * 4; // beats; changes fall on the bar lines (beat 1 = the downbeat set with R)
      const b = beatsAt(project.tempo, t);
      c = Math.max(0, Math.floor(b / period) - Math.floor(beatsAt(project.tempo, start) / period));
      if (c > 0) k = Math.min(1, (b - Math.floor(b / period) * period) / RANDOM_FADE);
    }
    return { cur: at(c), prev: c > 0 && k < 1 ? at(c - 1) : null, next: bars > 0 && order.length > 1 ? at(c + 1) : null, k, count: list.length };
  }

  /** The outgoing look during a scene crossfade, with its own scene start (so its random photos don't jump). */
  static fadeLooks(project) {
    const f = project.fade;
    if (!f || now() >= f.start + f.dur) return [];
    const from = { ...project, sceneStart: f.from?.sceneStart ?? project.sceneStart };
    return Object.entries(f.from?.groups || {}).map(([id, look]) => [{ ...look, id }, from]);
  }

  sync(project) {
    this.project = project;
    const needed = new Map();
    const play = new Set(), ahead = new Set(); // random videos: shown now / only loaded ahead (paused)
    const looks = [...project.groups.map((g) => [g, project]), ...MediaManager.fadeLooks(project)];
    for (const [g, p] of looks) {
      if (isRandom(g)) {
        if (g.hidden) continue;
        const pick = this.randomPick(p, g);
        for (const name of [pick?.cur, pick?.prev, pick?.next]) {
          if (!name) continue;
          const [k, m] = folderSource(g, name);
          needed.set(k, m);
          (name === pick.next && name !== pick.cur && name !== pick.prev ? ahead : play).add(k);
        }
        continue;
      }
      // A hidden group's video is closed so it doesn't take decoding time; it restarts when shown.
      // (Photos stay loaded: they cost nothing per frame.)
      if (g.hidden && g.effect === 'video') continue;
      const [k, m] = sourceOf(g);
      if (k) needed.set(k, m);
    }
    for (const [k, m] of needed) if (!this.entries.has(k)) this.open(k, m, { paused: ahead.has(k) && !play.has(k) });
    for (const k of [...this.entries.keys()]) if (!needed.has(k)) this.close(k);
    // A random video loaded ahead waits paused on its first frame, and starts when its turn comes.
    for (const k of play) {
      const v = this.entries.get(k)?.video;
      if (v?.paused && this.entries.get(k).status === 'playing') v.play().catch(() => {});
    }
  }

  /** What to draw for a video or photo group: { el, w, h, still } once it is ready, else null. */
  source(g, project = this.project) {
    if (isRandom(g)) return this.randomSource(g, project);
    const [k] = sourceOf(g);
    const e = k && this.entries.get(k);
    if (!e) return null;
    if (e.image) return { el: e.image, w: e.image.width, h: e.image.height, still: true };
    if (!e.video) return null; // photo still loading (or failed)
    return e.video.readyState >= 2 && e.video.videoWidth ? { el: e.video, w: e.video.videoWidth, h: e.video.videoHeight, still: false } : null;
  }

  /** Status line for the Properties panel of a video or photo group. */
  /** Random photo: the current photo, plus the previous one and how far the crossfade is (k). */
  randomSource(g, project) {
    const pick = project && this.randomPick(project, g);
    if (!pick) return null;
    const ready = (name) => {
      const e = name && this.entries.get(folderSource(g, name)[0]);
      if (e?.image) return { el: e.image, w: e.image.width, h: e.image.height, still: true };
      const v = e?.video;
      return v && v.readyState >= 2 && v.videoWidth ? { el: v, w: v.videoWidth, h: v.videoHeight, still: false } : null;
    };
    const cur = ready(pick.cur), prev = ready(pick.prev);
    if (!cur) return prev; // the new one isn't ready yet: keep showing the previous one
    return prev && pick.k < 1 ? { ...cur, prev, k: pick.k } : cur;
  }

  groupStatus(g) {
    if (isRandom(g)) {
      const what = g.effect === 'video' ? 'videos' : 'photos';
      if (g.hidden && g.effect === 'video') return 'Not playing while the group is hidden';
      const pick = this.project && this.randomPick(this.project, g);
      if (!pick) return `No ${what} in the media folder`;
      const e = this.entries.get(folderSource(g, pick.cur)[0]);
      const ok = e?.image || (e?.video?.readyState >= 2);
      return `Random from ${pick.count} ${what} · ${ok ? `now: ${pick.cur}` : `loading ${pick.cur}…`}`;
    }
    if (g.effect !== 'photo') {
      if (g.hidden && g.media && !this.entries.has(mediaKey(g.media))) return 'Not playing while the group is hidden';
      return this.status(g.media);
    }
    if (!g.image) return 'No image selected';
    const e = this.entries.get(imageKey(g.image));
    if (!e) return '';
    return e.image ? `Loaded · ${e.size}${e.folder && g.image.type === 'file' ? ' · from the media folder' : ''}` : e.status;
  }

  /** The playing <video> for a media descriptor, or null if not ready. */
  video(media) {
    const e = this.entries.get(mediaKey(media));
    return e && e.video.readyState >= 2 && e.video.videoWidth ? e.video : null;
  }

  status(media) {
    if (!media) return 'No source selected';
    const e = this.entries.get(mediaKey(media));
    if (!e) return '';
    if (e.status === 'playing' && e.video.videoWidth) return `Playing · ${e.video.videoWidth}×${e.video.videoHeight}${e.folder && media.type === 'file' ? ' · from the media folder' : ''}`;
    return e.status;
  }

  async open(key, m, { paused = false } = {}) {
    if (key.startsWith('img:')) { this.openImage(key, m); return; }
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = !paused;
    video.preload = 'auto';
    this.holder.append(video);
    const entry = { video, status: 'Loading…' };
    this.entries.set(key, entry);
    try {
      if (m.type === 'file' || m.type === 'folder') {
        const f = await fileOrFolder(m, 'video');
        entry.folder = !!f.folder;
        if (f.blob) { entry.url = URL.createObjectURL(f.blob); video.src = entry.url; }
        else video.src = f.url; // played straight from the media folder (no copy in the browser)
      } else {
        entry.stream = await navigator.mediaDevices.getUserMedia({
          video: { deviceId: { exact: m.deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        video.srcObject = entry.stream;
      }
      if (this.entries.get(key) !== entry) { this.dispose(entry); return; } // closed while loading
      if (!paused) await video.play(); // (loaded ahead: sync() starts it when its turn comes)
      entry.status = 'playing';
    } catch (err) {
      entry.status = `Error: ${err.message}`;
    }
    this.onchange?.();
  }

  async openImage(key, m) {
    const cached = this.photoCache.get(key);
    if (cached) { this.photoCache.delete(key); this.entries.set(key, cached); this.onchange?.(); return; }
    const entry = { status: 'Loading…', image: null };
    this.entries.set(key, entry);
    try {
      const f = await fileOrFolder(m, 'image');
      entry.folder = !!f.folder;
      const blob = f.blob ?? await (await fetch(f.url)).blob();
      const { image, size } = await decodePhoto(blob); // upright (EXIF) and at most MAX_IMAGE
      entry.size = size;
      if (this.entries.get(key) !== entry) { image.close(); return; } // closed while loading
      entry.image = image;
      entry.status = 'loaded';
    } catch (err) {
      entry.status = `Error: ${err.message}`;
    }
    this.onchange?.();
  }

  close(key) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    if (e.image) { // keep it decoded for a while: scenes often come back
      this.photoCache.set(key, e);
      for (const [k, old] of this.photoCache) {
        if (this.photoCache.size <= PHOTO_CACHE) break;
        this.photoCache.delete(k);
        this.dispose(old);
      }
      return;
    }
    this.dispose(e);
  }

  dispose(e) {
    if (!e.video) { e.image?.close(); return; } // photo
    e.video.pause();
    e.stream?.getTracks().forEach((t) => t.stop());
    if (e.url) URL.revokeObjectURL(e.url);
    e.video.removeAttribute('src');
    e.video.srcObject = null;
    e.video.remove();
  }
}
