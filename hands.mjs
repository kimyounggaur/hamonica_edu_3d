// The two hands on the harmonica. The grip was solved beforehand with one common hand (26 bones), and every vertex is
// stored where it ends up: the left hand once, the right hand at nine even steps of the cup opening. Nothing here
// touches the DOM or WebGL, so it runs in Node. Drawing lives in hands-gl.mjs.
//
// Units in the files: millimetres, +X the player's right, +Y up, +Z toward the player, mouthpiece face at z = 0,
// the body of the instrument in front of z = 0. One file per grip holds the poses; base-*.txt holds what all of them share.
import { gunzip, pacer, readAsset, unpack } from './packed.mjs';

/** Scene units per metre: the instruments are drawn at 6.35 units for 102 mm. */
export const HAND_SCALE = 6.35 / 0.102;
export const HAND_MOTIONS = Object.freeze(['hold', 'open', 'wah', 'manual']);
export const WAH_HZ = 1;
export const SPEED_RANGE = Object.freeze([0.5, 2]);
/** The cloth cuff over each forearm: points around, rings along the arm, and where it runs (mm from the wrist, toward the elbow). */
export const SLEEVE = Object.freeze({ segments: 40, rings: 18, from: 34, length: 225 });

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const check = (condition, field) => {
  if (!condition) throw new TypeError(`손 모델 데이터 오류: ${field}`);
};

const box = (lo, hi) => Object.freeze([lo, hi].map(Object.freeze));
/**
 * Metres: the space both hands of a grip take up. It is known before the hands have loaded, so the camera can take its
 * place at once (tests/hands.test.mjs holds it against the real points). The forearms are left out: they run off-screen,
 * and counting them would push the camera away from the hands and the instrument.
 */
export const HAND_BOXES = Object.freeze({
  tremolo: box([-0.1660, -0.0800, -0.1236], [0.1187, 0.0788, -0.0085]),
  'tremolo-end': box([-0.1660, -0.0564, -0.0941], [0.1660, 0.0391, -0.0085]),
  diatonic: box([-0.1305, -0.0882, -0.1229], [0.0814, 0.0730, -0.0079]),
  chromatic: box([-0.1486, -0.0906, -0.1139], [0.1674, 0.0459, 0.0099]),
});
/** Points more than 6 mm behind the wrist belong to the forearm. arm: wrist point and direction toward the elbow. */
export const isForearm = (points, v, [wx, wy, wz, dx, dy, dz]) =>
  (points[v] - wx) * dx + (points[v + 1] - wy) * dy + (points[v + 2] - wz) * dz > 6;

// ---------------------------------------------------------------------------------------------
// Loading: everything that does not change while the hands move is worked out once, here
// ---------------------------------------------------------------------------------------------

/**
 * Phones get the hands with fewer triangles. The single-file build carries one of the two, and uses it everywhere.
 * @param {{small?: boolean, files?: Record<string, string>|null, signal?: AbortSignal}} [options]
 */
export async function loadHandAsset({ name = 'diatonic', small = false, files, signal } = {}) {
  check(Object.hasOwn(HAND_BOXES, name), '자세 이름');
  // the single-file build carries one of the two sizes, and uses it everywhere
  const wanted = small ? 'light' : 'pc';
  const size = files && !Object.hasOwn(files, `hands/${name}-${wanted}.txt`) ? (small ? 'pc' : 'light') : wanted;
  const [shared, poses, base, normal, orm] = await Promise.all(
    [`hands/base-${size}.txt`, `hands/${name}-${size}.txt`, 'hands/skin-color.jpg', 'hands/skin-normal.jpg', 'hands/skin-orm.jpg']
      .map(path => readAsset(path, { files, signal })));
  const image = bytes => ({ mime: 'image/jpeg', bytes });
  const asset = await prepareHands(joinHands(unpack(await gunzip(shared)), unpack(await gunzip(poses))),
    { base: image(base), normal: image(normal), orm: image(orm) });
  return { ...asset, name };
}

/** What every grip shares and the poses of one grip, as one. */
export function joinHands(shared, poses) {
  check(poses.head.verts === shared.head.verts, '같은 손');
  return { head: { ...shared.head, ...poses.head, kind: 'new' }, buffers: { ...shared.buffers, ...poses.buffers } };
}

