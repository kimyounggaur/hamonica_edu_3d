// GPU side of the hands for the raw WebGL1 viewer: GPU skinning plus a normal-mapped skin shader.
// The CPU side (rig, clips, motion, sleeves) lives in hands.mjs and survives a lost context.
import { MAX_JOINTS } from './hands.mjs';

const SLEEVE_COLOR = [0.22, 0.28, 0.40];

// Joint matrices arrive as three vec4 rows per joint (affine), so 26 joints use 78 uniform vectors,
// comfortably inside the 128 that every WebGL1 device must offer.
const VERTEX = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec4 aTangent;
attribute vec2 aUv;
attribute vec4 aJoints;
attribute vec4 aWeights;
uniform mat4 uView;
uniform mat4 uProjection;
uniform vec3 uOffset;
uniform vec4 uBones[${MAX_JOINTS * 3}];
varying vec3 vPosition;
varying vec3 vNormal;
varying vec4 vTangent;
varying vec2 vUv;
void skin(float joint, float weight, vec4 p, vec3 n, vec3 t,
    inout vec3 position, inout vec3 normal, inout vec3 tangent) {
  if (weight <= 0.0) return;
  int base = int(joint + 0.5) * 3;
  vec4 r0 = uBones[base];
  vec4 r1 = uBones[base + 1];
  vec4 r2 = uBones[base + 2];
  position += weight * vec3(dot(r0, p), dot(r1, p), dot(r2, p));
  normal += weight * vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n));
  tangent += weight * vec3(dot(r0.xyz, t), dot(r1.xyz, t), dot(r2.xyz, t));
}
void main() {
  vec4 p = vec4(aPosition, 1.0);
  vec3 position = vec3(0.0);
  vec3 normal = vec3(0.0);
  vec3 tangent = vec3(0.0);
  skin(aJoints.x, aWeights.x, p, aNormal, aTangent.xyz, position, normal, tangent);
  skin(aJoints.y, aWeights.y, p, aNormal, aTangent.xyz, position, normal, tangent);
  skin(aJoints.z, aWeights.z, p, aNormal, aTangent.xyz, position, normal, tangent);
  skin(aJoints.w, aWeights.w, p, aNormal, aTangent.xyz, position, normal, tangent);
  vPosition = position + uOffset;
  vNormal = normalize(normal);
  vTangent = vec4(normalize(tangent), aTangent.w);
  vUv = aUv;
  gl_Position = uProjection * uView * vec4(vPosition, 1.0);
}`;

// Shading stays in display space, like the portrait, so skin and metal sit in one picture.
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uBase;
uniform sampler2D uNormalMap;
uniform sampler2D uOrm;
uniform vec3 uEye;
uniform vec3 uCloth;
uniform float uOpacity;
uniform float uSleeve;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec4 vTangent;
varying vec2 vUv;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vPosition);
  vec3 key = normalize(vec3(-0.48, 0.75, -0.65));
  vec3 fill = normalize(vec3(0.52, 0.37, 0.72));
  vec3 color;
  if (uSleeve > 0.5) {
    if (!gl_FrontFacing) n = -n;
    float wrapped = clamp((dot(n, key) + 0.38) / 1.38, 0.0, 1.0);
    float fillLight = max(0.0, dot(n, fill));
    float sheen = pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.4);
    color = uCloth * (0.40 + 0.50 * wrapped + 0.16 * fillLight) + vec3(0.30, 0.38, 0.52) * sheen * 0.20;
    if (!gl_FrontFacing) color *= 0.52;
  } else {
    vec3 t = normalize(vTangent.xyz - n * dot(n, vTangent.xyz));
    vec3 b = cross(n, t) * vTangent.w;
    vec3 m = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
    n = normalize(t * m.x + b * m.y + n * m.z);
    vec3 albedo = texture2D(uBase, vUv).rgb;
    vec3 orm = texture2D(uOrm, vUv).rgb;
    float ao = mix(1.0, orm.r, 0.6);
    float wrapped = clamp((dot(n, key) + 0.42) / 1.42, 0.0, 1.0);
    float fillLight = max(0.0, dot(n, fill));
    float edge = pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.9);
    float spec = pow(max(0.0, dot(n, normalize(key + v))), mix(64.0, 16.0, orm.g));
    color = albedo * (0.45 + 0.54 * wrapped + 0.18 * fillLight) * ao;
    color += vec3(1.0, 0.86, 0.76) * spec * (1.0 - orm.g) * 0.16 * ao;
    color += albedo * vec3(0.17, 0.045, 0.025) * edge * (0.3 + 0.7 * fillLight);
  }
  gl_FragColor = vec4(color, uOpacity);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(log || '손 셰이더 초기화 실패');
  }
  return shader;
}

function makeProgram(gl) {
  const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
  let fragment;
  let program;
  try {
    fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || '손 프로그램 연결 실패');
    }
    const attribute = name => gl.getAttribLocation(program, name);
    const uniform = name => gl.getUniformLocation(program, name);
    return {
      program,
      attributes: {
        position: attribute('aPosition'), normal: attribute('aNormal'), tangent: attribute('aTangent'),
        uv: attribute('aUv'), joints: attribute('aJoints'), weights: attribute('aWeights'),
      },
      uniforms: {
        view: uniform('uView'), projection: uniform('uProjection'), offset: uniform('uOffset'),
        bones: uniform('uBones'), base: uniform('uBase'), normalMap: uniform('uNormalMap'), orm: uniform('uOrm'),
        eye: uniform('uEye'), cloth: uniform('uCloth'), opacity: uniform('uOpacity'), sleeve: uniform('uSleeve'),
      },
    };
  } catch (error) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
  }
}

const isPowerOfTwo = n => n > 0 && (n & (n - 1)) === 0;

/**
 * Decode the three skin textures once. The bitmaps are plain memory, so they can be uploaded again
 * after a lost WebGL context without decoding the PNGs a second time.
 * @param {{images: Record<'base'|'normal'|'orm', {mime:string, bytes:Uint8Array}>}} asset
 */
export async function decodeHandTextures(asset, { signal } = {}) {
  const decode = async ({ mime, bytes }) => {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }),
      { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    if (signal?.aborted) {
      bitmap.close?.();
      throw new DOMException('aborted', 'AbortError');
    }
    return bitmap;
  };
  const [base, normal, orm] = await Promise.all([asset.images.base, asset.images.normal, asset.images.orm].map(decode));
  return { base, normal, orm };
}

export class HandRenderer {
  /** @param {WebGLRenderingContext} gl @param {HandScene} scene (see hands.mjs) */
  constructor(gl, scene) {
    this.gl = gl;
    this.scene = scene;
    this.meshes = [];
    this.textures = [];
    this.shader = null;
    this.ready = false;
    try {
      this.shader = makeProgram(gl);
      this.meshes = [...scene.asset.meshes, ...scene.sleeves].map(mesh => this.upload(mesh));
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  upload(mesh) {
    const { gl } = this;
    const make = (target, data) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    const record = {
      skin: mesh.skin, sleeve: Boolean(mesh.sleeve), count: mesh.indices.length,
      position: make(gl.ARRAY_BUFFER, mesh.positions), normal: make(gl.ARRAY_BUFFER, mesh.normals),
      tangent: make(gl.ARRAY_BUFFER, mesh.tangents), uv: make(gl.ARRAY_BUFFER, mesh.uvs),
      joints: make(gl.ARRAY_BUFFER, mesh.joints), weights: make(gl.ARRAY_BUFFER, mesh.weights),
      index: make(gl.ELEMENT_ARRAY_BUFFER, mesh.indices),
    };
    return record;
  }

  /** Upload decoded bitmaps. Until this runs the hands are simply not drawn. */
  setTextures({ base, normal, orm }) {
    const { gl } = this;
    this.releaseTextures();
    const anisotropy = gl.getExtension?.('EXT_texture_filter_anisotropic');
    const limit = anisotropy ? gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : 0;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    this.textures = [base, normal, orm].map(bitmap => {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
      const mipmapped = isPowerOfTwo(bitmap.width) && isPowerOfTwo(bitmap.height);
      if (mipmapped) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmapped ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mipmapped ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mipmapped ? gl.REPEAT : gl.CLAMP_TO_EDGE);
      if (anisotropy && limit > 1) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, limit));
      return texture;
    });
    this.ready = true;
  }

  /**
   * @param {{view:ArrayLike<number>, projection:ArrayLike<number>, eye:ArrayLike<number>,
   *   scale:number, offset:ArrayLike<number>, opacity?:number}} frame
   * @returns {boolean} whether anything was drawn
   */
  draw({ view, projection, eye, scale, offset, opacity = 1 }) {
    if (!this.ready) return false;
    const { gl, shader } = this;
    const { attributes, uniforms } = shader;
    gl.useProgram(shader.program);
    gl.uniformMatrix4fv(uniforms.view, false, view);
    gl.uniformMatrix4fv(uniforms.projection, false, projection);
    gl.uniform3fv(uniforms.eye, eye);
    gl.uniform3fv(uniforms.offset, offset);
    gl.uniform3fv(uniforms.cloth, SLEEVE_COLOR);
    gl.uniform1f(uniforms.opacity, opacity);
    [uniforms.base, uniforms.normalMap, uniforms.orm].forEach((location, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]);
      gl.uniform1i(location, unit);
    });
    const layout = [
      ['position', 3, gl.FLOAT], ['normal', 3, gl.FLOAT], ['tangent', 4, gl.FLOAT],
      ['uv', 2, gl.FLOAT], ['joints', 4, gl.UNSIGNED_BYTE], ['weights', 4, gl.FLOAT],
    ];
    for (const [name] of layout) gl.enableVertexAttribArray(attributes[name]);

    let boundSkin = -1;
    for (const mesh of this.meshes) {
      if (mesh.skin !== boundSkin) {
        gl.uniform4fv(uniforms.bones, this.scene.boneRows(mesh.skin, scale));
        boundSkin = mesh.skin;
      }
      if (mesh.sleeve) gl.disable(gl.CULL_FACE);
      else gl.enable(gl.CULL_FACE);
      gl.uniform1f(uniforms.sleeve, mesh.sleeve ? 1 : 0);
      for (const [name, size, type] of layout) {
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh[name]);
        gl.vertexAttribPointer(attributes[name], size, type, false, 0, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    }
    for (const [name] of layout) gl.disableVertexAttribArray(attributes[name]);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    return true;
  }

  releaseTextures() {
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    this.textures = [];
    this.ready = false;
  }

  dispose() {
    const { gl } = this;
    this.releaseTextures();
    for (const mesh of this.meshes) {
      for (const key of ['position', 'normal', 'tangent', 'uv', 'joints', 'weights', 'index']) gl.deleteBuffer(mesh[key]);
    }
    this.meshes = [];
    if (this.shader) gl.deleteProgram(this.shader.program);
    this.shader = null;
  }
}
