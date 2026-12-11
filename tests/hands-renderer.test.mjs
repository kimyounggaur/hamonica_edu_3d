import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Viewer } from '../scene.mjs';
import { handScale, parseHandAsset } from '../hands.mjs';

const compact = JSON.parse(await readFile(new URL('../models/compact-study.json', import.meta.url), 'utf8'));
const asset = parseHandAsset(new Uint8Array(await readFile(new URL('../assets/harmonica-hands-light.glb', import.meta.url))));
const SCALE = handScale(compact.geometry.width);
const GL = {
  ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, UNSIGNED_SHORT: 0x1403, TRIANGLES: 4, CULL_FACE: 0x0b44,
};

/** A recording WebGL stand-in that also understands the hand program, textures and indexed draws. */
function mockHands(t, { reducedMotion = true, failHandProgram = false } = {}) {
  const frames = new Map();
  const buffers = new Set();
  const textures = new Set();
  const programs = new Set();
  const sources = new Map();
  const attached = new Map();
  const elements = [];
  const arrays = [];
  const bitmaps = { created: 0, closed: 0, pending: [], reject: false, manual: false };
  let sequence = 0;
  let current = null;
  let culling = false;
  let bones = null;
  let sleeve = 0;
  let eye = null;
  const isHandProgram = program => [...(attached.get(program) ?? [])].some(shader => /uBones/.test(sources.get(shader) ?? ''));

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
    getAttribLocation: (_, name) => name,
    getUniformLocation: (_, name) => name,
    createBuffer() {
      const buffer = Symbol('buffer');
      buffers.add(buffer);
      return buffer;
    },
    deleteBuffer: buffer => buffers.delete(buffer),
    bufferData: (_, data) => assert.ok(ArrayBuffer.isView(data) && data.length > 0),
    createTexture() {
      const texture = Symbol('texture');
      textures.add(texture);
      return texture;
    },
    deleteTexture: texture => textures.delete(texture),
    getExtension: () => null,
    enable: flag => { if (flag === GL.CULL_FACE) culling = true; },
    disable: flag => { if (flag === GL.CULL_FACE) culling = false; },
    uniform3fv(name, value) { if (name === 'uEye') eye = [...value]; },
    uniform1f(name, value) { if (name === 'uSleeve') sleeve = value; },
    uniform4fv(name, value) { if (name === 'uBones') bones = Float32Array.from(value); },
    drawArrays: () => arrays.push({ eye }),
    drawElements(mode, count, type) {
      assert.ok(isHandProgram(current), 'indexed draws only come from the hand program');
      elements.push({ mode, count, type, sleeve: sleeve > 0.5, culling, bones });
    },
    clear() { elements.length = 0; arrays.length = 0; },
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
      const bitmap = { width: 2048, height: 2048, close() { bitmaps.closed += 1; } };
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
    canvas: new Canvas(), frames, buffers, textures, programs, elements, arrays, bitmaps,
    track(viewer) {
      viewers.push(viewer);
      return viewer;
    },
    frame(time = 0) {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(time);
      }
      return { elements: [...elements], arrays: [...arrays] };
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

test('H09 · hands wait for their textures, then draw two skinned hands and two sleeves with GPU bone rows', async (t) => {
  const renderer = mockHands(t);
  const statuses = [];
  const viewer = renderer.track(new Viewer(renderer.canvas, { onHandsStatus: status => statuses.push(status) }));
  viewer.setModel(compact);
  viewer.setHands({ visible: true, mode: 'hold' });
  assert.equal(renderer.frame().elements.length, 0, 'no asset yet, nothing to draw');

  viewer.setHandAsset(asset);
  assert.deepEqual(statuses, ['loading']);
  assert.equal(renderer.frame().elements.length, 0, 'textures are still decoding');
  await renderer.flush();
  assert.deepEqual(statuses, ['loading', 'ready']);
  assert.equal(renderer.textures.size, 3, 'base colour, normal map, ORM');
  assert.equal(renderer.bitmaps.created, 3);

  const { elements, arrays } = renderer.frame();
  assert.ok(arrays.length > 0, 'the instrument and the portrait are still drawn');
  assert.equal(elements.length, 4);
  const expected = [...asset.meshes, ...viewer.hands.sleeves].map(mesh => mesh.indices.length);
  assert.deepEqual(elements.map(draw => draw.count), expected);
  assert.deepEqual(elements.map(draw => draw.sleeve), [false, false, true, true]);
  assert.deepEqual(elements.map(draw => draw.culling), [true, true, false, false], 'sleeves are drawn two-sided');
  assert.ok(elements.every(draw => draw.mode === GL.TRIANGLES && draw.type === GL.UNSIGNED_SHORT));
  for (const { bones } of elements) {
    assert.equal(bones.length, 78 * 4, 'uBones[78] as vec4 rows');
    assert.ok(bones.every(Number.isFinite));
    const identity = [SCALE, 0, 0, 0, 0, SCALE, 0, 0, 0, 0, SCALE, 0];
    identity.forEach((value, k) => assert.ok(Math.abs(bones[k] - value) < 1e-3, `closed pose row ${k}: ${bones[k]}`));
  }

  viewer.setHands({ visible: false });
  const hidden = renderer.frame();
  assert.equal(hidden.elements.length, 0);
  assert.ok(hidden.arrays.length > 0);
  assert.equal(renderer.textures.size, 3, 'hiding keeps the GPU copy for the next show');
});

test('H09 · the camera makes room for the hands and comes back exactly when they are hidden', async (t) => {
  const { renderer, viewer } = await readyViewer(t);
  const bare = renderer.frame().arrays[0].eye;
  viewer.setHands({ visible: true });
  const framed = renderer.frame().arrays[0].eye;
  assert.notDeepEqual(framed, bare, 'the framing changes to include the hands');
  assert.ok(framed.every(Number.isFinite));
  viewer.setHands({ visible: false });
  assert.deepEqual(renderer.frame().arrays[0].eye, bare);
});

test('H09 · the right hand moves while the cup opens, then the render loop goes quiet again', async (t) => {
  const { renderer, viewer } = await readyViewer(t, { reducedMotion: false });
  viewer.setHands({ visible: true, mode: 'hold' });
  renderer.settle(1000);
  assert.equal(renderer.frames.size, 0, 'a held pose does not keep redrawing');
  const closed = renderer.frame(5000).elements;
  assert.equal(renderer.frames.size, 0);

  viewer.setHands({ visible: true, mode: 'open' });
  const first = renderer.frame(6000).elements;
  const second = renderer.frame(6016).elements;
  assert.ok(maxDifference(second[1].bones, first[1].bones) > 0.01, 'right hand bones change frame to frame');
  assert.ok(maxDifference(second[0].bones, closed[0].bones) < 0.01, 'the left hand bones never change');
  const frames = renderer.settle(6032);
  assert.ok(frames > 5 && frames < 200, `settled after ${frames} frames`);
  const opened = renderer.frame(9000).elements[1].bones;
  assert.ok(maxDifference(opened, closed[1].bones) > 1, 'the open cup is a clearly different pose');
  assert.equal(renderer.frames.size, 0, 'open is a resting pose too');

  viewer.setHands({ mode: 'manual', openness: 0.5 });
  renderer.settle(10000);
  const half = renderer.frame(12000).elements[1].bones;
  assert.ok(maxDifference(half, opened) > 0.5 && maxDifference(half, closed[1].bones) > 0.5, 'half open sits between the two');
});

test('H09 · wah keeps drawing frames while visible, and stops asking for them once hidden', async (t) => {
  const { renderer, viewer } = await readyViewer(t, { reducedMotion: false });
  viewer.setHands({ visible: true, mode: 'wah', speed: 1 });
  const seen = new Set();
  for (let frame = 0; frame < 90; frame += 1) {
    const { elements } = renderer.frame(1000 + frame * 16);
    seen.add([...elements[1].bones.slice(0, 48)].join());
    assert.equal(renderer.frames.size, 1, 'wah is continuous');
  }
  assert.ok(seen.size > 30, `${seen.size} different poses in 1.4 s`);
  viewer.setHands({ visible: false });
  const frames = renderer.settle(5000);
  assert.ok(frames < 40, `the loop wound down after ${frames} frames`);
  assert.equal(renderer.frames.size, 0);
});

test('H10 · a lost context rebuilds the hands from the already decoded bitmaps', async (t) => {
  const { renderer, viewer, statuses } = await readyViewer(t);
  viewer.setHands({ visible: true });
  assert.equal(renderer.frame().elements.length, 4);

  const lost = new Event('webglcontextlost', { cancelable: true });
  renderer.canvas.dispatchEvent(lost);
  renderer.lose();
  assert.ok(lost.defaultPrevented);
  viewer.setHands({ visible: true, mode: 'wah' });
  assert.equal(renderer.frames.size, 0, 'nothing is scheduled while the context is lost');

  renderer.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.deepEqual(statuses, ['loading', 'ready', 'ready']);
  assert.equal(renderer.textures.size, 3);
  assert.equal(renderer.bitmaps.created, 3, 'the PNGs are not decoded a second time');
  assert.equal(renderer.bitmaps.closed, 0);
  assert.equal(renderer.frame().elements.length, 4);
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
  viewer.setHands({ visible: true });
  renderer.frame();
  assert.equal(renderer.programs.size, 2);
  assert.equal(renderer.buffers.size, plain.buffers + (asset.meshes.length + 2) * 7);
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

test('H10 · a failed decode or shader leaves the instrument and portrait fully usable', async (t) => {
  const decode = mockHands(t);
  decode.bitmaps.reject = true;
  const decodeStatuses = [];
  const viewer = decode.track(new Viewer(decode.canvas, { onHandsStatus: status => decodeStatuses.push(status) }));
  viewer.setModel(compact);
  viewer.setHandAsset(asset);
  await decode.flush();
  assert.deepEqual(decodeStatuses, ['loading', 'error']);
  viewer.setHands({ visible: true });
  const decodeFrame = decode.frame();
  assert.equal(decodeFrame.elements.length, 0);
  assert.ok(decodeFrame.arrays.length > 0);
  assert.equal(viewer.handsShown, false);

  const link = mockHands(t, { failHandProgram: true });
  const linkStatuses = [];
  const other = link.track(new Viewer(link.canvas, { onHandsStatus: status => linkStatuses.push(status) }));
  other.setModel(compact);
  other.setHandAsset(asset);
  await link.flush();
  assert.deepEqual(linkStatuses, ['loading', 'error']);
  other.setHands({ visible: true });
  const linkFrame = link.frame();
  assert.equal(linkFrame.elements.length, 0);
  assert.ok(linkFrame.arrays.length > 0);
  assert.equal(link.programs.size, 1, 'the half-built hand program was deleted');
  assert.equal(link.textures.size, 0);

  const broken = mockHands(t);
  const brokenStatuses = [];
  const third = broken.track(new Viewer(broken.canvas, { onHandsStatus: status => brokenStatuses.push(status) }));
  third.setHandAsset({ ...asset, clips: new Map() });
  assert.deepEqual(brokenStatuses, ['error'], 'an asset without cup clips is rejected before any GPU work');
  assert.equal(third.hands, null);
});
