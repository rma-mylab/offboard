// Canvas の文字と同じ座標で選択を描く。textarea は OS の入力・IME・クリップボードを受け持つ。
let inlineDraftId, inlineText, textDrag, inlineAffinity, preferredTextX, revealTextCaret

function prepareInlineText(sceneItems) {
  const original = sceneItems.find(i => i.id === inlineDraftId)
  if (!original || fullyLocked(original) || inlineEditor.hidden && !draftEdited) return
  const direct = !inlineEditor.hidden
  const legacy = usesLegacyCardText(original)
  const item = {...original,text:draftText,rich:{base:baseStyle,box:boxStyle}}
  if (item.type === 'sticky') {
    item.paper = paper
    if (!motionLocked(item) && shape) Object.assign(item,{w:shape==='wide'?240:160,h:shape==='tall'?240:160})
  }
  let layout = textLayout(ctx,item,marks,legacy)
  if (item.type === 'sticky' && !motionLocked(item) && layout.height > item.h) {
    item.h = layout.height
    layout = textLayout(ctx,item,marks)
  }
  const start = input.selectionStart, end = input.selectionEnd
  const focus = input.selectionDirection === 'backward' ? start : end
  const line = layout.lines[inlineAffinity] || null
  const row = line && line.stops.some(stop => stop.offset === focus) ? line :
    layout.lines.findLast(line => line.stops[0].offset <= focus)
  const stop = row.stops.findLast(stop => stop.offset <= focus) || row.stops[0]
  const first = layout.lines[0], last = layout.lines.at(-1)
  const active = document.activeElement
  return {item,layout,row,stop,start,end,direct,
    focused:direct && active===input,
    toolbarFocused:direct && (inlineToolbar.contains(active) || panelTextEditor.contains(active) ||
      (colorSource===inlineColor || colorSource===byId('rich-color')) && colorPalette.contains(active)),
    overflow:direct && !layout.label && (first.y<item.y || last.y+last.h>item.y+item.h)}
}

function drawTextSelection(c,line,editing) {
  const {start,end,row,stop} = editing
  if (!editing.focused && !(editing.toolbarFocused && start < end)) return
  const lineStart = line.stops[0], lineEnd = line.stops.at(-1)
  if (start < end && end > lineStart.offset &&
      (start < lineEnd.offset || line.breakAfter && start === lineEnd.offset)) {
    const left = line.stops.findLast(stop => stop.offset <= start) || lineStart
    const right = line.stops.find(stop => stop.offset >= end) || lineEnd
    c.fillStyle = '#60a5fa88'
    const newline = line.breakAfter && end > lineEnd.offset ? 5 : 0
    c.fillRect(line.x+left.x,line.y,Math.max(1,right.x-left.x+newline),line.h)
  }
  if (start === end && line === row) {
    const zoom = camera.view.zoom
    c.fillStyle = '#fff'
    c.fillRect(line.x+stop.x-1.5/zoom,line.y,3/zoom,line.h)
    c.fillStyle = '#0f172a'
    c.fillRect(line.x+stop.x-.75/zoom,line.y,1.5/zoom,line.h)
  }
  if (compositionBackup) {
    const {start,end,text} = compositionBackup
    const compositionEnd = end+draftText.length-text.length
    if (compositionEnd>lineStart.offset && start<lineEnd.offset) {
      const left = line.stops.findLast(stop => stop.offset <= start) || lineStart
      const right = line.stops.find(stop => stop.offset >= compositionEnd) || lineEnd
      c.fillStyle = '#1d4ed8'
      c.fillRect(line.x+left.x,line.y+line.h-1,Math.max(0,right.x-left.x),1)
    }
  }
}

function screenTextPoint(item,x,y) {
  const p = turn(item,{x,y}), view = camera.view
  return {x:width/2+(p.x-view.x)*view.zoom,y:height/2+(p.y-view.y)*view.zoom}
}

