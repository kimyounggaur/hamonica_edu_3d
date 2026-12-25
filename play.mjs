// Playing from do to do: which place is at the mouth, which way the breath goes and whether the button is in, note by note.
// The steps are pure data; the player only needs a way to show a step and, if wanted, a way to sound it.

const SOLFEGE = Object.freeze({ C: '도', D: '레', E: '미', F: '파', G: '솔', A: '라', B: '시' });
const makeNote = (digit, noteName, accidental, octave, mode) => Object.freeze({
  id: `${noteName}${accidental}${octave}`,
  digit,
  noteName,
  accidental,
  octave,
  solfege: `${SOLFEGE[noteName]}${accidental.replaceAll('#', '♯')}${octave}`,
  mode,
});

export const NOTE_MODES = Object.freeze(['low', 'high', 'sharp']);
export const NOTE_CATALOG = Object.freeze({
  low: Object.freeze([
    makeNote(1, 'C', '', 4, 'low'),
    makeNote(2, 'D', '', 4, 'low'),
    makeNote(3, 'E', '', 4, 'low'),
    makeNote(4, 'F', '', 4, 'low'),
    makeNote(5, 'G', '', 4, 'low'),
    makeNote(6, 'A', '', 4, 'low'),
    makeNote(7, 'B', '', 4, 'low'),
  ]),
  high: Object.freeze([
    makeNote(1, 'C', '', 5, 'high'),
    makeNote(2, 'D', '', 5, 'high'),
    makeNote(3, 'E', '', 5, 'high'),
    makeNote(4, 'F', '', 5, 'high'),
    makeNote(5, 'G', '', 5, 'high'),
    makeNote(6, 'A', '', 5, 'high'),
    makeNote(7, 'B', '', 5, 'high'),
    makeNote(8, 'C', '', 6, 'high'),
  ]),
  sharp4: Object.freeze([
    makeNote(1, 'C', '#', 4, 'sharp'),
    makeNote(2, 'D', '#', 4, 'sharp'),
    makeNote(4, 'F', '#', 4, 'sharp'),
    makeNote(5, 'G', '#', 4, 'sharp'),
    makeNote(6, 'A', '#', 4, 'sharp'),
  ]),
  sharp5: Object.freeze([
    makeNote(1, 'C', '#', 5, 'sharp'),
    makeNote(2, 'D', '#', 5, 'sharp'),
    makeNote(4, 'F', '#', 5, 'sharp'),
    makeNote(5, 'G', '#', 5, 'sharp'),
    makeNote(6, 'A', '#', 5, 'sharp'),
  ]),
});

const ALL_NOTES = new Map(
  [...NOTE_CATALOG.low, ...NOTE_CATALOG.high, ...NOTE_CATALOG.sharp4, ...NOTE_CATALOG.sharp5].map(note => [note.id, note]),
);

const PREFERRED_POSITIONS = Object.freeze({
  'chromatic-12:C5': 'place-5',
  'chromatic-12:C#5': 'place-5',
  'chromatic-12:C6': 'place-8',
  'diatonic-10:G4': 'place-3',
});

const step = (place, breath, slide = false) => Object.freeze({ place: `place-${place}`, breath, slide });
const DO = [step(5, 'blow'), step(5, 'draw'), step(6, 'blow'), step(6, 'draw'), step(7, 'blow'), step(7, 'draw'), step(8, 'draw'), step(8, 'blow')];
const TEN = [step(4, 'blow'), step(4, 'draw'), step(5, 'blow'), step(5, 'draw'), step(6, 'blow'), step(6, 'draw'), step(7, 'draw'), step(7, 'blow')];
const HALF = [[5, 'blow', 0], [5, 'blow', 1], [5, 'draw', 0], [5, 'draw', 1], [6, 'blow', 0], [6, 'draw', 0], [6, 'draw', 1], [7, 'blow', 0],
  [7, 'blow', 1], [7, 'draw', 0], [7, 'draw', 1], [8, 'draw', 0], [8, 'blow', 0]].map(([place, breath, slide]) => step(place, breath, Boolean(slide)));

const LOW_DO = [step(1, 'blow'), step(1, 'draw'), step(2, 'blow'), step(2, 'draw'), step(3, 'blow'), step(3, 'draw'), step(4, 'draw'), step(4, 'blow')];
const LOW_TREMOLO = [step(2, 'blow'), step(1, 'draw'), step(3, 'blow'), step(2, 'draw'), step(4, 'blow'), step(3, 'draw'), step(4, 'draw'), step(5, 'blow')];
const LOW_TEN = [step(1, 'blow'), step(1, 'draw'), step(2, 'blow'), step(3, 'blow'), step(3, 'draw'), step(4, 'blow')];
const LOW_HALF = [[1, 'blow', 0], [1, 'blow', 1], [1, 'draw', 0], [1, 'draw', 1], [2, 'blow', 0], [2, 'draw', 0], [2, 'draw', 1], [3, 'blow', 0],
  [3, 'blow', 1], [3, 'draw', 0], [3, 'draw', 1], [4, 'draw', 0], [4, 'blow', 0]].map(([place, breath, slide]) => step(place, breath, Boolean(slide)));

