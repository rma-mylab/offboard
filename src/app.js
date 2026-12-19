'use strict'
const statusLine = document.querySelector('#status')
let blocked = false
document.addEventListener('securitypolicyviolation', () => {
  blocked = true
  statusLine.textContent = 'セキュリティ設定により処理を遮断しました'
})
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const input = document.querySelector('.editor textarea')
const board = new Board()
const home = board.create('area', { z: 0, x: -260, y: -150, w: 520, h: 300, text: '議題' })
const notes = board.create('area', { z: 1, x: 1300, y: 400, w: 600, h: 400, text: '参考資料' })
const card = board.create('card', { z: 2, x: -180, y: -54, w: 360, h: 108, text: '', areaId: home.id })
board.load([home, notes, card])
let items = board.snapshot()
const camera = new Camera()
const selected = new Set()
const byId = id => document.getElementById(id)
const areaList = byId('area')
for (const area of items.filter(item => item.type === 'area'))
  areaList.add(new Option(area.text, area.id))

let width, height, frame, drag, wheelStart, timer
function render() {
  frame = null
  paint(ctx, paintOrder(scene()), camera.view, width, height, {
    background: byId('background').value, guide: byId('guide').value,
    selected, hover, moving: !!(drag || wheelStart)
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
  if (motion || gesture || drag || wheelStart) floating.hidden = true
  else updatePanels()
}

function refresh() {
  frame ??= requestAnimationFrame(render)
}

function resize() {
  closeContext()
  const rect = canvas.getBoundingClientRect()
  width = rect.width
  height = rect.height
  const scale = Math.min(2, window.devicePixelRatio)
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
    camera.travel(id === 'next')
    refresh()
  }
}

canvas.addEventListener('wheel', event => {
  event.preventDefault()
  closeContext()
  if (motion || gesture || drag || !event.deltaY) return
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? height : 1
  const target = zoomAt(camera.view, event.offsetX - width / 2, event.offsetY - height / 2,
    Math.exp(-event.deltaY * unit * .002))
  if (target.zoom === camera.view.zoom) return
  wheelStart ??= camera.view
  camera.view = target
  clearTimeout(timer)
  timer = setTimeout(finishWheel, 150)
  refresh()
}, { passive: false })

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

window.addEventListener('keyup', e => {
  if (e.code === 'Space') canvas.classList.remove('pan')
})
window.addEventListener('blur', () => {
  canvas.classList.remove('pan')
  finishDrawing(true)
  stopMotion(true)
  endDrag(true)
  finishWheel()
})

canvas.onpointerdown = e => {
  if (motion || gesture || drag || e.button > 1) return
  e.preventDefault()
  canvas.focus({ preventScroll: true })
  finishWheel()
  if (tool === 'H' || e.button === 1 || canvas.classList.contains('pan')) {
    drag = { id: e.pointerId, start: camera.view, x: e.clientX, y: e.clientY }
    canvas.setPointerCapture(e.pointerId)
    canvas.classList.add('drag')
    return
  }
  if (tool === 'F' || kinds[tool] || tool === 'E') return beginDrawing(e)
  const hit = hitAt(e)
  if (tool === 'T' && writableText(hit)) return editCard(hit)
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
  if(motion?.id===e.pointerId) return moveMotion(e)
  if (!drag && (gesture || tool === 'E')) return moveDrawing(e)
  if(!drag&&['L','A','both'].includes(byId('kind').value)) {
    snap(cursorPoint(e))
    return refresh()
  }
  if (drag?.id !== e.pointerId) return
  const center = worldAt(drag.start, drag.x - e.clientX, drag.y - e.clientY)
  camera.view = { ...center, zoom: drag.start.zoom }
  refresh()
}
canvas.onpointerleave = () => { hover = null; hints=[]; refresh() }
canvas.onpointerup = e => {
  if(motion?.id===e.pointerId) { moveMotion(e); stopMotion(false) }
  if (gesture?.id === e.pointerId) {
    moveDrawing(e)
    finishDrawing(false)
  }
  if (drag?.id === e.pointerId) endDrag(false)
}
canvas.onpointercancel = canvas.onlostpointercapture = e => {
  if(motion?.id===e.pointerId) stopMotion(true)
  if (gesture?.id === e.pointerId) finishDrawing(true)
  if (drag?.id === e.pointerId) endDrag(true)
}

function commit() {
  const memo=board.get(input.dataset.id)
  if(!memo||fullyLocked(memo)||motion||gesture) return
  if(composing) return
  applyText(memo)
  syncBoard({ textApplied: true })
  if (['T','S'].includes(tool)) completeTool()
  if(memo.type==='sticky') canvas.focus()
  if (body.classList.contains('focus')) {
    canvas.focus()
    body.classList.remove('peek')
  }
  announce('キャンバスに反映しました')
}
let composing = false
document.addEventListener('compositionstart', () => { composing = true })
document.addEventListener('compositionend', () => { composing = false })
input.addEventListener('keydown', event => {
  if (event.isComposing || composing || event.keyCode === 229) return
  if(event.key==='Tab'&&!event.ctrlKey) {
    event.preventDefault()
    indentText(event.shiftKey?-1:1)
  }
  if (event.key === 'Enter'&&!event.shiftKey) {
    event.preventDefault()
    commit()
  }
  if (event.key === 'Escape') {
    loadText(board.get(input.dataset.id))
    cancelTool()
    canvas.focus()
    body.classList.remove('peek')
  }
})
document.querySelector('#draw').onclick = commit
const dialog = document.querySelector('dialog')
document.querySelector('#close').onclick = () => dialog.close()
