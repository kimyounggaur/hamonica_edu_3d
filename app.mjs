import {BREATHS, CATEGORIES, GRIPS, HAND_MODES, HEAD_LOOKS, createStudy, getGrip, getHandView, getLearningResult, getPosition, headLookName, supportsHands, validateModel} from './domain.mjs'
import {loadFace} from './face.mjs'
import {loadHandAsset} from './hands.mjs'
import {INSTRUMENTS, loadInstrument} from './instruments.mjs'
import {LEAD, NOTE_CATALOG, TEMPO, createPlayer, findNoteById, findNoteStep, parseNoteShortcut, scaleSteps, unsupportedNoteReason} from './play.mjs'
import {Viewer} from './scene.mjs'
import {Reeds} from './sound.mjs'

const node = id => document.getElementById(id)
const app = node('app')
let canvas = node('viewer')
const modelStatus = node('model-status')
const modelRetry = node('model-retry')
const sceneMessage = node('scene-message')
const fallback = node('fallback')
const viewerRetry = node('viewer-retry')
const slider = node('transparency')
const sliderValue = node('transparency-value')
const headSlider = node('head-transparency')
const headSliderValue = node('head-transparency-value')
const positions = node('position')
const positionLabel = node('learning-position')
const breathExplanation = node('learning-breath')
const resultLabel = node('note-label')
const resultBody = node('learning-result')
const learningLive = node('learning-live')
const manualButton = node('manual-open')
const stateSummary = node('state-summary')
const lookButtons = [...document.querySelectorAll('[data-look]')]
const handButtons = [...document.querySelectorAll('[data-hand]')]
const handOpenness = node('hand-openness')
const handSpeed = node('hand-speed')
const gripButtons = [...document.querySelectorAll('[data-grip]')]
const gripGroup = node('hand-grips')
const slideButton = node('slide-button')
const playButtons = [...document.querySelectorAll('[data-scale]')]
const playStop = node('play-stop')
const playTempo = node('play-tempo')
const playSound = node('play-sound')
const playNow = node('play-now')
const playOctaveLabel = node('play-octave-label')
const noteModeButtons = [...document.querySelectorAll('[data-note-mode]')]
const noteKeysLow = node('note-keys-low')
const noteKeysHigh = node('note-keys-high')
const noteKeysSharp = node('note-keys-sharp')
const noteSharpRows = [...document.querySelectorAll('.note-sharp-row')]
const noteFeedback = node('note-feedback')
const categoryButtons = [...document.querySelectorAll('[data-category]')]
const presetButtons = [...document.querySelectorAll('[data-view]:is(button)')]
const breathButtons = {blow: node('breath-blow'), draw: node('breath-draw')}
const viewNames = {free: '자유 시점', front: '정면', back: '후면', left: '왼쪽', right: '오른쪽'}
const resultNames = {unknown: '음 정보 · 검증 대기', unsupported: '음 정보 · 지원하지 않음', silent: '음 정보 · 무음', pitches: '검증된 음명과 옥타브'}
const SOLFEGE = {C: '도', D: '레', E: '미', F: '파', G: '솔', A: '라', B: '시'}
const pitchName = ({noteName, accidental = '', octave}) => `${SOLFEGE[noteName]}${accidental.replaceAll('#', '♯')}${octave} (${noteName}${accidental}${octave})`
const resultName = result => result.kind === 'pitches' && result.verificationStatus !== 'checked' ? '계이름 · 강사 확인 전' : resultNames[result.kind]

let viewer = null
let viewerFailure = false
let renderedModel = null
let sceneModel = null
let scenePosition
let sceneTransparency
let lastState = null
const handAssets = new Map() // by grip: undefined not asked, null loading, false failed, else the asset
const instruments = []
let handFailed = false // the skin or the GPU program, which all grips share
let face = null
let files = null
let small = false
const lifecycle = new AbortController()
let viewerKeys = new AbortController()
let activeNoteMode = 'high'
let sharpOctave = 5
let noteFeedbackText = ''
let noteFeedbackWarn = false
let noteHoldTimer = null
const activeScaleOctave = () => activeNoteMode === 'low' ? 4 : activeNoteMode === 'high' ? 5 : sharpOctave

