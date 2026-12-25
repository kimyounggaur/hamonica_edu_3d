// The instrument as a solid, read from its own mesh: for every quarter millimetre across and in depth, how high and how low it reaches.
import { readFile } from 'node:fs/promises';
import { loadInstrument } from '../instruments.mjs';

const STEP = 0.25, LOW_X = -100, LOW_Z = -56, NX = 801, NZ = 281, REACH = 4;

/** @returns {Promise<(point:number[])=>number>} millimetres to the surface, negative inside; never more than REACH */
export async function solid(id) {
  const name = `instruments/${id.split('-')[0]}.txt`;
  const files = { [name]: await readFile(new URL(`../assets/${name}`, import.meta.url), 'utf8') };
  const { parts } = await loadInstrument(id, { files });
  const top = new Float32Array(NX * NZ).fill(-Infinity), bottom = new Float32Array(NX * NZ).fill(Infinity);
  for (const { vertices: V, indices } of parts) {
    for (let t = 0; t < indices.length; t += 3) {
      const [a, b, c] = [0, 1, 2].map(k => [...V.subarray(6 * indices[t + k], 6 * indices[t + k] + 3)]);
      const long = Math.max(...[[a, b], [b, c], [c, a]].map(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
      const n = Math.ceil(long / 0.1) + 1;
      for (let i = 0; i <= n; i += 1) for (let j = 0; i + j <= n; j += 1) {
        const [x, y, z] = [0, 1, 2].map(k => a[k] + (b[k] - a[k]) * i / n + (c[k] - a[k]) * j / n);
        const at = Math.round((x - LOW_X) / STEP) * NZ + Math.round((z - LOW_Z) / STEP);
        top[at] = Math.max(top[at], y); bottom[at] = Math.min(bottom[at], y);
      }
    }
  }
  const radius = REACH / STEP;
  return ([x, y, z]) => {
    const ci = Math.round((x - LOW_X) / STEP), ck = Math.round((z - LOW_Z) / STEP);
    const column = (i, k) => (i >= 0 && i < NX && k >= 0 && k < NZ ? i * NZ + k : -1);
    const own = column(ci, ck);
    const inside = own >= 0 && y >= bottom[own] && y <= top[own];
    let least = REACH;
    for (let i = -radius; i <= radius; i += 1) for (let k = -radius; k <= radius; k += 1) {
      const flat = Math.hypot(i, k) * STEP;
      if (flat >= least) continue;
      const at = column(ci + i, ck + k), filled = at >= 0 && top[at] >= bottom[at];
      if (inside) {
        const away = !filled || y > top[at] || y < bottom[at] ? 0 : Math.min(top[at] - y, y - bottom[at]);
        least = Math.min(least, Math.hypot(flat, away));
      } else if (filled) least = Math.min(least, Math.hypot(flat, Math.max(0, y - top[at], bottom[at] - y)));
    }
    return inside ? -least : least;
  };
}
