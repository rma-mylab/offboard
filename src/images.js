'use strict'

const IMAGE_ACCEPT = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp'
const BOARD_IMAGE_BYTES = 100_000_000
const BOARD_IMAGE_PIXELS = 64_000_000
const imageRefs = new Map()
const imageMeta = new WeakMap()
const imageBitmaps = new Map()
const imageRegistry = new FinalizationRegistry(({ key, ref }) => {
  if (imageRefs.get(key) === ref) imageRefs.delete(key)
})
let visibleAssets = new Set(), restoringImages = false, importingImages = false

async function decodeImage(asset) {
  let bitmap
  try {
    bitmap = await createImageBitmap(asset)
    checkImageSize(bitmap.width, bitmap.height)
    return bitmap
  } catch {
    bitmap?.close()
    throw Error('画像を読み込めませんでした')
  }
}

async function syncImageBitmaps() {
  visibleAssets = new Set(items.filter(i => i.type === 'image').map(i => i.asset))
  for (const [asset, bitmap] of imageBitmaps) {
    if (visibleAssets.has(asset)) continue
    bitmap.close()
    imageBitmaps.delete(asset)
  }
  if (restoringImages) return
  restoringImages = true
  const failed = new Set()
  try {
    for (;;) {
      const asset = [...visibleAssets].find(a => !imageBitmaps.has(a) && !failed.has(a))
      if (!asset) break
      try {
        const bitmap = await decodeImage(asset)
        if (visibleAssets.has(asset) && !imageBitmaps.has(asset)) {
          imageMeta.set(asset, { w: bitmap.width, h: bitmap.height })
          imageBitmaps.set(asset, bitmap)
          refresh()
          scheduleOutputPreview()
          schedulePresentationRender()
        } else bitmap.close()
      } catch {
        failed.add(asset)
        announce('復元した画像を表示できませんでした')
      }
    }
  } finally {
    restoringImages = false
  }
}

function drawImageItem(ctx, item) {
  const bitmap = imageBitmaps.get(item.asset)
  if (!bitmap) return
  const { x, y, w, h, flipX, flipY, opacity = 100 } = item
  const [left, top, right, bottom] = item.crop || [0, 0, 0, 0]
  const bw = bitmap.width, bh = bitmap.height
  ctx.save()
  ctx.globalAlpha = opacity / 100
  ctx.translate(x + (flipX ? w : 0), y + (flipY ? h : 0))
  ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1)
  ctx.drawImage(bitmap, left * bw / 100, top * bh / 100,
    (100 - left - right) * bw / 100, (100 - top - bottom) * bh / 100, 0, 0, w, h)
  ctx.restore()
}

function imageBudget(assets) {
  let bytes = 0, pixels = 0
  for (const asset of assets) {
    const size = imageMeta.get(asset)
    bytes += asset.size
    pixels += size ? size.w * size.h : 0
  }
  if (bytes > BOARD_IMAGE_BYTES || pixels > BOARD_IMAGE_PIXELS)
    throw Error('ボードの画像容量または画素数が上限を超えています')
}