function createNoteButton(note, shortcut) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'note-key'
  button.dataset.noteId = note.id
  button.setAttribute('aria-pressed', 'false')
  button.setAttribute('aria-label', `${note.solfege} (${note.id}), ${shortcut}`)
  const solfege = document.createElement('strong')
  solfege.textContent = note.solfege
  const pitch = document.createElement('span')
  pitch.className = 'note-key-pitch'
  pitch.textContent = note.id
  const kbd = document.createElement('kbd')
  kbd.textContent = shortcut
  button.append(solfege, pitch, kbd)
  return button
}

for (const note of NOTE_CATALOG.low) noteKeysLow.append(createNoteButton(note, `Ctrl+${note.digit}`))
for (const note of NOTE_CATALOG.high) noteKeysHigh.append(createNoteButton(note, `Shift+${note.digit}`))
for (const row of noteSharpRows) {
  const octave = Number(row.dataset.sharpOctave)
  const container = row.querySelector('.note-keys')
  const list = octave === 4 ? NOTE_CATALOG.sharp4 : NOTE_CATALOG.sharp5
  const prefix = octave === 4 ? 'Ctrl+Alt+' : 'Shift+Alt+'
  for (const note of list) container.append(createNoteButton(note, `${prefix}${note.digit}`))
}
const noteButtons = [...document.querySelectorAll('[data-note-id]')]

function clearNoteHold() {
  if (noteHoldTimer !== null) {
    clearTimeout(noteHoldTimer)
    noteHoldTimer = null
  }
}

function renderNotePad(state) {
  const {model, loadState, positionId, breath, mechanismState} = state
  const ready = loadState === 'ready' && Boolean(model)
  const scaleOctave = activeScaleOctave()
  setText(playOctaveLabel, activeNoteMode === 'sharp'
    ? `반음 · ${sharpOctave === 4 ? 'C4' : 'C5'} 대역 기준`
    : scaleOctave === 4 ? '낮은 도(C4) 기준' : '높은 도(C5) 기준')
  for (const button of noteModeButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.noteMode === activeNoteMode))
  }
  noteKeysLow.hidden = activeNoteMode !== 'low'
  noteKeysHigh.hidden = activeNoteMode !== 'high'
  noteKeysSharp.hidden = activeNoteMode !== 'sharp'
  for (const row of noteSharpRows) {
    const isTarget = Number(row.dataset.sharpOctave) === sharpOctave
    row.dataset.active = String(isTarget)
    const badge = row.querySelector('.note-sharp-badge')
    if (badge) badge.hidden = !isTarget
  }
  const pressed = mechanismState.slide === 'pressed'
  const hasSlide = Boolean(model?.mechanisms.some(({id}) => id === 'slide'))
  for (const button of noteButtons) {
    const note = findNoteById(button.dataset.noteId)
    const step = ready && note ? findNoteStep(model, note) : null
    button.disabled = !ready || !step
    const active = Boolean(step && positionId === step.place && breath === step.breath && (!hasSlide || pressed === step.slide))
    button.setAttribute('aria-pressed', String(active))
    if (!ready || !note) button.title = ''
    else if (!step) button.title = unsupportedNoteReason(model, note)
    else {
      const placeLabel = model.positions.find(item => item.id === step.place)?.label.split(' · ')[0] ?? step.place
      const breathLabel = BREATHS[step.breath]?.label.split(' · ')[0] ?? step.breath
      button.title = `${note.solfege} (${note.id}) · ${placeLabel} · ${breathLabel}${hasSlide ? (step.slide ? ' · 버튼 누름' : ' · 버튼 뗌') : ''}`
    }
  }
  let feedback = noteFeedbackText
  if (!feedback && ready) {
    if (activeNoteMode === 'low' && model.family === 'diatonic') {
      feedback = '다이아토닉 C조 기본 배열에서는 파4(F4)·라4(A4)가 벤딩이 필요해 비활성화됩니다.'
    } else if (activeNoteMode === 'sharp' && model.family !== 'chromatic') {
      feedback = '이 악기 기본 배열에는 반음이 없습니다. 크로매틱에서 버튼 누르기 3D 동작을 확인해 보세요.'
    } else if (activeNoteMode === 'sharp' && model.family === 'chromatic') {
      feedback = `현재 Alt+숫자는 ${sharpOctave === 4 ? '낮은 반음(C4 대역)' : '높은 반음(C5 대역)'}을 연주합니다. Ctrl+Alt=C4, Shift+Alt=C5.`
    }
  }
  setText(noteFeedback, feedback)
  noteFeedback.hidden = !feedback
  noteFeedback.classList.toggle('is-warn', Boolean(feedback && noteFeedbackWarn))
}

