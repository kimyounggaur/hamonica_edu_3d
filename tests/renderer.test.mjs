import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadFace } from '../anatomy.mjs';
import { Viewer } from '../scene.mjs';

const compact = await readFixture('compact-study');
const slide = await readFixture('slide-study');
const face = await loadFace({ files: { 'head/head.txt': await readFile(new URL('../assets/head/head.txt', import.meta.url), 'utf8') } });
const [LIPS, FILM, FACE] = [1, 2, 3]; // what the shader is told to draw

async function readFixture(id) {
  return JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'));
}

function mockRenderer(t, reducedMotion = true) {
  const frames = new Map();
  const buffers = new Set();
  const draws = [];
  const depthPasses = [];
  const programs = new Set();
  let sequence = 0;
  const bound = {};
  const lengths = new Map();
  let opacity;
  let offset;
  let kind;
  let depthWrite;
  let colorWrite = true;
  let eye;
  const record = (count, indexed) => {
    assert.ok(buffers.has(bound.vertex) && count > 0 && count % 3 === 0);
    const draw = { buffer: bound.vertex, kind, indexed, opacity, offset, depthWrite, eye, count };
    if (colorWrite) draws.push(draw);
    else depthPasses.push(draw);
  };
  const gl = new Proxy({
    ARRAY_BUFFER: 'vertex', ELEMENT_ARRAY_BUFFER: 'index',
    createShader: () => Symbol('shader'),
    getShaderParameter: () => true,
    createProgram() {
      const id = Symbol('program');
      programs.add(id);
      return id;
    },
    deleteProgram: program => programs.delete(program),
    getProgramParameter: () => true,
    getAttribLocation: (_, name) => name,
    getUniformLocation: (_, name) => name,
    createBuffer() {
      const id = Symbol('buffer');
      buffers.add(id);
      return id;
    },
    deleteBuffer: buffer => buffers.delete(buffer),
    bindBuffer(target, buffer) { bound[target] = buffer; },
    bufferData(target, data) {
      if (target === 'index') assert.ok(data instanceof Uint16Array && data.length > 0 && data.length % 3 === 0);
      else assert.ok(data instanceof Float32Array && data.length > 0 && data.length % 6 === 0 && data.every(Number.isFinite));
      lengths.set(bound[target], data.length);
    },
    clear() { draws.length = 0; depthPasses.length = 0; },
    colorMask(r, g, b, a) { colorWrite = r || g || b || a; },
    depthMask(value) { depthWrite = value; },
    uniform3fv(name, value) {
      if (name === 'uOffset') offset = [...value];
      if (name === 'uEye') eye = [...value];
    },
    uniform1f(name, value) {
      if (name === 'uOpacity') opacity = value;
      if (name === 'uKind') kind = value;
    },
    drawArrays: (_, __, count) => record(count, false),
    drawElements(_, count) {
      assert.ok(buffers.has(bound.index));
      assert.equal(count, lengths.get(bound.index), 'the whole part is drawn');
      record(count, true);
    },
  }, {
    get(target, key) {
      return target[key] ?? (/^[A-Z_]+$/.test(key) ? 1 : () => {});
    },
  });

  const originals = new Map();
  for (const [name, value] of Object.entries({
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: callback => {
      const id = ++sequence;
      frames.set(id, callback);
      return id;
    },
    cancelAnimationFrame: id => frames.delete(id),
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true });
  }
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  class Canvas extends EventTarget {
    clientWidth = 1000;
    clientHeight = 650;
    classList = new Set();
    capturedPointer = null;

    constructor() {
      super();
      this.classList.remove = this.classList.delete;
    }

    getContext() { return gl; }
    hasPointerCapture(id) { return id === this.capturedPointer; }
    setPointerCapture(id) { this.capturedPointer = id; }
    releasePointerCapture() { this.capturedPointer = null; }
  }

  return {
    canvas: new Canvas(), draws, frames, buffers, programs, depthPasses,
    frame(time = performance.now()) {
      for (const [id, callback] of [...frames]) {
        frames.delete(id);
        callback(time);
      }
      return draws.map(draw => ({ ...draw }));
    },
    lose() {
      buffers.clear();
      programs.clear();
    },
  };
}


