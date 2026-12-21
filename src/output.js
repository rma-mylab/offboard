'use strict'

const outputDialog = byId('outputDialog')
const outputPicker = byId('outputPicker')
const printPages = byId('printPages')
const maxOutputSide = 8192
const maxOutputPixels = 16_000_000
const printPixelBudget = 32_000_000
let outputMode, outputAreas, outputAreaIds, outputViewport, outputRegion
let outputReduction = 1, outputBusy = false, outputFrame, outputDrag, outputFocus

function outputBounds(records) {
  const points = []
  for (const item of records) {
    const { x, y, w, h } = box(item)
    const stroke = item.format?.line ? item.format.weight : item.type === 'area' ? (item.weight ?? 2) : 0
    const pad = stroke / 2 + (stroke && ['A', 'both'].includes(item.kind) ? 9 + 2 * stroke : 0)
    points.push({ x: x - pad, y: y - pad }, { x: x + w + pad, y: y + h + pad })
    if (item.text && item.rich && linear(item.kind)) {
      const center = centerOf(item)
      const halfWidth = Math.max(item.w, 180) / 2
      const halfHeight = layoutText(ctx, item, false) / 2
      for (const dx of [-halfWidth, halfWidth])
        for (const dy of [-halfHeight, halfHeight])
          points.push(turn(item, { x: center.x + dx, y: center.y + dy }))
    }
  }
  const rect = bounds(points)
  return { ...rect, w: Math.max(1, rect.w), h: Math.max(1, rect.h) }
}

function outputViewRect() {
  const view = camera.view
  const panelLeft = panel.hidden || getComputedStyle(panel).visibility === 'hidden' ? width :
    panel.getBoundingClientRect().left - canvas.getBoundingClientRect().left
  const topLeft = worldAt(view, -width / 2, -height / 2)
  return { rect: { ...topLeft, w: Math.max(1, Math.min(panelLeft, width)) / view.zoom, h: height / view.zoom }, scale: view.zoom }
}

function outputJobs() {
  const scope = byId('outputScope').value
  if (scope === 'batch' || scope === 'area') {
    const ids = scope === 'batch' || outputMode === 'print' ? outputAreaIds : [byId('outputArea').value].filter(Boolean)
    const nodes = new Map(items.map(item => [item.id, item]))
    const records = new Map(ids.map(id => [id, []]))
    for (const item of items) {
      if (item.type === 'group') continue
      let root = item
      while (root.groupId) root = nodes.get(root.groupId)
      let area = isArea(root) ? root : nodes.get(root.areaId)
      while (area) {
        records.get(area.id)?.push(item)
        area = nodes.get(area.parentAreaId)
      }
    }
    return ids.map(id => {
      const area = nodes.get(id)
      return { name: area.text || 'エリア', id, rect: box(area), records: records.get(id) }
    })
  }

  const records = (scope === 'selected' ? expand(items.filter(i => selected.has(i.id))) : items)
    .filter(i => i.type !== 'group')
  if (scope === 'selected' && !records.length || scope === 'region' && !outputRegion) return []
  const region = scope === 'view' ? outputViewport :
    { rect: scope === 'region' ? outputRegion : records.length ? outputBounds(records) : outputViewport.rect, scale: 1 }
  return [{ name: storedBoardName, records, ...region }]
}

function outputOptions() {
  if (outputMode === 'print') return { background: '#ffffff', guide: 'none', areaBorders: true, areaHeadings: true }
  const background = byId('outputBackground').value
  return {
    background: background === 'board' ? byId('background').value : background === 'white' ? '#ffffff' : null,
    guide: byId('outputGuide').value, areaBorders: byId('outputBorders').checked, areaHeadings: byId('outputHeadings').checked
  }
}

function outputNumber(id, fallback) {
  const input = byId(id)
  if (!input.value && !input.validity.badInput) return fallback
  if (!input.validity.valid || !Number.isSafeInteger(input.valueAsNumber)) throw Error('寸法と余白は有効な整数で入力してください。')
  return input.valueAsNumber
}

