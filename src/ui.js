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
const contextButtons = [...contextMenu.querySelectorAll('button')]
let contextItems, contextSelection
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
  closeContext()
  for (const menu of document.querySelectorAll(':popover-open')) menu.hidePopover()
})
byId('minus').onclick = () => navigate(zoomAt(camera.view, 0, 0, 1 / 1.2))
byId('plus').onclick = () => navigate(zoomAt(camera.view, 0, 0, 1.2))

function announce(message, { wrap = false } = {}) {
  if (blocked) return
  statusLine.classList.toggle('wrap-status', wrap)
  statusLine.textContent = message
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
  setShapeGrip()
  endDrag(true)
  closeContext()
  if (key !== tool) {
    pinned = false
    moveTextInput(false)
    panelTextActive = false
  }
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

function syncBoard({ textApplied = false } = {}) {
  setShapeGrip()
  items = board.snapshot()
  syncImageBitmaps()
  const ids=new Set(items.map(i=>i.id))
  for(const id of selected) if(!ids.has(id)) selected.delete(id)
  const memo = board.get(input.dataset.id)
  if (textApplied || !writableText(memo) ||
      !draftEdited && !composing && (!textEditingActive() || textSource(memo) !== loadedTextSource)) loadText(memo)
  canvas.setAttribute('aria-label', memo?.text || 'ボードの描画領域')
  cancelAnimationFrame(frame)
  render()
}
for (const action of ['undo', 'redo']) {
  byId(action).onclick = () => {
    if (!motion && !drag && !gesture && board[action]()) syncBoard()
  }
}

function hitAt(e, includeLabels=false, draftItem) {
  const p = worldAt(camera.view, e.offsetX - width / 2, e.offsetY - height / 2)
  return paintOrder(items).findLast(original => {
    const i = original.id===draftItem?.id ? draftItem : original
    if(i.type==='group') return false
    const q=turn(i,p,-1)
    if(includeLabels && linear(i.kind) && i.text && i.rich && textLabelHit(textLayout(ctx,i),q)) return true
    if(includeLabels && isArea(i) && areaHeadingHit(i,q)) return true
    return i.kind ? shapeHit(i,q) : q.x>=i.x&&q.x<=i.x+i.w&&q.y>=i.y&&q.y<=i.y+i.h
  })
}

function visibleAreaHeading(point) {
  for (const item of paintOrder(items).reverse()) {
    if (item.type === 'group') continue
    const local = turn(item, point, -1)
    const inside = local.x >= item.x && local.x <= item.x + item.w &&
      local.y >= item.y && local.y <= item.y + item.h
    if (isArea(item)) {
      if (areaHeadingHit(item, local)) return item
      if (inside && item.transparency === 0) return
    } else if (item.kind) {
      if (shapeHit(item, local) ||
          (linear(item.kind) && item.text && item.rich && textLabelHit(textLayout(ctx, item), local))) return
    } else if (inside) {
      if (item.type !== 'text') return
      if (item.text && item.rich) {
        const { lines } = textLayout(ctx, item)
        if (lines.some(line => local.y >= line.y && local.y <= line.y + line.h &&
            line.glyphs.some(run => local.x >= line.x + run.x && local.x <= line.x + run.x + run.w &&
              (run.segment.trim() || run.s.marker || run.s.underline || run.s.strike)))) return
      }
    }
  }
}

let previousPanelSelection = ''
function updatePanels() {
  showDrawing()
  byId('undo').disabled = !board.canUndo
  byId('redo').disabled = !board.canRedo
  const chosen = items.filter(i => selected.has(i.id))
  const first = chosen[0]
  const single = chosen.length === 1
  const selectionKey = chosen.map(item => item.id).join(',')
  if (selectionKey !== previousPanelSelection && !panel.contains(document.activeElement))
    panel.querySelector('.panelBody').scrollTop = 0
  previousPanelSelection = selectionKey
  const selectionHint = byId('selectionHint')
  selectionHint.hidden = tool !== 'V' || chosen.length > 0
  if (!selectionHint.hidden) {
    const sampleMemo = sampleMemoId && board.get(sampleMemoId)
    const hint = !items.length ? '「テキスト」か「付箋」を選び、キャンバスをクリックします。' :
      sampleMemo && !fullyLocked(sampleMemo) ? 'サンプルのメモは、ダブルクリックで編集できます。' :
      'キャンバスで編集する対象を選択してください。'
    if (selectionHint.textContent !== hint) selectionHint.textContent = hint
  }
  const lock = single && (first.lock || inherited(first) || motionLocked(first))
  const lockLabel = !lock ? '' : fullyLocked(first) ? ' · 完全ロック' :
    first.lock || inherited(first) ? ' · 位置ロック' : ' · ロック済みの子を含む'
  byId('summary').textContent = single ?
    (first.type === 'area' ? (first.text ? 'エリア · ' + first.text : areaLabel(first)) : first.name || objectTypeLabel(first)) +
      lockLabel + (inherited(first) ? '（親グループ）' : '') + '\n' + first.w + ' × ' + first.h + ' px' :
    chosen.length ? chosen.length + ' 件を選択' : '選択なし'
  showEditing()
  showImageEditing(single && first)
  showAreas(single&&first)
  const canChangeMembership = showMembership(single && first)
  const ink = inkColorContext(chosen)
  byId('ink').hidden = byId('ink').disabled = !ink
  if (ink) showColor(byId('ink'), ink.colors)
  const allowed = {
    edit: single && writableText(first) && !fullyLocked(first),
    membership: canChangeMembership,
    selection: chosen.length > 0,
    clear: chosen.length > 0,
    all: true,
    origin: true
  }
  for (const button of floating.querySelectorAll('[data-action]')) button.hidden = !allowed[button.dataset.action]
  for (const button of contextButtons) {
    const action = button.dataset.action
    button.hidden = button.disabled = !allowed[action]
  }
  contextMenu.querySelector('hr').hidden = !chosen.length
  if (contextOpen() && (contextItems !== items || contextSelection.size !== selected.size ||
      [...contextSelection].some(id => !selected.has(id)))) closeContext()
  if (!first || tool !== 'V' || !inlineEditor.hidden || drag || wheelStart || contextOpen() || body.classList.contains('focus')) {
    floating.hidden = true
    return
  }
  const { x, y, zoom } = camera.view
  const rect=envelope(chosen)
  const left = width / 2 + (rect.x - x) * zoom
  const top = height / 2 + (rect.y - y) * zoom
  const bottom = top + rect.h * zoom
  const visibleWidth = visibleCanvasWidth()
  floating.hidden = visibleWidth < 40 || left >= visibleWidth || top > height || left + rect.w * zoom < 0 || bottom < 0
  if (floating.hidden) return
  const selectedObjects = objects()
  byId('canvasDuplicate').hidden = !selectedObjects.length
  byId('canvasFront').hidden = !selectedObjects.some(removable)
  updateCanvasColor(byId('canvasInk'), ink)
  for (const [key,button] of canvasDrawingColors) updateCanvasColor(button, canvasDrawingContext(key))
  placeCanvasToolbar(floating, rect, visibleWidth)
}

const canSetInk = i => (isArea(i) || writableText(i)) && !i.kind && !fullyLocked(i)
function inkColorContext(chosen) {
  const editable = chosen.filter(canSetInk)
  if (!editable.length) return
  return {
    key: editable.map(i => i.id).join(','),
    scope: '選択対象 ' + editable.length + ' 件の文字全体' +
      (editable.length < chosen.length ? '（編集できる対象のみ）' : ''),
    colors: editable.flatMap(i => [i.rich?.base.color || i.ink || '#1e40af',
      ...(i.rich?.runs.map(run => run.style.color) || [])])
  }
}
const selectedInkContext = () => !floating.hidden && inkColorContext(items.filter(i => selected.has(i.id)))
function applyInkColor(color) {
  const update = items.filter(i=>selected.has(i.id)&&canSetInk(i)).map(i=>{
    if(!i.rich) return {...i,ink:color}
    const base={...i.rich.base,color}
    const runs=i.rich.runs.map(r=>({...r,style:{...r.style,color}}))
    return {...i,ink:color,rich:{...i.rich,base,runs}}
  })
  if (board.edit({ update })) {
    syncBoard()
  }
}
bindColor(byId('ink'), () => inkColorContext(items.filter(i => selected.has(i.id))), applyInkColor)
bindColor(byId('canvasInk'), selectedInkContext, applyInkColor, floating)

const canvasDrawingColors = new Map([['stroke',byId('canvasStroke')],['fill',byId('canvasFill')]])
const canvasColorTargets = key => targets().filter(i => key === 'stroke' || !linear(i.kind))
function canvasDrawingContext(key) {
  const chosen = canvasColorTargets(key)
  if (!floating.hidden && chosen.length) return drawingColorContext(key, chosen)
}
for (const [key,button] of canvasDrawingColors)
  bindColor(button, () => canvasDrawingContext(key), color => applyFormat({[key]:color},canvasColorTargets(key)), floating)
function updateCanvasColor(button, state) {
  button.hidden = !state
  if (state) showColor(button, state.colors)
}
byId('canvasDuplicate').onclick = () => command('duplicate')
byId('canvasFront').onclick = () => command('front')

const canvasTooltip = byId('canvasTooltip')
let hoveredTool
function updateHoveredTool(event) {
  const button = event.target.closest('[data-tooltip]')
  if (hoveredTool === button) return
  hoveredTool = button
  refresh()
}
function clearHoveredTool() {
  if (!hoveredTool) return
  hoveredTool = null
  refresh()
}
document.addEventListener('keydown', clearHoveredTool)
for (const toolbar of [floating,inlineToolbar]) {
  toolbar.addEventListener('pointerover', updateHoveredTool)
  toolbar.addEventListener('pointermove', updateHoveredTool)
  toolbar.addEventListener('pointerleave', clearHoveredTool)
  toolbar.addEventListener('focusin', refresh)
  toolbar.addEventListener('focusout', refresh)
}
function positionCanvasTooltip() {
  const focused = document.activeElement
  const source = hoveredTool?.getClientRects().length ? hoveredTool :
    focused?.matches('main [data-tooltip]:focus-visible') ? focused : null
  const anchor = source?.getBoundingClientRect()
  canvasTooltip.hidden = !anchor?.width || source.disabled || !!colorSource
  if (canvasTooltip.hidden) return
  canvasTooltip.textContent = source.dataset.tooltip
  const area = canvas.getBoundingClientRect()
  const toolbar = source.closest('[role=toolbar]').getBoundingClientRect()
  const w = canvasTooltip.offsetWidth, h = canvasTooltip.offsetHeight
  const above = toolbar.top-area.top-h-4
  const left = anchor.left-area.left+(anchor.width-w)/2
  canvasTooltip.style.left = Math.max(4,Math.min(visibleCanvasWidth()-w-4,left))+'px'
  canvasTooltip.style.top = Math.max(4,Math.min(height-h-4,above>=4 ? above : toolbar.bottom-area.top+4))+'px'
}

function contextOpen() {
  return contextMenu.matches(':popover-open')
}

function closeContext(restoreFocus = contextMenu.contains(document.activeElement)) {
  if (!contextOpen()) return
  contextMenu.hidePopover()
  if (restoreFocus) canvas.focus({ preventScroll: true })
  refresh()
}

function showContext(point) {
  closeContext(false)
  updatePanels()
  const rect = canvas.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  contextItems = items
  contextSelection = new Set(selected)
  contextMenu.style.width = Math.min(230, rect.width) + 'px'
  contextMenu.style.maxHeight = rect.height + 'px'
  contextMenu.showPopover()
  const size = contextMenu.getBoundingClientRect()
  contextMenu.style.left = Math.max(rect.left, Math.min(point.x, rect.right - size.width)) + 'px'
  contextMenu.style.top = Math.max(rect.top, Math.min(point.y, rect.bottom - size.height)) + 'px'
  contextMenu.scrollTop = 0
  floating.hidden = true
  contextButtons.find(button => !button.hidden).focus({ preventScroll: true })
}

function keyboardContextPoint() {
  const rect = canvas.getBoundingClientRect()
  const chosen = items.filter(i => selected.has(i.id))
  if (chosen.length) {
    const bounds = envelope(chosen)
    const {x, y, zoom} = camera.view
    const left = rect.left + rect.width / 2 + (bounds.x - x) * zoom
    const top = rect.top + rect.height / 2 + (bounds.y - y) * zoom
    const right = left + bounds.w * zoom, bottom = top + bounds.h * zoom
    if (left < rect.right && right >= rect.left && top < rect.bottom && bottom >= rect.top)
      return { x: Math.max(rect.left, left), y: Math.min(rect.bottom, bottom) }
  }
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
}

function textEditingActive() {
  return !inlineEditor.hidden || panelTextActive
}

function endTextEditing() {
  inlineDraftId = undefined
  moveTextInput(false)
  panelTextActive = false
}

function moveTextInput(direct) {
  if (direct === !inlineEditor.hidden) return
  const { selectionStart, selectionEnd, selectionDirection, scrollTop } = input
  inlineEditor.hidden = !direct
  panelTextActive = !direct
  panelTextInput.hidden = direct
  const destination = direct ? inlineEditor : panelTextInput
  destination.prepend(input)
  if (direct) {
    setShapeGrip()
    input.removeAttribute('aria-describedby')
    input.removeAttribute('aria-keyshortcuts')
    showStyle()
  } else {
    canvas.classList.remove('text-select')
    for (const property of ['left','top','font-size']) input.style.removeProperty(property)
    input.setAttribute('aria-describedby', 'textTarget')
    input.setAttribute('aria-keyshortcuts', 'Control+Shift+Enter')
  }
  input.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
  input.scrollTop = scrollTop
}

function openPanelText(focus = input) {
  if (composing) return
  moveTextInput(false)
  panelTextActive = true
  updatePanels()
  showPanel('rightToggle', true)
  if (body.classList.contains('focus')) body.classList.add('peek')
  focus.focus()
  refresh()
}

function editCard(hit=objects()[0], direct=true, pointer) {
  if(composing||!writableText(hit)||fullyLocked(hit)) return
  if(draftEdited&&input.dataset.id!==hit.id) return continueTextDraft()
  const resume = (textEditingActive() || draftEdited) && input.dataset.id === hit.id
  if (input.dataset.id !== hit.id) moveTextInput(false)
  panelTextActive = false
  selected.clear()
  selected.add(hit.id)
  showEditing(hit)
  if (direct) {
    if (narrow.matches) showPanel('rightToggle', false)
    inlineDraftId = hit.id
    moveTextInput(true)
    input.focus({ preventScroll: true })
    if (!resume && pointer) {
      const editing = prepareInlineText(items)
      const {row,stop} = textHit(pointer,editing)
      selectInlineText(editing,row,stop.offset)
    } else if (!resume) input.setSelectionRange(input.value.length, input.value.length)
    revealTextCaret = true
  } else {
    openPanelText()
    if (!resume) input.select()
  }
  refresh()
}

function continueTextDraft() {
  if (inlineEditor.hidden) openPanelText(input.disabled ? byId('discardTextDraft') : input)
  else (input.disabled ? byId('cancelInlineText') : input).focus({ preventScroll: true })
  announce('編集中の文字・書式を反映するか、取り消してください')
}
byId('showTextFormatting').onclick = () => openPanelText(input.disabled ? byId('discardTextDraft') : byId('rich-font'))

canvas.ondblclick = e => {
  if (tool !== 'V') return
  const child=hitAt(e,true)
  if (isArea(child) || child?.type === 'text') {
    const heading = visibleAreaHeading(cursorPoint(e))
    if (heading) return beginAreaNameEdit(heading)
  }
  if(child?.groupId) {
    selectItems([child])
    refresh()
  }
  if (writableText(child) && (inlineEditor.hidden || child.id!==inlineDraftId)) editCard(child,true,e)
}
function openPointerContext(e) {
  if (drag || motion || gesture) return
  finishWheel()
  const hit = hitAt(e)
  if (!hit || !selected.has(hit.id) && !ancestors(hit).some(group => selected.has(group.id))) {
    selected.clear()
    if (hit) selected.add(rootOf(hit).id)
  }
  showContext({ x: e.clientX, y: e.clientY })
  refresh()
}
canvas.oncontextmenu = e => {
  e.preventDefault()
  // マウスの右クリックはドラッグ判定後に pointerup から開く。
  if (e.button !== 2 || (e.pointerType && e.pointerType !== 'mouse')) openPointerContext(e)
}
document.addEventListener('pointerdown', e => {
  if (!contextMenu.contains(e.target)) closeContext(false)
})
contextMenu.onkeydown = e => {
  e.stopPropagation()
  if (e.key === 'Tab') return closeContext(true)
  if (e.key === 'Enter' || e.key === ' ') return
  e.preventDefault()
  if (e.key === 'Escape') return closeContext(true)
  const available = contextButtons.filter(button => !button.hidden)
  const index = available.indexOf(document.activeElement)
  if (e.key === 'ArrowDown') available[(index + 1) % available.length].focus()
  if (e.key === 'ArrowUp') available[(index + available.length - 1) % available.length].focus()
  if (e.key === 'Home') available[0].focus()
  if (e.key === 'End') available.at(-1).focus()
}
for (const button of document.querySelectorAll('[data-action]')) {
  button.onclick = () => {
    closeContext()
    const action = button.dataset.action
    if (action === 'edit') editCard()
    else if (action === 'membership') {
      showPanel('rightToggle', true)
      if (body.classList.contains('focus')) body.classList.add('peek')
      byId('membership').focus()
    } else if (action === 'clear') selected.clear()
    else byId(action).click()
    refresh()
  }
}

function showPanel(id, visible) {
  if (id === 'rightToggle' && visible && narrow.matches && !composing) moveTextInput(false)
  const toggle = byId(id)
  byId(toggle.getAttribute('aria-controls')).hidden = !visible
  toggle.setAttribute('aria-expanded', String(visible))
  refresh()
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
  refresh()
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
byId('about').onclick = async () => {
  byId('files').hidePopover()
  byId('file').focus()
  dialog.showModal()
  const icon = byId('authorIcon')
  if (!icon.hidden) return
  // Decode the bundled image locally without adding an image source to the CSP.
  const bytes = Uint8Array.from(atob(icon.dataset.webp), char => char.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/webp' })).catch(() => null)
  if (!bitmap) return
  icon.getContext('2d').drawImage(bitmap, 0, 0)
  bitmap.close()
  icon.hidden = false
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
  if (presentationOpen() || !body.classList.contains('focus') || body.classList.contains('resizing') ||
      drag || composing || document.querySelector(':popover-open')) return
  const distance = Math.min(e.clientX, e.clientY, innerWidth - e.clientX, innerHeight - e.clientY)
  if (distance <= 10) body.classList.add('peek')
  else if (e.target === canvas && !panel.contains(document.activeElement)) body.classList.remove('peek')
})

window.addEventListener('keydown', e => {
  if (presentationKey(e)) return
  if (outputKey(e)) return
  if (!e.defaultPrevented && !composing && !e.isComposing && e.keyCode !== 229 &&
    (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
    e.preventDefault()
    saveOfbd(e.shiftKey ? 'new' : 'write')
    return
  }
  if (e.defaultPrevented || composing || e.isComposing || e.keyCode === 229 || dialog.open ||
      byId('downloadConfirmation').open || byId('storageDialog').open || document.querySelector(':popover-open') || e.target.isContentEditable ||
      e.target.closest?.('input, select, textarea, [role="textbox"]')) return
  if (inlineToolbar.contains(e.target)) return
  if (e.target === canvas && e.altKey && e.key === 'F10' && !floating.hidden) {
    e.preventDefault()
    floating.querySelector('button:not([hidden])').focus({preventScroll:true})
    return
  }
  if (e.target === canvas && !motion && !gesture && !drag &&
      (e.key === 'ContextMenu' || e.key === 'F10' && e.shiftKey)) {
    e.preventDefault()
    finishWheel()
    showContext(keyboardContextPoint())
    return
  }
  if (e.key === 'Escape') {
    if (drag) return endDrag(true)
    if (motion?.shapeResize) {
      e.preventDefault()
      return stopMotion(true)
    }
    if (e.target === canvas && textEditingActive()) {
      e.preventDefault()
      return cancelText()
    }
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
  if (e.code === 'Space' && !e.target.closest?.('button, summary')) {
    e.preventDefault()
    if (!motion?.shapeResize) setShapeGrip()
    canvas.classList.add('pan')
  }
  const key = e.key.toUpperCase()
  if (tools.has(key) && !e.repeat) {
    e.preventDefault()
    chooseTool(key)
  }
})

setupEditing()
byId('membership').onchange = changeMembership
setupDrawing()
setupImages()
setupOfbd()
setupRecovery()
setupOutput()
setupPresentation()
updateTool()
new ResizeObserver(resize).observe(canvas)
resize()
announce('起動完了')