test('T01/T05 · renderer keeps instrument and lips independent of face transparency', (t) => {
  const renderer = mockRenderer(t);
  const viewer = new Viewer(renderer.canvas);
  viewer.setFace(face);
  viewer.setModel(compact);
  viewer.setPosition(compact.positions[0]);
  viewer.setTransparency(60);
  const middle = renderer.frame();
  assert.deepEqual(renderer.depthPasses.map(pass => [pass.kind, pass.depthWrite]), [[FACE, true]], 'the nearest surface of the face is settled first');
  viewer.setTransparency(0);
  const clear = renderer.frame();
  viewer.setTransparency(100);
  const hidden = renderer.frame();
  assert.equal(renderer.depthPasses.length, 0);

  const faces = frame => frame.filter(draw => draw.kind === FACE);
  assert.deepEqual([clear, middle, hidden].map(frame => faces(frame).map(draw => Number(draw.opacity.toFixed(3)))), [[1], [0.4], []]);
  assert.ok([...faces(clear), ...faces(middle)].every(draw => !draw.depthWrite && draw.indexed));
  assert.deepEqual(hidden, clear.slice(0, hidden.length), 'everything else is the same picture');
  assert.deepEqual(hidden, middle.slice(0, hidden.length));

  const instrument = hidden.filter(draw => !draw.kind), lips = hidden.filter(draw => draw.kind === LIPS), film = hidden.filter(draw => draw.kind === FILM);
  assert.ok(instrument.length >= 8 && lips.length === 2 && film.length === 1);
  assert.ok([...instrument, ...lips].every(draw => draw.depthWrite && draw.opacity === 1));
  assert.ok(!film[0].depthWrite, 'the holes behind the see-through side stay visible');
  assert.ok(instrument.every(draw => draw.offset.every(n => n === 0)), 'the instrument stays where it is');
  assert.ok([...lips, ...film, ...faces(clear)].every(draw => String(draw.offset) === String(compact.positions[0].contact)));
  // one buffer per part of the instrument; the lips share their points and have three lists of triangles; the face has one of each
  assert.equal(renderer.buffers.size, instrument.length + (1 + 3) + (1 + 1));

  viewer.setPosition(compact.positions.at(-1));
  const moved = renderer.frame();
  assert.deepEqual(moved[0], hidden[0], 'neither the instrument nor the camera moves with the chosen hole');
  assert.ok(moved.filter(draw => draw.kind).every(draw => String(draw.offset) === String(compact.positions.at(-1).contact)));
  viewer.setPosition(null);
  const away = renderer.frame().filter(draw => draw.kind)[0].offset;
  assert.ok(away[0] === 0 && away[2] > 1, 'without a chosen hole the player keeps a distance');
  viewer.dispose();
  assert.equal(renderer.buffers.size, 0);
  assert.equal(renderer.programs.size, 0);
});

test('T01 · until the face has loaded, the lips and the instrument are there on their own', (t) => {
  const renderer = mockRenderer(t);
  const viewer = new Viewer(renderer.canvas);
  viewer.setModel(compact);
  const before = renderer.frame();
  assert.ok(before.some(draw => draw.kind === LIPS) && !before.some(draw => draw.kind === FACE));
  viewer.setFace(face);
  assert.ok(renderer.frame().some(draw => draw.kind === FACE));
  viewer.setFace(null);
  assert.ok(!renderer.frame().some(draw => draw.kind === FACE));
  viewer.dispose();
  assert.equal(renderer.buffers.size, 0);
});