const offlineSource = node('offline-models')
const offlineModels = offlineSource ? JSON.parse(offlineSource.textContent) : null
const study = createStudy({
  load: offlineModels ? async id => validateModel(offlineModels[id], id) : undefined,
  onChange: render
})

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value
}

function setView(id, pendingId) {
  const view = Object.hasOwn(viewNames, id) ? id : 'free'
  app.dataset.view = view
  setText(node('view-status'), pendingId ? `${viewNames[pendingId]} 이동 중` : viewNames[view])
  for (const button of presetButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view))
}

function renderScene(state, position) {
  if (!viewer) return
  if (sceneModel !== state.model) {
    viewer.setModel(state.model)
    sceneModel = state.model
    scenePosition = undefined
  }
  if (scenePosition !== position) {
    viewer.setPosition(position)
    scenePosition = position
  }
  viewer.setBreath(state.loadState === 'ready' && position ? state.breath : 'none')
  if (sceneTransparency !== state.transparency) {
    viewer.setTransparency(state.transparency)
    sceneTransparency = state.transparency
  }
  const hands = getHandView(state)
  const asset = hands.asset && handAssets.get(hands.asset)
  if (asset) viewer.setHandAsset(asset)
  viewer.setSlide(state.mechanismState.slide === 'pressed' ? 1 : 0)
  viewer.setHands({...hands, visible: hands.visible && handStatus(state) !== 'error'})
}

function handStatus(state) {
  const name = getGrip(state.model, state.grip)?.asset
  if (handFailed || handAssets.get(name) === false) return 'error'
  return handAssets.get(name) ? 'ready' : 'loading'
}

/** Each grip's hands are fetched when they are first wanted. */
function wantHands(state) {
  const name = getGrip(state.model, state.grip)?.asset
  if (!name || handAssets.has(name)) return
  handAssets.set(name, null)
  loadHandAsset({name, small, files, signal: lifecycle.signal}).then(asset => {
    handAssets.set(name, asset)
    render(study.getState())
  }, () => {
    if (lifecycle.signal.aborted) return
    handAssets.set(name, false)
    render(study.getState())
  })
}

function updateStageStatus(state) {
  const message = {
    idle: '임시 모델을 준비하는 중입니다.',
    loading: state.model ? '이전 모델 표시 중 · 새 모델을 불러오는 중' : '임시 모델을 불러오는 중입니다.',
    error: state.model ? '이전 모델 표시 중 · 모델 전환 실패' : '모델을 표시할 수 없습니다. 위에서 다시 시도하세요.',
    ready: ''
  }[state.loadState]
  setText(sceneMessage, message)
  sceneMessage.hidden = viewerFailure || !message
}

function setViewerAvailability(error = '') {
  const hadFocus = document.activeElement === viewerRetry
  viewerFailure = Boolean(error)
  fallback.hidden = !viewerFailure
  if (viewerFailure) setText(node('fallback-message'), error)
  node('viewer-help').hidden = viewerFailure
  canvas.tabIndex = viewerFailure ? -1 : 0
  canvas.setAttribute('aria-hidden', String(viewerFailure))
  for (const button of presetButtons) button.disabled = viewerFailure
  updateStageStatus(study.getState())
  if (hadFocus && !viewerFailure) canvas.focus()
}

