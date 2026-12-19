'use strict'

const tools = new Map([
  ['V', ['選択', 'M4 3l16 10-8 1-4 7z']],
  ['H', ['手のひら', 'M6 13V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a6 6 0 0 1-11 4l-4-6q-1-4 3 0z']],
  ['R', ['四角形', 'M3 5h18v14H3z']],
  ['O', ['円・楕円', 'M3 12a9 8 0 1 0 18 0 9 8 0 1 0-18 0']],
  ['L', ['直線', 'M4 20L20 4']],
  ['A', ['矢印', 'M4 20L20 4M9 4h11v11']],
  ['T', ['テキスト', 'M5 7V4h14v3M12 4v16m-4 0h8']],
  ['S', ['付箋', 'M4 4h16v11l-5 5H4zM15 20v-5h5']],
  ['I', ['画像取込', 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 5M16 9h1']],
  ['P', ['ペン', 'M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4']],
  ['E', ['消しゴム', 'M3 15L15 3l6 6-11 11H8zM8 10l7 7M9 20h12']],
  ['F', ['エリア', 'M7 3v18M17 3v18M3 7h18M3 17h18']]
])
let tool = 'V', pinned = false
const palette = byId('palette')
const floating = byId('floating')
const contextMenu = byId('context')
const pin = byId('pin')
const body = document.body
const options = byId('options')
const menus = document.querySelectorAll('[popovertarget]')
for (const button of menus) {
  const menu = button.popoverTargetElement
  menu.addEventListener('beforetoggle', e => {
    if (e.newState !== 'open') return
    const rect = button.getBoundingClientRect()
    const menuWidth = Math.min(230, innerWidth - 16)
    menu.style.left = Math.max(8, Math.min(rect.right - menuWidth, innerWidth - menuWidth - 8)) + 'px'
    if(menu.id==='areaTree') menu.style.bottom=innerHeight-rect.top+6+'px'
    else menu.style.top = rect.bottom + 6 + 'px'
  })
}
window.addEventListener('resize', () => {
  for (const menu of document.querySelectorAll(':popover-open')) menu.hidePopover()
})
byId('minus').onclick = () => navigate(zoomAt(camera.view, 0, 0, 1 / 1.2))
byId('plus').onclick = () => navigate(zoomAt(camera.view, 0, 0, 1.2))

function announce(message) {
  if (!blocked) statusLine.textContent = message
}

for (const [key, [name, path]] of tools) {
  const button = document.createElement('button')
  button.dataset.key = key
  button.title = name + ' (' + key + ')'
  button.setAttribute('aria-label', name)
  button.setAttribute('aria-keyshortcuts', key)
  // アイコンとラベルは上の固定定義だけから作る。
  const ns = 'http://www.w3.org/2000/svg'
  const icon = document.createElementNS(ns, 'svg')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.setAttribute('aria-hidden', 'true')
  const line = document.createElementNS(ns, 'path')
  line.setAttribute('d', path)
  icon.append(line)
  const label = document.createElement('span')
  label.textContent = name
  const shortcut = document.createElement('kbd')
  shortcut.textContent = key
  button.append(icon, label, shortcut)
  button.onclick = () => chooseTool(key)
  palette.append(button)
  if (!variants[key] && key !== 'E') continue
  const field = byId(key === 'E' ? 'erase' : 'kind')
  const group = document.createElement('div')
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', name + (key === 'E' ? 'のモード' : 'の種類'))
  group.dataset.family = key
  for (const value of variants[key] || Array.from(field.options, option => option.value)) {
    const choice = document.createElement('button')
    choice.value = value
    choice.textContent = kinds[value] || value
    choice.onclick = () => {
      field.value = value
      field.dispatchEvent(new Event('change'))
      canvas.focus()
    }
    group.append(choice)
  }
  palette.append(group)
}

function updateTool() {
  for (const group of palette.querySelectorAll('[data-family]')) {
    group.hidden = group.dataset.family !== tool
    if (group.hidden) continue
    const field = byId(tool === 'E' ? 'erase' : 'kind')
    for (const choice of group.children)
      choice.setAttribute('aria-pressed', String(choice.value === field.value))
  }
  for (const button of palette.querySelectorAll('[data-key]'))
    button.setAttribute('aria-pressed', String(button.dataset.key === tool))
  pin.disabled = tool === 'V'
  pin.setAttribute('aria-pressed', String(pinned))
  pin.textContent = pinned ? '固定中' : '固定'
  canvas.classList.toggle('hand', tool === 'H')
  const continuous = tool === 'P' || tool === 'E'
  const name = tool === 'E' ? byId('erase').value :
    (kinds[tool] && kinds[byId('kind').value]) || tools.get(tool)[0]
  byId('activeTool').textContent = name + (pinned ? '・固定' : continuous ? '・連続' : '')
  refresh()
}

function chooseTool(key) {
  finishDrawing(true)
  if (key === 'R') preset.radius = 0
  if (kinds[key]) byId('kind').value = key
  hints=[]
  stopMotion(true)
  endDrag(true)
  closeContext()
  if (key !== tool) pinned = false
  tool = key
  updateTool()
  announce(key === 'E' ? '手書き線のみ対象' : key === 'T' ? 'クリックで作成・編集' :
    ['V', 'H','S','R','O','P','E','A','L','F','I'].includes(key) ? tools.get(key)[0] : '描画機能は開発予定です')
  if (key === 'I') chooseImages()
}

// 作成・挿入・文字編集が確定した時だけ呼ぶ。キャンセルは Esc で処理する。
function completeTool() {
  if (!pinned && !['V', 'H', 'P', 'E'].includes(tool)) chooseTool('V')
}
function cancelTool() {
  selected.clear()
  pinned = false
  chooseTool('V')
}

pin.onclick = () => {
  pinned = !pinned
  updateTool()
}

function syncBoard() {
  items = board.snapshot()
  syncImageBitmaps()
  const ids=new Set(items.map(i=>i.id))
  for(const id of selected) if(!ids.has(id)) selected.delete(id)
  const memo = board.get(input.dataset.id)||{}
  loadText(memo)
  canvas.setAttribute('aria-label', memo.text || '最初のメモ')
  cancelAnimationFrame(frame)
  render()
}
for (const action of ['undo', 'redo']) {
  byId(action).onclick = () => {
    if (!motion && !drag && !gesture && board[action]()) syncBoard()
  }
}

function hitAt(e) {
  const p = worldAt(camera.view, e.offsetX - width / 2, e.offsetY - height / 2)
  return paintOrder(items).findLast(i => {
    if(i.type==='group') return false
    const q=turn(i,p,-1)
    return i.kind ? shapeHit(i,q) : q.x>=i.x&&q.x<=i.x+i.w&&q.y>=i.y&&q.y<=i.y+i.h
  })
}

function positionPopup(element, x, y) {
  element.hidden = false
  element.style.left = Math.max(0, Math.min(x, width - element.offsetWidth)) + 'px'
  element.style.top = Math.max(0, Math.min(y, height - element.offsetHeight)) + 'px'
}

function updatePanels() {
  showDrawing()
  byId('undo').disabled = !board.canUndo
  byId('redo').disabled = !board.canRedo
  const chosen = items.filter(i => selected.has(i.id))
  const first = chosen[0]
  const single = chosen.length === 1
  byId('summary').textContent = single ?
    (first.type === 'area' ? 'エリア · ' + first.text : first.name || kinds[first.kind] || (first.type === 'image' ? '画像' : 'カード')) +
      '\n' + first.w + ' × ' + first.h + ' px' :
    chosen.length ? chosen.length + ' 件を選択' : '選択なし'
  showEditing()
  showImageEditing(single && first)
  showAreas(single&&first)
  byId('ink').disabled = !chosen.some(i => i.type !== 'image' && !fullyLocked(i) && !i.kind)
  const ink = first?.rich?.base.color || first?.ink || '#1e40af'
  if (byId('ink').value !== ink) byId('ink').value = ink
  for (const button of document.querySelectorAll('[data-action]')) {
    const action = button.dataset.action
    button.disabled = action === 'edit' ? !single || !writableText(first) || fullyLocked(first) :
      ['selection', 'clear'].includes(action) && !chosen.length
  }
  floating.hidden = true
  if (!first || tool !== 'V' || drag || wheelStart || !contextMenu.hidden || body.classList.contains('focus')) return
  const { x, y, zoom } = camera.view
  const rect=box(first)
  const left = width / 2 + (rect.x - x) * zoom
  const top = height / 2 + (rect.y - y) * zoom
  const bottom = top + rect.h * zoom
  if (left > width || top > height || left + rect.w * zoom < 0 || bottom < 0) return
  floating.hidden = false
  const above = top - floating.offsetHeight - 8
  positionPopup(floating, left + (rect.w * zoom - floating.offsetWidth) / 2,
    above >= 0 ? above : bottom + 30)
}

byId('ink').onchange = e => {
  const update = items.filter(i=>selected.has(i.id)&&i.type!=='image'&&!fullyLocked(i)&&!i.kind).map(i=>{
    const color=e.target.value
    if(!i.rich) return {...i,ink:color}
    const base={...i.rich.base,color}
    const runs=i.rich.runs.map(r=>({...r,style:{...r.style,color}}))
    return {...i,ink:color,rich:{...i.rich,base,runs}}
  })
  if (board.edit({ update })) {
    syncBoard()
  }
}

function closeContext() {
  contextMenu.hidden = true
}

function editCard(hit=objects()[0]) {
  if(!writableText(hit)||fullyLocked(hit)) return
  selected.clear()
  selected.add(hit.id)
  showEditing()
  showPanel('rightToggle', true)
  if (body.classList.contains('focus')) body.classList.add('peek')
  refresh()
  input.focus()
  input.select()
}

canvas.ondblclick = e => {
  const child=hitAt(e)
  if(tool==='V'&&child?.groupId) {
    selectItems([child])
    refresh()
  }
  if (tool === 'V' && writableText(child)) editCard(hitAt(e))
}
canvas.oncontextmenu = e => {
  e.preventDefault()
  if (drag) return
  const hit = hitAt(e)
  if (!hit || !selected.has(hit.id)) {
    selected.clear()
    if (hit) selected.add(rootOf(hit).id)
  }
  membershipMenu(hit)
  positionPopup(contextMenu, e.offsetX, e.offsetY)
  updatePanels()
  refresh()
}
document.addEventListener('pointerdown', e => {
  if (!contextMenu.hidden && !contextMenu.contains(e.target)) {
    closeContext()
    refresh()
  }
})
for (const button of document.querySelectorAll('[data-action]')) {
  button.onclick = () => {
    closeContext()
    const action = button.dataset.action
    if (action === 'edit') editCard()
    else if (action === 'clear') selected.clear()
    else byId(action).click()
    refresh()
  }
}

function showPanel(id, visible) {
  const toggle = byId(id)
  byId(toggle.getAttribute('aria-controls')).hidden = !visible
  toggle.setAttribute('aria-expanded', String(visible))
}
for (const id of ['leftToggle', 'rightToggle']) {
  byId(id).onclick = () => showPanel(id, byId(id).getAttribute('aria-expanded') !== 'true')
}

const splitter = byId('splitter')
const narrow = matchMedia('(max-width:720px)')
const panel = byId('properties')
byId('closePanel').onclick = () => {
  showPanel('rightToggle', false)
  canvas.focus()
}
function adaptPanel() {
  showPanel('rightToggle', !narrow.matches)
}
adaptPanel()
narrow.addEventListener('change', adaptPanel)

function setPanelWidth(width) {
  const value = Math.max(280, Math.min(640, Math.round(width)))
  body.style.setProperty('--panel', value + 'px')
  splitter.setAttribute('aria-valuenow', value)
}
splitter.setAttribute('aria-valuemin', '280')
splitter.setAttribute('aria-valuemax', '640')
setPanelWidth(340)
let resizeStart
splitter.onpointerdown = e => {
  if (e.button !== 0 || resizeStart) return
  resizeStart = { x: e.clientX, width: panel.clientWidth - splitter.offsetWidth }
  splitter.setPointerCapture(e.pointerId)
  body.classList.add('resizing')
}
splitter.onpointermove = e => {
  if (resizeStart && splitter.hasPointerCapture(e.pointerId))
    setPanelWidth(resizeStart.width + resizeStart.x - e.clientX)
}
splitter.onlostpointercapture = () => {
  resizeStart = null
  body.classList.remove('resizing')
}
splitter.ondblclick = () => setPanelWidth(340)
splitter.onkeydown = e => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const current = Number(splitter.getAttribute('aria-valuenow'))
  const targets = { ArrowLeft: current + 10, ArrowRight: current - 10, Home: 280, End: 640 }
  setPanelWidth(targets[e.key])
}

byId('theme').onclick = () => {
  byId('theme').setAttribute('aria-pressed', String(body.classList.toggle('dark')))
  options.hidePopover()
}
byId('about').onclick = () => {
  byId('files').hidePopover()
  dialog.showModal()
}
byId('fullscreen').onclick = async () => {
  options.hidePopover()
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    announce('全画面表示を切り替えられませんでした')
  }
}
document.addEventListener('fullscreenchange', () => {
  byId('fullscreen').setAttribute('aria-pressed', String(!!document.fullscreenElement))
  const button = byId('fullscreen')
  const label = document.fullscreenElement ? '全画面を終了' : '全画面'
  button.querySelector('span').textContent = button.title = label
  button.setAttribute('aria-label', label)
})