async function importImages(files, point, replace) {
  if (!files.length || importingImages || drag || gesture || motion) return
  importingImages = true
  const prepared = new Map(), accepted = []
  const assets = new Set(items.filter(i => i.asset && i.id !== replace?.id).map(i => i.asset))
  let rejected = 0, reason = ''
  announce('画像を確認しています…')
  try {
    for (const file of files) {
      let bitmap
      try {
        const { type, key } = await identifyImage(file)
        let asset = imageRefs.get(key)?.deref()
        if (!asset) {
          // 型は拡張子やブラウザーから渡された MIME 値ではなく、実形式から指定する。
          asset = file.slice(0, file.size, type)
          bitmap = await decodeImage(asset)
          const ref = new WeakRef(asset)
          imageRefs.set(key, ref)
          imageRegistry.register(asset, { key, ref })
          imageMeta.set(asset, { w: bitmap.width, h: bitmap.height })
        }
        const next = new Set(assets).add(asset)
        imageBudget(next)
        assets.add(asset)
        if (bitmap) prepared.set(asset, bitmap)
        accepted.push(asset)
      } catch (error) {
        bitmap?.close()
        rejected++
        reason ||= error.message
      }
    }
    if (!accepted.length) return announce(reason)
    if (drag || gesture || motion) return announce('操作を終えてから画像を取り込んでください')
    const target = replace && items.find(i => i.id === replace.id)
    if (replace && (!target || target.asset !== replace.asset || motionLocked(target)))
      return announce('差し替え対象を確認してください')
    imageBudget(new Set([...items.filter(i => i.asset && i !== target).map(i => i.asset), ...accepted]))
    if (target && target.asset === accepted[0]) return announce('同じ画像が選択されました')

    // Undo 中だけ残っていた資産の再取込でも、表示まで同じ Blob を使う。
    for (const [asset, bitmap] of prepared) imageBitmaps.set(asset, bitmap)
    prepared.clear()
    if (target) {
      const asset = accepted[0], source = imageMeta.get(asset)
      const scale = Math.min(target.w / source.w, target.h / source.h)
      commitScene({ update: [{ ...imageDimensions(target, source.w * scale, source.h * scale), asset, crop: null }] })
    } else {
      let z = (items.at(-1)?.z ?? -1) + 1
      const add = accepted.map((asset, index) => {
        const source = imageMeta.get(asset)
        const scale = Math.min(1, Math.min(width, height) / camera.view.zoom * .65 / Math.max(source.w, source.h))
        const w = source.w * scale, h = source.h * scale
        const offset = index * 24 / camera.view.zoom
        return board.create('image', { asset, w, h, x: point.x - w / 2 + offset, y: point.y - h / 2 + offset, z: z++ })
      })
      commitScene({ add })
      selectItems(add)
      if (tool === 'I') completeTool()
      else if (tool !== 'V') chooseTool('V')
    }
    syncBoard()
    canvas.focus({ preventScroll: true })
    announce(target ? '画像を差し替えました' : `${accepted.length} 枚の画像を取り込みました` +
      (rejected ? `。${rejected} 件を拒否しました（${reason}）` : ''))
  } catch (error) {
    announce(error.message)
    syncImageBitmaps()
  } finally {
    for (const bitmap of prepared.values()) bitmap.close()
    importingImages = false
  }
}

function imageDimensions(item, w, h) {
  const { x, y } = centerOf(item)
  return { ...item, w, h, x: x - w / 2, y: y - h / 2 }
}

function chooseImages(replace, point) {
  if (importingImages) return
  const field = byId('imageFiles')
  field.multiple = !replace
  field.value = ''
  field.onchange = () => {
    const files = [...field.files]
    field.value = ''
    importImages(files, point || { ...camera.view }, replace)
  }
  field.click()
}