/** While there is no head, simple lips stand in for it, and the transparency has nothing to change. */
function showFaceStatus(status) {
  if (lifecycle.signal.aborted) return
  app.dataset.face = status
  node('head-note').hidden = status !== 'error'
  for (const control of [slider, headSlider, ...lookButtons]) control.disabled = status === 'error'
}

function openViewer(retry = false) {
  viewer?.dispose()
  if (retry) {
    viewerKeys.abort()
    viewerKeys = new AbortController()
    const replacement = canvas.cloneNode()
    canvas.replaceWith(replacement)
    canvas = replacement
  }
  canvas.addEventListener('keydown', turnWithKeys, {signal: viewerKeys.signal})
  viewer = null
  sceneModel = null
  scenePosition = undefined
  sceneTransparency = undefined
  setView('free')
  try {
    viewer = new Viewer(canvas, {
      onViewChange: setView,
      onFailure: () => setViewerAvailability('3D 장면에 연결할 수 없습니다.'),
      onRestore: () => setViewerAvailability(),
      onHandsStatus: status => {
        if (status === 'error') handFailed = true
        const state = study.getState()
        renderHands(state)
        renderScene(state, getPosition(state))
      },
      onFaceStatus: showFaceStatus
    })
    for (const asset of instruments) viewer.setInstrumentAsset(asset)
    if (face) viewer.setFace(face)
    setViewerAvailability()
    const state = study.getState()
    renderScene(state, getPosition(state))
  } catch {
    setViewerAvailability('이 환경에서는 3D 장면을 표시할 수 없습니다.')
  }
}

function renderHands(state) {
  const {model, handMode, handOpenness: openness, handSpeed: speed, loadState, mechanismState} = state
  const status = handStatus(state)
  const supported = supportsHands(model)
  const grip = getGrip(model, state.grip)
  const usable = loadState === 'ready' && supported && status !== 'error'
  const cup = usable && grip.cup
  for (const button of handButtons) {
    button.disabled = !(cup || usable && ['hidden', 'hold'].includes(button.dataset.hand))
    button.setAttribute('aria-pressed', String(!button.disabled && button.dataset.hand === handMode))
  }
  handOpenness.disabled = !cup || handMode === 'wah' || handMode === 'hidden'
  handOpenness.value = String(openness)
  handOpenness.setAttribute('aria-valuetext', `${Math.round(openness)}%`)
  setText(node('hand-openness-value'), `${Math.round(openness)}%`)
  handSpeed.disabled = !cup || handMode !== 'wah'
  handSpeed.value = String(speed)
  setText(node('hand-speed-value'), `${speed.toFixed(1)}배`)
  handSpeed.setAttribute('aria-valuetext', `${speed.toFixed(1)}배`)

  const grips = supported ? GRIPS[model.id] : {}
  gripGroup.hidden = Object.keys(grips).length < 2
  for (const button of gripButtons) {
    button.disabled = loadState !== 'ready'
    button.setAttribute('aria-pressed', String(grips[button.dataset.grip] === grip))
  }
  const hasButton = Boolean(model?.mechanisms.some(({id}) => id === 'slide'))
  const pressed = mechanismState.slide === 'pressed'
  slideButton.hidden = !hasButton
  slideButton.disabled = loadState !== 'ready'
  slideButton.setAttribute('aria-pressed', String(pressed))
  setText(node('hand-kind'), grip?.label ?? '')
  setText(node('hand-status'), !usable ? '사용 불가' : grip.button && handMode !== 'hidden' ? (pressed ? '버튼 누름' : '잡기') : HAND_MODES[handMode].label)
  setText(node('hand-note'), status === 'error' ? '손 모델을 불러오지 못했습니다. 입술과 취구 관찰은 그대로 쓸 수 있어요.' :
    !supported || status === 'loading' ? '손 모델을 불러오는 중입니다.' :
      (handMode === 'hidden' ? HAND_MODES.hidden.description : grip.cup && handMode !== 'hold' ? HAND_MODES[handMode].description : grip.note) +
        (handMode === 'hidden' ? '' : ' 손에 입술이 가려지면 숨김을 눌러 보세요.'))
}

