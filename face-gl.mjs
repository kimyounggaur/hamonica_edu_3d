// GPU side of the player's head for the raw WebGL1 viewer: skin, hair, eyes and lashes, the outline that takes their
// place when the face is made see-through, and the lips, which stay. The points come from face.mjs.
// The CPU side survives a lost context, so the GPU objects can always be made again from it.
import { BALLS, OPENING, RED, headMatrix, lashPicture } from './face.mjs';

const PRECISION = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif`;

/** Everything is placed by one matrix. Scene units; vMouth counts in millimetres from the hole. */
const PLACE = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform mat4 uView;
uniform mat4 uProjection;
uniform mat4 uPlace;
varying vec3 vPosition;
varying vec3 vNormal;`;

const SKIN_VERTEX = `${PLACE}
attribute vec2 aUv;
attribute vec4 aTone;
uniform vec4 uBall[${BALLS}];
varying vec2 vUv;
varying vec3 vLight; // open to soft light, open to the main lamp, still there (the shoulders fade out)
void main() {
  vPosition = (uPlace * vec4(aPosition, 1.0)).xyz;
  vNormal = normalize((uPlace * vec4(aNormal, 0.0)).xyz);
  vUv = aUv;
  float open = 1.0;
  for (int i = 0; i < ${BALLS}; i++) { // what the hands take away; the same rule shades the hands themselves
    vec3 way = uBall[i].xyz - vPosition;
    float r = uBall[i].w, l = length(way) + 0.0001;
    float h = r / max(l, max(r * 1.04, 0.0001));
    if (l < 6.0 * r) open *= 1.0 - min(clamp(dot(vNormal, way) / l * 0.72 + 0.28, 0.0, 1.0) * h * h, 0.9);
  }
  float low = dot(aPosition, vec3(0.0, -0.9219, -0.3872)) + 0.9 * max(0.0, abs(aPosition.x) - 64.0);
  vLight = vec3(aTone.x * open, aTone.y, 1.0 - smoothstep(118.0, 152.0, low));
  gl_Position = uProjection * uView * vec4(vPosition, 1.0);
}`;

