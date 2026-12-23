import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FACE_BOX, MOUTH_BOX, UNIT, buildFace, lipGrid, lipMeshes, loadFace, subdivide } from '../anatomy.mjs';
import { fromBase64, gunzip } from '../packed.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const models = await Promise.all(['compact-study', 'slide-study'].map(async id => JSON.parse(await read(`../models/${id}.json`))));
const packed = await read('../assets/head/head.txt');
const face = await loadFace({ files: { 'head/head.txt': packed } });

const mm = units => units / UNIT;
/** Positions in millimetres. */
const points = ({ vertices }) => Array.from({ length: vertices.length / 6 }, (_, i) => [...vertices.subarray(6 * i, 6 * i + 3)].map(mm));
/** Edges that only one triangle uses. */
function openEdges(indices) {
  const seen = new Map();
  for (let t = 0; t < indices.length; t += 3) for (let k = 0; k < 3; k += 1) {
    const [a, b] = [indices[t + k], indices[t + (k + 1) % 3]];
    const key = Math.min(a, b) * 65536 + Math.max(a, b);
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  assert.ok([...seen.values()].every(n => n <= 2), 'an edge is shared by more than two triangles');
  return [...seen].filter(([, n]) => n === 1).map(([key]) => [Math.floor(key / 65536), key % 65536]);
}

test('A01 · the face is life-size, faces the instrument, and is open only at the mouth and the neck', () => {
  const P = points(face);
  assert.ok(P.length <= 65536 && face.indices instanceof Uint16Array && face.indices.every(i => i < P.length));
  assert.ok(face.vertices.every(Number.isFinite));
  for (let v = 0; v < face.vertices.length; v += 6) assert.ok(Math.abs(Math.hypot(...face.vertices.subarray(v + 3, v + 6)) - 1) < 1e-4, 'unit normals');

  const span = (axis, keep) => { const v = P.filter(keep).map(p => p[axis]); return Math.max(...v) - Math.min(...v); };
  const breadth = span(0, p => p[1] > 75 && p[1] < 150); // above the ears
  assert.ok(breadth > 150 && breadth < 172, `breadth ${breadth}`);
  const chin = Math.min(...P.filter(p => Math.abs(p[0]) < 3 && p[2] < 45).map(p => p[1]));
  const height = Math.max(...P.map(p => p[1])) - chin;
  assert.ok(height > 210 && height < 245, `chin to crown ${height}`);
  const nose = P.reduce((best, p) => (p[2] < best[2] ? p : best));
  assert.ok(Math.abs(nose[0]) < 2 && nose[1] > 25 && nose[1] < 60, 'the nose points at the audience, above the instrument');

  assert.ok(P.every(p => p[2] * UNIT < 13.5), 'the depth that scene.mjs counts on when it draws the whole head');

  const rim = openEdges(face.indices).map(([a]) => P[a]);
  const mouth = rim.filter(p => Math.hypot(p[0], p[1]) < 26), neck = rim.filter(p => p[1] < -70);
  assert.ok(mouth.length > 50 && neck.length > 50);
  assert.equal(mouth.length + neck.length, rim.length);
});

test('A02 · the face never enters the instrument, at any hole of either model', () => {
  const P = points(face);
  for (const { id, geometry, positions } of models) {
    const [w, h, d] = [geometry.width / 2, geometry.height / 2, geometry.depth].map(mm);
    for (const { contact } of positions) {
      const depth = Math.max(...P.map(([x, y, z]) => Math.min(w - Math.abs(x + mm(contact[0])), h - Math.abs(y), -1 - z, z + d)));
      assert.ok(depth < 0.5, `${id} at ${contact[0]}: ${depth.toFixed(2)} mm deep`);
    }
  }
});

for (const model of models) {
  test(`A03 · the lips close around one hole of ${model.id}`, () => {
    const half = mm(model.geometry.height / 2);
    const grid = lipGrid(120, 44, half);
    const P = Array.from({ length: grid.length / 3 }, (_, i) => [...grid.subarray(3 * i, 3 * i + 3)]);
    const hole = model.holes[3], next = model.holes[4];
    // straight through the opening nothing is in the way of the hole, and its neighbour is covered
    const across = P.filter(p => Math.abs(p[1]) < 1).map(p => Math.abs(p[0]));
    const upright = P.filter(p => Math.abs(p[0]) < 1).map(p => Math.abs(p[1]));
    assert.ok(Math.min(...across) > mm(hole.width / 2) && Math.min(...upright) > mm(hole.height / 2));
    assert.ok(Math.min(...across) < mm(next.x - hole.x - next.width / 2));
    assert.ok(Math.max(...across) > 20 && Math.max(...across) < 27, 'a pursed mouth, 40 to 54 mm wide');
    // the body starts just behind the mouthpiece face; the raised covers a little further in
    const sunk = P.map(([, y, z]) => Math.max(Math.min(half - Math.abs(y), -0.9 - z), Math.min(half + 0.8 - Math.abs(y), -5 - z)));
    assert.ok(Math.max(...sunk) < 0.7, `sinks ${Math.max(...sunk)} mm`);
    assert.ok(Math.min(...P.map(p => p[2])) > -12, 'the lips stay inside the 12 mm that the hands leave free');

    const lips = lipMeshes(model.geometry.height);
    const Q = points(lips);
    assert.ok(lips.vertices.every(Number.isFinite));
    for (const part of ['outer', 'inner', 'edge']) assert.ok(lips[part].length > 0 && lips[part].every(i => i < Q.length), part);
    assert.equal(openEdges(lips.edge).length, 0, 'the line around the opening is a closed ring');
    assert.ok(lips.inner.every(i => Math.hypot(Q[i][0], Q[i][1]) > 4.5), 'the see-through side leaves the opening free');
    assert.ok(lips.outer.every(i => Math.abs(Q[i][1]) > half - 2 || Math.abs(Q[i][0]) > 10), 'the red of the lips stays off the holes in the middle');
  });
}

test('A04 · face and lips meet: the opening of the face follows the border of the lips', () => {
  const P = points(face), rim = openEdges(face.indices).map(([a]) => P[a]).filter(p => Math.hypot(p[0], p[1]) < 26);
  const { vertices } = lipMeshes(models[0].geometry.height), lips = points({ vertices });
  for (const p of rim) {
    const gap = Math.min(...lips.map(q => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    assert.ok(gap < 1.2, `gap of ${gap.toFixed(2)} mm at ${p.map(n => n.toFixed(1))}: run scripts/make_head.py after changing the lips`);
  }
});

test('A05 · one round of subdivision keeps a closed surface closed and flat borders flat', () => {
  const octahedron = subdivide(Float32Array.from([1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1]),
    Uint16Array.from([0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5]));
  assert.equal(octahedron.P.length / 3, 6 + 12);
  assert.equal(octahedron.T.length / 3, 32);
  assert.equal(openEdges(octahedron.T).length, 0);
  const sheet = subdivide(Float32Array.from([0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0]), Uint16Array.from([0, 1, 2, 0, 2, 3]));
  assert.ok(sheet.P.every((n, i) => (i % 3 === 2 ? n === 0 : n >= 0 && n <= 2)));
  assert.equal(openEdges(sheet.T).length, 8);
});

test('A06 · the camera boxes hold what they promise', () => {
  const inside = ([x, y, z], [lo, hi]) => [x, y, z].every((n, axis) => n * UNIT >= lo[axis] - 1e-6 && n * UNIT <= hi[axis] + 1e-6);
  const P = points(face), front = P.filter(p => p[2] < 15 && p[1] > -55 && p[1] < 100 && Math.abs(p[0]) < 60);
  assert.ok(front.length > 500 && front.every(p => inside(p, FACE_BOX)), 'chin to forehead');
  assert.ok(points(lipMeshes(models[0].geometry.height)).every(p => inside(p, MOUTH_BOX)), 'the whole mouth');
});

test('A07 · damaged head files are refused with a clear message', async () => {
  const bytes = await gunzip(fromBase64(packed));
  assert.doesNotThrow(() => buildFace(bytes));
  const broken = bytes.slice(); broken[0] = 0;
  assert.throws(() => buildFace(broken), /3D 파일 형식 오류: 머리말/);
  assert.throws(() => buildFace(bytes.slice(0, bytes.length - 10)), /3D 파일 형식 오류/);
  assert.throws(() => buildFace(new Uint8Array(4)), /크기/);
  await assert.rejects(loadFace({ files: {} }), /내장 파일이 없습니다/);
});
