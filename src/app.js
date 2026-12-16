'use strict'
const statusLine = document.querySelector('#status')
let blocked = false
document.addEventListener('securitypolicyviolation', () => {
  blocked = true
  statusLine.textContent = 'セキュリティ設定により処理を遮断しました'
})
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const input = document.querySelector('.editor input')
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
  paint(ctx, items, camera.view, width, height, {
    background: byId('background').value, guide: byId('guide').value,
    selected, moving: !!(drag || wheelStart)
  })
  byId('ratio').textContent = Math.round(camera.view.zoom * 100) + '%'
  byId('back').disabled = !(camera.past.length || wheelStart)
  byId('next').disabled = !camera.future.length || !!wheelStart
  byId('selection').disabled = !selected.size
}

function refresh() {
  frame ??= requestAnimationFrame(render)
}

function resize() {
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
  if (!target || drag) return
  finishWheel()
  const start = camera.view
  camera.view = target
  camera.commit(start)
  refresh()
}

byId('background').oninput = byId('guide').onchange = refresh
byId('all').onclick = () => navigate(fit(items, width, height))
byId('selection').onclick = () => navigate(fit(items.filter(i => selected.has(i.id)), width, height))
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
  if (drag || !event.deltaY) return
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

window.addEventListener('keydown', e => {
  if (composing || e.isComposing || dialog.open || e.target.matches('input, select, textarea')) return
  if (e.code === 'Space' && !e.target.matches('button')) {
    e.preventDefault()
    canvas.classList.add('pan')
  }
  if (e.key === 'Escape') {
    endDrag(true)
    selected.clear()
    refresh()
  }
})
window.addEventListener('keyup', e => {
  if (e.code === 'Space') canvas.classList.remove('pan')
})
window.addEventListener('blur', () => {
  canvas.classList.remove('pan')
  endDrag(true)
  finishWheel()
})

canvas.onpointerdown = e => {
  if (drag || e.button > 1) return
  e.preventDefault()
  canvas.focus({ preventScroll: true })
  finishWheel()
  if (e.button === 1 || canvas.classList.contains('pan')) {
    drag = { id: e.pointerId, start: camera.view, x: e.clientX, y: e.clientY }
    canvas.setPointerCapture(e.pointerId)
    canvas.classList.add('drag')
    return
  }
  const p = worldAt(camera.view, e.offsetX - width / 2, e.offsetY - height / 2)
  const hit = items.findLast(i => p.x >= i.x && p.x <= i.x + i.w && p.y >= i.y && p.y <= i.y + i.h)
  if (!e.shiftKey) selected.clear()
  if (hit && !selected.delete(hit.id)) selected.add(hit.id)
  refresh()
}
canvas.onpointermove = e => {
  if (drag?.id !== e.pointerId) return
  const center = worldAt(drag.start, drag.x - e.clientX, drag.y - e.clientY)
  camera.view = { ...center, zoom: drag.start.zoom }
  refresh()
}
canvas.onpointerup = e => {
  if (drag?.id === e.pointerId) endDrag(false)
}
canvas.onpointercancel = canvas.onlostpointercapture = e => {
  if (drag?.id === e.pointerId) endDrag(true)
}

function commit() {
  if (input.value !== board.get(card.id).text) {
    board.edit({ update: [{ ...card, text: input.value }] })
  }
  items = board.snapshot()
  canvas.setAttribute('aria-label', input.value || '最初のメモ')
  cancelAnimationFrame(frame)
  render()
  if (!blocked) statusLine.textContent = 'キャンバスに反映しました'
}
let composing = false
input.addEventListener('compositionstart', () => { composing = true })
input.addEventListener('compositionend', () => { composing = false })
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && !composing) commit()
})
document.querySelector('#draw').onclick = commit
const dialog = document.querySelector('dialog')
document.querySelector('#about').onclick = () => dialog.showModal()
document.querySelector('#close').onclick = () => dialog.close()
canvas.setAttribute('aria-label', '最初のメモ')
new ResizeObserver(resize).observe(canvas)
resize()
statusLine.textContent = '起動完了'
