'use strict'

const presentationSetup = byId('presentationSetup')
const presentationStage = byId('presentationStage')
const presentationSurface = byId('presentationSurface')
const presentationCanvas = byId('presentationCanvas')
const presentationLaser = byId('presentationLaser')
const presentationLaserDelay = 600
let presentationDocument, presentationDraft = [], presentationOrder = []
let presentationPages = [], presentationIndex = 0, presentationFrame = null
let laserPointer = null, laserTimer

function presentationOpen() {
  return presentationSetup.open || presentationStage.open
}

function updatePresentationStart() {
  byId('presentationStart').disabled = !presentationDraft.some(entry => entry.enabled)
}

function renderPresentationOrder() {
  const rows = presentationDraft.map((entry, index) => {
    const row = document.createElement('li')
    const controls = document.createElement('div')
    controls.className = 'presentation-row'
    const label = document.createElement('label')
    const check = document.createElement('input')
    check.type = 'checkbox'
    check.checked = entry.enabled
    check.onchange = () => {
      entry.enabled = check.checked
      updatePresentationStart()
    }
    label.append(check, entry.name)
    controls.append(label)
    for (const [step, title] of [[-1, '上へ'], [1, '下へ']]) {
      const button = document.createElement('button')
      const destination = index + step
      button.textContent = title
      button.setAttribute('aria-label', entry.name + 'を' + title)
      button.disabled = destination < 0 || destination >= presentationDraft.length
      button.onclick = () => {
        presentationDraft.splice(index, 1)
        presentationDraft.splice(destination, 0, entry)
        const next = renderPresentationOrder()[destination]
        const sameAction = next.querySelectorAll('button')[step < 0 ? 0 : 1]
        const focusTarget = sameAction.disabled ? next.querySelector('input') : sameAction
        focusTarget.focus()
      }
      controls.append(button)
    }
    row.append(controls)
    return row
  })
  byId('presentationOrder').replaceChildren(...rows)
  byId('presentationOrder').hidden = !rows.length
  byId('presentationInstructions').hidden = !rows.length
  byId('presentationEmpty').hidden = !!rows.length
  updatePresentationStart()
  return rows
}

function configurePresentation() {
  if (presentationOpen() || drag || motion || gesture || composing || ofbdBusy || importingImages) return
  if (!recoveryReady) {
    announce('起動処理が完了してから発表できます。')
    return
  }
  finishAreaNameEdit(true, true)
  closeContext()
  finishWheel()
  if (presentationDocument !== saveDocumentId) {
    presentationDocument = saveDocumentId
    presentationOrder = []
  }
  const available = new Map(areas().map(area => [area.id, areaLabel(area)]))
  presentationDraft = []
  for (const entry of presentationOrder) {
    if (!available.has(entry.id)) continue
    presentationDraft.push({ ...entry, name: available.get(entry.id) })
    available.delete(entry.id)
  }
  for (const [id, name] of available) presentationDraft.push({ id, name, enabled: true })
  renderPresentationOrder()
  presentationSetup.showModal()
}

function renderPresentation() {
  presentationFrame = null
  if (!presentationStage.open) return
  const area = presentationPages[presentationIndex]
  const { width: w, height: h } = presentationSurface.getBoundingClientRect()
  if (w < 1 || h < 1) return
  const density = Math.min(window.devicePixelRatio, 2, maxOutputSide / w, maxOutputSide / h,
    Math.sqrt(maxOutputPixels / (w * h)))
  const margin = Math.min(16, w / 8, h / 8) * density
  drawOutput(presentationCanvas, { rect: box(area), records: subtree(area) },
    { w: Math.max(1, Math.floor(w * density)), h: Math.max(1, Math.floor(h * density)), margin },
    { background: byId('background').value, guide: 'none' })
}

function schedulePresentationRender() {
  if (presentationStage.open) presentationFrame ??= requestAnimationFrame(renderPresentation)
}

function clearPresentationLaser() {
  clearTimeout(laserTimer)
  const pointer = laserPointer
  laserPointer = null
  presentationLaser.hidden = true
  if (pointer !== null && presentationSurface.hasPointerCapture(pointer))
    presentationSurface.releasePointerCapture(pointer)
}

