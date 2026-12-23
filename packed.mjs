// Reads the app's own binary files: the hands and the face. They are gzipped containers stored as base64 text, so that
// any static host serves them and the single-file build can carry them inside the page.

export function fromBase64(text) {
  const binary = atob(text.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * A file below assets/ as bytes.
 * @param {string} path
 * @param {{files?: Record<string, string>|null, signal?: AbortSignal}} [source] files: base64 by path, in the single-file build
 */
export async function readAsset(path, { files, signal } = {}) {
  if (files) {
    if (!Object.hasOwn(files, path)) throw new Error(`내장 파일이 없습니다: ${path}`);
    return fromBase64(files[path]);
  }
  const response = await fetch(new URL(`./assets/${path}`, import.meta.url), { signal });
  if (!response.ok) throw new Error(`파일을 불러올 수 없습니다: ${path}`);
  return path.endsWith('.txt') ? fromBase64(await response.text()) : new Uint8Array(await response.arrayBuffer());
}

export async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Container: "HHND", header length, header JSON, then the buffers. Low bytes come first and high bytes after them.
 *  raw   as stored                      tri   vertex numbers, each as the step from the one before
 *  diff, pos   points in units of `step` mm, each as the step from the one before; right1..right8 also from the key before
 */
export function unpack(bytes) {
  const damaged = detail => new TypeError(`3D 파일 형식 오류: ${detail}`);
  if (!(bytes instanceof Uint8Array) || bytes.length < 8) throw damaged('크기');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== 0x444e4848) throw damaged('머리말');
  const length = view.getUint32(4, true);
  const origin = 8 + length;
  if (origin > bytes.length) throw damaged('머리말 길이');
  let head;
  try {
    head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, origin)));
  } catch {
    throw damaged('머리말 내용');
  }
  const buffers = {};
  let before = null; // the right hand's key before this one, in whole steps
  for (const [name, { offset, bytes: size, count, how, type }] of Object.entries(head.buffers ?? {})) {
    if (origin + offset + size > bytes.length) throw damaged(name);
    const part = bytes.subarray(origin + offset, origin + offset + size);
    if (how === 'raw') {
      buffers[name] = type === 'uint16' ? new Uint16Array(part.slice().buffer) : part.slice();
      continue;
    }
    if (size !== count * 2) throw damaged(name);
    const at = i => ((part[i] | (part[count + i] << 8)) << 16) >> 16;
    if (how === 'tri') {
      const out = (buffers[name] = new Uint16Array(count));
      for (let i = 0, sum = 0; i < count; i += 1) out[i] = sum += at(i);
      continue;
    }
    const key = /^right(\d)$/.exec(name);
    const base = key && Number(key[1]) ? before : null;
    const points = count / 3;
    const whole = new Int16Array(count);
    const out = (buffers[name] = new Float32Array(count));
    for (let c = 0; c < 3; c += 1) {
      for (let i = 0, sum = 0; i < points; i += 1) {
        sum += at(c * points + i);
        whole[3 * i + c] = sum + (base ? base[3 * i + c] : 0);
        out[3 * i + c] = whole[3 * i + c] * head.step;
      }
    }
    if (key) before = whole;
  }
  return { head, buffers };
}