function outputPngSizes(jobs) {
  const margin = outputNumber('outputMargin', 0)
  const scale = Number(byId('outputScale').value)
  const w = outputNumber('outputWidth', null)
  const h = outputNumber('outputHeight', null)
  if (w !== null && w <= 2 * margin || h !== null && h <= 2 * margin)
    throw Error('幅と高さは、両側の余白を足した値より大きくしてください。')
  return jobs.map(({rect, scale: base = 1}) => {
    const density = w !== null ? (w - 2 * margin) / rect.w :
      h !== null ? (h - 2 * margin) / rect.h : scale * base
    const sizing = [
      w ?? Math.ceil(rect.w * density) + 2 * margin,
      h ?? Math.ceil(rect.h * density) + 2 * margin
    ]
    return {
      w: Math.max(1, Math.floor(sizing[0] * outputReduction)),
      h: Math.max(1, Math.floor(sizing[1] * outputReduction)),
      margin: Math.floor(margin * outputReduction)
    }
  })
}

function outputPrintSizes(jobs) {
  const sizes = jobs.map(({rect}) => {
    const scale = 2200 / Math.max(rect.w, rect.h)
    return { w: rect.w * scale, h: rect.h * scale }
  })
  const pixels = sizes.reduce((sum, {w,h}) => sum + w * h, 0)
  const factor = Math.min(1, Math.sqrt(printPixelBudget / pixels))
  return sizes.map(({w,h}) => ({w:Math.max(1, Math.floor(w * factor)), h:Math.max(1, Math.floor(h * factor)), margin:0}))
}

function outputLimitFactor(sizes) {
  return sizes.reduce((limit, {w,h}) => Math.min(limit, maxOutputSide / w, maxOutputSide / h,
    Math.sqrt(maxOutputPixels / (w * h))), 1)
}

function drawOutput(surface, job, size, options, previewScale = 1) {
  surface.width = Math.max(1, Math.round(size.w * previewScale))
  surface.height = Math.max(1, Math.round(size.h * previewScale))
  const context = surface.getContext('2d')
  if (!context) throw Error('画像の描画領域を確保できませんでした。')
  const margin = Math.min(size.margin * previewScale, (surface.width - 1) / 2, (surface.height - 1) / 2)
  const { x, y, w, h } = job.rect
  const zoom = Math.min((surface.width - 2 * margin) / w, (surface.height - 2 * margin) / h)
  const drawWidth = w * zoom, drawHeight = h * zoom
  if (options.background) {
    context.fillStyle = options.background
    context.fillRect(0, 0, surface.width, surface.height)
  }
  context.translate((surface.width - drawWidth) / 2, (surface.height - drawHeight) / 2)
  context.beginPath()
  context.rect(0, 0, drawWidth, drawHeight)
  context.clip()
  paint(context, paintOrder(job.records), { x: x + w / 2, y: y + h / 2, zoom },
    drawWidth, drawHeight, { ...options, background: null, guideScale: previewScale, output: true })
}

function renderOutputAreaList() {
  const host = byId('outputAreaList')
  const available = new Map(outputAreas.map(area => [area.id, area]))
  const chosen = outputAreaIds.map(id => available.get(id))
  const rows = new Map()
  host.replaceChildren()
  for (const area of [...chosen, ...outputAreas.filter(a => !outputAreaIds.includes(a.id))]) {
    const index = outputAreaIds.indexOf(area.id)
    const row = document.createElement('li')
    const label = document.createElement('label')
    const check = document.createElement('input')
    const name = areaLabel(area)
    check.type = 'checkbox'
    check.checked = index !== -1
    check.onchange = () => {
      if (check.checked) outputAreaIds.push(area.id)
      else outputAreaIds.splice(index, 1)
      renderOutputAreaList().get(area.id).querySelector('input').focus()
      scheduleOutputPreview(true)
    }
    label.append(check, name)
    row.append(label)
    if (outputMode === 'print' && index !== -1) {
      for (const [direction, title] of [[-1,'上へ'], [1,'下へ']]) {
        const button = document.createElement('button')
        const next = index + direction
        button.textContent = title
        button.setAttribute('aria-label', name + 'を' + title)
        button.disabled = next < 0 || next >= outputAreaIds.length
        button.onclick = () => {
          const other = outputAreaIds[next]
          outputAreaIds[next] = area.id
          outputAreaIds[index] = other
          const focused = renderOutputAreaList().get(area.id)
          const target = focused.querySelectorAll('button')[direction === -1 ? 0 : 1]
          const focusTarget = target.disabled ? focused.querySelector('input') : target
          focusTarget.focus()
          scheduleOutputPreview(true)
        }
        row.append(button)
      }
    }
    host.append(row)
    rows.set(area.id, row)
  }
  return rows
}

