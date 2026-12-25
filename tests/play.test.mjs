import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createStudy, getHandView, getLearningResult, validateModel } from '../domain.mjs';
import {
  NOTE_CATALOG, NOTE_MODES, findNoteById, findNoteStep, parseNoteShortcut, scaleSteps, unsupportedNoteReason,
} from '../play.mjs';
import { hertz } from '../sound.mjs';

const models = Object.fromEntries(await Promise.all(
  ['tremolo-24', 'diatonic-10', 'chromatic-12'].map(async id => [
    id,
    validateModel(JSON.parse(await readFile(new URL(`../models/${id}.json`, import.meta.url), 'utf8')), id),
  ]),
));

const pitchId = ({ noteName, accidental = '', octave }) => `${noteName}${accidental}${octave}`;
const stepPitch = (model, step) => {
  const result = getLearningResult({
    model,
    loadState: 'ready',
    positionId: step.place,
    breath: step.breath,
    mechanismState: model.mechanisms.length ? { slide: step.slide ? 'pressed' : 'released' } : {},
  });
  assert.equal(result.kind, 'pitches', `${model.id} ${JSON.stringify(step)} should resolve to a pitch`);
  return pitchId(result.pitches[0]);
};

test('NOTE_CATALOG exposes low, high, sharp4, and sharp5 ranges cleanly', () => {
  assert.deepEqual(NOTE_MODES, ['low', 'high', 'sharp']);
  assert.deepEqual(NOTE_CATALOG.low.map(n => n.id), ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4']);
  assert.deepEqual(NOTE_CATALOG.low.map(n => n.digit), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(NOTE_CATALOG.high.map(n => n.id), ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']);
  assert.deepEqual(NOTE_CATALOG.high.map(n => n.digit), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(NOTE_CATALOG.sharp4.map(n => n.id), ['C#4', 'D#4', 'F#4', 'G#4', 'A#4']);
  assert.deepEqual(NOTE_CATALOG.sharp4.map(n => n.digit), [1, 2, 4, 5, 6]);
  assert.deepEqual(NOTE_CATALOG.sharp5.map(n => n.id), ['C#5', 'D#5', 'F#5', 'G#5', 'A#5']);
  assert.deepEqual(NOTE_CATALOG.sharp5.map(n => n.digit), [1, 2, 4, 5, 6]);
  assert.equal(findNoteById('C4').solfege, '도4');
  assert.equal(findNoteById('F#5').solfege, '파♯5');
  assert.equal(findNoteById('E#4'), null);
});

test('findNoteStep resolves every supported note accurately and explains unsupported notes', () => {
  const chromatic = models['chromatic-12'];
  for (const note of [...NOTE_CATALOG.low, ...NOTE_CATALOG.high, ...NOTE_CATALOG.sharp4, ...NOTE_CATALOG.sharp5]) {
    const found = findNoteStep(chromatic, note);
    assert.ok(found, `chromatic-12 should support ${note.id}`);
    assert.equal(stepPitch(chromatic, found), note.id);
  }
  // Preferred positions for duplicate chromatic / diatonic pitches
  assert.equal(findNoteStep(chromatic, findNoteById('C5')).place, 'place-5');
  assert.equal(findNoteStep(chromatic, findNoteById('C#5')).place, 'place-5');
  assert.equal(findNoteStep(chromatic, findNoteById('C6')).place, 'place-8');

  const tremolo = models['tremolo-24'];
  for (const note of [...NOTE_CATALOG.low, ...NOTE_CATALOG.high]) {
    const found = findNoteStep(tremolo, note);
    assert.ok(found, `tremolo-24 should support ${note.id}`);
    assert.equal(stepPitch(tremolo, found), note.id);
  }
  for (const note of [...NOTE_CATALOG.sharp4, ...NOTE_CATALOG.sharp5]) {
    assert.equal(findNoteStep(tremolo, note), null);
    const reason = unsupportedNoteReason(tremolo, note);
    assert.ok(reason.includes('트레몰로') && reason.includes('반음'), reason);
  }

  const diatonic = models['diatonic-10'];
  assert.equal(findNoteStep(diatonic, findNoteById('G4')).place, 'place-3');
  assert.equal(findNoteStep(diatonic, findNoteById('G4')).breath, 'blow');
  for (const id of ['C4', 'D4', 'E4', 'G4', 'B4', 'C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6']) {
    const note = findNoteById(id);
    const found = findNoteStep(diatonic, note);
    assert.ok(found, `diatonic-10 should support ${id}`);
    assert.equal(stepPitch(diatonic, found), id);
  }
  for (const id of ['F4', 'A4', 'C#4', 'F#5']) {
    const note = findNoteById(id);
    assert.equal(findNoteStep(diatonic, note), null);
    const reason = unsupportedNoteReason(diatonic, note);
    assert.ok(reason.includes('다이아토닉') && reason.includes('벤딩'), reason);
  }
});

test('parseNoteShortcut handles Ctrl, Shift, Alt, combo modifiers, active mode, Numpad, and ignored keys', () => {
  assert.equal(parseNoteShortcut({ code: 'Digit1', key: '1', ctrlKey: true }).note.id, 'C4');
  assert.equal(parseNoteShortcut({ code: 'Digit7', key: '7', ctrlKey: true }).note.id, 'B4');
  assert.equal(parseNoteShortcut({ code: 'Digit8', key: '8', ctrlKey: true }), null);

  // Shift+number changes event.key to symbols such as '!' or '*'
  assert.equal(parseNoteShortcut({ code: 'Digit1', key: '!', shiftKey: true }).note.id, 'C5');
  assert.equal(parseNoteShortcut({ code: 'Digit8', key: '*', shiftKey: true }).note.id, 'C6');

  // Alt+number respects sharpOctave, while Ctrl+Alt / Shift+Alt pick octave explicitly
  assert.equal(parseNoteShortcut({ code: 'Digit1', key: '1', altKey: true }, 'low', 4).note.id, 'C#4');
  assert.equal(parseNoteShortcut({ code: 'Digit6', key: '6', altKey: true }, 'high', 5).note.id, 'A#5');
  assert.equal(parseNoteShortcut({ code: 'Digit4', key: '4', ctrlKey: true, altKey: true }, 'high', 5).note.id, 'F#4');
  assert.equal(parseNoteShortcut({ code: 'Digit5', key: '5', shiftKey: true, altKey: true }, 'low', 4).note.id, 'G#5');

  // Gap digits under Alt return helpful reason with note: null
  for (const digit of [3, 7, 8]) {
    const parsed = parseNoteShortcut({ code: `Digit${digit}`, key: String(digit), altKey: true }, 'sharp', 5);
    assert.equal(parsed.note, null);
    assert.equal(parsed.mode, 'sharp');
    assert.ok(parsed.reason.length > 0);
  }

  // Bare digits follow activeMode
  assert.equal(parseNoteShortcut({ code: 'Digit2', key: '2' }, 'low', 4).note.id, 'D4');
  assert.equal(parseNoteShortcut({ code: 'Digit2', key: '2' }, 'high', 5).note.id, 'D5');
  assert.equal(parseNoteShortcut({ code: 'Digit2', key: '2' }, 'sharp', 4).note.id, 'D#4');
  assert.equal(parseNoteShortcut({ code: 'Digit3', key: '3' }, 'sharp', 5).note, null);
  assert.equal(parseNoteShortcut({ code: 'Numpad4', key: '4', ctrlKey: true }).note.id, 'F4');

  // Ignored combinations
  assert.equal(parseNoteShortcut({ code: 'Digit1', key: '1', metaKey: true }), null);
  assert.equal(parseNoteShortcut({ code: 'Digit1', key: '1', ctrlKey: true, shiftKey: true }), null);
  assert.equal(parseNoteShortcut({ code: 'KeyA', key: 'a', ctrlKey: true }), null);
});

test('scaleSteps supports octave 5 (default) and octave 4 runs across all three models', () => {
  const ascending = ids => {
    const freqs = ids.map(hertz);
    assert.ok(freqs.every((f, i) => i === 0 || f > freqs[i - 1]), `expected ascending pitches: ${ids.join(', ')}`);
  };

  for (const [id, expectedHigh, expectedLow] of [
    ['tremolo-24', ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6'], ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5']],
    ['diatonic-10', ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6'], ['C4', 'D4', 'E4', 'G4', 'B4', 'C5']],
    ['chromatic-12', ['C5', 'D5', 'E5', 'F5', 'G5', 'A5', 'B5', 'C6'], ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5']],
  ]) {
    const highUp = scaleSteps(id, 'up').map(step => stepPitch(models[id], step));
    const highDown = scaleSteps(id, 'down', 5).map(step => stepPitch(models[id], step));
    assert.deepEqual(highUp, expectedHigh);
    assert.deepEqual(highDown, [...expectedHigh].reverse());
    ascending(highUp);

    const lowUp = scaleSteps(id, 'up', 4).map(step => stepPitch(models[id], step));
    const lowDown = scaleSteps(id, 'down', 4).map(step => stepPitch(models[id], step));
    assert.deepEqual(lowUp, expectedLow);
    assert.deepEqual(lowDown, [...expectedLow].reverse());
    ascending(lowUp);
  }

  const chromaticHigh = scaleSteps('chromatic-12', 'chromatic', 5).map(step => stepPitch(models['chromatic-12'], step));
  const chromaticLow = scaleSteps('chromatic-12', 'chromatic', 4).map(step => stepPitch(models['chromatic-12'], step));
  assert.deepEqual(chromaticHigh, ['C5', 'C#5', 'D5', 'D#5', 'E5', 'F5', 'F#5', 'G5', 'G#5', 'A5', 'A#5', 'B5', 'C6']);
  assert.deepEqual(chromaticLow, ['C4', 'C#4', 'D4', 'D#4', 'E4', 'F4', 'F#4', 'G4', 'G#4', 'A4', 'A#4', 'B4', 'C5']);
  ascending(chromaticHigh);
  ascending(chromaticLow);
});

test('sound hertz computes sharp and flat pitches accurately', () => {
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, `${a} !≈ ${b}`);
  close(hertz('A4'), 440);
  close(hertz('C4'), 440 * 2 ** (-9 / 12));
  close(hertz('C#4'), hertz('Db4'));
  close(hertz('C5'), hertz('C4') * 2);
  close(hertz('C6'), hertz('C5') * 2);
});

test('playing a chromatic sharp presses the slide button and a natural note releases it', async () => {
  const study = createStudy({ load: async id => structuredClone(models[id]) });
  await study.selectCategory('chromatic');
  const sharpStep = findNoteStep(study.getState().model, findNoteById('F#4'));
  study.selectPosition(sharpStep.place);
  study.setMechanism('slide', sharpStep.slide ? 'pressed' : 'released');
  study.selectBreath(sharpStep.breath);
  assert.equal(getHandView(study.getState()).openness, 1);
  assert.equal(stepPitch(study.getState().model, sharpStep), 'F#4');

  const naturalStep = findNoteStep(study.getState().model, findNoteById('G4'));
  study.selectPosition(naturalStep.place);
  study.setMechanism('slide', naturalStep.slide ? 'pressed' : 'released');
  study.selectBreath(naturalStep.breath);
  assert.equal(getHandView(study.getState()).openness, 0);
  assert.equal(stepPitch(study.getState().model, naturalStep), 'G4');
  study.dispose();
});
