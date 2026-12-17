// Reference photo helpers: decoding, and finding the projected test pattern in the photo.

const MAX_SIZE = 4096; // larger photos are scaled down (texture size, memory)

/** Decode an image file/blob into an ImageBitmap (scaled down if very large). Throws if unreadable. */
export async function decodePhoto(blob) {
  const full = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIZE / Math.max(full.width, full.height));
  if (scale === 1) return full;
  const w = Math.round(full.width * scale), h = Math.round(full.height * scale);
  full.close();
  return createImageBitmap(blob, { imageOrientation: 'from-image', resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
}

/**
 * Find the corners of the projected test pattern's border in a photo.
 * Color-independent (cameras shift the projected yellow a lot): the border is found as four
 * long, straight, thin lines that are brighter than their surroundings.
 *   1. Mark pixels clearly brighter than their neighbourhood (thin bright lines).
 *   2. Find long straight lines among them (Hough transform).
 *   3. Try the outermost lines per side; keep the largest quad whose four edges are covered
 *      by bright pixels along at least half their length.
 * Returns [TL, TR, BR, BL] in photo coordinates (0..1), or null if no clear border was found.
 */
export function detectCorners(bitmap) {
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
  const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  c.drawImage(bitmap, 0, 0, w, h);
  const cand = brightLines(c.getImageData(0, 0, w, h).data, w, h);
  const { peaks, cx, cy } = houghPeaks(cand, w, h);
  const best = pickQuad(cand, w, h, peaks, cx, cy);
  return best ? best.map(([x, y]) => [x / w, y / h]) : null;
}

/** 1 where a pixel is bright and clearly brighter than the mean of its 15×15 neighbourhood. */
function brightLines(d, w, h) {
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const W1 = w + 1;
  const I = new Float64Array(W1 * (h + 1)); // integral image
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += L[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; }
  }
  const R = 7, cand = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
      const mean = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
      const v = L[y * w + x];
      if (v > 140 && v - mean > 22) cand[y * w + x] = 1;
    }
  }
  return cand;
}

/** Hough transform: local maxima as lines x·cos(a) + y·sin(a) = rho (coordinates centered). */
function houghPeaks(cand, w, h) {
  const NT = 360, cx = w / 2, cy = h / 2, D = Math.ceil(Math.hypot(w, h) / 2), NR = 2 * D + 1;
  const cs = new Float32Array(NT), sn = new Float32Array(NT);
  for (let t = 0; t < NT; t++) { const a = (t / NT) * Math.PI; cs[t] = Math.cos(a); sn[t] = Math.sin(a); }
  const acc = new Uint32Array(NT * NR);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!cand[y * w + x]) continue;
    const X = x - cx, Y = y - cy;
    for (let t = 0; t < NT; t++) acc[t * NR + Math.round(X * cs[t] + Y * sn[t]) + D]++;
  }
  const peaks = [];
  for (let t = 0; t < NT; t++) for (let r = 0; r < NR; r++) {
    const v = acc[t * NR + r];
    if (v < 60) continue;
    let max = true;
    for (let dt = -4; dt <= 4 && max; dt++) {
      const wrap = t + dt < 0 || t + dt >= NT; // θ ± 180° is the same line with −ρ
      const tt = (t + dt + NT) % NT, rr = wrap ? 2 * D - r : r;
      for (let dr = -6; dr <= 6; dr++) {
        const r2 = rr + dr;
        if (r2 < 0 || r2 >= NR || (dt === 0 && dr === 0)) continue;
        if (acc[tt * NR + r2] > v) { max = false; break; }
      }
    }
    if (max) peaks.push({ rho: r - D, v, a: (t / NT) * Math.PI });
  }
  return { peaks, cx, cy };
}

function pickQuad(cand, w, h, peaks, cx, cy) {
  const deg = Math.PI / 180;
  const horiz = peaks.filter((p) => Math.abs(p.a - 90 * deg) < 30 * deg && p.v > w * 0.2);
  const vert = peaks.filter((p) => (p.a < 30 * deg || p.a > 150 * deg) && p.v > h * 0.2);
  const yAt = (p) => p.rho / Math.sin(p.a), xAt = (p) => p.rho / Math.cos(p.a);
  const outer = (list, key, dir) => [...list].sort((a, b) => dir * (key(a) - key(b))).slice(0, 4);
  const tops = outer(horiz, yAt, 1), bottoms = outer(horiz, yAt, -1);
  const lefts = outer(vert, xAt, 1), rights = outer(vert, xAt, -1);
  const meet = (p, q) => {
    const c1 = Math.cos(p.a), s1 = Math.sin(p.a), c2 = Math.cos(q.a), s2 = Math.sin(q.a);
    const det = c1 * s2 - s1 * c2;
    if (Math.abs(det) < 1e-6) return null;
    return [(p.rho * s2 - q.rho * s1) / det + cx, (c1 * q.rho - c2 * p.rho) / det + cy];
  };
  const support = (a, b) => { // share of the edge covered by bright pixels (±3 px)
    const N = 80;
    let ok = 0;
    for (let k = 1; k < N; k++) {
      const X = Math.round(a[0] + ((b[0] - a[0]) * k) / N), Y = Math.round(a[1] + ((b[1] - a[1]) * k) / N);
      let hit = false;
      for (let dy = -3; dy <= 3 && !hit; dy++) for (let dx = -3; dx <= 3 && !hit; dx++) {
        const xx = X + dx, yy = Y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && cand[yy * w + xx]) hit = true;
      }
      if (hit) ok++;
    }
    return ok / (N - 1);
  };
  let best = null, bestArea = 0;
  for (const T of tops) for (const B of bottoms) for (const Lf of lefts) for (const Rt of rights) {
    if (T === B || Lf === Rt || yAt(T) >= yAt(B) || xAt(Lf) >= xAt(Rt)) continue;
    const q = [meet(T, Lf), meet(T, Rt), meet(B, Rt), meet(B, Lf)];
    if (q.some((p) => !p || p[0] < -0.02 * w || p[1] < -0.02 * h || p[0] > 1.02 * w || p[1] > 1.02 * h)) continue;
    let area = 0;
    q.forEach((p, i) => { const r = q[(i + 1) % 4]; area += p[0] * r[1] - r[0] * p[1]; });
    area = Math.abs(area) / 2;
    if (area < 0.05 * w * h || area <= bestArea) continue;
    if (q.every((p, i) => support(p, q[(i + 1) % 4]) >= 0.5)) { best = q; bestArea = area; }
  }
  return best;
}
