// Hand rig: parses the skinned two-hand GLB, evaluates its clips, and drives the cup motion.
// Pure maths (no DOM / WebGL), so it is unit-testable in Node. Rendering lives in hands-gl.mjs.
//
// Asset contract (harmonica_hands_3d): metres, +Y up, +Z toward the player, +X the player's right,
// mouthpiece face at z = 0, a 102 × 20 × 27 mm harmonica body at z in [-0.027, 0].
import { check, parseGlb, readAccessor, readImage } from './glb.mjs';

/** Scene units are ~16.06 mm (the app's 6.35-unit harmonica == the asset's 102 mm one). */
export const HAND_ASSET_WIDTH = 0.102;
export const MAX_JOINTS = 26;
export const CLIP = Object.freeze({ closed: 'Hold_CupClosed', open: 'Hold_CupOpen', wah: 'Wah_Loop' });
export const HAND_MOTIONS = Object.freeze(['hold', 'open', 'wah', 'manual']);
export const WAH_HZ = 1;
export const SPEED_RANGE = Object.freeze([0.5, 2]);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** @param {number} unitsPerMetre */
export const handScale = geometryWidth => geometryWidth / HAND_ASSET_WIDTH;

/**
 * Fetch (or decode from base64) and parse the hand asset. The single-file build embeds the asset
 * as base64, because a file:// page cannot fetch; the dev server serves ./assets/ instead.
 * @param {{base64?: string, url?: URL|string, signal?: AbortSignal}} [source]
 */
export async function loadHandAsset({ base64, url, signal } = {}) {
  let bytes;
  if (base64) {
    const text = atob(base64.replace(/\s+/g, ''));
    bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) bytes[i] = text.charCodeAt(i);
  } else {
    const response = await fetch(url ?? new URL('./assets/harmonica-hands-light.glb', import.meta.url), { signal });
    if (!response.ok) throw new Error('손 모델 파일을 불러올 수 없습니다.');
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  return parseHandAsset(bytes);
}

// ---------------------------------------------------------------------------------------------
// GLB → asset
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {object} HandMesh
 * @property {string} name  @property {'L'|'R'} side  @property {number} skin
 * @property {Float32Array} positions @property {Float32Array} normals @property {Float32Array} tangents
 * @property {Float32Array} uvs @property {Uint8Array|Uint16Array} joints @property {Float32Array} weights
 * @property {Uint16Array} indices @property {number} count vertex count
 */

/**
 * Parse the hand GLB into plain arrays.
 * @param {ArrayBuffer | ArrayBufferView} source
 */