export const SCALES = Object.freeze({
  'tremolo-24': Object.freeze({ up: DO }),
  'diatonic-10': Object.freeze({ up: TEN }),
  'chromatic-12': Object.freeze({ up: DO, chromatic: HALF }),
});
export const LOW_SCALES = Object.freeze({
  'tremolo-24': Object.freeze({ up: LOW_TREMOLO }),
  'diatonic-10': Object.freeze({ up: LOW_TEN }),
  'chromatic-12': Object.freeze({ up: LOW_DO, chromatic: LOW_HALF }),
});
export const TEMPO = Object.freeze({ min: 40, max: 120, default: 72 });
/** Seconds from the start of a move to the sound: the instrument has arrived by then. */
export const LEAD = 0.3;

/** @param {string} id @returns {Readonly<{id:string,digit:number,noteName:string,accidental:string,octave:number,solfege:string,mode:string}>|null} */
export function findNoteById(id) {
  return ALL_NOTES.get(id) ?? null;
}

/** @param {import('./domain.mjs').Model|null} model @param {{noteName:string,accidental?:string,octave:number}|null} note */
export function findNoteStep(model, note) {
  if (!model || !note || model.fixture) return null;
  const accidental = note.accidental ?? '';
  const matches = model.noteMappings.filter(entry =>
    entry.result.kind === 'pitches' &&
    entry.result.verificationStatus !== 'conflict' &&
    entry.result.pitches.some(pitch =>
      pitch.noteName === note.noteName && (pitch.accidental ?? '') === accidental && pitch.octave === note.octave),
  );
  if (!matches.length) return null;
  const noteKey = `${model.id}:${note.noteName}${accidental}${note.octave}`;
  const preferredId = PREFERRED_POSITIONS[noteKey];
  const positionIndex = new Map(model.positions.map((pos, index) => [pos.id, index]));
  matches.sort((a, b) => {
    const aPref = a.positionId === preferredId ? 0 : 1;
    const bPref = b.positionId === preferredId ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    const aBlow = a.breath === 'blow' ? 0 : 1;
    const bBlow = b.breath === 'blow' ? 0 : 1;
    if (aBlow !== bBlow) return aBlow - bBlow;
    return (positionIndex.get(a.positionId) ?? 0) - (positionIndex.get(b.positionId) ?? 0);
  });
  const [match] = matches;
  return Object.freeze({
    place: match.positionId,
    breath: match.breath,
    slide: match.mechanismState?.slide === 'pressed',
  });
}

/** @param {import('./domain.mjs').Model|null} model @param {{id?:string,noteName:string,accidental?:string,octave:number,solfege?:string}} note */
export function unsupportedNoteReason(model, note) {
  const accidental = note.accidental ?? '';
  const id = note.id ?? `${note.noteName}${accidental}${note.octave}`;
  const solfege = note.solfege ?? `${SOLFEGE[note.noteName] ?? note.noteName}${accidental.replaceAll('#', '♯')}${note.octave}`;
  const label = `${solfege}(${id})`;
  if (!model) return '악기 모델이 준비되면 계이름을 선택할 수 있습니다.';
  if (model.family === 'tremolo') {
    return accidental === '#'
      ? `트레몰로 24홀 C조 기본 배열에는 반음 ${label}이 없습니다. 크로매틱에서 버튼 누르기 3D 동작을 확인해 보세요.`
      : `트레몰로 24홀 C조 기본 배열에는 ${label}이 없습니다.`;
  }
  if (model.family === 'diatonic') {
    return accidental === '#'
      ? `다이아토닉 10홀 C조에서 반음 ${label}은 벤딩·오버블로가 필요해 현재 지원하지 않습니다. 크로매틱에서 버튼 누르기 동작을 확인해 보세요.`
      : `다이아토닉 10홀 C조에서 ${label}은 벤딩이 필요해 현재 지원하지 않습니다. 트레몰로나 크로매틱에서 확인해 보세요.`;
  }
  return `현재 선택한 악기 배열에는 ${label}이 없습니다.`;
}

