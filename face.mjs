// The player's head at real size, with the lips closed around the instrument. The shape is the project's common head; the
// mouth was solved beforehand for every hole of both instruments and is stored as a few shapes that are mixed here. Then
// the surface is rounded off by one step of subdivision and gets its normals. Nothing here touches the DOM or WebGL, so
// it runs in Node. Drawing lives in face-gl.mjs.
//
// The head's own space: millimetres, +x the model's left, +y up, +z to the front. headMatrix() turns it toward the
// instrument and puts the lips at the hole. "Mouth space" has the same axes but starts at the centre of the hole.
import { gunzip, pacer, readAsset, unpack } from './packed.mjs';

/** Millimetres between the lips and the instrument while no hole is chosen. */
export const AWAY = 21;
/** Seconds: from waiting to playing, one blink, and how quickly the cheeks follow the breath. */
export const APPROACH = 0.5;
export const BLINK = 0.23;
const BREATH_LAG = 0.17;
/** Points of the shade that the hands throw on the face are worked out from this many balls. */
export const BALLS = 40;
/** The see-through roll of the inner lips: half width and half height of its opening, and points around by rows across. */
export const OPENING = Object.freeze([5.6, 4.8]);
const LASH_ROWS = 3;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const check = (condition, field) => {
  if (!condition) throw new TypeError(`얼굴 모델 데이터 오류: ${field}`);
};

// ---------------------------------------------------------------------------------------------
// Loading: everything that stays the same while the face moves is worked out once, here
// ---------------------------------------------------------------------------------------------

/**
 * Phones get the smaller picture of the skin. The single-file build carries one of the two, and uses it everywhere.
 * @param {{small?: boolean, files?: Record<string, string>|null, signal?: AbortSignal}} [options] files: see readAsset
 */
export async function loadFace({ small = false, files, signal } = {}) {
  const wanted = `face/skin-color${small ? '-small' : ''}.webp`;
  const color = files && !Object.hasOwn(files, wanted) ? 'face/skin-color.webp' : wanted;
  const [packed, ...pictures] = await Promise.all(
    ['face/face.txt', color, 'face/skin-kind.webp', 'face/skin-detail.webp', 'face/hair.webp'].map(path => readAsset(path, { files, signal })));
  const [skin, kind, detail, hair] = pictures.map(bytes => ({ mime: 'image/webp', bytes }));
  return prepareFace(unpack(await gunzip(packed)), { skin, kind, detail, hair });
}

/**
 * One round of Loop subdivision as a table: every point of the fine surface is a weighted mean of a few points of the
 * coarse one. The first n points are the coarse ones, moved; then comes one point for each edge, in the order of its ends.
 * @param {ArrayLike<number>} T corners of the triangles
 * @param {number} n points of the coarse surface
 */
export function subdivision(T, n) {
  const keys = new Uint32Array(T.length); // of the edge from each corner to the next one of its triangle
  for (let t = 0; t < T.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const a = T[t + k], b = T[t + (k + 1) % 3];
      keys[t + k] = a < b ? a * n + b : b * n + a;
    }
  }
  const sorted = keys.slice().sort();
  const edges = sorted.filter((key, i) => !i || key !== sorted[i - 1]);
  const number = key => { // its place in the sorted list
    let low = 0, high = edges.length - 1;
    while (low < high) { const middle = (low + high) >> 1; if (edges[middle] < key) low = middle + 1; else high = middle; }
    return low;
  };
  const edge = new Uint16Array(keys.length);
  const uses = new Uint8Array(edges.length), near = new Uint8Array(n), rim = new Uint8Array(n);
  for (let i = 0; i < keys.length; i += 1) uses[edge[i] = number(keys[i])] += 1;
  const ends = new Uint16Array(edges.length * 2);
  for (let e = 0; e < edges.length; e += 1) {
    const a = Math.floor(edges[e] / n), b = edges[e] % n;
    ends[2 * e] = a; ends[2 * e + 1] = b;
    near[a] += 1; near[b] += 1;
    if (uses[e] === 1) { rim[a] += 1; rim[b] += 1; }
  }
  const count = n + edges.length;
  const start = new Uint32Array(count + 1);
  for (let v = 0; v < n; v += 1) start[v + 1] = start[v] + 1 + (rim[v] || near[v]);
  for (let e = 0; e < edges.length; e += 1) start[n + e + 1] = start[n + e] + (uses[e] === 1 ? 2 : 4);
  const from = new Uint16Array(start[count]), weight = new Float32Array(start[count]);
  const next = start.slice();
  const put = (point, v, w) => { from[next[point]] = v; weight[next[point]] = w; next[point] += 1; };
  const share = v => (near[v] === 3 ? 3 / 16 : 3 / (8 * near[v]));
  for (let v = 0; v < n; v += 1) put(v, v, !near[v] ? 1 : rim[v] ? 3 / 4 : 1 - near[v] * share(v));
  for (let e = 0; e < edges.length; e += 1) {
    const a = ends[2 * e], b = ends[2 * e + 1], open = uses[e] === 1;
    put(n + e, a, open ? 1 / 2 : 3 / 8);
    put(n + e, b, open ? 1 / 2 : 3 / 8);
    if (!rim[a]) put(a, b, share(a)); else if (open) put(a, b, 1 / 8);
    if (!rim[b]) put(b, a, share(b)); else if (open) put(b, a, 1 / 8);
  }
  const middle = new Uint16Array(T.length); // the fine point on the edge that starts at each corner
  for (let t = 0; t < T.length; t += 3) {
    for (let k = 0; k < 3; k += 1) {
      const e = edge[t + k];
      middle[t + k] = n + e;
      if (uses[e] > 1) put(n + e, T[t + (k + 2) % 3], 1 / 8);
    }
  }
  return { count, start, from, weight, ends, middle };
}

