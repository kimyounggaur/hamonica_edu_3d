import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { UNIT, lipMeshes } from '../anatomy.mjs';
import { fromBase64, gunzip, readAsset, unpack } from '../packed.mjs';
import {
  HAND_BOXES, HAND_SCALE, HandMotion, HandScene, SLEEVE, SPEED_RANGE, WAH_HZ,
  isForearm, joinHands, loadHandAsset, prepareHands,
} from '../hands.mjs';
import { solid } from './solid.mjs';

const compact = JSON.parse(await readFile(new URL('../models/diatonic-10.json', import.meta.url), 'utf8'));
/** Every way of holding: the hand file, the instrument, stored steps, and whether the right hand moves a cup or a button. */
const GRIPS = [
  ['diatonic', 'diatonic-10', 7, 'cup'], ['tremolo', 'tremolo-24', 7, 'cup'],
  ['tremolo-end', 'tremolo-24', 2, 'still'], ['chromatic', 'chromatic-12', 5, 'button'],
];
const SKIN = ['skin-color.jpg', 'skin-normal.jpg', 'skin-orm.jpg'];
const NAMES = [...['base', ...GRIPS.map(([grip]) => grip)].flatMap(name => [`${name}-light.txt`, `${name}-pc.txt`]), ...SKIN];
/** The same map that the single-file build carries: text files as they are, pictures as base64. */
const files = Object.fromEntries(await Promise.all(NAMES.map(async name =>
  [`hands/${name}`, (await readFile(new URL(`../assets/hands/${name}`, import.meta.url))).toString(name.endsWith('.txt') ? 'utf8' : 'base64')])));
const assets = await Promise.all(GRIPS.flatMap(([grip, id, steps, kind]) => [['phone', true], ['desktop', false]].map(async ([device, small]) =>
  [`${grip} ${device}`, await loadHandAsset({ name: grip, small, files }), { grip, id, steps, kind, device }])));
const [phone, desktop] = [assets[0][1], assets[1][1]];
const solids = Object.fromEntries(await Promise.all(['diatonic-10', 'tremolo-24', 'chromatic-12'].map(async id => [id, await solid(id)])));

const maxDifference = (a, b) => a.reduce((worst, value, index) => Math.max(worst, Math.abs(value - b[index])), 0);
const [LEFT, RIGHT] = [0, 1];