/** Normals, sleeves and soft shade for every stored step. */
export async function prepareHands({ head, buffers }, images) {
  const { verts, welded, keys } = head;
  check(head.kind === 'new' && verts > 0 && keys >= 2, '구성');
  const { tri, map, uv, ao0, left } = buffers;
  check(tri?.length === head.tris * 3 && tri.every(i => i < verts), '삼각형');
  check(map?.length === verts && map.every(i => i < welded), '이음새');
  check(uv?.length === verts * 2 && ao0?.length === verts, '피부 좌표');
  const steps = Array.from({ length: keys }, (_, k) => buffers['right' + k]);
  check([left, ...steps].every(points => points?.length === verts * 3), '자세');
  const { spheres, arm } = head;
  check(spheres?.right?.length === keys && spheres.left?.length > 0 && arm?.right?.length === keys && arm.left?.length === 6, '그늘과 팔');

  const pause = pacer();
  const uvs = Float32Array.from(uv, x => x / 65535);
  const last = (list, k) => list[Math.min(k, list.length - 1)];
  const hands = [];
  for (const side of ['left', 'right']) {
    const isLeft = side === 'left';
    const indices = tri.slice();
    // the common hand is a right hand; the left one is its mirror image, so its triangles turn the other way
    if (isLeft) for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
    const own = isLeft ? [spheres.left] : spheres.right;
    const other = isLeft ? spheres.right : [spheres.left];
    const arms = isLeft ? [arm.left] : arm.right;
    const poses = [];
    for (const [k, positions] of (isLeft ? [left] : steps).entries()) {
      poses.push({ positions, ...normalsAndTangents(positions, indices, uvs, map, welded), sleeve: sleeve(positions, last(arms, k)) });
      await pause();
    }
    // The shade follows the opening for both hands: the still left hand brightens as the right one moves away.
    const shade = [];
    for (let k = 0; k < keys; k += 1) {
      const pose = last(poses, k);
      shade.push(occlusion(pose.positions, pose.normals, ao0, [...last(own, k), ...last(other, k)], head.body));
      await pause();
    }
    hands.push({ side, indices, uvs, arms, poses, shade });
  }
  return { hands, images, steps: keys, spheres };
}

function normalsAndTangents(P, tri, uv, map, welded) {
  const count = P.length / 3;
  const sum = new Float32Array(welded * 3);
  const tan = new Float32Array(count * 3);
  const bit = new Float32Array(count * 3);
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t], b = tri[t + 1], c = tri[t + 2];
    const x1 = P[3 * b] - P[3 * a], y1 = P[3 * b + 1] - P[3 * a + 1], z1 = P[3 * b + 2] - P[3 * a + 2];
    const x2 = P[3 * c] - P[3 * a], y2 = P[3 * c + 1] - P[3 * a + 1], z2 = P[3 * c + 2] - P[3 * a + 2];
    const fx = y1 * z2 - z1 * y2, fy = z1 * x2 - x1 * z2, fz = x1 * y2 - y1 * x2;
    let o = 3 * map[a]; sum[o] += fx; sum[o + 1] += fy; sum[o + 2] += fz;
    o = 3 * map[b]; sum[o] += fx; sum[o + 1] += fy; sum[o + 2] += fz;
    o = 3 * map[c]; sum[o] += fx; sum[o + 1] += fy; sum[o + 2] += fz;
    const du1 = uv[2 * b] - uv[2 * a], dv1 = uv[2 * b + 1] - uv[2 * a + 1];
    const du2 = uv[2 * c] - uv[2 * a], dv2 = uv[2 * c + 1] - uv[2 * a + 1];
    const det = du1 * dv2 - du2 * dv1;
    if (Math.abs(det) < 1e-12) continue;
    const s = det > 0 ? 1 : -1; // only the direction matters; each triangle weighs by its own size
    const ux = (x1 * dv2 - x2 * dv1) * s, uy = (y1 * dv2 - y2 * dv1) * s, uz = (z1 * dv2 - z2 * dv1) * s;
    const vx = (x2 * du1 - x1 * du2) * s, vy = (y2 * du1 - y1 * du2) * s, vz = (z2 * du1 - z1 * du2) * s;
    o = 3 * a; tan[o] += ux; tan[o + 1] += uy; tan[o + 2] += uz; bit[o] += vx; bit[o + 1] += vy; bit[o + 2] += vz;
    o = 3 * b; tan[o] += ux; tan[o + 1] += uy; tan[o + 2] += uz; bit[o] += vx; bit[o + 1] += vy; bit[o + 2] += vz;
    o = 3 * c; tan[o] += ux; tan[o + 1] += uy; tan[o + 2] += uz; bit[o] += vx; bit[o + 1] += vy; bit[o + 2] += vz;
  }
  const normals = new Float32Array(count * 3);
  const tangents = new Float32Array(count * 4);
  for (let v = 0; v < count; v += 1) {
    const w = 3 * map[v];
    const l = Math.sqrt(sum[w] * sum[w] + sum[w + 1] * sum[w + 1] + sum[w + 2] * sum[w + 2]) || 1;
    const nx = sum[w] / l, ny = sum[w + 1] / l, nz = sum[w + 2] / l;
    normals[3 * v] = nx; normals[3 * v + 1] = ny; normals[3 * v + 2] = nz;
    let tx = tan[3 * v], ty = tan[3 * v + 1], tz = tan[3 * v + 2];
    const along = tx * nx + ty * ny + tz * nz;
    tx -= nx * along; ty -= ny * along; tz -= nz * along;
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const side = (ny * tz - nz * ty) * bit[3 * v] + (nz * tx - nx * tz) * bit[3 * v + 1] + (nx * ty - ny * tx) * bit[3 * v + 2];
    tangents[4 * v] = tx; tangents[4 * v + 1] = ty; tangents[4 * v + 2] = tz; tangents[4 * v + 3] = side < 0 ? -1 : 1;
  }
  return { normals, tangents };
}

