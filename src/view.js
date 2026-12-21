'use strict'

// 中心はボード座標。画面座標はキャンバス中心からの CSS px。
function worldAt(view, dx, dy) {
  return { x: view.x + dx / view.zoom, y: view.y + dy / view.zoom }
}

function limitZoom(z) {
  return Math.max(.05, Math.min(32, z))
}

function zoomAt(view, dx, dy, factor) {
  const zoom = limitZoom(view.zoom * factor)
  const delta = 1 / view.zoom - 1 / zoom
  return { x: view.x + dx * delta, y: view.y + dy * delta, zoom }
}

function fit(items, width, height) {
  if (!items.length) return null
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const { x, y, w, h } of items) {
    left = Math.min(left, x)
    top = Math.min(top, y)
    right = Math.max(right, x + w)
    bottom = Math.max(bottom, y + h)
  }
  return {
    x: (left + right) / 2, y: (top + bottom) / 2,
    zoom: limitZoom(Math.min((width - 48) / (right - left), (height - 48) / (bottom - top)))
  }
}

class Camera {
  view = { x: 0, y: 0, zoom: 1 }
  past = []
  future = []

  // 連続操作中は view だけを更新し、確定時に開始点を記録する。
  commit(start) {
    const { x, y, zoom } = this.view
    if (x === start.x && y === start.y && zoom === start.zoom) return
    this.past.push(start)
    if (this.past.length > 100) this.past.shift()
    this.future.length = 0
  }

  travel(forward) {
    const from = forward ? this.future : this.past
    if (!from.length) return
    const to = forward ? this.past : this.future
    to.push(this.view)
    this.view = from.pop()
  }
}

function drawGuides(ctx, guide, left, top, width, height, zoom, guideScale) {
  if (guide === 'none') return
  let gap = 32 * zoom
  while (gap < 16 * guideScale) gap *= 4
  while (gap > 128 * guideScale) gap /= 4
  const x0 = (-left * zoom % gap + gap) % gap
  const y0 = (-top * zoom % gap + gap) % gap
  ctx.fillStyle = '#8496b5'
  if (guide === 'dots') {
    for (let x = x0; x < width; x += gap)
      for (let y = y0; y < height; y += gap) ctx.fillRect(x - guideScale, y - guideScale, 2 * guideScale, 2 * guideScale)
  } else {
    ctx.fillStyle = '#b6c5db'
    for (let x = x0; x < width; x += gap) ctx.fillRect(Math.floor(x / guideScale) * guideScale, 0, guideScale, height)
    for (let y = y0; y < height; y += gap) ctx.fillRect(0, Math.floor(y / guideScale) * guideScale, width, guideScale)
  }
}

function paint(ctx, items, view, width, height, {
  background = '#ffffff', guide = 'none', guideScale = 1, areaBorders = true, areaHeadings = true,
  selected, hover, editingText, editingAreaName, moving = false, output = false
} = {}) {
  const { zoom } = view
  const { x: left, y: top } = worldAt(view, -width / 2, -height / 2)
  const right = left + width / zoom, bottom = top + height / zoom
  const margin = 2 / zoom
  const simplify = moving && !output && zoom < .12
  ctx.save()
  if (background) {
    ctx.fillStyle = background
    ctx.fillRect(0, 0, width, height)
  }
  drawGuides(ctx, guide, left, top, width, height, zoom, guideScale)
  ctx.scale(zoom, zoom)
  ctx.translate(-left, -top)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'center'
  ctx.font = '600 21px system-ui'
  ctx.lineWidth = margin
  for (const original of items) {
    const editing = editingText?.item.id === original.id ? editingText : null
    const item = editing?.item || original
    const { id, type, x, y, w, h, text, ink } = item
    const showText = editing || !simplify
    if (type === 'group') continue
    if (item.kind) {
      const hot = hover && item.kind === 'P' && !item.locked && !item.lock &&
        cut(item.points, turn(item,hover,-1), radiusWorld() + item.format.weight / 2)
      drawShape(ctx, item, zoom, !output && selected?.has(id), hot && turn(item,hover,-1))
      if(showText&&(text||editing)) {
        ctx.save()
        rotateCanvas(ctx,item)
        layoutText(ctx,item,true,editing)
        ctx.restore()
      }
      continue
    }
    const rect = type === 'image' ? box(item) : item
    if (!editing?.overflow && (!item.angle || type === 'image') && (rect.x + rect.w < left - margin || rect.x > right + margin ||
        rect.y + rect.h < top - margin || rect.y > bottom + margin)) continue
    ctx.save()
    if(item.angle) rotateCanvas(ctx,item)
    const area = type === 'area'
    if (type === 'image') drawImageItem(ctx, item)
    else if (area) {
      ctx.globalAlpha=1-(item.transparency??100)/100
      ctx.fillStyle=item.fill||'#bfdbfe'
      ctx.fillRect(x,y,w,h)
      ctx.globalAlpha=1
      ctx.lineWidth=item.weight||margin
      ctx.setLineDash(item.dash==='dash'?[10,6]:item.dash==='dot'?[2,4]:[])
    } else {
      ctx.fillStyle = item.type==='sticky'?item.paper:item.type==='text'?'transparent':'#dbeafe'
      ctx.beginPath()
      ctx.roundRect(x, y, w, h, 14)
      ctx.fill()
    }
    if (area && areaBorders && item.weight!==0 || (!output && selected?.has(id))) {
      ctx.strokeStyle = !output && selected?.has(id) ? '#2563eb' : item.border || '#aabbd4'
      ctx.strokeRect(x, y, w, h)
    }
    if (area) {
      if (showText && areaHeadings && text && editingAreaName !== id) {
        const heading = areaHeading(item)
        ctx.fillStyle = ink || '#1e40af'
        ctx.font = AREA_HEADING_FONT
        ctx.textAlign = heading.align
        ctx.fillText(text, heading.x, heading.y, heading.width)
      }
    } else if(showText) {
      if(editing||item.rich&&text) layoutText(ctx,item,true,editing)
      else if(text||type==='card') {
        ctx.fillStyle = ink || '#1e40af'
        ctx.fillText(text || '最初のメモ', x + w / 2, y + h / 2, Math.max(1,w - 32))
      }
    }
    ctx.restore()
  }
  ctx.restore()
}