function syncOutputScope() {
  const scope = byId('outputScope').value
  byId('outputSingleArea').hidden = scope !== 'area' || outputMode === 'print'
  byId('outputAreas').hidden = scope !== 'batch' && !(scope === 'area' && outputMode === 'print')
  byId('pickOutputRegion').hidden = scope !== 'region'
  byId('pickOutputRegion').textContent = outputRegion ? '範囲を選び直す' : 'キャンバスで範囲を指定'
  byId('confirmOutput').textContent = outputMode === 'print' ? '印刷ダイアログを開く' :
    scope === 'batch' ? 'ZIPを保存' : 'PNGを保存'
  scheduleOutputPreview(true)
}

function makeOutputPlan() {
  const jobs = outputJobs()
  if (!jobs.length) throw Error({
    selected: 'キャンバスでオブジェクトを選択してください。',
    region: 'キャンバスで範囲を指定してください。'
  }[byId('outputScope').value] || '出力するエリアを選択してください。')
  if (jobs.length > ZIP_ENTRIES) throw Error('一度に出力するエリア数を減らしてください。')
  return {
    jobs, options: outputOptions(),
    sizes: outputMode === 'print' ? outputPrintSizes(jobs) : outputPngSizes(jobs)
  }
}

function outputImagesReady(jobs) {
  return jobs.every(job => job.records.every(item => !item.asset || imageBitmaps.has(item.asset)))
}

function refreshOutputPreview() {
  outputFrame = null
  if (!outputDialog.open || outputBusy) return
  const preview = byId('outputPreview')
  const action = byId('confirmOutput')
  const feedback = byId('outputFeedback')
  const dimensions = byId('outputDimensions')
  const pages = byId('outputPage')
  const reduce = byId('reduceOutput')
  preview.hidden = action.disabled = byId('outputPageLabel').hidden = reduce.hidden = true
  feedback.textContent = dimensions.textContent = ''
  try {
    const { jobs, options, sizes } = makeOutputPlan()
    const previous = pages.value
    pages.replaceChildren(...jobs.map((job, index) => new Option((index + 1) + '. ' + job.name, job.id || 'single')))
    pages.value = jobs.some(job => job.id === previous) ? previous : pages.options[0].value
    byId('outputPageLabel').hidden = jobs.length <= 1
    const index = pages.selectedIndex
    const size = sizes[index]
    const factor = outputMode === 'png' ? outputLimitFactor(sizes) : 1
    const ready = outputImagesReady(jobs)
    dimensions.textContent = outputMode === 'print' ? jobs.length + ' ページ' :
      size.w + ' × ' + size.h + ' px' + (jobs.length > 1 ? ' · ' + jobs.length + ' 枚' : '')
    if (factor < 1) {
      reduce.hidden = false
      feedback.textContent = '画像が上限（1辺8,192 px、1,600万画素）を超えています。' +
        '約 ' + Math.max(1, Math.floor(100 * factor)) + '% に縮小できます。'
    } else if (!ready) feedback.textContent = '画像の読み込みが完了すると出力できます。'
    const zoom = Math.min(1, 500 / size.w, 360 / size.h)
    drawOutput(preview, jobs[index], size, options, zoom)
    preview.hidden = false
    action.disabled = factor < 1 || !ready
  } catch (error) {
    feedback.textContent = error.message
  }
}

function scheduleOutputPreview(reset = false) {
  if (reset === true) outputReduction = 1
  if (outputDialog.open) outputFrame ??= requestAnimationFrame(refreshOutputPreview)
}