function sharpGapReason(digit) {
  if (digit === 3) return '미(3)와 파(4) 사이는 반음 간격이라 미♯(E♯) 대신 파(4)를 사용합니다.';
  if (digit === 7) return '시(7)와 도(8) 사이는 반음 간격이라 시♯(B♯) 대신 높은 도(8)를 사용합니다.';
  return '반음 단축키는 Alt+1, 2, 4, 5, 6 (도♯, 레♯, 파♯, 솔♯, 라♯)만 지원합니다.';
}

/**
 * Parse a keyboard event into a note shortcut using event.code first (safe with Shift symbols and IME).
 * @param {Partial<KeyboardEvent>} event
 * @param {'low'|'high'|'sharp'} [activeMode]
 * @param {4|5} [sharpOctave]
 */
export function parseNoteShortcut(event, activeMode = 'high', sharpOctave = 5) {
  if (!event || event.metaKey) return null;
  const codeMatch = /^(?:Digit|Numpad)([1-8])$/.exec(event.code ?? '');
  const keyMatch = codeMatch ?? /^[1-8]$/.exec(event.key ?? '');
  if (!keyMatch) return null;
  const digit = Number(keyMatch[1]);
  const ctrl = Boolean(event.ctrlKey);
  const shift = Boolean(event.shiftKey);
  const alt = Boolean(event.altKey);
  if (ctrl && shift && !alt) return null;

  if (alt) {
    const octave = ctrl && !shift ? 4 : shift && !ctrl ? 5 : (sharpOctave === 4 ? 4 : 5);
    const list = octave === 4 ? NOTE_CATALOG.sharp4 : NOTE_CATALOG.sharp5;
    const note = list.find(item => item.digit === digit) ?? null;
    return note ? { mode: 'sharp', octave, digit, note } : { mode: 'sharp', octave, digit, note: null, reason: sharpGapReason(digit) };
  }
  if (ctrl && !shift) {
    const note = NOTE_CATALOG.low.find(item => item.digit === digit) ?? null;
    return note ? { mode: 'low', octave: 4, digit, note } : null;
  }
  if (shift && !ctrl) {
    const note = NOTE_CATALOG.high.find(item => item.digit === digit) ?? null;
    return note ? { mode: 'high', octave: 5, digit, note } : null;
  }
  if (activeMode === 'low') {
    const note = NOTE_CATALOG.low.find(item => item.digit === digit) ?? null;
    return note ? { mode: 'low', octave: 4, digit, note } : null;
  }
  if (activeMode === 'sharp') {
    const octave = sharpOctave === 4 ? 4 : 5;
    const list = octave === 4 ? NOTE_CATALOG.sharp4 : NOTE_CATALOG.sharp5;
    const note = list.find(item => item.digit === digit) ?? null;
    return note ? { mode: 'sharp', octave, digit, note } : { mode: 'sharp', octave, digit, note: null, reason: sharpGapReason(digit) };
  }
  const note = NOTE_CATALOG.high.find(item => item.digit === digit) ?? null;
  return note ? { mode: 'high', octave: 5, digit, note } : null;
}

/** @returns {ReturnType<typeof step>[]} the steps of one run, or an empty list if this instrument has no such run */
export function scaleSteps(modelId, kind, octave = 5) {
  const table = octave === 4 ? LOW_SCALES : SCALES;
  const scales = table[modelId];
  if (!scales) return [];
  if (kind === 'down') return [...scales.up].reverse();
  return [...(scales[kind] ?? [])];
}

/** @param {{show:(step:object, seconds:number)=>boolean, done:()=>void, later?:typeof setTimeout, cancel?:typeof clearTimeout}} options */
export function createPlayer({ show, done, later = (run, ms) => setTimeout(run, ms), cancel = id => clearTimeout(id) }) {
  let timer = null, playing = false;
  const stop = () => {
    if (!playing) return;
    playing = false;
    cancel(timer);
    done();
  };
  return {
    get playing() { return playing; },
    stop,
    /** @param {ReturnType<typeof step>[]} steps @param {number} tempo beats per minute; one note a beat */
    start(steps, tempo = TEMPO.default) {
      stop();
      if (!steps.length) return false;
      const beat = 60 / Math.max(TEMPO.min, Math.min(TEMPO.max, tempo));
      playing = true;
      let i = 0;
      const next = () => {
        if (!playing) return;
        if (i === steps.length) { stop(); return; }
        const last = i === steps.length - 1;
        if (!show(steps[i], last ? beat * 2 : beat)) { stop(); return; }
        i += 1;
        timer = later(next, ((last ? beat * 2 : beat) + (last ? LEAD : 0)) * 1000);
      };
      next();
      return true;
    },
  };
}
