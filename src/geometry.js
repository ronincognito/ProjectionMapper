// Geometry helpers. All shape coordinates are normalized output space:
// x 0..1 left→right, y 0..1 top→bottom.

/** Homography mapping the unit square (0,0),(1,0),(1,1),(0,1) onto quad q (TL,TR,BR,BL).
 *  Returns a row-major 3x3 matrix [a,b,c,d,e,f,g,h,1]. (Heckbert's method) */
export function squareToQuad(q) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = q;
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
  const den = dx1 * dy2 - dx2 * dy1;
  let g = 0, h = 0;
  if (Math.abs(den) > 1e-12) {
    g = (sx * dy2 - dx2 * sy) / den;
    h = (dx1 * sy - sx * dy1) / den;
  }
  return [
    x1 - x0 + g * x1, x3 - x0 + h * x3, x0,
    y1 - y0 + g * y1, y3 - y0 + h * y3, y0,
    g, h, 1,
  ];
}

export function invert3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const D = -(b * i - c * h), E = a * i - c * g, F = -(a * h - b * g);
  const G = b * f - c * e, H = -(a * f - c * d), I = a * e - b * d;
  return [A / det, D / det, G / det, B / det, E / det, H / det, C / det, F / det, I / det];
}

export function bbox(verts) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of verts) {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/** Matrix mapping output position → shape UV (0..1). Quads get a true
 *  perspective mapping; other polygons map their bounding box. Row-major. */
export function shapeInvH(verts) {
  if (verts.length === 4) {
    const inv = invert3(squareToQuad(verts));
    if (inv) return inv;
  }
  const { minX, minY, maxX, maxY } = bbox(verts);
  const w = Math.max(maxX - minX, 1e-6), h = Math.max(maxY - minY, 1e-6);
  return [1 / w, 0, -minX / w, 0, 1 / h, -minY / h, 0, 0, 1];
}

export function pointInPolygon([px, py], verts) {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const [xi, yi] = verts[i], [xj, yj] = verts[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Closest point on segment ab to p, plus distance. Points as [x,y]. */
export function closestOnSegment(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const len2 = abx * abx + aby * aby || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / len2));
  const q = [a[0] + abx * t, a[1] + aby * t];
  return { point: q, t, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

export function centroid(verts) {
  let x = 0, y = 0;
  for (const v of verts) { x += v[0]; y += v[1]; }
  return [x / verts.length, y / verts.length];
}

/** Points along the ellipse inside a 4-corner shape (TL, TR, BR, BL), starting at the top and running
 *  the way the corners do. Through the corners' perspective mapping, so it matches what is drawn. */
export function ellipseOutline(verts, n = 64) {
  const [a, b, c, d, e, f, g, h, i] = squareToQuad(verts);
  return Array.from({ length: n }, (_, k) => {
    const t = (k / n) * Math.PI * 2 - Math.PI / 2;
    const u = 0.5 + 0.5 * Math.cos(t), v = 0.5 + 0.5 * Math.sin(t);
    const z = g * u + h * v + i;
    return [(a * u + b * v + c) / z, (d * u + e * v + f) / z];
  });
}

/** Corners (TL, TR, BR, BL) of the ellipse that best fits a polygon: same area, center and
 *  orientation (from the polygon's area moments, in pixels W × H so the proportions are true). */
export function ellipseCorners(verts, W, H) {
  const P = verts.map(([x, y]) => [x * W, y * H]);
  let A = 0, cx = 0, cy = 0, xx = 0, yy = 0, xy = 0;
  P.forEach(([x0, y0], k) => {
    const [x1, y1] = P[(k + 1) % P.length];
    const cr = x0 * y1 - x1 * y0;
    A += cr / 2;
    cx += (x0 + x1) * cr; cy += (y0 + y1) * cr;
    xx += (x0 * x0 + x0 * x1 + x1 * x1) * cr;
    yy += (y0 * y0 + y0 * y1 + y1 * y1) * cr;
    xy += (x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * cr;
  });
  if (Math.abs(A) < 1e-9) return verts.slice(0, 4);
  cx /= 6 * A; cy /= 6 * A;
  const sxx = xx / 12 / A - cx * cx, syy = yy / 12 / A - cy * cy, sxy = xy / 24 / A - cx * cy;
  // Principal axes; for an ellipse with half-axes r1, r2 the variances are r1²/4 and r2²/4.
  let th = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const tr = (sxx + syy) / 2, df = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
  let r1 = 2 * Math.sqrt(Math.max(tr + df, 0)), r2 = 2 * Math.sqrt(Math.max(tr - df, 0));
  if (Math.abs(th) > Math.PI / 4) { th -= Math.sign(th) * Math.PI / 2; [r1, r2] = [r2, r1]; } // keep "top left" at the top left
  const ux = Math.cos(th), uy = Math.sin(th), vx = -uy, vy = ux; // v: u turned 90° clockwise on screen
  const at = (s, t) => [(cx + s * r1 * ux + t * r2 * vx) / W, (cy + s * r1 * uy + t * r2 * vy) / H];
  return [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)];
}
