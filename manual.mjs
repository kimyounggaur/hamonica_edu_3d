// 온라인 매뉴얼 뷰어. 헤더의 매뉴얼 버튼을 처음 누를 때 app.mjs가 불러온다.
// 본문은 manual-content.mjs, 그림은 manual-figures.mjs에 있고, 여기서는 화면과 주소·초점만 다룬다.
import {CHAPTERS} from './manual-content.mjs'
import {FIGURES, esc} from './manual-figures.mjs'

const NOTE_LABELS = {tip: '팁', info: '참고', warn: '주의'}
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#icon-${name}"/></svg>`

/** "직접 해 보기" 버튼이 가리키는 실제 컨트롤. 아이디는 index.html에 있어야 한다. */
export const TARGETS = {
  'menu-transparency': {id: 'menu-transparency', menu: true},
  'menu-position': {id: 'menu-position', menu: true},
  'menu-breath': {id: 'menu-breath', menu: true},
  'menu-explain': {id: 'menu-explain', menu: true},
  'head-transparency': {id: 'head-transparency', flash: '.head-transparency-control'},
  'hand-control': {id: 'hand-control', focus: 'button:not(:disabled), input:not(:disabled)'},
  'view-bar': {id: 'view-bar', focus: 'button[aria-pressed="true"], button'},
  categories: {id: 'categories', focus: 'button[aria-pressed="true"], button'},
  viewer: {id: 'viewer'}
}

/** 글 안의 **굵게**와 [[키]]만 바꾼다. 먼저 이스케이프하므로 다른 태그는 쓸 수 없다. */
export const inline = text => esc(text)
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\[\[(.+?)\]\]/g, '<kbd>$1</kbd>')

const figureNumbers = new Map()
for (const chapter of CHAPTERS) for (const block of chapter.blocks) if (block.t === 'figure') figureNumbers.set(block.id, figureNumbers.size + 1)
export const FIGURE_COUNT = figureNumbers.size
export const CHAPTER_COUNT = CHAPTERS.length

const renderTable = ({head, rows}) => {
  const labels = head.map(text => esc(text.replace(/\*\*/g, '')))
  const cells = row => row.map((text, i) => i === 0
    ? `<th scope="row">${inline(text)}</th>`
    : `<td data-label="${labels[i]}">${inline(text)}</td>`).join('')
  return `<div class="table-wrap"><table><thead><tr>${head.map(text => `<th scope="col">${inline(text)}</th>`).join('')}</tr></thead>` +
    `<tbody>${rows.map(row => `<tr>${cells(row)}</tr>`).join('')}</tbody></table></div>`
}

const renderTry = ({buttons}) => `<div class="try"><p class="try-title">직접 해 보기</p><div class="try-buttons">` +
  buttons.map(({target, label}) => `<button type="button" class="try-button" data-target="${esc(target)}"><span>${esc(label)}</span>${icon('next')}</button>`).join('') +
  `</div><p class="try-hint">누르면 매뉴얼이 닫히고 해당 컨트롤이 강조됩니다.</p></div>`

const renderPager = index => {
  const prev = CHAPTERS[index - 1], next = CHAPTERS[index + 1]
  const left = prev
    ? `<button type="button" class="pager-button pager-prev" data-chapter="${prev.id}">${icon('prev')}<span><small>이전 장</small>${esc(prev.title)}</span></button>`
    : '<span></span>'
  const right = next
    ? `<button type="button" class="pager-button pager-next" data-chapter="${next.id}"><span><small>다음 장</small>${esc(next.title)}</span>${icon('next')}</button>`
    : `<button type="button" class="pager-button pager-next" data-close><span><small>마지막 장입니다</small>앱으로 돌아가기</span>${icon('close')}</button>`
  return `<nav class="manual-pager" aria-label="장 이동">${left}${right}</nav>`
}

const renderBlock = (block, chapter, counter) => {
  switch (block.t) {
    case 'p': return `<p>${inline(block.text)}</p>`
    case 'h3': return `<h3 id="${chapter.id}-${++counter.section}">${inline(block.text)}</h3>`
    case 'figure': return `<figure class="fig" data-figure="${esc(block.id)}"><div class="fig-body">${FIGURES[block.id]()}</div>` +
      `<figcaption><b>그림 ${figureNumbers.get(block.id)}</b> ${inline(block.cap)}</figcaption></figure>`
    case 'list': return `<ul>${block.items.map(item => `<li>${inline(item)}</li>`).join('')}</ul>`
    case 'steps': return `<ol class="steps">${block.items.map(item => `<li>${inline(item)}</li>`).join('')}</ol>`
    case 'note': return `<aside class="note note-${block.kind}"><strong>${NOTE_LABELS[block.kind]}</strong><p>${inline(block.text)}</p></aside>`
    case 'table': return renderTable(block)
    case 'try': return renderTry(block)
    default: throw new Error(`알 수 없는 매뉴얼 블록: ${block.t}`)
  }
}

