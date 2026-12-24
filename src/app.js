'use strict'
const statusLine = document.querySelector('#status')
let blocked = false
document.addEventListener('securitypolicyviolation', () => {
  blocked = true
  statusLine.textContent = 'セキュリティ設定により処理を遮断しました'
})
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const canvasDensity = () => Math.min(2, window.devicePixelRatio)
const input = document.getElementById('boardTextInput')
const board = new Board()
function sampleBoard() {
  const home = board.create('area', { z: 0, x: -260, y: -150, w: 520, h: 300, text: '議題' })
  const notes = board.create('area', { z: 1, x: 1300, y: 400, w: 600, h: 400, text: '参考資料' })
  const card = board.create('card', { z: 2, x: -180, y: -54, w: 360, h: 108, text: '', areaId: home.id })
  return [home, notes, card]
}
let items = board.snapshot()
let sampleMemoId = null
let panelTextActive = false
const camera = new Camera()
const selected = new Set()
const byId = id => document.getElementById(id)
const inlineEditor = byId('inlineEditor')
const panelTextInput = byId('panelTextInput')
const panelTextEditor = panelTextInput.closest('.editor')
const areaList = byId('area')

let width, height, frame, drag, wheelStart, timer, shapeHoverPointer
function render() {
  frame = null
  if (!motion && !gesture && !drag && !wheelStart) updatePanels()
  const entries = paintOrder(scene())
  inlineText = prepareInlineText(entries)
  keepTextCaretVisible(inlineText)
  paint(ctx, entries, camera.view, width, height, {
    background: byId('background').value, guide: byId('guide').value,
    selected, hover, editingText: inlineText, editingAreaName: areaNameTarget,
    moving: !!(drag?.started || wheelStart)
  })
  overlay()
  if (hover) {
    ctx.save()
    ctx.beginPath()
    ctx.arc(width/2+(hover.x-camera.view.x)*camera.view.zoom,height/2+(hover.y-camera.view.y)*camera.view.zoom,
      radiusWorld()*camera.view.zoom,0,2*Math.PI)
    ctx.strokeStyle='#2563eb'
    ctx.stroke()
    ctx.restore()
  }
  byId('ratio').textContent = Math.round(camera.view.zoom * 100) + '%'
  byId('back').disabled = !(camera.past.length || wheelStart)
  byId('next').disabled = !camera.future.length || !!wheelStart
  byId('selection').disabled = !selected.size
  showSaveState()
  if (motion || gesture || drag || wheelStart || areaNameTarget) floating.hidden = true
  positionInlineEditor()
  positionAreaNameEditor()
  if (colorToolbar) positionColorPalette()
  positionCanvasTooltip()
}

function refresh() {
  frame ??= requestAnimationFrame(render)
}

function resize() {
  closeContext()
  shapeHoverPointer = null
  if (!motion?.shapeResize) setShapeGrip()
  const rect = canvas.getBoundingClientRect()
  width = rect.width
  height = rect.height
  const scale = canvasDensity()
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  cancelAnimationFrame(frame)
  render()
}

function finishWheel() {
  if (!wheelStart) return
  clearTimeout(timer)
  camera.commit(wheelStart)
  wheelStart = null
  refresh()
}

function navigate(target) {
  if (!target || gesture || drag) return
  finishWheel()
  closeContext()
  setShapeGrip()
  const start = camera.view
  camera.view = target
  camera.commit(start)
  refresh()
}

byId('background').oninput = byId('guide').onchange = refresh
byId('all').onclick = () => navigate(fit(items.map(box), width, height))
byId('selection').onclick = () => navigate(fit(items.filter(i => selected.has(i.id)).map(box), width, height))
byId('origin').onclick = () => navigate({ ...camera.view, x: 0, y: 0 })
byId('reset').onclick = () => navigate({ ...camera.view, zoom: 1 })
areaList.onchange = () => {
  navigate(fit(items.filter(i => i.type === 'area' && i.id === areaList.value), width, height))
  areaList.value = ''
}
for (const id of ['back', 'next']) {
  byId(id).onclick = () => {
    if (drag) return
    finishWheel()
    setShapeGrip()
    camera.travel(id === 'next')
    refresh()
  }
}