function openOutput(mode) {
  if (outputBusy || !outputPicker.hidden || dialog.open || byId('storageDialog').open ||
      byId('downloadConfirmation').open || drag || motion || gesture || composing || ofbdBusy || importingImages) return
  if (mode === 'png' && draftEdited) {
    byId('outputs').hidePopover()
    return announce('先に編集中の文字・書式を反映してください', { wrap: true })
  }
  finishAreaNameEdit(true, true)
  if (!outputDialog.open) {
    outputFocus = document.activeElement
    outputViewport = outputViewRect()
    outputRegion = null
    outputAreas = areas()
    const first = outputAreas.find(area => selected.has(area.id)) || outputAreas[0]
    outputAreaIds = first ? [first.id] : []
    const area = byId('outputArea')
    area.replaceChildren(...outputAreas.map(item => new Option(areaLabel(item), item.id)))
    if (first) area.value = first.id
    byId('outputScope').value = 'board'
    byId('outputGuide').value = byId('guide').value
  }
  byId('outputs').hidePopover()
  closeContext()
  outputMode = mode
  byId('outputHeading').textContent = mode === 'print' ? '印刷・PDF保存' : 'PNG画像'
  const scope = byId('outputScope')
  scope.querySelector('[value=batch]').hidden = mode === 'print'
  scope.querySelector('[value=batch]').disabled = mode === 'print'
  if (mode === 'print' && scope.value === 'batch') scope.value = 'area'
  byId('outputPngSettings').hidden = mode === 'print'
  byId('outputAreasLabel').textContent = mode === 'print' ? '印刷するエリアとページ順' : '出力するエリア'
  renderOutputAreaList()
  if (!outputDialog.open) outputDialog.showModal()
  syncOutputScope()
}

function outputKey(e) {
  const modifier = e.ctrlKey || e.metaKey
  const key = e.key.toLowerCase()
  if ((!outputPicker.hidden || outputDialog.open) && modifier && key === 's') e.preventDefault()
  if (!outputPicker.hidden) {
    if (e.key === 'Escape') {
      e.preventDefault()
      finishOutputPick()
    }
    return true
  }
  if (!e.defaultPrevented && !composing && !e.isComposing && e.keyCode !== 229 && !e.altKey &&
      modifier && !e.shiftKey && key === 'p') {
    e.preventDefault()
    openOutput('print')
    return true
  }
  return outputDialog.open
}

function setOutputPicker(active) {
  outputPicker.hidden = !active
  for (const element of document.querySelectorAll('body > :is(header, aside, nav)')) element.inert = active
  canvas.inert = active
  byId('inlineEditor').inert = active
  if (active) byId('cancelOutputPick').focus()
}

function finishOutputPick(rect) {
  outputDrag = null
  byId('outputOutline').hidden = true
  setOutputPicker(false)
  if (rect) outputRegion = rect
  outputDialog.showModal()
  syncOutputScope()
  byId('pickOutputRegion').focus()
}

function outputPickPoint(e) {
  const rect = canvas.getBoundingClientRect()
  return { x: Math.max(0, Math.min(rect.width, e.clientX - rect.left)),
    y: Math.max(0, Math.min(rect.height, e.clientY - rect.top)) }
}

function outputPickRect(e) {
  return bounds([outputDrag.start, outputPickPoint(e)])
}