/** A small container in the app's format. */
function pack(head, parts) {
  const bufferEntries = {};
  const chunks = [];
  let offset = 0;
  const split = values => { const n = values.length; const out = new Uint8Array(n * 2); values.forEach((v, i) => { out[i] = v & 255; out[n + i] = (v >> 8) & 255; }); return out; };
  for (const [name, { how, values, type }] of Object.entries(parts)) {
    let bytes;
    if (how === 'raw') bytes = new Uint8Array(values.buffer);
    else if (how === 'tri') bytes = split(values.map((v, i) => v - (i ? values[i - 1] : 0)));
    else {
      const count = values.length / 3;
      bytes = split([0, 1, 2].flatMap(c => Array.from({ length: count }, (_, i) => values[3 * i + c] - (i ? values[3 * (i - 1) + c] : 0))));
    }
    bufferEntries[name] = { offset, bytes: bytes.length, count: values.length, how, type };
    chunks.push(bytes);
    offset += bytes.length;
  }
  const json = new TextEncoder().encode(JSON.stringify({ ...head, buffers: bufferEntries }));
  const out = new Uint8Array(8 + json.length + offset);
  new DataView(out.buffer).setUint32(0, 0x444e4848, true);
  new DataView(out.buffer).setUint32(4, json.length, true);
  out.set(json, 8);
  let at = 8 + json.length;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

test('H01 · the container gives back what was stored, and damaged files are refused with a clear message', () => {
  const bytes = pack({ step: 0.01 }, {
    flags: { how: 'raw', values: new Uint8Array([3, 0, 255]), type: 'uint8' },
    wide: { how: 'raw', values: new Uint16Array([1, 40000]), type: 'uint16' },
    tri: { how: 'tri', values: [0, 1, 2, 2, 1, 700] },
    left: { how: 'diff', values: [100, -200, 300, 90, -250, 32000] },
    right0: { how: 'diff', values: [1000, 2000, 3000, 1100, 1900, -3000] },
    right1: { how: 'diff', values: [5, -5, 10, 0, 1, -1] }, // the step from right0
  });
  const { head, buffers } = unpack(bytes);
  assert.equal(head.step, 0.01);
  assert.deepEqual([...buffers.flags], [3, 0, 255]);
  assert.deepEqual([...buffers.wide], [1, 40000]);
  assert.deepEqual([...buffers.tri], [0, 1, 2, 2, 1, 700]);
  const near = (actual, expected) => assert.ok(maxDifference(actual, expected) < 1e-4, `${[...actual]} is not ${expected}`);
  near(buffers.left, [1, -2, 3, 0.9, -2.5, 320]);
  near(buffers.right0, [10, 20, 30, 11, 19, -30]);
  near(buffers.right1, [10.05, 19.95, 30.1, 11, 19.01, -30.01]);

  const magic = bytes.slice(); magic[0] = 0;
  const longHeader = bytes.slice(); new DataView(longHeader.buffer).setUint32(4, 1e6, true);
  const badHeader = bytes.slice(); badHeader[8] = 0x7c; // "{" becomes "|"
  for (const [damaged, message] of [[new Uint8Array(3), /크기/], ['text', /크기/], [magic, /머리말/], [longHeader, /머리말 길이/],
    [badHeader, /머리말 내용/], [bytes.slice(0, bytes.length - 1), /right1/]]) {
    assert.throws(() => unpack(damaged), error => error instanceof TypeError && message.test(error.message));
  }
});

test('H02 · every grip holds two complete hands with their skin, and stays small', () => {
  for (const [name, asset, { steps }] of assets) {
    assert.equal(asset.steps, steps, name);
    assert.deepEqual(asset.hands.map(hand => [hand.side, hand.poses.length, hand.shade.length]), [['left', 1, steps], ['right', steps, steps]]);
    for (const { indices, uvs, poses, shade } of asset.hands) {
      const count = poses[0].positions.length / 3;
      assert.ok(count <= 65536 && indices.every(i => i < count) && indices.length % 3 === 0);
      assert.equal(uvs.length, count * 2);
      assert.ok(uvs.every(n => n >= 0 && n <= 1));
      for (const { positions, normals, tangents } of poses) {
        assert.equal(positions.length, count * 3);
        assert.ok(positions.every(n => Number.isFinite(n) && Math.abs(n) < 300));
        for (let v = 0; v < count; v += 7) {
          const n = normals.subarray(3 * v, 3 * v + 3), t = tangents.subarray(4 * v, 4 * v + 4);
          assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-3, `${name}: normal ${v}`);
          assert.ok(Math.abs(Math.hypot(t[0], t[1], t[2]) - 1) < 1e-3 && Math.abs(t[3]) === 1, `${name}: tangent ${v}`);
        }
      }
      for (const values of shade) assert.ok(values.length === count && values.every(n => n >= 0 && n <= 1), 'shade is a share of light');
    }
    for (const [key, { mime, bytes }] of Object.entries(asset.images)) {
      assert.equal(mime, 'image/jpeg');
      assert.deepEqual([...bytes.slice(0, 2)], [0xff, 0xd8], `${key} is a JPEG`);
    }
  }
  const triangles = asset => asset.hands[LEFT].indices.length / 3;
  assert.ok(triangles(phone) < 25000 && triangles(desktop) > 2 * triangles(phone));
  const size = names => names.reduce((sum, name) => sum + files[`hands/${name}`].length * (name.endsWith('.txt') ? 1 : 0.75), 0);
  for (const [grip] of GRIPS) {
    assert.ok(size(['base-light.txt', `${grip}-light.txt`, ...SKIN]) < 1.0e6, `${grip}: a phone downloads less than 1 MB`);
    assert.ok(size(['base-pc.txt', `${grip}-pc.txt`, ...SKIN]) < 2.0e6, `${grip}: a computer less than 2 MB`);
  }
  assert.ok(Math.abs(HAND_SCALE - 62.255) < 0.01, 'one scene unit is about 16 mm');
});

