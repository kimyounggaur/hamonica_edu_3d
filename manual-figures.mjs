// Illustrations for the online manual.
// Every figure is a function that returns an HTML string: an inline SVG diagram, or real screenshots
// (see manual-shots.mjs) with numbered call-outs. Nothing here touches the DOM, so tests can run it in Node.
import {SHOTS} from './manual-shots.mjs'

// Colors come from the app's palette. Text uses TONES only, and every tone is checked against the
// backgrounds it is allowed on (tests/manual.test.mjs), so a figure cannot pick an unreadable pair.
export const K = Object.freeze({
  ink: '#171a31', muted: '#565e76', paper: '#ffffff', base: '#f5f6fa', line: '#c9cfe3',
  violet: '#4c3acf', violetDark: '#3927ae', soft: '#efedff', softLine: '#a497f3',
  navy: '#101b2e', navyMuted: '#b9c3e0', lip: '#e0958f', lipDark: '#9a4640',
  steel: '#a9bdd6', steelDark: '#5f7899', gold: '#d9a441', skin: '#e7b999', skinDark: '#a8704f',
  good: '#1f7a4d', goodSoft: '#e3f4ea', warn: '#8a5a00', warnSoft: '#fff3d6', bad: '#b4233f', badSoft: '#fde8ec'
})
export const TONES = Object.freeze({
  ink: K.ink, muted: K.muted, accent: K.violetDark, light: '#ffffff', lightMuted: K.navyMuted,
  good: K.good, warn: K.warn, bad: K.bad
})
/** Backgrounds each text tone may sit on. */
export const TONE_BACKGROUNDS = Object.freeze({
  ink: ['paper', 'base', 'soft', 'goodSoft', 'warnSoft', 'badSoft'],
  muted: ['paper', 'base', 'soft'],
  accent: ['paper', 'base', 'soft'],
  light: ['navy', 'violet', 'steelDark'],
  lightMuted: ['navy'],
  good: ['paper', 'goodSoft'], warn: ['paper', 'warnSoft'], bad: ['paper', 'badSoft']
})

export const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const n = value => Math.round(value * 100) / 100
const attrs = object => Object.entries(object)
  .filter(([, value]) => value !== undefined && value !== null && value !== false)
  .map(([key, value]) => ` ${key}="${esc(value)}"`).join('')
const ARROWS = Object.freeze({ink: K.ink, violet: K.violet, muted: K.muted})

let figureCount = 0
/** Drawing helpers bound to one figure, so marker ids stay unique when several figures share a page. */
export function makeCtx(name) {
  const uid = `fig-${name}-${++figureCount}`
  const marker = ([key, color]) => `<marker id="${uid}-${key}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M1 1 9 5 1 9z" fill="${color}"/></marker>`
  const ctx = {
    uid,
    R: (x, y, w, h, o = {}) => `<rect${attrs({x: n(x), y: n(y), width: n(w), height: n(h), rx: o.r ?? 8, fill: o.fill ?? K.paper,
      stroke: o.stroke, 'stroke-width': o.stroke ? o.sw ?? 1.5 : undefined, 'stroke-dasharray': o.dash, opacity: o.opacity})}/>`,
    C: (cx, cy, r, o = {}) => `<circle${attrs({cx: n(cx), cy: n(cy), r: n(r), fill: o.fill ?? K.paper, stroke: o.stroke,
      'stroke-width': o.stroke ? o.sw ?? 1.5 : undefined, 'stroke-dasharray': o.dash, opacity: o.opacity})}/>`,
    P: (d, o = {}) => `<path${attrs({d, fill: o.fill ?? 'none', stroke: o.stroke ?? (o.fill ? undefined : K.ink),
      'stroke-width': o.stroke || !o.fill ? o.sw ?? 2 : undefined, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      'stroke-dasharray': o.dash, opacity: o.opacity})}/>`,
    L: (x1, y1, x2, y2, o = {}) => {
      const color = ARROWS[o.c ?? 'ink'] ?? K.ink, key = `a${o.c ?? 'ink'}`
      return `<line${attrs({x1: n(x1), y1: n(y1), x2: n(x2), y2: n(y2), stroke: o.stroke ?? color, 'stroke-width': o.w ?? 2,
        'stroke-linecap': 'round', 'stroke-dasharray': o.dash,
        'marker-end': o.arrow === 'end' || o.arrow === 'both' ? `url(#${uid}-${key})` : undefined,
        'marker-start': o.arrow === 'start' || o.arrow === 'both' ? `url(#${uid}-${key})` : undefined})}/>`
    },
    T: (x, y, text, o = {}) => `<text${attrs({x: n(x), y: n(y), 'font-size': o.size ?? 16, 'font-weight': o.weight ?? 600,
      fill: TONES[o.tone ?? 'ink'], 'text-anchor': o.anchor})}>${esc(text)}</text>`,
    /** Several lines of text, one <text> per line. */
    TL: (x, y, lines, o = {}) => lines.map((line, index) => ctx.T(x, y + index * (o.gap ?? 22), line, o)).join(''),
    /** A numbered badge. */
    B: (cx, cy, number, o = {}) => ctx.C(cx, cy, o.r ?? 13, {fill: K.violet}) +
      ctx.T(cx, cy + (o.r ?? 13) * 0.36, number, {size: (o.r ?? 13) * 1.15, weight: 800, tone: 'light', anchor: 'middle'}),
    /** A small tag in the corner of a schematic: these drawings explain an idea, not the exact 3D model. */
    TAG: (x, y, text = '개념도') => ctx.R(x, y, 18 + text.length * 14, 24, {r: 12, fill: K.base, stroke: K.line, sw: 1}) +
      ctx.T(x + (18 + text.length * 14) / 2, y + 17, text, {size: 14, tone: 'muted', anchor: 'middle', weight: 700}),
    svg: (w, h, title, desc, body) => `<svg class="fig-svg" viewBox="0 0 ${w} ${h}" role="img" aria-labelledby="${uid}-t ${uid}-d" focusable="false">` +
      `<title id="${uid}-t">${esc(title)}</title><desc id="${uid}-d">${esc(desc)}</desc>` +
      `<defs>${Object.entries(ARROWS).map(([key, color]) => marker([`a${key}`, color])).join('')}</defs>${body}</svg>`
  }
  return ctx
}

const imageTag = (id, alt) => {
  const shot = SHOTS[id]
  if (!shot) throw new Error(`manual shot not found: ${id}`)
  return `<img data-shot="${esc(shot.file)}" alt="${esc(alt)}" width="${shot.width}" height="${shot.height}" loading="lazy" decoding="async">`
}
const clamp = (value, low, high) => Math.min(Math.max(value, low), high)

/** How far (in image pixels) an outline sits outside its element, so a dashed line never rubs against text. */
const BREATH = 3
/** Grows every box by BREATH, except on a side that faces a neighbouring box closely: there it stays put, so outlines never merge. */
function breathe(boxes, width, height) {
  return boxes.map(([x, y, w, h], i) => {
    const grow = {left: BREATH, right: BREATH, top: BREATH, bottom: BREATH}
    boxes.forEach(([ox, oy, ow, oh], j) => {
      if (i === j) return
      const sharesRows = oy < y + h && oy + oh > y, sharesColumns = ox < x + w && ox + ow > x
      const close = gap => gap > -1 && gap < 4 * BREATH
      if (sharesRows && close(ox - (x + w))) grow.right = 0
      if (sharesRows && close(x - (ox + ow))) grow.left = 0
      if (sharesColumns && close(oy - (y + h))) grow.bottom = 0
      if (sharesColumns && close(y - (oy + oh))) grow.top = 0
    })
    const left = Math.max(1, x - grow.left), top = Math.max(1, y - grow.top)
    const right = Math.min(width - 1, x + w + grow.right), bottom = Math.min(height - 1, y + h + grow.bottom)
    return [left, top, right - left, bottom - top]
  })
}

/** A screenshot with numbered outlines on element boxes (from the capture script) and a matching legend. */
export function markedShot(id, alt, marks) {
  const shot = SHOTS[id]
  if (!shot) throw new Error(`manual shot not found: ${id}`)
  const radius = Math.max(11, Math.round(shot.width * 0.022))
  const boxes = breathe(marks.map(({name}) => {
    const box = shot.marks?.[name]
    if (!box) throw new Error(`manual shot ${id} has no mark ${name}`)
    return box
  }), shot.width, shot.height)
  const drawn = marks.map((mark, index) => {
    // mark.right: extra width for a box whose text runs right up to the element's edge (a title with no padding of its own).
    const [x, y, baseWidth, h] = boxes[index], w = baseWidth + (mark.right ?? 0)
    const lift = Math.round(radius * 0.55)
    // The badge normally sits on the box's top-left corner. badge: 'below' moves it to the bottom-left corner, for a row of
    // buttons whose top edge is right under other text that the badge would cover. badgeAt (0-1) slides it along the top edge
    // instead, for boxes stacked with no gap, where the corner would hide the first letters of the line above.
    const cx = clamp(mark.badgeAt === undefined ? x - lift : x + w * mark.badgeAt, radius + 3, shot.width - radius - 3)
    const cy = clamp(mark.badge === 'below' ? y + h + lift : y - lift, radius + 3, shot.height - radius - 3)
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.round(radius * 0.4)}" fill="none" stroke="${K.violet}" stroke-width="${Math.max(2, radius / 6)}" stroke-dasharray="${radius / 2} ${radius / 3}"/>` +
      `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${K.violet}" stroke="#fff" stroke-width="2"/>` +
      `<text x="${cx}" y="${cy + radius * 0.38}" font-size="${radius * 1.1}" font-weight="800" fill="#fff" text-anchor="middle">${index + 1}</text>`
  }).join('')
  const legend = marks.map(({text}, index) => `<li><span class="legend-no" aria-hidden="true">${index + 1}</span><span>${esc(text)}</span></li>`).join('')
  const narrow = shot.width < 900 ? ` shot-narrow" style="--w:${Math.round(shot.width / 1.5)}` : ''
  return `<div class="shot${narrow}">${imageTag(id, alt)}<svg class="shot-marks" viewBox="0 0 ${shot.width} ${shot.height}" aria-hidden="true" focusable="false">${drawn}</svg></div>` +
    `<ol class="shot-legend">${legend}</ol>`
}

