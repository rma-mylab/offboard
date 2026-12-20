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
  const below = anchor.bottom + 6, above = anchor.top - 6
  const spaceBelow = innerHeight - 8 - below, spaceAbove = above - 8
  let openBelow
  if (colorToolbar) {
    openBelow = colorToolbar.dataset.paletteSide === 'below'
    const available = openBelow ? spaceBelow : spaceAbove, other = openBelow ? spaceAbove : spaceBelow
    if (available < Math.min(120, other)) openBelow = !openBelow
    colorPalette.style.maxHeight = Math.max(0, openBelow ? spaceBelow : spaceAbove) + 'px'
  } else {
    colorPalette.style.removeProperty('max-height')
    openBelow = colorPalette.offsetHeight <= spaceBelow
  }
  const { width, height } = colorPalette.getBoundingClientRect()
  const y = openBelow ? below : above - height
  colorPalette.style.left = Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px'
  colorPalette.style.top = Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px'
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