function render(state) {
  const {model, categoryId, requestedCategoryId, loadState, breath, transparency} = state
  const position = getPosition(state)
  const result = getLearningResult(state)
  const ready = loadState === 'ready'
  const requested = CATEGORIES.find(category => category.id === requestedCategoryId)
  const current = CATEGORIES.find(category => category.id === categoryId)
  const prior = lastState
  app.dataset.model = model?.id ?? ''
  app.dataset.load = loadState
  for (const button of categoryButtons) {
    button.setAttribute('aria-pressed', String(button.dataset.category === categoryId))
    button.setAttribute('aria-busy', String(loadState === 'loading' && button.dataset.category === requestedCategoryId))
  }
  const statusText = {
    idle: '임시 모델 준비 중',
    loading: `${requested?.label ?? '악기'} 불러오는 중`,
    error: `${requested?.label ?? '악기'} · ${state.error} ${state.notice}`,
    ready: current?.alias ? state.notice || '다이아토닉 10홀을 함께 씁니다.' :
      `${model?.title ?? '악기'}${model?.verification.noteMapping === 'checked' ? '' : ' · 강사 확인 전'}`
  }[loadState]
  setText(modelStatus, statusText)
  if (loadState !== 'error' && document.activeElement === modelRetry) {
    categoryButtons.find(button => button.dataset.category === requestedCategoryId)?.focus()
  }
  modelRetry.hidden = loadState !== 'error'

  if (renderedModel !== model) {
    const options = [new Option('위치를 선택하세요', '')]
    for (const item of model?.positions ?? []) options.push(new Option(item.label, item.id))
    positions.replaceChildren(...options)
    renderedModel = model
  }
  positions.disabled = !ready
  positions.value = state.positionId ?? ''
  for (const [id, button] of Object.entries(breathButtons)) {
    button.disabled = !ready || !position
    button.setAttribute('aria-pressed', String(breath === id && ready))
  }
  setText(node('input-reason'), !ready ? '모델이 준비되면 위치와 호흡을 선택할 수 있습니다.' :
    !position ? state.notice || '연주 위치를 먼저 선택하세요.' : '선택한 위치에서 날숨과 들숨을 비교해 보세요.')

  slider.value = String(transparency)
  const look = HEAD_LOOKS[headLookName(transparency)].label
  slider.setAttribute('aria-valuetext', `${transparency}%, ${look}`)
  sliderValue.value = `${transparency}%`
  headSlider.value = String(transparency)
  headSlider.setAttribute('aria-valuetext', `${transparency}%, ${look}`)
  headSliderValue.value = `${transparency}%`
  for (const button of lookButtons) button.setAttribute('aria-pressed', String(HEAD_LOOKS[button.dataset.look].value === transparency))
  setText(node('transparency-menu-value'), `${transparency}%`)
  setText(node('position-menu-value'), ready && position ? position.label.split(' · ')[0] : '선택')
  setText(node('breath-menu-value'), ready && position && BREATHS[breath] ? BREATHS[breath].label.split(' · ')[0] : '선택')
  setText(positionLabel, !ready ? '모델 준비 후 관찰 가능' : position ?
    `${position.label} · 입술 접촉` : '살펴볼 위치를 선택하세요.')
  const instruction = BREATHS[breath]
  setText(breathExplanation, ready && position && instruction ? instruction.description :
    '입술과 취구가 만나는 곳을 관찰해 보세요.')
  setText(resultLabel, resultName(result))
  let resultText = result.kind === 'pitches'
    ? result.pitches.map(pitchName).join(' · ')
    : result.reason ?? '상세 정보가 없습니다.'
  if (ready && model?.fixture && result.kind === 'unknown') {
    resultText = `미검증 · ${position && breath !== 'none' ? resultText : '실제 모델의 규격과 음 배열 확인이 필요합니다.'}`
  }
  setText(resultBody, resultText)
  setText(stateSummary, `${model?.title ?? '악기 미선택'}. ${ready ? '' : statusText + '. '}${position && ready ? position.label : '위치 미선택'}. ${ready && instruction ? instruction.label : '호흡 미선택'}. 얼굴 투명도 ${transparency}%, ${look}. ${supportsHands(model) && ready ? `손 동작 ${HAND_MODES[state.handMode].label}. ` : ''}${resultName(result)}. ${resultText}`)
  setText(playNow, ready && result.kind === 'pitches' ? `${resultText} · ${position.label.split(' · ')[0]} · ${instruction.label.split(' · ')[0]}` : '')
  for (const button of playButtons) {
    button.hidden = !scaleSteps(model?.id, button.dataset.scale, activeScaleOctave()).length
    button.disabled = !ready
  }
  playStop.disabled = !player.playing && noteHoldTimer === null
  renderNotePad(state)
  reeds?.cup(getGrip(model, state.grip)?.cup && state.handMode !== 'hidden' ? state.handOpenness / 100 : 1)
  // While a run plays, the notes are heard; reading them all out as well would talk over them.
  if (prior && ready && !player.playing && (prior.breath !== breath || prior.positionId !== state.positionId)) {
    setText(learningLive, `${positionLabel.textContent.replace(/\.$/, '')}. ${instruction?.label ?? '호흡 미선택'}. ${resultText}`)
  }
  updateStageStatus(state)
  wantHands(state)
  renderHands(state)
  renderScene(state, position)
  lastState = state
}