/** Screenshots side by side, each with a short label. */
export function compare(items, cols = items.length) {
  const cells = items.map(({shot, label, alt}) => `<div class="shot-cell"><div class="shot">${imageTag(shot, alt ?? label)}</div><p class="shot-label">${esc(label)}</p></div>`)
  return `<div class="shot-grid" data-cols="${cols}">${cells.join('')}</div>`
}

export const FIGURES = {}

// ---------------------------------------------------------------- 1. 시작하기
FIGURES['start-scope'] = () => {
  const c = makeCtx('scope'), {R, T, P} = c
  const column = (x, fill, stroke, title, tone, items, icon) => R(x, 8, 224, 232, {r: 14, fill, stroke}) +
    T(x + 20, 46, title, {size: 19, weight: 800, tone}) +
    items.map((text, i) => icon(x + 20, 84 + i * 41) + T(x + 52, 90 + i * 41, text, {size: 16})).join('')
  const check = (x, y) => P(`M${x} ${y} l5 5 l10 -11`, {stroke: K.good, sw: 3.5})
  const cross = (x, y) => P(`M${x + 1} ${y - 6} l12 12 M${x + 13} ${y - 6} l-12 12`, {stroke: K.bad, sw: 3.5})
  return c.svg(480, 248, '이 앱으로 할 수 있는 일과 아직 없는 기능',
    '왼쪽은 할 수 있는 일 네 가지, 오른쪽은 아직 없는 것 네 가지입니다.',
    column(8, K.goodSoft, K.good, '할 수 있어요', 'good', ['3D 장면 돌려 보기', '입술 위치 이동 보기', '날숨·들숨 설명 읽기', '도레미 연주 듣기'], check) +
    column(248, K.badSoft, K.bad, '아직 없어요', 'bad', ['강사 확인한 계이름', '제품별 규격 대응', '곡 연주', '녹음한 악기 소리'], cross))
}

FIGURES['start-flow'] = () => {
  const c = makeCtx('flow'), {R, T, B, L} = c
  const steps = [['악기 종류', '형상 고르기'], ['연주 위치', '번호 고르기'], ['호흡 방향', '날숨·들숨'], ['연주 설명', '읽고 관찰']]
  const body = steps.map(([name, sub], i) => {
    const x = 10 + i * 118
    return R(x, 12, 106, 116, {r: 14, fill: i === 3 ? K.soft : K.paper, stroke: i === 3 ? K.softLine : K.line}) +
      B(x + 53, 40, i + 1, {r: 15}) + T(x + 53, 84, name, {size: 17, weight: 800, anchor: 'middle'}) +
      T(x + 53, 110, sub, {size: 14.5, tone: 'muted', anchor: 'middle', weight: 600}) +
      (i < 3 ? L(x + 109, 70, x + 116, 70, {c: 'violet', arrow: 'end', w: 2.5}) : '')
  }).join('')
  return c.svg(480, 168, '학습 흐름 네 단계', '악기 종류, 연주 위치, 호흡 방향을 고른 뒤 연주 설명을 읽고 3D 장면을 관찰합니다.',
    body + T(240, 156, '3D 장면은 어느 단계에서든 돌려 볼 수 있어요', {size: 15, tone: 'muted', anchor: 'middle'}))
}

// 찾고 싶은 내용에서 장으로: 첫 장에서 매뉴얼 전체를 한눈에 보여 준다.
FIGURES['start-map'] = () => {
  const c = makeCtx('map'), {R, T, B} = c
  const goals = [
    ['처음이라 막막해요', '지금 읽는 곳'], ['화면 이름이 낯설어요', '화면 구성'],
    ['구조가 궁금해요', '하모니카 기초'], ['장면을 돌리고 싶어요', '3D 장면 다루기'],
    ['다른 쪽에서 볼래요', '관찰 방향'], ['닿는 구멍을 바꿀래요', '연주 위치'],
    ['날숨·들숨이 헷갈려요', '호흡 방향'], ['얼굴을 숨기고 싶어요', '얼굴 투명도'],
    ['손 모양이 궁금해요', '손 동작'], ['다른 종류가 궁금해요', '악기 종류'],
    ['화면이 이상해요', '문제 해결'], ['수업에 쓰고 싶어요', '수업 활용']
  ]
  const body = goals.map(([goal, chapter], i) => {
    const x = 6 + (i % 2) * 240, y = 8 + Math.floor(i / 2) * 68, here = i === 0
    return R(x, y, 228, 58, {r: 12, fill: here ? K.soft : K.paper, stroke: here ? K.softLine : K.line, sw: here ? 2 : 1.5}) +
      B(x + 26, y + 29, i + 1, {r: 15}) +
      T(x + 52, y + 26, goal, {size: 16, weight: 800}) +
      T(x + 52, y + 46, `${i + 1}장 · ${chapter}`, {size: 14.5, tone: here ? 'accent' : 'muted', weight: 700})
  }).join('')
  return c.svg(480, 440, '원하는 내용으로 장 찾기',
    '열두 장을 하고 싶은 일과 함께 보여 줍니다. 장면을 돌리고 싶으면 4장, 다른 쪽에서 보려면 5장, 닿는 구멍을 바꾸려면 6장, 날숨과 들숨은 7장, 얼굴을 숨기려면 8장, 손 모양은 9장, 다른 종류는 10장, 화면이 이상하면 11장, 수업에서 쓰려면 12장입니다.',
    body + T(240, 432, '목차에서 장 이름을 눌러도 바로 이동해요', {size: 15, tone: 'muted', anchor: 'middle'}))
}

// ---------------------------------------------------------------- 2. 화면 구성
FIGURES['menu-behavior'] = () => {
  const c = makeCtx('menus'), {R, T, B, P} = c
  const names = ['얼굴 투명도', '연주 위치', '호흡 방향', '연주 설명']
  const pills = names.map((name, i) => R(16 + i * 114, 18, 106, 40, {r: 10, fill: i === 1 ? K.soft : K.paper, stroke: i === 1 ? K.softLine : K.line}) +
    T(69 + i * 114, 44, name, {size: 15, weight: 700, anchor: 'middle', tone: i === 1 ? 'accent' : 'ink'})).join('')
  return c.svg(480, 232, '헤더 메뉴의 열리고 닫히는 규칙', '헤더의 네 메뉴 중 연주 위치 메뉴가 열려 선택 상자가 보입니다.',
    R(8, 8, 464, 60, {r: 14, fill: K.base, stroke: K.line}) + pills +
    R(128, 76, 226, 74, {r: 12, fill: K.paper, stroke: K.line, sw: 1.5}) + T(142, 100, '살펴볼 연주 위치', {size: 14.5, tone: 'muted'}) +
    R(142, 108, 198, 30, {r: 8, fill: K.base, stroke: K.line, sw: 1}) + T(154, 129, '관찰 위치 D', {size: 15}) + P('M318 119 l6 6 l6 -6', {sw: 2}) +
    B(28, 176, 1) + T(52, 182, '메뉴는 한 번에 하나만 열려요', {size: 16}) +
    B(28, 210, 2) + T(52, 216, '바깥을 누르거나 Esc를 누르면 닫혀요', {size: 16}))
}