canvas.addEventListener('wheel', event => {
  event.preventDefault()
  closeContext()
  if (motion || gesture || drag || !event.deltaY) return
  setShapeGrip()
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1
  const target = zoomAt(camera.view, event.offsetX - width / 2, event.offsetY - height / 2,
    Math.exp(-event.deltaY * unit * .002))
  if (target.zoom === camera.view.zoom) return
  wheelStart ??= camera.view
  camera.view = target
  if (!inlineEditor.hidden && document.activeElement===input) revealTextCaret = true
  clearTimeout(timer)
  timer = setTimeout(finishWheel, 150)
  refresh()
}, { passive: false })

const rightPanThreshold = 5
function movePan(e) {
  const dx = drag.x - e.clientX, dy = drag.y - e.clientY
  if (!drag.started) {
    if (Math.hypot(dx, dy) < rightPanThreshold) return
    drag.started = true
    canvas.classList.add('drag')
    hover = null
    hints = []
  }
  const center = worldAt(drag.start, dx, dy)
  camera.view = { ...center, zoom: drag.start.zoom }
  refresh()
}

function endDrag(cancel) {
  if (!drag) return
  if (cancel) camera.view = drag.start
  else camera.commit(drag.start)
  const { id } = drag
  drag = null
  canvas.releasePointerCapture(id)
  canvas.classList.remove('drag')
  refresh()
}

function updateShapeGripModifiers(e) {
  const releaseSpace = e.type === 'keyup' && e.code === 'Space'
  if (releaseSpace) canvas.classList.remove('pan')
  if (!releaseSpace && !['Alt', 'Control', 'Meta', 'Shift'].includes(e.key)) return
  if (!shapeHoverPointer || motion || gesture || drag || wheelStart || contextOpen()) return
  const { altKey, ctrlKey, metaKey, shiftKey } = e
  setShapeGrip(shapeGripAt({ ...shapeHoverPointer, altKey, ctrlKey, metaKey, shiftKey }))
}
window.addEventListener('keydown', updateShapeGripModifiers)
window.addEventListener('keyup', updateShapeGripModifiers)
window.addEventListener('blur', () => {
  shapeHoverPointer = null
  canvas.classList.remove('pan')
  finishDrawing(true)
  stopMotion(true)
  setShapeGrip()
  endDrag(true)
  finishWheel()
})

