import test from 'node:test'
import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import {CHAPTERS} from '../manual-content.mjs'
import {FIGURES, TONES, TONE_BACKGROUNDS, K} from '../manual-figures.mjs'
import {SHOTS} from '../manual-shots.mjs'
import {CHAPTER_COUNT, FIGURE_COUNT, TARGETS, inline, renderChapter, renderToc} from '../manual.mjs'
import {HAND_SPEED} from '../domain.mjs'
import {WAH_HZ} from '../hands.mjs'

const root = new URL('../', import.meta.url)
const read = path => readFile(new URL(path, root), 'utf8')
const indexHtml = await read('index.html')
const BLOCKS = new Set(['p', 'h3', 'figure', 'list', 'steps', 'note', 'table', 'try'])
const figureBlocks = CHAPTERS.flatMap(chapter => chapter.blocks.filter(block => block.t === 'figure'))
const allText = CHAPTERS.flatMap(chapter => [chapter.title, chapter.lead, ...chapter.blocks.flatMap(block =>
  [block.text, block.cap, ...(block.items ?? []), ...(block.head ?? []), ...(block.rows ?? []).flat(), ...(block.buttons ?? []).map(b => b.label)])]).filter(Boolean)

test('chapters have unique lowercase ids that fit the #manual-id address', () => {
  const ids = CHAPTERS.map(chapter => chapter.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const chapter of CHAPTERS) {
    assert.match(chapter.id, /^[a-z]+$/)
    assert.ok(chapter.title && chapter.short && chapter.lead, `${chapter.id} needs a title, short title and lead`)
    assert.ok(chapter.blocks.length >= 5, `${chapter.id} is too thin`)
  }
  assert.equal(CHAPTER_COUNT, CHAPTERS.length)
})

test('every block is complete and uses a known type', () => {
  for (const chapter of CHAPTERS) for (const block of chapter.blocks) {
    assert.ok(BLOCKS.has(block.t), `${chapter.id}: unknown block ${block.t}`)
    if (block.t === 'p' || block.t === 'h3') assert.ok(block.text?.trim())
    if (block.t === 'list' || block.t === 'steps') assert.ok(block.items.length >= 2)
    if (block.t === 'note') assert.ok(['tip', 'info', 'warn'].includes(block.kind) && block.text)
    if (block.t === 'figure') assert.ok(block.id && block.cap, `${chapter.id}: figure needs id and caption`)
    if (block.t === 'table') for (const row of block.rows) assert.equal(row.length, block.head.length, `${chapter.id}: table row width`)
  }
})

test('each registered figure is used exactly once and nothing points to a missing figure', () => {
  const used = figureBlocks.map(block => block.id)
  for (const id of used) assert.equal(typeof FIGURES[id], 'function', `missing figure ${id}`)
  assert.equal(new Set(used).size, used.length, 'a figure is placed twice')
  assert.deepEqual(Object.keys(FIGURES).sort(), [...used].sort(), 'unused or unregistered figures')
  assert.equal(FIGURE_COUNT, used.length)
  assert.ok(used.length >= 50, `the manual should keep its illustrations (${used.length})`)
})

test('every try button points to a control that exists in index.html', () => {
  for (const chapter of CHAPTERS) for (const block of chapter.blocks.filter(b => b.t === 'try')) {
    for (const {target, label} of block.buttons) {
      assert.ok(label, 'button needs a label')
      assert.ok(TARGETS[target], `${chapter.id}: unknown target ${target}`)
    }
  }
  for (const [key, target] of Object.entries(TARGETS)) {
    assert.match(indexHtml, new RegExp(`id="${target.id}"`), `${key}: #${target.id} is not in index.html`)
    if (target.menu) assert.match(indexHtml, new RegExp(`<details[^>]*id="${target.id}"`), `${key} must be a <details> menu`)
  }
  assert.match(indexHtml, /id="manual-open"/)
})

