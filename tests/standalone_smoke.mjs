import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const target = process.argv[2]
  ? pathToFileURL(resolve(process.argv[2]))
  : new URL('../dist/harmonica-3d.html', import.meta.url);
const html = await readFile(target, 'utf8');
const inlineModels = html.match(/<script type="application\/json" id="offline-models">([\s\S]*?)<\/script>/);
const inlineHands = html.match(/<script type="application\/octet-stream" id="offline-hands">([\s\S]*?)<\/script>/);
const inlineApp = html.match(/<script type="module">([\s\S]*?)<\/script>/);
assert.ok(inlineModels && inlineHands && inlineApp, 'standalone HTML contains inline app code, model data and the hand asset');
assert.match(html, /<style>[\s\S]+<\/style>/);
assert.doesNotMatch(html, /<(?:link\b[^>]*rel="stylesheet"|script\b[^>]*src=)/i);

const imports = [...inlineApp[1].matchAll(/\bfrom "(data:text\/javascript;base64,[^"]+)"/g)].map(match => match[1]);
assert.equal(imports.length, 3, 'standalone app imports three embedded ESM dependencies (domain, hands, scene)');
const modules = await Promise.all(imports.map(specifier => import(specifier)));
const domain = modules.find(module => typeof module.validateModel === 'function');
const hands = modules.find(module => typeof module.loadHandAsset === 'function');
assert.ok(modules.some(module => typeof module.Viewer === 'function'), 'embedded scene module resolves');
assert.ok(domain, 'embedded domain module resolves');
assert.ok(hands, 'embedded hands module resolves');

// The hand asset travels inside the page as base64, because a file:// page cannot fetch it.
const asset = await hands.loadHandAsset({ base64: inlineHands[1] });
assert.equal(asset.skins.length, 2);
assert.deepEqual([...asset.clips.keys()].sort(), ['Hold_CupClosed', 'Hold_CupOpen', 'Wah_Loop']);
const handScene = new hands.HandScene(asset);
handScene.configure({ mode: 'open' });
for (let frame = 0; handScene.update(1 / 60) && frame < 300; frame += 1);
assert.equal(handScene.openness, 1, 'the embedded rig opens the cup');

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
console.log('Standalone HTML: embedded CSS, model data, hand asset, all three ESM dependencies and both model loads passed.');