export function parseHandAsset(source) {
  const gltf = parseGlb(source);
  const { json } = gltf;
  check(Array.isArray(json.nodes) && Array.isArray(json.skins) && Array.isArray(json.meshes), '장면 구성');

  const nodes = json.nodes.map((node, index) => {
    check(!node.matrix, `노드 ${index} 행렬 변환`);
    return {
      index, name: node.name ?? `node-${index}`, parent: -1, children: node.children ?? [],
      translation: node.translation ?? [0, 0, 0], rotation: node.rotation ?? [0, 0, 0, 1],
      scale: node.scale ?? [1, 1, 1], mesh: node.mesh, skin: node.skin,
    };
  });
  for (const node of nodes) {
    for (const child of node.children) {
      check(nodes[child] && nodes[child].parent < 0, `노드 ${child} 부모`);
      nodes[child].parent = node.index;
    }
  }
  const order = [];
  const visit = index => { order.push(index); nodes[index].children.forEach(visit); };
  nodes.filter(node => node.parent < 0).forEach(node => visit(node.index));
  check(order.length === nodes.length, '노드 순환');

  const skins = json.skins.map((skin, index) => {
    const inverseBind = readAccessor(gltf, skin.inverseBindMatrices);
    check(skin.joints.length > 0 && skin.joints.length <= MAX_JOINTS &&
      inverseBind.width === 16 && inverseBind.count === skin.joints.length, `스킨 ${index}`);
    check(skin.joints.every(joint => nodes[joint]), `스킨 ${index} 관절`);
    return { name: skin.name ?? `skin-${index}`, joints: [...skin.joints], inverseBind: inverseBind.array };
  });

  const meshes = [];
  let materialIndex;
  for (const node of nodes) {
    if (node.mesh === undefined) continue;
    check(node.skin !== undefined && skins[node.skin], `메시 ${node.name} 스킨`);
    check(node.translation.every(v => v === 0) && node.rotation.slice(0, 3).every(v => v === 0) &&
      node.rotation[3] === 1 && node.scale.every(v => v === 1), `메시 ${node.name} 변환`);
    const primitives = json.meshes[node.mesh]?.primitives;
    check(primitives?.length === 1 && (primitives[0].mode ?? 4) === 4, `메시 ${node.name} 프리미티브`);
    const primitive = primitives[0];
    const attribute = (name, width, optional = false) => {
      const index = primitive.attributes[name];
      check(optional || index !== undefined, `${node.name} ${name}`);
      if (index === undefined) return null;
      const data = readAccessor(gltf, index);
      check(data.width === width, `${node.name} ${name} 차원`);
      return data;
    };
    const position = attribute('POSITION', 3);
    const count = position.count;
    const normal = attribute('NORMAL', 3);
    const uv = attribute('TEXCOORD_0', 2);
    const tangent = attribute('TANGENT', 4);
    const joints = attribute('JOINTS_0', 4);
    const weights = attribute('WEIGHTS_0', 4);
    const indices = readAccessor(gltf, primitive.indices);
    check([normal, uv, tangent, joints, weights].every(data => data.count === count), `${node.name} 정점 수`);
    check(indices.array instanceof Uint16Array && indices.array.length % 3 === 0, `${node.name} 인덱스`);
    check(indices.array.every(i => i < count), `${node.name} 인덱스 범위`);
    check(joints.array.every(j => j < skins[node.skin].joints.length), `${node.name} 관절 번호`);
    materialIndex ??= primitive.material;
    check(primitive.material === materialIndex, '메시가 같은 재질을 쓰지 않음');
    const side = /_([LR])$/.exec(node.name)?.[1];
    check(side, `메시 ${node.name} 좌우`);
    meshes.push({
      name: node.name, side, skin: node.skin, count,
      positions: position.array, normals: normal.array, uvs: uv.array, tangents: tangent.array,
      joints: joints.array, weights: weights.array, indices: indices.array,
    });
  }
  check(meshes.length > 0, '손 메시');

  const material = json.materials?.[materialIndex];
  const textureSource = ref => json.textures?.[ref?.index]?.source;
  const sources = {
    base: textureSource(material?.pbrMetallicRoughness?.baseColorTexture),
    normal: textureSource(material?.normalTexture),
    orm: textureSource(material?.pbrMetallicRoughness?.metallicRoughnessTexture),
  };
  check(Object.values(sources).every(Number.isInteger), '재질 텍스처');
  const images = Object.fromEntries(Object.entries(sources).map(([key, index]) => [key, readImage(gltf, index)]));

  const clips = new Map();
  for (const animation of json.animations ?? []) {
    const tracks = [];
    for (const channel of animation.channels) {
      const { node, path } = channel.target;
      if (!['translation', 'rotation', 'scale'].includes(path)) continue;
      check(nodes[node], `애니메이션 노드 ${node}`);
      const sampler = animation.samplers[channel.sampler];
      const interpolation = sampler.interpolation ?? 'LINEAR';
      check(interpolation === 'LINEAR' || interpolation === 'STEP', `보간 ${interpolation}`);
      const times = readAccessor(gltf, sampler.input).array;
      const values = readAccessor(gltf, sampler.output);
      check(times.length > 0 && values.count === times.length && values.width === (path === 'rotation' ? 4 : 3), `${animation.name} 트랙`);
      tracks.push({ node, path, times, values: values.array, step: interpolation === 'STEP' });
    }
    const duration = tracks.reduce((end, track) => Math.max(end, track.times[track.times.length - 1]), 0);
    clips.set(animation.name, { name: animation.name, duration, tracks });
  }
  return { nodes, order, skins, meshes, images, clips };
}

// ---------------------------------------------------------------------------------------------
// Rig evaluation
// ---------------------------------------------------------------------------------------------