canvas.onpointerdown = e => {
  if (motion || gesture || drag || textDrag) return
  if (panelTextActive && e.button === 0 && e.isPrimary) commitPanelText()
  if (composing) return
  const right = e.button === 2 && e.pointerType === 'mouse'
  if (e.button > 1 && !right) return
  e.preventDefault()
  finishWheel()
  if (beginTextSelection(e)) return
  if (!right) canvas.focus({ preventScroll: true })
  if (right || tool === 'H' || e.button === 1 || canvas.classList.contains('pan')) {
    setShapeGrip()
    drag = { id: e.pointerId, start: camera.view, x: e.clientX, y: e.clientY, right, started: !right }
    canvas.setPointerCapture(e.pointerId)
    if (!right) canvas.classList.add('drag')
    return
  }
  if (tool === 'F' || kinds[tool] || tool === 'E') return beginDrawing(e)
  const hit = hitAt(e,tool==='T')
  if (tool === 'T' && writableText(hit)) return editCard(hit,true,e)
  if (tool === 'T' || tool === 'S') return newText(cursorPoint(e),tool==='S')
  if (tool === 'I') return chooseImages(null, cursorPoint(e))
  if (tool !== 'V') {
    announce('このツールの作成・消去機能は開発予定です')
    return
  }
  startMotion(e,hit)
  refresh()
}
canvas.onpointermove = e => {
  if (moveTextSelection(e)) return
  canvas.classList.toggle('text-select', !drag && !motion && overInlineText(e))
  if(motion?.id===e.pointerId) return moveMotion(e)
  if (!drag && (gesture || tool === 'E')) return moveDrawing(e)
  if (!drag && !motion && !wheelStart && !e.buttons) {
    const { pointerType, offsetX, offsetY } = e
    shapeHoverPointer = { pointerType, offsetX, offsetY }
    const grip = shapeGripAt(e)
    setShapeGrip(grip)
    if (grip) {
      hints = []
      return
    }
  }
  if(!drag&&['L','A','both'].includes(byId('kind').value)) {
    snap(cursorPoint(e))
    return refresh()
  }
  if (drag?.id !== e.pointerId) return
  if (drag.right && !(e.buttons & 2)) return endDrag(false)
  movePan(e)
}
canvas.onpointerleave = () => {
  shapeHoverPointer = null
  if (!motion?.shapeResize) setShapeGrip()
  hover = null
  hints = []
  refresh()
}
canvas.onpointerup = e => {
  if (endTextSelection(e)) return
  const { pointerType, offsetX, offsetY } = e
  shapeHoverPointer = offsetX >= 0 && offsetX < width && offsetY >= 0 && offsetY < height ?
    { pointerType, offsetX, offsetY } : null
  if (motion?.id === e.pointerId) {
    const resizingShape = motion.shapeResize
    moveMotion(e)
    stopMotion(false)
    if (resizingShape && shapeHoverPointer)
      setShapeGrip(shapeGripAt(e))
  }
  if (gesture?.id === e.pointerId) {
    moveDrawing(e)
    finishDrawing(false)
  }
  if (drag?.id === e.pointerId) {
    if (drag.right) movePan(e)
    const contextClick = drag.right && !drag.started && e.button === 2
    endDrag(false)
    if (contextClick) openPointerContext(e)
  }
}
canvas.onpointercancel = canvas.onlostpointercapture = e => {
  if (endTextSelection(e)) return
  if(motion?.id===e.pointerId) stopMotion(true)
  if (gesture?.id === e.pointerId) finishDrawing(true)
  if (drag?.id === e.pointerId) endDrag(true)
}

function commitPanelText(options) {
  // Blurring the input lets the browser finish the IME composition before we read the draft.
  if (composing) input.blur()
  commit(options)
}

function commit({ focusCanvas = true } = {}) {
  const memo=board.get(input.dataset.id)
  if(!memo||fullyLocked(memo)||motion||gesture||drag) return
  if(composing) return
  endTextEditing()
  if (draftEdited) applyText(memo)
  syncBoard({ textApplied: true })
  if (['T','S'].includes(tool)) completeTool()
  if (focusCanvas) {
    canvas.focus({ preventScroll: true })
    if (body.classList.contains('focus')) {
      canvas.focus()
      body.classList.remove('peek')
    }
  }
  announce('キャンバスに反映しました')
}
let composing = false
document.addEventListener('compositionstart', () => { composing = true })
document.addEventListener('compositionend', () => { composing = false })
input.addEventListener('keydown', event => {
  if (event.isComposing || composing || event.keyCode === 229) return
  if (textHistoryKey(event)) return
  moveInlineCaret(event)
  if (event.key === 'F10' && event.altKey && inlineEditor.hidden) {
    event.preventDefault()
    byId('draw').focus()
    return
  }
  if (event.key === 'Enter' && event.ctrlKey && event.shiftKey && inlineEditor.hidden) {
    event.preventDefault()
    const color = byId('rich-color')
    color.focus()
    color.click()
    return
  }
  if(event.key==='Tab'&&!event.ctrlKey&&inlineEditor.hidden) {
    event.preventDefault()
    indentText(event.shiftKey?-1:1)
  }
  if (event.key === 'Enter'&&!event.shiftKey) {
    event.preventDefault()
    commit()
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    if (drag) return endDrag(true)
    cancelText()
  }
})
function cancelText() {
  if (composing) return
  endTextEditing()
  loadText(board.get(input.dataset.id))
  if (['T','S'].includes(tool)) chooseTool('V')
  canvas.focus({ preventScroll: true })
  body.classList.remove('peek')
  refresh()
}
document.querySelector('#draw').onclick = commit
byId('applyInlineText').onclick = commit
byId('cancelInlineText').onclick = cancelText
byId('discardTextDraft').onclick = cancelText
const dialog = byId('aboutDialog')
document.querySelector('#close').onclick = () => dialog.close()