// ---------------------------------------------------------------- 3. 하모니카와 입술 기초 (개념도)
const frontFace = (c, x, y, holes = 10, w = 400, h = 96) => {
  const {R} = c, pad = 20, inner = w - pad * 2, step = inner / holes
  let out = R(x, y, w, h, {r: 12, fill: K.steel, stroke: K.steelDark, sw: 2}) +
    R(x, y, w, 18, {r: 12, fill: K.steelDark, opacity: 0.35}) + R(x, y + h - 18, w, 18, {r: 12, fill: K.steelDark, opacity: 0.35}) +
    R(x + pad, y + 28, inner, h - 56, {r: 6, fill: K.navy})
  for (let i = 1; i < holes; i++) out += `<rect x="${n(x + pad + step * i - 1.5)}" y="${y + 28}" width="3" height="${h - 56}" fill="${K.gold}"/>`
  return out
}
/** 입술 개념도. 실제 비율처럼 고른 구멍의 양옆까지 덮고, 안쪽은 비쳐 보이며, 숨이 지나는 구멍 둘레에 고리가 있다. */
const mouth = ({P}, cx, cy, w = 80, h = 50) => {
  const d = `M${n(cx - w)} ${cy} C${n(cx - w * 0.6)} ${n(cy - h * 0.7)} ${n(cx - w * 0.3)} ${cy - h} ${n(cx)} ${cy - h} S${n(cx + w * 0.6)} ${n(cy - h * 0.7)} ${n(cx + w)} ${cy}` +
    ` C${n(cx + w * 0.6)} ${n(cy + h * 0.75)} ${n(cx + w * 0.3)} ${n(cy + h * 1.06)} ${n(cx)} ${n(cy + h * 1.06)} S${n(cx - w * 0.6)} ${n(cy + h * 0.75)} ${n(cx - w)} ${cy} Z`
  const ring = `M${n(cx - 19)} ${cy} a19 22 0 1 0 38 0 a19 22 0 1 0 -38 0`
  return P(d, {fill: K.lip, opacity: 0.4}) + P(d, {stroke: K.lipDark, sw: 17}) + P(d, {stroke: K.lip, sw: 13}) + P(ring, {stroke: K.lipDark, sw: 6}) + P(ring, {stroke: '#ffd2cd', sw: 3})
}
FIGURES['basics-anatomy'] = () => {
  const c = makeCtx('anatomy'), {T, L, TAG} = c
  return c.svg(480, 250, '하모니카의 구조 개념도', '하모니카를 입 쪽에서 본 모습입니다. 가운데 어두운 띠에 구멍이 일렬로 나 있고 위아래에 덮개 판이 있습니다.',
    TAG(8, 8) + frontFace(c, 40, 78) + T(240, 50, '취구(구멍)', {size: 17, weight: 800, anchor: 'middle'}) +
    L(240, 57, 240, 104, {c: 'violet', arrow: 'end'}) + T(96, 214, '덮개 판', {size: 16, anchor: 'middle'}) + L(96, 196, 96, 164, {c: 'ink', arrow: 'end'}) +
    T(384, 214, '구멍 사이 칸막이', {size: 16, anchor: 'middle'}) + L(384, 196, 352, 140, {c: 'ink', arrow: 'end'}) +
    T(240, 240, '구멍마다 입을 대는 위치가 달라집니다', {size: 15, tone: 'muted', anchor: 'middle'}))
}
FIGURES['basics-lips'] = () => {
  const c = makeCtx('lips'), {T, L, C, TAG, R} = c, step = 360 / 10
  const letters = Array.from({length: 10}, (_, i) => `${i + 1}`).map((letter, i) => {
    const cx = 60 + step * (i + 0.5)
    return i === 3 ? C(cx, 230, 14, {fill: K.violet}) + T(cx, 236, letter, {size: 16, weight: 800, tone: 'light', anchor: 'middle'}) : T(cx, 236, letter, {size: 16, tone: 'muted', anchor: 'middle'})
  }).join('')
  const cx = 60 + step * 3.5
  return c.svg(480, 298, '입술이 취구에 닿는 모습 개념도', '입술이 열 개 구멍 중 4번 구멍을 물고 양옆 구멍까지 덮고 있습니다. 4번 구멍 둘레에 고리가 있고 구멍 아래에 1부터 10까지 번호가 있습니다.',
    TAG(8, 8) + frontFace(c, 40, 98) + mouth(c, cx, 146) + T(cx, 50, '입술', {size: 17, weight: 800, anchor: 'middle'}) + L(cx, 58, cx, 82, {c: 'violet', arrow: 'end'}) +
    T(400, 50, '숨이 지나는 구멍', {size: 16, anchor: 'middle'}) + L(372, 58, cx + 13, 125, {c: 'ink', arrow: 'end'}) +
    letters + R(40, 254, 400, 34, {r: 10, fill: K.soft}) +
    T(240, 277, '입술은 고른 구멍의 양옆 구멍까지 덮어요', {size: 15, tone: 'accent', anchor: 'middle'}))
}
FIGURES['basics-breath'] = () => {
  const c = makeCtx('breath'), {R, T, L, TAG} = c
  const panel = (x, title, arrows, caption) => R(x, 34, 228, 190, {r: 14, fill: K.paper, stroke: K.line}) +
    T(x + 114, 66, title, {size: 17, weight: 800, anchor: 'middle'}) +
    R(x + 18, 98, 40, 62, {r: 20, fill: K.lip, stroke: K.lipDark, sw: 2}) + T(x + 38, 184, '입', {size: 15, tone: 'muted', anchor: 'middle'}) +
    R(x + 132, 82, 78, 94, {r: 10, fill: K.steel, stroke: K.steelDark, sw: 2}) + R(x + 132, 112, 78, 34, {r: 4, fill: K.navy}) +
    T(x + 171, 198, '하모니카', {size: 15, tone: 'muted', anchor: 'middle'}) +
    [118, 129, 140].map(y => arrows === 'out' ? L(x + 66, y, x + 126, y, {c: 'violet', arrow: 'end', w: 2.5}) : L(x + 126, y, x + 66, y, {c: 'violet', arrow: 'end', w: 2.5})).join('') +
    T(x + 114, 216, caption, {size: 15, tone: 'muted', anchor: 'middle'})
  return c.svg(480, 236, '날숨과 들숨의 공기 흐름 개념도', '왼쪽은 입에서 하모니카로 공기가 나가는 날숨, 오른쪽은 하모니카에서 입으로 공기가 들어오는 들숨입니다.',
    TAG(8, 4) + panel(8, '날숨 · 불기', 'out', '입 → 하모니카') + panel(244, '들숨 · 들이마시기', 'in', '하모니카 → 입'))
}

// ---------------------------------------------------------------- 4. 3D 장면 다루기
FIGURES['scene-keys'] = () => {
  const c = makeCtx('keys'), {R, T} = c
  const key = (x, y, glyph) => R(x, y, 56, 56, {r: 11, fill: K.paper, stroke: K.ink, sw: 2}) + T(x + 28, y + 38, glyph, {size: 26, weight: 800, anchor: 'middle'})
  return c.svg(480, 234, '방향키로 장면 회전', '위 화살표와 아래 화살표는 위아래로, 왼쪽과 오른쪽 화살표는 좌우로 장면을 돌립니다.',
    key(92, 16, '↑') + key(28, 80, '←') + key(92, 80, '↓') + key(156, 80, '→') +
    T(244, 44, '← →  좌우 회전', {size: 17, weight: 800}) + T(244, 68, '한 번에 약 9°', {size: 15, tone: 'muted'}) +
    T(244, 112, '↑ ↓  위아래 회전', {size: 17, weight: 800}) + T(244, 136, '한 번에 약 8°', {size: 15, tone: 'muted'}) +
    R(16, 168, 448, 52, {r: 12, fill: K.soft}) + T(240, 190, 'Tab으로 3D 장면에 포커스를 둔 뒤 누르세요', {size: 15.5, tone: 'accent', anchor: 'middle'}) +
    T(240, 210, 'Alt · Ctrl · ⌘ 와 함께는 동작하지 않아요', {size: 14, tone: 'muted', anchor: 'middle', weight: 500}))
}
FIGURES['scene-touch'] = () => {
  const c = makeCtx('touch'), {R, T, L, C, B} = c
  return c.svg(480, 236, '터치 화면에서 장면 돌리기', '휴대폰 화면의 3D 장면 위에서 손가락을 끌면 장면이 돌고, 장면 밖을 밀면 페이지가 스크롤됩니다.',
    R(30, 8, 124, 220, {r: 24, fill: K.base, stroke: K.ink, sw: 3}) + R(44, 32, 96, 96, {r: 8, fill: K.navy}) +
    [142, 162, 182, 202].map(y => R(44, y, 96, 12, {r: 6, fill: K.line})).join('') +
    L(66, 80, 120, 80, {c: 'violet', arrow: 'end', w: 3.5}) + C(66, 80, 12, {fill: K.soft, stroke: K.violet, sw: 2.5}) +
    L(160, 196, 160, 150, {c: 'ink', arrow: 'both', w: 2}) +
    B(206, 62, 1) + T(230, 68, '장면 위: 끌어서 회전', {size: 16.5, weight: 800}) + T(230, 92, '페이지는 스크롤되지 않아요', {size: 14.5, tone: 'muted'}) +
    B(206, 158, 2) + T(230, 164, '장면 밖: 밀어서 스크롤', {size: 16.5, weight: 800}) + T(230, 188, '컨트롤과 아래 내용 영역', {size: 14.5, tone: 'muted'}))
}
FIGURES['scene-pitch'] = () => {
  const c = makeCtx('pitch'), {R, T, L, C, P} = c, cx = 120, cy = 125, r = 100, a = 83 * Math.PI / 180
  const at = angle => [cx + r * Math.cos(angle), cy - r * Math.sin(angle)]
  const [tx, ty] = at(a), [mx, my] = at(0), [bx, by] = at(-a)
  const cam = (x, y) => L(x, y, cx + (x - cx) * 0.32, cy + (y - cy) * 0.32, {c: 'muted', dash: '4 4', w: 1.5}) + C(x, y, 10, {fill: K.violet, stroke: '#fff', sw: 2})
  return c.svg(480, 250, '위아래로 돌릴 수 있는 범위', '장면 가운데를 중심으로 위쪽 약 83도에서 아래쪽 약 83도까지 시점을 옮길 수 있습니다.',
    P(`M${n(tx)} ${n(ty)} A ${r} ${r} 0 0 1 ${n(bx)} ${n(by)}`, {stroke: K.softLine, sw: 3, dash: '2 7'}) +
    C(cx, cy, 30, {fill: K.soft, stroke: K.violet, sw: 2}) + R(cx - 14, cy - 5, 28, 11, {r: 3, fill: K.steel, stroke: K.steelDark, sw: 1.5}) +
    cam(tx, ty) + cam(mx, my) + cam(bx, by) +
    T(tx + 24, ty + 6, '위에서 · 최대 약 83°', {size: 16}) + T(mx + 24, my + 6, '정면 높이 · 0°', {size: 16}) + T(bx + 24, by + 6, '아래에서 · 최대 약 83°', {size: 16}))
}