class Pose {
  constructor(count) {
    this.translation = new Float32Array(count * 3);
    this.rotation = new Float32Array(count * 4);
    this.scale = new Float32Array(count * 3);
  }

  copy(other) {
    this.translation.set(other.translation);
    this.rotation.set(other.rotation);
    this.scale.set(other.scale);
  }
}

function slerp(out, o, a, ao, b, bo, t) {
  let [bx, by, bz, bw] = [b[bo], b[bo + 1], b[bo + 2], b[bo + 3]];
  const [ax, ay, az, aw] = [a[ao], a[ao + 1], a[ao + 2], a[ao + 3]];
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let k0 = 1 - t;
  let k1 = t;
  if (1 - cos > 1e-6) {
    const angle = Math.acos(cos);
    const sin = Math.sin(angle);
    k0 = Math.sin((1 - t) * angle) / sin;
    k1 = Math.sin(t * angle) / sin;
  }
  const x = k0 * ax + k1 * bx;
  const y = k0 * ay + k1 * by;
  const z = k0 * az + k1 * bz;
  const w = k0 * aw + k1 * bw;
  const norm = Math.hypot(x, y, z, w) || 1;
  out[o] = x / norm; out[o + 1] = y / norm; out[o + 2] = z / norm; out[o + 3] = w / norm;
}

function lerp3(out, o, a, ao, b, bo, t) {
  for (let i = 0; i < 3; i += 1) out[o + i] = a[ao + i] + (b[bo + i] - a[ao + i]) * t;
}

function compose(out, o, t, ti, q, qi, s, si) {
  const [x, y, z, w] = [q[qi], q[qi + 1], q[qi + 2], q[qi + 3]];
  const [x2, y2, z2] = [x + x, y + y, z + z];
  const [xx, xy, xz, yy, yz, zz] = [x * x2, x * y2, x * z2, y * y2, y * z2, z * z2];
  const [wx, wy, wz] = [w * x2, w * y2, w * z2];
  const [sx, sy, sz] = [s[si], s[si + 1], s[si + 2]];
  out[o] = (1 - (yy + zz)) * sx; out[o + 1] = (xy + wz) * sx; out[o + 2] = (xz - wy) * sx; out[o + 3] = 0;
  out[o + 4] = (xy - wz) * sy; out[o + 5] = (1 - (xx + zz)) * sy; out[o + 6] = (yz + wx) * sy; out[o + 7] = 0;
  out[o + 8] = (xz + wy) * sz; out[o + 9] = (yz - wx) * sz; out[o + 10] = (1 - (xx + yy)) * sz; out[o + 11] = 0;
  out[o + 12] = t[ti]; out[o + 13] = t[ti + 1]; out[o + 14] = t[ti + 2]; out[o + 15] = 1;
}

/** out = a * b for column-major 4x4 matrices stored at offsets. */
function multiply(out, o, a, ao, b, bo) {
  for (let col = 0; col < 4; col += 1) {
    const [b0, b1, b2, b3] = [b[bo + col * 4], b[bo + col * 4 + 1], b[bo + col * 4 + 2], b[bo + col * 4 + 3]];
    for (let row = 0; row < 4; row += 1) {
      out[o + col * 4 + row] = a[ao + row] * b0 + a[ao + 4 + row] * b1 + a[ao + 8 + row] * b2 + a[ao + 12 + row] * b3;
    }
  }
}

export class HandRig {
  /** @param {ReturnType<typeof parseHandAsset>} asset */
  constructor(asset) {
    this.asset = asset;
    const count = asset.nodes.length;
    this.rest = new Pose(count);
    asset.nodes.forEach((node, i) => {
      this.rest.translation.set(node.translation, i * 3);
      this.rest.rotation.set(node.rotation, i * 4);
      this.rest.scale.set(node.scale, i * 3);
    });
    this.pose = new Pose(count);
    this.pose.copy(this.rest);
    this.scratch = [new Pose(count), new Pose(count)];
    this.world = new Float32Array(count * 16);
    this.tmp = new Float32Array(16);
    this.joint = new Float32Array(16);
    this.hasWah = asset.clips.has(CLIP.wah);
    this.hasStatic = asset.clips.has(CLIP.closed) && asset.clips.has(CLIP.open);
    check(this.hasWah || this.hasStatic, '컵 동작 클립');
    this.setOpenness(0);
  }