function setupImages() {
  byId('imageFiles').accept = IMAGE_ACCEPT
  const external = data => [...data.types].some(type => ['Files', 'text/uri-list', 'text/html', 'text/plain'].includes(type))
  const editable = el => el.isContentEditable || el.closest?.('input, select, textarea, [role="textbox"]')
  const handlesDrop = e => !e.defaultPrevented && external(e.dataTransfer) &&
    (!editable(e.target) || e.dataTransfer.types.includes('Files'))
  // ブラウザー既定のファイルやリンクのナビゲーションを抑える。内部のエリア操作はそのまま通す。
  window.addEventListener('dragover', e => {
    if (!handlesDrop(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = e.target === canvas && e.dataTransfer.types.includes('Files') ? 'copy' : 'none'
  })
  window.addEventListener('drop', e => {
    if (!handlesDrop(e)) return
    e.preventDefault()
    if (e.target === canvas && e.dataTransfer.files.length) importImages([...e.dataTransfer.files], cursorPoint(e))
    else announce('画像ファイルをキャンバスにドロップしてください。URLは使用できません')
  })
  const boardClipboard = 'application/x-offboard-selection'
  const clipboardOwner = crypto.randomUUID()
  const onBoard = e => !e.defaultPrevented && !dialog.open && !presentationOpen() &&
    !composing && !contextOpen() && !editable(e.target)
  for (const action of ['copy', 'cut']) window.addEventListener(action, e => {
    if (!onBoard(e) || tool !== 'V' || motion || drag || gesture || !objects().length || !e.clipboardData) return
    e.preventDefault()
    e.clipboardData.setData(boardClipboard, clipboardOwner)
    command(action)
  })
  window.addEventListener('paste', e => {
    if (!onBoard(e)) return
    e.preventDefault()
    const owner = e.clipboardData?.getData(boardClipboard)
    if (owner) {
      if (owner === clipboardOwner && tool === 'V') command('paste')
      return
    }
    const files = [...(e.clipboardData?.files || [])]
    if (files.length) importImages(files, { ...camera.view })
    else if (e.clipboardData?.getData('text/uri-list') ||
        /^(?:https?:|data:|file:|blob:|\/\/)/i.test(e.clipboardData?.getData('text/plain').trim() || '') ||
        /<img\b/i.test(e.clipboardData?.getData('text/html') || '')) announce('画像の URL は使用できません')
    else if (tool === 'V') command('paste')
  })

  for (const button of byId('imageEdit').querySelectorAll('button')) button.onclick = () => {
    const [item] = objects()
    if (item?.type !== 'image' || fullyLocked(item) || drag || motion || gesture) return
    if (button.id === 'imageReplace') {
      if (!motionLocked(item)) chooseImages(item)
      return
    }
    if (button.id === 'imageFlipX' || button.id === 'imageFlipY') {
      const key = button.id === 'imageFlipX' ? 'flipX' : 'flipY'
      commitScene({ update: [{ ...item, [key]: !item[key] }], preserve: true })
    } else {
      if (motionLocked(item)) return
      const crop = button.id === 'imageCropReset' ? [0, 0, 0, 0] : cropFields().map(f => f.valueAsNumber)
      const source = imageMeta.get(item.asset)
      if (crop.some(v => !Number.isFinite(v) || v < 0) ||
          100 - crop[0] - crop[2] < 100 / source.w || 100 - crop[1] - crop[3] < 100 / source.h)
        return announce('切抜き後に幅と高さがそれぞれ1画素以上残るように指定してください')
      const [l,t,r,b] = item.crop || [0, 0, 0, 0]
      if (crop.every((v, j) => v === [l,t,r,b][j])) return
      const w = item.w * (100 - crop[0] - crop[2]) / (100 - l - r)
      const h = item.h * (100 - crop[1] - crop[3]) / (100 - t - b)
      commitScene({ update: [{ ...imageDimensions(item, w, h), crop }] })
      cropSource = null
    }
    syncBoard()
  }
  byId('imageOpacity').onchange = e => {
    const [item] = objects(), opacity = e.target.valueAsNumber
    if (item?.type !== 'image' || fullyLocked(item) || drag || motion || gesture) return
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 100) {
      e.target.value = item.opacity ?? 100
      return
    }
    if (opacity === (item.opacity ?? 100)) return
    commitScene({ update: [{ ...item, opacity }], preserve: true })
    syncBoard()
  }
}

const cropFields = () => [...byId('imageEdit').querySelectorAll('[data-crop]')]
let cropSource
function showImageEditing(item) {
  const panel = byId('imageEdit')
  panel.hidden = tool !== 'V' || item?.type !== 'image'
  if (panel.hidden) { cropSource = null; return }
  const full = fullyLocked(item), fixed = motionLocked(item)
  byId('imageOpacity').disabled = byId('imageFlipX').disabled = byId('imageFlipY').disabled = full
  byId('imageCropApply').disabled = byId('imageCropReset').disabled = byId('imageReplace').disabled = !!fixed
  byId('imageFlipX').setAttribute('aria-pressed', String(!!item.flipX))
  byId('imageFlipY').setAttribute('aria-pressed', String(!!item.flipY))
  if (document.activeElement !== byId('imageOpacity')) byId('imageOpacity').value = item.opacity ?? 100
  const key = item.id + ':' + (item.crop || [0, 0, 0, 0]).join(',')
  for (const [j, field] of cropFields().entries()) {
    field.disabled = !!fixed
    if (key !== cropSource) field.value = item.crop?.[j] || 0
  }
  cropSource = key
}
