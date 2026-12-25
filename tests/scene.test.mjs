import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { CAMERA_UP, PRESETS, calculateView, cameraDirection, headDepth, viewBoxes } from '../scene.mjs';
import { GRIPS } from '../domain.mjs';

const models = await Promise.all(['diatonic-10', 'chromatic-12'].map(async id =>
  JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'))));
const directions = [...Object.values(PRESETS), cameraDirection(2.55, 0.12), cameraDirection(Math.PI / 3, Math.PI / 5), cameraDirection(1, -1.4)];

function nearlyEqual(actual, expected, error = 1e-7) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < error,
    `${actual} is not near ${expected}`));
}

test('T02 · player-relative preset axes and default world up are consistent', () => {
  assert.deepEqual(PRESETS.front, [0, 0, -1]);
  assert.deepEqual(PRESETS.back, [0, 0, 1]);
  assert.deepEqual(PRESETS.left, [-1, 0, 0]);
  assert.deepEqual(PRESETS.right, [1, 0, 0]);
  assert.deepEqual(CAMERA_UP, [0, 1, 0]);
  nearlyEqual(cameraDirection(Math.PI, 0), PRESETS.front);
  nearlyEqual(cameraDirection(0, 0), PRESETS.back);
  nearlyEqual(cameraDirection(-Math.PI / 2, 0), PRESETS.left);
  nearlyEqual(cameraDirection(Math.PI / 2, 0), PRESETS.right);
});

test('T02 · the camera looks at the middle of what it shows, from the asked direction, with every corner in the picture', () => {
  for (const model of models) for (const grip of [undefined, ...Object.values(GRIPS[model.id]).map(({ asset }) => asset)]) {
    const boxes = viewBoxes(model, grip);
    const lo = [0, 1, 2].map(axis => Math.min(...boxes.map(box => box[0][axis])));
    const hi = [0, 1, 2].map(axis => Math.max(...boxes.map(box => box[1][axis])));
    for (const direction of directions) for (const aspect of [0.5, 0.75, 1, 1.6, 2.5]) {
      const { eye, target, up, distance, fov } = calculateView(direction, aspect, boxes);
      nearlyEqual(target, lo.map((n, axis) => (n + hi[axis]) / 2));
      nearlyEqual(up, CAMERA_UP);
      nearlyEqual(eye.map((n, axis) => (n - target[axis]) / distance), direction);

      const right = [direction[2], 0, -direction[0]].map(n => n / Math.hypot(direction[0], direction[2]));
      const vertical = [
        direction[1] * right[2] - direction[2] * right[1],
        direction[2] * right[0] - direction[0] * right[2],
        direction[0] * right[1] - direction[1] * right[0],
      ];
      const dot = (a, b) => a.reduce((sum, n, axis) => sum + n * b[axis], 0);
      const tan = Math.tan(fov / 2);
      for (const box of boxes) for (const x of [0, 1]) for (const y of [0, 1]) for (const z of [0, 1]) {
        const p = [box[x][0], box[y][1], box[z][2]].map((n, axis) => n - target[axis]);
        const along = distance - dot(p, direction);
        assert.ok(along > 0.1, 'in front of the camera');
        assert.ok(Math.abs(dot(p, right)) <= tan * aspect * along + 1e-9, `${model.id}: a corner is cut off sideways`);
        assert.ok(Math.abs(dot(p, vertical)) <= tan * along + 1e-9, `${model.id}: a corner is cut off vertically`);
      }
    }
  }
});

test('T02 · the framing belongs to the instrument: no hole moves the camera, and the outer holes still fit', () => {
  for (const model of models) {
    const near = viewBoxes(model);
    const [left, right] = [Math.min(...near.map(box => box[0][0])), Math.max(...near.map(box => box[1][0]))];
    for (const { contact } of model.positions) {
      assert.ok(left <= contact[0] - 1.45 && right >= contact[0] + 1.45, `${model.id}: the lips at ${contact[0]} run off the picture`);
    }
    // the same boxes whatever is chosen: viewBoxes does not take a position at all
    assert.deepEqual(viewBoxes({ ...model, defaultPositionId: model.positions[0].id }), near);
    assert.deepEqual(viewBoxes({ ...model, defaultPositionId: null }), near);
  }
});

test('H11 · showing the hands takes the camera further back, hiding them brings it close to the mouth', () => {
  const [diatonic] = models;
  for (const direction of directions) for (const aspect of [0.5, 1, 2.5]) {
    const near = calculateView(direction, aspect, viewBoxes(diatonic));
    const wide = calculateView(direction, aspect, viewBoxes(diatonic, 'diatonic'));
    assert.ok(wide.distance > near.distance * 1.15, `${near.distance} → ${wide.distance}`);
  }
});

test('T05 · close up from behind, only the front of the face is drawn; from every other side the whole head', () => {
  const WHOLE = 13.5 + 3; // no part of the head is further back than 13.5 (tests/anatomy.test.mjs), and the last 3 fade
  assert.ok(headDepth(PRESETS.back, 1) < 4, 'the back of the head gives way to the mouth');
  assert.ok(headDepth(PRESETS.back, 1) > 3, 'the face around the mouth stays');
  assert.ok(headDepth(PRESETS.back, 0) > WHOLE, 'with the hands in view the head is whole');
  for (const direction of [PRESETS.front, PRESETS.left, PRESETS.right, cameraDirection(2.55, 0.12), cameraDirection(-1.15, 0.19), cameraDirection(0, 1.4)]) {
    assert.ok(headDepth(direction, 1) > WHOLE, `${direction}`);
  }
  // Turning toward the back opens the head step by step, never the other way round.
  const depths = Array.from({ length: 60 }, (_, i) => headDepth(cameraDirection(Math.PI / 2 * (1 - i / 59), 0), 1));
  depths.slice(1).forEach((depth, i) => assert.ok(depth <= depths[i] + 1e-9 && depths[i] - depth < 1.6));
});
