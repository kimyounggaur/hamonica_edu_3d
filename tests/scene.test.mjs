import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_UP, PRESETS, calculateView, cameraDirection } from '../scene.mjs';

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

test('T02 · fitting different viewports and instrument widths preserves preset direction and target', () => {
  for (const direction of [...Object.values(PRESETS), cameraDirection(Math.PI / 3, Math.PI / 5)]) {
    const reference = calculateView(direction, 1.6, 6.35);
    for (const aspect of [0.75, 1, 1.6, 2]) {
      for (const width of [4.5, 6.35, 7.5]) {
        const { eye, target, up, distance } = calculateView(direction, aspect, width);
        const offset = eye.map((value, index) => value - target[index]);
        const norm = Math.hypot(...offset);
        assert.ok(norm > 0 && Number.isFinite(distance));
        nearlyEqual(offset.map((value) => value / norm), direction);
        nearlyEqual(target, reference.target);
        nearlyEqual(up, CAMERA_UP);
      }
    }
  }
});

test('H11 · extra bounds (the hands) widen the fit, keep the direction, and can re-center the camera', () => {
  // Scene-space box around both hands, roughly what the viewer passes for the diatonic model.
  const hands = [[-6.2, -5.9, -7.5], [6.5, 4.2, 3.7]];
  for (const direction of [...Object.values(PRESETS), cameraDirection(2.55, 0.2)]) {
    for (const aspect of [0.5, 1, 2.5]) {
      const bare = calculateView(direction, aspect, 6.35, [0.4, 0, 0.1]);
      assert.deepEqual(calculateView(direction, aspect, 6.35, [0.4, 0, 0.1], []), bare, 'no extras, no change');
      assert.equal(calculateView(direction, aspect, 6.35, [0.4, 0, 0.1], [[[-0.1, 0.5, 0], [0.1, 0.6, 0.1]]]).distance,
        bare.distance, 'a box already inside the fit changes nothing');

      const wide = calculateView(direction, aspect, 6.35, [0.4, 0, 0.1], [hands]);
      assert.ok(wide.distance > bare.distance, 'the hands need more room');
      nearlyEqual(wide.target, bare.target);
      const offset = wide.eye.map((value, index) => value - wide.target[index]);
      nearlyEqual(offset.map(value => value / wide.distance), direction);

      // Every corner of the hand box lies inside the frustum that the returned view describes.
      const forward = direction.map(value => value / Math.hypot(...direction));
      const right = [forward[2], 0, -forward[0]].map(value => value / (Math.hypot(forward[0], forward[2]) || 1));
      const vertical = [
        forward[1] * right[2] - forward[2] * right[1],
        forward[2] * right[0] - forward[0] * right[2],
        forward[0] * right[1] - forward[1] * right[0],
      ];
      const tan = Math.tan(wide.fov / 2);
      for (const x of [hands[0][0], hands[1][0]]) for (const y of [hands[0][1], hands[1][1]]) for (const z of [hands[0][2], hands[1][2]]) {
        const p = [x - wide.target[0], y - wide.target[1], z - wide.target[2]];
        const along = wide.distance - (p[0] * forward[0] + p[1] * forward[1] + p[2] * forward[2]);
        const sideways = Math.abs(p[0] * right[0] + p[1] * right[1] + p[2] * right[2]);
        const upwards = Math.abs(p[0] * vertical[0] + p[1] * vertical[1] + p[2] * vertical[2]);
        assert.ok(along > 0, 'in front of the camera');
        assert.ok(sideways <= tan * Math.max(0.2, aspect) * along + 1e-9, `corner ${x},${y},${z} is cut off sideways`);
        assert.ok(upwards <= tan * along + 1e-9, `corner ${x},${y},${z} is cut off vertically`);
      }
    }
  }

  const direction = PRESETS.front;
  const centered = calculateView(direction, 1.6, 6.35, [0, 0, 0], [hands], [1, 2, 3]);
  assert.deepEqual(centered.target, [1, 2, 3]);
  nearlyEqual(centered.eye, centered.target.map((value, index) => value + direction[index] * centered.distance));
});
