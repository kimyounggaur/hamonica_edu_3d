// Playing from do to do: which place is at the mouth, which way the breath goes and whether the button is in, note by note.
// The steps are pure data; the player only needs a way to show a step and, if wanted, a way to sound it.

const step = (place, breath, slide = false) => Object.freeze({ place: `place-${place}`, breath, slide });
const DO = [step(5, 'blow'), step(5, 'draw'), step(6, 'blow'), step(6, 'draw'), step(7, 'blow'), step(7, 'draw'), step(8, 'draw'), step(8, 'blow')];
const TEN = [step(4, 'blow'), step(4, 'draw'), step(5, 'blow'), step(5, 'draw'), step(6, 'blow'), step(6, 'draw'), step(7, 'draw'), step(7, 'blow')];
const HALF = [[5, 'blow', 0], [5, 'blow', 1], [5, 'draw', 0], [5, 'draw', 1], [6, 'blow', 0], [6, 'draw', 0], [6, 'draw', 1], [7, 'blow', 0],
  [7, 'blow', 1], [7, 'draw', 0], [7, 'draw', 1], [8, 'draw', 0], [8, 'blow', 0]].map(([place, breath, slide]) => step(place, breath, Boolean(slide)));

export const SCALES = Object.freeze({
  'tremolo-24': Object.freeze({ up: DO }),
  'diatonic-10': Object.freeze({ up: TEN }),
  'chromatic-12': Object.freeze({ up: DO, chromatic: HALF }),
});
export const TEMPO = Object.freeze({ min: 40, max: 120, default: 72 });
/** Seconds from the start of a move to the sound: the instrument has arrived by then. */
export const LEAD = 0.3;

/** @returns {ReturnType<typeof step>[]} the steps of one run, or an empty list if this instrument has no such run */
export function scaleSteps(modelId, kind) {
  const scales = SCALES[modelId];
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
