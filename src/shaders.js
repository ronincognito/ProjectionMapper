// One shader draws every shape. Each shape is rendered as its bounding box;
// the fragment shader does the point-in-polygon test, the perspective UV
// mapping, edge distance (for outlines) and the selected effect.

export const MAX_VERTS = 32;

// `code` is the uEffect value in the shader (stable); the array order is the dropdown order.
// `uses` lists the group settings the effect reads: A / B (colors), speed, width (line width).
/** Group blend modes: how a group's light combines with the layers below it (WebGL blend equations). */
export const BLEND_MODES = [
  { id: 'normal', name: 'Normal', desc: 'Covers the groups below.' },
  { id: 'add', name: 'Add', desc: 'Adds its light to the groups below, like two projectors overlapping.' },
  { id: 'screen', name: 'Screen', desc: 'Brightens the groups below, softer than Add (never clips).' },
  { id: 'lighten', name: 'Lighten', desc: 'Keeps the brighter of this group and the groups below.' },
  { id: 'multiply', name: 'Multiply', desc: 'Tints and darkens the groups below; invisible over black. Good as a color filter or mask.' },
  { id: 'darken', name: 'Darken', desc: 'Keeps the darker of this group and the groups below; invisible over black.' },
];

export const EFFECTS = [
  { id: 'solid', code: 0, name: 'Solid', desc: 'Static fill with color A.', uses: ['A'] },
  { id: 'border', code: 13, name: 'Outline', desc: 'Static border in color A; the inside stays transparent.', uses: ['A', 'width'] },
  { id: 'gradient', code: 1, name: 'Gradient', desc: 'A→B gradient drifting across the surface; Direction sets where it drifts to.', uses: ['A', 'B', 'speed', 'angle'] },
  { id: 'pulse', code: 2, name: 'Pulse', desc: 'Flash on every beat, then decay.', uses: ['A', 'speed'] },
  { id: 'strobe', code: 3, name: 'Strobe', desc: 'Hard on/off on the beat. Raise speed for 8ths/16ths.', uses: ['A', 'speed'] },
  { id: 'scan', code: 4, name: 'Scan Line', desc: 'Bar sweeping top→bottom, follows perspective.', uses: ['A', 'B', 'speed'] },
  { id: 'outline', code: 5, name: 'Outline Glow', desc: 'Glowing border breathing with the beat.', uses: ['A', 'speed', 'width'] },
  { id: 'tracer', code: 6, name: 'Edge Tracer', desc: 'A light running around the edges; its tail fades from A to B.', uses: ['A', 'B', 'speed', 'width', 'tail', 'direction'] },
  { id: 'rainbow', code: 7, name: 'Rainbow', desc: 'Hue cycle across the surface; Direction sets where the colours move to.', uses: ['speed', 'angle'] },
  { id: 'stripes', code: 8, name: 'Stripes', desc: 'Moving A/B stripes; Direction sets where they move to.', uses: ['A', 'B', 'speed', 'angle'] },
  { id: 'rings', code: 9, name: 'Rings', desc: 'A ring on each beat, growing out of the center or closing in from the edge.', uses: ['A', 'B', 'speed', 'rings'] },
  { id: 'alternate', code: 10, name: 'Alternate A/B', desc: 'Switch between A and B every beat.', uses: ['A', 'B', 'speed'] },
  { id: 'chase', code: 11, name: 'Chase', desc: 'Shapes in the group light up in A one after another, fading to B; the others show B (set B to black for dark gaps).', uses: ['A', 'B', 'speed'] },
  { id: 'video', code: 12, name: 'Video', desc: 'A video file or live camera / capture input.', uses: [] },
  { id: 'photo', code: 12, name: 'Photo', desc: 'A still image (JPEG, PNG, …), with the same fit, mapping and beat effects as video.', uses: [] }, // drawn like video
];

export const VERT = `#version 300 es
in vec2 aPos;
uniform vec4 uBBox;
uniform vec4 uView; // output → clip space: x * uView.x + uView.z, y * uView.y + uView.w
out vec2 vPos;
void main() {
  vPos = mix(uBBox.xy, uBBox.zw, aPos);
  gl_Position = vec4(vPos * uView.xy + uView.zw, 0.0, 1.0);
}`;