/** The points that the GPU gets: one per fine point, and two along the seams of the pictures. */
function drawnPoints(tri, map, uv, net) {
  const base = map.length;
  const surface = Array.from(map), u = [], v = [];
  for (let i = 0; i < base; i += 1) { u.push(uv[2 * i]); v.push(uv[2 * i + 1]); }
  // the half-way point of an edge is shared, unless its two sides lie in different places of the picture
  const known = new Float64Array(net.count), at = new Uint16Array(net.count), seams = new Map();
  const half = corner => {
    const t = corner - corner % 3, a = tri[corner], b = tri[t + (corner + 1) % 3], i = net.middle[corner];
    const key = (a < b ? a * base + b : b * base + a) + 1;
    if (known[i] === key) return at[i];
    if (known[i] && seams.has(key)) return seams.get(key);
    const point = surface.length;
    surface.push(i);
    u.push((u[a] + u[b]) >> 1); v.push((v[a] + v[b]) >> 1);
    if (known[i]) seams.set(key, point); else { known[i] = key; at[i] = point; }
    return point;
  };
  const indices = new Uint16Array(tri.length * 4);
  for (let t = 0; t < tri.length; t += 3) {
    const a = tri[t], b = tri[t + 1], c = tri[t + 2], x = half(t), y = half(t + 1), z = half(t + 2);
    indices.set([a, x, z, b, y, x, c, z, y, x, y, z], 4 * t);
  }
  return { surface: Uint16Array.from(surface), indices, u, v };
}

/** What has to be worked out again when the given coarse points move. */
function region(mask, net, corners, around) {
  const moved = [];
  const isMoved = new Uint8Array(net.count);
  for (let i = 0; i < net.count; i += 1) {
    for (let j = net.start[i]; j < net.start[i + 1]; j += 1) {
      if (mask[net.from[j]]) { isMoved[i] = 1; moved.push(i); break; }
    }
  }
  const triangles = [], isTurned = new Uint8Array(net.count);
  for (let t = 0; t < corners.length; t += 3) {
    if (!isMoved[corners[t]] && !isMoved[corners[t + 1]] && !isMoved[corners[t + 2]]) continue;
    triangles.push(t);
    for (let k = 0; k < 3; k += 1) isTurned[corners[t + k]] = 1;
  }
  const turned = [];
  for (let i = 0; i < net.count; i += 1) if (isTurned[i] && around.start[i + 1] > around.start[i]) turned.push(i);
  return { moved: Uint16Array.from(moved), triangles: Uint32Array.from(triangles), turned: Uint16Array.from(turned), isTurned };
}