function showPresentationPage() {
  clearPresentationLaser()
  const name = areaLabel(presentationPages[presentationIndex])
  const position = byId('presentationPosition')
  position.title = position.textContent = (presentationIndex + 1) + ' / ' + presentationPages.length + '　' + name
  presentationCanvas.setAttribute('aria-label', name)
  const previous = byId('presentationPrevious')
  const next = byId('presentationNext')
  previous.disabled = presentationIndex === 0
  next.disabled = presentationIndex === presentationPages.length - 1
  if (document.activeElement === previous && previous.disabled) next.focus()
  if (document.activeElement === next && next.disabled) previous.focus()
  schedulePresentationRender()
}

function startPresentation() {
  const itemsById = new Map(areas().map(area => [area.id, area]))
  const pages = presentationDraft.filter(entry => entry.enabled).map(entry => itemsById.get(entry.id)).filter(Boolean)
  if (!pages.length) return
  presentationOrder = presentationDraft
  presentationPages = pages
  presentationIndex = 0
  presentationSetup.close()
  presentationStage.showModal()
  showPresentationPage()
  byId('presentationEnd').focus()
}

function stepPresentation(step) {
  const next = presentationIndex + step
  if (next < 0 || next >= presentationPages.length) return
  presentationIndex = next
  showPresentationPage()
}

function presentationKey(e) {
  if (!presentationOpen()) return false
  const modifier = e.ctrlKey || e.metaKey
  if (modifier && ['p', 's'].includes(e.key.toLowerCase())) e.preventDefault()
  if (presentationStage.open && !e.defaultPrevented && !e.isComposing && !modifier && !e.altKey) {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault()
      stepPresentation(e.key === 'ArrowLeft' ? -1 : 1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      presentationStage.close()
    }
  }
  return true
}

function movePresentationLaser(e) {
  const { left, top, width, height } = presentationSurface.getBoundingClientRect()
  const x = e.clientX - left
  const y = e.clientY - top
  presentationLaser.hidden = x < 0 || x >= width || y < 0 || y >= height
  presentationLaser.style.transform = 'translate(' + x + 'px, ' + y + 'px)'
}

function setupPresentation() {
  byId('presentationOpen').onclick = configurePresentation
  byId('presentationStart').onclick = startPresentation
  byId('presentationCancel').onclick = () => presentationSetup.close()
  byId('presentationPrevious').onclick = () => stepPresentation(-1)
  byId('presentationNext').onclick = () => stepPresentation(1)
  byId('presentationEnd').onclick = () => presentationStage.close()
  presentationStage.addEventListener('close', () => {
    if (presentationStage.open) return
    clearPresentationLaser()
    cancelAnimationFrame(presentationFrame)
    presentationFrame = null
    presentationPages = []
    presentationCanvas.width = presentationCanvas.height = 0
    if (body.classList.contains('focus')) focusMode(false)
    byId('presentationOpen').focus()
  })
  new ResizeObserver(schedulePresentationRender).observe(presentationSurface)
  presentationSurface.onpointerdown = e => {
    if (e.button !== 0 || laserPointer !== null) return
    e.preventDefault()
    clearTimeout(laserTimer)
    laserPointer = e.pointerId
    presentationSurface.setPointerCapture(e.pointerId)
    movePresentationLaser(e)
  }
  presentationSurface.onpointermove = e => {
    if (e.pointerId === laserPointer) movePresentationLaser(e)
  }
  presentationSurface.onpointerup = e => {
    if (e.pointerId !== laserPointer) return
    movePresentationLaser(e)
    laserPointer = null
    laserTimer = setTimeout(clearPresentationLaser, presentationLaserDelay)
  }
  presentationSurface.onpointercancel = presentationSurface.onlostpointercapture = e => {
    if (e.pointerId === laserPointer) clearPresentationLaser()
  }
  presentationStage.oncontextmenu = presentationStage.ondragover = presentationStage.ondrop = e => e.preventDefault()
  document.addEventListener('fullscreenchange', () => {
    if (presentationStage.open && !document.fullscreenElement) presentationStage.close()
  })
  window.addEventListener('blur', clearPresentationLaser)
}