test('T02/T08/T09 · model changes preserve view, pointers remain scoped, and graphics resources are released', (t) => {
  const renderer = mockRenderer(t);
  const viewChanges = [];
  const issues = [];
  let restored = 0;
  const viewer = new Viewer(renderer.canvas, {
    onViewChange: preset => viewChanges.push(preset),
    onFailure: error => issues.push(error),
    onRestore: () => restored++,
  });

  viewer.setFace(face);
  viewer.setModel(compact);
  viewer.setPreset('right');
  viewer.setTransparency(50);
  renderer.frame();
  const foreignPointer = new EventTarget();
  foreignPointer.dispatchEvent(new Event('pointermove'));
  assert.deepEqual(viewChanges, ['right']);

  const pointer = (type, x, y) => Object.assign(new Event(type), {
    button: 0, pointerId: 3, clientX: x, clientY: y,
  });
  renderer.canvas.dispatchEvent(pointer('pointerdown', 100, 100));
  renderer.canvas.dispatchEvent(pointer('pointermove', 140, 120));
  renderer.canvas.dispatchEvent(pointer('pointercancel', 140, 120));
  const freeEye = renderer.frame()[0].eye;
  assert.deepEqual(viewChanges, ['right', null]);
  renderer.canvas.dispatchEvent(pointer('pointermove', 170, 150));
  assert.equal(renderer.frames.size, 0);

  viewer.setModel(slide);
  const newSize = renderer.frame().length;
  const buffers = parts => parts + 2; // three parts of the lips share their points, and the face adds a second buffer
  assert.equal(viewer.transparency, 50);
  assert.equal(viewer.preset, null);
  assert.equal(renderer.buffers.size, buffers(newSize));
  assert.deepEqual(viewChanges, ['right', null]);
  assert.equal(Math.sign(renderer.draws[0].eye[0]), Math.sign(freeEye[0]));

  for (let i = 0; i < 30; i += 1) {
    viewer.setModel(i % 2 === 0 ? compact : slide);
    const rendered = renderer.frame();
    assert.equal(renderer.buffers.size, buffers(rendered.length));
  }
  assert.equal(renderer.buffers.size, buffers(newSize));
  assert.equal(renderer.programs.size, 1);

  const lost = new Event('webglcontextlost', { cancelable: true });
  renderer.canvas.dispatchEvent(lost);
  renderer.lose();
  assert.ok(lost.defaultPrevented);
  assert.equal(issues.length, 1);
  viewer.setTransparency(55);
  assert.equal(renderer.frames.size, 0);
  renderer.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(restored, 1);
  assert.equal(renderer.frame().length, newSize);
  viewer.dispose();
  assert.equal(renderer.buffers.size, 0);
  assert.equal(renderer.programs.size, 0);
  renderer.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(restored, 1);
});


test('T02/V03 · preset animation reports pending, cancels for drag, and accepts the latest request', (t) => {
  const renderer = mockRenderer(t, false);
  const viewChanges = [];
  const viewer = new Viewer(renderer.canvas, {
    onViewChange: (active, pending) => viewChanges.push([active, pending]),
  });
  viewer.setModel(compact);
  viewer.setPosition(compact.positions[0]);
  viewer.setTransparency(75);
  const initialEye = renderer.frame()[0].eye;

  viewer.setPreset('front');
  assert.deepEqual(viewChanges, [[null, 'front']]);
  const inMotionEye = renderer.frame(performance.now() + 100)[0].eye;
  assert.notDeepEqual(inMotionEye, initialEye);
  assert.equal(renderer.frames.size, 1);

  const pointer = (type, x, y) => Object.assign(new Event(type), {
    button: 0, pointerId: 4, clientX: x, clientY: y,
  });
  renderer.canvas.dispatchEvent(pointer('pointerdown', 100, 100));
  renderer.canvas.dispatchEvent(pointer('pointermove', 140, 115));
  renderer.canvas.dispatchEvent(pointer('pointerup', 140, 115));
  const freeEye = renderer.frame(performance.now() + 600)[0].eye;
  assert.notDeepEqual(freeEye, inMotionEye);
  assert.deepEqual(viewChanges.at(-1), [null, null]);
  assert.equal(renderer.frames.size, 0);

  viewer.setPreset('left');
  viewer.setPreset('back');
  renderer.frame(performance.now() + 600);
  assert.deepEqual(viewChanges.slice(-3), [[null, 'left'], [null, 'back'], ['back', null]]);
  assert.equal(viewer.position, compact.positions[0]);
  assert.equal(viewer.transparency, 75);
  assert.equal(viewer.model, compact);
  viewer.dispose();
});
