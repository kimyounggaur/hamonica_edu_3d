import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const target = process.argv[2]
  ? pathToFileURL(resolve(process.argv[2]))
  : new URL('../dist/harmonica-3d.html', import.meta.url);
const html = await readFile(target, 'utf8');
const inlineModels = html.match(/<script type="application\/json" id="offline-models">([\s\S]*?)<\/script>/);
const inlineAssets = html.match(/<script type="application\/json" id="offline-assets">([\s\S]*?)<\/script>/);
const inlineApp = html.match(/<script type="module">([\s\S]*?)<\/script>/);
assert.ok(inlineModels && inlineAssets && inlineApp, 'standalone HTML contains inline app code, model data, the hands and the face');
assert.match(html, /<style>[\s\S]+<\/style>/);
assert.doesNotMatch(html, /<(?:link\b[^>]*rel="stylesheet"|script\b[^>]*src=)/i);

const imports = [...inlineApp[1].matchAll(/\bfrom "(data:text\/javascript;base64,[^"]+)"/g)].map(match => match[1]);
assert.equal(imports.length, 4, 'standalone app imports four embedded ESM dependencies (domain, face, hands, scene)');
const modules = await Promise.all(imports.map(specifier => import(specifier)));
const domain = modules.find(module => typeof module.validateModel === 'function');
const hands = modules.find(module => typeof module.loadHandAsset === 'function');
const head = modules.find(module => typeof module.loadFace === 'function');
assert.ok(modules.some(module => typeof module.Viewer === 'function'), 'embedded scene module resolves');
assert.ok(domain, 'embedded domain module resolves');
assert.ok(hands, 'embedded hands module resolves');
assert.ok(head, 'embedded face module resolves');

// The manual is loaded on first use, so it is embedded as import("data:...") and its pictures as one JSON map.
const manualImport = inlineApp[1].match(/\bimport\("(data:text\/javascript;base64,[^"]+)"\)/);
assert.ok(manualImport, 'standalone app lazy-loads the embedded manual module');
const manual = await import(manualImport[1]);
assert.equal(typeof manual.createManual, 'function');
assert.ok(manual.CHAPTER_COUNT >= 12 && manual.FIGURE_COUNT >= 50, 'embedded manual has its chapters and figures');
const inlineManual = html.match(/<script type="application\/json" id="offline-manual">([\s\S]*?)<\/script>/);
assert.ok(inlineManual, 'standalone HTML carries the manual pictures');
const manualImages = JSON.parse(inlineManual[1]);
const manualFiles = new Set();
for (let index = 0; index < manual.CHAPTER_COUNT; index += 1) {
  for (const [, file] of manual.renderChapter(index).matchAll(/data-shot="([^"]+)"/g)) manualFiles.add(file);
}
assert.ok(manualFiles.size >= 35, 'manual chapters use their pictures');
for (const file of manualFiles) {
  let value = manualImages[file];
  if (value?.startsWith('=')) value = manualImages[value.slice(1)];
  assert.ok(value, `manual picture ${file} is embedded`);
  const bytes = Buffer.from(value, 'base64');
  assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12), 'RIFFWEBP', `${file} is a WebP image`);
}

// The hands and the face travel inside the page as base64, because a file:// page cannot fetch them.
const files = JSON.parse(inlineAssets[1]);
for (const small of [false, true]) {
  const asset = await hands.loadHandAsset({ small, files }); // the one embedded model serves phones as well
  assert.equal(asset.hands.length, 2);
  const handScene = new hands.HandScene(asset);
  handScene.configure({ mode: 'open' });
  for (let frame = 0; handScene.update(1 / 60) && frame < 300; frame += 1);
  assert.equal(handScene.openness, 1, 'the embedded hands open the cup');
}
const face = new head.FaceScene(await head.loadFace({ small: true, files }));
for (const id of ['compact-study', 'slide-study']) {
  face.setInstrument(id);
  face.moveTo(20, { jump: true });
  assert.ok(face.held === 1 && face.positions.every(Number.isFinite), `the embedded face takes up ${id}`);
}

const models = JSON.parse(inlineModels[1]);
const study = domain.createStudy({
  load: async id => domain.validateModel(models[id], id),
});
await study.selectCategory('diatonic');
assert.equal(study.getState().model.id, 'compact-study');
assert.equal(study.getState().loadState, 'ready');
await study.selectCategory('chromatic');
assert.equal(study.getState().model.id, 'slide-study');
assert.equal(study.getState().loadState, 'ready');
study.dispose();
console.log(`Standalone HTML: embedded CSS, model data, hands, face, four ESM dependencies, both model loads and the lazy manual (${manual.CHAPTER_COUNT} chapters, ${manualFiles.size} pictures) passed.`);