// ---------------------------------------------------------------- 5. 관찰 방향
FIGURES['views-top-down'] = () => {
  const c = makeCtx('topdown'), {R, T, L, C, P, TAG} = c
  const camera = (x, y, label, lx, ly, anchor) => R(x - 17, y - 13, 34, 26, {r: 7, fill: K.violet}) + C(x, y, 7, {fill: '#fff'}) + T(lx, ly, label, {size: 17, weight: 800, anchor})
  return c.svg(480, 334, '관찰 방향 네 가지를 위에서 본 그림', '연주자의 머리를 위에서 내려다본 그림입니다. 정면 카메라는 앞, 후면은 뒤, 왼쪽과 오른쪽은 연주자의 좌우에서 머리를 바라봅니다.',
    TAG(8, 8, '개념도 · 위에서 본 모습') + C(240, 180, 34, {fill: K.skin, stroke: K.skinDark, sw: 2}) + P('M231 150 L240 132 L249 150 Z', {fill: K.skin, stroke: K.skinDark, sw: 2}) +
    R(212, 108, 56, 14, {r: 4, fill: K.steel, stroke: K.steelDark, sw: 2}) +
    camera(240, 56, '정면', 270, 62, 'start') + L(240, 74, 240, 100, {c: 'violet', arrow: 'end', w: 2.5}) +
    camera(240, 304, '후면', 270, 310, 'start') + L(240, 286, 240, 218, {c: 'violet', arrow: 'end', w: 2.5}) +
    camera(52, 180, '왼쪽', 52, 218, 'middle') + L(72, 180, 196, 180, {c: 'violet', arrow: 'end', w: 2.5}) +
    camera(428, 180, '오른쪽', 428, 218, 'middle') + L(408, 180, 284, 180, {c: 'violet', arrow: 'end', w: 2.5}) +
    T(300, 118, '↑ 연주자가 보는 쪽', {size: 14.5, tone: 'muted'}))
}
FIGURES['views-state'] = () => {
  const c = makeCtx('state'), {R, T, L} = c
  const chip = (x, y, text) => R(x, y, 86, 34, {r: 9, fill: K.paper, stroke: K.softLine}) + T(x + 43, y + 23, text, {size: 15.5, weight: 700, anchor: 'middle'})
  return c.svg(480, 214, '시점이 바뀌는 방법', '관찰 방향 버튼을 누르면 자유 시점에서 정면, 후면, 왼쪽, 오른쪽 중 하나로 이동하고, 드래그하거나 방향키를 누르면 다시 자유 시점이 됩니다.',
    R(10, 62, 112, 80, {r: 14, fill: K.base, stroke: K.line}) + T(66, 108, '자유 시점', {size: 17, weight: 800, anchor: 'middle'}) +
    R(268, 30, 202, 144, {r: 14, fill: K.soft, stroke: K.softLine}) + chip(280, 50, '정면') + chip(372, 50, '후면') + chip(280, 100, '왼쪽') + chip(372, 100, '오른쪽') +
    T(369, 156, '관찰 방향 버튼', {size: 14, tone: 'accent', anchor: 'middle', weight: 700}) +
    L(126, 84, 262, 84, {c: 'violet', arrow: 'end', w: 3}) + T(194, 72, '버튼 누르기', {size: 15, anchor: 'middle'}) + T(194, 106, '약 0.2초 이동', {size: 14, tone: 'muted', anchor: 'middle', weight: 500}) +
    L(262, 130, 126, 130, {c: 'ink', arrow: 'end', w: 3}) + T(194, 152, '드래그 · 방향키', {size: 15, anchor: 'middle'}) +
    T(240, 202, '동작 줄이기를 켠 기기에서는 바로 바뀌어요', {size: 14.5, tone: 'muted', anchor: 'middle'}))
}

// ---------------------------------------------------------------- 6. 연주 위치
FIGURES['positions-strip'] = () => {
  const c = makeCtx('strip'), {T, L, C} = c, step = 360 / 10, cx = 60 + step * 3.5
  const letters = Array.from({length: 10}, (_, i) => `${i + 1}`).map((letter, i) => {
    const x = 60 + step * (i + 0.5)
    return i === 3 ? C(x, 214, 15, {fill: K.violet}) + T(x, 220, letter, {size: 17, weight: 800, tone: 'light', anchor: 'middle'}) : T(x, 220, letter, {size: 17, weight: 700, tone: 'muted', anchor: 'middle'})
  }).join('')
  return c.svg(480, 280, '연주 위치 1번부터 10번까지', '열 개 구멍 아래에 왼쪽부터 1에서 10까지 번호가 놓여 있고 4번이 처음 선택된 위치입니다.',
    L(60, 38, 420, 38, {c: 'muted', arrow: 'both', w: 2}) + T(60, 24, '연주자의 왼쪽', {size: 15, tone: 'muted'}) + T(420, 24, '연주자의 오른쪽', {size: 15, tone: 'muted', anchor: 'end'}) +
    frontFace(c, 40, 82) + mouth(c, cx, 130) + letters +
    T(240, 256, '4번은 처음 열었을 때 선택되어 있는 위치예요', {size: 15, tone: 'accent', anchor: 'middle'}) +
    T(240, 274, '후면 시점(연주자 기준)에서 본 방향이에요', {size: 14, tone: 'muted', anchor: 'middle', weight: 500}))
}

