// WebGL2 renderer shared by the editor preview and the output window.
import { VERT, FRAG, EFFECTS, MAX_VERTS, BLEND_MODES } from './shaders.js';
import { shapeInvH, bbox, invert3 } from './geometry.js';
import { now } from './clock.js';
import { fadeFrom } from './project.js';

const BLEND_INDEX = Object.fromEntries(BLEND_MODES.map((m, i) => [m.id, i]));

// Reference photo (editor only): the photo warped into output space, behind the shapes.
// uH maps output coordinates (0..1) to photo coordinates (0..1).
const PHOTO_VERT = `#version 300 es
in vec2 aPos;
uniform vec4 uView;
out vec2 vUv;
void main() { vUv = aPos; gl_Position = vec4(aPos * uView.xy + uView.zw, 0.0, 1.0); }`;
const PHOTO_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uPhoto;
uniform mat3 uH;
uniform float uOpacity;
uniform bool uGray;
out vec4 outColor;
void main() {
  vec3 p = uH * vec3(vUv, 1.0);
  vec2 q = p.xy / p.z;
  if (p.z <= 0.0 || q.x < 0.0 || q.y < 0.0 || q.x > 1.0 || q.y > 1.0) discard;
  vec3 c = texture(uPhoto, q).rgb;
  if (uGray) c = vec3(dot(c, vec3(0.299, 0.587, 0.114)));
  outColor = vec4(c * uOpacity, 1.0);
}`;

// Crossfade: the outgoing scene, drawn to a texture, on top of the new one with alpha 1 → 0.
const COMPOSITE_VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos; gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0); }`;
const COMPOSITE_FRAG = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
uniform float uAlpha;
out vec4 outColor;
void main() { outColor = texture(uTex, vUv) * uAlpha; }`;

/** Approximate width/height of a shape in pixels (quads: average opposite edges). */
/** Stripes, gradient and rainbow: the uv → phase vector that makes stripes move toward `angle` (degrees, 0 = up, 90 = right, as in CSS)
 *  on the output, whatever the shape's proportions or corner order. invH maps output → uv (row-major);
 *  its inverse's slope at the shape's centre says where the uv axes point in output pixels. */
function stripeWave(invH, angle, W, H) {
  const m = invert3(invH);
  if (!m) return [4, 4];
  const at = (u, v) => { const z = m[6] * u + m[7] * v + m[8]; return [(m[0] * u + m[1] * v + m[2]) / z * W, (m[3] * u + m[4] * v + m[5]) / z * H]; };
  const c = at(0.5, 0.5), x = at(0.51, 0.5), y = at(0.5, 0.51);
  const ex = [(x[0] - c[0]) / 0.01, (x[1] - c[1]) / 0.01], ey = [(y[0] - c[0]) / 0.01, (y[1] - c[1]) / 0.01]; // px per uv unit
  const a = (angle * Math.PI) / 180, d = [Math.sin(a), -Math.cos(a)]; // output y points down
  const period = Math.sqrt(Math.abs(ex[0] * ey[1] - ex[1] * ey[0])) / (4 * Math.SQRT2); // same density as before
  return [(ex[0] * d[0] + ex[1] * d[1]) / period, (ey[0] * d[0] + ey[1] * d[1]) / period];
}

function pixelAspect(verts, W, H) {
  const d = (a, b) => Math.hypot((b[0] - a[0]) * W, (b[1] - a[1]) * H);
  if (verts.length === 4) {
    const [p0, p1, p2, p3] = verts;
    return (d(p0, p1) + d(p3, p2)) / Math.max(d(p0, p3) + d(p1, p2), 1e-6);
  }
  const b = bbox(verts);
  return ((b.maxX - b.minX) * W) / Math.max((b.maxY - b.minY) * H, 1e-6);
}

const UNIFORMS = [
  'uBBox', 'uRes', 'uVerts', 'uCount', 'uInvH', 'uPerim', 'uBeats', 'uAudio', 'uMaster',
  'uEffect', 'uColA', 'uColB', 'uSpeed', 'uIntensity', 'uAudioAmt', 'uBorder', 'uSeed',
  'uIndex', 'uGroupSize', 'uCalib', 'uSelVert', 'uTex', 'uHasTex', 'uFit', 'uAspect', 'uVideoFx', 'uFxDepth', 'uTail', 'uWave', 'uReverse', 'uEllipse', 'uShapeInvH', 'uView', 'uDim', 'uOpacity', 'uBlend',
];

const FIT_INDEX = { stretch: 0, cover: 1, contain: 2 };
const VIDEO_FX_INDEX = { none: 0, pulse: 1, strobe: 2 };

const EFFECT_INDEX = Object.fromEntries(EFFECTS.map((e) => [e.id, e.code]));

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

function link(gl, vs, fs) {
  const p = gl.createProgram();
  gl.bindAttribLocation(p, 0, 'aPos'); // both programs share the quad's vertex array
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

const rgbCache = new Map();
function hexToRgb(hex) {
  let c = rgbCache.get(hex);
  if (!c) {
    const n = parseInt(String(hex).replace('#', ''), 16) || 0;
    c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    rgbCache.set(hex, c);
  }
  return c;
}

export class Renderer {
  /** @param options.alpha  transparent canvas outside the output area (editor) */
  constructor(canvas, { alpha = false } = {}) {
    this.canvas = canvas;
    this.alpha = alpha;
    const gl = canvas.getContext('webgl2', { antialias: true, alpha, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.gl = gl;
    this.prog = link(gl, VERT, FRAG);
    this.u = {};
    for (const n of UNIFORMS) this.u[n] = gl.getUniformLocation(this.prog, n);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(this.prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.vertBuf = new Float32Array(MAX_VERTS * 2);
    this.textures = new Map(); // <video> → { tex, frame }
    this.frameNo = 0;
    gl.useProgram(this.prog);
    gl.uniform1i(this.u.uTex, 0);
    this.comp = link(gl, COMPOSITE_VERT, COMPOSITE_FRAG);
    this.compAlpha = gl.getUniformLocation(this.comp, 'uAlpha');
    // The crossfade texture lives on unit 1, so it is never bound (unit 0 = video) while drawing into it.
    gl.useProgram(this.comp);
    gl.uniform1i(gl.getUniformLocation(this.comp, 'uTex'), 1);
    gl.useProgram(this.prog);
    this.fbo = null; // { fb, tex, w, h }, created on the first crossfade
    this.photoProg = link(gl, PHOTO_VERT, PHOTO_FRAG);
    this.pu = {};
    for (const n of ['uView', 'uPhoto', 'uH', 'uOpacity', 'uGray']) this.pu[n] = gl.getUniformLocation(this.photoProg, n);
    gl.useProgram(this.photoProg);
    gl.uniform1i(this.pu.uPhoto, 2); // texture unit 2
    gl.useProgram(this.prog);
    this.photoTex = null;
  }

  /** Upload the reference photo (ImageBitmap), or remove it (null). */
  setPhoto(bitmap) {
    const { gl } = this;
    if (this.photoTex) { gl.deleteTexture(this.photoTex); this.photoTex = null; }
    if (!bitmap) return;
    this.photoTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.photoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Offscreen target the size of the canvas (for the outgoing scene during a crossfade). */
  fadeTarget(W, H) {
    const { gl } = this;
    if (this.fbo && this.fbo.w === W && this.fbo.h === H) return this.fbo;
    if (this.fbo) { gl.deleteFramebuffer(this.fbo.fb); gl.deleteTexture(this.fbo.tex); }
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    this.fbo = { fb, tex, w: W, h: H };
    return this.fbo;
  }

  /** Upload the current video frame (once per render) and bind it to unit 0. */
  bindVideo(video, still = false) {
    const { gl } = this;
    let t = this.textures.get(video);
    if (!t) {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t = { tex, frame: -1 };
      this.textures.set(video, t);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (t.frame !== this.frameNo) {
      // A video gets its new frame once per render; a photo is uploaded only once.
      if (!still || !t.uploaded) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      t.uploaded = true;
      t.frame = this.frameNo;
    }
  }

  /** Free textures of videos that were not drawn this frame. */
  pruneTextures() {
    for (const [video, t] of this.textures) {
      if (t.frame !== this.frameNo) { this.gl.deleteTexture(t.tex); this.textures.delete(video); }
    }
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  /**
   * @param project  project state (shapes, groups, master)
   * @param frame    { beats, audio }
   * @param view     { calib, blackout, selectedId, selectedVertex }
   * @param media    MediaManager (optional) — provides <video> elements for video groups
   * @param rect     where the output goes on the canvas, in CSS pixels {x, y, w, h}
   *                 (editor zoom/pan); default: the whole canvas (output window)
   */
  /** Blend equations per mode (source colors are premultiplied). Alpha keeps "over" so crossfades and the
   *  editor's photo underlay still work; multiply and darken leave the alpha below unchanged. */
  setBlend(mode) {
    const gl = this.gl;
    const ONE = gl.ONE, OMSA = gl.ONE_MINUS_SRC_ALPHA;
    switch (mode) {
      case 1: gl.blendEquation(gl.FUNC_ADD); gl.blendFuncSeparate(ONE, ONE, ONE, OMSA); break; // add
      case 2: gl.blendEquation(gl.FUNC_ADD); gl.blendFuncSeparate(ONE, gl.ONE_MINUS_SRC_COLOR, ONE, OMSA); break; // screen
      case 3: gl.blendEquationSeparate(gl.MAX, gl.FUNC_ADD); gl.blendFuncSeparate(ONE, ONE, ONE, OMSA); break; // lighten
      case 4: gl.blendEquation(gl.FUNC_ADD); gl.blendFuncSeparate(gl.DST_COLOR, OMSA, gl.ZERO, ONE); break; // multiply
      case 5: gl.blendEquationSeparate(gl.MIN, gl.FUNC_ADD); gl.blendFuncSeparate(ONE, ONE, gl.ZERO, ONE); break; // darken
      default: gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(ONE, OMSA); // normal: premultiplied "over"
    }
  }

  render(project, frame, view, media = null, rect = null) {
    const { gl, u } = this;
    this.frameNo++;
    this.resize();
    const W = this.canvas.width, H = this.canvas.height;
    const k = W / (this.canvas.clientWidth || W); // CSS px → canvas px
    const R = rect ? { x: rect.x * k, y: rect.y * k, w: rect.w * k, h: rect.h * k } : { x: 0, y: 0, w: W, h: H };
    const rw = Math.max(R.w, 1), rh = Math.max(R.h, 1);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, this.alpha ? 0 : 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    // The output area is black; drawing is clipped to it.
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(Math.round(R.x), Math.round(H - R.y - R.h), Math.round(R.w), Math.round(R.h));
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!project || (view.blackout && !view.calib)) { gl.disable(gl.SCISSOR_TEST); return; }

    this.drawProject(project, frame, view, media, W, H, R);

    // Scene crossfade: draw the outgoing look offscreen and lay it over with fading alpha.
    const fade = fadeFrom(project, now());
    if (fade && !view.blackout) {
      const t = this.fadeTarget(W, H);
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT); // (scissored to the output area)
      this.drawProject(fade.project, frame, { ...view, calib: false }, media, W, H, R);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(this.comp);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1f(this.compAlpha, fade.alpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.SCISSOR_TEST);
    this.pruneTextures();
  }

  /** Draw all visible shapes of `project` into the current framebuffer (output area R). */
  drawProject(project, frame, view, media, W, H, R) {
    const { gl, u } = this;
    const rw = Math.max(R.w, 1), rh = Math.max(R.h, 1);
    const viewXf = [(2 * rw) / W, (-2 * rh) / H, (2 * R.x) / W - 1, 1 - (2 * R.y) / H];
    // Reference photo first (editor only), so the shapes are drawn over it.
    if (view.photo && this.photoTex) {
      gl.useProgram(this.photoProg);
      gl.bindVertexArray(this.vao);
      gl.disable(gl.BLEND);
      gl.uniform4f(this.pu.uView, ...viewXf);
      gl.uniformMatrix3fv(this.pu.uH, true, view.photo.H);
      gl.uniform1f(this.pu.uOpacity, view.photo.opacity);
      gl.uniform1i(this.pu.uGray, view.photo.gray ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.enable(gl.BLEND);
    this.setBlend(0); // premultiplied "over": front shapes cover back shapes (per-group modes below)

    gl.uniform2f(u.uRes, rw, rh); // pixel size of the output area: line widths etc. follow the zoom
    gl.uniform4f(u.uView, ...viewXf);
    // Wrap the beat counter so float32 precision stays good in the shader.
    // 960 is divisible by every speed/period combination used by the effects.
    gl.uniform1f(u.uBeats, ((frame.beats % 960) + 960) % 960);
    const audioOn = frame.audio != null; // null = no audio input: audio reactivity is off
    gl.uniform1f(u.uMaster, view.blackout ? 0 : project.master);

    // Layer order: first group / first shape in the list is in front.
    // Build that front-to-back list of visible shapes, then draw it back to front.
    const groups = new Map(project.groups.map((g) => [g.id, g]));
    const groupSize = new Map();
    const groupIndex = new Map();
    const frontToBack = [];
    for (const g of project.groups) {
      if (g.hidden) continue;
      for (const s of project.shapes) {
        if (s.group !== g.id || s.hidden) continue;
        const n = groupSize.get(g.id) || 0;
        groupIndex.set(s.id, n); // chase runs top → bottom
        groupSize.set(g.id, n + 1);
        frontToBack.push(s);
      }
    }

    // Groups mapped "across group" use one box spanning all their visible shapes.
    const groupBox = new Map();
    for (const s of frontToBack) {
      const g = groups.get(s.group);
      if ((g.effect !== 'video' && g.effect !== 'photo') || g.span !== 'group') continue;
      const b = bbox(s.verts);
      const cur = groupBox.get(g.id);
      groupBox.set(g.id, cur ? {
        minX: Math.min(cur.minX, b.minX), minY: Math.min(cur.minY, b.minY),
        maxX: Math.max(cur.maxX, b.maxX), maxY: Math.max(cur.maxY, b.maxY),
      } : b);
    }

    const mx = 14 / rw, my = 14 / rh; // margin for calibration handles
    frontToBack.reverse().forEach((s, i) => {
      const g = groups.get(s.group);
      const n = Math.min(s.verts.length, MAX_VERTS);
      if (!g || n < 3) return;

      this.vertBuf.fill(0);
      let perim = 0, area2 = 0; // area2: twice the signed area (its sign = the direction of the corner order)
      for (let k = 0; k < n; k++) {
        const a = s.verts[k], b = s.verts[(k + 1) % n];
        this.vertBuf[k * 2] = a[0];
        this.vertBuf[k * 2 + 1] = a[1];
        perim += Math.hypot((b[0] - a[0]) * rw, (b[1] - a[1]) * rh);
        area2 += a[0] * b[1] - b[0] * a[1];
      }
      const bb = bbox(s.verts);
      const pad = view.calib ? 1 : 0;
      gl.uniform4f(u.uBBox, bb.minX - mx * pad, bb.minY - my * pad, bb.maxX + mx * pad, bb.maxY + my * pad);
      gl.uniform2fv(u.uVerts, this.vertBuf);
      gl.uniform1i(u.uCount, n);
      const gb = groupBox.get(g.id);
      let invH;
      if (gb) {
        const w = Math.max(gb.maxX - gb.minX, 1e-6), h = Math.max(gb.maxY - gb.minY, 1e-6);
        invH = [1 / w, 0, -gb.minX / w, 0, 1 / h, -gb.minY / h, 0, 0, 1];
      } else {
        invH = shapeInvH(s.verts);
      }
      gl.uniformMatrix3fv(u.uInvH, true, invH);
      const ellipse = !!s.ellipse && n === 4;
      gl.uniform1i(u.uEllipse, ellipse ? 1 : 0);
      if (ellipse) gl.uniformMatrix3fv(u.uShapeInvH, true, gb ? shapeInvH(s.verts) : invH);
      if (g.effect === 'stripes' || g.effect === 'gradient' || g.effect === 'rainbow') gl.uniform2fv(u.uWave, stripeWave(invH, g.angle ?? 135, rw, rh));

      const src = media ? media.source(g, project) : null; // video or photo
      const video = src?.el;
      gl.uniform1i(u.uHasTex, video ? 1 : 0);
      gl.uniform1i(u.uVideoFx, VIDEO_FX_INDEX[g.videoFx] ?? 0);
      gl.uniform1f(u.uFxDepth, g.fxDepth ?? 1);
      const target = gb ? ((gb.maxX - gb.minX) * rw) / Math.max((gb.maxY - gb.minY) * rh, 1e-6) : pixelAspect(s.verts, rw, rh);
      const useSource = (sc) => { // bind a video / photo and fit it to the shape
        this.bindVideo(sc.el, sc.still);
        gl.uniform1f(u.uAspect, target / (sc.w / sc.h));
      };
      if (video) {
        useSource(src);
        gl.uniform1i(u.uFit, FIT_INDEX[g.fit] ?? 1);
      }
      gl.uniform1f(u.uPerim, perim);

      gl.uniform1i(u.uEffect, EFFECT_INDEX[g.effect] ?? 0);
      gl.uniform3fv(u.uColA, hexToRgb(g.colorA));
      gl.uniform3fv(u.uColB, hexToRgb(g.colorB));
      gl.uniform1f(u.uSpeed, g.speed);
      gl.uniform1f(u.uIntensity, g.intensity);
      gl.uniform1f(u.uAudioAmt, audioOn && g.audioBand !== 'off' ? g.audio : 0);
      gl.uniform1f(u.uAudio, audioOn ? (frame.audio[g.audioBand] ?? frame.audio.bass ?? 0) : 0);
      gl.uniform1f(u.uBorder, g.border);
      gl.uniform1f(u.uTail, g.tail ?? 0.35);
      // y points down, so a positive area means the corners run clockwise on the wall
      gl.uniform1i(u.uReverse, g.effect === 'rings' ? (g.rings === 'in' ? 1 : 0) : (area2 > 0) !== ((g.direction ?? 'cw') === 'cw') ? 1 : 0);
      // Blend mode and opacity. The calibration overlay always draws normally so its marks stay visible.
      const blend = view.calib ? 0 : Math.max(0, BLEND_INDEX[g.blend] ?? 0);
      this.setBlend(blend);
      gl.uniform1i(u.uBlend, blend);
      const opacity = (view.calib ? 1 : g.opacity ?? 1) * (view.dim ?? 1);
      gl.uniform1f(u.uOpacity, opacity);
      gl.uniform1f(u.uSeed, (i * 0.137) % 1);
      gl.uniform1f(u.uIndex, groupIndex.get(s.id));
      gl.uniform1f(u.uGroupSize, groupSize.get(s.group));

      const selected = s.id === view.selectedId || !!view.selectedIds?.includes(s.id);
      gl.uniform1i(u.uCalib, view.calib ? (selected ? 2 : 1) : 0);
      gl.uniform1i(u.uSelVert, selected ? view.selectedVertex : -1);

      if (src?.prev && !view.calib) {
        // Random photo changing: the previous photo, then the new one fading in over it.
        // (Normal covers, so the old one stays full underneath; other modes add up, so both are scaled.)
        useSource(src.prev);
        gl.uniform1f(u.uOpacity, opacity * (blend === 0 ? 1 : 1 - src.k));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        useSource(src);
        gl.uniform1f(u.uOpacity, opacity * src.k);
      }
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    });
    this.setBlend(0); // leave normal blending for the crossfade composite
  }
}
