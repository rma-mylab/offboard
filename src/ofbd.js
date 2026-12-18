'use strict'

const ofbdExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const ofbdPath = a => 'assets/' + a.id + '.' + ofbdExtensions[a.type]
const ofbdJson = v => new Blob([JSON.stringify(v)], { type: 'application/json' })
const ofbdPreviewWidth = 512
const ofbdPreviewHeight = 320
let ofbdBusy = false

async function ofbdEntry(entries, path, max) {
  const entry = entries.get(path)
  ofbdCheck(entry && entry.blob.size <= max, 'ファイル構成または容量が .ofbd v1 の上限と一致しません')
  zipCheck(await zipCRC(entry.blob) === entry.crc)
  return entry.blob
}
async function ofbdReadJson(entries, path, max) {
  const blob = await ofbdEntry(entries, path, max)
  try {
    return JSON.parse(zipDecoder.decode(await blob.arrayBuffer()))
  } catch {
    throw Error('JSON データが破損しています')
  }
}
function ofbdLimitAssets(assets) {
  ofbdCheck(assets.length <= OFBD_ASSETS &&
    assets.reduce((total, a) => total + a.bytes, 0) <= BOARD_IMAGE_BYTES &&
    assets.reduce((total, a) => total + a.w * a.h, 0) <= BOARD_IMAGE_PIXELS,
  '埋め込み画像の件数、容量または画素数が上限を超えています')
}
async function ofbdPreview(records, settings) {
  const surface = document.createElement('canvas')
  surface.width = ofbdPreviewWidth
  surface.height = ofbdPreviewHeight
  paint(surface.getContext('2d'), paintOrder(records), fit(records.map(box), surface.width, surface.height) || settings.view,
    surface.width, surface.height, { background: settings.background, guide: 'none', output: true })
  const png = await new Promise(resolve => surface.toBlob(resolve, 'image/png'))
  ofbdCheck(png && png.size <= OFBD_PREVIEW, 'プレビューを生成できませんでした')
  return png
}

async function encodeOfbd(records, settings) {
  ofbdCheck(records.every(i => !i.asset || imageBitmaps.has(i.asset)), '画像の表示が完了してから保存してください')
  const preview = await ofbdPreview(records, settings)
  const identities = new Map(), unique = new Map()
  for (const { asset } of records) {
    if (!asset || identities.has(asset)) continue
    const { type, key } = await identifyImage(asset)
    identities.set(asset, key)
    if (unique.has(key)) continue
    const dimensions = imageMeta.get(asset)
    ofbdCheck(dimensions, '画像の表示が完了してから保存してください')
    const info = { id: key, type, bytes: asset.size, ...dimensions }
    ofbdCheck(ofbdAsset(info))
    unique.set(key, { info, asset })
  }
  const assets = [...unique.values()].map(x => x.info)
  ofbdLimitAssets(assets)
  const payload = {
    settings,
    items: records.map(({ asset, ...item }) => asset ? { ...item, assetId: identities.get(asset) } : item)
  }
  // JSON omits unset optional properties in the live model.
  const data = JSON.stringify(payload)
  const boardBlob = new Blob([data], { type: 'application/json' })
  ofbdCheck(boardBlob.size <= OFBD_JSON && ofbdBoard(JSON.parse(data)))
  const manifest = ofbdJson({ format: 'offboard', version: 1, assets })
  ofbdCheck(manifest.size <= OFBD_MANIFEST)
  const entries = new Map([['manifest.json', manifest], ['board.json', boardBlob],
    ['preview.png', preview]])
  for (const { info, asset } of unique.values()) entries.set(ofbdPath(info), asset)
  return writeStoredZip(entries)
}

