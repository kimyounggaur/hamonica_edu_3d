// Real sizes, what the camera keeps in view, and a pair of simple lips that marks the place while the head (face.mjs) has
// not loaded, or cannot. Millimetres, relative to the centre of the hole being played: +x the player's right, +y up,
// +z toward the player.

/** Scene units per millimetre: the app's ten-hole body is 6.35 units for 102 mm. */
export const UNIT = 6.35 / 102;
/** What the camera keeps in view of the player, in scene units from the hole's centre: the face from the chin to the hair.
 *  The crown and the back of the head may run off the frame, so the instrument stays large. */
export const FACE_BOX = Object.freeze([[-4.6, -3.9, -1.2], [4.6, 7.6, 1.2]].map(Object.freeze));
/** With the hands hidden there is only the mouth to look at: from the tip of the nose to the lower lip. */
export const MOUTH_BOX = Object.freeze([[-1.55, -2.4, -1.2], [1.55, 2.9, 0.5]].map(Object.freeze));

// One closed roll, cut across: opening, along the mouthpiece face, over its edge, along the cover, front of the lip,
// border with the skin, inside of the lip, and back to the opening.
// a: half width. t, b: height above and below (with o: counted from the instrument's edge). p: roundness.
// zs: depth at the corners. zt, zb: depth at the middle, upper and lower lip.
const LIP = [
  { a: 5.6, t: 4.8, b: 4.8, p: 2.0, zs: 0.7, zt: 0.7, zb: 0.7 },
  { a: 11.6, t: -1.7, b: -1.7, p: 2.0, zs: 0.4, zt: 0.45, zb: 0.45, o: 1 },
  { a: 16.4, t: 0.75, b: 0.75, p: 2.1, zs: 0.3, zt: -1.3, zb: -1.3, o: 1 },
  { a: 19.6, t: 1.15, b: 1.15, p: 2.2, zs: 0.4, zt: -7.0, zb: -6.6, o: 1 },
  { a: 21.6, t: 3.0, b: 3.4, p: 1.9, zs: 1.0, zt: -10.2, zb: -9.8, o: 1 },
  { a: 22.7, t: 5.6, b: 6.5, p: 1.7, zs: 2.2, zt: -10.4, zb: -9.5, o: 1 },
  { a: 23.6, t: 8.0, b: 8.8, p: 1.6, zs: 3.9, zt: -8.9, zb: -6.8, o: 1 },
  { a: 22.0, t: 7.0, b: 7.6, p: 1.65, zs: 5.6, zt: -3.4, zb: -2.4, o: 1 },
  { a: 18.0, t: 3.6, b: 4.0, p: 1.75, zs: 6.2, zt: 2.2, zb: 2.4, o: 1 },
  { a: 12.2, t: -0.6, b: -0.4, p: 1.9, zs: 5.3, zt: 4.0, zb: 4.0, o: 1 },
  { a: 7.4, t: 6.3, b: 6.3, p: 2.0, zs: 3.0, zt: 2.8, zb: 2.8 },
];
const CUPID = { 5: 0.55, 6: 1, 7: 0.5 };
const smooth = x => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };

function curve(k, angle, H) {
  const q = LIP[k], c = Math.cos(angle), s = Math.sin(angle), up = s >= 0;
  const e = 2 / q.p, top = (q.o ? H : 0) + (up ? q.t : q.b);
  const x = q.a * Math.sign(c) * Math.abs(c) ** e;
  let y = top * Math.sign(s) * Math.abs(s) ** e;
  // the wrap over the covers fades where the lip comes down to the mouthpiece face
  const over = q.o && top > H + 0.4 ? smooth((Math.abs(y) - (H - 0.6)) / Math.max(1.2, (top - H + 0.6) * 0.8)) : s * s;
  const z = q.zs + ((up ? q.zt : q.zb) - q.zs) * over;
  if (up && CUPID[k]) y += CUPID[k] * (0.55 * Math.exp(-(((Math.abs(x) - 5.6) / 3) ** 2)) - Math.exp(-((x / 2.6) ** 2)));
  return [x, y, z];
}