// Display-space shading with the lamps of the instrument and the hands, so that all three sit in one picture.
const SKIN_FRAGMENT = `${PRECISION}
uniform sampler2D uColor; // skin, or the hair picture for the loose pieces of hair
uniform sampler2D uKindMap; // how rough, how much hair
uniform sampler2D uDetail; // pores
uniform vec3 uEye;
uniform float uOpacity;
uniform float uHair;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUv;
varying vec3 vLight;
void main() {
  float opacity = uOpacity * vLight.z;
  if (opacity < 0.004) discard;
  if (!gl_FrontFacing && uHair < 0.5) { gl_FragColor = vec4(0.10, 0.035, 0.035, opacity); return; } // into the open mouth
  vec3 ng = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 v = normalize(uEye - vPosition);
  vec3 key = normalize(vec3(-0.48, 0.75, -0.65));
  vec3 fill = normalize(vec3(0.52, 0.37, 0.72));
  vec3 albedo = texture2D(uColor, vUv).rgb * vec3(0.99, 1.03, 1.075); // the tone of the hands
  vec2 kind = mix(texture2D(uKindMap, vUv).rg, vec2(0.6, 1.0), uHair);
  // Open skin counts as fully lit, and a shadow of the lamp stays soft: the hands beside the face throw none of their own.
  float ao = mix(0.16, 1.0, clamp(vLight.x / 0.90, 0.0, 1.0)), lamp = mix(0.42, 1.0, clamp(vLight.y, 0.0, 1.0)), hair = kind.y;
  vec3 n = ng, along = vec3(0.0);
#ifdef DETAIL
  vec3 px = dFdx(vPosition), py = dFdy(vPosition);
  vec2 ux = dFdx(vUv), uy = dFdy(vUv);
  vec3 a = cross(py, ng), b = cross(ng, px);
  vec3 t = a * ux.x + b * uy.x, s = a * ux.y + b * uy.y;
  float size = inversesqrt(max(max(dot(t, t), dot(s, s)), 1e-20));
  vec3 m = texture2D(uDetail, vUv * vec2(42.0, 50.0)).xyz * 2.0 - 1.0;
  float amount = 1.0 - hair;
  n = normalize((t * m.x + s * m.y) * size * amount + ng * max(m.z, 0.2));
  along = t * size * m.x * 0.6;
#endif
  float fillLight = max(0.0, dot(n, fill));
  float back = max(0.0, dot(n, normalize(vec3(0.55, 0.25, -0.8))));
  float edge = pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.9);
  vec3 h = normalize(key + v);

  // skin scatters light, so the colour channels turn into shade differently, and shadows keep a warm rim
  vec3 soft = normalize(mix(n, ng, 0.55));
  vec3 wrapped = vec3(
    clamp((dot(soft, key) + 0.55) / 1.55, 0.0, 1.0),
    clamp((dot(soft, key) + 0.42) / 1.42, 0.0, 1.0),
    clamp((dot(n, key) + 0.36) / 1.36, 0.0, 1.0));
  wrapped *= pow(vec3(lamp), vec3(0.72, 0.96, 1.0));
  vec3 aoc = pow(vec3(ao), vec3(0.75, 0.98, 1.08));
  float gloss = 1.0 - kind.x;
  float spec = pow(max(0.0, dot(n, h)), mix(12.0, 58.0, gloss));
  vec3 skin = albedo * (0.44 + 0.56 * wrapped + 0.24 * fillLight + 0.17 * back) * aoc;
  skin += vec3(1.0, 0.90, 0.82) * spec * gloss * 0.26 * ao * lamp;
  skin += albedo * vec3(0.17, 0.045, 0.025) * edge * (0.3 + 0.7 * fillLight) * ao;

  // hair: no light below the surface, but a band of shine across the strands
  vec3 strand = normalize(vec3(0.0, -0.33, 0.94) - ng * dot(vec3(0.0, -0.33, 0.94), ng) + along);
  float across = 1.0 - pow(dot(strand, h), 2.0);
  float shine = pow(max(across, 0.0), 70.0) * 0.20 + pow(max(across, 0.0), 14.0) * 0.06;
  float hairLight = clamp(dot(ng, key) * 0.85 + 0.15, 0.0, 1.0) * lamp;
  vec3 strands = albedo * (0.36 + 0.62 * hairLight + 0.22 * max(0.0, dot(ng, fill)) + 0.10 * back) * mix(0.25, 1.0, ao);
  strands += (albedo * 1.3 + 0.10) * shine * hairLight;

  gl_FragColor = vec4(mix(skin, strands, hair), opacity);
}`;

const EYE_VERTEX = `${PLACE}
uniform vec4 uGlobe; // centre and radius of the eyeball, in the head's own space
varying vec3 vOut;
void main() {
  vOut = (aPosition - uGlobe.xyz) / uGlobe.w;
  vPosition = (uPlace * vec4(aPosition, 1.0)).xyz;
  vNormal = normalize((uPlace * vec4(aNormal, 0.0)).xyz);
  gl_Position = uProjection * uView * vec4(vPosition, 1.0);
}`;

