import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { UNIT } from '../anatomy.mjs';
import { AWAY, loadFace } from '../face.mjs';
import { loadHandAsset } from '../hands.mjs';
import { Viewer } from '../scene.mjs';

const model = async id => JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'));
const [compact, slide] = await Promise.all(['diatonic-10', 'chromatic-12'].map(model));
const load = async names => Object.fromEntries(await Promise.all(names.map(async name =>
  [name, (await readFile(new URL(`../assets/${name}`, import.meta.url))).toString(name.endsWith('.txt') ? 'utf8' : 'base64')])));
const asset = await loadFace({ files: await load(['face/face.txt', 'face/skin-color.webp', 'face/skin-kind.webp', 'face/skin-detail.webp', 'face/hair.webp']) });
const handAsset = await loadHandAsset({ small: true, files: await load(['hands/base-light.txt', 'hands/diatonic-light.txt', 'hands/skin-color.jpg', 'hands/skin-normal.jpg', 'hands/skin-orm.jpg']) });
const PICTURES = 4;
const LAYERS = ['depth', 'outline', 'lips', 'roll', 'lash']; // by the number that the plain program is told
const middle = compact.positions[3];

/** A recording WebGL stand-in: every draw with its program, what the program was told, and the state of the pipeline. */
function mock(t, { reducedMotion = true, failHead = false } = {}) {
  const frames = new Map(), timers = new Map(), buffers = new Map(), textures = new Set(), programs = new Map(), sources = new Map();
  const draws = [], sent = [], bitmaps = { made: 0, closed: 0, reject: false };
  const state = { bound: {}, on: {}, depthWrite: true, color: true, told: {}, program: null };
  const NAMES = [['skin', /uKindMap/], ['eye', /uGaze/], ['plain', /uSeal/], ['hand', /uNormalMap/], ['base', /uMetal/]];
  let sequence = 0, now = 1000;
  const names = { ARRAY_BUFFER: 1, ELEMENT_ARRAY_BUFFER: 2, CULL_FACE: 3, BLEND: 4, POLYGON_OFFSET_FILL: 5, DEPTH_TEST: 6, FLOAT: 7 };
  const gl = new Proxy({
    ...names,
    createShader: () => Symbol('shader'),
    shaderSource: (shader, source) => sources.set(shader, source),
    getShaderParameter: () => true,
    createProgram: () => { const p = Symbol('program'); programs.set(p, ''); return p; },
    attachShader: (p, shader) => { const hit = NAMES.find(([, sign]) => sign.test(sources.get(shader))); if (hit) programs.set(p, hit[0]); },
    getProgramParameter: p => !(failHead && programs.get(p) === 'skin'),
    getProgramInfoLog: () => 'mock link failure',
    deleteProgram: p => programs.delete(p),
    useProgram: p => { state.program = p; state.told[programs.get(p)] ??= {}; },
    getAttribLocation: (_, name) => name.length,
    getUniformLocation: (_, name) => name,
    createBuffer: () => { const b = Symbol('buffer'); buffers.set(b, null); return b; },
    deleteBuffer: b => buffers.delete(b),
    bindBuffer: (target, b) => { state.bound[target] = b; },
    bufferData: (target, data) => { assert.ok(ArrayBuffer.isView(data) && data.length > 0); buffers.set(state.bound[target], data.length); },
    bufferSubData(target, offset, data) {
      const whole = buffers.get(state.bound[target]);
      assert.ok(offset / data.BYTES_PER_ELEMENT + data.length <= whole, 'an update stays inside the buffer');
      sent.push({ share: data.length / whole, whole });
    },
    createTexture: () => { const x = Symbol('texture'); textures.add(x); return x; },
    deleteTexture: x => textures.delete(x),
    getExtension: () => null,
    enable: flag => { state.on[flag] = true; },
    disable: flag => { state.on[flag] = false; },
    depthMask: on => { state.depthWrite = on; },
    colorMask: on => { state.color = on; },
    clear() { draws.length = 0; sent.length = 0; },
    drawArrays: () => {},
    drawElements(_, count) {
      const program = programs.get(state.program), told = state.told[program];
      assert.equal(count, buffers.get(state.bound[names.ELEMENT_ARRAY_BUFFER]), 'the whole part is drawn');
      if (program === 'base') draws.push({ layer: 'stand-in', kind: told.uKind });
      if (['base', 'hand'].includes(program)) return;
      draws.push({ layer: program === 'plain' ? LAYERS[told.uKind] : program === 'skin' ? (told.uHair ? 'hair' : 'skin') : 'eye', count, opacity: told.uOpacity,
        place: told.uPlace, balls: told.uBall, depthWrite: state.depthWrite, color: state.color, blend: state.on[names.BLEND], cull: state.on[names.CULL_FACE], offset: state.on[names.POLYGON_OFFSET_FILL] });
    },
  }, {
    get(target, key) {
      if (typeof key === 'string' && /^uniform/.test(key)) {
        return (name, ...values) => { const value = values.at(-1); state.told[programs.get(state.program)][name] = ArrayBuffer.isView(value) || Array.isArray(value) ? [...value] : value; };
      }
      return target[key] ?? (typeof key === 'string' && /^[A-Z_0-9]+$/.test(key) ? 99 : () => {});
    },
  });

  const originals = new Map();
  for (const [name, value] of Object.entries({
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: reducedMotion }) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: callback => { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame: id => frames.delete(id),
    setTimeout: (callback, wait) => { timers.set(++sequence, { callback, wait }); return sequence; },
    clearTimeout: id => timers.delete(id),
    async createImageBitmap() {
      bitmaps.made += 1;
      if (bitmaps.reject) throw new Error('decode failed');
      return { width: 256, height: 256, close() { bitmaps.closed += 1; } };
    },
  })) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }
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
    classList = { add() {}, remove() {} };
    getContext() { return gl; }
    hasPointerCapture() { return false; }
    setPointerCapture() {}
  }
  const canvas = new Canvas();
  return {
    canvas, draws, sent, frames, timers, buffers, textures, programs, bitmaps, state,
    viewer(options) { const viewer = new Viewer(canvas, options); viewers.push(viewer); return viewer; },
    /** One picture, `ms` later. */
    frame(ms = 16) { now += ms; for (const [id, callback] of [...frames]) { frames.delete(id); callback(now); } return draws.map(draw => ({ ...draw })); },
    /** Pictures until nothing asks for another one. */
    settle() { let n = 0; while (frames.size) { this.frame(); n += 1; assert.ok(n < 400, 'the picture comes to rest'); } return n; },
    /** Lets decoded pictures arrive. */
    arrive: () => new Promise(resolve => setImmediate(resolve)),
    lose() { for (const list of [buffers, textures, programs]) list.clear(); },
  };
}