/** 한 장의 HTML. DOM을 쓰지 않아 Node에서도 시험할 수 있다. */
export function renderChapter(index) {
  const chapter = CHAPTERS[index]
  const counter = {section: 0}
  return `<header class="chapter-head"><p class="chapter-no">${index + 1} / ${CHAPTERS.length}장</p>` +
    `<h2 id="manual-chapter-title" tabindex="-1">${esc(chapter.title)}</h2><p class="chapter-lead">${inline(chapter.lead)}</p></header>` +
    chapter.blocks.map(block => renderBlock(block, chapter, counter)).join('\n') + renderPager(index)
}

export const renderToc = () => `<ol>${CHAPTERS.map((chapter, i) =>
  `<li><a href="#manual-${chapter.id}" data-chapter="${chapter.id}"><span class="toc-no">${i + 1}</span><span>${esc(chapter.title)}</span></a></li>`).join('')}</ol>`

/** 처음 불러온 사진 지도. 단독 HTML에서는 data URL이 들어 있고, 서버에서는 없다. */
function readOfflineImages(doc) {
  const source = doc.getElementById('offline-manual')
  if (!source) return null
  try { return JSON.parse(source.textContent) } catch { return null }
}

const imageSource = (images, file) => {
  let entry = images?.[file]
  if (typeof entry === 'string' && entry.startsWith('=')) entry = images[entry.slice(1)]
  return typeof entry === 'string' ? `data:image/webp;base64,${entry}` : `./assets/manual/${file}`
}

const HASH = /^#manual(?:-([a-z]+))?$/
const parseHash = () => {
  const found = HASH.exec(location.hash)
  return found ? {id: found[1] ?? null} : null
}
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

/**
 * 매뉴얼 창을 만들고 {open, close, dispose}를 돌려준다.
 * opener: 헤더의 매뉴얼 버튼(닫을 때 초점이 돌아온다), signal: 앱 수명 신호.
 */