function keepTextCaretVisible(editing) {
  if (!revealTextCaret || !(editing?.focused || editing?.toolbarFocused)) return
  revealTextCaret = false
  const {item,row,stop} = editing, x = row.x+stop.x
  const point = screenTextPoint(item,x,row.y+row.h/2)
  const endpoint = screenTextPoint(item,x,row.y)
  const view = camera.view
  const visible = visibleCanvasWidth()
  const mx = Math.min(visible/2,Math.max(12,Math.abs(point.x-endpoint.x)+3))
  const my = Math.min(height/2,Math.max(12,Math.abs(point.y-endpoint.y)+3))
  const dx = point.x-Math.max(mx,Math.min(visible-mx,point.x))
  const dy = point.y-Math.max(my,Math.min(height-my,point.y))
  if (dx || dy) camera.view = {...view,x:view.x+dx/view.zoom,y:view.y+dy/view.zoom}
}

function visibleCanvasWidth() {
  return panel.hidden ? width : Math.min(width,panel.getBoundingClientRect().left-canvas.getBoundingClientRect().left)
}

function inlineCaretRect({item,row,stop}) {
  const x = row.x + stop.x
  const a = screenTextPoint(item,x,row.y), b = screenTextPoint(item,x,row.y+row.h)
  return {left:Math.min(a.x,b.x)-2,right:Math.max(a.x,b.x)+2,
    top:Math.min(a.y,b.y),bottom:Math.max(a.y,b.y)}
}

function positionInlineEditor() {
  if (!inlineText?.direct) return
  const {item,row,stop} = inlineText
  const anchor = screenTextPoint(item,row.x+stop.x,row.y+row.h/2)
  const visible = visibleCanvasWidth()
  const size = Math.max(12,Math.min(32,row.h*camera.view.zoom))
  input.style.left = Math.max(0,Math.min(visible-2,anchor.x))+'px'
  input.style.top = Math.max(0,Math.min(height-size,anchor.y-size/2))+'px'
  input.style.fontSize = size+'px'
  placeCanvasToolbar(inlineToolbar, box(item), visible, inlineCaretRect(inlineText))
}

function placeCanvasToolbar(toolbar, bounds, visible, caret) {
  const margin = 4, gap = 10
  const {x,y,zoom} = camera.view
  const left = width/2+(bounds.x-x)*zoom, right = left+bounds.w*zoom
  const top = height/2+(bounds.y-y)*zoom, bottom = top+bounds.h*zoom
  toolbar.style.maxWidth = Math.max(0,visible-2*margin)+'px'
  const w = toolbar.offsetWidth, h = toolbar.offsetHeight
  const maxX = Math.max(margin,visible-w-margin), maxY = Math.max(margin,height-h-margin)
  const clampX = x => Math.max(margin,Math.min(maxX,x))
  const clampY = y => Math.max(margin,Math.min(maxY,y))
  const center = clampX((left+right-w)/2), middle = clampY((top+bottom-h)/2)
  const above = Math.min(top,caret?.top ?? top)-h-gap
  const below = Math.max(bottom+20,caret?.bottom ?? bottom)+gap
  const before = Math.min(left,caret?.left ?? left)-w-gap
  const after = Math.max(right,caret?.right ?? right)+gap
  const choices = [[center,above],[center,below],[before,middle],[after,middle]]
  const position = choices.find(([x,y]) => x>=margin && x<=maxX && y>=margin && y<=maxY)
  const avoid = caret || {left:(left+right)/2,right:(left+right)/2,top,bottom:bottom+20}
  const fallback = [[center,margin],[center,maxY],[margin,middle],[maxX,middle]]
  const clearance = ([x,y]) => Math.max(avoid.left-x-w,x-avoid.right,avoid.top-y-h,y-avoid.bottom)
  const [px,py] = position || fallback.reduce((best,next) => clearance(next)>clearance(best) ? next : best)
  toolbar.style.left = px+'px'
  toolbar.style.top = py+'px'
  toolbar.dataset.paletteSide = py+h/2 < (avoid.top+avoid.bottom)/2 ? 'above' : 'below'
}

