import {createHash} from 'node:crypto'
import {mkdir, readdir, readFile, writeFile} from 'node:fs/promises'
import {validateModel} from '../domain.mjs'

const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')
const moduleUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
const escapeScript = code => code.replace(/<\/script/gi, '<\\/script')

const [html, css, domain, anatomy, scene, app, packed, hands, handsGl, face, faceGl, instruments, play, sound, modelFiles, manualShots, manualFigures, manualContent, manualViewer, shotFiles] = await Promise.all([
  read('index.html'), read('styles.css'), read('domain.mjs'), read('anatomy.mjs'), read('scene.mjs'), read('app.mjs'),
  read('packed.mjs'), read('hands.mjs'), read('hands-gl.mjs'), read('face.mjs'), read('face-gl.mjs'),
  read('instruments.mjs'), read('play.mjs'), read('sound.mjs'),
  readdir(new URL('models/', root)),
  read('manual-shots.mjs'), read('manual-figures.mjs'), read('manual-content.mjs'), read('manual.mjs'),
  readdir(new URL('assets/manual/', root))
])
const models = {}
for (const file of modelFiles.filter(name => name.endsWith('.json'))) {
  const id = file.slice(0, -5)
  models[id] = validateModel(JSON.parse(await read('models/' + file)), id)
}
// Each module becomes a data: URL, innermost first. Every relative import must be rewritten.
const link = (code, imports) => {
  for (const [specifier, url] of Object.entries(imports)) {
    if (!code.includes(`'${specifier}'`)) throw new Error(`${specifier} 가져오기를 찾을 수 없습니다.`)
    code = code.replaceAll(`'${specifier}'`, url)
  }
  if (/from\s+'\.\//.test(code)) throw new Error('내장하지 못한 상대 경로 가져오기가 남아 있습니다.')
  return code
}
const domainUrl = JSON.stringify(moduleUrl(domain))
const packedUrl = JSON.stringify(moduleUrl(packed))
const anatomyUrl = JSON.stringify(moduleUrl(link(anatomy, {})))
const handsUrl = JSON.stringify(moduleUrl(link(hands, {'./packed.mjs': packedUrl})))
const handsGlUrl = JSON.stringify(moduleUrl(link(handsGl, {})))
const faceUrl = JSON.stringify(moduleUrl(link(face, {'./packed.mjs': packedUrl})))
const faceGlUrl = JSON.stringify(moduleUrl(link(faceGl, {'./face.mjs': faceUrl})))
const instrumentsUrl = JSON.stringify(moduleUrl(link(instruments, {'./packed.mjs': packedUrl})))
const playUrl = JSON.stringify(moduleUrl(link(play, {})))
const soundUrl = JSON.stringify(moduleUrl(link(sound, {})))
const sceneUrl = JSON.stringify(moduleUrl(link(scene, {
  './domain.mjs': domainUrl, './anatomy.mjs': anatomyUrl, './hands.mjs': handsUrl, './hands-gl.mjs': handsGlUrl,
  './face.mjs': faceUrl, './face-gl.mjs': faceGlUrl, './instruments.mjs': instrumentsUrl
})))
// 손과 얼굴 파일은 경로를 이름으로 하는 base64 지도로 넣는다. 파일이 하나뿐이므로 고운 쪽(PC용)만 담는다.
const assets = {}
// 한 파일에는 손 다섯 벌이 다 들어가야 해서, 손은 삼각형이 적은 쪽(휴대폰용)을 담는다.
for (const path of ['hands/base-light.txt', 'hands/tremolo-light.txt', 'hands/tremolo-end-light.txt', 'hands/diatonic-light.txt', 'hands/chromatic-light.txt',
  'instruments/tremolo.txt', 'instruments/diatonic.txt', 'instruments/chromatic.txt', 'hands/skin-color.jpg', 'hands/skin-normal.jpg', 'hands/skin-orm.jpg',
  'face/face.txt', 'face/skin-color.webp', 'face/skin-kind.webp', 'face/skin-detail.webp', 'face/hair.webp']) {
  const bytes = await readFile(new URL('assets/' + path, root))
  assets[path] = path.endsWith('.txt') ? bytes.toString('utf8').replace(/\s+/g, '') : bytes.toString('base64')
}
// 매뉴얼은 처음 열 때만 불러오는 모듈이다. 사진은 하나의 JSON 지도로 넣고, 내용이 같은 사진은 한 번만 담는다.
const shotsUrl = JSON.stringify(moduleUrl(manualShots))
const figuresUrl = JSON.stringify(moduleUrl(link(manualFigures, {'./manual-shots.mjs': shotsUrl})))
const contentUrl = JSON.stringify(moduleUrl(manualContent))
const manualUrl = JSON.stringify(moduleUrl(link(manualViewer, {'./manual-content.mjs': contentUrl, './manual-figures.mjs': figuresUrl})))
const shotImages = {}
const firstFileOf = new Map()
for (const file of shotFiles.filter(name => name.endsWith('.webp')).sort()) {
  const bytes = await readFile(new URL('assets/manual/' + file, root))
  const digest = createHash('sha1').update(bytes).digest('hex')
  if (firstFileOf.has(digest)) shotImages[file] = '=' + firstFileOf.get(digest)
  else { firstFileOf.set(digest, file); shotImages[file] = bytes.toString('base64') }
}
const source = link(app, {'./instruments.mjs': instrumentsUrl, './play.mjs': playUrl, './sound.mjs': soundUrl, './domain.mjs': domainUrl, './face.mjs': faceUrl, './hands.mjs': handsUrl, './scene.mjs': sceneUrl, './manual.mjs': manualUrl})
const portable = html
  .replace('<link rel="stylesheet" href="./styles.css">', () => '<style>\n' + css + '</style>')
  .replace('<script type="module" src="./app.mjs"></script>', () =>
    '<script type="application/json" id="offline-models">' + JSON.stringify(models).replaceAll('<', '\\u003c') +
    '</script>\n  <script type="application/json" id="offline-assets">' + JSON.stringify(assets) +
    '</script>\n  <script type="application/json" id="offline-manual">' + JSON.stringify(shotImages) +
    '</script>\n  <script type="module">\n' + escapeScript(source) + '</script>')
const dist = new URL('dist/', root)
await mkdir(dist, {recursive: true})
await writeFile(new URL('harmonica-3d.html', dist), portable)
console.log('dist/harmonica-3d.html')