  /** Write one clip's value at `time` into `pose` (nodes the clip does not animate keep their rest value). */
  sample(name, time, pose = this.pose) {
    const clip = this.asset.clips.get(name);
    check(clip, `클립 ${name}`);
    pose.copy(this.rest);
    const t = clamp(time, 0, clip.duration);
    for (const track of clip.tracks) {
      const { times, values, step } = track;
      const last = times.length - 1;
      let hi = 0;
      if (t >= times[last]) hi = last;
      else {
        let lo = 0;
        hi = last;
        while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= t) lo = mid; else hi = mid; }
        hi = times[hi] <= t ? hi : lo + 1;
      }
      const from = Math.max(0, hi - 1);
      const span = times[hi] - times[from];
      const alpha = step || span <= 0 || hi === from ? 0 : clamp((t - times[from]) / span, 0, 1);
      const sourceIndex = hi === from ? hi : (t >= times[hi] ? hi : from);
      const width = track.path === 'rotation' ? 4 : 3;
      const target = track.path === 'rotation' ? pose.rotation : track.path === 'scale' ? pose.scale : pose.translation;
      if (step || hi === from || alpha === 0) {
        const index = step ? (t >= times[hi] ? hi : from) : sourceIndex;
        for (let k = 0; k < width; k += 1) target[track.node * width + k] = values[index * width + k];
      } else if (track.path === 'rotation') {
        slerp(target, track.node * 4, values, from * 4, values, hi * 4, alpha);
      } else {
        lerp3(target, track.node * 3, values, from * 3, values, hi * 3, alpha);
      }
    }
    return pose;
  }

  /** out = lerp/slerp(a, b, t) */
  static blend(out, a, b, t) {
    const count = a.scale.length / 3;
    for (let i = 0; i < count; i += 1) {
      lerp3(out.translation, i * 3, a.translation, i * 3, b.translation, i * 3, t);
      lerp3(out.scale, i * 3, a.scale, i * 3, b.scale, i * 3, t);
      slerp(out.rotation, i * 4, a.rotation, i * 4, b.rotation, i * 4, t);
    }
    return out;
  }

  /**
   * Cup openness 0 (closed, the scene's default hold) → 1 (open). The first half of the authored
   * Wah_Loop is exactly that path, so the in-between poses are the asset's own, not a guess.
   */
  setOpenness(openness) {
    const w = clamp(Number.isFinite(openness) ? openness : 0, 0, 1);
    if (this.hasWah) {
      this.sample(CLIP.wah, w * this.asset.clips.get(CLIP.wah).duration / 2);
    } else {
      const [a, b] = this.scratch;
      this.sample(CLIP.closed, 0, a);
      this.sample(CLIP.open, 0, b);
      HandRig.blend(this.pose, a, b, w);
    }
    this.update();
    return w;
  }

  /** World matrices for every node from the current pose. */
  update() {
    const { asset, pose, world, tmp } = this;
    for (const index of asset.order) {
      const parent = asset.nodes[index].parent;
      if (parent < 0) {
        compose(world, index * 16, pose.translation, index * 3, pose.rotation, index * 4, pose.scale, index * 3);
      } else {
        compose(tmp, 0, pose.translation, index * 3, pose.rotation, index * 4, pose.scale, index * 3);
        multiply(world, index * 16, world, parent * 16, tmp, 0);
      }
    }
  }

  /**
   * Joint matrices (uniform scale baked in) for one skin: S · world(joint) · inverseBind.
   * @param {number} skinIndex @param {number} scale @param {Float32Array} out length >= joints*16
   */
  skinMatrices(skinIndex, scale, out) {
    const skin = this.asset.skins[skinIndex];
    skin.joints.forEach((node, j) => {
      multiply(out, j * 16, this.world, node * 16, skin.inverseBind, j * 16);
      for (let col = 0; col < 4; col += 1) for (let row = 0; row < 3; row += 1) out[j * 16 + col * 4 + row] *= scale;
    });
    return out;
  }

  /**
   * The same joint matrices as 3 x vec4 rows per joint (affine; the last row is always 0 0 0 1),
   * which is what the vertex shader reads: 78 uniform vectors instead of 104.
   * @param {number} skinIndex @param {number} scale @param {Float32Array} [out] length >= joints*12
   */
  skinRows(skinIndex, scale, out = new Float32Array(MAX_JOINTS * 12)) {
    const skin = this.asset.skins[skinIndex];
    const m = this.joint;
    skin.joints.forEach((node, j) => {
      multiply(m, 0, this.world, node * 16, skin.inverseBind, j * 16);
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 4; col += 1) out[j * 12 + row * 4 + col] = m[col * 4 + row] * scale;
      }
    });
    return out;
  }

  /** CPU linear-blend skinning of one mesh with the current pose (tests, bounds, debugging). */
  skinVertices(meshIndex, scale = 1, out = new Float32Array(this.asset.meshes[meshIndex].count * 3)) {
    const mesh = this.asset.meshes[meshIndex];
    const bones = this.skinMatrices(mesh.skin, scale, new Float32Array(MAX_JOINTS * 16));
    for (let v = 0; v < mesh.count; v += 1) {
      const [x, y, z] = [mesh.positions[v * 3], mesh.positions[v * 3 + 1], mesh.positions[v * 3 + 2]];
      let [px, py, pz] = [0, 0, 0];
      for (let k = 0; k < 4; k += 1) {
        const weight = mesh.weights[v * 4 + k];
        if (!weight) continue;
        const o = mesh.joints[v * 4 + k] * 16;
        px += weight * (bones[o] * x + bones[o + 4] * y + bones[o + 8] * z + bones[o + 12]);
        py += weight * (bones[o + 1] * x + bones[o + 5] * y + bones[o + 9] * z + bones[o + 13]);
        pz += weight * (bones[o + 2] * x + bones[o + 6] * y + bones[o + 10] * z + bones[o + 14]);
      }
      out[v * 3] = px; out[v * 3 + 1] = py; out[v * 3 + 2] = pz;
    }
    return out;
  }

  /**
   * Box (in `scale` units) around both hands for camera framing, over the whole cup motion.
   * Vertices that belong mostly to the forearm or the wrist are left out: the arms run off-screen,
   * and counting them would push the camera away from the hands and the instrument.
   */
  framingBounds(scale = 1, samples = [0, 0.25, 0.5, 0.75, 1]) {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const saved = new Pose(this.asset.nodes.length);
    saved.copy(this.pose);
    for (const sample of samples) {
      this.setOpenness(sample);
      this.asset.meshes.forEach((mesh, meshIndex) => {
        const points = this.skinVertices(meshIndex, scale);
        for (let v = 0; v < mesh.count; v += 1) {
          let arm = 0;
          for (let k = 0; k < 4; k += 1) if (mesh.joints[v * 4 + k] <= 1) arm += mesh.weights[v * 4 + k];
          if (arm > 0.5) continue;
          for (let axis = 0; axis < 3; axis += 1) {
            lo[axis] = Math.min(lo[axis], points[v * 3 + axis]);
            hi[axis] = Math.max(hi[axis], points[v * 3 + axis]);
          }
        }
      });
    }
    this.pose.copy(saved);
    this.update();
    return { lo, hi };
  }
}