/** Share of soft light each point keeps, from the other hand, the instrument and its own fingers. */
function occlusion(P, N, rest, balls, body = [[-51, -10, -27], [51, 10, 0]]) {
  const count = P.length / 3;
  const out = new Float32Array(count);
  const n = balls.length;
  const S = new Float32Array(n * 5);
  balls.forEach(([x, y, z, r], i) => S.set([x, y, z, r, 36 * r * r], 5 * i));
  for (let v = 0; v < count; v += 1) {
    const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
    const nx = N[3 * v], ny = N[3 * v + 1], nz = N[3 * v + 2];
    let keep = 1;
    for (let i = 0; i < n * 5; i += 5) {
      const dx = S[i] - x, dy = S[i + 1] - y, dz = S[i + 2] - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > S[i + 4]) continue; // farther than six radii: no visible shade
      const r = S[i + 3], l = Math.sqrt(d2) + 1e-6;
      const h = r / Math.max(l, r * 1.04);
      const facing = (nx * dx + ny * dy + nz * dz) / l * 0.72 + 0.28;
      if (facing > 0) keep *= 1 - Math.min((facing < 1 ? facing : 1) * h * h, 0.9);
    }
    // the instrument, as a box
    const [lo, hi] = body;
    const dx = Math.max(lo[0], Math.min(hi[0], x)) - x, dy = Math.max(lo[1], Math.min(hi[1], y)) - y, dz = Math.max(lo[2], Math.min(hi[2], z)) - z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > 0.3) keep *= 1 - 0.55 * Math.min(1, Math.max(0, (nx * dx + ny * dy + nz * dz) / d * 0.72 + 0.28)) * (6 / (6 + d)) ** 2;
    out[v] = Math.min(1, keep / Math.max(rest[v] / 255, 0.05)) ** 0.85;
  }
  return out;
}