// The iris is drawn by code around the direction of the look; the lids throw a soft shade on the ball.
const EYE_FRAGMENT = `${PRECISION}
uniform vec3 uEye;
uniform vec3 uGaze;
uniform vec3 uIris;
uniform vec3 uIrisInner;
uniform vec4 uLid;
uniform float uSide;
uniform float uIrisSize;
uniform float uOpacity;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec3 vOut;
float hash(float x) { return fract(sin(x * 127.1) * 43758.5453); }
float noise(float x) { float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(hash(i), hash(i + 1.0), f); }
void main() {
  vec3 d = normalize(vOut), n = normalize(vNormal), v = normalize(uEye - vPosition);
  vec3 key = normalize(vec3(-0.48, 0.75, -0.65));
  vec3 fill = normalize(vec3(0.52, 0.37, 0.72));
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), uGaze)), up = cross(uGaze, right);
  float r = acos(clamp(dot(d, uGaze), -1.0, 1.0)) / uIrisSize;
  float turn = atan(dot(d, up), dot(d, right) + 1e-6);
  float fibre = noise(turn * 38.0) * 0.5 + noise(turn * 91.0 + 3.0) * 0.3 + noise(turn * 17.0 + 9.0) * 0.2;
  vec3 iris = mix(uIrisInner, uIris, smoothstep(0.25, 0.75, r + fibre * 0.25 - 0.1)) * (0.74 + fibre * 0.42);
  float limbus = smoothstep(0.55, 1.0, r);
  iris *= mix(1.0, 0.55, limbus * limbus);
  iris = mix(iris, vec3(0.03), smoothstep(0.335, 0.28, r));
  vec3 white = vec3(0.80, 0.765, 0.74) * mix(vec3(1.0), vec3(1.0, 0.93, 0.91), smoothstep(0.9, 2.6, r));
  vec3 albedo = mix(iris, white, smoothstep(0.93, 1.06, r));

  float across = atan(d.x * uSide, d.z), high = asin(clamp(d.y, -1.0, 1.0));
  float t = clamp((across - uLid.z) / (uLid.w - uLid.z), 0.0, 1.0), arch = 4.0 * t * (1.0 - t);
  float top = mix(-0.02, uLid.x, pow(arch, 0.6)), bottom = mix(0.02, uLid.y, pow(arch, 0.7));
  float open = smoothstep(-0.02, 0.30, top - high) * smoothstep(-0.03, 0.16, high - bottom) * smoothstep(-0.02, 0.2, t) * smoothstep(-0.02, 0.2, 1.0 - t);
  open = mix(0.42, 1.0, open);

  float wrapped = clamp((dot(n, key) + 0.45) / 1.45, 0.0, 1.0);
  vec3 color = albedo * (0.42 + 0.50 * wrapped + 0.20 * max(0.0, dot(n, fill))) * open;
  float wet = pow(max(0.0, dot(n, normalize(key + v))), 260.0) * 0.75 + pow(max(0.0, dot(n, normalize(fill + v))), 90.0) * 0.14;
  color += vec3(0.95, 0.97, 1.0) * wet * open * open;
  color += vec3(0.42, 0.50, 0.62) * pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 4.0) * 0.35 * open;
  gl_FragColor = vec4(color, uOpacity);
}`;

const PLAIN_VERTEX = `${PLACE}
attribute vec2 aUv;
attribute vec4 aTone;
uniform vec3 uHole;
uniform float uUnit;
varying vec2 vUv;
varying vec3 vLocal;
varying vec3 vMouth;
varying vec3 vMark; // open to soft light, red of the lips, millimetres outside the line where they seal
void main() {
  vPosition = (uPlace * vec4(aPosition, 1.0)).xyz;
  vNormal = (uPlace * vec4(aNormal, 0.0)).xyz;
  vLocal = vPosition - uHole;
  vMouth = vLocal / uUnit;
  vUv = aUv;
  vMark = vec3(aTone.xz, (aTone.w * 255.0 - 128.0) * 0.05);
  gl_Position = uProjection * uView * vec4(vPosition, 1.0);
}`;