export const FRAG = `#version 300 es
precision highp float;
#define MAX_VERTS ${MAX_VERTS}
in vec2 vPos;
out vec4 outColor;

uniform vec2 uRes;
uniform vec2 uVerts[MAX_VERTS];
uniform int uCount;
uniform mat3 uInvH;
uniform float uPerim;
uniform float uBeats;
uniform float uAudio;
uniform float uMaster;
uniform float uDim;     // editor: effects dimmed over the reference photo (1 = normal)
uniform int uEffect;
uniform vec3 uColA;
uniform vec3 uColB;
uniform float uSpeed;
uniform float uIntensity;
uniform float uOpacity; // group opacity (× editor dim)
uniform int uBlend;     // index in BLEND_MODES (5 = darken needs white where transparent)
uniform float uAudioAmt;
uniform float uBorder;
uniform float uSeed;
uniform float uIndex;
uniform float uGroupSize;
uniform int uCalib;     // 0 off, 1 on, 2 on + this shape selected
uniform int uSelVert;
uniform sampler2D uTex;
uniform int uHasTex;    // 1 when a video frame is available
uniform int uFit;       // 0 stretch, 1 fill (crop), 2 fit (letterbox)
uniform float uAspect;  // target aspect / video aspect
uniform int uVideoFx;   // beat effect on video: 0 none, 1 pulse, 2 strobe
uniform float uFxDepth; // how far the beat effect darkens the video (0..1)
uniform float uTail;    // edge tracer: tail length as a fraction of the perimeter
uniform vec2 uWave;     // stripes, gradient, rainbow: uv → stripe phase (direction and density, as seen on the output)
uniform bool uReverse;  // edge tracer: run against the corner order (to get the chosen direction on the wall); rings: inward
uniform bool uEllipse;  // the shape is the ellipse inside its 4 corners (not the polygon)
uniform mat3 uShapeInvH; // output → the shape's own uv (for the ellipse; uInvH may span the whole group)

const float TAU = 6.2831853;

vec2 fitUV(vec2 uv) {
  if (uFit == 1) {        // fill: crop the overflowing axis
    if (uAspect > 1.0) uv.y = (uv.y - 0.5) / uAspect + 0.5;
    else uv.x = (uv.x - 0.5) * uAspect + 0.5;
  } else if (uFit == 2) { // fit: letterbox
    if (uAspect > 1.0) uv.x = (uv.x - 0.5) * uAspect + 0.5;
    else uv.y = (uv.y - 0.5) / uAspect + 0.5;
  }
  return uv;
}

vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
  vec2 px = vPos * uRes;

  // Point-in-polygon + distance to nearest edge + position along perimeter.
  bool inside = false;
  float minD = 1e9;
  float perimPos = 0.0;
  float acc = 0.0;
  float cover = 1.0; // ellipse: anti-aliased edge
  if (uEllipse) {
    // The unit circle in the shape's uv square, so it follows the corners (perspective included).
    vec3 sh = uShapeInvH * vec3(vPos, 1.0);
    vec2 e = (sh.xy / sh.z - 0.5) * 2.0;
    float r = length(e);
    float pxPerR = 1.0 / max(length(vec2(dFdx(r), dFdy(r))), 1e-6); // screen pixels per unit of r, here
    minD = (1.0 - r) * pxPerR;           // distance to the edge in pixels (inside > 0)
    cover = clamp(minD + 0.5, 0.0, 1.0);
    inside = cover > 0.0 && sh.z > 0.0;
    minD = abs(minD);                    // (outside: the distance too, for the calibration line)
    perimPos = fract(atan(e.y, e.x) / TAU + 0.25); // 0 at the top, then the way the corners run
  }
  for (int i = 0; i < MAX_VERTS; i++) {
    if (i >= uCount || uEllipse) break;
    int j = (i + 1 == uCount) ? 0 : i + 1;
    vec2 a = uVerts[i] * uRes;
    vec2 b = uVerts[j] * uRes;
    if (((a.y > px.y) != (b.y > px.y)) && (px.x < (b.x - a.x) * (px.y - a.y) / (b.y - a.y) + a.x)) inside = !inside;
    vec2 ab = b - a;
    float len = length(ab);
    float t = clamp(dot(px - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
    float d = length(px - (a + ab * t));
    if (d < minD) { minD = d; perimPos = (acc + t * len) / max(uPerim, 1e-6); }
    acc += len;
  }

  vec3 h = uInvH * vec3(vPos, 1.0);
  vec2 uv = h.xy / h.z;

  float b = uBeats * uSpeed;
  float ph = fract(b);
  float bw = max(uBorder * uRes.y / 1080.0, 1.0);
  float edge = clamp(bw - minD + 0.5, 0.0, 1.0); // solid over the full line width, 1 px anti-aliased inner edge
  vec3 col = vec3(0.0);

  if (uEffect == 0) {            // solid
    col = uColA;
  } else if (uEffect == 1) {     // gradient
    float g = 0.5 + 0.5 * sin(dot(uv, uWave) * TAU / 8.0 - b * TAU * 0.25); // one wave per 8 stripes, as before
    col = mix(uColA, uColB, g);
  } else if (uEffect == 2) {     // pulse
    col = uColA * pow(1.0 - ph, 3.0);
  } else if (uEffect == 3) {     // strobe
    col = ph < 0.2 ? uColA : vec3(0.0);
  } else if (uEffect == 4) {     // scan line
    float y = fract(b * 0.5);
    float d = abs(uv.y - y);
    col = mix(uColB * 0.12, uColA, smoothstep(0.08, 0.0, d));
  } else if (uEffect == 5) {     // outline glow
    float glow = exp(-minD / (bw * 2.5));
    float breathe = 0.55 + 0.45 * cos(ph * TAU);
    col = uColA * (edge + glow * 0.5 * breathe);
  } else if (uEffect == 6) {     // edge tracer
    // Comet: head in color A, the tail shifts to color B while it fades out.
    float head = fract(b * 0.25);
    float pos = uReverse ? 1.0 - perimPos : perimPos;
    float behind = fract(head - pos);        // 0 at the head, growing along the tail
    float len = max(uTail, 0.01);
    float t = clamp(behind / len, 0.0, 1.0);  // position along the tail (0..1)
    float fade = behind < len ? 1.0 - t * t : 0.0;
    col = mix(uColA, uColB, smoothstep(0.0, 0.6, t)) * edge * fade;
  } else if (uEffect == 7) {     // rainbow
    col = hsv2rgb(vec3(fract(-dot(uv, uWave) / 8.0 + b * 0.125 + uSeed), 0.85, 1.0)); // same spread as before; moves toward Direction
  } else if (uEffect == 8) {     // stripes
    float s = smoothstep(0.45, 0.55, abs(fract(dot(uv, uWave) - b * 0.5) - 0.5) * 2.0);
    col = mix(uColB, uColA, s);
  } else if (uEffect == 9) {     // rings
    float r = length(uv - 0.5) * (uEllipse ? 2.0 : 1.4142); // 1 at the corners of a quad, at the edge of an ellipse
    float rr = uReverse ? 1.0 - ph : ph; // inward: starts at the edge on the beat and closes in
    col = uColA * smoothstep(0.08, 0.0, abs(r - rr)) * (1.0 - ph) + uColB * 0.05;
  } else if (uEffect == 10) {    // alternate
    col = mod(floor(b), 2.0) < 1.0 ? uColA : uColB;
  } else if (uEffect == 11) {    // chase
    // Integer remainder: a float mod(x, 3.0) can come out as 3.0 instead of 0.0 on the GPU (1/3 isn't exact),
    // and then the first shape of a 3-shape group never lit up.
    int n = max(int(uGroupSize + 0.5), 1);
    bool on = ((int(floor(b)) % n) + n) % n == int(uIndex + 0.5);
    col = on ? mix(uColB, uColA, pow(1.0 - ph, 1.5)) : uColB; // lit shape fades A → B; the others rest at B
  } else if (uEffect == 13) {    // static outline
    col = uColA * edge;
  } else if (uEffect == 12) {    // video
    if (uHasTex == 1) {
      vec2 t = fitUV(uv);
      bool inTex = t.x >= 0.0 && t.x <= 1.0 && t.y >= 0.0 && t.y <= 1.0;
      col = inTex ? texture(uTex, t).rgb : vec3(0.0);
    } else {               // no video yet: dim checkerboard placeholder
      vec2 c = floor(uv * 8.0);
      col = vec3(0.12 + 0.08 * mod(c.x + c.y, 2.0));
    }
    float env = uVideoFx == 1 ? pow(1.0 - ph, 3.0)       // pulse: flash on the beat, decay
              : uVideoFx == 2 ? (ph < 0.2 ? 1.0 : 0.0)  // strobe: hard on/off
              : 1.0;
    col *= 1.0 - uFxDepth * (1.0 - env);
  }

  col *= mix(1.0, clamp(uAudio, 0.0, 1.0), uAudioAmt); // React only dims: quiet is dark, a hit is full brightness
  col *= uIntensity * uMaster;
  if (!inside) col = vec3(0.0);

  // Coverage (premultiplied alpha). Fill effects are opaque, so shapes in
  // front hide shapes behind them. Line effects (outline, tracer) are
  // transparent inside, so they can sit on top of a fill.
  float alpha = inside ? 1.0 : 0.0;
  if (uEffect == 5 || uEffect == 6 || uEffect == 13) alpha = clamp(max(max(col.r, col.g), col.b), 0.0, 1.0);

  if (uCalib > 0) {
    vec3 cc = uCalib == 2 ? vec3(1.0, 0.82, 0.12) : vec3(0.85);
    if (inside) {
      vec2 gc = uv * 10.0;
      vec2 gridL = abs(fract(gc + 0.5) - 0.5) / max(fwidth(gc), vec2(1e-4));
      col += cc * (1.0 - min(min(gridL.x, gridL.y), 1.0)) * 0.22;
    }
    float mark = smoothstep(1.8, 0.4, minD);
    for (int i = 0; i < MAX_VERTS; i++) {
      if (i >= uCount) break;
      float d = length(px - uVerts[i] * uRes);
      bool sel = (uCalib == 2 && i == uSelVert);
      float r = sel ? 10.0 : 6.0;
      float ring = smoothstep(1.6, 0.4, abs(d - r));
      float fillDot = sel ? smoothstep(4.0, 3.0, d) : 0.0;
      mark = max(mark, max(ring, fillDot));
    }
    col = max(col, cc * mark);
    alpha = max(alpha, mark);
  } else if (!inside) {
    discard;
  }

  vec4 o = vec4(col, alpha) * uOpacity * (uCalib > 0 && !inside ? 1.0 : cover); // premultiplied
  if (uBlend == 5) o.rgb += 1.0 - o.a;   // darken (MIN): uncovered parts must not darken anything
  outColor = o;
}`;
