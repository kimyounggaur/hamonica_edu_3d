// Minimal GLB (binary glTF 2.0) reader. No dependencies, runs in browsers and Node.
// Only what the hand rig needs: JSON + BIN chunks and dense (non-sparse) accessors.

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const ARRAYS = new Map([
  [5120, Int8Array], [5121, Uint8Array], [5122, Int16Array],
  [5123, Uint16Array], [5125, Uint32Array], [5126, Float32Array],
]);
const WIDTHS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

export function check(condition, field) {
  if (!condition) throw new TypeError(`손 모델 데이터 오류: ${field}`);
}

/**
 * Split a GLB into its JSON document and binary payload.
 * @param {ArrayBuffer | ArrayBufferView} source
 * @returns {{json: any, bin: Uint8Array}}
 */
export function parseGlb(source) {
  check(source && (source instanceof ArrayBuffer || ArrayBuffer.isView(source)), 'GLB 입력');
  const bytes = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source);
  check(bytes.byteLength >= 20, 'GLB 크기');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  check(view.getUint32(0, true) === GLB_MAGIC, 'GLB 머리말');
  check(view.getUint32(4, true) === 2, 'glTF 버전');
  const length = Math.min(view.getUint32(8, true), bytes.byteLength);

  let json = null;
  let bin = null;
  for (let offset = 12; offset + 8 <= length;) {
    const size = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const end = start + size;
    check(end <= length, '청크 길이');
    if (type === CHUNK_JSON && json === null) {
      try {
        json = JSON.parse(new TextDecoder().decode(bytes.subarray(start, end)));
      } catch {
        check(false, 'JSON 청크');
      }
    } else if (type === CHUNK_BIN && bin === null) {
      bin = bytes.subarray(start, end);
    }
    offset = end;
  }
  check(json !== null && typeof json === 'object' && bin !== null, 'JSON·BIN 청크');
  return { json, bin };
}

function readComponent(view, offset, componentType) {
  switch (componentType) {
    case 5126: return view.getFloat32(offset, true);
    case 5123: return view.getUint16(offset, true);
    case 5121: return view.getUint8(offset);
    case 5125: return view.getUint32(offset, true);
    case 5122: return view.getInt16(offset, true);
    default: return view.getInt8(offset);
  }
}

/**
 * Read an accessor into a tightly packed typed array (interleaved views are unpacked).
 * Normalized integer data comes back as Float32Array in 0..1 / -1..1.
 * @returns {{array: ArrayLike<number> & {length:number}, count:number, width:number}}
 */
export function readAccessor({ json, bin }, index) {
  const accessor = json.accessors?.[index];
  check(accessor, `접근자 ${index}`);
  const Type = ARRAYS.get(accessor.componentType);
  const width = WIDTHS[accessor.type];
  const { count } = accessor;
  check(Type && width && Number.isInteger(count) && count >= 0 && !accessor.sparse, `접근자 ${index} 형식`);
  const normalized = Boolean(accessor.normalized) && Type !== Float32Array;
  const array = normalized ? new Float32Array(count * width) : new Type(count * width);
  if (accessor.bufferView === undefined || count === 0) return { array, count, width };

  const bufferView = json.bufferViews?.[accessor.bufferView];
  check(bufferView, `버퍼 뷰 ${accessor.bufferView}`);
  const size = Type.BYTES_PER_ELEMENT;
  const base = (bufferView.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = bufferView.byteStride || size * width;
  check(base + stride * (count - 1) + size * width <= bin.byteLength, `접근자 ${index} 범위`);
  const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const divisor = normalized ? (Type === Int8Array ? 127 : Type === Int16Array ? 32767 : Type === Uint8Array ? 255 : 65535) : 1;
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < width; k += 1) {
      const value = readComponent(view, base + i * stride + k * size, accessor.componentType);
      array[i * width + k] = normalized ? Math.max(-1, value / divisor) : value;
    }
  }
  return { array, count, width };
}

/** Bytes of an embedded image (bufferView based) without copying. */
export function readImage({ json, bin }, index) {
  const image = json.images?.[index];
  check(image && image.bufferView !== undefined, `이미지 ${index}`);
  const bufferView = json.bufferViews?.[image.bufferView];
  check(bufferView, `이미지 ${index} 버퍼 뷰`);
  const start = bufferView.byteOffset ?? 0;
  check(start + bufferView.byteLength <= bin.byteLength, `이미지 ${index} 범위`);
  return { name: image.name ?? `image-${index}`, mime: image.mimeType ?? 'image/png', bytes: bin.subarray(start, start + bufferView.byteLength) };
}