/** What the plain program draws. */
const PLAIN = Object.freeze({ depth: 0, outline: 1, lips: 2, roll: 3, lash: 4 });
const PLAIN_FRAGMENT = `${PRECISION}
uniform sampler2D uColor;
uniform vec3 uEye;
uniform vec3 uTint;
uniform float uKind;
uniform float uOpacity;
uniform float uHeadDepth;
uniform float uSeal;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUv;
varying vec3 vLocal;
varying vec3 vMouth;
varying vec3 vMark;
void main() {
  if (uKind > 3.5) {
    float hair = texture2D(uColor, vUv).r * uOpacity;
    if (hair < 0.02) discard;
    gl_FragColor = vec4(uTint, hair);
    return;
  }
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  vec3 v = normalize(uEye - vPosition);
  if (uKind > 1.5) {
    vec3 key = normalize(vec3(-0.48, 0.75, -0.65));
    vec3 fill = normalize(vec3(0.52, 0.37, 0.72));
    float fillLight = max(0.0, dot(n, fill));
    if (uKind > 2.5) { // the inner side of the lips is see-through: the holes that it covers stay visible
      float turned = 1.0 - clamp(abs(dot(n, v)), 0.0, 1.0);
      float rim = 1.0 - smoothstep(1.03, 1.20, length(vMouth.xy / vec2(${OPENING.map(x => x.toFixed(1)).join(', ')})));
      vec3 flesh = uTint * (0.60 + 0.26 * max(0.0, dot(n, key)) + 0.40 * fillLight);
      gl_FragColor = vec4(mix(flesh, vec3(1.0, 0.72, 0.69), 0.75 * rim), uOpacity * mix(0.60 + 0.36 * turned * turned, 0.95, rim));
      return;
    }
    vec2 round = vMouth.xy / vec2(${RED[0].toFixed(1)}, vMouth.y > 0.0 ? ${RED[1].toFixed(1)} : ${RED[2].toFixed(1)});
    float shown = smoothstep(0.44, 0.60, vMark.y) * smoothstep(uSeal - 0.18, uSeal + 0.18, vMark.z) * smoothstep(1.12, 1.03, length(round)) * uOpacity;
    if (shown < 0.02) discard;
    float wrapped = clamp((dot(n, key) + 0.38) / 1.38, 0.0, 1.0);
    vec3 color = uTint * (0.43 + 0.47 * wrapped + 0.14 * fillLight) * mix(1.0, smoothstep(0.0, 0.7, vMark.x), 0.35);
    float wet = max(0.0, dot(n, normalize(key + v)));
    color += vec3(1.0, 0.79, 0.73) * (pow(wet, 34.0) * 0.07 + pow(wet, 72.0) * 0.15);
    color += uTint * pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.9) * 0.09;
    gl_FragColor = vec4(color, shown);
    return;
  }
  // The outline shows clearly only where the surface turns away. The neck fades out below the chin, and what stands
  // between the eye and the mouth gives way: the back of the head (see headDepth in scene.mjs) and whatever the eye is
  // about to touch. The walls of the cheeks are not drawn from the inside.
  float reach = distance(uEye, vPosition);
  if (reach < 2.0 || vLocal.z > uHeadDepth) discard;
  if (uKind < 0.5) { gl_FragColor = vec4(1.0); return; }
  float shown = 0.055 + 0.66 * pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 2.2);
  shown *= smoothstep(2.0, 5.5, reach) * smoothstep(-5.23, -3.11, vLocal.y - 0.30 * max(0.0, abs(vLocal.x) - 3.61));
  shown *= 1.0 - smoothstep(uHeadDepth - 3.0, uHeadDepth, vLocal.z);
  if (!gl_FrontFacing) shown *= 1.0 - smoothstep(0.6, 3.6, vLocal.z);
  float red = smoothstep(0.15, 0.5, vMark.y); // the lips have a colour of their own, and inside them lies the roll
  shown *= 1.0 - (gl_FrontFacing ? red : red * (1.0 - smoothstep(0.0, 2.0, vMark.z)));
  gl_FragColor = vec4(uTint, uOpacity * shown);
}`;

const SHARED = ['uView', 'uProjection', 'uPlace', 'uEye', 'uOpacity'];
const PROGRAMS = {
  skin: { vertex: SKIN_VERTEX, fragment: SKIN_FRAGMENT, attributes: ['aPosition', 'aNormal', 'aUv', 'aTone'], uniforms: [...SHARED, 'uBall', 'uColor', 'uKindMap', 'uDetail', 'uHair'] },
  eye: { vertex: EYE_VERTEX, fragment: EYE_FRAGMENT, attributes: ['aPosition', 'aNormal'], uniforms: [...SHARED, 'uGlobe', 'uGaze', 'uIris', 'uIrisInner', 'uLid', 'uSide', 'uIrisSize'] },
  plain: { vertex: PLAIN_VERTEX, fragment: PLAIN_FRAGMENT, attributes: ['aPosition', 'aNormal', 'aUv', 'aTone'], uniforms: [...SHARED, 'uHole', 'uUnit', 'uKind', 'uTint', 'uHeadDepth', 'uSeal', 'uColor'] },
};

/** Degrees that the look goes down, and millimetres from the middle of the iris to its rim. */
const LOOK_DOWN = 18;
const IRIS = 5.9;
const TINT = Object.freeze({
  outline: [0.66, 0.76, 0.94], lips: [0.741, 0.455, 0.431], roll: [0.898, 0.561, 0.549], lash: [0.105, 0.085, 0.08],
});
const display = color => color.map(x => x ** (1 / 2.2));

function makeProgram(gl, { vertex, fragment, attributes, uniforms }, prefix = '') {
  const shaders = [];
  let program;
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, prefix + fragment]]) {
      const shader = gl.createShader(type);
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || '얼굴 셰이더 초기화 실패');
    }
    program = gl.createProgram();
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || '얼굴 프로그램 연결 실패');
    return {
      program,
      attributes: Object.fromEntries(attributes.map(name => [name, gl.getAttribLocation(program, name)])),
      uniforms: Object.fromEntries(uniforms.map(name => [name, gl.getUniformLocation(program, name)])),
    };
  } catch (error) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

