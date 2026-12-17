// Video sources for groups, shared by the editor and the output window.
//
//   group.media = { type: 'file',   id, name }        → video file stored in IndexedDB
//               | { type: 'camera', deviceId, label } → live camera / capture device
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
  project.groups.forEach((g) => note(g.media));
  if (project.refPhoto?.id) used.add(project.refPhoto.id);
  project.scenes.forEach((sc) => Object.values(sc.groups || {}).forEach((l) => note(l.media)));
  for (const id of await listFileIds()) if (!used.has(id)) await deleteFile(id);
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

const mediaKey = (m) => (!m ? null : m.type === 'file' ? `file:${m.id}` : m.type === 'camera' ? `cam:${m.deviceId}` : null);

export class MediaManager {
  constructor() {
    this.entries = new Map(); // key → { video, stream, url, status }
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
      const k = g.effect === 'video' ? mediaKey(g.media) : null;
      if (k) needed.set(k, g.media);
    }
    for (const [k, m] of needed) if (!this.entries.has(k)) this.open(k, m);
    for (const k of [...this.entries.keys()]) if (!needed.has(k)) this.close(k);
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
    if (e.status === 'playing' && e.video.videoWidth) return `Playing · ${e.video.videoWidth}×${e.video.videoHeight}`;
    return e.status;
  }

  async open(key, m) {
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    video.autoplay = true;
    this.holder.append(video);
    const entry = { video, status: 'Loading…' };
    this.entries.set(key, entry);
    try {
      if (m.type === 'file') {
        const blob = await getFile(m.id);
        if (!blob) throw new Error('video file not found in this browser — choose it again');
        entry.url = URL.createObjectURL(blob);
        video.src = entry.url;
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

  close(key) {
    const e = this.entries.get(key);
    if (!e) return;
    this.entries.delete(key);
    this.dispose(e);
  }

  dispose(e) {
    e.video.pause();
    e.stream?.getTracks().forEach((t) => t.stop());
    if (e.url) URL.revokeObjectURL(e.url);
    e.video.removeAttribute('src');
    e.video.srcObject = null;
    e.video.remove();
  }
}