/** Unpacks the stored shapes and builds the tables, with pauses so that the page can draw and answer in between. */
export async function prepareFace({ head, buffers }, images = null) {
  const pause = pacer();
  const { verts, fine, points, tris, step, shapes, dim, places } = head;
  check(head.kind === 'real-face' && verts > 0 && step > 0, '구성');
  const { pos, tri, map, uv } = buffers;
  check(pos?.length === verts * 3, '형태');
  check(tri?.length === tris * 3 && tri.every(i => i < points), '삼각형');
  check(map?.length === points && map.every(i => i < verts), '이음새');
  check(uv?.length === points * 2, '피부 좌표');
  const net = subdivision(tri.map(i => map[i]), verts);
  check(net.count === fine, '세분');
  await pause();
  for (const name of ['ao', 'key', 'lip', 'side']) check(buffers[name]?.length === fine, name);

  const drawn = drawnPoints(tri, map, uv, net);
  const corners = drawn.indices.map(i => drawn.surface[i]);
  const around = { start: new Uint32Array(fine + 1), list: new Uint32Array(corners.length) };
  for (const i of corners) around.start[i + 1] += 1;
  for (let i = 0; i < fine; i += 1) around.start[i + 1] += around.start[i];
  const next = around.start.slice();
  corners.forEach((i, k) => { around.list[next[i]] = k - k % 3; next[i] += 1; });
  await pause();

  // the stored shapes
  const { shape_step: steps, shape_move: moves } = buffers;
  const list = {};
  let row = 0;
  for (const [name, count] of shapes) {
    const at = new Uint16Array(count), move = new Float32Array(count * 3);
    for (let i = 0, v = 0; i < count; i += 1) {
      at[i] = v += steps[row + i];
      for (let k = 0; k < 3; k += 1) move[3 * i + k] = moves[3 * (row + i) + k] * step;
    }
    check(count > 0 && at.every(v => v < verts), `모양 ${name}`);
    list[name] = { at, move };
    row += count;
  }
  check(row === steps?.length && row * 3 === moves?.length && list.blink, '모양');
  for (const [id, { inner, outer }] of Object.entries(places)) check(list[`${id}/mid`] && inner > 0 && outer > inner, `악기 ${id}`);

  // which points of the coarse surface change their shade when the instrument is at the mouth
  const dimAt = new Uint16Array(buffers.dim_step.length), dims = {};
  for (let i = 0, v = 0; i < dimAt.length; i += 1) dimAt[i] = v += buffers.dim_step[i];
  dim.forEach((name, i) => { dims[name] = buffers.dim.subarray(i * dimAt.length, (i + 1) * dimAt.length); });
  check(buffers.dim.length === dim.length * dimAt.length && dimAt.every(v => v < verts), '음영');

  // the two eyes: rims, the skin that follows them, and where the lashes grow
  const eyes = ['L', 'R'].map(side => {
    const get = name => buffers[name + side];
    const eye = { centre: head.eyes[side], radius: head.eyes.radius, out: side === 'L' ? 1 : -1, rim: get('loop'), root: get('root'), upper: get('rimup'), along: get('rimt'),
      hug: get('hug'), near: get('near'), nearRim: get('neark'), nearShare: get('nearf'), fineRim: get('fine') };
    check(eye.rim?.length > 0 && eye.fineRim?.length === eye.rim.length * 2 && eye.near?.length === eye.nearRim?.length, '눈');
    return eye;
  });

  await pause();
  const mouthMask = new Uint8Array(verts), lidMask = new Uint8Array(verts);
  for (const [name, { at }] of Object.entries(list)) for (const v of at) (name === 'blink' ? lidMask : mouthMask)[v] = 1;
  for (const { rim, near } of eyes) for (const v of [...rim, ...near]) lidMask[v] = 1;
  const mouth = region(mouthMask, net, corners, around), lids = region(lidMask, net, corners, around);
  mouth.coarse = Uint16Array.from(mouthMask.keys()).filter(v => mouthMask[v]);
  lids.coarse = Uint16Array.from(lidMask.keys()).filter(v => lidMask[v]);

  await pause();
  // Points that move together lie together, so that only their part of a buffer has to be sent again: first the still
  // ones, then the mouth, what moves with both, and the lids.
  const count = drawn.surface.length, groups = [[], [], [], []];
  drawn.surface.forEach((i, d) => groups[lids.isTurned[i] ? (mouth.isTurned[i] ? 2 : 3) : mouth.isTurned[i] ? 1 : 0].push(d));
  const place = new Uint16Array(count), surface = new Uint16Array(count), uvs = new Uint16Array(count * 2);
  groups.flat().forEach((d, i) => { place[d] = i; surface[i] = drawn.surface[d]; uvs[2 * i] = drawn.u[d]; uvs[2 * i + 1] = drawn.v[d]; });
  const [still, first, shared] = groups.map(list => list.length);
  mouth.range = [still, still + first + shared];
  lids.range = [still + first, count];

  const hair = {
    positions: Float32Array.from(buffers.hair_pos, x => x * step), uvs: buffers.hair_uv, indices: buffers.hair_tri, normals: buffers.hair_nor,
    tones: Uint8Array.from({ length: head.hair * 4 }, (_, i) => [buffers.hair_ao[i >> 2], 255, 0, 0][i % 4]),
  };
  check(hair.positions.length === head.hair * 3 && hair.normals.length === head.hair * 3 && hair.indices.every(i => i < head.hair), '머리카락');

  return {
    head, images, places, net, around, corners, surface, uvs, eyes, mouth, lids, hair,
    indices: drawn.indices.map(d => place[d]), rest: Float32Array.from(pos, x => x * step), shapes: list, dimAt, dims,
    ao: buffers.ao, key: buffers.key, lip: buffers.lip, side: buffers.side, edge: { ends: buffers.edge_i, share: Float32Array.from(buffers.edge_w, x => x / 65535) },
  };
}

// ---------------------------------------------------------------------------------------------
// Where the head is, and which shapes make the mouth
// ---------------------------------------------------------------------------------------------

/**
 * Puts the head in front of the instrument, in scene units: turned to face it, nodding a little, the lips at the hole.
 * @param {{pose:{theta:number,ty:number,tz:number}, seam:number[]}} head
 * @param {number} unit scene units per millimetre
 * @param {number[]} hole centre of the hole at the mouth, in scene units
 */
export function headMatrix({ pose, seam }, unit, [x, y, z]) {
  const angle = pose.theta * Math.PI / 180, c = Math.cos(angle) * unit, s = Math.sin(angle) * unit;
  const [, sy, sz] = seam;
  return Float32Array.of(-unit, 0, 0, 0, 0, c, -s, 0, 0, -s, -c, 0,
    x, y + pose.ty * unit - sy * c + sz * s, z + pose.tz * unit + sy * s + sz * c, 1);
}