function listen(element, name, handler) {
  element.addEventListener(name, handler, {signal: lifecycle.signal})
}

let audio = null
let reeds = null
const player = createPlayer({
  show(step, seconds) {
    if (!study.selectPosition(step.place)) return false
    if (study.getState().model.mechanisms.length) study.setMechanism('slide', step.slide ? 'pressed' : 'released')
    study.selectBreath(step.breath)
    const state = study.getState()
    const result = getLearningResult(state)
    if (reeds && playSound.checked && result.kind === 'pitches') {
      const [{noteName, accidental = '', octave}] = result.pitches
      const start = audio.currentTime + LEAD
      reeds.note(state.model.family, `${noteName}${accidental}${octave}`, start, start + seconds - 0.08)
    }
    return true
  },
  done() {
    reeds?.hush()
    study.selectBreath('none')
    if (study.getState().mechanismState.slide === 'pressed') study.setMechanism('slide', 'released')
    render(study.getState())
  },
})
/** Sound may only start from something the person did, so it is set up on the first press of a play button. */
function openSound() {
  const Context = window.AudioContext ?? window.webkitAudioContext
  if (!Context) return
  try {
    audio ??= new Context()
    audio.resume()
    reeds ??= new Reeds(audio)
  } catch {
    reeds = null // the run is still shown without sound
  }
}
function playSingleNote(note) {
  const state = study.getState()
  if (state.loadState !== 'ready' || !state.model) return false
  const step = findNoteStep(state.model, note)
  if (!step) {
    noteFeedbackText = unsupportedNoteReason(state.model, note)
    noteFeedbackWarn = true
    setText(learningLive, noteFeedbackText)
    render(study.getState())
    return false
  }
  noteFeedbackText = ''
  noteFeedbackWarn = false
  player.stop()
  clearNoteHold()
  reeds?.hush()
  const samePlace = study.getState().positionId === step.place
  if (!study.selectPosition(step.place)) return false
  if (study.getState().model.mechanisms.length) study.setMechanism('slide', step.slide ? 'pressed' : 'released')
  study.selectBreath(step.breath)
  const next = study.getState()
  const result = getLearningResult(next)
  if (playSound.checked && result.kind === 'pitches') {
    openSound()
    if (reeds && audio) {
      const lead = samePlace ? 0.02 : LEAD
      const duration = Math.max(0.35, 60 / Math.max(TEMPO.min, Math.min(TEMPO.max, playTempo.valueAsNumber)))
      const start = audio.currentTime + lead
      reeds.note(next.model.family, note.id, start, start + duration)
      noteHoldTimer = setTimeout(() => {
        noteHoldTimer = null
        render(study.getState())
      }, (lead + duration) * 1000)
    }
  }
  render(study.getState())
  return true
}

