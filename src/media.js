// Video and photo sources for groups, shared by the editor and the output window.
//
//   group.media = { type: 'file',   id, name }        → video file stored in IndexedDB
//               | { type: 'camera', deviceId, label } → live camera / capture device
//   group.image = { type: 'file',   id, name }        → image file stored in IndexedDB (Photo effect)
//   either one  = { type: 'folder', name }            → file in the app's media/ folder, read from the local server
//
// A stored file that is missing in this browser (e.g. after importing a project) is looked up by its
// name in the media/ folder, so it doesn't have to be chosen again.
//
// Both windows run their own MediaManager. Video files live in IndexedDB
// (same origin, so the output window can read what the editor stored, and
// they survive reloads). Cameras are opened by device id in each window.
import { now } from './clock.js';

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
/** What a group shows from the media manager: its video, or its image for the Photo effect. */
const sourceOf = (g) => (g.effect === 'video' ? [mediaKey(g.media), g.media] : g.effect === 'photo' ? [imageKey(g.image), g.image] : [null]);

export class MediaManager {
  constructor() {
    this.entries = new Map(); // key → { video, stream, url, status }
    this.photoCache = new Map(); // key → closed photo entry, oldest first (see PHOTO_CACHE)
    this.onchange = null;
    // Keep videos in the DOM (invisible) so the browser never throttles decoding.
    this.holder = document.createElement('div');
    this.holder.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden';
    document.body.append(this.holder);
  }

  /** Open sources used by video groups; close the ones no longer used. */
  sync(project) {
    const needed = new Map();
    // Also keep the outgoing scene's videos while a crossfade runs.
    const f = project.fade;
    const fading = f && now() < f.start + f.dur;
    const looks = [...project.groups, ...(fading ? Object.values(f.from?.groups || {}) : [])];
    for (const g of looks) {
      // A hidden group's video is closed so it doesn't take decoding time; it restarts when shown.
      // (Photos stay loaded: they cost nothing per frame.)
      if (g.hidden && g.effect === 'video') continue;
      const [k, m] = sourceOf(g);
      if (k) needed.set(k, m);
    }
    for (const [k, m] of needed) if (!this.entries.has(k)) this.open(k, m);
    for (const k of [...this.entries.keys()]) if (!needed.has(k)) this.close(k);
  }

  /** What to draw for a video or photo group: { el, w, h, still } once it is ready, else null. */
  source(g) {
    const [k] = sourceOf(g);
    const e = k && this.entries.get(k);
    if (!e) return null;
    if (e.image) return { el: e.image, w: e.image.width, h: e.image.height, still: true };
    if (!e.video) return null; // photo still loading (or failed)
    return e.video.readyState >= 2 && e.video.videoWidth ? { el: e.video, w: e.video.videoWidth, h: e.video.videoHeight, still: false } : null;
  }

  /** Status line for the Properties panel of a video or photo group. */
  groupStatus(g) {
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

  async open(key, m) {
    if (key.startsWith('img:')) { this.openImage(key, m); return; }
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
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
      await video.play();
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