/** Stored shapes on the way from the last inner hole (0) to the outermost one (1), as thousandths in their names. */
const WAY = [0.25, 0.375, 0.5, 0.75, 0.875, 1];

/**
 * Which stored shapes make the mouth, and how much of each. Along the middle of the instrument the lips look the same
 * everywhere; on the way to the outer holes they slide around its end.
 * @param {{inner:number, outer:number}} place the last inner hole and the outermost one, in millimetres from the middle
 * @param {number} x which place of the instrument is at the mouth, + toward the player's right
 * @param {number} air -1 drawing, 0, 1 blowing
 * @returns {{list: [string, number][], side: 'A'|'G', end: number}} end: 0 in the middle, 1 at the outermost hole
 */
export function mouthMix({ inner, outer }, x, air = 0) {
  const side = x < 0 ? 'A' : 'G';
  const way = clamp((Math.abs(x) - inner) / (outer - inner), 0, 1);
  const list = [['mid', 1]];
  let end = 0;
  if (way > WAY[0]) {
    let k = 0;
    while (k < WAY.length - 2 && way > WAY[k + 1]) k += 1;
    const t = (way - WAY[k]) / (WAY[k + 1] - WAY[k]);
    if (k > 0) list.push([side + WAY[k] * 1000, 1 - t]);
    list.push([side + WAY[k + 1] * 1000, t]);
    end = (way - WAY[0]) / (1 - WAY[0]);
  }
  const strength = Math.min(1, Math.abs(air));
  if (strength > 0.001) {
    const breath = air > 0 ? '_blow' : '_draw';
    if (end < 1) list.push(['mid' + breath, strength * (1 - end)]);
    if (end > 0) list.push([side + breath, strength * end]);
  }
  return { list, side, end };
}

/** How far the lids are down during a blink, 0 as at rest .. 1 shut. t: share of the blink that has passed. */
export const blinkAt = t => smooth(0, 1, t < 0.3 ? t / 0.3 : t < 0.42 ? 1 : 1 - (t - 0.42) / 0.58);

/**
 * The balls that shade the face: those of the hands that are nearest to the nose, the cheeks and the chin.
 * @param {number[][]} balls [x, y, z, radius] in millimetres from the middle of the instrument, x to the player's right
 * @param {number} x place of the mouth along the instrument
 * @returns {Float32Array} four numbers per ball; unused ones have no radius
 */