/**
 * Decode the pictures once. The bitmaps are plain memory, so they can be uploaded again after a lost WebGL context.
 * @param {{images: Record<'skin'|'kind'|'detail'|'hair', {mime:string, bytes:Uint8Array}>}} asset
 */
export async function decodeFaceTextures({ images }) {
  const names = ['skin', 'kind', 'detail', 'hair'];
  const bitmaps = await Promise.all(names.map(name => createImageBitmap(new Blob([images[name].bytes], { type: images[name].mime }),
    { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })));
  return Object.fromEntries(names.map((name, i) => [name, bitmaps[i]]));
}

/** An eyeball: a plain ball around the centre, fine enough to lie close under the lids. */
function globe({ centre, radius }, around = 40, high = 28) {
  const positions = [], normals = [], indices = [];
  for (let j = 0; j <= high; j += 1) {
    for (let i = 0; i <= around; i += 1) {
      const a = i / around * 2 * Math.PI, b = (j / high - 0.5) * Math.PI;
      const n = [Math.cos(b) * Math.sin(a), Math.sin(b), Math.cos(b) * Math.cos(a)];
      normals.push(...n);
      positions.push(...n.map((x, k) => centre[k] + x * radius));
      if (i < around && j < high) { const p = j * (around + 1) + i, q = p + around + 1; indices.push(p, p + 1, q + 1, p, q + 1, q); }
    }
  }
  return { positions: Float32Array.from(positions), normals: Float32Array.from(normals), indices: Uint16Array.from(indices) };
}

