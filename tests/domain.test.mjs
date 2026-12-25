import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  CATEGORIES, HAND_MODES, HAND_SPEED, HEAD_LOOKS, createStudy, getHandView, getLearningResult, getPosition, headLook, headLookName,
  supportsHands, validateModel,
} from '../domain.mjs';

const compact = await readFixture('diatonic-10');
const slide = await readFixture('chromatic-12');

async function readFixture(id) {
  return JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8'));
}

function study(options = {}) {
  return createStudy({
    load: async (id) => structuredClone(id === compact.id ? compact : slide),
    ...options,
  });
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

function modelWithMapping(kind = 'pitches', verificationStatus = 'checked') {
  const model = {
    ...structuredClone(compact), fixture: false, manufacturer: 'Test only',
    product: 'Test only', key: 'C', tuning: 'Test only',
  };
  const positionId = model.positions[0].id;
  const evidence = {
    id: 'test-only',
    title: 'Test evidence fixture',
    source: 'https://example.test/fixture',
    locator: 'Test suite',
    checkedAt: '2026-11-06',
    scope: 'Software test only',
  };
  model.evidence = [evidence];
  model.verification = { ...model.verification, noteMapping: verificationStatus };
  model.verificationEvidence = {
    ...model.verificationEvidence,
    noteMapping: verificationStatus === 'checked' ? [evidence.id] : [],
  };
  model.noteMappings = [{
    positionId, breath: 'blow', mechanismState: {},
    result: {
      kind, verificationStatus, reason: 'Software test only',
      evidenceIds: verificationStatus === 'checked' ? [evidence.id] : [],
      ...(kind === 'pitches' ? { pitches: [{ noteName: 'C', octave: 4 }] } : {}),
    },
  }];
  return { model, positionId, breath: 'blow', mechanismState: {} };
}

test('T01 · the transparency leads from skin over the outline to nothing, and the lips stay', () => {
  assert.deepEqual(headLook(0), { solid: 1, outline: 0, lips: 0 });
  assert.deepEqual(headLook(50), { solid: 0, outline: 1, lips: 1 });
  assert.deepEqual(headLook(100), { solid: 0, outline: 0, lips: 1 });
  assert.deepEqual(headLook(-20), headLook(0));
  assert.deepEqual(headLook(180), headLook(100));
  for (const input of [NaN, undefined, '50']) assert.deepEqual(headLook(input), headLook(0));
  let before = headLook(0);
  for (let percent = 1; percent <= 100; percent += 1) {
    const look = headLook(percent);
    assert.ok(Object.values(look).every(share => share >= 0 && share <= 1));
    assert.ok(look.solid <= before.solid && look.lips >= before.lips, `${percent}%`);
    assert.ok(look.solid + look.outline + (percent > 60 ? look.lips : 0) > 0.35, `${percent}%: the face is never lost on the way`);
    before = look;
  };
  assert.deepEqual(Object.keys(HEAD_LOOKS).map(name => headLookName(HEAD_LOOKS[name].value)), Object.keys(HEAD_LOOKS));
  assert.deepEqual([0, 24, 25, 74, 75, 100].map(headLookName), ['real', 'real', 'outline', 'outline', 'hidden', 'hidden']);
});

test('T01 · from behind the player the skin gives way to the outline by itself, and a chosen look is never undone', () => {
  for (const behind of [-1, 0, 0.2]) assert.deepEqual(headLook(0, behind), headLook(0), `${behind}`);
  for (const behind of [0.6, 1]) assert.deepEqual(headLook(0, behind), headLook(50), `${behind}`);
  assert.deepEqual(headLook(100, 1), headLook(100), 'hidden stays hidden');
  assert.deepEqual(headLook(80, 1), headLook(80));
  const turning = Array.from({ length: 41 }, (_, i) => headLook(0, i / 40).solid);
  assert.ok(turning.every((solid, i) => !i || solid <= turning[i - 1]));
});

test('T03 · fixture shapes and each category reference have valid identifiers', () => {
  assert.equal(validateModel(compact, compact.id), compact);
  assert.equal(validateModel(slide, slide.id), slide);
  assert.throws(() => validateModel(compact, slide.id));
  assert.throws(() => validateModel(null));
  assert.equal(CATEGORIES.find(({ id }) => id === 'diatonic').modelId, compact.id);
  assert.equal(CATEGORIES.find(({ id }) => id === 'blues').modelId, compact.id);
  assert.equal(CATEGORIES.find(({ id }) => id === 'chromatic').modelId, slide.id);
});

test('T03 · reject duplicate, missing, and invalid structural references', () => {
  for (const mutate of [
    (model) => { model.holes.push(structuredClone(model.holes[0])); },
    (model) => { model.positions.push(structuredClone(model.positions[0])); },
    (model) => { model.positions[0].physicalHoleIds = ['missing-hole']; },
    (model) => { model.positions[0].contact = [0, 0, NaN]; },
    (model) => { model.geometry.width = 0; },
    (model) => { model.verification.geometry = 'checked'; },
    (model) => { model.verification.noteMapping = 'invented-state'; },
  ]) {
    const model = structuredClone(compact);
    mutate(model);
    assert.throws(() => validateModel(model));
  }
});

test('T03 · reject invalid note, state, and evidence references', () => {
  for (const mutate of [
    (mapping) => { mapping.positionId = 'missing-position'; },
    (mapping) => { mapping.breath = 'automatic'; },
    (mapping) => { mapping.mechanismState = { imaginary: 'on' }; },
    (mapping) => { mapping.result.pitches = []; },
    (mapping) => { mapping.result.pitches[0].noteName = 'R'; },
    (mapping) => { mapping.result.pitches[0].octave = 4.5; },
    (mapping) => { mapping.result.evidenceIds = ['missing-source']; },
    (mapping) => { mapping.result.kind = 'silent'; },
  ]) {
    const { model } = modelWithMapping();
    mutate(model.noteMappings[0]);
    assert.throws(() => validateModel(model));
  }
  const state = modelWithMapping();
  state.model.mechanisms = [{ id: 'slide', requiredForPitch: true, states: ['out', 'in'] }];
  state.model.noteMappings[0].mechanismState = { slide: 'broken' };
  assert.throws(() => validateModel(state.model));
});

test('T04 · checked pitch route and distinct unknown, unsupported and silent routes', () => {
  for (const kind of ['pitches', 'unknown', 'unsupported', 'silent']) {
    const state = modelWithMapping(kind);
    assert.equal(validateModel(state.model), state.model);
    const result = getLearningResult(state);
    assert.equal(result.kind, kind);
    if (kind === 'pitches') {
      assert.deepEqual(result.pitches, [{ noteName: 'C', octave: 4 }]);
    } else {
      assert.equal(result.pitches, undefined);
    }
  }
});

test('T04 · block unverified note mappings, geometry-only checks and unspecified mechanisms', () => {
  for (const verification of ['unspecified', 'provisional', 'conflict']) {
    const state = modelWithMapping('pitches', verification);
    assert.equal(getLearningResult(state).kind, 'unknown');
    assert.equal(getLearningResult(state).pitches, undefined);
  }

  const geometryOnly = modelWithMapping('pitches', 'provisional');
  geometryOnly.model.verification.geometry = 'checked';
  geometryOnly.model.verificationEvidence.geometry = ['test-only'];
  geometryOnly.model.noteMappings[0].result.verificationStatus = 'checked';
  geometryOnly.model.noteMappings[0].result.evidenceIds = ['test-only'];
  assert.equal(getLearningResult(geometryOnly).kind, 'unknown');

  const unknownSlide = modelWithMapping();
  unknownSlide.model.mechanisms = [{ id: 'slide', requiredForPitch: true, states: ['out', 'in'] }];
  unknownSlide.model.noteMappings[0].mechanismState = { slide: 'out' };
  assert.equal(getLearningResult(unknownSlide).kind, 'unknown');
  unknownSlide.mechanismState = { slide: 'out' };
  assert.equal(getLearningResult(unknownSlide).kind, 'pitches');
});

test('T05 · changing position updates the current contact and note lookup follows selected breath', async () => {
  const stateWithMapping = modelWithMapping();
  const app = study({ load: async () => stateWithMapping.model });
  await app.selectCategory('diatonic');
  const first = stateWithMapping.model.positions[0];
  const second = stateWithMapping.model.positions[1];
  app.selectPosition(first.id);
  app.selectBreath('blow');
  assert.deepEqual(getPosition(app.getState()).contact, first.contact);
  assert.equal(getLearningResult(app.getState()).kind, 'pitches');
  app.selectBreath('draw');
  assert.equal(getLearningResult(app.getState()).kind, 'unknown');
  app.selectPosition(second.id);
  app.selectBreath('blow');
  assert.deepEqual(getPosition(app.getState()).contact, second.contact);
  assert.equal(getLearningResult(app.getState()).kind, 'unknown');
  app.selectPosition(null);
  assert.equal(getPosition(app.getState()), null);
  assert.equal(app.getState().breath, 'none');
  assert.equal(getLearningResult(app.getState()).kind, 'unknown');
});

test('T06 · model bundles change together, with transparency and same-model alias state preserved', async () => {
  const app = study();
  await app.selectCategory('diatonic');
  app.selectPosition(compact.positions[0].id);
  app.selectBreath('draw');
  app.setTransparency(73);
  await app.selectCategory('blues');
  assert.equal(app.getState().categoryId, 'blues');
  assert.equal(app.getState().model.id, compact.id);
  assert.equal(app.getState().positionId, compact.positions[0].id);
  assert.equal(app.getState().breath, 'draw');
  await app.selectCategory('chromatic');
  const state = app.getState();
  assert.equal(state.categoryId, 'chromatic');
  assert.equal(state.model.id, slide.id);
  assert.notDeepEqual(state.model.geometry, compact.geometry);
  assert.notDeepEqual(state.model.holes, compact.holes);
  assert.notDeepEqual(state.model.positions, compact.positions);
  assert.equal(state.positionId, null);
  assert.equal(state.breath, 'none');
  assert.equal(state.transparency, 73);
});

test('T07 · A → B → A ignores outdated successful and failed completions', async () => {
  const pending = [];
  const app = study({
    load(id, options) {
      const request = deferred();
      pending.push({ ...request, id, signal: options?.signal });
      return request.promise;
    },
  });
  const first = app.selectCategory('diatonic');
  const second = app.selectCategory('chromatic');
  const third = app.selectCategory('diatonic');
  assert.equal(pending.length, 3);
  assert.equal(app.getState().requestedCategoryId, 'diatonic');
  assert.equal(app.getState().loadState, 'loading');
  pending[2].resolve(structuredClone(compact));
  await third;
  const latest = app.getState();
  pending[0].reject(new Error('stale request'));
  pending[1].resolve(structuredClone(slide));
  await Promise.all([first, second]);
  assert.equal(app.getState(), latest);
  assert.equal(latest.model.id, compact.id);
  assert.equal(latest.loadState, 'ready');
  assert.ok(pending[0].signal?.aborted);
  assert.ok(pending[1].signal?.aborted);
});

test('T08 · data failure keeps state safe, retry restores it, and disposal ignores late responses', async () => {
  let next = deferred();
  const changes = [];
  const app = study({
    load: () => next.promise,
    onChange: (state) => changes.push(state),
  });

  const load = app.selectCategory('chromatic');
  next.resolve({ id: slide.id });
  await load;
  assert.equal(app.getState().loadState, 'error');
  assert.equal(app.getState().model, null);
  assert.ok(app.getState().error);

  next = deferred();
  const retry = app.retry();
  next.resolve(structuredClone(slide));
  await retry;
  assert.equal(app.getState().loadState, 'ready');
  assert.equal(app.getState().model.id, slide.id);

  next = deferred();
  const late = app.selectCategory('diatonic');
  app.dispose();
  const count = changes.length;
  next.resolve(structuredClone(compact));
  await late;
  assert.equal(changes.length, count);
});

test('H12 · every harmonica has its own hands, and the view they describe is always valid', () => {
  for (const model of [compact, slide, { id: 'tremolo-24' }]) assert.equal(supportsHands(model), true);
  for (const model of [null, undefined, {}]) assert.equal(supportsHands(model), false);
  const base = { model: compact, handMode: 'hold', handOpenness: 0, handSpeed: 1 };
  assert.deepEqual(getHandView(base), { visible: true, asset: 'diatonic', mode: 'hold', openness: 0, speed: 1 });
  assert.deepEqual(getHandView({ ...base, handMode: 'wah', handSpeed: 1.5 }), { visible: true, asset: 'diatonic', mode: 'wah', openness: 0, speed: 1.5 });
  assert.equal(getHandView({ ...base, handMode: 'hidden' }).visible, false);
  assert.equal(getHandView({ ...base, handMode: 'hidden' }).mode, 'hold', 'the renderer never sees "hidden" as a motion');
  assert.equal(getHandView({ ...base, model: null }).visible, false);
  // the chromatic's right hand presses the button; holding the tremolo at both ends has no cup to open
  const pressed = state => getHandView({ ...base, handMode: 'wah', model: slide, mechanismState: { slide: state } });
  assert.deepEqual([pressed('released'), pressed('pressed')].map(v => [v.asset, v.mode, v.openness]), [['chromatic', 'manual', 0], ['chromatic', 'manual', 1]]);
  const tremolo = grip => getHandView({ ...base, handMode: 'open', handOpenness: 100, model: { id: 'tremolo-24' }, grip });
  assert.deepEqual([tremolo('wrap'), tremolo('end'), tremolo('bogus')].map(v => [v.asset, v.mode, v.openness]),
    [['tremolo', 'open', 1], ['tremolo-end', 'hold', 0], ['tremolo', 'open', 1]]);
  assert.equal(getHandView({ ...base, handMode: 'bogus' }).mode, 'hold');
  assert.equal(getHandView({ ...base, handMode: 'manual', handOpenness: 40 }).openness, 0.4);
  assert.equal(getHandView({ ...base, handOpenness: 250 }).openness, 1);
  assert.equal(getHandView({ ...base, handOpenness: -4 }).openness, 0);
  for (const bad of [NaN, undefined, 'x']) assert.equal(getHandView({ ...base, handOpenness: bad }).openness, 0);
  assert.equal(getHandView({ ...base, handSpeed: 9 }).speed, HAND_SPEED.max);
  assert.equal(getHandView({ ...base, handSpeed: 0 }).speed, HAND_SPEED.min);
  assert.equal(getHandView({ ...base, handSpeed: undefined }).speed, HAND_SPEED.default);
  assert.deepEqual(Object.keys(HAND_MODES), ['hidden', 'hold', 'open', 'wah', 'manual']);
  assert.ok(Object.values(HAND_MODES).every(mode => mode.label && mode.description));
  assert.deepEqual([HAND_SPEED.min, HAND_SPEED.max, HAND_SPEED.default], [0.5, 2, 1]);
});

test('H12 · study state: hold and open set the cup, the slider takes over, and speed stays in range', async () => {
  const changes = [];
  const app = study({ onChange: state => changes.push(state) });
  await app.selectCategory('diatonic');
  const hands = () => {
    const { handMode, handOpenness, handSpeed } = app.getState();
    return [handMode, handOpenness, handSpeed];
  };
  assert.deepEqual(hands(), ['hold', 0, 1], 'the grip is shown by default');

  assert.equal(app.selectHandMode('open'), true);
  assert.deepEqual(hands(), ['open', 100, 1]);
  assert.equal(app.setHandOpenness(35), true);
  assert.deepEqual(hands(), ['manual', 35, 1], 'dragging the slider takes over from any mode');
  assert.equal(app.selectHandMode('wah'), true);
  assert.deepEqual(hands(), ['wah', 35, 1], 'wah leaves the slider value alone');
  assert.equal(app.setHandSpeed(1.6), true);
  assert.equal(app.selectHandMode('hidden'), true);
  assert.deepEqual(hands(), ['hidden', 35, 1.6]);
  assert.equal(app.selectHandMode('hold'), true);
  assert.deepEqual(hands(), ['hold', 0, 1.6]);

  const count = changes.length;
  for (const mode of ['manual', 'bogus', undefined, 3]) assert.equal(app.selectHandMode(mode), false);
  for (const value of [NaN, Infinity, undefined, '5']) {
    assert.equal(app.setHandOpenness(value), false, `openness ${String(value)}`);
    assert.equal(app.setHandSpeed(value), false, `speed ${String(value)}`);
  }
  assert.deepEqual(hands(), ['hold', 0, 1.6], 'rejected values change nothing');
  assert.equal(app.setHandOpenness(300), true);
  assert.equal(app.getState().handOpenness, 100);
  assert.equal(app.setHandOpenness(-5), true);
  assert.equal(app.getState().handOpenness, 0);
  assert.equal(app.setHandSpeed(9), true);
  assert.equal(app.getState().handSpeed, 2);
  assert.equal(app.setHandSpeed(0), true);
  assert.equal(app.getState().handSpeed, 0.5);
  assert.ok(changes.length > count);

  // The hand choice survives switching instruments, and each instrument shows its own hands.
  app.selectHandMode('wah');
  await app.selectCategory('chromatic');
  assert.equal(app.getState().handMode, 'wah');
  assert.equal(getHandView(app.getState()).asset, 'chromatic');
  assert.equal(app.selectGrip('wrap'), false, 'a grip that this instrument does not have is refused');
  await app.selectCategory('blues');
  assert.equal(getHandView(app.getState()).visible, true, 'blues reuses the diatonic body');
  assert.equal(getHandView(app.getState()).mode, 'wah');

  const settled = changes.length;
  app.dispose();
  assert.equal(app.selectHandMode('open'), false);
  assert.equal(app.setHandOpenness(10), false);
  assert.equal(app.setHandSpeed(1), false);
  assert.equal(changes.length, settled, 'a disposed study stays silent');
});