export function nearestBalls(balls, x) {
  const spots = [[0, 14, 4, 12], [0, 34, -8, 12], [38, 0, 40, 20], [-38, 0, 40, 20]];
  const out = new Float32Array(BALLS * 4);
  balls.map(ball => [Math.min(...spots.map(([p, q, r, s]) => Math.hypot(ball[0] - x - p, ball[1] - q, ball[2] - r) - ball[3] - s)), ball])
    .sort(([a], [b]) => a - b).slice(0, BALLS).forEach(([, ball], i) => out.set(ball, 4 * i));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Everything the viewer needs on the CPU side
// ---------------------------------------------------------------------------------------------

export class FaceScene {
  /** @param {ReturnType<typeof prepareFace>} asset */
  constructor(asset, { smooth: moves = true } = {}) {
    check(asset?.head?.kind === 'real-face', '구성');
    this.asset = asset;
    /** False with the system setting for less motion: everything takes its new place at once. */
    this.smooth = moves;
    const { net, surface, eyes, edge } = asset;
    this.coarse = asset.rest.slice();
    this.offsets = new Float32Array(asset.rest.length); // what the mouth shapes add
    this.fine = new Float32Array(net.count * 3);
    this.flat = new Float32Array(asset.corners.length); // the normal of each triangle, not yet of length one
    this.positions = new Float32Array(surface.length * 3);
    this.normals = new Float32Array(surface.length * 3);
    /** Four bytes per point: open to soft light, open to the main lamp, red of the lips, and 128 + 20 x the millimetres outside the line where the lips seal. */
    this.tones = new Uint8Array(surface.length * 4);
    surface.forEach((i, d) => { this.tones[4 * d + 2] = asset.lip[i]; this.tones[4 * d + 3] = asset.side[i]; });
    this.lashes = eyes.map(({ fineRim }) => lashStrip(fineRim.length));
    /** Angles of the lids around each eyeball: upper rim, lower rim, inner corner, outer corner. */
    this.lidAngles = eyes.map(() => [0.3, -0.2, -0.6, 0.6]);
    this.ring = new LipRing(edge);
    /** These go up whenever a part changes, so the renderer knows what to send again. */
    this.versions = { mouth: 0, lids: 0, tones: 0 };

    this.instrument = null;
    this.at = 0; // mm along the instrument
    this.held = 0; // 0 waiting behind the instrument .. 1 at the hole
    this.air = 0;
    this.airGoal = 0;
    this.lid = 0;
    this.blinkTime = null;
    this.way = null;
    this.look = '';
    const all = new Uint8Array(asset.rest.length / 3).fill(1);
    this.everything = region(all, net, asset.corners, asset.around);
    this.#mouth();
    this.#lids();
    this.#surface(this.everything, [0, surface.length]);
    this.#hang();
    this.#dim();
  }

  /** Change the instrument. The player lets go of the old one and waits. */
  setInstrument(id) {
    if (this.instrument === id) return;
    this.instrument = Object.hasOwn(this.asset.places, id) ? id : null;
    this.way = null;
    this.at = 0;
    this.held = 0;
    this.#move(true, false);
    this.#dim();
  }

  /** Go to a place of the instrument, in millimetres from its middle, or (null) wait behind it. */
  moveTo(x, { jump = false } = {}) {
    const goal = Number.isFinite(x) && this.instrument ? { at: x, held: 1 } : { at: 0, held: 0 };
    const now = this.way?.to ?? this;
    if (now.at === goal.at && now.held === goal.held) return;
    if (jump || !this.smooth) {
      this.way = null;
      this.#place(goal.at, goal.held);
      return;
    }
    const slide = 0.22 + Math.abs(goal.at - this.at) * 0.0055;
    this.way = { from: { at: this.at, held: this.held }, to: goal, time: 0, length: goal.held === this.held ? slide : Math.max(APPROACH, slide) };
  }

  /** @param {number} goal -1 drawing, 0, 1 blowing */
  breathe(goal, { jump = false } = {}) {
    this.airGoal = clamp(Number.isFinite(goal) ? goal : 0, -1, 1);
    if ((jump || !this.smooth) && this.air !== this.airGoal) {
      this.air = this.airGoal;
      this.#move(true, false);
    }
  }

  /** Shut and open the eyes once. */
  blink() {
    if (this.smooth && this.blinkTime === null) this.blinkTime = 0;
  }

  get moving() {
    return this.way !== null || this.air !== this.airGoal || this.blinkTime !== null;
  }

  /** Millimetres that the lips are still away from the instrument. */
  get distance() {
    return AWAY * (1 - this.held);
  }

  /** Advance by `dt` seconds. Returns true while anything is still moving. */
  update(dt) {
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.1);
    let mouth = false, lids = false;
    if (this.way) {
      const { from, to, length } = this.way;
      this.way.time += step;
      const t = smooth(0, 1, this.way.time / length);
      [this.at, this.held] = [mix(from.at, to.at, t), mix(from.held, to.held, t)];
      if (this.way.time >= length) { this.way = null; [this.at, this.held] = [to.at, to.held]; }
      mouth = true;
    }
    if (this.air !== this.airGoal && step > 0) {
      const rest = (this.air - this.airGoal) * Math.exp(-step / BREATH_LAG);
      this.air = Math.abs(rest) < 0.004 ? this.airGoal : this.airGoal + rest;
      mouth = true;
    }
    if (this.blinkTime !== null) {
      this.blinkTime += step;
      const lid = this.blinkTime >= BLINK ? 0 : blinkAt(this.blinkTime / BLINK);
      if (this.blinkTime >= BLINK) this.blinkTime = null;
      if (lid !== this.lid) { this.lid = lid; lids = true; }
    }
    if (mouth || lids) this.#move(mouth, lids);
    if (mouth) this.#dim();
    return this.moving;
  }

  #place(at, held) {
    this.at = at;
    this.held = held;
    this.#move(true, false);
    this.#dim();
  }

  #move(mouthMoved, lids) {
    const { asset } = this;
    const look = this.instrument && this.grip > 0 ? `${this.instrument} ${this.grip} ${mouthMix(asset.places[this.instrument], this.at, this.air * this.held).list}` : '';
    const mouth = mouthMoved && look !== this.look; // along the middle of the instrument only the head's place changes
    if (!mouth && !lids) return;
    if (mouth) {
      this.look = look;
      this.#mouth();
      this.#surface(asset.mouth, asset.mouth.range);
      this.versions.mouth += 1;
    }
    if (lids || (mouth && asset.lids.range[0] < asset.mouth.range[1])) { // the cheeks reach the lower lids
      this.#lids();
      this.#surface(asset.lids, asset.lids.range);
      this.versions.lids += 1;
    }
    this.#hang();
  }

  /** The lips open on the way to the instrument and are in shape before they touch it. */
  get grip() {
    return smooth(0, 0.6, this.held);
  }

  #mouth() {
    const { asset, offsets, coarse } = this;
    const grip = this.instrument ? this.grip : 0;
    const { rest, mouth: { coarse: part } } = asset;
    for (let i = 0; i < part.length; i += 1) { const v = 3 * part[i]; offsets[v] = 0; offsets[v + 1] = 0; offsets[v + 2] = 0; }
    if (grip > 0) {
      for (const [name, share] of mouthMix(asset.places[this.instrument], this.at, this.air * this.held).list) {
        const { at, move } = asset.shapes[`${this.instrument}/${name}`];
        const w = share * grip;
        for (let i = 0; i < at.length; i += 1) {
          const v = 3 * at[i], m = 3 * i;
          offsets[v] += w * move[m]; offsets[v + 1] += w * move[m + 1]; offsets[v + 2] += w * move[m + 2];
        }
      }
    }
    for (let i = 0; i < part.length; i += 1) {
      const v = 3 * part[i];
      coarse[v] = rest[v] + offsets[v]; coarse[v + 1] = rest[v + 1] + offsets[v + 1]; coarse[v + 2] = rest[v + 2] + offsets[v + 2];
    }
  }

  /** The lids rest on the eyeball: their rims are moved along its radius, and the skin nearby follows. */
  #lids() {
    const { asset, offsets, coarse, lid } = this;
    const { rest, lids: { coarse: part } } = asset;
    for (let i = 0; i < part.length; i += 1) {
      const v = 3 * part[i];
      coarse[v] = rest[v] + offsets[v]; coarse[v + 1] = rest[v + 1] + offsets[v + 1]; coarse[v + 2] = rest[v + 2] + offsets[v + 2];
    }
    if (lid > 0) {
      const { at, move } = asset.shapes.blink;
      for (let i = 0; i < at.length; i += 1) for (let k = 0; k < 3; k += 1) coarse[3 * at[i] + k] += lid * move[3 * i + k];
    }
    for (const { centre, radius, rim, hug, near, nearRim, nearShare } of asset.eyes) {
      const shift = new Float32Array(rim.length * 3);
      for (let i = 0; i < rim.length; i += 1) {
        const v = 3 * rim[i], d = [0, 1, 2].map(k => coarse[v + k] - centre[k]), l = Math.hypot(...d);
        const out = Math.max(hug[i] * (radius + 0.12 - l), radius + 0.05 - l);
        for (let k = 0; k < 3; k += 1) shift[3 * i + k] = d[k] / l * out;
      }
      for (let i = 0; i < near.length; i += 1) for (let k = 0; k < 3; k += 1) coarse[3 * near[i] + k] += shift[3 * nearRim[i] + k] * nearShare[i];
      for (let i = 0; i < rim.length; i += 1) for (let k = 0; k < 3; k += 1) coarse[3 * rim[i] + k] += shift[3 * i + k];
    }
  }

  /** Fine points, normals and the arrays for the GPU, for one part of the face. */
  #surface({ moved, triangles, turned, isTurned }, [begin, end]) {
    const { coarse, fine, flat, positions, normals } = this;
    const { net: { start, from, weight }, corners, around, surface } = this.asset;
    for (let m = 0; m < moved.length; m += 1) {
      const i = moved[m];
      let x = 0, y = 0, z = 0;
      for (let j = start[i]; j < start[i + 1]; j += 1) {
        const v = 3 * from[j], w = weight[j];
        x += w * coarse[v]; y += w * coarse[v + 1]; z += w * coarse[v + 2];
      }
      fine[3 * i] = x; fine[3 * i + 1] = y; fine[3 * i + 2] = z;
    }
    for (let m = 0; m < triangles.length; m += 1) {
      const t = triangles[m], a = 3 * corners[t], b = 3 * corners[t + 1], c = 3 * corners[t + 2];
      const ux = fine[b] - fine[a], uy = fine[b + 1] - fine[a + 1], uz = fine[b + 2] - fine[a + 2];
      const vx = fine[c] - fine[a], vy = fine[c + 1] - fine[a + 1], vz = fine[c + 2] - fine[a + 2];
      flat[t] = uy * vz - uz * vy; flat[t + 1] = uz * vx - ux * vz; flat[t + 2] = ux * vy - uy * vx;
    }
    const round = (this.round ??= new Float32Array(fine.length));
    for (let m = 0; m < turned.length; m += 1) {
      const i = turned[m];
      let x = 0, y = 0, z = 0;
      for (let j = around.start[i]; j < around.start[i + 1]; j += 1) {
        const t = around.list[j];
        x += flat[t]; y += flat[t + 1]; z += flat[t + 2];
      }
      const l = Math.sqrt(x * x + y * y + z * z) || 1;
      round[3 * i] = x / l; round[3 * i + 1] = y / l; round[3 * i + 2] = z / l;
    }
    for (let d = begin; d < end; d += 1) {
      const i = surface[d], a = 3 * i, b = 3 * d;
      if (!isTurned[i]) continue;
      positions[b] = fine[a]; positions[b + 1] = fine[a + 1]; positions[b + 2] = fine[a + 2];
      normals[b] = round[a]; normals[b + 1] = round[a + 1]; normals[b + 2] = round[a + 2];
    }
  }

  /** What hangs from the surface: lashes, the angles of the lids, the roll of the inner lips. */
  #hang() {
    const { asset, coarse, fine } = this;
    asset.eyes.forEach((eye, i) => { this.lidAngles[i] = growLashes(this.lashes[i], eye, coarse, fine); });
    if (this.held > 0.6) this.ring.update(fine, asset.head);
  }

  /** Soft shade and the shadow of the main lamp, with the instrument at the mouth. */
  #dim() {
    const { asset, tones, held } = this;
    const { surface, net: { ends }, dimAt, dims } = asset;
    const n = asset.rest.length / 3;
    const parts = [];
    if (this.instrument && held > 0) {
      const { side, end } = mouthMix(asset.places[this.instrument], this.at);
      const get = place => ['ao', 'key'].map(name => dims[`${this.instrument}/${place}/${name}`]);
      parts.push([get('mid'), held * (1 - end)], [get(side), held * end]);
    }
    const key = parts.map(([, share]) => share).join();
    if (key === this.dimmed) return;
    this.dimmed = key;
    const change = [new Float32Array(n), new Float32Array(n)];
    for (const [pair, share] of parts) {
      if (share > 0) pair.forEach((values, c) => { for (let i = 0; i < dimAt.length; i += 1) change[c][dimAt[i]] += values[i] * share * 255 / 127; });
    }
    const own = [asset.ao, asset.key];
    for (let d = 0; d < surface.length; d += 1) {
      const i = surface[d];
      for (let c = 0; c < 2; c += 1) {
        const add = i < n ? change[c][i] : (change[c][ends[2 * (i - n)]] + change[c][ends[2 * (i - n) + 1]]) / 2;
        tones[4 * d + c] = clamp(Math.round(own[c][i] + add), 0, 255);
      }
    }
    this.versions.tones += 1;
  }
}