/** Grid of U points around the mouth (from the player's right corner, over the top) by V points across the roll. H: half the instrument's height. */
export function lipGrid(U, V, H) {
  const n = LIP.length;
  let P = new Float64Array(U * V * 3);
  for (let i = 0; i < U; i += 1) {
    const rows = LIP.map((_, k) => curve(k, i / U * 2 * Math.PI, H));
    for (let j = 0; j < V; j += 1) {
      const x = j / V * n, k = Math.floor(x), f = x - k;
      const w = [(-f + 2 * f * f - f ** 3) / 2, (2 - 5 * f * f + 3 * f ** 3) / 2, (f + 4 * f * f - 3 * f ** 3) / 2, (f ** 3 - f * f) / 2];
      for (let c = 0; c < 3; c += 1) P[3 * (i * V + j) + c] = w.reduce((sum, m, d) => sum + m * rows[(k + d - 1 + n) % n][c], 0);
    }
  }
  // soften the turns around the instrument's edge
  for (let pass = Math.round(10 * (U / 144) ** 2); pass > 0; pass -= 1) {
    const Q = new Float64Array(P.length);
    for (let i = 0; i < U; i += 1) {
      const a = ((i + U - 1) % U) * V * 3, b = i * V * 3, c = ((i + 1) % U) * V * 3;
      for (let k = 0; k < V * 3; k += 1) Q[b + k] = (P[a + k] + 2 * P[b + k] + P[c + k]) / 4;
    }
    P = Q;
  }
  return P;
}

/**
 * The lips as interleaved position and normal in scene units, with three sets of triangles:
 * outer: the red of the lips around the covers. inner: the side toward the player, which rests on the neighbouring holes.
 * edge: a thin line around the opening. The part pressed flat against the mouthpiece face is left out.
 */
export function lipMeshes(height, U = 120, V = 44) {
  const P = lipGrid(U, V, height / 2 / UNIT);
  const at = (i, j) => 3 * (((i + U) % U) * V + (j + V) % V);
  const SIDES = 8, THICK = 0.5;
  const vertices = new Float32Array((U * V + U * SIDES) * 6);
  const outer = [], inner = [], edge = [];
  for (let i = 0; i < U; i += 1) {
    for (let j = 0; j < V; j += 1) {
      const o = 6 * (i * V + j), a = at(i - 1, j), b = at(i + 1, j), c = at(i, j - 1), d = at(i, j + 1);
      const u = [0, 1, 2].map(k => P[b + k] - P[a + k]), v = [0, 1, 2].map(k => P[d + k] - P[c + k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const l = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k += 1) { vertices[o + k] = P[at(i, j) + k] * UNIT; vertices[o + 3 + k] = n[k] / l; }
      const place = (j + 0.5) / V * LIP.length;
      if (place < 2) continue;
      const [p, q, r, s] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]].map(([x, y]) => at(x, y) / 3);
      (place < 7.5 ? outer : inner).push(p, q, r, p, r, s);
    }
    // the line around the opening
    const c = at(i, 0), turn = i / U * 2 * Math.PI;
    for (let k = 0; k < SIDES; k += 1) {
      const w = k / SIDES * 2 * Math.PI, out = Math.cos(w), up = Math.sin(w);
      const n = [Math.cos(turn) * out, Math.sin(turn) * out, up];
      const o = U * V + i * SIDES + k;
      for (let m = 0; m < 3; m += 1) { vertices[6 * o + m] = (P[c + m] + n[m] * THICK) * UNIT; vertices[6 * o + 3 + m] = n[m]; }
      const next = U * V + ((i + 1) % U) * SIDES;
      const [q, r, s] = [next + k, next + (k + 1) % SIDES, U * V + i * SIDES + (k + 1) % SIDES];
      edge.push(o, q, r, o, r, s);
    }
  }
  return { vertices, outer: new Uint16Array(outer), inner: new Uint16Array(inner), edge: new Uint16Array(edge) };
}