export class FaceRenderer {
  /** @param {WebGLRenderingContext} gl @param {import('./face.mjs').FaceScene} scene */
  constructor(gl, scene) {
    this.gl = gl;
    this.scene = scene;
    this.buffers = new Set();
    this.textures = {};
    this.programs = {};
    this.ready = false;
    try {
      const detail = gl.getExtension?.('OES_standard_derivatives') ? '#extension GL_OES_standard_derivatives : enable\n#define DETAIL\n' : '';
      for (const [name, source] of Object.entries(PROGRAMS)) this.programs[name] = makeProgram(gl, source, name === 'skin' ? detail : '');
      const { asset } = scene;
      const F = gl.FLOAT, U8 = gl.UNSIGNED_BYTE, U16 = gl.UNSIGNED_SHORT;
      this.head = this.mesh(asset.indices, {
        aPosition: [scene.positions, 3, F, true], aNormal: [scene.normals, 3, F, true], aUv: [asset.uvs, 2, U16], aTone: [scene.tones, 4, U8, true],
      });
      this.hair = this.mesh(asset.hair.indices, {
        aPosition: [asset.hair.positions, 3, F], aNormal: [asset.hair.normals, 3, gl.BYTE], aUv: [asset.hair.uvs, 2, U16], aTone: [asset.hair.tones, 4, U8],
      });
      this.globes = asset.eyes.map(eye => {
        const { indices, positions, normals } = globe(eye);
        return this.mesh(indices, { aPosition: [positions, 3, F], aNormal: [normals, 3, F] });
      });
      this.lashes = scene.lashes.map(({ indices, positions, uvs }) => this.mesh(indices, { aPosition: [positions, 3, F, true], aUv: [uvs, 2, F] }));
      this.roll = this.mesh(scene.ring.indices, { aPosition: [scene.ring.positions, 3, F, true], aNormal: [scene.ring.normals, 3, F, true] });
      this.sent = { ...scene.versions, roll: scene.ring.version };
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** parts: attribute → [array, numbers per point, their type, whether it changes] */
  mesh(indices, parts) {
    const { gl } = this;
    const make = (target, data, usage) => {
      const buffer = gl.createBuffer();
      this.buffers.add(buffer);
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, usage);
      return buffer;
    };
    const attributes = Object.fromEntries(Object.entries(parts).map(([name, [data, size, type, changes]]) =>
      [name, { data, size, type, buffer: make(gl.ARRAY_BUFFER, data, changes ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW) }]));
    return { attributes, count: indices.length, index: make(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW) };
  }

  /** Upload decoded bitmaps. Until this runs the head is simply not drawn. */
  setTextures(bitmaps) {
    const { gl } = this;
    this.releaseTextures();
    const anisotropy = gl.getExtension?.('EXT_texture_filter_anisotropic');
    const limit = anisotropy ? gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    const make = (fill, repeat) => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      fill();
      gl.generateMipmap(gl.TEXTURE_2D); // every side is a power of two
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      if (anisotropy && limit > 1) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, limit));
      return texture;
    };
    for (const [name, bitmap] of Object.entries(bitmaps)) {
      this.textures[name] = make(() => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap), name === 'detail');
    }
    const { width, height, picture } = lashPicture();
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.textures.lash = make(() => gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, width, height, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, picture), true);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.ready = true;
  }

  /** Sends what has changed since the last picture. */
  refresh() {
    const { gl, scene, sent, head } = this;
    const send = ({ data, size, buffer }, [begin, end]) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER, begin * size * data.BYTES_PER_ELEMENT, data.subarray(begin * size, end * size));
    };
    const all = ({ data, size }) => [0, data.length / size];
    const { mouth, lids } = scene.asset;
    const ranges = [];
    if (sent.mouth !== scene.versions.mouth) ranges.push(mouth.range);
    if (sent.lids !== scene.versions.lids) ranges.push(lids.range);
    if (ranges.length) {
      const range = [Math.min(...ranges.map(([a]) => a)), Math.max(...ranges.map(([, b]) => b))];
      for (const name of ['aPosition', 'aNormal']) send(head.attributes[name], range);
      for (const { attributes: { aPosition } } of this.lashes) send(aPosition, all(aPosition));
    }
    if (sent.tones !== scene.versions.tones) send(head.attributes.aTone, all(head.attributes.aTone));
    if (sent.roll !== scene.ring.version) for (const part of Object.values(this.roll.attributes)) send(part, all(part));
    this.sent = { ...scene.versions, roll: scene.ring.version };
  }

  /**
   * @param {{view:ArrayLike<number>, projection:ArrayLike<number>, eye:ArrayLike<number>, hole:number[], unit:number, headDepth:number,
   *   look:{solid:number, outline:number, lips:number}, balls:Float32Array}} frame
   *   hole: where the lips are, in scene units; unit: scene units per millimetre; balls: from nearestBalls(), in scene units
   */
  draw({ view, projection, eye, hole, unit, headDepth, look, balls }) {
    if (!this.ready) return false;
    const { gl, scene, textures } = this;
    this.refresh();
    const place = headMatrix(scene.asset.head, unit, hole);
    const { solid, outline, lips } = look;
    const begin = (name, opacity, matrix = place) => {
      const { program, uniforms } = this.programs[name];
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms.uView, false, view);
      gl.uniformMatrix4fv(uniforms.uProjection, false, projection);
      gl.uniformMatrix4fv(uniforms.uPlace, false, matrix);
      gl.uniform3fv(uniforms.uEye, eye);
      gl.uniform1f(uniforms.uOpacity, opacity);
      return uniforms;
    };
    const texture = (unitNumber, location, name) => {
      gl.activeTexture(gl.TEXTURE0 + unitNumber);
      gl.bindTexture(gl.TEXTURE_2D, textures[name]);
      gl.uniform1i(location, unitNumber);
    };
    const plain = (kind, opacity, tint, matrix) => {
      const uniforms = begin('plain', opacity, matrix);
      gl.uniform3fv(uniforms.uHole, hole);
      gl.uniform1f(uniforms.uUnit, unit);
      gl.uniform1f(uniforms.uKind, kind);
      gl.uniform3fv(uniforms.uTint, tint);
      gl.uniform1f(uniforms.uHeadDepth, headDepth);
      gl.uniform1f(uniforms.uSeal, -6 * (1 - scene.grip)); // with the mouth shut all of the red is outside
      texture(0, uniforms.uColor, 'lash');
    };
    const both = () => gl.disable(gl.CULL_FACE), front = () => gl.enable(gl.CULL_FACE);

    /** Depth is written a little too deep, so that the same surface can be drawn again on top. */
    const behind = on => { if (on) { gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 2); } else gl.disable(gl.POLYGON_OFFSET_FILL); };
    const through = solid < 0.996;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.depthMask(true);
    if (lips > 0.004) { // first, so that they show through the outline from behind
      front(); // the inner side belongs to the roll
      behind(true);
      plain(PLAIN.lips, lips, TINT.lips);
      this.paint('plain', this.head);
      behind(false);
      both();
      const held = Math.max(0, (scene.held - 0.8) / 0.2);
      if (held > 0) {
        plain(PLAIN.roll, lips * held, TINT.roll, Float32Array.of(-unit, 0, 0, 0, 0, unit, 0, 0, 0, 0, -unit, 0, ...hole, 1));
        this.paint('plain', this.roll);
      }
    }
    if (through && (solid > 0.004 || outline > 0.004)) {
      // Only the nearest surface of the face counts, so the far ear does not show through the cheek.
      gl.disable(gl.BLEND);
      gl.colorMask(false, false, false, false);
      both();
      behind(true);
      plain(PLAIN.depth, 1, TINT.outline);
      this.paint('plain', this.head);
      if (solid > 0.004) for (const mesh of [...this.globes, this.hair]) this.paint('plain', mesh);
      behind(false);
      gl.colorMask(true, true, true, true);
      gl.enable(gl.BLEND);
    }
    gl.depthFunc(gl.LEQUAL);
    if (solid > 0.004) {
      gl.depthMask(!through);
      const eyes = begin('eye', solid);
      const down = LOOK_DOWN * Math.PI / 180;
      gl.uniform3fv(eyes.uGaze, [0, -Math.sin(down), Math.cos(down)]);
      gl.uniform3fv(eyes.uIris, display(scene.asset.head.eyes.iris));
      gl.uniform3fv(eyes.uIrisInner, display(scene.asset.head.eyes.iris2));
      front();
      this.globes.forEach((mesh, i) => {
        const { centre, radius, out } = scene.asset.eyes[i];
        gl.uniform4fv(eyes.uGlobe, [...centre, radius]);
        gl.uniform4fv(eyes.uLid, scene.lidAngles[i]);
        gl.uniform1f(eyes.uSide, out);
        gl.uniform1f(eyes.uIrisSize, IRIS / radius);
        this.paint('eye', mesh);
      });
      const skin = begin('skin', solid);
      gl.uniform4fv(skin.uBall, balls);
      texture(1, skin.uKindMap, 'kind');
      texture(2, skin.uDetail, 'detail');
      texture(0, skin.uColor, 'skin');
      gl.uniform1f(skin.uHair, 0);
      if (scene.held < 1 && scene.grip > 0) both(); // the lips open before they reach the instrument
      this.paint('skin', this.head);
      texture(0, skin.uColor, 'hair');
      gl.uniform1f(skin.uHair, 1);
      both();
      this.paint('skin', this.hair);
      gl.depthMask(false);
      plain(PLAIN.lash, solid, TINT.lash);
      for (const mesh of this.lashes) this.paint('plain', mesh);
    }
    if (outline > 0.004) {
      gl.depthMask(false);
      both();
      plain(PLAIN.outline, outline, TINT.outline);
      this.paint('plain', this.head);
    }
    gl.depthMask(true);
    gl.depthFunc(gl.LESS);
    gl.disable(gl.BLEND);
    for (let i = 2; i >= 0; i -= 1) {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return true;
  }

  paint(name, { attributes, index, count }) {
    const { gl } = this;
    const locations = Object.entries(this.programs[name].attributes).filter(([, location]) => location >= 0);
    for (const [key, location] of locations) {
      const part = attributes[key];
      if (part) {
        gl.enableVertexAttribArray(location);
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        gl.vertexAttribPointer(location, part.size, part.type, part.type !== gl.FLOAT, 0, 0);
      } else {
        gl.disableVertexAttribArray(location);
        gl.vertexAttrib4f(location, 1, 1, 1, 1);
      }
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
    for (const [, location] of locations) gl.disableVertexAttribArray(location);
  }

  releaseTextures() {
    for (const texture of Object.values(this.textures)) this.gl.deleteTexture(texture);
    this.textures = {};
    this.ready = false;
  }

  dispose() {
    const { gl } = this;
    this.releaseTextures();
    for (const buffer of this.buffers) gl.deleteBuffer(buffer);
    this.buffers.clear();
    for (const { program } of Object.values(this.programs)) gl.deleteProgram(program);
    this.programs = {};
  }
}
