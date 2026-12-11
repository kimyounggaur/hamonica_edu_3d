import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { check, parseGlb, readAccessor, readImage } from '../glb.mjs';
import {
  CLIP, HAND_ASSET_WIDTH, HandMotion, HandRig, HandScene, MAX_JOINTS, SLEEVE, SPEED_RANGE, WAH_HZ,
  handScale, loadHandAsset, parseHandAsset,
} from '../hands.mjs';

const bytes = new Uint8Array(await readFile(new URL('../assets/harmonica-hands-light.glb', import.meta.url)));
const compact = JSON.parse(await readFile(new URL('../models/compact-study.json', import.meta.url), 'utf8'));
const asset = parseHandAsset(bytes);
const SCALE = handScale(compact.geometry.width);

/** A tiny but valid GLB: one JSON chunk and one BIN chunk, both padded to 4 bytes. */
function makeGlb(json, bin = new Uint8Array(0)) {
  const pad = (data, fill) => {
    const out = new Uint8Array(Math.ceil(data.length / 4) * 4).fill(fill);
    out.set(data);
    return out;
  };
  const jsonChunk = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const binChunk = pad(bin, 0);
  const out = new Uint8Array(12 + 8 + jsonChunk.length + 8 + binChunk.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  const binStart = 20 + jsonChunk.length;
  view.setUint32(binStart, binChunk.length, true);
  view.setUint32(binStart + 4, 0x004e4942, true);
  out.set(binChunk, binStart + 8);
  return out;
}

const maxDifference = (a, b) => a.reduce((worst, value, index) => Math.max(worst, Math.abs(value - b[index])), 0);

test('H01 · GLB reader accepts a valid container and rejects damaged ones with a clear message', () => {
  const good = makeGlb({ asset: { version: '2.0' } }, new Uint8Array([1, 2, 3, 4]));
  const parsed = parseGlb(good);
  assert.equal(parsed.json.asset.version, '2.0');
  assert.deepEqual([...parsed.bin], [1, 2, 3, 4]);
  assert.equal(parseGlb(good.buffer).json.asset.version, '2.0', 'plain ArrayBuffers are accepted too');

  const badMagic = good.slice();
  badMagic[0] = 0;
  const badVersion = good.slice();
  badVersion[4] = 1;
  const truncated = good.slice(0, good.length - 2); // ends inside the BIN chunk's data
  const noBinChunk = good.slice(0, good.length - 12); // JSON chunk only
  const brokenJson = makeGlb({ asset: {} });
  brokenJson[20] = 0x7b + 1; // "{" becomes "|": no longer JSON
  for (const [damaged, message] of [
    [new Uint8Array(8), /GLB 크기/], [badMagic, /GLB 머리말/], [badVersion, /glTF 버전/],
    [truncated, /청크 길이/], [noBinChunk, /JSON·BIN 청크/], [brokenJson, /JSON 청크/],
    [null, /GLB 입력/], ['glb', /GLB 입력/],
  ]) {
    assert.throws(() => parseGlb(damaged), error => error instanceof TypeError && message.test(error.message));
  }
  assert.throws(() => check(false, '필드'), /손 모델 데이터 오류: 필드/);
  check(true, 'never thrown');
});

test('H01 · accessors honour strides and normalization, and refuse anything out of range or sparse', () => {
  const bin = new Uint8Array(48);
  const view = new DataView(bin.buffer);
  // Two VEC3 floats with a 16-byte stride (4 bytes of padding after each) ...
  [1, 2, 3].forEach((value, k) => view.setFloat32(k * 4, value, true));
  [4, 5, 6].forEach((value, k) => view.setFloat32(16 + k * 4, value, true));
  // ... then four normalized unsigned bytes in their own region.
  bin.set([0, 255, 51, 128], 32);
  const gltf = {
    bin,
    json: {
      bufferViews: [{ byteOffset: 0, byteLength: 28, byteStride: 16 }, { byteOffset: 32, byteLength: 4 }],
      accessors: [
        { bufferView: 0, componentType: 5126, count: 2, type: 'VEC3' },
        { bufferView: 1, componentType: 5121, count: 4, type: 'SCALAR', normalized: true },
        { bufferView: 0, componentType: 5126, count: 99, type: 'VEC3' },
        { bufferView: 0, componentType: 5126, count: 2, type: 'VEC3', sparse: { count: 1 } },
        { bufferView: 0, componentType: 1234, count: 2, type: 'VEC3' },
        { bufferView: 7, componentType: 5126, count: 1, type: 'SCALAR' },
      ],
      images: [{ bufferView: 1, mimeType: 'image/png', name: 'pixel' }, { uri: 'external.png' }],
    },
  };
  const strided = readAccessor(gltf, 0);
  assert.deepEqual([...strided.array], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([strided.count, strided.width], [2, 3]);
  const normalized = readAccessor(gltf, 1);
  assert.ok(normalized.array instanceof Float32Array);
  assert.deepEqual([...normalized.array].map(value => Math.round(value * 255)), [0, 255, 51, 128]);
  for (const index of [2, 3, 4, 5, 9]) assert.throws(() => readAccessor(gltf, index), TypeError, `accessor ${index}`);
  assert.equal(readImage(gltf, 0).mime, 'image/png');
  assert.equal(readImage(gltf, 0).name, 'pixel');
  assert.deepEqual([...readImage(gltf, 0).bytes], [0, 255, 51, 128]);
  assert.throws(() => readImage(gltf, 1), /이미지 1/, 'external image files are not supported');
});

test('H02 · the shipped asset has the rig, meshes, textures and clips that the viewer relies on', () => {
  assert.equal(asset.skins.length, 2, 'one skin per hand');
  for (const skin of asset.skins) {
    assert.equal(skin.joints.length, MAX_JOINTS);
    assert.equal(skin.inverseBind.length, MAX_JOINTS * 16);
    assert.equal(asset.nodes[skin.joints[0]].name.endsWith('forearm'), true, 'joint 0 is the forearm');
    assert.equal(asset.nodes[skin.joints[1]].name.endsWith('wrist'), true, 'joint 1 is the wrist');
  }
  assert.deepEqual(asset.meshes.map(mesh => mesh.name).sort(), ['Hand_L', 'Hand_R']);
  assert.deepEqual(asset.meshes.map(mesh => mesh.side).sort(), ['L', 'R']);
  for (const mesh of asset.meshes) {
    assert.ok(mesh.count > 10000 && mesh.indices.length / 3 > 15000 && mesh.indices.length / 3 < 25000);
    assert.equal(mesh.indices.length % 3, 0);
    assert.ok(mesh.indices.every(index => index < mesh.count));
    assert.ok(mesh.positions.every(Number.isFinite) && mesh.normals.every(Number.isFinite));
    for (let v = 0; v < mesh.count; v += 1) {
      const sum = mesh.weights[v * 4] + mesh.weights[v * 4 + 1] + mesh.weights[v * 4 + 2] + mesh.weights[v * 4 + 3];
      assert.ok(Math.abs(sum - 1) < 1e-3, `vertex ${v} weights sum to ${sum}`);
    }
  }
  for (const [key, image] of Object.entries(asset.images)) {
    assert.deepEqual([...image.bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${key} is a PNG`);
    assert.equal(image.mime, 'image/png');
  }
  assert.deepEqual([...asset.clips.keys()].sort(), [CLIP.closed, CLIP.open, CLIP.wah].sort());
  assert.ok(Math.abs(asset.clips.get(CLIP.wah).duration - 1) < 1e-6, 'Wah_Loop lasts one second');
  assert.equal(handScale(compact.geometry.width), compact.geometry.width / HAND_ASSET_WIDTH);
  assert.ok(Math.abs(SCALE - 62.255) < 0.01, 'one scene unit is about 16 mm');
});

test('H02 · parseHandAsset rejects a GLB without the hand rig, and loadHandAsset reads base64 or a URL', async () => {
  assert.throws(() => parseHandAsset(makeGlb({ asset: { version: '2.0' } }, new Uint8Array(4))), /장면 구성/);
  assert.throws(() => parseHandAsset(new Uint8Array(64)), /GLB/);

  const base64 = Buffer.from(bytes).toString('base64');
  const wrapped = base64.replace(/(.{76})/g, '$1\n');
  assert.equal((await loadHandAsset({ base64: wrapped })).meshes.length, 2, 'wrapped base64 decodes');

  const original = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const requested = [];
  try {
    globalThis.fetch = async (url, options) => {
      requested.push([String(url), options]);
      return String(url).includes('missing')
        ? { ok: false }
        : { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
    };
    assert.equal((await loadHandAsset({ url: 'https://example.test/hands.glb' })).clips.size, 3);
    await assert.rejects(loadHandAsset({ url: 'https://example.test/missing.glb' }), /손 모델 파일/);
    const controller = new AbortController();
    await loadHandAsset({ url: 'https://example.test/hands.glb', signal: controller.signal });
    assert.equal(requested.at(-1)[1].signal, controller.signal, 'the abort signal reaches fetch');
    await loadHandAsset();
    assert.match(requested.at(-1)[0], /assets\/harmonica-hands-light\.glb$/, 'default location next to the module');
  } finally {
    if (original) Object.defineProperty(globalThis, 'fetch', original);
    else delete globalThis.fetch;
  }
});

test('H03 · Wah_Loop is exactly closed → open → closed, so openness 0..1 reuses the authored poses', () => {
  const rig = new HandRig(asset);
  const wah = asset.clips.get(CLIP.wah);
  const worlds = {};
  const snapshot = (name, time) => {
    rig.sample(name, time);
    rig.update();
    return Float32Array.from(rig.world);
  };
  worlds.closed = snapshot(CLIP.closed, 0);
  worlds.open = snapshot(CLIP.open, 0);
  worlds.wahStart = snapshot(CLIP.wah, 0);
  worlds.wahMiddle = snapshot(CLIP.wah, wah.duration / 2);
  worlds.wahEnd = snapshot(CLIP.wah, wah.duration);

  assert.ok(maxDifference(worlds.closed, worlds.wahStart) < 2e-3, 'Wah(0) is the closed hold');
  assert.ok(maxDifference(worlds.closed, worlds.wahEnd) < 2e-3, 'Wah(1 s) is the closed hold again');
  assert.ok(maxDifference(worlds.open, worlds.wahMiddle) < 2e-3, 'Wah(0.5 s) is the open pose');
  assert.ok(maxDifference(worlds.closed, worlds.open) > 0.02, 'the two poses really differ');

  rig.setOpenness(0);
  assert.ok(maxDifference(rig.world, worlds.closed) < 2e-3);
  rig.setOpenness(1);
  assert.ok(maxDifference(rig.world, worlds.open) < 2e-3);
  assert.equal(rig.setOpenness(7), 1, 'openness is clamped');
  assert.equal(rig.setOpenness(-3), 0);
  assert.equal(rig.setOpenness(NaN), 0);
  assert.throws(() => rig.sample('No_Such_Clip', 0), /클립/);
});

test('H03 · opening the cup moves the right hand smoothly and monotonically, and the left hand stays put', () => {
  const rig = new HandRig(asset);
  const nodeIndex = (prefix) => asset.skins[prefix === 'L_' ? 0 : 1].joints
    .filter(node => asset.nodes[node].name.startsWith(prefix));
  const [leftJoints, rightJoints] = [nodeIndex('L_'), nodeIndex('R_')];
  assert.equal(leftJoints.length, MAX_JOINTS);
  assert.equal(rightJoints.length, MAX_JOINTS);
  const position = node => [12, 13, 14].map(k => rig.world[node * 16 + k]);
  const distance = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

  rig.setOpenness(0);
  const home = Object.fromEntries([...leftJoints, ...rightJoints].map(node => [node, position(node)]));
  let previous = 0;
  let leftTravel = 0;
  for (let step = 1; step <= 20; step += 1) {
    rig.setOpenness(step / 20);
    const travel = Math.max(...rightJoints.map(node => distance(position(node), home[node])));
    assert.ok(travel >= previous - 1e-6, `travel shrank at ${step / 20}: ${travel} < ${previous}`);
    previous = travel;
    leftTravel = Math.max(leftTravel, ...leftJoints.map(node => distance(position(node), home[node])));
  }
  assert.ok(previous > 0.02 && previous < 0.12, `the cup opens by ${(previous * 1000).toFixed(1)} mm`);
  assert.ok(leftTravel < 0.5e-3, `the holding hand moved ${(leftTravel * 1000).toFixed(2)} mm`);
});

test('H04 · closed pose is the bind pose: skinned vertices equal the stored ones at scene scale', () => {
  const rig = new HandRig(asset);
  rig.setOpenness(0);
  for (let skin = 0; skin < asset.skins.length; skin += 1) {
    const rows = rig.skinRows(skin, SCALE);
    for (let joint = 0; joint < MAX_JOINTS; joint += 1) {
      const expected = [SCALE, 0, 0, 0, 0, SCALE, 0, 0, 0, 0, SCALE, 0];
      assert.ok(maxDifference(rows.subarray(joint * 12, joint * 12 + 12), expected) < SCALE * 1e-5, `skin ${skin} joint ${joint}`);
    }
  }
  asset.meshes.forEach((mesh, index) => {
    const skinned = rig.skinVertices(index, SCALE);
    const stored = Float32Array.from(mesh.positions, value => value * SCALE);
    assert.ok(maxDifference(skinned, stored) < 1e-3, `${mesh.name} deviates ${maxDifference(skinned, stored)}`);
  });
});

test('H04 · the GPU row layout is the same affine matrix as the full 4x4 skin matrix', () => {
  const rig = new HandRig(asset);
  for (const openness of [0, 0.37, 1]) {
    rig.setOpenness(openness);
    for (let skin = 0; skin < asset.skins.length; skin += 1) {
      const full = rig.skinMatrices(skin, SCALE, new Float32Array(MAX_JOINTS * 16));
      const rows = rig.skinRows(skin, SCALE);
      for (let joint = 0; joint < MAX_JOINTS; joint += 1) {
        for (let row = 0; row < 3; row += 1) {
          for (let col = 0; col < 4; col += 1) {
            const fromFull = full[joint * 16 + col * 4 + row];
            assert.ok(Math.abs(rows[joint * 12 + row * 4 + col] - fromFull) < 1e-3 * Math.max(1, Math.abs(fromFull)));
          }
        }
        const bottom = [3, 7, 11, 15].map(k => full[joint * 16 + k]);
        assert.ok(maxDifference(bottom, [0, 0, 0, 1]) < 1e-6, `joint ${joint} is not affine: ${bottom}`);
      }
    }
  }
});

test('H04 · skinned vertices stay finite and the hand really deforms when the cup opens', () => {
  const rig = new HandRig(asset);
  rig.setOpenness(0);
  const closed = asset.meshes.map((_, index) => rig.skinVertices(index, SCALE));
  rig.setOpenness(1);
  asset.meshes.forEach((mesh, index) => {
    const open = rig.skinVertices(index, SCALE);
    assert.ok(open.every(Number.isFinite));
    const moved = maxDifference(open, closed[index]);
    if (mesh.side === 'R') assert.ok(moved > 0.3, `right hand moved only ${moved} scene units`);
    else assert.ok(moved < 0.01, `left hand moved ${moved} scene units`);
  });
});

test('H05 · framing bounds cover both hands over the whole motion, without the forearm stubs', () => {
  const scene = new HandScene(asset);
  const [lo, hi] = scene.sceneBounds(SCALE);
  assert.ok(lo.every(Number.isFinite) && hi.every(Number.isFinite));
  lo.forEach((value, axis) => assert.ok(value < hi[axis]));
  // The harmonica is 6.35 units wide; both hands wrap around it, so they reach past both of its ends.
  assert.ok(lo[0] < -compact.geometry.width / 2 && hi[0] > compact.geometry.width / 2);
  assert.ok(lo[2] < -1 && hi[2] > 1, 'hands span the body depth in z');

  // Every non-arm vertex, at the extremes and in between, lies inside the reported box.
  const rig = new HandRig(asset);
  const slack = 1e-3;
  for (const openness of [0, 0.2, 0.5, 0.8, 1]) {
    rig.setOpenness(openness);
    asset.meshes.forEach((mesh, index) => {
      const points = rig.skinVertices(index, SCALE);
      for (let v = 0; v < mesh.count; v += 1) {
        let arm = 0;
        for (let k = 0; k < 4; k += 1) if (mesh.joints[v * 4 + k] <= 1) arm += mesh.weights[v * 4 + k];
        if (arm > 0.5) continue;
        for (let axis = 0; axis < 3; axis += 1) {
          const value = points[v * 3 + axis];
          assert.ok(value >= lo[axis] - slack && value <= hi[axis] + slack, `axis ${axis}: ${value} outside ${lo[axis]}..${hi[axis]}`);
        }
      }
    });
  }
  // Measuring bounds must leave the pose where it was.
  const before = Float32Array.from(scene.rig.world);
  scene.rig.framingBounds(1);
  assert.deepEqual([...scene.rig.world], [...before]);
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
    // The spring lags the triangle a little (more at higher speed). The authored clip is eased at both
    // ends, so these clip-time values are >96 % of the visible travel; H08 checks that in pose space.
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

test('H07 · sleeves: closed tubes bound to the forearm joint, outward-facing, and wide enough for the forearm', () => {
  const scene = new HandScene(asset);
  assert.equal(scene.sleeves.length, 2);
  scene.sleeves.forEach((sleeve, skin) => {
    assert.equal(sleeve.skin, skin);
    assert.equal(sleeve.sleeve, true);
    assert.equal(sleeve.side, asset.meshes.find(mesh => mesh.skin === skin).side);
    assert.equal(sleeve.count, (SLEEVE.rings + 1) * SLEEVE.segments + SLEEVE.segments + 1);
    assert.equal(sleeve.indices.length, (SLEEVE.rings * SLEEVE.segments * 2 + SLEEVE.segments) * 3);
    assert.ok(sleeve.indices.every(index => index < sleeve.count));
    for (let v = 0; v < sleeve.count; v += 1) {
      assert.equal(sleeve.joints[v * 4], 0, 'joint 0 is the forearm');
      assert.deepEqual([...sleeve.weights.subarray(v * 4, v * 4 + 4)], [1, 0, 0, 0]);
      assert.ok(Math.abs(Math.hypot(...sleeve.normals.subarray(v * 3, v * 3 + 3)) - 1) < 1e-4, 'unit normals');
    }
    assert.ok(sleeve.positions.every(Number.isFinite));

    // Winding: every triangle's face normal agrees with the analytic outward normals of its vertices.
    let outward = 0;
    for (let t = 0; t < sleeve.indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => sleeve.indices[t + k]);
      const p = i => [...sleeve.positions.subarray(i * 3, i * 3 + 3)];
      const [pa, pb, pc] = [p(a), p(b), p(c)];
      const u = pb.map((v, k) => v - pa[k]);
      const w = pc.map((v, k) => v - pa[k]);
      const face = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      const vertexNormal = [0, 1, 2].map(k => sleeve.normals[a * 3 + k] + sleeve.normals[b * 3 + k] + sleeve.normals[c * 3 + k]);
      if (face[0] * vertexNormal[0] + face[1] * vertexNormal[1] + face[2] * vertexNormal[2] > 0) outward += 1;
    }
    assert.equal(outward, sleeve.indices.length / 3, 'counter-clockwise triangles face outward');
  });

  // Forearm-only vertices of the hand mesh, in the forearm joint's frame: inside the sleeve up to its open end.
  const rig = new HandRig(asset);
  rig.setOpenness(0);
  asset.meshes.forEach((mesh, skin) => {
    const bind = asset.skins[skin].inverseBind.subarray(0, 16); // forearm joint: world → joint
    let inspected = 0;
    for (let v = 0; v < mesh.count; v += 1) {
      if (mesh.joints[v * 4] !== 0 || mesh.weights[v * 4] < 0.999) continue;
      const [x, y, z] = [0, 1, 2].map(row => bind[row] * mesh.positions[v * 3] + bind[4 + row] * mesh.positions[v * 3 + 1] +
        bind[8 + row] * mesh.positions[v * 3 + 2] + bind[12 + row]);
      if (y < SLEEVE.y0 || y > SLEEVE.y1) continue;
      const t = (y - SLEEVE.y0) / (SLEEVE.y1 - SLEEVE.y0);
      const f = 1 + 0.06 * (1 - t) + 0.05 * Math.max(0, (t - 0.85) / 0.15);
      assert.ok((x / (SLEEVE.rx * f)) ** 2 + (z / (SLEEVE.rz * f)) ** 2 < 1, `forearm vertex ${v} pokes through the sleeve`);
      inspected += 1;
    }
    assert.ok(inspected > 50, `${mesh.name}: ${inspected} forearm vertices inspected`);
  });
});

test('H08 · HandScene poses the rig from the motion and reports whether it is still moving', () => {
  const scene = new HandScene(asset);
  assert.equal(scene.openness, 0);
  assert.equal(scene.update(1 / 60), false, 'a held pose is idle');
  const leftClosed = Float32Array.from(scene.boneRows(0, SCALE));
  const rightClosed = Float32Array.from(scene.boneRows(1, SCALE));

  scene.configure({ mode: 'open' });
  assert.equal(scene.update(1 / 60), true);
  assert.ok(scene.openness > 0 && scene.openness < 1);
  assert.ok(maxDifference(rightClosed, scene.boneRows(1, SCALE)) > 1e-3, 'the right hand skin moved');

  let guard = 0;
  while (scene.update(1 / 60) && guard++ < 200);
  assert.equal(scene.openness, 1);
  assert.equal(scene.rows.length, 2);
  assert.ok(scene.rows.every(rows => rows.length === MAX_JOINTS * 12));
  assert.ok(maxDifference(leftClosed, scene.boneRows(0, SCALE)) < 1e-3 * SCALE, 'the holding hand never moves');

  scene.configure({ mode: 'hold' });
  guard = 0;
  while (scene.update(1 / 60) && guard++ < 200);
  assert.ok(maxDifference(rightClosed, scene.boneRows(1, SCALE)) < 1e-4 * SCALE, 'and the cup closes back to the bind pose');
});

test('H08 · even at the fastest wah the cup still opens and closes almost completely in pose space', () => {
  const scene = new HandScene(asset);
  const probe = asset.skins[1].joints.find(node => asset.nodes[node].name === 'R_index-finger-tip');
  assert.ok(probe !== undefined);
  const position = () => [12, 13, 14].map(k => scene.rig.world[probe * 16 + k]);
  const home = position();
  const travel = () => Math.hypot(...position().map((value, axis) => value - home[axis]));
  scene.rig.setOpenness(1);
  const full = travel();
  scene.rig.setOpenness(0);
  assert.ok(full > 0.02, 'the probe joint really travels');

  for (const speed of SPEED_RANGE) {
    const fresh = new HandScene(asset);
    fresh.configure({ mode: 'wah', speed });
    let [low, high] = [Infinity, 0];
    for (let frame = 0; frame < 4 * 120; frame += 1) {
      fresh.update(1 / 120);
      if (frame < 120) continue;
      const here = [12, 13, 14].map(k => fresh.rig.world[probe * 16 + k]);
      const moved = Math.hypot(...here.map((value, axis) => value - home[axis]));
      low = Math.min(low, moved);
      high = Math.max(high, moved);
    }
    assert.ok(high > 0.94 * full, `speed ${speed}: opens to ${(100 * high / full).toFixed(1)} %`);
    assert.ok(low < 0.06 * full, `speed ${speed}: closes to ${(100 * low / full).toFixed(1)} %`);
  }
});