// ---------------------------------------------------------------------------------------------
// Lashes and inner lips, which the head does not have of its own
// ---------------------------------------------------------------------------------------------

/** A picture of lashes, one byte per point: tapered, slightly curved hairs that grow from the last row upward. */
export function lashPicture(width = 512, height = 128) {
  const picture = new Uint8Array(width * height);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 150; i += 1) {
    const x = random(), length = 60 + random() * 62, lean = (random() - 0.5) * 46 + (x - 0.5) * 30, thick = 1.2 + random() * 1.6;
    for (let row = 0; row < length; row += 1) {
      const t = row / length, middle = x * width + lean * t * t, half = thick * (1 - t * 0.85) / 2, ink = 0.9 * (1 - t * 0.35);
      for (let q = Math.floor(middle - half - 1); q <= Math.ceil(middle + half + 1); q += 1) {
        const cover = clamp(half + 0.5 - Math.abs(q + 0.5 - middle), 0, 1) * ink;
        const at = (height - 1 - row) * width + (q % width + width) % width;
        picture[at] = Math.round(255 * (1 - (1 - picture[at] / 255) * (1 - cover)));
      }
    }
  }
  return { width, height, picture };
}

function lashStrip(length) {
  const uvs = new Float32Array(length * LASH_ROWS * 2), indices = [];
  for (let k = 0; k < length; k += 1) {
    for (let j = 0; j < LASH_ROWS; j += 1) {
      const i = k * LASH_ROWS + j;
      uvs[2 * i] = k / length * 2; uvs[2 * i + 1] = 1 - j / (LASH_ROWS - 1);
      if (j && k < length - 1) indices.push(i - 1, i - 1 + LASH_ROWS, i, i - 1 + LASH_ROWS, i + LASH_ROWS, i);
    }
  }
  return { positions: new Float32Array(length * LASH_ROWS * 3), uvs, indices: Uint16Array.from(indices) };
}