test('H02 · the right file is loaded: small for phones, and whatever the single-file build carries', async () => {
  const { 'hands/base-light.txt': _, 'hands/diatonic-light.txt': __, ...single } = files;
  assert.equal((await loadHandAsset({ small: true, files: single })).hands[LEFT].indices.length, desktop.hands[LEFT].indices.length);
  await assert.rejects(loadHandAsset({ files: { ...single, 'hands/diatonic-pc.txt': 'AAAA' } }));
  await assert.rejects(loadHandAsset({ files: {} }), /내장 파일이 없습니다/);

  const original = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const requested = [];
  try {
    globalThis.fetch = async (url, options) => {
      const name = String(url).split('/assets/')[1];
      requested.push([name, options.signal]);
      if (!files[name]) return { ok: false };
      return { ok: true, text: async () => files[name], arrayBuffer: async () => fromBase64(files[name]).buffer };
    };
    const { signal } = new AbortController();
    const asset = await loadHandAsset({ small: true, signal });
    assert.equal(asset.hands[LEFT].indices.length, phone.hands[LEFT].indices.length);
    assert.deepEqual(requested.map(([name]) => name).sort(), ['hands/base-light.txt', 'hands/diatonic-light.txt', 'hands/skin-color.jpg', 'hands/skin-normal.jpg', 'hands/skin-orm.jpg']);
    assert.ok(requested.every(([, given]) => given === signal), 'the abort signal reaches every request');
    await assert.rejects(readAsset('hands/missing.txt'), /불러올 수 없습니다/);
  } finally {
    if (original) Object.defineProperty(globalThis, 'fetch', original);
    else delete globalThis.fetch;
  }
});

test('H02 · incomplete hand data is refused before anything is drawn', async () => {
  const open = async name => unpack(await gunzip(fromBase64(files[`hands/${name}-light.txt`])));
  const shared = await open('base'), own = await open('diatonic');
  const data = joinHands(shared, own);
  const change = (head, buffers) => prepareHands({ head: { ...data.head, ...head }, buffers: { ...data.buffers, ...buffers } }, phone.images);
  await assert.doesNotReject(change({}, {}));
  await assert.rejects(change({ kind: 'face' }, {}), /손 모델 데이터 오류: 구성/);
  await assert.rejects(change({}, { right6: undefined }), /자세/);
  await assert.rejects(change({}, { tri: data.buffers.tri.map((v, i) => (i ? v : 65535)) }), /삼각형/);
  await assert.rejects(change({ arm: undefined }, {}), /그늘과 팔/);
  assert.throws(() => new HandScene({ hands: [] }), /구성/);
});

test('H03 · the right hand moves smoothly and monotonically, and the left hand stays put', () => {
  for (const [name, asset, { kind }] of assets) {
    const scene = new HandScene(asset);
    const [left, right] = scene.hands;
    const home = { left: left.positions.slice(), right: right.positions.slice() };
    // the farthest-travelling point of the hand itself
    const arm = asset.hands[RIGHT].arms[0];
    let previous = 0;
    for (let step = 1; step <= 40; step += 1) {
      const before = right.positions.slice();
      assert.equal(scene.setOpenness(step / 40), step / 40);
      let travel = 0, jump = 0;
      for (let v = 0; v < right.positions.length; v += 3) {
        const d = (a, b) => Math.hypot(a[v] - b[v], a[v + 1] - b[v + 1], a[v + 2] - b[v + 2]);
        jump = Math.max(jump, d(right.positions, before));
        if (!isForearm(home.right, v, arm)) travel = Math.max(travel, d(right.positions, home.right));
      }
      assert.ok(travel >= previous - 1e-3, `${name}: travel shrank at ${step / 40}`);
      assert.ok(jump < 9, `${name}: ${jump.toFixed(1)} mm in one fortieth of the opening`);
      previous = travel;
    }
    const [least, most] = { cup: [40, 130], still: [-1, 0.01], button: [3, 25] }[kind];
    assert.ok(previous > least && previous < most, `${name}: the right hand travels ${previous.toFixed(1)} mm`);
    assert.deepEqual(left.positions, home.left, 'the holding hand does not move at all');

    scene.setOpenness(0);
    assert.ok(maxDifference(right.positions, home.right) < 1e-4, 'and it closes back to where it started');
    assert.equal(scene.setOpenness(7), 1, 'openness is clamped');
    assert.equal(scene.setOpenness(-3), 0);
    assert.equal(scene.setOpenness(NaN), 0);
  }
});