/** A cloth cuff that follows the forearm: rings that hug the arm, plus a margin, running on to the elbow, where it fades out. */
function sleeve(P, arm) {
  const w = arm.slice(0, 3);
  const dl = Math.hypot(arm[3], arm[4], arm[5]);
  const d = [arm[3] / dl, arm[4] / dl, arm[5] / dl];
  let u = [d[2], 0, -d[0]]; // across the arm
  const ul = Math.hypot(...u) || 1;
  u = u.map(x => x / ul);
  const s = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
  const { segments: SEG, rings: RINGS, from: CUFF_FROM, length: CUFF_LEN } = SLEEVE;
  const count = P.length / 3;
  const T = new Float32Array(count), R = new Float32Array(count), A = new Int32Array(count);
  let end = CUFF_FROM;
  for (let v = 0; v < count; v += 1) {
    const q = [P[3 * v] - w[0], P[3 * v + 1] - w[1], P[3 * v + 2] - w[2]];
    const t = q[0] * d[0] + q[1] * d[1] + q[2] * d[2];
    const a = q[0] * u[0] + q[1] * u[1] + q[2] * u[2];
    const b = q[0] * s[0] + q[1] * s[1] + q[2] * s[2];
    T[v] = t; R[v] = Math.hypot(a, b);
    A[v] = Math.floor(((Math.atan2(b, a) / (2 * Math.PI) + 1) % 1) * SEG) % SEG;
    end = Math.max(end, t);
  }
  const radius = [];
  for (let j = 0; j <= RINGS; j += 1) {
    const t = CUFF_FROM + CUFF_LEN * j / RINGS;
    const at = Math.min(t, end - 8);
    const ring = new Float32Array(SEG);
    for (let v = 0; v < count; v += 1) if (Math.abs(T[v] - at) < 10 && R[v] < 60) ring[A[v]] = Math.max(ring[A[v]], R[v]);
    const mean = ring.reduce((m, x) => m + x, 0) / Math.max(1, ring.filter(x => x > 0).length);
    for (let i = 0; i < SEG; i += 1) if (!ring[i]) ring[i] = mean;
    let soft = ring;
    for (let pass = 0; pass < 4; pass += 1) soft = soft.map((x, i) => Math.max(ring[i] * 0.98, (soft[(i + SEG - 1) % SEG] + x * 2 + soft[(i + 1) % SEG]) / 4));
    const flare = 2.6 + (j === 0 ? 1.4 : 0) + Math.max(0, t - end) * 0.03;
    radius.push(soft.map(x => x + flare));
  }
  const total = (RINGS + 1) * SEG;
  const positions = new Float32Array(total * 3), normals = new Float32Array(total * 3);
  for (let j = 0; j <= RINGS; j += 1) {
    const t = CUFF_FROM + CUFF_LEN * j / RINGS;
    for (let i = 0; i < SEG; i += 1) {
      const a = 2 * Math.PI * i / SEG;
      const out = [0, 1, 2].map(k => u[k] * Math.cos(a) + s[k] * Math.sin(a));
      for (let k = 0; k < 3; k += 1) {
        positions[3 * (j * SEG + i) + k] = w[k] + d[k] * t + out[k] * radius[j][i];
        normals[3 * (j * SEG + i) + k] = out[k];
      }
    }
  }
  return { positions, normals };
}

/** 0 at the cuff's edge, 1 at its end near the elbow, for every point of the sleeve. */
function sleeveReach() {
  const { segments, rings } = SLEEVE;
  return Float32Array.from({ length: (rings + 1) * segments }, (_, i) => Math.floor(i / segments) / rings);
}

