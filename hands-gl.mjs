// GPU side of the hands for the raw WebGL1 viewer: a normal-mapped skin shader over the points that hands.mjs works out.
// The CPU side survives a lost context, so the GPU objects can always be made again from it.
const SLEEVE_COLOR = [0.22, 0.28, 0.40];

const VERTEX = `
attribute vec3 aPosition;
attribute vec3 aNormal;
attribute vec4 aTangent;
attribute vec2 aUv;
attribute float aOcc;
uniform mat4 uView;
uniform mat4 uProjection;
uniform vec3 uOffset;
uniform float uScale;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec4 vTangent;
varying vec2 vUv;
varying float vOcc;
void main() {
  vPosition = aPosition * uScale + uOffset;
  vNormal = aNormal;
  vTangent = aTangent;
  vUv = aUv;
  vOcc = aOcc;
  gl_Position = uProjection * uView * vec4(vPosition, 1.0);
}`;

// Display-space shading, like the portrait and the instrument, so skin and metal sit in one picture.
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
uniform float uSleeve;
varying vec3 vPosition;
varying vec3 vNormal;
varying vec4 vTangent;
varying vec2 vUv;
varying float vOcc;
void main() {
  vec3 n = normalize(vNormal);
  vec3 v = normalize(uEye - vPosition);
  vec3 key = normalize(vec3(-0.48, 0.75, -0.65));
  vec3 fill = normalize(vec3(0.52, 0.37, 0.72));
  vec3 color;
  float opacity = 1.0;
  if (uSleeve > 0.5) { // vOcc runs from 0 at the cuff's edge to 1 near the elbow
    if (!gl_FrontFacing) {
      if (vOcc > 0.3) discard; // the inside shows only at the cuff
      n = -n;
    }
    opacity = 1.0 - smoothstep(0.45, 1.0, vOcc);
    float wrapped = clamp((dot(n, key) + 0.38) / 1.38, 0.0, 1.0);
    float fillLight = max(0.0, dot(n, fill));
    float sheen = pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.4);
    color = uCloth * (0.40 + 0.50 * wrapped + 0.16 * fillLight) + vec3(0.30, 0.38, 0.52) * sheen * 0.20;
    if (!gl_FrontFacing) color *= 0.52;
  } else {
    vec3 t = normalize(vTangent.xyz - n * dot(n, vTangent.xyz));
    vec3 b = cross(n, t) * sign(vTangent.w);
    vec3 m = texture2D(uNormalMap, vUv).xyz * 2.0 - 1.0;
    vec3 ng = n;
    n = normalize(t * m.x + b * m.y + n * max(m.z, 0.2));
    vec3 albedo = texture2D(uBase, vUv).rgb;
    vec3 orm = texture2D(uOrm, vUv).rgb;
    float ao = mix(1.0, orm.r, 0.6) * mix(1.0, vOcc, 0.8);
    vec3 soft = normalize(mix(n, ng, 0.55)); // skin scatters light, so the colour channels turn into shade differently
    vec3 wrapped = vec3(
      clamp((dot(soft, key) + 0.55) / 1.55, 0.0, 1.0),
      clamp((dot(soft, key) + 0.42) / 1.42, 0.0, 1.0),
      clamp((dot(n, key) + 0.36) / 1.36, 0.0, 1.0));
    float fillLight = max(0.0, dot(n, fill));
    float back = max(0.0, dot(n, normalize(vec3(0.55, 0.25, -0.8))));
    float edge = pow(1.0 - clamp(dot(v, n), 0.0, 1.0), 2.9);
    float spec = pow(max(0.0, dot(n, normalize(key + v))), mix(48.0, 12.0, orm.g));
    vec3 aoc = pow(vec3(ao), vec3(0.75, 0.98, 1.08)); // creases stay warm
    color = albedo * (0.42 + 0.56 * wrapped + 0.20 * fillLight + 0.10 * back) * aoc;
    color += vec3(1.0, 0.90, 0.82) * spec * (1.0 - orm.g) * 0.22 * ao;
    color += albedo * vec3(0.17, 0.045, 0.025) * edge * (0.3 + 0.7 * fillLight) * ao;
  }
  gl_FragColor = vec4(color, opacity);
}`;

/** Shader name, array of the hand, numbers per point. */
const ATTRIBUTES = [['aPosition', 'positions', 3], ['aNormal', 'normals', 3], ['aTangent', 'tangents', 4], ['aUv', 'uvs', 2], ['aOcc', 'occ', 1]];
const UNIFORMS = ['uView', 'uProjection', 'uOffset', 'uScale', 'uEye', 'uCloth', 'uSleeve', 'uBase', 'uNormalMap', 'uOrm'];

function makeProgram(gl) {
  const shaders = [];
  let program;
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      shaders.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) || '손 셰이더 초기화 실패');
    }
    program = gl.createProgram();
    for (const shader of shaders) gl.attachShader(program, shader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || '손 프로그램 연결 실패');
    return {
      program,
      attributes: Object.fromEntries(ATTRIBUTES.map(([name]) => [name, gl.getAttribLocation(program, name)])),
      uniforms: Object.fromEntries(UNIFORMS.map(name => [name, gl.getUniformLocation(program, name)])),
    };
  } catch (error) {
    if (program) gl.deleteProgram(program);
    throw error;
  } finally {
    for (const shader of shaders) gl.deleteShader(shader);
  }
}

/**
 * Decode the three skin textures once. The bitmaps are plain memory, so they can be uploaded again
 * after a lost WebGL context without decoding the pictures a second time.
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
  /** @param {WebGLRenderingContext} gl @param {import('./hands.mjs').HandScene} scene */
  constructor(gl, scene) {
    this.gl = gl;
    this.scene = scene;
    this.meshes = [];
    this.textures = [];
    this.shader = null;
    this.ready = false;
    this.version = scene.version;
    try {
      this.shader = makeProgram(gl);
      for (const hand of scene.hands) {
        this.meshes.push(this.upload(hand, ATTRIBUTES.map(([, name]) => name), hand.changes, false),
          this.upload(hand.sleeve, ['positions', 'normals', 'occ'], hand.moves ? ['positions', 'normals'] : [], true));
      }
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** One buffer per array; the ones in `changes` are sent again whenever the hands move. */
  upload(source, names, changes, sleeve) {
    const { gl } = this;
    const make = (target, data, usage) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, usage);
      return buffer;
    };
    const buffers = Object.fromEntries(names.map(name =>
      [name, make(gl.ARRAY_BUFFER, source[name], changes.includes(name) ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW)]));
    return { source, sleeve, changes, buffers, count: source.indices.length, index: make(gl.ELEMENT_ARRAY_BUFFER, source.indices, gl.STATIC_DRAW) };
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
      gl.generateMipmap(gl.TEXTURE_2D); // all three are square powers of two
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      if (anisotropy && limit > 1) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, limit));
      return texture;
    });
    this.ready = true;
  }

  /**
   * @param {{view:ArrayLike<number>, projection:ArrayLike<number>, eye:ArrayLike<number>,
   *   scale:number, offset:ArrayLike<number>}} frame scale: scene units per metre
   * @returns {boolean} whether anything was drawn
   */
  draw({ view, projection, eye, scale, offset }) {
    if (!this.ready) return false;
    const { gl, shader } = this;
    const { attributes, uniforms } = shader;
    if (this.version !== this.scene.version) {
      for (const mesh of this.meshes) {
        for (const name of mesh.changes) {
          gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers[name]);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, mesh.source[name]);
        }
      }
      this.version = this.scene.version;
    }
    gl.useProgram(shader.program);
    gl.uniformMatrix4fv(uniforms.uView, false, view);
    gl.uniformMatrix4fv(uniforms.uProjection, false, projection);
    gl.uniform3fv(uniforms.uEye, eye);
    gl.uniform3fv(uniforms.uOffset, offset);
    gl.uniform1f(uniforms.uScale, scale / 1000);
    gl.uniform3fv(uniforms.uCloth, SLEEVE_COLOR);
    [uniforms.uBase, uniforms.uNormalMap, uniforms.uOrm].forEach((location, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[unit]);
      gl.uniform1i(location, unit);
    });
    for (const mesh of this.meshes) {
      gl.uniform1f(uniforms.uSleeve, mesh.sleeve ? 1 : 0);
      // The sleeves are open at the cuff, so both sides count, and they fade out toward the elbow.
      if (mesh.sleeve) { gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND); }
      else { gl.enable(gl.CULL_FACE); gl.disable(gl.BLEND); }
      for (const [name, key, size] of ATTRIBUTES) {
        const location = attributes[name];
        if (location < 0) continue;
        if (mesh.buffers[key]) {
          gl.enableVertexAttribArray(location);
          gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers[key]);
          gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
        } else gl.disableVertexAttribArray(location);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.disable(gl.BLEND);
    for (const location of Object.values(attributes)) if (location >= 0) gl.disableVertexAttribArray(location);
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
      for (const buffer of Object.values(mesh.buffers)) gl.deleteBuffer(buffer);
      gl.deleteBuffer(mesh.index);
    }
    this.meshes = [];
    if (this.shader) gl.deleteProgram(this.shader.program);
    this.shader = null;
  }
}