const layers = frame => frame.map(draw => draw.layer);
/** A viewer with the head at a hole, everything loaded and at rest. */
async function shown(t, options = {}, position = middle) {
  const g = mock(t, options), status = [];
  const viewer = g.viewer({ onFaceStatus: (...args) => status.push(args) });
  viewer.setModel(compact);
  viewer.setPosition(position);
  viewer.setFace(asset);
  g.settle();
  await g.arrive();
  g.settle();
  return { g, viewer, status };
}

test('F20 · the head waits for its pictures; until then simple lips stand in, and then they are gone', async t => {
  const g = mock(t), status = [];
  const viewer = g.viewer({ onFaceStatus: state => status.push(state) });
  viewer.setModel(compact);
  viewer.setPosition(middle);
  viewer.setFace(asset);
  assert.deepEqual(layers(g.frame()), ['stand-in', 'stand-in', 'stand-in']);
  assert.deepEqual(status, ['loading']);
  await g.arrive();
  assert.deepEqual(status, ['loading', 'ready']);
  assert.equal(g.bitmaps.made, PICTURES);
  assert.deepEqual(layers(g.frame()), ['eye', 'eye', 'skin', 'hair', 'lash', 'lash']);
  viewer.setFace(asset);
  assert.equal(g.frames.size, 0, 'the same head again is no news');
  viewer.setFace(null);
  assert.deepEqual(layers(g.frame()), ['stand-in', 'stand-in', 'stand-in']);
  assert.equal(g.textures.size, 0);
  assert.equal(g.bitmaps.closed, PICTURES);
});

