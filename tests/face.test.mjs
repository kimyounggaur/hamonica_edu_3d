import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FACE_BOX, UNIT } from '../anatomy.mjs';
import {
  APPROACH, AWAY, BALLS, BLINK, FaceScene, OPENING, blinkAt, headMatrix, lashPicture, loadFace, mouthMix, nearestBalls, prepareFace, subdivision,
} from '../face.mjs';
import { HandScene, loadHandAsset } from '../hands.mjs';
import { fromBase64, gunzip, unpack } from '../packed.mjs';

const read = async name => (await readFile(new URL(`../assets/${name}`, import.meta.url))).toString(name.endsWith('.txt') ? 'utf8' : 'base64');
const load = async names => Object.fromEntries(await Promise.all(names.map(async name => [name, await read(name)])));
const FACE = ['face/face.txt', 'face/skin-color.webp', 'face/skin-color-small.webp', 'face/skin-kind.webp', 'face/skin-detail.webp', 'face/hair.webp'];
const HANDS = ['hands/hands-light.txt', 'hands/skin-color.jpg', 'hands/skin-normal.jpg', 'hands/skin-orm.jpg'];
const files = await load(FACE);
const asset = await loadFace({ files });
const models = Object.fromEntries(await Promise.all(['compact-study', 'slide-study'].map(async id =>
  [id, JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'))])));
const AIR = { still: 0, blow: 1, draw: -1 };

/** Points of the face in millimetres from the hole: +x the player's right, +y up, +z toward the player. */
function placed(scene) {
  const m = headMatrix(asset.head, 1, [0, 0, scene.distance]);
  const { positions: P } = scene;
  return Array.from({ length: P.length / 3 }, (_, i) => [0, 1, 2].map(k => m[k] * P[3 * i] + m[4 + k] * P[3 * i + 1] + m[8 + k] * P[3 * i + 2] + m[12 + k]));
}
function played(id, x, air = 0) {
  const scene = new FaceScene(asset, { smooth: false });
  scene.setInstrument(id);
  scene.breathe(air);
  scene.moveTo(x);
  return scene;
}
const places = id => models[id].positions.map(({ contact }) => contact[0] / UNIT);

/** The instrument as rounded boxes, the way scene.mjs draws it, in millimetres. Distance is negative inside. */
function body({ geometry: { width: w, height: h, depth: d, cover, hasSlide } }) {
  const rounded = cover === 'rounded', side = rounded ? 0.13 : 0.09, plate = h * (rounded ? 0.22 : 0.21), cap = h * (rounded ? 0.39 : 0.34);
  const boxes = [[[0, 0, -d * 0.5], [w - 0.1, h * 0.6, d * 0.98], 0.004], [[0, 0, -0.12], [w - 0.08, h * 0.62, 0.24], 0.004]];
  for (const s of [-1, 1]) {
    boxes.push([[s * (w / 2 - 0.062), 0, -d / 2 - 0.009], [0.16, h * 0.77, d * 0.98], 0.075],
      [[0, s * (h / 2 - plate / 2), -d * 0.53], [w, plate, d * 0.99], side],
      [[0, s * (h / 2 - cap / 2 + 0.05), -d * 0.57], [w * (rounded ? 0.91 : 0.94), cap, d * 0.77], rounded ? 0.2 : 0.12],
      [[0, s * h * 0.337, -0.051], [w - 0.095, 0.094, 0.13], 0.045]);
  }
  if (hasSlide) boxes.push([[w / 2 + 0.36, 0, -d * 0.31], [0.29, h * 0.53, 0.57], 0.135]);
  return ([x, y, z]) => Math.min(...boxes.map(([c, size, radius]) => {
    const r = Math.min(radius, ...size.map(n => n / 2));
    const q = [x / 1, y, z].map((n, k) => Math.abs(n * UNIT - c[k]) - size[k] / 2 + r);
    return (Math.hypot(...q.map(n => Math.max(n, 0))) + Math.min(Math.max(...q), 0) - r) / UNIT;
  }));
}

test('F01 · the head is life-size, looks at the audience, and is open only at the mouth, the eyes and the shoulders', () => {
  const scene = played('compact-study', 0);
  const P = placed(scene);
  assert.ok(P.length <= 65536 && asset.indices instanceof Uint16Array && asset.indices.every(i => i < P.length));
  assert.ok(scene.positions.every(Number.isFinite));
  for (let i = 0; i < scene.normals.length; i += 3) assert.ok(Math.abs(Math.hypot(...scene.normals.subarray(i, i + 3)) - 1) < 1e-4, 'unit normals');
  const span = (axis, keep) => { const v = P.filter(keep).map(p => p[axis]); return Math.max(...v) - Math.min(...v); };
  const breadth = span(0, p => p[1] > 85 && p[1] < 150); // above the ears
  assert.ok(breadth > 135 && breadth < 172, `breadth ${breadth}`);
  const chin = Math.min(...P.filter(p => Math.abs(p[0]) < 3 && p[2] < 45 && p[1] > -90).map(p => p[1]));
  const height = Math.max(...P.map(p => p[1])) - chin;
  assert.ok(height > 205 && height < 245, `chin to crown ${height}`);
  const nose = P.reduce((best, p) => (p[2] < best[2] ? p : best));
  assert.ok(Math.abs(nose[0]) < 3 && nose[1] > 25 && nose[1] < 60, 'the nose points at the audience, above the instrument');
  assert.ok(P.every(p => p[1] < -60 || p[2] * UNIT < 13.5), 'the depth that scene.mjs counts on when it draws the whole head');
  const front = P.filter(p => p[2] < 12 && p[1] > -58 && p[1] < 112 && Math.abs(p[0]) < 60);
  assert.ok(front.length > 3000 && front.every(p => p.every((n, axis) => n * UNIT >= FACE_BOX[0][axis] - 1e-6 && n * UNIT <= FACE_BOX[1][axis] + 1e-6)), 'the camera box holds the face');

  // borders of the surface: follow the edges that only one triangle uses
  const { corners } = asset, seen = new Map();
  for (let t = 0; t < corners.length; t += 3) for (let k = 0; k < 3; k += 1) {
    const [a, b] = [corners[t + k], corners[t + (k + 1) % 3]], key = Math.min(a, b) * 65536 + Math.max(a, b);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  assert.ok([...seen.values()].every(n => n <= 2), 'an edge is shared by more than two triangles');
  const next = new Map();
  for (const [key, n] of seen) if (n === 1) for (const [a, b] of [[Math.floor(key / 65536), key % 65536], [key % 65536, Math.floor(key / 65536)]]) next.set(a, [...(next.get(a) ?? []), b]);
  const left = new Set(next.keys()), loops = [];
  while (left.size) {
    const todo = [left.values().next().value];
    let size = 0;
    while (todo.length) { const i = todo.pop(); if (left.delete(i)) { size += 1; todo.push(...next.get(i)); } }
    loops.push(size);
  }
  assert.deepEqual(loops.sort((a, b) => a - b).slice(0, 3), [46, 46, 76], 'two eyes and the mouth');
  assert.equal(loops.length, 4, 'and where the shoulders end');
});

for (const id of Object.keys(models)) {
  test(`F02 · ${id}: at every hole the lips touch the instrument all around and do not cut into it, at rest, blowing and drawing`, () => {
    const distance = body(models[id]);
    for (const x of places(id)) for (const [name, air] of Object.entries(AIR)) {
      const scene = played(id, x, air);
      const P = placed(scene);
      let deepest = 0;
      const touching = new Array(12).fill(Infinity); // by direction around the hole
      for (const [i, [px, y, z]] of P.entries()) {
        if (z > 25 || Math.abs(y) > 30 || Math.abs(px) > 40) continue;
        const d = distance([px + x, y, z]);
        deepest = Math.max(deepest, -d);
        const side = (scene.tones[4 * i + 3] - 128) / 20;
        if (Math.abs(side) < 1.5) { const at = Math.floor((Math.atan2(y, px) / Math.PI + 1) * 6) % 12; touching[at] = Math.min(touching[at], d); }
      }
      assert.ok(deepest < 0.55, `${x.toFixed(1)} mm, ${name}: ${deepest.toFixed(2)} mm inside`);
      assert.ok(touching.every(d => d < 0.6), `${x.toFixed(1)} mm, ${name}: open by ${Math.max(...touching).toFixed(2)} mm`);
    }
  });

  test(`F03 · ${id}: the inner lips leave one hole free and close the ones beside it`, () => {
    const model = models[id];
    for (const { x: middle, width, height } of model.holes) {
      const x = middle / UNIT, scene = played(id, x);
      const [hw, hh] = [width, height].map(n => n / 2 / UNIT);
      assert.ok(OPENING[0] > hw && OPENING[1] > Math.min(hh, 4.7), 'the opening is wider than the hole');
      const gap = Math.min(...model.holes.filter(hole => hole.x !== middle).map(hole => Math.abs(hole.x - middle) / UNIT - hole.width / 2 / UNIT));
      assert.ok(OPENING[0] < gap, 'and ends before the next one');
      const { positions: P, normals: N, count, indices } = scene.ring;
      assert.ok(P.every(Number.isFinite) && N.every(Number.isFinite) && indices.every(i => i < P.length / 3));
      const rows = P.length / 3 / count;
      for (let k = 0; k < count; k += 1) {
        const inner = 3 * k * rows, outer = 3 * (k * rows + rows - 1);
        assert.ok(Math.abs(Math.hypot(P[inner] / OPENING[0], P[inner + 1] / OPENING[1]) - 1) < 1e-4, 'the opening is an ellipse around the hole');
        assert.ok(Math.hypot(P[outer], P[outer + 1]) > 14, 'the roll reaches over the holes beside');
        for (let j = 0; j < rows; j += 1) assert.ok(P[3 * (k * rows + j) + 2] < 12 && P[3 * (k * rows + j) + 2] > -9, 'and lies close to the front of the instrument');
      }
    }
  });
}

test('F04 · the face keeps 2 mm away from both hands at every hole, whether the cup is open or closed', async () => {
  const hands = new HandScene(await loadHandAsset({ small: true, files: await load(HANDS) }));
  for (const openness of [0, 0.5, 1]) {
    hands.setOpenness(openness);
    const cells = new Map(), cell = 4, at = (x, y, z) => Math.floor(x / cell) * 1e6 + Math.floor(y / cell) * 1e3 + Math.floor(z / cell);
    for (const { positions: P } of hands.hands) for (let v = 0; v < P.length; v += 3) {
      if (P[v + 2] < -60 || P[v + 1] > 60 || P[v + 1] < -80) continue;
      const key = at(P[v], P[v + 1], P[v + 2]);
      cells.set(key, [...(cells.get(key) ?? []), v, P]);
    }
    for (const x of places('compact-study')) for (const air of Object.values(AIR)) {
      let least = Infinity;
      for (const [px, y, z] of placed(played('compact-study', x, air))) {
        if (z > 70 || Math.abs(y) > 80) continue;
        for (let i = -1; i <= 1; i += 1) for (let j = -1; j <= 1; j += 1) for (let k = -1; k <= 1; k += 1) {
          const near = cells.get(at(px + x + i * cell, y + j * cell, z + k * cell));
          for (let n = 0; near && n < near.length; n += 2) { const v = near[n], P = near[n + 1]; least = Math.min(least, Math.hypot(px + x - P[v], y - P[v + 1], z - P[v + 2])); }
        }
      }
      assert.ok(least > 2.9, `hole at ${x.toFixed(1)}, cup ${openness}, air ${air}: ${least.toFixed(1)} mm`);
    }
  }
});

test('F05 · mixing: one mouth along the middle, sliding around the ends, and never more or less than a whole one', () => {
  const place = asset.places['compact-study'];
  assert.deepEqual(mouthMix(place, 0).list, [['mid', 1]]);
  assert.deepEqual(mouthMix(place, place.inner).list, [['mid', 1]]);
  assert.deepEqual(mouthMix(place, -place.outer), { list: [['mid', 1], ['A875', 0], ['A1000', 1]], side: 'A', end: 1 });
  assert.deepEqual(mouthMix(place, place.outer, 1).list.at(-1), ['G_blow', 1]);
  assert.deepEqual(mouthMix(place, 0, -0.5).list.at(-1), ['mid_draw', 0.5]);
  for (let x = -place.outer - 5; x <= place.outer + 5; x += 0.37) for (const air of [-1, 0, 0.3]) {
    const { list, end } = mouthMix(place, x, air);
    for (const [name, share] of list) assert.ok(share >= -1e-9 && share <= 1 + 1e-9 && asset.shapes[`compact-study/${name}`], `${name} ${share}`);
    const ends = list.filter(([name]) => /^[AG]\d/.test(name)).reduce((sum, [, share]) => sum + share, 0);
    assert.ok(ends <= 1 + 1e-9 && end >= 0 && end <= 1);
  }
  // no jumps on the way
  const scene = played('compact-study', 0);
  let before = scene.positions.slice();
  for (let x = 26; x <= 42; x += 0.25) {
    scene.moveTo(x);
    let most = 0;
    for (let i = 0; i < before.length; i += 1) most = Math.max(most, Math.abs(before[i] - scene.positions[i]));
    assert.ok(most < 1.2, `${x}: a point moves ${most.toFixed(2)} mm within a quarter of a millimetre`);
    before = scene.positions.slice();
  }
});

test('F06 · parts that are worked out on their own give the same face as working out everything', () => {
  const step = new FaceScene(asset);
  step.setInstrument('slide-study');
  step.moveTo(46.9);
  step.breathe(-1);
  step.blink();
  for (let i = 0; i < 200 && step.update(1 / 60); i += 1);
  assert.equal(step.moving, false);
  const once = played('slide-study', 46.9, -1);
  for (const name of ['positions', 'normals', 'tones']) assert.deepEqual(step[name], once[name], name);
  assert.deepEqual(step.lidAngles, once.lidAngles);
});

test('F07 · motion: the lips open on the way, the cheeks follow the breath, the eyes blink, and then everything rests', () => {
  const scene = new FaceScene(asset);
  const count = () => { let n = 0; while (scene.update(1 / 60)) { n += 1; assert.ok(n < 200, 'comes to rest'); } return (n + 1) / 60; };
  scene.setInstrument('compact-study');
  assert.equal(scene.distance, AWAY, 'without a hole the player waits');
  assert.equal(scene.update(1 / 60), false);
  const shut = scene.positions.slice();
  scene.moveTo(0);
  scene.update(1 / 60);
  assert.ok(scene.distance > AWAY - 1 && scene.distance < AWAY, 'no jump at the start');
  let least = Infinity;
  const distance = body(models['compact-study']);
  while (scene.update(1 / 60)) for (const [x, y, z] of placed(scene)) if (z < 8 && Math.abs(x) < 26 && Math.abs(y) < 30) least = Math.min(least, distance([x, y, z]));
  assert.ok(least > -1.2, `the lips cut ${(-least).toFixed(2)} mm into the instrument on the way`);
  assert.equal(scene.distance, 0);
  assert.notDeepEqual(scene.positions, shut);

  // along the middle only the place of the head changes, not its shape
  const { mouth } = scene.versions;
  scene.moveTo(13.65);
  const slide = count();
  assert.ok(slide > 0.2 && slide < 0.5, `one hole takes ${slide.toFixed(2)} s`);
  assert.equal(scene.at, 13.65);
  assert.equal(scene.versions.mouth, mouth);

  // how far two points of the cheeks stand out: in front of the teeth, where blowing fills them, and further back, where drawing hollows them
  const nearest = p => { let best = 0; const off = i => Math.hypot(...p.map((n, k) => scene.positions[i + k] - n)); for (let i = 0; i < scene.positions.length; i += 3) if (off(i) < off(best)) best = i; return best; };
  const [ahead, behind] = [[35, -31, 84], [-47, -52, 59]].map(nearest);
  const out = () => [scene.positions[ahead] * 0.6 + scene.positions[ahead + 2] * 0.8, -scene.positions[behind] * 0.8 + scene.positions[behind + 2] * 0.6];
  const calm = out();
  scene.breathe(1); count();
  const full = out();
  scene.breathe(-1); count();
  const hollow = out();
  assert.ok(full[0] > calm[0] + 0.6 && full[0] < calm[0] + 3, `blowing: ${calm[0]} → ${full[0]}`);
  assert.ok(hollow[1] < calm[1] - 0.6 && hollow[1] > calm[1] - 5, `drawing: ${calm[1]} → ${hollow[1]}`);
  scene.breathe(0); count();

  const { lids } = scene.versions, open = scene.positions.slice();
  scene.blink();
  assert.ok(Math.abs(count() - BLINK) < 0.03);
  assert.ok(scene.versions.lids > lids + 5);
  assert.deepEqual(scene.positions, open, 'the eyes are open again');

  scene.moveTo(null);
  assert.ok(Math.abs(count() - APPROACH) < 0.03);
  assert.deepEqual(scene.positions, shut, 'the lips have closed again');
  scene.moveTo(NaN);
  assert.equal(scene.moving, false);
});

test('F07 · with less motion everything takes its place at once and the eyes stay as they are', () => {
  const scene = new FaceScene(asset, { smooth: false });
  scene.setInstrument('compact-study');
  scene.moveTo(-40.9);
  scene.breathe(1);
  scene.blink();
  assert.deepEqual([scene.at, scene.held, scene.air, scene.lid, scene.moving], [-40.9, 1, 1, 0, false]);
  scene.setInstrument('slide-study');
  assert.deepEqual([scene.at, scene.held], [0, 0], 'a new instrument has to be taken up first');
  scene.setInstrument('unknown-model');
  scene.moveTo(10);
  assert.deepEqual([scene.at, scene.held], [0, 0], 'and one without mouth shapes is not taken up at all');
});

test('F08 · the lids rest on the eyeballs during a whole blink and meet at its middle', () => {
  assert.deepEqual([0, 0.3, 0.42, 1].map(blinkAt), [0, 1, 1, 0]);
  const scene = new FaceScene(asset);
  const opening = () => Math.max(...asset.eyes.map((_, i) => scene.lidAngles[i][0] - scene.lidAngles[i][1]));
  const wide = opening();
  let narrow = wide;
  scene.blink();
  while (scene.update(1 / 240)) {
    narrow = Math.min(narrow, opening());
    for (const { centre, radius, fineRim } of asset.eyes) for (const i of fineRim) {
      const r = Math.hypot(...[0, 1, 2].map(k => scene.fine[3 * i + k] - centre[k]));
      assert.ok(r > radius - 0.12 && r < radius + 3, `a lid is ${(r - radius).toFixed(2)} mm off the eyeball`);
    }
  }
  assert.ok(wide > 0.2 && narrow < wide * 0.35, `${wide.toFixed(2)} → ${narrow.toFixed(2)}`);
  for (const { positions, indices, uvs } of scene.lashes) {
    assert.ok(positions.every(Number.isFinite) && indices.every(i => i < positions.length / 3) && uvs.every(n => n >= 0 && n <= 2));
  }
  const { width, height, picture } = lashPicture();
  const ink = row => picture.subarray(row * width, (row + 1) * width).reduce((sum, n) => sum + n, 0);
  assert.equal(picture.length, width * height);
  assert.ok(ink(height - 1) > ink(height - 60) && ink(0) < ink(height - 1) * 0.05, 'dense at the root, thin at the tip');
});

test('F09 · shade: the instrument darkens the lips and the chin, and nothing far away', () => {
  const away = new FaceScene(asset, { smooth: false });
  away.setInstrument('compact-study');
  const near = played('compact-study', 0);
  const P = placed(near);
  let darker = 0, changed = 0;
  for (let i = 0; i < P.length; i += 1) {
    const change = near.tones[4 * i] - away.tones[4 * i];
    if (Math.hypot(...P[i]) > 120) { if (Math.abs(change) > 4) changed += 1; }
    else if (change < -25) darker += 1;
    assert.deepEqual([...near.tones.subarray(4 * i + 2, 4 * i + 4)], [...away.tones.subarray(4 * i + 2, 4 * i + 4)], 'the lips stay the same lips');
  }
  assert.ok(darker > 400 && changed === 0, `${darker} darker, ${changed} changed far away`);

  const ball = [[-10, 20, -30, 8], [500, 0, 0, 9], ...Array.from({ length: 60 }, (_, i) => [i, -300, 0, 5])];
  const list = nearestBalls(ball, 0);
  assert.equal(list.length, BALLS * 4);
  assert.deepEqual([...list.subarray(0, 4)], ball[0], 'the nearest comes first');
  assert.ok(nearestBalls([], 0).every(n => n === 0), 'without hands there is nothing');
});

test('F10 · the head stands in front of the instrument with its lips at the hole', () => {
  const m = headMatrix(asset.head, UNIT, [1, 2, 3]);
  const at = (x, y, z) => [0, 1, 2].map(k => m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k]);
  const lips = at(...asset.head.seam);
  assert.ok(Math.abs(lips[0] - 1) < 1e-6 && Math.abs(lips[1] - 2) < 0.4 && Math.abs(lips[2] - 3) < 0.4, `${lips}`);
  const [origin, left, up, front] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]].map(p => at(...p));
  assert.ok(left[0] < origin[0] && up[1] > origin[1] && front[2] < origin[2], 'turned to the instrument, not mirrored');
  assert.ok(Math.abs(Math.hypot(...up.map((n, k) => n - origin[k])) - UNIT) < 1e-6, 'at real size');
});

test('F11 · one round of subdivision keeps a closed surface closed and flat borders flat', () => {
  const apply = (P, net) => Array.from({ length: net.count }, (_, i) => [0, 1, 2].map(k => {
    let sum = 0;
    for (let j = net.start[i]; j < net.start[i + 1]; j += 1) sum += net.weight[j] * P[3 * net.from[j] + k];
    return sum;
  }));
  const solid = subdivision([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5], 6);
  assert.equal(solid.count, 6 + 12);
  const sheet = subdivision([0, 1, 2, 0, 2, 3], 4), flat = apply([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0], sheet);
  assert.equal(sheet.count, 4 + 5);
  assert.ok(flat.every(([x, y, z]) => z === 0 && x >= 0 && x <= 2 && y >= 0 && y <= 2));
  for (const net of [solid, sheet, asset.net]) for (let i = 0; i < net.count; i += 1) {
    let sum = 0;
    for (let j = net.start[i]; j < net.start[i + 1]; j += 1) sum += net.weight[j];
    assert.ok(Math.abs(sum - 1) < 1e-6, `point ${i}: ${sum}`);
  }
});

test('F12 · the right pictures are loaded: small for phones, and whatever the single-file build carries; the sizes stay small', async () => {
  const same = (a, b) => assert.deepEqual(a.images.skin.bytes, fromBase64(b));
  same(asset, files['face/skin-color.webp']);
  same(await loadFace({ small: true, files }), files['face/skin-color-small.webp']);
  const { 'face/skin-color-small.webp': _, ...single } = files;
  same(await loadFace({ small: true, files: single }), files['face/skin-color.webp']);
  await assert.rejects(loadFace({ files: {} }), /내장 파일이 없습니다/);
  for (const { mime, bytes } of Object.values(asset.images)) {
    assert.equal(mime, 'image/webp');
    assert.equal(Buffer.from(bytes.slice(0, 4)).toString() + Buffer.from(bytes.slice(8, 12)).toString(), 'RIFFWEBP');
  }
  const size = names => names.reduce((sum, name) => sum + files[name].length * (name.endsWith('.txt') ? 1 : 0.75), 0);
  assert.ok(size(FACE.filter(name => !name.endsWith('-small.webp'))) < 0.9e6, 'a computer downloads less than 0.9 MB for the face');
  assert.ok(size(FACE.filter(name => name !== 'face/skin-color.webp')) < 0.65e6, 'a phone less than 0.65 MB');
});

test('F13 · damaged or incomplete face files are refused with a clear message', async () => {
  const bytes = await gunzip(fromBase64(files['face/face.txt']));
  const data = unpack(bytes);
  await assert.doesNotReject(prepareFace(data));
  const broken = bytes.slice(); broken[0] = 0;
  assert.throws(() => unpack(broken), /3D 파일 형식 오류: 머리말/);
  assert.throws(() => unpack(bytes.slice(0, bytes.length - 10)), /3D 파일 형식 오류/);
  const change = (head, buffers) => prepareFace({ head: { ...data.head, ...head }, buffers: { ...data.buffers, ...buffers } });
  await assert.rejects(change({ kind: 'new' }, {}), /얼굴 모델 데이터 오류: 구성/);
  await assert.rejects(change({}, { pos: data.buffers.pos.subarray(3) }), /형태/);
  await assert.rejects(change({}, { tri: data.buffers.tri.map((v, i) => (i ? v : 65535)) }), /삼각형/);
  await assert.rejects(change({ shapes: data.head.shapes.slice(1) }, {}), /모양/);
  await assert.rejects(change({ places: { ...data.head.places, 'other-study': { inner: 1, outer: 2 } } }, {}), /악기 other-study/);
  await assert.rejects(change({}, { ao: undefined }), /ao/);
  assert.throws(() => new FaceScene({}), /구성/);
});