for (const button of noteModeButtons) {
  listen(button, 'click', () => {
    activeNoteMode = button.dataset.noteMode
    noteFeedbackText = ''
    noteFeedbackWarn = false
    render(study.getState())
  })
}
for (const button of noteButtons) {
  listen(button, 'click', () => {
    const note = findNoteById(button.dataset.noteId)
    if (!note) return
    activeNoteMode = note.mode
    if (note.mode === 'low') sharpOctave = 4
    else if (note.mode === 'high') sharpOctave = 5
    else if (note.octave === 4 || note.octave === 5) sharpOctave = note.octave
    playSingleNote(note)
  })
}
for (const button of playButtons) {
  listen(button, 'click', () => {
    clearNoteHold()
    reeds?.hush()
    player.stop()
    noteFeedbackText = ''
    noteFeedbackWarn = false
    if (playSound.checked) openSound()
    player.start(scaleSteps(study.getState().model?.id, button.dataset.scale, activeScaleOctave()), playTempo.valueAsNumber)
    render(study.getState())
  })
}
listen(playStop, 'click', () => {
  const hadHold = noteHoldTimer !== null
  player.stop()
  clearNoteHold()
  reeds?.hush()
  if (hadHold) {
    if (study.getState().mechanismState.slide === 'pressed') study.setMechanism('slide', 'released')
    study.selectBreath('none')
  }
  render(study.getState())
})
listen(playTempo, 'input', () => setText(node('play-tempo-value'), `♩ = ${playTempo.value}`))
listen(playSound, 'change', () => { if (!playSound.checked) { clearNoteHold(); reeds?.hush(); render(study.getState()) } })
for (const button of gripButtons) {
  listen(button, 'click', () => study.selectGrip(button.dataset.grip))
}
listen(slideButton, 'click', () => {
  clearNoteHold()
  reeds?.hush()
  player.stop()
  study.setMechanism('slide', study.getState().mechanismState.slide === 'pressed' ? 'released' : 'pressed')
})
for (const button of categoryButtons) {
  listen(button, 'click', () => {
    noteFeedbackText = ''
    noteFeedbackWarn = false
    clearNoteHold()
    reeds?.hush()
    player.stop()
    study.selectCategory(button.dataset.category)
  })
}
for (const button of presetButtons) {
  listen(button, 'click', () => viewer?.setPreset(button.dataset.view))
}
for (const [id, button] of Object.entries(breathButtons)) {
  listen(button, 'click', () => {
    clearNoteHold()
    reeds?.hush()
    player.stop()
    study.selectBreath(id)
  })
}
listen(modelRetry, 'click', () => study.retry())
listen(viewerRetry, 'click', () => openViewer(true))
listen(slider, 'input', () => study.setTransparency(slider.valueAsNumber))
listen(headSlider, 'input', () => study.setTransparency(headSlider.valueAsNumber))
for (const button of lookButtons) {
  listen(button, 'click', () => study.setTransparency(HEAD_LOOKS[button.dataset.look].value))
}
for (const button of handButtons) {
  listen(button, 'click', () => study.selectHandMode(button.dataset.hand))
}
listen(handOpenness, 'input', () => study.setHandOpenness(handOpenness.valueAsNumber))
listen(handSpeed, 'input', () => study.setHandSpeed(handSpeed.valueAsNumber))
listen(positions, 'change', () => {
  clearNoteHold()
  reeds?.hush()
  player.stop()
  study.selectPosition(positions.value || null)
})
const turns = {ArrowLeft: [-0.16, 0], ArrowRight: [0.16, 0], ArrowUp: [0, 0.14], ArrowDown: [0, -0.14]}
function turnWithKeys(event) {
  if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(turns, event.key)) return
  event.preventDefault()
  viewer?.turn(...turns[event.key])
}
const menus = [...document.querySelectorAll('.header-menu')]
for (const menu of menus) {
  listen(menu, 'toggle', () => {
    if (menu.open) for (const other of menus) if (other !== menu) other.open = false
  })
}
listen(document, 'click', event => {
  if (!event.target.closest('.header-menu')) for (const menu of menus) menu.open = false
})
listen(document, 'keydown', event => {
  if (event.key === 'Escape') {
    const current = menus.find(menu => menu.open)
    if (current) {
      current.open = false
      current.querySelector('summary').focus()
    }
    return
  }
  if (event.repeat || event.defaultPrevented) return
  if (manual?.isOpen || document.querySelector('dialog[open]')) return
  if (event.target?.closest?.('textarea, select, [contenteditable="true"], input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"])')) return
  const parsed = parseNoteShortcut(event, activeNoteMode, sharpOctave)
  if (!parsed) return
  event.preventDefault()
  activeNoteMode = parsed.mode
  if (parsed.octave === 4 || parsed.octave === 5) sharpOctave = parsed.octave
  if (parsed.note) {
    playSingleNote(parsed.note)
  } else {
    noteFeedbackText = parsed.reason
    noteFeedbackWarn = true
    setText(learningLive, parsed.reason)
    render(study.getState())
  }
})
listen(document.querySelector('.help-link'), 'click', () => { node('guide').open = true })