test('F21 · each look draws its own layers, and only a see-through face settles its depth first', async t => {
  const { g, viewer } = await shown(t);
  viewer.setPreset('front');
  const at = percent => { viewer.setTransparency(percent); g.settle(); return g.draws.map(draw => ({ ...draw })); };
  const real = at(100) && at(0);
  assert.deepEqual(layers(real), ['eye', 'eye', 'skin', 'hair', 'lash', 'lash']);
  assert.ok(real.every(draw => draw.opacity === 1 && draw.color && draw.blend), 'blending lets the shoulders fade out');
  assert.deepEqual(real.map(draw => draw.depthWrite), [true, true, true, true, false, false]);
  assert.deepEqual(real.map(draw => draw.cull), [true, true, true, false, false, false], 'loose hair and lashes have two sides');

  const between = at(25);
  assert.deepEqual(layers(between), ['lips', 'roll', 'depth', 'depth', 'depth', 'depth', 'eye', 'eye', 'skin', 'hair', 'lash', 'lash', 'outline']);
  for (const draw of between) {
    assert.equal(draw.color, draw.layer !== 'depth', draw.layer);
    assert.equal(draw.offset, ['depth', 'lips'].includes(draw.layer), `${draw.layer}: only what is drawn again on top lies deeper`);
    assert.ok(draw.layer === 'depth' || (draw.opacity > 0 && draw.opacity < 1), draw.layer);
  }
  assert.ok(between.filter(draw => ['eye', 'skin', 'hair', 'outline'].includes(draw.layer)).every(draw => !draw.depthWrite));

  assert.deepEqual(layers(at(50)), ['lips', 'roll', 'depth', 'outline']);
  const hidden = at(100);
  assert.deepEqual(layers(hidden), ['lips', 'roll']);
  assert.ok(hidden.every(draw => draw.opacity > 0.9999), 'the lips stay');
  assert.deepEqual([g.state.depthWrite, g.state.color, g.state.on[4]], [true, true, false], 'the pipeline is handed back as it was');
});

test('F22 · from behind, the face turns into its outline so that the mouth and the holes can be seen', async t => {
  const { g, viewer } = await shown(t);
  const look = preset => { viewer.setPreset(preset); g.settle(); return layers(g.draws); };
  for (const preset of ['front', 'left', 'right']) assert.ok(look(preset).includes('skin') && !look(preset).includes('outline'), preset);
  assert.deepEqual(look('back'), ['lips', 'roll', 'depth', 'outline']);
  assert.equal(viewer.transparency, 0, 'the chosen value stays');
});

test('F23 · another hole along the middle slides the instrument and leaves the face; the outer holes send only the parts that change', async t => {
  const { g, viewer } = await shown(t);
  const skin = () => g.draws.find(draw => draw.layer === 'skin');
  const before = skin().place, shift = () => g.state.told.base.uOffset[0];
  assert.ok(Math.abs(shift() + middle.contact[0]) < 1e-5, 'the instrument is put where the chosen hole meets the lips');
  viewer.setPosition(compact.positions[4]);
  g.frame();
  const { place } = skin();
  assert.ok(Math.abs(shift() + compact.positions[4].contact[0]) < 1e-5);
  assert.deepEqual(place, before, 'the face does not move');
  assert.deepEqual(g.sent, [], 'the same mouth is not sent again');

  viewer.setPosition(compact.positions[9]);
  g.frame();
  assert.ok(g.sent.length > 0);
  const points = asset.surface.length;
  for (const { share, whole } of g.sent) assert.ok(share === 1 || whole === points * 3 && share < 0.75, `${share} of ${whole}`);
  viewer.setPosition(null);
  g.frame();
  assert.ok(Math.abs(skin().place[14] - before[14] - AWAY * UNIT) < 1e-5, 'without a hole the head waits behind the instrument');
  viewer.setTransparency(100);
  g.frame();
  assert.deepEqual(layers(g.draws), ['lips'], 'and its mouth is shut, so there is no inner side to see');
});

test('F24 · motion: the head slides, breathes and blinks, and then the page is quiet again', async t => {
  const { g, viewer } = await shown(t, { reducedMotion: false });
  const shift = () => g.state.told.base.uOffset[0], next = compact.positions[4];
  const start = shift(), far = next.contact[0] - middle.contact[0];
  viewer.setPosition(next);
  g.frame(); g.frame();
  assert.ok(shift() < start && shift() > start - far, 'on its way');
  const slide = g.settle();
  assert.ok(slide > 8 && slide < 40, `${slide} pictures`);
  assert.ok(Math.abs(shift() - start + far) < 1e-5);

  viewer.setBreath('blow');
  g.frame(); g.frame();
  assert.ok(g.sent.length > 0, 'the cheeks move');
  assert.ok(g.settle() < 90);

  const [[id, { callback, wait }], ...others] = g.timers;
  assert.ok(others.length === 0 && wait >= 2000 && wait <= 8000, `one blink is planned in ${wait} ms`);
  g.timers.delete(id);
  callback();
  g.frame(); g.frame(60);
  assert.ok(g.sent.length > 0 && g.sent.every(({ share, whole }) => whole !== asset.surface.length * 3 || share < 0.3), 'only the skin around the eyes is sent');
  g.settle();
  assert.equal(g.timers.size, 1, 'and the next one is planned');
  viewer.setTransparency(100);
  g.settle();
  assert.equal(g.timers.size, 0, 'nobody blinks while the face is hidden');
});