// ---------------------------------------------------------------------------------------------
// Motion: which cup openness to show, and when
// ---------------------------------------------------------------------------------------------

/**
 * Cup motion controller. `value` is the clip-time openness 0 (closed hold) → 1 (cup open); the
 * authored clip already eases both ends, so the wah target is a plain triangle wave in this domain.
 *  hold / open   rest at the end poses       manual   follows a chosen value
 *  wah           looping open ↔ closed (one cycle per second × speed)
 * Moves are critically damped, so switching modes never snaps and never overshoots.
 */
export class HandMotion {
  constructor({ smooth = true } = {}) {
    this.smooth = smooth;
    this.mode = 'hold';
    this.manual = 0;
    this.speed = 1;
    this.phase = 0;
    this.value = 0;
    this.velocity = 0;
    this.target = 0;
  }

  /** @param {{mode?: string, manual?: number, speed?: number}} next  manual is 0..1 */
  configure({ mode = this.mode, manual = this.manual, speed = this.speed } = {}) {
    check(HAND_MOTIONS.includes(mode), '손 동작 종류');
    this.manual = clamp(Number.isFinite(manual) ? manual : 0, 0, 1);
    this.speed = clamp(Number.isFinite(speed) ? speed : 1, SPEED_RANGE[0], SPEED_RANGE[1]);
    if (mode === 'wah' && this.mode !== 'wah') {
      // Join the wave on its rising edge at the current opening, so nothing jumps.
      this.phase = clamp(this.value, 0, 1) / 2;
    }
    this.mode = mode;
    this.target = this.#targetFor(mode);
    if (!this.smooth && mode !== 'wah') { this.value = this.target; this.velocity = 0; }
  }