// 매뉴얼은 처음 누를 때 불러온다. 주소가 #manual 또는 #manual-장이름이면 바로 연다.
let manual = null
async function openManual(chapterId, fromHash = false) {
  if (manual) { manual.open(chapterId, {fromHash}); return }
  manualButton.setAttribute('aria-busy', 'true')
  try {
    const {createManual} = await import('./manual.mjs')
    if (lifecycle.signal.aborted) return
    manual ??= createManual({opener: manualButton, signal: lifecycle.signal})
    manualButton.removeAttribute('data-failed')
    manual.open(chapterId, {fromHash})
  } catch {
    manualButton.dataset.failed = 'true'
    learningLive.textContent = '매뉴얼을 불러오지 못했습니다. 매뉴얼 버튼을 다시 눌러 보세요.'
  } finally {
    manualButton.removeAttribute('aria-busy')
  }
}
listen(manualButton, 'click', () => openManual())
const manualLink = /^#manual(?:-([a-z]+))?$/.exec(location.hash)
if (manualLink) openManual(manualLink[1], true)
listen(document.querySelector('.brand'), 'click', event => {
  event.preventDefault()
  window.scrollTo({top: 0, behavior: 'instant'})
})
listen(window, 'pagehide', event => {
  if (event.persisted) return
  clearNoteHold()
  player.stop()
  audio?.close()
  study.dispose()
  viewer?.dispose()
  viewerKeys.abort()
  lifecycle.abort()
})

const offlineAssets = node('offline-assets')
files = offlineAssets ? JSON.parse(offlineAssets.textContent) : null
small = window.matchMedia('(max-width: 760px)').matches
render(study.getState())
openViewer()
study.selectCategory('diatonic')

// 악기와 얼굴, 손은 첫 화면이 나온 뒤에 불러온다. 단일 HTML에는 파일이 페이지 안에 들어 있다.
// 손은 잡는 법마다 따로이고, 처음 필요할 때 불러온다.
for (const id of Object.keys(INSTRUMENTS)) {
  loadInstrument(id, {files, signal: lifecycle.signal}).then(asset => {
    instruments.push(asset)
    viewer?.setInstrumentAsset(asset)
  }, () => {}) // a simple shape built from the model's numbers stays in its place
}
loadFace({small, files, signal: lifecycle.signal}).then(asset => {
  face = asset
  if (viewer) viewer.setFace(asset)
  else app.dataset.face = 'ready' // loaded, but there is no 3D scene to show it in
}, () => showFaceStatus('error'))
