import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Viewer } from '../scene.mjs';
import { HAND_SCALE, loadHandAsset } from '../hands.mjs';

const compact = JSON.parse(await readFile(new URL('../models/diatonic-10.json', import.meta.url), 'utf8'));
const NAMES = ['base-light.txt', 'diatonic-light.txt', 'skin-color.jpg', 'skin-normal.jpg', 'skin-orm.jpg'];
const files = Object.fromEntries(await Promise.all(NAMES.map(async name =>
  [`hands/${name}`, (await readFile(new URL(`../assets/hands/${name}`, import.meta.url))).toString(name.endsWith('.txt') ? 'utf8' : 'base64')])));
const asset = await loadHandAsset({ small: true, files });
const SCALE = HAND_SCALE;
const GL = {
  ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, UNSIGNED_SHORT: 0x1403, TRIANGLES: 4, CULL_FACE: 0x0b44, BLEND: 0x0be2,
};
/** Buffers of the hands: two skins with five arrays and their triangles, two sleeves with three arrays and theirs. */
const HAND_BUFFERS = 2 * (5 + 1) + 2 * (3 + 1);

/** A recording WebGL stand-in that also understands the hand program, textures and indexed draws. */
function mockHands(t, { reducedMotion = true, failHandProgram = false } = {}) {
  const frames = new Map();
  const buffers = new Map(); // buffer → what was last sent to it
  const textures = new Set();
  const programs = new Set();
  const sources = new Map();
  const attached = new Map();
  const elements = [];
  const arrays = [];
  const sent = []; // arrays sent again while the hands move
  const bitmaps = { created: 0, closed: 0, pending: [], reject: false, manual: false };
  let sequence = 0;
  let current = null;
  let sleeve = 0;
  let scale = 0;
  let eye = null;
  const on = { [GL.CULL_FACE]: false, [GL.BLEND]: false };
  const bound = {};
  const pointers = {};
  const isHandProgram = program => [...(attached.get(program) ?? [])].some(shader => /uNormalMap/.test(sources.get(shader) ?? ''));

  const gl = new Proxy({
    ...GL,
    createShader: () => Symbol('shader'),
    shaderSource: (shader, source) => sources.set(shader, source),
    getShaderParameter: () => true,
    createProgram() {
      const program = Symbol('program');
      programs.add(program);
      attached.set(program, []);
      return program;
    },
    attachShader: (program, shader) => attached.get(program).push(shader),
    getProgramParameter: program => !(failHandProgram && isHandProgram(program)),
    getProgramInfoLog: () => 'mock link failure',
    deleteProgram: program => programs.delete(program),
    useProgram: program => { current = program; },
    getAttribLocation: (_, name) => name.length, // numbers, as in a real context; every name has its own length
    getUniformLocation: (_, name) => name,
    createBuffer() {
      const buffer = Symbol('buffer');
      buffers.set(buffer, null);
      return buffer;
    },
    deleteBuffer: buffer => buffers.delete(buffer),
    bindBuffer: (target, buffer) => { bound[target] = buffer; },
    bufferData(target, data) {
      assert.ok(ArrayBuffer.isView(data) && data.length > 0);
      buffers.set(bound[target], data.slice());
    },
    bufferSubData(target, offset, data) {
      assert.equal(offset, 0);
      assert.equal(data.length, buffers.get(bound[target]).length, 'an update never changes the size');
      buffers.set(bound[target], data.slice());
      sent.push(data.length);
    },
    vertexAttribPointer: (location, size) => { pointers[location] = { buffer: bound[GL.ARRAY_BUFFER], size }; },
    createTexture() {
      const texture = Symbol('texture');
      textures.add(texture);
      return texture;
    },
    deleteTexture: texture => textures.delete(texture),
    getExtension: () => null,
    enable: flag => { on[flag] = true; },
    disable: flag => { on[flag] = false; },
    uniform3fv(name, value) { if (name === 'uEye') eye = [...value]; },
    uniform1f(name, value) { if (name === 'uSleeve') sleeve = value; if (name === 'uScale') scale = value; },
    drawArrays: () => arrays.push({ eye }),
    drawElements(mode, count, type) {
      if (!isHandProgram(current)) return; // the lips and the face
      const points = buffers.get(pointers['aPosition'.length].buffer);
      assert.ok(points, 'the points are on the GPU');
      assert.equal(count, buffers.get(bound[GL.ELEMENT_ARRAY_BUFFER]).length);
      elements.push({ mode, count, type, sleeve: sleeve > 0.5, culling: on[GL.CULL_FACE], blend: on[GL.BLEND], scale, points });
    },
    clear() { elements.length = 0; arrays.length = 0; sent.length = 0; },
  }, {
    get: (target, key) => target[key] ?? (typeof key === 'string' && /^[A-Z_0-9]+$/.test(key) ? 1 : () => {}),
  });

  const originals = new Map();
  for (const [name, value] of Object.entries({
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: callback => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: id => frames.delete(id),
    createImageBitmap() {
      bitmaps.created += 1;
      const bitmap = { width: 1024, height: 1024, close() { bitmaps.closed += 1; } };
      if (bitmaps.reject) return Promise.reject(new Error('decode failed'));
      if (!bitmaps.manual) return Promise.resolve(bitmap);
      return new Promise(resolve => bitmaps.pending.push(() => resolve(bitmap)));
    },
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
  // Viewers are disposed first (they cancel frames through the globals that are about to go away).
  const viewers = [];
  t.after(() => {
    viewers.forEach(viewer => viewer.dispose());
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  class Canvas extends EventTarget {
    clientWidth = 1000;
    clientHeight = 650;
    classList = new Set();

    constructor() {
      super();
      this.classList.remove = this.classList.delete;
    }

    getContext() { return gl; }
    hasPointerCapture() { return false; }
    setPointerCapture() {}
    releasePointerCapture() {}
  }

  return {
    canvas: new Canvas(), frames, buffers, textures, programs, elements, arrays, bitmaps, sent,
    track(viewer) {
      viewers.push(viewer);
      return viewer;
    },
    frame(time = 0) {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(time);
      }
      return { elements: [...elements], arrays: [...arrays], sent: [...sent] };
    },
    /** Run frames 16 ms apart until nothing asks for another one. Returns how many it took. */
    settle(start = 0, limit = 400) {
      let count = 0;
      let time = start;
      while (frames.size && count < limit) {
        this.frame(time);
        time += 16;
        count += 1;
      }
      return count;
    },
    lose() {
      buffers.clear();
      textures.clear();
      programs.clear();
    },
    flush: () => new Promise(resolve => setTimeout(resolve, 0)),
  };
}

const maxDifference = (a, b) => a.reduce((worst, value, index) => Math.max(worst, Math.abs(value - b[index])), 0);
// the order in which the renderer draws
const [LEFT, LEFT_SLEEVE, RIGHT, RIGHT_SLEEVE] = [0, 1, 2, 3];

async function readyViewer(t, options) {
  const renderer = mockHands(t, options);
  const statuses = [];
  const viewer = renderer.track(new Viewer(renderer.canvas, { onHandsStatus: status => statuses.push(status) }));
  viewer.setModel(compact);
  viewer.setPosition(compact.positions[0]);
  viewer.setHandAsset(asset);
  await renderer.flush();
  return { renderer, viewer, statuses };
}

test('H09 · hands wait for their textures, then draw two hands and two sleeves', async (t) => {
  const renderer = mockHands(t);
  const statuses = [];
  const viewer = renderer.track(new Viewer(renderer.canvas, { onHandsStatus: status => statuses.push(status) }));
  viewer.setModel(compact);
  viewer.setHands({ asset: 'diatonic', visible: true, mode: 'hold' });
  assert.equal(renderer.frame().elements.length, 0, 'no asset yet, nothing to draw');

  viewer.setHandAsset(asset);
  assert.deepEqual(statuses, ['loading']);
  assert.equal(renderer.frame().elements.length, 0, 'textures are still decoding');
  await renderer.flush();
  assert.deepEqual(statuses, ['loading', 'ready']);
  assert.equal(renderer.textures.size, 3, 'base colour, normal map, ORM');
  assert.equal(renderer.bitmaps.created, 3);

  const { elements, arrays, sent } = renderer.frame();
  assert.ok(arrays.length > 0, 'the instrument is still drawn');
  assert.deepEqual(elements.map(draw => draw.count), viewer.hands.hands.flatMap(hand => [hand.indices.length, hand.sleeve.indices.length]));
  assert.deepEqual(elements.map(draw => draw.sleeve), [false, true, false, true]);
  assert.deepEqual(elements.map(draw => draw.culling), [true, false, true, false], 'sleeves are drawn two-sided');
  assert.deepEqual(elements.map(draw => draw.blend), [false, true, false, true], 'and fade out toward the elbow');
  assert.ok(elements.every(draw => draw.mode === GL.TRIANGLES && draw.type === GL.UNSIGNED_SHORT));
  assert.ok(elements.every(draw => Math.abs(draw.scale - SCALE / 1000) < 1e-9), 'millimetres become scene units');
  assert.deepEqual(elements[LEFT].points, asset.hands[0].poses[0].positions);
  assert.deepEqual(elements[RIGHT].points, asset.hands[1].poses[0].positions, 'the closed cup');
  assert.deepEqual(sent, [], 'a held pose sends nothing again');

  viewer.setHands({ visible: false });
  const hidden = renderer.frame();
  assert.equal(hidden.elements.length, 0);
  assert.ok(hidden.arrays.length > 0);
  assert.equal(renderer.textures.size, 3, 'hiding keeps the GPU copy for the next show');
});

test('H09 · the camera makes room as soon as the hands are wanted, and comes back exactly when they are hidden', async (t) => {
  const renderer = mockHands(t);
  const viewer = renderer.track(new Viewer(renderer.canvas));
  viewer.setModel(compact);
  const bare = renderer.frame().arrays[0].eye;
  viewer.setHands({ asset: 'diatonic', visible: true });
  const waiting = renderer.frame().arrays[0].eye;
  assert.notDeepEqual(waiting, bare, 'the framing changes before the hands have loaded');
  assert.ok(waiting.every(Number.isFinite));
  viewer.setHandAsset(asset);
  await renderer.flush();
  const shown = renderer.frame();
  assert.equal(shown.elements.length, 4);
  assert.deepEqual(shown.arrays[0].eye, waiting, 'so nothing jumps when they appear');
  viewer.setHands({ visible: false });
  assert.deepEqual(renderer.frame().arrays[0].eye, bare);
});

test('H09 · the first picture already has the right framing; later changes ease', async (t) => {
  const renderer = mockHands(t, { reducedMotion: false });
  const viewer = renderer.track(new Viewer(renderer.canvas));
  renderer.settle();
  viewer.setModel(compact);
  viewer.setHands({ asset: 'diatonic', visible: true });
  const first = renderer.frame(1000).arrays[0].eye;
  renderer.settle(1016);
  assert.equal(renderer.frames.size, 0);
  viewer.setHands({ visible: false });
  const steps = [];
  for (let time = 2000; renderer.frames.size; time += 16) steps.push(renderer.frame(time).arrays[0].eye);
  assert.ok(steps.length > 12 && steps.length < 40, `${steps.length} frames to move in`);
  assert.deepEqual(steps[0], first, 'it starts from where the camera was');
  const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]));
  const moves = steps.slice(1).map((eye, i) => distance(eye, steps[i]));
  assert.ok(Math.max(...moves) < distance(steps[0], steps.at(-1)) * 0.2, 'and never jumps');
});

test('H09 · the right hand moves while the cup opens, then the render loop goes quiet again', async (t) => {
  const { renderer, viewer } = await readyViewer(t, { reducedMotion: false });
  viewer.setHands({ asset: 'diatonic', visible: true, mode: 'hold' });
  renderer.settle(1000);
  assert.equal(renderer.frames.size, 0, 'a held pose does not keep redrawing');
  const closed = renderer.frame(5000).elements;
  assert.equal(renderer.frames.size, 0);

  viewer.setHands({ asset: 'diatonic', visible: true, mode: 'open' });
  const first = renderer.frame(6000).elements;
  const second = renderer.frame(6016);
  assert.ok(maxDifference(second.elements[RIGHT].points, first[RIGHT].points) > 0.1, 'the right hand changes frame to frame');
  assert.deepEqual(second.elements[LEFT].points, closed[LEFT].points, 'the left hand never moves');
  assert.equal(second.sent.length, 1 + 4 + 2, 'sent again: the shade of the left hand, four arrays of the right one, two of its sleeve');
  const frames = renderer.settle(6032);
  assert.ok(frames > 5 && frames < 200, `settled after ${frames} frames`);
  const opened = renderer.frame(9000).elements;
  assert.ok(maxDifference(opened[RIGHT].points, closed[RIGHT].points) > 20, 'the open cup is a clearly different pose');
  assert.ok(maxDifference(opened[RIGHT_SLEEVE].points, closed[RIGHT_SLEEVE].points) > 5, 'its sleeve follows');
  assert.deepEqual(opened[LEFT_SLEEVE].points, closed[LEFT_SLEEVE].points);
  assert.equal(renderer.frames.size, 0, 'open is a resting pose too');

  viewer.setHands({ mode: 'manual', openness: 0.5 });
  renderer.settle(10000);
  const half = renderer.frame(12000).elements[RIGHT].points;
  assert.ok(maxDifference(half, opened[RIGHT].points) > 10 && maxDifference(half, closed[RIGHT].points) > 10, 'half open sits between the two');
});

test('H09 · wah keeps drawing frames while visible, and stops asking for them once hidden', async (t) => {
  const { renderer, viewer } = await readyViewer(t, { reducedMotion: false });
  viewer.setHands({ asset: 'diatonic', visible: true, mode: 'wah', speed: 1 });
  const seen = new Set();
  for (let frame = 0; frame < 90; frame += 1) {
    const { elements } = renderer.frame(1000 + frame * 16);
    seen.add(elements[RIGHT].points.slice(0, 48).join());
    assert.equal(renderer.frames.size, 1, 'wah is continuous');
  }
  assert.ok(seen.size > 30, `${seen.size} different poses in 1.4 s`);
  viewer.setHands({ visible: false });
  const frames = renderer.settle(5000);
  assert.ok(frames < 40, `the loop wound down after ${frames} frames`);
  assert.equal(renderer.frames.size, 0);
});

test('H10 · a lost context rebuilds the hands, as they stand, from the already decoded bitmaps', async (t) => {
  const { renderer, viewer, statuses } = await readyViewer(t);
  viewer.setHands({ asset: 'diatonic', visible: true, mode: 'open' });
  const before = renderer.frame().elements;
  assert.equal(before.length, 4);

  const lost = new Event('webglcontextlost', { cancelable: true });
  renderer.canvas.dispatchEvent(lost);
  renderer.lose();
  assert.ok(lost.defaultPrevented);
  viewer.setTransparency(20);
  assert.equal(renderer.frames.size, 0, 'nothing is scheduled while the context is lost');

  renderer.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.deepEqual(statuses, ['loading', 'ready', 'ready']);
  assert.equal(renderer.textures.size, 3);
  assert.equal(renderer.bitmaps.created, 3, 'the pictures are not decoded a second time');
  assert.equal(renderer.bitmaps.closed, 0);
  const after = renderer.frame().elements;
  assert.equal(after.length, 4);
  assert.deepEqual(after[RIGHT].points, before[RIGHT].points, 'the cup is still open');
  assert.equal(renderer.programs.size, 2, 'one program for the scene, one for the hands');
});

test('H10 · dispose and a removed asset release every texture, buffer, program and bitmap', async (t) => {
  const renderer = mockHands(t);
  const viewer = renderer.track(new Viewer(renderer.canvas));
  viewer.setModel(compact);
  const plain = { buffers: renderer.buffers.size, programs: renderer.programs.size };
  assert.equal(plain.programs, 1);

  viewer.setHandAsset(asset);
  await renderer.flush();
  viewer.setHands({ asset: 'diatonic', visible: true });
  renderer.frame();
  assert.equal(renderer.programs.size, 2);
  assert.equal(renderer.buffers.size, plain.buffers + HAND_BUFFERS);
  assert.equal(renderer.textures.size, 3);

  viewer.setHandAsset(null);
  assert.equal(renderer.textures.size, 0);
  assert.equal(renderer.programs.size, 1);
  assert.equal(renderer.buffers.size, plain.buffers);
  assert.equal(renderer.bitmaps.closed, 3);
  assert.equal(renderer.frame().elements.length, 0);

  viewer.setHandAsset(asset);
  await renderer.flush();
  assert.equal(renderer.bitmaps.created, 6);
  viewer.dispose();
  assert.equal(renderer.textures.size, 0);
  assert.equal(renderer.buffers.size, 0);
  assert.equal(renderer.programs.size, 0);
  assert.equal(renderer.bitmaps.closed, 6);
});

test('H10 · a superseded texture decode never reaches the GPU and its bitmaps are closed', async (t) => {
  const renderer = mockHands(t);
  renderer.bitmaps.manual = true;
  const statuses = [];
  const viewer = renderer.track(new Viewer(renderer.canvas, { onHandsStatus: status => statuses.push(status) }));
  viewer.setModel(compact);

  viewer.setHandAsset(asset);
  assert.equal(renderer.bitmaps.pending.length, 3);
  viewer.setHandAsset(null);
  renderer.bitmaps.pending.splice(0).forEach(resolve => resolve());
  await renderer.flush();
  assert.deepEqual(statuses, ['loading'], 'the stale decode is not announced');
  assert.equal(renderer.textures.size, 0);
  assert.equal(renderer.bitmaps.closed, 3);

  viewer.setHandAsset(asset);
  renderer.bitmaps.pending.splice(0).forEach(resolve => resolve());
  await renderer.flush();
  assert.deepEqual(statuses, ['loading', 'loading', 'ready']);
  assert.equal(renderer.textures.size, 3);
});

test('H10 · a failed decode or shader leaves the instrument and the lips fully usable', async (t) => {
  const decode = mockHands(t);
  decode.bitmaps.reject = true;
  const decodeStatuses = [];
  const viewer = decode.track(new Viewer(decode.canvas, { onHandsStatus: status => decodeStatuses.push(status) }));
  viewer.setModel(compact);
  viewer.setHandAsset(asset);
  await decode.flush();
  assert.deepEqual(decodeStatuses, ['loading', 'error']);
  viewer.setHands({ asset: 'diatonic', visible: true });
  const decodeFrame = decode.frame();
  assert.equal(decodeFrame.elements.length, 0);
  assert.ok(decodeFrame.arrays.length > 0);
  assert.equal(viewer.handsShown, false);

  const link = mockHands(t, { failHandProgram: true });
  const linkStatuses = [];
  const other = link.track(new Viewer(link.canvas, { onHandsStatus: status => linkStatuses.push(status) }));
  other.setModel(compact);
  const plain = link.buffers.size;
  other.setHandAsset(asset);
  await link.flush();
  assert.deepEqual(linkStatuses, ['loading', 'error']);
  other.setHands({ asset: 'diatonic', visible: true });
  const linkFrame = link.frame();
  assert.equal(linkFrame.elements.length, 0);
  assert.ok(linkFrame.arrays.length > 0);
  assert.equal(link.programs.size, 1, 'the half-built hand program was deleted');
  assert.equal(link.textures.size, 0);
  assert.equal(link.buffers.size, plain);

  const broken = mockHands(t);
  const brokenStatuses = [];
  const third = broken.track(new Viewer(broken.canvas, { onHandsStatus: status => brokenStatuses.push(status) }));
  third.setHandAsset({ ...asset, hands: asset.hands.slice(1) });
  assert.deepEqual(brokenStatuses, ['error'], 'an asset without both hands is rejected before any GPU work');
  assert.equal(third.hands, null);
});