  #targetFor(mode) {
    if (mode === 'open') return 1;
    if (mode === 'manual') return this.manual;
    if (mode === 'wah') return 1 - Math.abs(2 * this.phase - 1);
    return 0;
  }

  /** Advance by `dt` seconds. Returns true while anything is still moving. */
  update(dt) {
    const step = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
    if (this.mode === 'wah') this.phase = (this.phase + step * WAH_HZ * this.speed) % 1;
    this.target = this.#targetFor(this.mode);
    if (!this.smooth) {
      this.value = this.target;
      this.velocity = 0;
    } else if (step > 0) {
      // Critically damped spring, solved exactly so any frame time is stable.
      const omega = this.mode === 'wah' ? 40 : 11;
      const offset = this.value - this.target;
      const carry = this.velocity + omega * offset;
      const decay = Math.exp(-omega * step);
      this.value = this.target + (offset + carry * step) * decay;
      this.velocity = (carry - omega * (offset + carry * step)) * decay;
      if (this.mode !== 'wah' && Math.abs(this.value - this.target) < 5e-4 && Math.abs(this.velocity) < 5e-3) {
        this.value = this.target;
        this.velocity = 0;
      }
    }
    this.value = clamp(this.value, 0, 1);
    return this.active;
  }

  get active() {
    return this.mode === 'wah' || Math.abs(this.value - this.target) > 1e-6 || Math.abs(this.velocity) > 1e-6;
  }
}

// ---------------------------------------------------------------------------------------------
// Sleeves: a cloth cuff over each forearm stub. The asset's own renders use one; it is not in the GLB.
// ---------------------------------------------------------------------------------------------

/** Metres, in the forearm bone's frame: +Y runs elbow → wrist, +Z is the back of the hand. */
export const SLEEVE = Object.freeze({ y0: -0.13, y1: 0.03, rx: 0.0365, rz: 0.027, rings: 12, segments: 40 });
const flare = t => 1 + 0.06 * (1 - t) + 0.05 * Math.max(0, (t - 0.85) / 0.15);
const flareSlope = t => -0.06 + (t > 0.85 ? 0.05 / 0.15 : 0);

/** Rigid inverse of a column-major 4x4 that holds a rotation and a translation only. */
function invertRigid(m) {
  const out = new Float32Array(16);
  for (let row = 0; row < 3; row += 1) for (let col = 0; col < 3; col += 1) out[col * 4 + row] = m[row * 4 + col];
  for (let row = 0; row < 3; row += 1) out[12 + row] = -(out[row] * m[12] + out[4 + row] * m[13] + out[8 + row] * m[14]);
  out[15] = 1;
  return out;
}

/**
 * Elliptical tube, closed at the elbow end and open at the wrist, in the pose the mesh was baked in.
 * It is bound 100 % to the forearm joint, so it follows the forearm through every clip.
 */