test('F24 · with less motion nothing slides and nobody blinks', async t => {
  const { g, viewer } = await shown(t);
  viewer.setPosition(compact.positions[6]);
  viewer.setBreath('draw');
  assert.equal(g.settle(), 1);
  assert.equal(viewer.face.at, compact.positions[6].contact[0] / UNIT);
  assert.equal(viewer.face.air, -1);
  assert.equal(g.timers.size, 0);
});

test('F25 · the hands shade the face only while they are shown', async t => {
  const { g, viewer } = await shown(t);
  const balls = () => g.draws.find(draw => draw.layer === 'skin').balls.filter((_, i) => i % 4 === 3 && _ > 0).length;
  assert.equal(balls(), 0);
  viewer.setHandAsset(handAsset);
  viewer.setHands({ asset: 'diatonic', visible: true });
  await g.arrive();
  g.settle();
  assert.equal(balls(), 40);
  viewer.setHands({ visible: false });
  g.settle();
  assert.equal(balls(), 0);
});

test('F26 · changing the instrument lets go of the old one; each instrument has its own mouth', async t => {
  const { g, viewer } = await shown(t);
  viewer.setModel(slide);
  g.settle();
  assert.equal(viewer.face.held, 0);
  viewer.setPosition(slide.positions[8]);
  g.settle();
  assert.deepEqual([viewer.face.instrument, viewer.face.held], ['chromatic-12', 1]);
  assert.ok(Math.abs(viewer.face.at - slide.positions[8].contact[0] / UNIT) < 0.01);
});

test('F27 · a lost context rebuilds the head, as it stands, from the already decoded pictures', async t => {
  const { g, viewer, status } = await shown(t);
  viewer.setPosition(compact.positions[0]);
  viewer.setTransparency(30);
  g.settle();
  const before = g.draws.map(({ layer, opacity, place }) => ({ layer, opacity, place }));
  g.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  g.lose();
  viewer.setPosition(compact.positions[1]);
  viewer.setPosition(compact.positions[0]);
  assert.equal(g.frames.size, 0);
  g.canvas.dispatchEvent(new Event('webglcontextrestored'));
  g.settle();
  assert.deepEqual(g.draws.map(({ layer, opacity, place }) => ({ layer, opacity, place })), before);
  assert.equal(g.bitmaps.made, PICTURES, 'nothing is decoded twice');
  assert.deepEqual(status.map(([state]) => state), ['loading', 'ready', 'ready']);
});

test('F28 · everything is released, also when the page closes while the pictures are still decoding', async t => {
  const { g, viewer } = await shown(t, { reducedMotion: false });
  assert.ok(g.textures.size === PICTURES + 1 && g.buffers.size > 30 && g.programs.size === 4 && g.timers.size === 1);
  viewer.dispose();
  assert.deepEqual([g.textures.size, g.buffers.size, g.programs.size, g.timers.size, g.frames.size], [0, 0, 0, 0, 0]);
  assert.equal(g.bitmaps.closed, PICTURES);

  const other = g.viewer();
  other.setFace(asset);
  other.dispose();
  await g.arrive();
  assert.equal(g.bitmaps.closed, 2 * PICTURES);
  assert.equal(g.textures.size, 0);
});

test('F29 · if the pictures or the shaders fail, the stand-in lips stay and the page is told', async t => {
  for (const options of [{ failHead: true }, { reject: true }]) {
    await t.test(JSON.stringify(options), async sub => {
      const g = mock(sub, options), status = [];
      g.bitmaps.reject = Boolean(options.reject);
      const viewer = g.viewer({ onFaceStatus: (state, error) => status.push([state, error instanceof Error]) });
      viewer.setModel(compact);
      viewer.setPosition(middle);
      viewer.setFace(asset);
      await g.arrive();
      g.settle();
      assert.deepEqual(status, [['loading', false], ['error', true]]);
      assert.deepEqual(layers(g.draws), ['stand-in', 'stand-in', 'stand-in']);
      assert.deepEqual([g.textures.size, g.programs.size], [0, 1], 'nothing half-made is left behind');
    });
  }
});