function textPoint(e,editing) {
  const rect = canvas.getBoundingClientRect()
  return turn(editing.item,worldAt(camera.view,e.clientX-rect.left-width/2,e.clientY-rect.top-height/2),-1)
}

function textHit(e,editing) {
  const p = textPoint(e,editing), lines = editing.layout.lines
  const row = lines.find(line => p.y < line.y+line.h) || lines.at(-1)
  return {row,stop:nearestTextStop(row,p.x)}
}

function nearestTextStop(row,x) {
  for (const [index,stop] of row.stops.entries()) {
    const next = row.stops[index+1]
    if (!next || x-row.x < (stop.x+next.x)/2) return stop
  }
}

function selectInlineText(editing,row,offset,anchor=offset) {
  inlineAffinity = editing.layout.lines.indexOf(row)
  input.setSelectionRange(Math.min(anchor,offset),Math.max(anchor,offset),offset<anchor?'backward':'forward')
  showStyle()
  refresh()
}

function textLabelHit(layout,p) {
  return layout.lines.some(line => p.y>=line.y && p.y<=line.y+line.h && p.x>=line.x-4 && p.x<=line.x+line.w+4)
}

function overInlineText(e,editing = inlineText) {
  if (!editing?.direct || input.disabled) return false
  const p = textPoint(e,editing), item = editing.item
  const hit = hitAt(e,false,item)
  const inLabel = (editing.layout.label || editing.overflow) && textLabelHit(editing.layout,p)
  return hit?.id===item.id || inLabel
}

function beginTextSelection(e) {
  if (e.button!==0 || inlineEditor.hidden) return false
  const editing = prepareInlineText(items)
  if (!editing || !overInlineText(e,editing)) return false
  if (composing) return true
  e.preventDefault()
  input.focus({preventScroll:true})
  const {row,stop} = textHit(e,editing)
  const anchor = e.shiftKey ? (input.selectionDirection==='backward' ? input.selectionEnd : input.selectionStart) : stop.offset
  textDrag = {id:e.pointerId,anchor,editing}
  preferredTextX = null
  canvas.setPointerCapture(e.pointerId)
  selectInlineText(editing,row,stop.offset,anchor)
  return true
}

function moveTextSelection(e) {
  if (textDrag?.id!==e.pointerId) return false
  if (!inlineEditor.hidden && !input.disabled) {
    const {editing,anchor} = textDrag
    const {row,stop} = textHit(e,editing)
    selectInlineText(editing,row,stop.offset,anchor)
  }
  return true
}

function endTextSelection(e) {
  if (textDrag?.id!==e.pointerId) return false
  textDrag = null
  if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId)
  revealTextCaret = true
  refresh()
  return true
}

function moveInlineCaret(e) {
  if (inlineEditor.hidden) return
  if (['ArrowLeft','ArrowRight'].includes(e.key)) inlineAffinity = preferredTextX = null
  const editing = prepareInlineText(items)
  if (!editing || e.ctrlKey || e.metaKey || e.altKey) return
  if (!['ArrowUp','ArrowDown','Home','End'].includes(e.key)) return
  e.preventDefault()
  const {layout,row,stop} = editing
  let target = row, offset
  if (e.key==='Home' || e.key==='End') {
    preferredTextX = null
    offset = (e.key==='Home' ? row.stops[0] : row.stops.at(-1)).offset
  } else {
    preferredTextX ??= row.x+stop.x
    const index = layout.lines.indexOf(row)+(e.key==='ArrowUp'?-1:1)
    target = layout.lines[index] || row
    offset = nearestTextStop(target,preferredTextX).offset
  }
  const anchor = e.shiftKey ? (input.selectionDirection==='backward'?editing.end:editing.start) : offset
  revealTextCaret = true
  selectInlineText(editing,target,offset,anchor)
}