function buildSleeve(asset, skinIndex) {
  const { y0, y1, rx, rz, rings, segments } = SLEEVE;
  const bind = invertRigid(asset.skins[skinIndex].inverseBind); // joint 0 of each skin is the forearm
  const point = (x, y, z) => [0, 1, 2].map(r => bind[r] * x + bind[4 + r] * y + bind[8 + r] * z + bind[12 + r]);
  const vector = (x, y, z) => {
    const v = [0, 1, 2].map(r => bind[r] * x + bind[4 + r] * y + bind[8 + r] * z);
    const length = Math.hypot(...v) || 1;
    return v.map(n => n / length);
  };
  const count = (rings + 1) * segments + segments + 1;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const tangents = new Float32Array(count * 4);
  const uvs = new Float32Array(count * 2);
  const weights = new Float32Array(count * 4);
  const joints = new Uint8Array(count * 4);
  const put = (index, p, n) => {
    positions.set(point(...p), index * 3);
    normals.set(vector(...n), index * 3);
    tangents.set([...vector(1, 0, 0), 1], index * 4);
    weights[index * 4] = 1;
  };
  for (let j = 0; j <= rings; j += 1) {
    const t = j / rings;
    const y = y0 + (y1 - y0) * t;
    const f = flare(t);
    const slope = flareSlope(t) / (y1 - y0);
    for (let i = 0; i < segments; i += 1) {
      const a = (Math.PI * 2 * i) / segments;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      put(j * segments + i, [rx * f * c, y, rz * f * s], [c / (rx * f), -slope / f, s / (rz * f)]);
    }
  }
  const cap = (rings + 1) * segments;
  for (let i = 0; i < segments; i += 1) {
    const a = (Math.PI * 2 * i) / segments;
    const f = flare(0);
    put(cap + i, [rx * f * Math.cos(a), y0, rz * f * Math.sin(a)], [0, -1, 0]);
  }
  put(count - 1, [0, y0, 0], [0, -1, 0]);

  const indices = new Uint16Array((rings * segments * 2 + segments) * 3);
  let k = 0;
  for (let j = 0; j < rings; j += 1) {
    for (let i = 0; i < segments; i += 1) {
      const a = j * segments + i;
      const b = j * segments + ((i + 1) % segments);
      const c = (j + 1) * segments + ((i + 1) % segments);
      const d = (j + 1) * segments + i;
      indices.set([a, c, b, a, d, c], k);
      k += 6;
    }
  }
  for (let i = 0; i < segments; i += 1) {
    indices.set([count - 1, cap + i, cap + ((i + 1) % segments)], k);
    k += 3;
  }
  const side = asset.meshes.find(mesh => mesh.skin === skinIndex)?.side ?? 'L';
  return { name: `Sleeve_${side}`, side, skin: skinIndex, count, positions, normals, tangents, uvs, joints, weights, indices, sleeve: true };
}

// ---------------------------------------------------------------------------------------------
// Everything the viewer needs on the CPU side
// ---------------------------------------------------------------------------------------------

export class HandScene {
  /** @param {ReturnType<typeof parseHandAsset>} asset */
  constructor(asset, { smooth = true } = {}) {
    this.asset = asset;
    this.rig = new HandRig(asset);
    this.motion = new HandMotion({ smooth });
    this.sleeves = asset.skins.map((_, skin) => buildSleeve(asset, skin));
    /** Box around both hands (metres), over the whole cup range; the forearm stubs are left out. */
    this.bounds = this.rig.framingBounds(1);
    this.rows = asset.skins.map(() => new Float32Array(MAX_JOINTS * 12));
    this.applied = 0;
    this.rig.setOpenness(0);
  }

  get openness() {
    return this.applied;
  }

  configure(options) {
    this.motion.configure(options);
  }

  /** Advance the motion by `dt` seconds and pose the rig. Returns true while it is still moving. */
  update(dt) {
    const active = this.motion.update(dt);
    if (this.motion.value !== this.applied) {
      this.applied = this.motion.value;
      this.rig.setOpenness(this.applied);
    }
    return active;
  }

  /** Bounds in scene units: [lo, hi] */
  sceneBounds(scale) {
    return [this.bounds.lo.map(n => n * scale), this.bounds.hi.map(n => n * scale)];
  }

  /** Bone rows (3 x vec4 per joint) for one skin at the current pose, scaled to scene units. */
  boneRows(skin, scale) {
    return this.rig.skinRows(skin, scale, this.rows[skin]);
  }
}