// ---------------------------------------------------------------- 7. 호흡 방향
FIGURES['breath-effect'] = () => {
  const c = makeCtx('effect'), {R, T, L, P, C} = c
  const button = (x, text, pressed) => R(x, 42, 76, 40, {r: 10, fill: pressed ? K.soft : K.paper, stroke: pressed ? K.softLine : K.line, sw: 2}) +
    T(x + 38, 68, text, {size: 16.5, weight: 800, anchor: 'middle', tone: pressed ? 'accent' : 'ink'})
  return c.svg(480, 262, '호흡 방향을 고르면 바뀌는 것', '날숨이나 들숨 버튼을 누르면 연주 설명의 문구가 바뀌고, 3D 장면에서는 볼이 조금 부풀거나 들어갑니다.',
    R(8, 8, 190, 104, {r: 14, fill: K.base, stroke: K.line}) + T(22, 31, '호흡 방향', {size: 14.5, tone: 'muted'}) + button(22, '날숨', true) + button(108, '들숨', false) +
    R(8, 154, 190, 96, {r: 14, fill: K.navy}) + C(103, 188, 24, {fill: K.skin, stroke: K.skinDark, sw: 2}) + P('M93 182 h6 M107 182 h6', {stroke: K.ink, sw: 2.5}) + P('M97 199 h12', {stroke: K.lipDark, sw: 4}) + P('M74 194 h-16 l6 -5 m-6 5 l6 5 M132 194 h16 l-6 -5 m6 5 l-6 5', {stroke: '#ffffff', sw: 2.5}) + T(103, 238, '3D 장면', {size: 14.5, tone: 'light', anchor: 'middle'}) +
    L(103, 114, 103, 148, {c: 'violet', dash: '5 5', arrow: 'end', w: 2}) + R(56, 122, 94, 22, {r: 11, fill: K.goodSoft}) + T(103, 138, '볼만 조금', {size: 14, tone: 'good', anchor: 'middle', weight: 800}) +
    L(202, 60, 252, 60, {c: 'violet', arrow: 'end', w: 3}) +
    R(256, 12, 216, 150, {r: 14, fill: K.paper, stroke: K.softLine, sw: 2}) + T(272, 38, '연주 설명', {size: 16, weight: 800, tone: 'accent'}) +
    T(272, 66, '관찰 위치 D · 입술 접촉', {size: 15, weight: 800}) + T(272, 90, '입에서 하모니카 쪽으로', {size: 14.5, tone: 'muted', weight: 500}) + T(272, 110, '숨을 내쉽니다.', {size: 14.5, tone: 'muted', weight: 500}) +
    R(268, 122, 192, 30, {r: 8, fill: K.soft}) + T(280, 142, '음 정보 · 검증 대기', {size: 14.5, tone: 'accent', weight: 700}) +
    T(364, 196, '글과 함께 볼도 움직여요', {size: 15, anchor: 'middle'}) + T(364, 220, '날숨에는 살짝 부풀고', {size: 14.5, tone: 'muted', anchor: 'middle', weight: 500}) + T(364, 240, '들숨에는 살짝 들어가요', {size: 14.5, tone: 'muted', anchor: 'middle', weight: 500}))
}

// ---------------------------------------------------------------- 8. 얼굴(머리) 투명도
FIGURES['transparency-layers'] = () => {
  const c = makeCtx('layers'), {R, T, C, P, L} = c
  const rows = [
    ['얼굴', '실사 → 윤곽 → 숨김 (0–100%)', 'warn', K.steelDark],
    ['입술', '항상 그대로 보여요', 'good', K.lip],
    ['손', '영향 없어요 · 숨김 버튼 사용', 'ink', K.skin],
    ['하모니카', '항상 그대로 보여요', 'good', K.steel]
  ]
  const body = rows.map(([name, status, tone, color], i) => {
    const y = 12 + i * 58
    return R(8, y, 464, 50, {r: 12, fill: K.paper, stroke: K.line}) +
      (i === 0 ? C(40, y + 25, 17, {fill: K.base, stroke: color, sw: 2.5, dash: '4 3'}) : i === 1 ? P(`M22 ${y + 25} a18 12 0 1 0 36 0 a18 12 0 1 0 -36 0`, {stroke: color, sw: 7}) : i === 2 ? R(24, y + 10, 32, 30, {r: 12, fill: color, stroke: K.skinDark, sw: 2}) : R(22, y + 12, 36, 26, {r: 6, fill: color, stroke: K.steelDark, sw: 2})) +
      T(78, y + 31, name, {size: 17, weight: 800}) + T(190, y + 31, status, {size: 15.5, tone})
  }).join('')
  return c.svg(480, 248, '투명도의 영향을 받는 것', '얼굴만 실사에서 윤곽으로, 다시 숨김으로 바뀌고 입술, 손, 하모니카는 투명도와 관계없이 그대로 보입니다.', body)
}
FIGURES['transparency-linked'] = () => {
  const c = makeCtx('linked'), {R, T, L, C, P} = c
  const slider = (x, y, value) => R(x, y, 200, 8, {r: 4, fill: K.line}) + R(x, y, 200 * value, 8, {r: 4, fill: K.violet}) + C(x + 200 * value, y + 4, 10, {fill: K.violet, stroke: '#fff', sw: 3})
  return c.svg(480, 244, '두 투명도 조절은 같은 값', '헤더의 얼굴 투명도 메뉴와 3D 카드 아래의 머리 투명도 슬라이더는 같은 값을 공유합니다.',
    R(8, 10, 270, 88, {r: 14, fill: K.base, stroke: K.line}) + T(24, 36, '헤더 · 얼굴 투명도', {size: 15.5, weight: 800}) + T(262, 36, '40%', {size: 15.5, weight: 800, tone: 'accent', anchor: 'end'}) + slider(30, 62, 0.4) +
    R(8, 146, 270, 88, {r: 14, fill: K.paper, stroke: K.line}) + T(24, 172, '3D 카드 · 머리 투명도', {size: 15.5, weight: 800}) + T(262, 172, '40%', {size: 15.5, weight: 800, tone: 'accent', anchor: 'end'}) + slider(30, 198, 0.4) +
    L(143, 102, 143, 142, {c: 'violet', arrow: 'both', w: 3}) +
    T(300, 80, '한쪽을 움직이면', {size: 16}) + T(300, 104, '다른 쪽도 따라 움직여요', {size: 16}) + T(300, 188, '입술은 두 경우 모두', {size: 15, tone: 'muted', weight: 500}) + T(300, 210, '그대로 보여요', {size: 15, tone: 'muted', weight: 500}))
}

// ---------------------------------------------------------------- 9. 손 동작
FIGURES['hands-modes'] = () => {
  const c = makeCtx('modes'), {R, T, P, C, L} = c
  const icon = (kind, x, y) => ({
    hidden: P(`M${x - 14} ${y} q14 -14 28 0 q-14 14 -28 0 M${x - 16} ${y + 12} l32 -24`, {sw: 2.5}),
    hold: P(`M${x - 14} ${y + 8} a14 14 0 0 1 28 0 z`, {fill: K.skin, stroke: K.skinDark, sw: 2}),
    open: P(`M${x - 14} ${y + 8} a14 14 0 0 1 22 -11`, {stroke: K.skinDark, sw: 4}),
    wah: L(x - 14, y, x + 14, y, {c: 'violet', arrow: 'both', w: 3}),
    manual: R(x - 15, y - 3, 30, 6, {r: 3, fill: K.line}) + C(x + 4, y, 8, {fill: K.violet, stroke: '#fff', sw: 2})
  })[kind]
  const rows = [['hidden', '숨김', '입술·취구를 가까이 보기'], ['hold', '잡기', '기본 자세 · 컵 닫힘'], ['open', '컵 열기', '컵을 열어 둠'], ['wah', '와와', '열고 닫기 반복'], ['manual', '직접 조절', '슬라이더로 0–100%']]
  return c.svg(480, 282, '손 동작 다섯 가지', '숨김, 잡기, 컵 열기, 와와, 직접 조절 다섯 가지 손 동작과 각각의 뜻입니다.',
    rows.map(([kind, name, text], i) => {
      const y = 8 + i * 54
      return R(8, y, 464, 46, {r: 12, fill: kind === 'hold' ? K.soft : K.paper, stroke: kind === 'hold' ? K.softLine : K.line}) + icon(kind, 40, y + 23) +
        T(76, y + 30, name, {size: 17, weight: 800}) + T(188, y + 30, text, {size: 15.5, tone: 'muted', weight: 500})
    }).join(''))
}
FIGURES['hands-roles'] = () => {
  const c = makeCtx('roles'), {R, T, L, P, C, TAG} = c
  return c.svg(480, 262, '두 손의 역할 개념도', '왼손은 하모니카를 잡고, 오른손은 하모니카 뒤를 감싸 컵을 만들어 여닫습니다.',
    TAG(8, 8) + C(240, 206, 30, {fill: K.skin, stroke: K.skinDark, sw: 2}) + T(240, 211, '얼굴', {size: 14.5, anchor: 'middle'}) + T(240, 116, '하모니카', {size: 15, tone: 'muted', anchor: 'middle'}) + R(206, 126, 68, 26, {r: 6, fill: K.steel, stroke: K.steelDark, sw: 2}) +
    R(60, 120, 84, 40, {r: 18, fill: K.skin, stroke: K.skinDark, sw: 2}) + L(146, 140, 206, 140, {c: 'ink', w: 3}) +
    T(102, 104, '왼손', {size: 17, weight: 800, anchor: 'middle'}) + T(102, 188, '하모니카를', {size: 15, anchor: 'middle'}) + T(102, 208, '잡아요', {size: 15, anchor: 'middle'}) +
    P('M330 96 q54 44 0 88', {stroke: K.skinDark, sw: 16}) + P('M330 96 q54 44 0 88', {stroke: K.skin, sw: 10}) + L(280, 140, 320, 140, {c: 'muted', dash: '4 4', w: 2}) +
    L(396, 96, 396, 184, {c: 'violet', arrow: 'both', w: 2.5}) + T(404, 104, '여닫기', {size: 15, tone: 'accent', weight: 800}) +
    T(366, 78, '오른손', {size: 17, weight: 800, anchor: 'middle'}) + T(372, 224, '뒤를 감싸 컵을', {size: 15, anchor: 'middle'}) + T(372, 244, '만들어요', {size: 15, anchor: 'middle'}))
}
FIGURES['hands-wah'] = () => {
  const c = makeCtx('wah'), {R, T, L, P} = c
  const plot = (y, speed, label) => {
    const period = 1 / speed, pts = []
    for (let t = 0; t <= 2.0001; t += 0.01) { const phase = (t / period) % 1; pts.push(`${n(180 + t * 140)} ${n(y + 50 - (1 - Math.abs(2 * phase - 1)) * 44)}`) }
    return L(180, y + 50, 460, y + 50, {c: 'muted', w: 1.5}) + T(8, y + 28, label[0], {size: 16, weight: 800}) + T(8, y + 50, label[1], {size: 14, tone: 'muted', weight: 500}) +
      P('M' + pts.join(' L'), {stroke: K.violet, sw: 3})
  }
  return c.svg(480, 262, '와와 속도에 따른 컵 열림 변화', '와와 속도가 0.5배, 1배, 2배일 때 컵이 열렸다 닫히는 주기가 각각 2초, 1초, 0.5초입니다.',
    plot(10, 0.5, ['0.5배', '2초에 한 번']) + plot(88, 1, ['1배', '1초에 한 번']) + plot(166, 2, ['2배', '0.5초에 한 번']) +
    T(180, 252, '0초', {size: 14, tone: 'muted', weight: 500}) + T(460, 252, '2초', {size: 14, tone: 'muted', anchor: 'end', weight: 500}) + T(320, 252, '시간 →', {size: 14, tone: 'muted', anchor: 'middle', weight: 500}))
}