test('H04 · the hands hold the instrument: both touch it and nothing is inside it', () => {
  for (const [name, asset, { id }] of assets) {
    const distance = solids[id], scene = new HandScene(asset);
    for (const openness of [0, 0.25, 0.5, 0.75, 1]) {
      scene.setOpenness(openness);
      scene.hands.forEach(({ positions }, side) => {
        let deepest = 0, touching = 0;
        for (let v = 0; v < positions.length; v += 3) {
          if (Math.abs(positions[v]) > 100 || Math.abs(positions[v + 1]) > 22 || positions[v + 2] > 8 || positions[v + 2] < -50) continue;
          // the button goes in with the finger on it: measure that side where the button is by then
          const d = distance([positions[v], positions[v + 1], positions[v + 2]]);
          deepest = Math.max(deepest, -d);
          if (d < 0.6) touching += 1;
        }
        if (openness === 0) assert.ok(touching > 8, `${name}, side ${side}: ${touching} points touching`);
        if (id !== 'chromatic-12' || openness === 0) assert.ok(deepest < 1.05, `${name}, side ${side}, ${openness}: ${deepest.toFixed(2)} mm inside`);
      });
    }
  }
});

test('H04 · the stand-in lips have room between the fingers at every hole, whether the cup is open or closed', () => {
  const { vertices } = lipMeshes(compact.geometry.height);
  const lips = Array.from({ length: vertices.length / 6 }, (_, i) => [...vertices.subarray(6 * i, 6 * i + 3)].map(n => n / UNIT)).filter(p => p[2] < 1);
  for (const [name, asset, { grip }] of assets) {
    if (grip !== 'diatonic') continue;
    const scene = new HandScene(asset);
    for (const openness of [0, 0.5, 1]) {
      scene.setOpenness(openness);
      const near = scene.hands.flatMap(({ positions }) => {
        const out = [];
        for (let v = 0; v < positions.length; v += 3) if (positions[v + 2] > -22 && Math.abs(positions[v + 1]) < 32) out.push(positions.subarray(v, v + 3));
        return out;
      });
      for (const { id, contact } of compact.positions) {
        let gap = Infinity;
        for (const [x, y, z] of lips) for (const p of near) gap = Math.min(gap, (x + contact[0] / UNIT - p[0]) ** 2 + (y - p[1]) ** 2 + (z - p[2]) ** 2);
        assert.ok(Math.sqrt(gap) > 1.8, `${name}, ${id}, cup ${openness}: lips and fingers are ${Math.sqrt(gap).toFixed(1)} mm apart`);
      }
    }
  }
});