function safeOutputName(name) {
  return Array.from(name.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').trim()).slice(0, 72).join('') || 'Offboard'
}

async function createOutputPng(job, size, options) {
  const surface = document.createElement('canvas')
  try {
    drawOutput(surface, job, size, options)
    const blob = await new Promise(resolve => surface.toBlob(resolve, 'image/png'))
    if (!blob?.size) throw Error('PNGを生成できませんでした。寸法を小さくしてください。')
    return blob
  } finally {
    surface.width = surface.height = 0
  }
}

async function saveOutputPng(jobs, sizes, options) {
  const base = safeOutputName(storedBoardName)
  if (byId('outputScope').value !== 'batch') {
    const file = await createOutputPng(jobs[0], sizes[0], options)
    downloadFile({ file, name: (jobs[0].id ? safeOutputName(jobs[0].name) : base) + '.png' })
    return
  }
  const entries = new Map()
  const check = ok => { if (!ok) throw Error('ZIPの上限を超えました。寸法かエリア数を減らしてください。') }
  let bytes = 22
  for (const [index, job] of jobs.entries()) {
    const name = String(index + 1).padStart(3, '0') + '-' + safeOutputName(job.name) + '.png'
    const file = await createOutputPng(job, sizes[index], options)
    bytes += file.size + 76 + 2 * zipEncoder.encode(name).length
    check(bytes <= ZIP_MAX)
    entries.set(name, file)
  }
  const file = await writeStoredZip(entries, { namePattern: /^\d{3,4}-[^/\\]+\.png$/u, utf8: true, check })
  downloadFile({ file, name: base + '.zip' })
}

function printOutput(jobs, sizes, options) {
  printPages.replaceChildren()
  const sheets = document.createDocumentFragment()
  for (const [index, job] of jobs.entries()) {
    const sheet = document.createElement('div')
    const surface = document.createElement('canvas')
    drawOutput(surface, job, sizes[index], options)
    surface.setAttribute('aria-label', job.name)
    sheet.append(surface)
    sheets.append(sheet)
  }
  printPages.replaceChildren(sheets)
  window.print()
}

async function confirmOutput() {
  if (outputBusy) return
  const action = byId('confirmOutput')
  const feedback = byId('outputFeedback')
  let plan
  try {
    plan = makeOutputPlan()
    if (!outputImagesReady(plan.jobs) || outputLimitFactor(plan.sizes) < 1)
      throw Error('出力する画像と寸法を確認してください。')
  } catch (error) {
    feedback.textContent = error.message
    return
  }
  outputBusy = true
  action.disabled = byId('closeOutput').disabled = true
  for (const control of outputDialog.querySelectorAll('input, select, #pickOutputRegion, #reduceOutput, #outputAreaList button'))
    control.disabled = true
  try {
    const { jobs, options, sizes } = plan
    if (outputMode === 'print') printOutput(jobs, sizes, options)
    else {
      feedback.textContent = '画像を生成しています。'
      await saveOutputPng(jobs, sizes, options)
      feedback.textContent = 'ダウンロードを開始しました。'
    }
  } catch (error) {
    feedback.textContent = error.message
  } finally {
    outputBusy = false
    action.disabled = byId('closeOutput').disabled = false
    for (const control of outputDialog.querySelectorAll('input, select, #pickOutputRegion, #reduceOutput'))
      control.disabled = false
    renderOutputAreaList()
    action.focus()
  }
}

function setupOutput() {
  byId('openPngOutput').onclick = () => openOutput('png')
  byId('openPrintOutput').onclick = () => openOutput('print')
  byId('outputScope').onchange = syncOutputScope
  byId('outputArea').onchange = () => scheduleOutputPreview(true)
  byId('outputPage').onchange = () => scheduleOutputPreview()
  byId('outputPngSettings').oninput = () => scheduleOutputPreview(true)
  byId('closeOutput').onclick = () => outputDialog.close()
  outputDialog.oncancel = e => { if (outputBusy) e.preventDefault() }
  outputDialog.addEventListener('close', () => {
    if (outputPicker.hidden && !outputDialog.open) {
      byId('outputPreview').width = byId('outputPreview').height = 0
      printPages.replaceChildren()
      outputFocus?.focus()
      if (document.activeElement === document.body) byId('export').focus()
    }
  })
  byId('confirmOutput').onclick = confirmOutput
  byId('reduceOutput').onclick = () => {
    outputReduction *= outputLimitFactor(makeOutputPlan().sizes)
    scheduleOutputPreview()
  }
  byId('pickOutputRegion').onclick = () => {
    setOutputPicker(true)
    outputDialog.close()
    byId('cancelOutputPick').focus()
  }
  byId('cancelOutputPick').onclick = () => finishOutputPick()
  outputPicker.onpointerdown = e => {
    if (e.button !== 0 || e.target.closest('button') || outputDrag) return
    outputDrag = { id: e.pointerId, start: outputPickPoint(e), view: camera.view }
    outputPicker.setPointerCapture(e.pointerId)
  }
  outputPicker.onpointermove = e => {
    if (outputDrag?.id !== e.pointerId) return
    const { x, y, w, h } = outputPickRect(e)
    const outline = byId('outputOutline')
    outline.hidden = false
    Object.assign(outline.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: h + 'px' })
  }
  outputPicker.onpointerup = e => {
    if (outputDrag?.id !== e.pointerId) return
    const rect = outputPickRect(e)
    const { view } = outputDrag
    if (rect.w < 3 || rect.h < 3) {
      outputDrag = null
      byId('outputOutline').hidden = true
      return
    }
    const corner = worldAt(view, rect.x - width / 2, rect.y - height / 2)
    finishOutputPick({ ...corner, w: rect.w / view.zoom, h: rect.h / view.zoom })
  }
  outputPicker.onpointercancel = outputPicker.onlostpointercapture = e => {
    if (outputDrag?.id !== e.pointerId) return
    outputDrag = null
    byId('outputOutline').hidden = true
  }
  window.addEventListener('afterprint', () => printPages.replaceChildren())
}