// ---------------------------------------------------------------- 10. 악기 종류
FIGURES['instruments-compare'] = () => {
  const c = makeCtx('compare'), {R, T} = c
  const row = (x, y, count, rows, fill, dashed) => {
    const w = 208, step = (w - 20) / count
    let out = R(x, y, w, 54, {r: 9, fill, stroke: K.steelDark, sw: 2, dash: dashed ? '6 4' : undefined})
    for (let i = 0; i < count; i++) for (let j = 0; j < rows; j++) {
      const hx = x + 10 + step * (i + 0.5)
      out += R(hx - step * 0.33, y + (rows === 2 ? 13 + j * 17 : 18), step * 0.66, rows === 2 ? 11 : 18, {r: 2, fill: K.navy})
    }
    return out
  }
  const card = (y, name, lines, drawing) => R(8, y, 464, 104, {r: 14, fill: K.paper, stroke: K.line}) + drawing +
    T(246, y + 28, name, {size: 18, weight: 800}) + T(246, y + 52, lines[0], {size: 14.5, tone: 'muted', weight: 500}) +
    T(246, y + 72, lines[1], {size: 14.5, tone: 'muted', weight: 500}) + T(246, y + 92, lines[2], {size: 14.5, tone: 'muted', weight: 500})
  return c.svg(480, 460, '악기 종류 비교', '트레몰로는 12칸에 구멍 24개, 다이아토닉은 구멍 10개, 크로매틱은 구멍 12개와 버튼이 있고, 블루스는 다이아토닉과 같은 모델입니다.',
    card(8, '트레몰로', ['12칸 · 구멍 24개', '버튼 없음', '감싸기 · 양끝 잡기'], row(20, 33, 12, 2, K.steel)) +
    card(120, '다이아토닉', ['구멍 10개', '버튼 없음', '뒤를 감싸 컵 여닫기'], row(20, 145, 10, 1, K.steel)) +
    card(232, '크로매틱', ['구멍 12개', '누르면 반음 올라감', '버튼 잡기'], row(20, 257, 12, 1, K.gold) + R(228, 272, 10, 24, {r: 4, fill: K.gold, stroke: K.warn, sw: 2})) +
    card(344, '블루스', ['다이아토닉과 같은 모델', '(이름만 다른 별칭)', '손 동작도 같음'], row(20, 369, 10, 1, K.steel, true)))
}

// ---------------------------------------------------------------- 11. 문제 해결과 알아둘 점
FIGURES['help-motion'] = () => {
  const c = makeCtx('motion'), {T, L, P} = c
  const smooth = []
  for (let t = 0; t <= 0.22001; t += 0.01) { const u = t / 0.22, v = u * u * (3 - 2 * u); smooth.push(`${n(130 + t / 0.3 * 330)} ${n(86 - v * 60)}`) }
  return c.svg(480, 232, '동작 줄이기 설정의 차이', '기본에서는 관찰 방향이나 손 동작이 바뀔 때 약 0.2초 동안 부드럽게 움직이고, 동작 줄이기를 켜면 바로 바뀝니다.',
    T(8, 44, '기본', {size: 17, weight: 800}) + T(8, 68, '부드럽게 이동', {size: 14.5, tone: 'muted', weight: 500}) +
    L(130, 86, 460, 86, {c: 'muted', w: 1.5}) + P('M130 86 L' + smooth.join(' L') + ' L460 26', {stroke: K.violet, sw: 3.5}) +
    T(8, 142, '동작 줄이기', {size: 17, weight: 800}) + T(8, 166, '바로 바뀜', {size: 14.5, tone: 'muted', weight: 500}) +
    L(130, 182, 460, 182, {c: 'muted', w: 1.5}) + P('M130 182 L130 122 L460 122', {stroke: K.violet, sw: 3.5}) +
    T(130, 206, '누른 순간', {size: 14, tone: 'muted', weight: 500}) + T(460, 206, '약 0.3초 뒤', {size: 14, tone: 'muted', anchor: 'end', weight: 500}) +
    T(240, 226, '와와는 직접 누르면 이 설정에서도 반복돼요', {size: 14.5, tone: 'accent', anchor: 'middle'}))
}
FIGURES['help-status-chips'] = () => {
  const c = makeCtx('chips'), {R, T} = c
  const rows = [
    ['시각·조작 시제품', 190, K.warnSoft, '#d9b64f', 'warn', '형상과 조작을 먼저 다듬는 단계예요'],
    ['음 정보 · 검증 대기', 186, K.soft, K.softLine, 'accent', '음 이름은 자료 확인 뒤에 보여 줄 예정이에요'],
    ['연주자 기준 · 임시', 176, K.base, K.line, 'ink', '정면·후면·왼쪽·오른쪽 기준은 확정 전이에요'],
    ['규격 미확정', 128, K.base, K.line, 'ink', '구멍 수와 크기는 실제 제품과 다를 수 있어요']
  ]
  return c.svg(480, 286, '화면의 상태 표시 읽는 법', '시각·조작 시제품, 음 정보 검증 대기, 연주자 기준 임시, 규격 미확정 표시가 각각 무엇을 뜻하는지 보여 줍니다.',
    rows.map(([text, w, fill, stroke, tone, note], i) => {
      const y = 8 + i * 70
      return R(8, y, w, 32, {r: 16, fill, stroke, sw: 1.5}) + T(8 + w / 2, y + 22, text, {size: 15.5, weight: 800, anchor: 'middle', tone}) + T(12, y + 56, note, {size: 15, tone: 'muted', weight: 500})
    }).join(''))
}
FIGURES['help-keys'] = () => {
  const c = makeCtx('keymap'), {R, T} = c
  const keycaps = (x, y, labels) => {
    let cursor = x, out = ''
    for (const label of labels) {
      const w = label.length === 1 ? 34 : 14 + label.length * 9.5
      out += R(cursor, y, w, 30, {r: 7, fill: K.paper, stroke: K.ink, sw: 1.5}) + T(cursor + w / 2, y + 21, label, {size: 14.5, weight: 800, anchor: 'middle'})
      cursor += w + 6
    }
    return out
  }
  const rows = [
    [['Tab', 'Shift + Tab'], '다음 · 이전 조작으로 이동'],
    [['Enter', 'Space'], '버튼 누르기, 메뉴 열기'],
    [['←', '→', '↑', '↓'], '3D 장면에 포커스가 있을 때 장면 회전'],
    [['←', '→', 'Home', 'End'], '슬라이더 값 조절'],
    [['Esc'], '열린 메뉴와 매뉴얼 닫기']
  ]
  return c.svg(480, 306, '자주 쓰는 키보드 조작', 'Tab, Enter, Space, 방향키, Home과 End, Esc 키의 쓰임을 정리한 그림입니다.',
    rows.map(([labels, text], i) => keycaps(8, 6 + i * 60, labels) + T(8, 56 + i * 60, text, {size: 15, tone: 'muted', weight: 500})).join(''))
}