test('H05 · the camera box covers both hands over the whole motion, without the forearms, and not much more', () => {
  for (const [grip, , steps] of GRIPS) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const [, asset, own] of assets) {
    if (own.grip !== grip) continue;
    const scene = new HandScene(asset);
    for (let step = 0; step < steps; step += 1) {
      scene.setOpenness(step / (steps - 1));
      scene.hands.forEach(({ positions }, side) => {
        const { arms } = asset.hands[side];
        const arm = arms[Math.min(step, arms.length - 1)];
        for (let v = 0; v < positions.length; v += 3) {
          if (isForearm(positions, v, arm)) continue;
          for (let axis = 0; axis < 3; axis += 1) {
            lo[axis] = Math.min(lo[axis], positions[v + axis] / 1000);
            hi[axis] = Math.max(hi[axis], positions[v + axis] / 1000);
          }
        }
      });
    }
    }
    for (let axis = 0; axis < 3; axis += 1) {
      const box = HAND_BOXES[grip];
      assert.ok(box[0][axis] <= lo[axis] + 1e-4 && box[1][axis] >= hi[axis] - 1e-4, `${grip}: axis ${axis} reaches ${lo[axis]}..${hi[axis]}`);
      assert.ok(lo[axis] - box[0][axis] < 0.0015 && box[1][axis] - hi[axis] < 0.0015, `${grip}: axis ${axis} is wider than needed`);
    }
  }
});

test('H05 · the shade follows the cup: the hands brighten as it opens', () => {
  const mean = values => values.reduce((sum, n) => sum + n, 0) / values.length;
  for (const [name, asset, { kind }] of assets) for (const { side, shade } of asset.hands) {
    if (kind === 'cup') assert.ok(mean(shade.at(-1)) > mean(shade[0]) + 0.01, `${name} ${side}: ${mean(shade[0]).toFixed(3)} → ${mean(shade.at(-1)).toFixed(3)}`);
  }
});

test('H06 · motion: hold and open settle without overshoot, and never snap when the mode changes', () => {
  const motion = new HandMotion();
  motion.configure({ mode: 'hold' });
  assert.equal(motion.update(1 / 60), false, 'at rest nothing is moving');
  assert.equal(motion.value, 0);

  motion.configure({ mode: 'open' });
  let previous = 0;
  let frames = 0;
  while (motion.update(1 / 60)) {
    assert.ok(motion.value >= previous && motion.value <= 1, `non-monotonic value ${motion.value}`);
    previous = motion.value;
    frames += 1;
    assert.ok(frames < 120, 'settles within two seconds');
  }
  assert.equal(motion.value, 1);
  assert.equal(motion.velocity, 0);
  assert.ok(frames > 20, 'opening takes a visible moment');

  motion.configure({ mode: 'hold' });
  motion.update(1 / 60);
  assert.ok(motion.value > 0.9 && motion.value < 1, `one frame later the cup is still near open: ${motion.value}`);
  for (let i = 0; i < 90; i += 1) motion.update(1 / 60);
  assert.equal(motion.value, 0);
  assert.equal(motion.active, false);
});

test('H06 · motion: manual follows the slider, clamped to 0..1, and bad numbers fall back safely', () => {
  const motion = new HandMotion();
  motion.configure({ mode: 'manual', manual: 0.5 });
  for (let i = 0; i < 120; i += 1) motion.update(1 / 60);
  assert.equal(motion.value, 0.5);
  motion.configure({ manual: 7 });
  assert.equal(motion.manual, 1);
  motion.configure({ manual: -2 });
  assert.equal(motion.manual, 0);
  motion.configure({ manual: NaN, speed: NaN });
  assert.equal(motion.manual, 0);
  assert.equal(motion.speed, 1);
  assert.throws(() => motion.configure({ mode: 'dance' }), /손 동작 종류/);
  assert.equal(motion.mode, 'manual', 'a rejected mode leaves the previous one in place');
});

