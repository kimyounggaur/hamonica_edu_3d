import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MOUTH_BOX, UNIT, lipGrid, lipMeshes } from '../anatomy.mjs';

// These lips stand in for the head until it has loaded. The head itself is tested in face.test.mjs.
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const models = await Promise.all(['diatonic-10', 'chromatic-12'].map(async id => JSON.parse(await read(`../models/${id}.json`))));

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

for (const model of models) {
  test(`A01 · the stand-in lips close around one hole of ${model.id}`, () => {
    const half = mm(model.geometry.height / 2);
    const grid = lipGrid(120, 44, half);
    const P = Array.from({ length: grid.length / 3 }, (_, i) => [...grid.subarray(3 * i, 3 * i + 3)]);
    const hole = model.holes[3], next = model.holes[4];
    // straight through the opening nothing is in the way of the hole, and its neighbour is covered
    const across = P.filter(p => Math.abs(p[1]) < 1).map(p => Math.abs(p[0]));
    const upright = P.filter(p => Math.abs(p[0]) < 1).map(p => Math.abs(p[1]));
    // They only mark the place for the moment the head takes to load: open around the hole, and closed before the next one's middle.
    assert.ok(Math.min(...across) > mm(hole.width / 2) && Math.min(...upright) > Math.min(4, mm(hole.height / 2)));
    assert.ok(Math.min(...across) < mm(next.x - hole.x));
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
    assert.ok(lips.inner.every(i => Math.hypot(Q[i][0], Q[i][1]) > mm(hole.width / 2)), 'the see-through side leaves the opening free');
    assert.ok(lips.outer.every(i => Math.abs(Q[i][1]) > mm(hole.height / 2) || Math.abs(Q[i][0]) > mm(hole.width / 2)), 'the red of the lips stays off the hole in the middle');
  });
}

test('A02 · the camera box holds the whole mouth', () => {
  for (const model of models) {
    for (const p of points(lipMeshes(model.geometry.height))) {
      assert.ok(p.every((n, axis) => n * UNIT >= MOUTH_BOX[0][axis] - 1e-6 && n * UNIT <= MOUTH_BOX[1][axis] + 1e-6), `${p}`);
    }
  }
});
