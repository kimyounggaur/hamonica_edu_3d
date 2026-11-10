import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { details, lipMeshes, faceZ } from '../anatomy.mjs';
import { PRESETS, calculateView, cameraDirection } from '../scene.mjs';

const portrait = details();
const models = await Promise.all(['compact-study', 'slide-study'].map(async id =>
  JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'))));

function vertices(meshes, visit) {
  for (const [mesh] of meshes) {
    for (let i = 0; i < mesh.length; i += 6) visit(mesh, i);
  }
}

test('portrait and lips upload complete finite triangles with valid lighting normals', () => {
  const groups = [portrait, ...models.map(model => lipMeshes(model.geometry.height))];
  for (const group of groups) {
    for (const [mesh, style, alpha = 1] of group) {
      assert.ok(mesh.length > 0 && mesh.length % 18 === 0, 'complete xyz/normal triangles');
      assert.ok(style.color.length === 3 && style.color.every(n => Number.isFinite(n) && n >= 0 && n <= 1));
      assert.ok(Number.isFinite(style.metal) && Number.isInteger(style.kind));
      assert.ok(alpha > 0 && alpha <= 1);
    }
    vertices(group, (mesh, i) => {
      const position = mesh.slice(i, i + 3);
      const normal = mesh.slice(i + 3, i + 6);
      assert.ok(position.every(n => Number.isFinite(n) && Math.abs(n) < 8), 'bounded finite geometry');
      assert.ok(Math.abs(Math.hypot(...normal) - 1) < 1e-5, 'unit normal, including eye corners and poles');
    });
  }
});

test('mouthpiece aperture remains open and lips stay outside instrument hardware', () => {
  for (const model of models) {
    const lips = lipMeshes(model.geometry.height);
    const halfOpeningHeight = model.geometry.height * .24;
    vertices(lips, (mesh, i) => {
      const [x, y, z] = mesh.slice(i, i + 3);
      assert.ok(z >= 0, `${model.id}: lip crossed the mouthpiece contact plane`);
      assert.ok(z < faceZ(x, y) - .01, `${model.id}: skin obscures the lip surface`);
      // The small wet rim may roll into the opening, but must not seal it.
      const apertureRadiusSquared = (x / .30) ** 2 + (y / halfOpeningHeight) ** 2;
      assert.ok(apertureRadiusSquared > .90, `${model.id}: geometry obstructs the central opening`);
    });
  }
});

test('face clears both mouthpieces and stays within the mobile geometry budget', () => {
  const largestHalfHeight = Math.max(...models.map(model => model.geometry.height / 2));
  vertices(portrait, (mesh, i) => {
    if (Math.abs(mesh[i + 1]) <= largestHalfHeight) {
      assert.ok(mesh[i + 2] >= 0, 'cheek or chin penetrates instrument hardware');
    }
  });
  for (const model of models) {
    const meshes = [...portrait, ...lipMeshes(model.geometry.height)];
    const triangleCount = meshes.reduce((sum, [mesh]) => sum + mesh.length / 18, 0);
    assert.ok(triangleCount < 100_000, `${triangleCount} anatomy triangles exceed the budget`);
    assert.ok(meshes.length <= 24, 'too many anatomy draw calls');
  }
});

test('hair and face remain in frame at outer holes on wide and narrow screens', () => {
  const cross = ([a, b, c], [x, y, z]) => [b * z - c * y, c * x - a * z, a * y - b * x];
  const unit = values => values.map(n => n / Math.hypot(...values));
  const directions = [...Object.values(PRESETS), cameraDirection(2.55, .12)];
  const target = calculateView(PRESETS.front, 1).target;
  for (const model of models) {
    const meshes = [...portrait, ...lipMeshes(model.geometry.height)];
    const contacts = [model.positions[0].contact,
      model.positions.find(position => position.id === model.defaultPositionId).contact,
      model.positions.at(-1).contact];
    for (const aspect of [.75, 1, 1.6, 2]) for (const direction of directions) {
      for (const contact of contacts) {
        const camera = calculateView(direction, aspect, model.geometry.width, contact);
        assert.deepEqual(camera.target, target, 'changing holes must not move the camera target');
        const back = unit(direction);
        const right = unit(cross(camera.up, back));
        const up = cross(back, right);
        const halfFov = Math.tan(camera.fov / 2);
        let maxX = 0, maxY = 0, minDepth = Infinity;
        vertices(meshes, (mesh, i) => {
          const x = mesh[i] + contact[0] - camera.eye[0];
          const y = mesh[i + 1] + contact[1] - camera.eye[1];
          const z = mesh[i + 2] + contact[2] - camera.eye[2];
          const depth = -(x * back[0] + y * back[1] + z * back[2]);
          minDepth = Math.min(minDepth, depth);
          maxX = Math.max(maxX, Math.abs((x * right[0] + y * right[1] + z * right[2]) / (depth * halfFov * aspect)));
          maxY = Math.max(maxY, Math.abs((x * up[0] + y * up[1] + z * up[2]) / (depth * halfFov)));
        });
        const label = `${model.id}, aspect ${aspect}, contact ${contact}, direction ${direction}`;
        assert.ok(minDepth > .1, `${label}: geometry crossed the near plane`);
        assert.ok(maxX < .98 && maxY < .98, `${label}: clipped portrait (${maxX}, ${maxY})`);
      }
    }
  }
});