function sleeveIndices() {
  const { segments: SEG, rings: RINGS } = SLEEVE;
  const out = new Uint16Array(RINGS * SEG * 6);
  let n = 0;
  for (let j = 0; j < RINGS; j += 1) {
    for (let i = 0; i < SEG; i += 1) {
      const a = j * SEG + i, b = j * SEG + (i + 1) % SEG, c = a + SEG, d = b + SEG;
      out.set([a, b, d, a, d, c], n);
      n += 6;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Motion: which cup openness to show, and when
// ---------------------------------------------------------------------------------------------

/**
 * Cup motion controller. `value` is the openness of the cup, 0 (closed hold) → 1 (cup open).
 * The spring below rounds the turns, so the wah target is a plain triangle wave.
 *  hold / open   rest at the end poses       manual   follows a chosen value
 *  wah           looping open ↔ closed (one cycle per second × speed)
 * Moves are critically damped, so switching modes never snaps and never overshoots.
 */
export class HandMotion {
  constructor({ smooth = true } = {}) {
    this.smooth = smooth;
    this.mode = 'hold';
    this.manual = 0;
    this.speed = 1;
    this.phase = 0;
    this.value = 0;
    this.velocity = 0;
    this.target = 0;
  }

  /** @param {{mode?: string, manual?: number, speed?: number}} next  manual is 0..1 */
  configure({ mode = this.mode, manual = this.manual, speed = this.speed } = {}) {
    check(HAND_MOTIONS.includes(mode), '손 동작 종류');
    this.manual = clamp(Number.isFinite(manual) ? manual : 0, 0, 1);
    this.speed = clamp(Number.isFinite(speed) ? speed : 1, SPEED_RANGE[0], SPEED_RANGE[1]);
    if (mode === 'wah' && this.mode !== 'wah') {
      // Join the wave on its rising edge at the current opening, so nothing jumps.
      this.phase = clamp(this.value, 0, 1) / 2;
    }
    this.mode = mode;
    this.target = this.#targetFor(mode);
    if (!this.smooth && mode !== 'wah') { this.value = this.target; this.velocity = 0; }
  }

  #targetFor(mode) {
    if (mode === 'open') return 1;
    if (mode === 'manual') return this.manual;
    if (mode === 'wah') return 1 - Math.abs(2 * this.phase - 1);
    return 0;
  }

  /** Advance by `dt` seconds. Returns true while anything is still moving. */
  update(dt) {
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (this.mode === 'wah') this.phase = (this.phase + step * WAH_HZ * this.speed) % 1;
    this.target = this.#targetFor(this.mode);
    if (!this.smooth) {
      this.value = this.target;
      this.velocity = 0;
    } else if (step > 0) {
      // Critically damped spring, solved exactly so any frame time is stable.
      const omega = this.mode === 'wah' ? 40 : 11;
      const offset = this.value - this.target;
      const carry = this.velocity + omega * offset;
      const decay = Math.exp(-omega * step);
      this.value = this.target + (offset + carry * step) * decay;
      this.velocity = (carry - omega * (offset + carry * step)) * decay;
      if (this.mode !== 'wah' && Math.abs(this.value - this.target) < 5e-4 && Math.abs(this.velocity) < 5e-3) {
        this.value = this.target;
        this.velocity = 0;
      }
    }
    this.value = clamp(this.value, 0, 1);
    return this.active;
  }

  get active() {
    return this.mode === 'wah' || Math.abs(this.value - this.target) > 1e-6 || Math.abs(this.velocity) > 1e-6;
  }
}

// ---------------------------------------------------------------------------------------------
// Everything the viewer needs on the CPU side
// ---------------------------------------------------------------------------------------------

export class HandScene {
  /** @param {Awaited<ReturnType<typeof loadHandAsset>>} asset */
  constructor(asset, { smooth = true } = {}) {
    check(asset?.hands?.length === 2 && asset.steps >= 2, '구성');
    this.asset = asset;
    this.motion = new HandMotion({ smooth });
    // What is on screen: the stored steps stay untouched, these arrays are what the GPU gets.
    this.hands = asset.hands.map(({ side, indices, uvs, poses, shade }) => {
      const [first] = poses;
      const moves = poses.length > 1;
      return {
        side, indices, uvs, poses, shade, moves,
        /** Arrays that change with the opening. */
        changes: moves ? ['positions', 'normals', 'tangents', 'occ'] : ['occ'],
        positions: first.positions.slice(), normals: first.normals.slice(), tangents: first.tangents.slice(), occ: shade[0].slice(),
        sleeve: { positions: first.sleeve.positions.slice(), normals: first.sleeve.normals.slice(), occ: sleeveReach(), indices: sleeveIndices() },
      };
    });
    this.applied = 0;
    /** Goes up whenever the arrays change, so the renderer knows when to send them again. */
    this.version = 1;
  }

  get openness() {
    return this.applied;
  }

  /** Both hands as balls, [x, y, z, radius] in millimetres, at the present opening. They shade the face. */
  get balls() {
    const { left, right } = this.asset.spheres;
    const x = this.applied * (right.length - 1);
    const i = Math.min(Math.floor(x), right.length - 2);
    return [...left, ...right[i].map((ball, k) => ball.map((n, c) => n + (right[i + 1][k][c] - n) * (x - i)))];
  }

  configure(options) {
    this.motion.configure(options);
  }

  /** Advance the motion by `dt` seconds and pose the hands. Returns true while they are still moving. */
  update(dt) {
    const active = this.motion.update(dt);
    if (this.motion.value !== this.applied) this.setOpenness(this.motion.value);
    return active;
  }

  /** Cup openness 0 (closed hold) → 1 (open): between two stored steps the points move along a straight line. */
  setOpenness(openness) {
    this.applied = clamp(Number.isFinite(openness) ? openness : 0, 0, 1);
    const x = this.applied * (this.asset.steps - 1);
    const i = Math.min(Math.floor(x), this.asset.steps - 2);
    const t = x - i;
    const mix = (out, a, b) => { for (let k = 0; k < out.length; k += 1) out[k] = a[k] + (b[k] - a[k]) * t; };
    for (const hand of this.hands) {
      mix(hand.occ, hand.shade[i], hand.shade[i + 1]);
      if (!hand.moves) continue;
      const [a, b] = [hand.poses[i], hand.poses[i + 1]];
      for (const name of ['positions', 'normals', 'tangents']) mix(hand[name], a[name], b[name]);
      for (const name of ['positions', 'normals']) mix(hand.sleeve[name], a.sleeve[name], b.sleeve[name]);
    }
    this.version += 1;
    return this.applied;
  }
}
