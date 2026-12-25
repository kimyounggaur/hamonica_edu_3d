// The harmonicas as meshes. Each file holds one real-size instrument: points, normals and triangles, grouped by material.
// Units in the files: millimetres, +X the player's right, +Y up, +Z toward the player, mouthpiece face at z = 0.
import { gunzip, readAsset, unpack } from './packed.mjs';

export const INSTRUMENTS = Object.freeze({ 'tremolo-24': 'tremolo', 'diatonic-10': 'diatonic', 'chromatic-12': 'chromatic' });
/** Millimetres that the button of the chromatic goes in. */
export const SLIDE_TRAVEL = 5;

/** @returns {Promise<{id:string, parts:{group:'body'|'slide', style:string, vertices:Float32Array, indices:Uint16Array}[]}>} */
export async function loadInstrument(id, { files, signal } = {}) {
  const packed = await readAsset(`instruments/${INSTRUMENTS[id]}.txt`, { files, signal });
  const { head, buffers } = unpack(await gunzip(packed));
  if (head.kind !== 'instrument' || !head.groups?.length) throw new TypeError('악기 모양 데이터 오류');
  const parts = head.groups.map(({ group, style }, i) => {
    const pos = buffers[`pos${i}`], nor = buffers[`nor${i}`], tri = buffers[`tri${i}`];
    if (!pos?.length || nor?.length !== pos.length || !tri?.length) throw new TypeError('악기 모양 데이터 오류');
    // six numbers per point, as the viewer's shader reads them: position (millimetres), then normal
    const vertices = new Float32Array(pos.length * 2);
    for (let v = 0; v < pos.length / 3; v += 1) {
      for (let k = 0; k < 3; k += 1) {
        vertices[6 * v + k] = pos[3 * v + k];
        vertices[6 * v + 3 + k] = nor[3 * v + k] / 127;
      }
    }
    return { group, style, vertices, indices: tri };
  });
  return { id, parts };
}