test('H06 · motion: wah loops once per second at speed 1, scales with speed, and joins without a jump', () => {
  assert.deepEqual([...SPEED_RANGE], [0.5, 2]);
  const trace = (speed, seconds, from = 'hold') => {
    const motion = new HandMotion();
    if (from === 'open') {
      motion.configure({ mode: 'open' });
      for (let i = 0; i < 120; i += 1) motion.update(1 / 60);
    }
    motion.configure({ mode: 'wah', speed });
    const values = [motion.value];
    for (let i = 0; i < seconds * 120; i += 1) {
      assert.equal(motion.update(1 / 120), true, 'wah never goes idle');
      values.push(motion.value);
    }
    return values;
  };
  const crossings = values => {
    let count = 0;
    for (let i = 1; i < values.length; i += 1) if (values[i - 1] < 0.5 && values[i] >= 0.5) count += 1;
    return count;
  };

  const slow = trace(0.5, 4);
  const normal = trace(1, 4);
  const fast = trace(2, 4);
  assert.equal(crossings(normal), 4, 'four cycles in four seconds');
  assert.equal(crossings(slow), 2);
  assert.equal(crossings(fast), 8);
  for (const values of [slow, normal, fast]) {
    assert.ok(values.every(value => value >= 0 && value <= 1));
    // The spring lags the triangle a little, more at higher speed; H08 checks the visible travel.
    assert.ok(Math.max(...values.slice(120)) > 0.88, 'the cup reaches nearly fully open');
    assert.ok(Math.min(...values.slice(120)) < 0.12, 'and nearly fully closed');
  }

  // Speed outside the range is clamped to it, in both directions.
  const clamped = new HandMotion();
  clamped.configure({ mode: 'wah', speed: 99 });
  assert.equal(clamped.speed, 2);
  clamped.configure({ speed: 0 });
  assert.equal(clamped.speed, 0.5);
  assert.equal(WAH_HZ, 1);

  // Starting the wah from an open cup continues from that opening instead of jumping to closed.
  const fromOpen = trace(1, 1, 'open');
  assert.ok(fromOpen[0] === 1 && fromOpen[1] > 0.95, `first frames after joining: ${fromOpen.slice(0, 3)}`);
  assert.ok(Math.max(...fromOpen.slice(1).map((value, i) => Math.abs(value - fromOpen[i]))) < 0.15, 'no frame-to-frame jump');
});

test('H06 · motion: long frames are limited, and reduced motion removes the easing but keeps the loop', () => {
  const motion = new HandMotion();
  motion.configure({ mode: 'wah' });
  const before = motion.phase;
  motion.update(10);
  assert.ok(Math.abs(((motion.phase - before + 1) % 1) - 0.05) < 1e-9, 'a 10 s stall advances 50 ms at most');
  motion.update(NaN);
  motion.update(-1);

  const instant = new HandMotion({ smooth: false });
  instant.configure({ mode: 'open' });
  assert.equal(instant.value, 1, 'the cup opens at once');
  instant.configure({ mode: 'manual', manual: 0.25 });
  assert.equal(instant.value, 0.25);
  instant.configure({ mode: 'wah', speed: 1 });
  const seen = new Set();
  for (let i = 0; i < 100; i += 1) {
    instant.update(1 / 100);
    seen.add(Math.round(instant.value * 100));
    assert.ok(Math.abs(instant.value - (1 - Math.abs(2 * instant.phase - 1))) < 1e-12, 'follows the triangle exactly');
  }
  assert.ok(seen.size > 40, 'wah still sweeps through the whole range');
});