/**
 * Lashes stand on the front edge of the lids, longest in the middle, fanning out to the sides. The look is lowered, so the
 * upper ones point forward and down and curl up at the tip. Returns the lid angles.
 */
function growLashes({ positions }, { centre, out, root, upper, along, fineRim }, coarse, fine) {
  const count = fineRim.length;
  let top = -9, bottom = 9, inside = 9, outside = -9;
  for (let k = 0; k < count; k += 1) {
    const v = 3 * fineRim[k], a = k >> 1, b = (a + (k & 1)) % (count >> 1);
    const up = upper[a] && upper[b], t = (along[a] + along[b]) / 2;
    const foot = [0, 1, 2].map(c => (coarse[3 * root[a] + c] + coarse[3 * root[b] + c]) / 2);
    const lean = foot.map((x, c) => x - fine[v + c]), l = Math.hypot(...lean) || 1;
    const fan = (t - 0.5) * 1.1 * out;
    const length = (up ? 7.4 : 2.07) * Math.sin(Math.PI * clamp(t * 1.06 - 0.03, 0, 1)) ** 0.55;
    for (let j = 0; j < LASH_ROWS; j += 1) {
      const f = j / (LASH_ROWS - 1), o = 3 * (k * LASH_ROWS + j);
      positions[o] = foot[0] + (lean[0] / l * 0.35 + fan * 0.45) * length * f;
      positions[o + 1] = foot[1] + (lean[1] / l * 0.10 + (up ? 0.34 * f - 0.46 : -0.10 - 0.55 * f)) * length * f;
      positions[o + 2] = foot[2] + (up ? 0.88 - 0.12 * f : 0.78 - 0.30 * f) * length * f + 0.15;
    }
    const x = (fine[v] - centre[0]) * out, y = fine[v + 1] - centre[1], z = fine[v + 2] - centre[2];
    const across = Math.atan2(x, z), high = Math.asin(y / Math.hypot(x, y, z));
    if (up) top = Math.max(top, high); else bottom = Math.min(bottom, high);
    inside = Math.min(inside, across); outside = Math.max(outside, across);
  }
  return [top, bottom, inside, outside];
}