// 3D 장면이 보이지 않을 때 확인 순서
FIGURES['help-flow'] = () => {
  const c = makeCtx('hflow'), {R, T, B, L} = c
  const steps = [
    ['3D 다시 시도 누르기', '잠깐 끊긴 경우엔 여기서 풀려요'],
    ['페이지 새로 고침', '앱을 닫았다가 다시 열어도 돼요'],
    ['다른 브라우저·기기에서 열기', '3D를 지원하는 최신 브라우저로']
  ]
  let body = R(20, 8, 440, 48, {r: 12, fill: K.badSoft, stroke: K.bad, sw: 1.5}) +
    T(240, 38, "'3D 장면을 표시할 수 없습니다.' 안내가 보여요", {size: 16, weight: 800, anchor: 'middle'})
  steps.forEach(([title, sub], i) => {
    const y = 84 + i * 82
    body += L(240, y - 24, 240, y - 4, {c: 'violet', arrow: 'end', w: 2.5}) +
      (i > 0 ? T(256, y - 9, '안 되면', {size: 14.5, tone: 'muted', weight: 700}) : '') +
      R(20, y, 320, 56, {r: 12, fill: K.paper, stroke: K.line, sw: 1.5}) +
      B(48, y + 28, i + 1, {r: 15}) +
      T(74, y + 25, title, {size: 16, weight: 800}) +
      T(74, y + 44, sub, {size: 14.5, tone: 'muted', weight: 600}) +
      L(342, y + 28, 360, y + 28, {c: 'muted', arrow: 'end', w: 2}) +
      R(362, y + 8, 98, 40, {r: 20, fill: K.goodSoft, stroke: K.good, sw: 1.5}) +
      T(411, y + 33, '되면 끝', {size: 15, tone: 'good', weight: 800, anchor: 'middle'})
  })
  const y = 84 + 3 * 82
  body += L(240, y - 24, 240, y - 4, {c: 'violet', arrow: 'end', w: 2.5}) + T(256, y - 9, '그래도 안 되면', {size: 14.5, tone: 'muted', weight: 700}) +
    R(20, y, 440, 62, {r: 12, fill: K.soft, stroke: K.softLine, sw: 1.5}) +
    T(240, y + 26, '3D 없이도 연주 위치·호흡 설명은 쓸 수 있어요', {size: 16, weight: 800, anchor: 'middle'}) +
    T(240, y + 48, '환경을 바꾼 뒤에는 3D 다시 시도를 눌러 보세요', {size: 14.5, tone: 'muted', weight: 600, anchor: 'middle'})
  return c.svg(480, y + 74, '3D 장면이 보이지 않을 때 확인하는 순서',
    "'3D 장면을 표시할 수 없습니다.' 안내가 보이면 먼저 3D 다시 시도를 누르고, 안 되면 페이지를 새로 고치고, 그래도 안 되면 다른 브라우저나 기기에서 엽니다. 어느 단계에서든 풀리면 끝이고, 3D 없이도 연주 위치와 호흡 설명은 쓸 수 있습니다.",
    body)
}

// ---------------------------------------------------------------- 12. 수업에서 활용하기
const lesson = (name, rows) => () => {
  const c = makeCtx(name), {R, T, B, L} = c
  return c.svg(480, 230, '수업 활용 예시의 진행 순서', rows.map(([a, b], i) => `${i + 1}단계 ${a} ${b}`).join(', '),
    rows.map(([label, detail], i) => {
      const y = 6 + i * 56
      return R(8, y, 464, 44, {r: 12, fill: i === rows.length - 1 ? K.soft : K.paper, stroke: i === rows.length - 1 ? K.softLine : K.line}) + B(34, y + 22, i + 1, {r: 13}) +
        T(60, y + 28, label, {size: 16.5, weight: 800}) + T(172, y + 28, detail, {size: 15.5, tone: 'muted', weight: 500}) +
        (i < rows.length - 1 ? L(34, y + 48, 34, y + 54, {c: 'violet', arrow: 'end', w: 2.5}) : '')
    }).join(''))
}
FIGURES['lesson-lips'] = lesson('lipsflow', [['손 동작', '숨김'], ['관찰 방향', '후면'], ['연주 위치', '1번에서 10번까지 차례로'], ['호흡 방향', '날숨과 들숨 비교']])
FIGURES['lesson-cup'] = lesson('cupflow', [['관찰 방향', '오른쪽'], ['손 동작', '잡기'], ['손 동작', '컵 열기'], ['손 동작', '와와 · 속도 바꾸기']])
FIGURES['lesson-compare'] = lesson('compareflow', [['악기 종류', '다이아토닉'], ['관찰 방향', '후면 · 구멍 모양 보기'], ['악기 종류', '크로매틱으로 바꾸기'], ['연주 위치', '새로 고르기']])