function focusMode(enabled) {
  body.classList.toggle('focus', enabled)
  body.classList.remove('peek')
  byId('focusMode').setAttribute('aria-pressed', String(enabled))
  byId('editMode').setAttribute('aria-pressed', String(!enabled))
  canvas.focus()
  refresh()
}
byId('editMode').onclick = () => focusMode(false)
byId('focusMode').onclick = () => focusMode(true)
document.addEventListener('pointermove', e => {
  if (!body.classList.contains('focus') || body.classList.contains('resizing') || drag || composing || document.querySelector(':popover-open')) return
  const distance = Math.min(e.clientX, e.clientY, innerWidth - e.clientX, innerHeight - e.clientY)
  if (distance <= 10) body.classList.add('peek')
  else if (e.target === canvas && document.activeElement !== input) body.classList.remove('peek')
})

window.addEventListener('keydown', e => {
  if (!e.defaultPrevented && !composing && !e.isComposing && e.keyCode !== 229 &&
    (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    saveOfbd(e.shiftKey ? 'new' : 'write')
    return
  }
  if (e.defaultPrevented || composing || e.isComposing || e.keyCode === 229 || dialog.open ||
      byId('downloadConfirmation').open || byId('storageDialog').open || document.querySelector(':popover-open') || e.target.isContentEditable ||
      e.target.closest?.('input, select, textarea, [role="textbox"]')) return
  if (e.key === 'Escape') {
    cancelTool()
    focusMode(false)
    return
  }
  if(e.key==='Tab'&&e.target===canvas&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&tool==='V'&&!motion&&!gesture&&!drag) {
    const list=objects(), i=list[0]
    if(list.length===1&&i.type==='sticky'&&!fullyLocked(i)) {
      e.preventDefault()
      return newText({x:i.x+i.w+16,y:i.y},true,i)
    }
  }
  if (editKey(e)) return
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
  if (e.code === 'Space' && !e.target.closest?.('button')) {
    e.preventDefault()
    canvas.classList.add('pan')
  }
  const key = e.key.toUpperCase()
  if (tools.has(key) && !e.repeat) {
    e.preventDefault()
    chooseTool(key)
  }
})

setupEditing()
setupDrawing()
setupImages()
setupOfbd()
setupRecovery()
updateTool()
new ResizeObserver(resize).observe(canvas)
resize()
announce('起動完了')
