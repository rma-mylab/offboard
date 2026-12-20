const colorPalette = byId('colorPalette')
const colorHex = byId('colorHex')
const colorTitle = byId('colorTitle')
const recentColors = []
const basicColors = ['#172554', '#2563eb', '#059669', '#f59e0b', '#dc2626', '#ffffff']
let colorSource
let applyPaletteColor
let colorToolbar

function commonColor(colors) {
  const color = colors[0]?.toLowerCase()
  return colors.every(value => value.toLowerCase() === color) ? color : undefined
}

function showColor(button, colors) {
  const color = commonColor(colors)
  button.style.setProperty('--swatch', color || '')
  const name = button.dataset.tooltip || button.textContent
  button.setAttribute('aria-label', name + ' ' + (color || (colors.length ? '複数の色' : '')))
}

function colorChoices(id, colors, current) {
  byId(id).replaceChildren(...colors.map(color => {
    const button = document.createElement('button')
    button.type = 'button'
    button.title = color
    button.setAttribute('aria-label', color)
    button.setAttribute('aria-pressed', String(color === current))
    button.style.setProperty('--swatch', color)
    button.onclick = () => applyPaletteColor(color)
    return button
  }))
}

function closeColorPalette() {
  const source = colorSource
  colorPalette.hidePopover()
  source?.focus({ preventScroll: true })
}

function bindColor(button, context, apply, toolbar) {
  button.classList.add('color-trigger')
  button.setAttribute('aria-haspopup', 'dialog')
  button.setAttribute('aria-controls', colorPalette.id)
  button.setAttribute('aria-expanded', 'false')
  button.onclick = () => {
    if (colorSource === button) return closeColorPalette()
    const state = context()
    if (!state) return
    if (colorSource) colorPalette.hidePopover()
    colorSource = button
    colorToolbar = toolbar
    button.setAttribute('aria-expanded', 'true')
    const current = commonColor(state.colors)
    colorTitle.textContent = button.dataset.tooltip || button.textContent
    byId('colorScope').textContent = state.scope
    const preview = byId('colorCurrent')
    preview.textContent = '現在の色 ' + (current || '複数の色')
    preview.style.setProperty('--swatch', current || '')
    colorChoices('recentColors', recentColors, current)
    byId('emptyColors').hidden = recentColors.length > 0
    colorChoices('basicColors', basicColors, current)
    colorHex.value = current || ''
    applyPaletteColor = color => {
      const sameTarget = context()?.key === state.key
      closeColorPalette()
      if (!sameTarget) return
      apply(color)
      const previous = recentColors.indexOf(color)
      if (previous >= 0) recentColors.splice(previous, 1)
      recentColors.unshift(color)
      if (recentColors.length > 6) recentColors.pop()
    }
    colorPalette.showPopover({ source: button })
    positionColorPalette()
    colorPalette.scrollTop = 0
    colorTitle.focus({ preventScroll: true })
  }
}

function positionColorPalette() {
  if (!colorSource) return
  if (!colorSource.getClientRects().length || colorSource.disabled) return colorPalette.hidePopover()
  const anchor = (colorToolbar || colorSource).getBoundingClientRect()
  if (!colorToolbar) colorPalette.style.removeProperty('max-height')
  const { width, height } = colorPalette.getBoundingClientRect()
  const below = anchor.bottom + 6, above = anchor.top - 6
  const left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8))
  if (!colorToolbar) {
    const y = height <= innerHeight - 8 - below ? below : above - height
    colorPalette.style.left = left + 'px'
    colorPalette.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px'
    return
  }
  const naturalHeight = Math.min(innerHeight - 16, colorPalette.scrollHeight + colorPalette.offsetHeight - colorPalette.clientHeight)
  const place = canvasPalettePosition(anchor, width, naturalHeight, left,
    colorToolbar.dataset.paletteSide === 'below' ? below : above - naturalHeight)
  colorPalette.style.maxHeight = place.height + 'px'
  colorPalette.style.left = place.x + 'px'
  colorPalette.style.top = place.y + 'px'
}

function canvasPalettePosition(anchor, width, height, left, preferredY) {
  const margin = 8, gap = 6, minHeight = 48
  const bottom = innerHeight - margin, lastX = innerWidth - margin - width
  const protectedRects = [anchor]
  const canvasRect = canvas.getBoundingClientRect()
  if (colorToolbar === inlineToolbar && inlineText?.direct) {
    const caret = inlineCaretRect(inlineText)
    protectedRects.push({left:canvasRect.left+caret.left,right:canvasRect.left+caret.right,
      top:canvasRect.top+caret.top,bottom:canvasRect.top+caret.bottom})
  }
  const list = objects()
  if (list.length === 1 && !motionLocked(list[0])) {
    const {x,y,zoom} = camera.view
    for (const point of [handle(list[0]), ...resizeGrips(list[0])]) {
      const cx = canvasRect.left + canvasRect.width/2 + (point.x-x)*zoom
      const cy = canvasRect.top + canvasRect.height/2 + (point.y-y)*zoom
      protectedRects.push({left:cx-9,right:cx+9,top:cy-9,bottom:cy+9})
    }
  }
  const blocks = protectedRects.map(r => ({left:r.left-gap,right:r.right+gap,top:r.top-gap,bottom:r.bottom+gap}))
    .sort((a,b) => a.top-b.top)
  const columns = new Set([left, margin, lastX,
    ...blocks.flatMap(block => [block.left-width, block.right])])
  const candidates = []
  // 各横位置で、キャレット・ハンドル・ツールバーを避けられる縦の空きを調べる。
  for (const x of columns) {
    if (x < margin || x > lastX) continue
    let top = margin
    for (const block of blocks.filter(r => x < r.right && x+width > r.left).concat({top:bottom,bottom})) {
      const end = Math.min(block.top, bottom)
      const available = Math.min(height, end-top)
      if (available >= minHeight) {
        const y = Math.max(top, Math.min(preferredY, end-available))
        candidates.push({x,y,height:available,distance:Math.hypot(x-left,y-preferredY)})
      }
      top = Math.max(top, block.bottom)
    }
  }
  const usable = candidate => Math.min(120, candidate.height)
  candidates.sort((a,b) => usable(b)-usable(a) || a.distance-b.distance)
  if (candidates.length) return candidates[0]
  // 高さが極端に小さい場合にも色の一覧をスクロールできる領域を確保する。
  const above = anchor.top-gap-margin, below = bottom-anchor.bottom-gap
  const available = Math.max(minHeight, above, below)
  const size = Math.min(height, available)
  const y = above > below ? anchor.top-gap-size : anchor.bottom+gap
  return {x:left,y:Math.max(margin,Math.min(y,bottom-size)),height:size}
}

colorPalette.addEventListener('beforetoggle', event => {
  if (event.newState !== 'closed') return
  colorSource?.setAttribute('aria-expanded', 'false')
  colorSource = colorToolbar = undefined
  refresh()
})
colorPalette.onkeydown = event => {
  if (event.key !== 'Escape' || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  closeColorPalette()
}
byId('closeColors').onclick = closeColorPalette
byId('customColor').onsubmit = event => {
  event.preventDefault()
  applyPaletteColor('#' + colorHex.value.slice(-6).toLowerCase())
}