/** Rows of the roll from its opening out to where the red of the lips ends. Three numbers: an ellipse on the front of the instrument. Two: share of the way out, share of its bulge. */
const RING_ROWS = [[...OPENING, 0.25], [6.5, 5.6, 1.7], [0.52, 1], [0.76, 0.86], [0.93, 0.43], [1, 0]];
/** Half width, height above and height below of the red of the lips around the hole. */
export const RED = Object.freeze([22, 17.2, 20.9]);

/**
 * The inner side of the lips, in mouth space. The head ends at the edge of the lips, but a player's inner lips rest on
 * the front of the instrument and leave one hole free: a soft roll from an opening around the hole back over to the
 * outside. It shows only from behind.
 */
class LipRing {
  constructor({ ends, share }) {
    const count = this.count = share.length, rows = RING_ROWS.length;
    this.ends = ends;
    this.share = share;
    this.angle = Float32Array.from({ length: count }, (_, k) => (k / count * 2 - 1) * Math.PI);
    this.positions = new Float32Array(count * rows * 3);
    this.normals = new Float32Array(count * rows * 3);
    const indices = [];
    for (let k = 0; k < count; k += 1) {
      for (let j = 0; j + 1 < rows; j += 1) {
        const a = k * rows + j, b = (k + 1) % count * rows + j;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    this.indices = Uint16Array.from(indices);
    this.version = 0;
  }

  /** Where the roll meets the outside of the lips, in even steps around the hole: share of RED, and depth. */
  #edge(fine, { pose, seam }) {
    const { count, ends, share, angle } = this;
    const a = pose.theta * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), [, sy, sz] = seam;
    const line = Array.from({ length: count }, (_, k) => {
      const [x, y, z] = [0, 1, 2].map(i => mix(fine[3 * ends[2 * k] + i], fine[3 * ends[2 * k + 1] + i], share[k]));
      const high = c * (y - sy) - s * (z - sz) + pose.ty, front = s * (y - sy) + c * (z - sz) - pose.tz;
      const q = high / (high > 0 ? RED[1] : RED[2]);
      return [Math.atan2(q, x / RED[0]), Math.min(1.03, Math.hypot(x / RED[0], q)), front];
    }).sort(([p], [q]) => p - q);
    const turn = 2 * Math.PI, wrap = x => (x % turn + turn) % turn;
    let reach = [], depth = [];
    for (const t of angle) {
      const i = Math.max(0, line.findIndex(([q]) => q > t)), next = line[i], last = line[(i + count - 1) % count];
      const f = wrap(t - last[0]) / (wrap(next[0] - last[0]) || 1);
      reach.push(mix(last[1], next[1], f)); depth.push(mix(last[2], next[2], f));
    }
    // no waist at the corners: there the lips lie together and close the holes beside
    const around = (list, k) => list[(k + count) % count], span = Math.round(count * 0.1);
    reach = reach.map((_, k) => { let most = 0; for (let d = -span; d <= span; d += 1) most = Math.max(most, around(reach, k + d)); return most; });
    for (let pass = 0; pass < 14; pass += 1) {
      [reach, depth] = [reach, depth].map(list => list.map((x, k) => (around(list, k - 1) + 2 * x + around(list, k + 1)) / 4));
    }
    return { reach, depth };
  }

  update(fine, head) {
    const { reach, depth } = this.#edge(fine, head);
    const { count, positions: P, normals: N, indices, angle } = this;
    for (let k = 0; k < count; k += 1) {
      const c = Math.cos(angle[k]), s = Math.sin(angle[k]);
      const x = RED[0] * reach[k] * c, y = (s > 0 ? RED[1] : RED[2]) * reach[k] * s, z = -depth[k];
      const bulge = Math.max(4 + 1.3 * (1 - Math.abs(s)), z + 0.8) - z;
      RING_ROWS.forEach((row, j) => {
        const i = 3 * (k * RING_ROWS.length + j);
        if (row.length === 3) { P[i] = row[0] * c; P[i + 1] = row[1] * s; P[i + 2] = -row[2]; }
        else { P[i] = row[0] * x; P[i + 1] = row[0] * y; P[i + 2] = -(z + bulge * row[1]); }
      });
    }
    N.fill(0);
    for (let q = 0; q < indices.length; q += 3) {
      const [a, b, c] = [3 * indices[q], 3 * indices[q + 1], 3 * indices[q + 2]];
      const u = [0, 1, 2].map(k => P[b + k] - P[a + k]), v = [0, 1, 2].map(k => P[c + k] - P[a + k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      for (const i of [a, b, c]) for (let k = 0; k < 3; k += 1) N[i + k] += n[k];
    }
    for (let i = 0; i < N.length; i += 3) {
      const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
      for (let k = 0; k < 3; k += 1) N[i + k] /= l;
    }
    this.version += 1;
  }
}