// ---------------------------------------------------------------- 실제 화면 캡처 (번호 표시 포함)
FIGURES['stage-parts'] = () => markedShot('first-screen', '처음 열었을 때의 3D 관찰 장면. 위쪽에 제목과 시점 표시, 아래쪽에 조작 안내와 입술 범례가 있습니다.', [
  {name: 'title', text: '장면 제목'},
  {name: 'badge', text: '시점 표시: 자유 시점, 정면, 후면, 왼쪽, 오른쪽'},
  {name: 'hint', text: '조작 안내: 드래그나 방향키로 회전'},
  {name: 'legend', text: '입술 범례: 장면 속 입술의 색'}
])
FIGURES['screen-map'] = () => markedShot('screen-map', '데스크톱 화면 전체. 위에 헤더, 그 아래에 3D 장면과 컨트롤, 맨 아래에 악기 종류가 있습니다.', [
  {name: 'menus', text: '학습 메뉴 네 개: 얼굴 투명도, 연주 위치, 호흡 방향, 연주 설명'},
  {name: 'actions', text: '사용 안내와 매뉴얼 버튼'},
  {name: 'stage', text: '3D 관찰 장면', badgeAt: 0.62},
  {name: 'headSlider', text: '머리 투명도: 실사, 윤곽, 숨김', badgeAt: 0.62},
  {name: 'hands', text: '손 동작', badgeAt: 0.62},
  {name: 'play', text: '도레미 연주', badgeAt: 0.62},
  {name: 'views', text: '관찰 방향 버튼', badgeAt: 0.62},
  {name: 'intro', text: '제목과 상태 표시', badgeAt: 0.62},
  {name: 'instruments', text: '악기 종류', badgeAt: 0.62},
  {name: 'guide', text: '관찰 기준과 자료 안내(접힘)', badgeAt: 0.62}
])
FIGURES['screen-mobile'] = () => markedShot('screen-mobile', '휴대폰 화면 전체. 헤더, 3D 장면, 머리 투명도, 손 동작, 관찰 방향, 제목, 악기 종류가 위에서 아래로 쌓여 있습니다.', [
  {name: 'header', text: '헤더: 학습 메뉴와 매뉴얼 버튼'},
  {name: 'stage', text: '3D 관찰 장면'},
  {name: 'headSlider', text: '머리 투명도'},
  {name: 'hands', text: '손 동작'},
  {name: 'views', text: '관찰 방향'},
  {name: 'intro', text: '제목과 상태 표시'},
  {name: 'instruments', text: '악기 종류'},
  {name: 'guide', text: '관찰 기준과 자료 안내'}
])
FIGURES['ui-header'] = () => markedShot('ui-header', '휴대폰 폭의 헤더. 로고, 사용 안내 아이콘, 매뉴얼 버튼, 학습 메뉴 네 개가 있습니다.', [
  {name: 'brand', text: '로고: 누르면 맨 위로 이동'},
  {name: 'menu-transparency', text: '얼굴 투명도 메뉴 (현재 값 표시)'},
  {name: 'menu-position', text: '연주 위치 메뉴'},
  {name: 'menu-breath', text: '호흡 방향 메뉴'},
  {name: 'menu-explain', text: '연주 설명 메뉴'},
  {name: 'help', text: '사용 안내: 아래쪽 안내 영역을 엽니다'},
  {name: 'manual', text: '매뉴얼: 이 안내서를 엽니다'}
])
FIGURES['menu-transparency'] = () => markedShot('menu-transparency', '얼굴 투명도 메뉴를 연 모습. 슬라이더가 40퍼센트에 있습니다.', [
  {name: 'value', text: '현재 투명도 값'}, {name: 'slider', text: '슬라이더: 0%는 실사, 100%는 숨김'},
  {name: 'labels', text: '0% · 50% · 100%의 뜻'}, {name: 'hint', text: '입술은 항상 보이고 뒤에서는 윤곽이 된다는 안내'}
])
FIGURES['menu-position'] = () => markedShot('menu-position', '연주 위치 메뉴를 연 모습. 관찰 위치 D가 선택되어 있습니다.', [
  {name: 'value', text: '현재 위치 (D)'}, {name: 'select', text: '위치 선택 상자: A부터 G까지'}
])
FIGURES['menu-breath'] = () => markedShot('menu-breath', '호흡 방향 메뉴를 연 모습. 날숨 버튼이 눌려 있습니다.', [
  {name: 'value', text: '현재 호흡 방향'}, {name: 'blow', text: '날숨 · 불기'}, {name: 'draw', text: '들숨 · 들이마시기'}, {name: 'hint', text: '선택 방법 안내'}
])
FIGURES['menu-explain'] = () => markedShot('menu-explain', '연주 설명 메뉴를 연 모습. 선택한 위치와 호흡의 설명, 음 정보 상태가 보입니다.', [
  {name: 'position', text: '선택한 위치와 입술 접촉'}, {name: 'breath', text: '호흡 방향 설명'}, {name: 'result', text: '음 정보 상태: 지금은 검증 대기'}
])
FIGURES['ui-head-slider'] = () => markedShot('ui-head-slider', '3D 카드 아래의 머리 투명도 영역. 실사, 윤곽, 숨김 버튼 아래에 슬라이더가 있고 40퍼센트로 놓여 있습니다.', [
  {name: 'label', text: '이름과 안내: 입술은 제외'}, {name: 'value', text: '현재 값'}, {name: 'looks', text: '버튼: 실사, 윤곽, 숨김'}, {name: 'slider', text: '슬라이더'}, {name: 'help', text: '0% · 50% · 100%의 뜻'}
])
FIGURES['ui-hand-control'] = () => markedShot('ui-hand-control', '손 동작 영역. 잡기 버튼이 눌려 있고 컵 열림과 와와 속도 슬라이더가 있습니다.', [
  {name: 'heading', text: '이름과 현재 동작'}, {name: 'modes', text: '동작 버튼: 숨김, 잡기, 컵 열기, 와와'},
  {name: 'openness', text: '컵 열림 슬라이더 (직접 조절)'}, {name: 'speed', text: '와와 속도 슬라이더'}, {name: 'note', text: '지금 동작의 설명'}
])
FIGURES['ui-hand-control-chromatic'] = () => markedShot('ui-hand-control-chromatic', '크로매틱을 고른 상태의 손 동작 영역. 버튼 누르기 아래에 숨김과 잡기 버튼이 있고, 컵 동작은 꺼져 있습니다.', [
  {name: 'status', text: '지금 동작'}, {name: 'slide', text: '버튼 누르기'}, {name: 'modes', text: '숨김, 잡기'}, {name: 'note', text: '지금 잡기의 설명'}
])
FIGURES['ui-view-bar'] = () => markedShot('ui-view-bar', '관찰 방향 버튼 줄. 후면 버튼이 눌려 있습니다.', [
  {name: 'title', text: '이름과 기준: 연주자 기준, 임시', right: 6}, {name: 'front', text: '정면', badge: 'below'},
  {name: 'back', text: '후면 (지금 선택됨)', badge: 'below'}, {name: 'left', text: '왼쪽', badge: 'below'}, {name: 'right', text: '오른쪽', badge: 'below'}
])
FIGURES['ui-instruments'] = () => markedShot('ui-instruments', '악기 종류 영역. 다이아토닉이 선택되어 있습니다.', [
  {name: 'group', text: '악기 버튼: 트레몰로, 다이아토닉, 크로매틱, 블루스'}, {name: 'status', text: '모델 상태: 조성과 강사 확인 전 표시'}
])
FIGURES['ui-instruments-blues'] = () => markedShot('ui-instruments-blues', '블루스를 고른 모습. 별칭이라는 안내가 나옵니다.', [
  {name: 'blues', text: '선택한 블루스 버튼'}, {name: 'status', text: '다이아토닉의 별칭이라는 안내'}
])
FIGURES['ui-model-error'] = () => markedShot('ui-model-error', '악기 모델을 불러오지 못했을 때의 악기 종류 영역. 다시 시도 버튼이 보입니다.', [
  {name: 'status', text: '실패 안내와 이전 모델 표시 중이라는 알림'}, {name: 'retry', text: '다시 시도'}
])
FIGURES['ui-fallback'] = () => markedShot('ui-fallback', '3D 장면을 표시하지 못할 때의 대체 화면. 3D 다시 시도 버튼이 있습니다.', [
  {name: 'message', text: '이유 안내'}, {name: 'retry', text: '3D 다시 시도', badge: 'below'}
])

// ---------------------------------------------------------------- 실제 3D 장면 비교
FIGURES['scene-drag'] = () => compare([
  {shot: 'first-screen', label: '처음 (자유 시점)', alt: '처음 열었을 때의 3D 장면'},
  {shot: 'drag-right', label: '오른쪽으로 140픽셀 끈 뒤', alt: '장면을 오른쪽으로 끌어 돌린 뒤의 3D 장면. 연주자의 비스듬한 뒤쪽에서 구멍과 입술 안쪽이 보입니다.'}
], 2)
FIGURES['scene-pitch-shots'] = () => compare([
  {shot: 'scene-above', label: '↑ 위에서 본 모습', alt: '위쪽에서 내려다본 3D 장면'},
  {shot: 'scene-below', label: '↓ 아래에서 본 모습', alt: '아래쪽에서 올려다본 3D 장면'}
], 2)
FIGURES['views-presets'] = () => compare([
  {shot: 'view-front', label: '정면', alt: '정면에서 본 얼굴과 하모니카. 구멍 반대쪽이 보입니다.'},
  {shot: 'view-back', label: '후면', alt: '연주자 뒤에서 본 하모니카. 얼굴은 윤곽으로 바뀌고 구멍과 입술 안쪽이 보입니다.'},
  {shot: 'view-left', label: '왼쪽', alt: '연주자의 왼쪽에서 본 얼굴과 하모니카의 옆모습'},
  {shot: 'view-right', label: '오른쪽', alt: '연주자의 오른쪽에서 본 얼굴과 하모니카의 옆모습'}
], 2)
FIGURES['positions-shots'] = () => compare([
  {shot: 'pos-a', label: '1번', alt: '입술이 1번 구멍에 닿은 후면 장면'},
  {shot: 'pos-d', label: '4번 (처음 값)', alt: '입술이 4번 구멍에 닿은 후면 장면'},
  {shot: 'pos-g', label: '10번', alt: '입술이 10번 구멍에 닿은 후면 장면'}
], 3)
FIGURES['transparency-steps'] = () => compare([
  {shot: 'transp-0', label: '0% · 실사', alt: '피부와 머리카락이 있는 실사 얼굴이 보이는 장면'},
  {shot: 'transp-30', label: '30%', alt: '피부가 옅어지면서 얼굴 윤곽이 드러나는 장면'},
  {shot: 'transp-50', label: '50% · 윤곽', alt: '얼굴이 윤곽으로만 보이는 장면'},
  {shot: 'transp-100', label: '100% · 숨김', alt: '얼굴이 사라지고 손과 하모니카만 남은 장면'}
], 2)
FIGURES['hands-cup-steps'] = () => compare([
  {shot: 'hand-hold', label: '0% · 잡기', alt: '컵이 닫힌 손 모양'},
  {shot: 'cup-50', label: '50% · 직접 조절', alt: '컵이 반쯤 열린 손 모양'},
  {shot: 'hand-open', label: '100% · 컵 열기', alt: '컵이 완전히 열린 손 모양'}
], 3)
FIGURES['hands-framing'] = () => compare([
  {shot: 'frame-hidden', label: '손 숨김: 입술과 하모니카를 가까이', alt: '손을 숨긴 오른쪽 시점. 입술과 하모니카가 크게 보입니다.'},
  {shot: 'hand-hold', label: '손 표시: 얼굴과 두 손까지 담음', alt: '손을 보인 오른쪽 시점. 화면이 물러나 얼굴과 두 손이 모두 보입니다.'}
], 2)
FIGURES['hands-occlusion'] = () => compare([
  {shot: 'occlusion-hold', label: '정면 · 잡기: 손이 입술을 가려요', alt: '정면에서 손이 얼굴과 입술을 가린 장면'},
  {shot: 'occlusion-hidden', label: '정면 · 숨김: 입술이 보여요', alt: '정면에서 손을 숨겨 하모니카 위아래로 입술이 보이는 장면'}
], 2)
FIGURES['instruments-shots'] = () => compare([
  {shot: 'inst-tremolo', label: '트레몰로 · 12칸', alt: '구멍이 두 줄로 난 24홀 트레몰로'},
  {shot: 'inst-diatonic', label: '다이아토닉 · 10번', alt: '구멍 열 개가 있는 다이아토닉'},
  {shot: 'inst-chromatic', label: '크로매틱 · 12번', alt: '구멍 열두 개와 오른쪽 끝 버튼이 있는 크로매틱'}
], 3)