export function createManual({opener, signal}) {
  const doc = opener.ownerDocument
  const root = doc.documentElement
  const images = readOfflineImages(doc)
  const dialog = doc.createElement('dialog')
  dialog.className = 'manual'
  dialog.id = 'manual'
  dialog.setAttribute('aria-labelledby', 'manual-title')
  dialog.innerHTML = `<div class="manual-frame">
    <div class="manual-bar">
      <button type="button" class="manual-toc-toggle" aria-expanded="false" aria-controls="manual-toc">${icon('list')}<span>목차</span></button>
      <p class="manual-title" id="manual-title">하모니카 3D 매뉴얼</p>
      <button type="button" class="manual-close" aria-label="매뉴얼 닫기">${icon('close')}<span>닫기</span></button>
    </div>
    <div class="manual-body">
      <nav class="manual-toc" id="manual-toc" aria-label="매뉴얼 목차">${renderToc()}</nav>
      <article class="manual-article" id="manual-article"></article>
    </div>
  </div>`
  doc.body.append(dialog)
  const article = dialog.querySelector('.manual-article')
  const toc = dialog.querySelector('.manual-toc')
  const tocToggle = dialog.querySelector('.manual-toc-toggle')

  let current = 0
  let pushed = false
  let pending = null
  // 열 때마다 1씩 올라가는 번호. 지난 닫기가 걸어 둔 보조 타이머가 그 뒤에 새로 연 매뉴얼을 닫지 않게 한다.
  let session = 0

  const setToc = open => {
    dialog.classList.toggle('toc-open', open)
    tocToggle.setAttribute('aria-expanded', String(open))
  }
  const hashFor = id => `#manual-${id}`
  const stripHash = () => {
    try { history.replaceState(history.state, '', location.pathname + location.search) } catch { /* 주소를 바꿀 수 없는 환경 */ }
  }

  function show(id, {focus = true} = {}) {
    const index = CHAPTERS.findIndex(chapter => chapter.id === id)
    if (index < 0) return false
    current = index
    article.innerHTML = renderChapter(index)
    for (const img of article.querySelectorAll('img[data-shot]')) {
      img.addEventListener('error', () => img.classList.add('is-broken'), {once: true})
      img.src = imageSource(images, img.dataset.shot)
    }
    for (const link of toc.querySelectorAll('a')) {
      if (link.dataset.chapter === id) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
    article.scrollTop = 0
    setToc(false)
    if (focus) article.querySelector('#manual-chapter-title')?.focus({preventScroll: true})
    return true
  }

  function go(id) {
    if (!show(id)) return
    if (dialog.open) {
      try { history.replaceState(history.state, '', hashFor(id)) } catch { /* 주소를 바꿀 수 없는 환경 */ }
    }
  }

  // fromHash: 주소의 #manual 로 열린 경우. viaHistory: 그중 앞으로 가기·주소 직접 입력처럼 기록에 항목이 새로 생긴 경우
  // (처음 접속 주소의 해시로 열었다면 항목을 만들지 않았으므로 닫을 때 해시만 지운다).
  function open(id, {fromHash = false, viaHistory = false} = {}) {
    if (dialog.open) { if (id) go(id); return }
    show(CHAPTERS.some(chapter => chapter.id === id) ? id : CHAPTERS[current].id, {focus: false})
    root.classList.add('manual-open')
    dialog.showModal()
    session += 1
    if (fromHash) pushed = viaHistory
    else {
      try { history.pushState({manual: true}, '', hashFor(CHAPTERS[current].id)); pushed = true } catch { pushed = false }
    }
    article.querySelector('#manual-chapter-title')?.focus({preventScroll: true})
  }

  function close(action) {
    if (action) pending = action
    if (!dialog.open) {
      if (pending) { const run = pending; pending = null; setTimeout(run, 40) }
      return
    }
    if (pushed) {
      pushed = false
      const mine = session
      history.back()
      // popstate가 오지 않는 환경을 위한 보조 닫기. 그 사이 다시 열었다면(번호가 달라짐) 건드리지 않는다.
      setTimeout(() => { if (dialog.open && session === mine) dialog.close() }, 350)
    } else {
      if (parseHash()) stripHash()
      dialog.close()
    }
  }

  function flash(element) {
    element.classList.remove('manual-flash')
    void element.offsetWidth
    element.classList.add('manual-flash')
    setTimeout(() => element.classList.remove('manual-flash'), 2200)
  }

  function tryTarget(key) {
    const target = TARGETS[key]
    if (!target) return
    close(() => {
      const element = doc.getElementById(target.id)
      if (!element) return
      if (target.menu) element.open = true
      element.scrollIntoView({block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth'})
      const focusable = target.menu ? element.querySelector('summary') : target.focus ? element.querySelector(target.focus) : element
      focusable?.focus({preventScroll: true})
      flash(target.flash ? element.closest(target.flash) ?? element : element)
    })
  }

  dialog.addEventListener('click', event => {
    const control = event.target.closest('button, a')
    if (!control || !dialog.contains(control)) return
    if (control.dataset.chapter) { event.preventDefault(); go(control.dataset.chapter) }
    else if (control.matches('.manual-close, [data-close]')) close()
    else if (control.matches('.manual-toc-toggle')) setToc(!dialog.classList.contains('toc-open'))
    else if (control.dataset.target) tryTarget(control.dataset.target)
  }, {signal})
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() }, {signal})
  dialog.addEventListener('close', () => {
    root.classList.remove('manual-open')
    setToc(false)
    const run = pending
    pending = null
    if (run) setTimeout(run, 40)
    else if (opener.isConnected) opener.focus({preventScroll: true})
  }, {signal})
  window.addEventListener('popstate', () => {
    const target = parseHash()
    if (dialog.open) {
      if (!target) { pushed = false; dialog.close() }
      else if (target.id && target.id !== CHAPTERS[current].id) show(target.id)
    } else if (target) {
      open(target.id, {fromHash: true, viaHistory: true})
    }
  }, {signal})

  const dispose = () => {
    if (dialog.open) dialog.close()
    root.classList.remove('manual-open')
    dialog.remove()
  }
  signal?.addEventListener('abort', dispose, {once: true})
  return {open, close, dispose, get isOpen() { return dialog.open }}
}