test('H07 · sleeves: rings around the forearm, facing outward, wide enough for the arm, fading toward the elbow', () => {
  for (const [name, asset] of assets) {
    const scene = new HandScene(asset);
    scene.hands.forEach(({ sleeve }, side) => {
      const count = (SLEEVE.rings + 1) * SLEEVE.segments;
      assert.equal(sleeve.positions.length, count * 3);
      assert.equal(sleeve.indices.length, SLEEVE.rings * SLEEVE.segments * 6);
      assert.ok(sleeve.indices.every(i => i < count));
      assert.ok(sleeve.positions.every(Number.isFinite));
      assert.equal(sleeve.occ[0], 0);
      assert.equal(sleeve.occ.at(-1), 1);
      assert.ok(sleeve.occ.every((n, i) => i === 0 || n >= sleeve.occ[i - 1]), 'reach grows from cuff to elbow');

      const [wx, wy, wz, dx, dy, dz] = asset.hands[side].arms[0];
      const about = (P, v) => {
        const q = [P[v] - wx, P[v + 1] - wy, P[v + 2] - wz];
        const t = q[0] * dx + q[1] * dy + q[2] * dz;
        return [t, Math.hypot(q[0] - dx * t, q[1] - dy * t, q[2] - dz * t)];
      };
      // every normal points away from the arm's axis
      for (let v = 0; v < sleeve.positions.length; v += 3) {
        const [t] = about(sleeve.positions, v);
        const away = [0, 1, 2].reduce((sum, k) => sum + sleeve.normals[v + k] * (sleeve.positions[v + k] - [wx + dx * t, wy + dy * t, wz + dz * t][k]), 0);
        assert.ok(away > 0);
      }
      // the arm inside: its widest point at each distance is narrower than the widest point of the cloth there
      const { positions } = asset.hands[side].poses[0];
      const widest = (P, from, to) => { let r = 0; for (let v = 0; v < P.length; v += 3) { const [t, d] = about(P, v); if (t >= from && t < to && d < 70) r = Math.max(r, d); } return r; };
      for (let t = SLEEVE.from + 5; t < 90; t += 12) {
        const arm = widest(positions, t, t + 12), cloth = widest(sleeve.positions, t - 7, t + 19);
        assert.ok(arm > 10 && cloth > arm, `${name}, side ${side}, ${t} mm: arm ${arm.toFixed(1)}, cloth ${cloth.toFixed(1)}`);
      }
    });
  }
});

test('H08 · HandScene poses the hands from the motion and tells the renderer when there is something new', () => {
  const scene = new HandScene(phone);
  const { version } = scene;
  assert.equal(scene.openness, 0);
  assert.equal(scene.update(1 / 60), false, 'a held pose is idle');
  assert.equal(scene.version, version, 'and sends nothing');
  const [left, right] = scene.hands;
  assert.deepEqual(left.changes, ['occ'], 'only the shade of the still hand changes');
  assert.deepEqual(right.changes, ['positions', 'normals', 'tangents', 'occ']);
  const closed = right.positions.slice(), light = left.occ.slice(), cuff = right.sleeve.positions.slice();

  scene.configure({ mode: 'open' });
  assert.equal(scene.update(1 / 60), true);
  assert.ok(scene.openness > 0 && scene.openness < 1 && scene.version > version);
  let guard = 0;
  while (scene.update(1 / 60) && guard++ < 200);
  assert.equal(scene.openness, 1);
  assert.deepEqual(right.positions, phone.hands[RIGHT].poses.at(-1).positions);
  assert.ok(maxDifference(light, left.occ) > 0.05 && maxDifference(cuff, right.sleeve.positions) > 5, 'shade and sleeve follow');

  scene.configure({ mode: 'hold' });
  guard = 0;
  while (scene.update(1 / 60) && guard++ < 200);
  assert.ok(maxDifference(closed, right.positions) < 1e-3, 'and the cup closes back');
  assert.deepEqual(closed, phone.hands[RIGHT].poses[0].positions, 'the stored steps are never written to');
});

test('H08 · even at the fastest wah the cup still opens and closes almost completely', () => {
  for (const [speed, most] of [[SPEED_RANGE[0], 0.94], [1, 0.92], [SPEED_RANGE[1], 0.88]]) {
    const scene = new HandScene(phone);
    scene.configure({ mode: 'wah', speed });
    let [low, high] = [Infinity, 0];
    for (let frame = 0; frame < 4 * 60; frame += 1) {
      scene.motion.update(1 / 60);
      if (frame < 60) continue;
      low = Math.min(low, scene.motion.value);
      high = Math.max(high, scene.motion.value);
    }
    assert.ok(high > most, `speed ${speed}: opens to ${(100 * high).toFixed(1)} %`);
    assert.ok(low < 1 - most, `speed ${speed}: closes to ${(100 * low).toFixed(1)} %`);
  }
});
