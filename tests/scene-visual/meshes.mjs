import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadFace, lipMeshes } from '../../anatomy.mjs';
if (process.argv.length !== 3) throw new Error('Usage: node meshes.mjs <output-directory>');
const app = fileURLToPath(new URL('../../', import.meta.url));
const url = name => JSON.stringify(pathToFileURL(path.join(app, name)).href);
const scene = fs.readFileSync(path.join(app, 'scene.mjs'), 'utf8').replace(/'\.\/([\w-]+\.mjs)'/g, (_, name) => url(name));
const add = 'export { FACE, LIPS, instrumentMeshes, cameraMatrices, VERTEX, FRAGMENT, INITIAL_YAW, INITIAL_PITCH };';
const data = Buffer.from(scene + '\n' + add).toString('base64');
const lib = await import(`data:text/javascript;base64,${data}`);
const root = path.resolve(process.argv[2]);
fs.mkdirSync(root, { recursive: true });
const manifest = { shader: [lib.VERTEX, lib.FRAGMENT], models: {}, meshes: [], sizes: {} };
function write(name, specs) {
  return specs.map(([vertices, style, cull = true], i) => {
    const filename = `${name}-${i}.bin`;
    fs.writeFileSync(path.join(root, filename), Buffer.from(new Float32Array(vertices).buffer));
    manifest.meshes.push({ filename, count: vertices.length / 6, style, cull });
    return manifest.meshes.length - 1;
  });
}
/** Indexed triangles written out one by one, because render.py draws plain lists. */
const flat = (vertices, indices) => [...indices].flatMap(i => [...vertices.subarray(6 * i, 6 * i + 6)]);
const face = await loadFace({ files: { 'head/head.txt': fs.readFileSync(path.join(app, 'assets/head/head.txt'), 'utf8') } });
manifest.face = write('face', [[flat(face.vertices, face.indices), lib.FACE, false]]);
for (const name of ['compact-study','slide-study']) {
  const model = JSON.parse(fs.readFileSync(path.join(app,'models',name+'.json'),'utf8'));
  const { vertices, outer, edge, inner } = lipMeshes(model.geometry.height);
  manifest.models[name] = {
    instrument: write(name, lib.instrumentMeshes(model)),
    lips: write(name+'-lips', [[flat(vertices, outer), lib.LIPS.outer, false], [flat(vertices, edge), lib.LIPS.edge, false]]),
    film: write(name+'-film', [[flat(vertices, inner), lib.LIPS.inner, false]]),
    offset: model.positions.find(pos => pos.id === model.defaultPositionId).contact,
    alternate: model.positions.at(-1).contact,
  };
  for (const [size, [w,h]] of Object.entries({desktop:[768,465],mobile:[330,330]})) {
    manifest.sizes[size] ??= {w,h};
    const views = {};
    const alt = {free:lib.cameraDirection(lib.INITIAL_YAW,lib.INITIAL_PITCH),
      'free-left':lib.cameraDirection(-1.15,0.19), ...lib.PRESETS};
    for (const [id,dir] of Object.entries(alt)) {
      for (const [suffix, hands] of [['', false], ['-wide', true]]) {
        const view = lib.calculateView(dir, w/h, lib.viewBoxes(model, hands));
        views[id+suffix] = {...lib.cameraMatrices(view,w/h), eye:view.eye, headDepth:lib.headDepth(dir, hands ? 0 : 1)};
      }
    }
    manifest.models[name][size] = views;
  }
}
fs.writeFileSync(path.join(root,'manifest.json'), JSON.stringify(manifest));