test('rendered chapters leave no raw markup behind', () => {
  for (let index = 0; index < CHAPTERS.length; index += 1) {
    const html = renderChapter(index)
    assert.doesNotMatch(html, /\*\*|\[\[|\]\]/, `${CHAPTERS[index].id}: leftover inline markup`)
    assert.doesNotMatch(html, /<script|foreignObject|\son[a-z]+=|javascript:/i)
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
    assert.equal(new Set(ids).size, ids.length, `${CHAPTERS[index].id}: duplicate ids ${ids.filter((id, i) => ids.indexOf(id) !== i)}`)
    assert.match(html, /id="manual-chapter-title"/)
  }
  assert.equal([...renderToc().matchAll(/data-chapter="/g)].length, CHAPTERS.length)
  assert.equal(inline('**a** [[Esc]] <b>&'), '<strong>a</strong> <kbd>Esc</kbd> &lt;b&gt;&amp;')
})

const svgOf = html => html.match(/^<svg[\s\S]*<\/svg>$/)?.[0]
test('SVG diagrams are accessible, self-contained and well formed', () => {
  let diagrams = 0
  for (const [id, build] of Object.entries(FIGURES)) {
    const svg = svgOf(build())
    if (!svg) continue
    diagrams += 1
    assert.match(svg, /^<svg[^>]*role="img"/, `${id}: role="img"`)
    assert.match(svg, /<title[^>]*>[^<]+<\/title>/, `${id}: title`)
    assert.match(svg, /<desc[^>]*>[^<]+<\/desc>/, `${id}: desc`)
    assert.match(svg, /viewBox="0 0 480 \d+"/, `${id}: viewBox`)
    assert.doesNotMatch(svg, /<script|foreignObject|\son[a-z]+=|xlink:href|href="(?!#)|url\((?!#)/i, `${id}: external or active content`)
    const stack = []
    for (const [, close, name, , selfClosing] of svg.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|[^>"])*?)(\/?)>/g)) {
      if (selfClosing) continue
      if (close) assert.equal(stack.pop(), name, `${id}: unbalanced </${name}>`)
      else stack.push(name)
    }
    assert.deepEqual(stack, [], `${id}: unclosed tags`)
    const ids = [...svg.matchAll(/\sid="([^"]+)"/g)].map(match => match[1])
    assert.equal(new Set(ids).size, ids.length, `${id}: duplicate ids`)
    for (const [, size] of svg.matchAll(/font-size="([\d.]+)"/g)) assert.ok(Number(size) >= 14, `${id}: text smaller than 14 (${size})`)
  }
  assert.ok(diagrams >= 25, `expected at least 25 SVG diagrams, found ${diagrams}`)
})

const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
test('diagram text colors keep a 4.5:1 contrast on every background they sit on', () => {
  for (const [tone, backgrounds] of Object.entries(TONE_BACKGROUNDS)) {
    assert.ok(TONES[tone], `unknown tone ${tone}`)
    for (const name of backgrounds) assert.ok(contrast(TONES[tone], K[name]) >= 4.5, `${tone} on ${name}: ${contrast(TONES[tone], K[name]).toFixed(2)}`)
  }
})

function webpSize(bytes) {
  assert.equal(bytes.toString('latin1', 0, 4) + bytes.toString('latin1', 8, 12), 'RIFFWEBP')
  const kind = bytes.toString('latin1', 12, 16)
  if (kind === 'VP8 ') return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
  if (kind === 'VP8L') { const bits = bytes.readUInt32LE(21); return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1] }
  if (kind === 'VP8X') return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1]
  throw new Error(`unknown WebP chunk ${kind}`)
}
test('screenshots exist, match their recorded size and keep their marks inside the picture', async () => {
  const files = (await readdir(new URL('assets/manual/', root))).filter(name => name.endsWith('.webp')).sort()
  const used = new Set()
  for (const [id, shot] of Object.entries(SHOTS)) {
    used.add(shot.file)
    const bytes = await readFile(new URL(`assets/manual/${shot.file}`, root))
    assert.deepEqual(webpSize(bytes), [shot.width, shot.height], `${id}: recorded size`)
    for (const [name, [x, y, w, h]] of Object.entries(shot.marks ?? {})) {
      assert.ok(w > 4 && h > 4 && x >= -1 && y >= -1 && x + w <= shot.width + 2 && y + h <= shot.height + 2, `${id}.${name} is outside the picture`)
    }
  }
  assert.deepEqual(files, [...used].sort(), 'every picture in assets/manual is listed in manual-shots.mjs and the other way round')
  const referenced = new Set(CHAPTERS.map((_, index) => renderChapter(index)).join('').matchAll(/data-shot="([^"]+)"/g).map(match => match[1]))
  for (const file of files) assert.ok(referenced.has(file), `${file} is not used by any figure`)
})

test('hole counts in the diagrams come from the real models', async () => {
  const [compact, slide] = await Promise.all(['compact-study', 'slide-study'].map(async id => JSON.parse(await read(`models/${id}.json`))))
  assert.equal(compact.holes.length, 7)
  assert.equal(slide.holes.length, 9)
  const compare = FIGURES['instruments-compare']()
  const rectHoles = compare.match(new RegExp(`<rect[^>]*rx="3"[^>]*fill="${K.navy}"`, 'g')) ?? []
  const roundHoles = compare.match(new RegExp(`<circle[^>]*fill="${K.navy}"`, 'g')) ?? []
  assert.equal(rectHoles.length, compact.holes.length * 2, 'diatonic and blues share the 7-hole model')
  assert.equal(roundHoles.length, slide.holes.length)
  const letters = [...FIGURES['positions-strip']().matchAll(/>([A-G])<\/text>/g)].map(match => match[1]).sort().join('')
  assert.equal(letters, compact.holes.map(hole => hole.id.at(-1).toUpperCase()).sort().join(''))
  assert.ok(compact.defaultPositionId.endsWith('d'), 'the manual says D is selected first')
})

test('numbers written in the manual match the app', async () => {
  const text = allText.join('\n')
  const app = await read('app.mjs')
  const scene = await read('scene.mjs')
  const turns = Object.fromEntries([...app.matchAll(/(Arrow\w+): \[(-?[\d.]+), (-?[\d.]+)\]/g)].map(([, key, yaw, pitch]) => [key, [Number(yaw), Number(pitch)]]))
  const degrees = radians => Math.round(Math.abs(radians) * 180 / Math.PI)
  assert.equal(degrees(turns.ArrowLeft[0]), 9)
  assert.equal(degrees(turns.ArrowUp[1]), 8)
  assert.match(text, /좌우로 약 9도/)
  assert.match(text, /위아래로 약 8도/)
  const drag = scene.match(/this\.turn\(-dx \* ([\d.]+), dy \* ([\d.]+)\)/)
  assert.ok(drag, 'drag handler not found')
  assert.equal(Math.round(100 * Number(drag[1]) * 180 / Math.PI / 10) * 10, 70)
  assert.match(text, /약 100픽셀[^\n]*약 70도/)
  const pitchLimit = scene.match(/clamp\(this\.pitch \+ pitch, -([\d.]+), ([\d.]+)\)/)
  assert.equal(degrees(Number(pitchLimit[2])), 83)
  assert.match(text, /각각 약 83도/)
  assert.deepEqual([HAND_SPEED.min, HAND_SPEED.max, HAND_SPEED.default], [0.5, 2, 1])
  assert.equal(WAH_HZ, 1)
  assert.match(text, /기본은 1초에 한 번/)
  assert.match(text, /0\.5배\(2초에 한 번\)부터 2배\(0\.5초에 한 번\)/)
  assert.match(indexHtml, /id="hand-speed" min="0\.5" max="2" step="0\.1" value="1"/)
  assert.equal(Number(scene.match(/const PRESET_DURATION = (\d+)/)[1]), 220)
  assert.match(text, /약 0\.2초 동안 부드럽게 이동/)
  assert.equal(Number(scene.match(/const HAND_FIT_DURATION = ([\d.]+)/)[1]), 0.3)
  assert.match(text, /약 0\.3초 동안 뒤로 물러납니다/)
})

test('the header button and the dialog wiring exist', async () => {
  const app = await read('app.mjs')
  assert.match(indexHtml, /<button type="button" class="manual-button" id="manual-open" aria-haspopup="dialog">/)
  assert.match(app, /import\('\.\/manual\.mjs'\)/, 'the manual is loaded on first use')
  assert.match(app, /#manual\(\?:-\(\[a-z\]\+\)\)\?\$/, 'deep links #manual-chapter are read at start')
  for (const symbol of ['icon-book', 'icon-close', 'icon-prev', 'icon-next', 'icon-list']) assert.match(indexHtml, new RegExp(`id="${symbol}"`))
})

test('outlines on screenshots stay inside the picture and never cross each other', () => {
  let checked = 0
  for (const [id, make] of Object.entries(FIGURES)) {
    const svg = /<svg class="shot-marks" viewBox="0 0 (\d+) (\d+)"[^>]*>([\s\S]*?)<\/svg>/.exec(make())
    if (!svg) continue
    checked += 1
    const width = Number(svg[1]), height = Number(svg[2])
    const boxes = [...svg[3].matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(match => match.slice(1, 5).map(Number))
    assert.ok(boxes.length >= 1, `${id} draws its outlines`)
    const contains = (outer, inner) => inner[0] >= outer[0] - 0.5 && inner[1] >= outer[1] - 0.5 &&
      inner[0] + inner[2] <= outer[0] + outer[2] + 0.5 && inner[1] + inner[3] <= outer[1] + outer[3] + 0.5
    boxes.forEach((box, i) => {
      assert.ok(box[0] >= 0.5 && box[1] >= 0.5 && box[0] + box[2] <= width - 0.5 && box[1] + box[3] <= height - 0.5, `${id}: outline ${i + 1} touches the picture's edge`)
      for (let j = i + 1; j < boxes.length; j++) {
        const other = boxes[j]
        const overlapX = Math.min(box[0] + box[2], other[0] + other[2]) - Math.max(box[0], other[0])
        const overlapY = Math.min(box[1] + box[3], other[1] + other[3]) - Math.max(box[1], other[1])
        const crossing = overlapX > 0 && overlapY > 0 && !contains(box, other) && !contains(other, box)
        assert.ok(!crossing, `${id}: outlines ${i + 1} and ${j + 1} cross`)
      }
    })
  }
  assert.ok(checked >= 15, `screenshots with numbered outlines were checked (${checked})`)
})