async function decodeOfbd(file) {
  const entries = await readStoredZip(file)
  const manifest = await ofbdReadJson(entries, 'manifest.json', OFBD_MANIFEST)
  ofbdCheck(manifest?.format === 'offboard' && manifest.version === 1, '対応していない .ofbd 形式またはバージョンです')
  ofbdCheck(ofbdRecord(manifest, { format: v => v === 'offboard', version: v => v === 1,
    assets: a => Array.isArray(a) && a.length <= OFBD_ASSETS && a.every(ofbdAsset) }))
  ofbdLimitAssets(manifest.assets)
  const payload = await ofbdReadJson(entries, 'board.json', OFBD_JSON)
  ofbdCheck(ofbdBoard(payload))
  const ids = new Set(manifest.assets.map(a => a.id))
  const used = new Set(payload.items.filter(i => i.type === 'image').map(i => i.assetId))
  ofbdCheck(ids.size === manifest.assets.length && used.size === ids.size &&
    [...used].every(id => ids.has(id)) && entries.size === ids.size + 3)
  const preview = await ofbdEntry(entries, 'preview.png', OFBD_PREVIEW)
  const previewBytes = await preview.arrayBuffer()
  const png = new DataView(previewBytes)
  ofbdCheck(inspectImage(previewBytes) === 'image/png' &&
    png.getUint32(16) === ofbdPreviewWidth && png.getUint32(20) === ofbdPreviewHeight)
  const thumbnail = await decodeImage(preview.slice(0, preview.size, 'image/png'))
  thumbnail.close()
  const assets = new Map(), bitmaps = new Map()
  try {
    for (const info of manifest.assets) {
      const raw = await ofbdEntry(entries, ofbdPath(info), info.bytes)
      ofbdCheck(raw.size === info.bytes)
      const { type, key } = await identifyImage(raw)
      ofbdCheck(type === info.type && key === info.id, '埋め込み画像の形式またはハッシュが一致しません')
      const asset = imageRefs.get(key)?.deref() || raw.slice(0, raw.size, type)
      const bitmap = imageBitmaps.get(asset) || await decodeImage(asset)
      if (!imageBitmaps.has(asset)) bitmaps.set(asset, bitmap)
      ofbdCheck(bitmap.width === info.w && bitmap.height === info.h, '埋め込み画像の寸法が一致しません')
      assets.set(key, { asset, info })
    }
    const records = payload.items.map(({ assetId, ...item }) => {
      if (item.type !== 'image') return item
      const { asset, info } = assets.get(assetId)
      const [l,t,r,b] = item.crop || [0,0,0,0]
      ofbdCheck(100 - l - r > 0 && 100 - t - b > 0)
      return { ...item, asset }
    })
    // Board.load checks IDs, layers, parent depth, cycles, area and connector references.
    const candidate = new Board()
    candidate.load(records)
    return { candidate, assets, bitmaps, settings: payload.settings }
  } catch (error) {
    for (const bitmap of bitmaps.values()) bitmap.close()
    throw error
  }
}

function currentOfbdSettings() {
  return {
    name: byId('boardName').textContent, background: byId('background').value,
    guide: byId('guide').value, view: { ...camera.view }
  }
}
async function openOfbd(file) {
  if (!file || ofbdBusy || importingImages || motion || gesture || drag || composing) return
  ofbdBusy = true
  const before = items
  const beforeText = input.value
  const beforeSettings = JSON.stringify(currentOfbdSettings())
  let loaded
  try {
    loaded = await decodeOfbd(file)
    ofbdCheck(before === items && beforeText === input.value && beforeSettings === JSON.stringify(currentOfbdSettings()) &&
      !importingImages && !motion && !gesture && !drag && !composing,
    '読み込み中に操作が行われました。操作を終えてから開き直してください')
    board.load(loaded.candidate.snapshot())
    for (const [key, { asset, info }] of loaded.assets) {
      if (imageRefs.get(key)?.deref() !== asset) {
        const ref = new WeakRef(asset)
        imageRefs.set(key, ref)
        imageRegistry.register(asset, { key, ref })
      }
      imageMeta.set(asset, { w: info.w, h: info.h })
    }
    for (const [asset, bitmap] of loaded.bitmaps) imageBitmaps.set(asset, bitmap)
    loaded.bitmaps.clear()
    finishWheel()
    selected.clear()
    clipboard = []
    lastSticky = null
    input.dataset.id = ''
    camera.past.length = 0
    camera.future.length = 0
    camera.view = loaded.settings.view
    byId('boardName').textContent = loaded.settings.name
    byId('background').value = loaded.settings.background
    byId('guide').value = loaded.settings.guide
    chooseTool('V')
    syncBoard()
    announce('ボードを開きました')
  } catch (error) {
    announce('ボードを開けませんでした。' + error.message)
  } finally {
    for (const bitmap of loaded?.bitmaps.values() || []) bitmap.close()
    ofbdBusy = false
  }
}
async function downloadOfbd() {
  if (ofbdBusy || importingImages || motion || gesture || drag || composing) return
  ofbdBusy = true
  try {
    const records = board.snapshot(), settings = currentOfbdSettings()
    const file = await encodeOfbd(records, settings)
    const link = document.createElement('a')
    const url = URL.createObjectURL(file)
    link.href = url
    link.download = (settings.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'Offboard') + '.ofbd'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    announce('ボードをダウンロードしました')
  } catch (error) {
    announce('ボードを保存できませんでした。' + error.message)
  } finally {
    ofbdBusy = false
  }
}
function setupOfbd() {
  const picker = byId('boardFile')
  byId('openBoard').onclick = () => {
    byId('files').hidePopover()
    if (!ofbdBusy) picker.click()
  }
  picker.onchange = () => {
    const [file] = picker.files
    picker.value = ''
    openOfbd(file)
  }
  byId('saveBoard').onclick = () => {
    byId('files').hidePopover()
    downloadOfbd()
  }
}
