// Test pattern for setting up the projector: a full-output grid with a center
// cross, a circle (looks oval when the aspect ratio or keystone is off), corner
// markers and the output resolution. Drawn with Canvas 2D on top of the content.

/**
 * @param ctx   2D context
 * @param r     output area on that canvas, in canvas px {x, y, w, h}
 * @param px    size of one screen pixel in canvas px (line widths, text)
 * @param label text shown under the center, e.g. "1920 × 1080"
 */
export function drawTestPattern(ctx, r, px, label) {
  const { x, y, w, h } = r;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  // Square cells: 8 rows, as many columns as fit (centered).
  const cell = h / 8;
  const cols = Math.floor(w / cell / 2) * 2;
  const x0 = x + (w - cols * cell) / 2;
  const line = (ax, ay, bx, by) => { ctx.moveTo(ax, ay); ctx.lineTo(bx, by); };

  ctx.lineWidth = px;
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  ctx.beginPath();
  for (let i = 0; i <= cols; i++) line(x0 + i * cell, y, x0 + i * cell, y + h);
  for (let j = 0; j <= 8; j++) line(x, y + j * cell, x + w, y + j * cell);
  ctx.stroke();

  // Center cross and circle
  const cx = x + w / 2, cy = y + h / 2;
  ctx.lineWidth = 2 * px;
  ctx.strokeStyle = '#fff';
  ctx.beginPath();
  line(cx - cell, cy, cx + cell, cy);
  line(cx, cy - cell, cx, cy + cell);
  ctx.moveTo(cx + h * 0.375, cy);
  ctx.arc(cx, cy, h * 0.375, 0, Math.PI * 2);
  ctx.stroke();

  // Border and corner markers
  const m = 3 * px, len = cell * 0.6;
  ctx.lineWidth = 3 * px;
  ctx.strokeStyle = '#ffd21f';
  ctx.strokeRect(x + m / 2, y + m / 2, w - m, h - m);
  ctx.lineWidth = 6 * px;
  ctx.beginPath();
  for (const [sx, sy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const ex = sx ? x + w - m : x + m, ey = sy ? y + h - m : y + m;
    const dx = sx ? -1 : 1, dy = sy ? -1 : 1;
    line(ex, ey, ex + dx * len, ey);
    line(ex, ey, ex, ey + dy * len);
  }
  ctx.stroke();

  // Resolution label
  if (label) {
    const fs = Math.max(12 * px, cell * 0.22);
    ctx.font = `600 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ty = cy + cell * 0.5;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(cx - tw / 2 - fs * 0.4, ty - fs * 0.7, tw + fs * 0.8, fs * 1.4);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, cx, ty);
  }
  ctx.restore();
}
