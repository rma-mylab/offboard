'use strict'

const ofbdExtensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const ofbdPath = a => 'assets/' + a.id + '.' + ofbdExtensions[a.type]
const ofbdJson = v => new Blob([JSON.stringify(v)], { type: 'application/json' })
const ofbdJsonDecoder = new TextDecoder('utf-8', { fatal: true })
const ofbdPreviewWidth = 512
const ofbdPreviewHeight = 320
let ofbdBusy = false
let saveHandle, pendingDownload, cleanVersion, saved, saveDocumentId
const boardNameLabel = byId('boardName')
let storedBoardName = boardNameLabel.textContent

async function ofbdEntry(entries, path, max) {
  const entry = entries.get(path)
  ofbdCheck(entry && entry.blob.size <= max, 'ファイル構成または容量が .ofbd v1 の上限と一致しません')
  zipCheck(await zipCRC(entry.blob) === entry.crc)
  return entry.blob
}
async function ofbdReadJson(entries, path, max) {
  const blob = await ofbdEntry(entries, path, max)
  try {
    return parseOfbdJson(ofbdJsonDecoder.decode(await blob.arrayBuffer()))
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) throw Error('JSON データが破損しています')
    throw error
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
  const { type: previewType, w, h } = inspectImage(previewBytes)
  ofbdCheck(previewType === 'image/png' && w === ofbdPreviewWidth && h === ofbdPreviewHeight)
  const thumbnail = await decodeImage(preview.slice(0, preview.size, 'image/png'))
  thumbnail.close()
  const assets = new Map(), bitmaps = new Map()
  try {
    for (const info of manifest.assets) {
      const raw = await ofbdEntry(entries, ofbdPath(info), info.bytes)
      ofbdCheck(raw.size === info.bytes)
      const { type, key, bytes, w, h } = await identifyImage(raw)
      ofbdCheck(type === info.type && key === info.id, '埋め込み画像の形式またはハッシュが一致しません')
      // Image orientation can swap the encoded dimensions. Check the displayed order after decoding.
      ofbdCheck((w === info.w && h === info.h) ||
        (h === info.w && w === info.h), '埋め込み画像の寸法が一致しません')
      // 同じファイルを上書きした後も、編集中の画像と履歴から読み出せるようにする。
      const asset = imageRefs.get(key)?.deref() || new Blob([bytes], { type })
      const bitmap = imageBitmaps.get(asset) || await decodeImage(asset)
      if (!imageBitmaps.has(asset)) bitmaps.set(asset, bitmap)
      ofbdCheck(bitmap.width === info.w && bitmap.height === info.h, '埋め込み画像の寸法が一致しません')
      assets.set(key, { asset, info })
    }
    const records = payload.items.map(({ assetId, ...item }) => {
      if (item.type !== 'image') return item
      const { asset } = assets.get(assetId)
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
    name: storedBoardName, background: byId('background').value,
    guide: byId('guide').value, view: { ...camera.view }
  }
}
function showBoardName(fileName) {
  const name = fileName || storedBoardName
  boardNameLabel.textContent = name
  boardNameLabel.title = name
}
function canReplaceBoard() {
  return !ofbdBusy && !importingImages && !motion && !gesture && !drag && !composing
}
function confirmBoardReplacement(action) {
  return !hasUnsavedChanges() || confirm('未保存の変更があります。' + action + '現在の内容を置き換えますか？')
}
function finishBoardReplacement(settings, { handle = null, fileName, fromFile = false, restoring = false, memoId = null } = {}) {
  finishWheel()
  discardAreaNameEdit()
  selected.clear()
  clipboard = []
  lastSticky = null
  endTextEditing()
  input.dataset.id = ''
  camera.past.length = 0
  camera.future.length = 0
  camera.view = settings.view
  sampleMemoId = memoId
  storedBoardName = settings.name
  showBoardName(fileName)
  byId('background').value = settings.background
  byId('guide').value = settings.guide
  resetManualSave(fromFile)
  if (restoring) cleanVersion = null
  saveHandle = handle
  chooseTool('V')
  syncBoard()
}
function openStarterBoard(sample) {
  if (!canReplaceBoard()) return
  const action = sample ? 'サンプルを開いて' : '新規ボードを作って'
  if (!confirmBoardReplacement(action)) return
  const entries = sample ? sampleBoard() : []
  board.load(entries)
  finishBoardReplacement({
    name: sample ? 'サンプルボード' : '無題のボード',
    background: byId('background').defaultValue, guide: 'none', view: { x: 0, y: 0, zoom: 1 }
  }, { memoId: entries.find(item => item.type === 'card')?.id })
  announce(sample ? 'サンプルボードを開きました' : '新規ボードを作成しました')
}
async function openOfbd(file, handle = null, restore = null) {
  if (!file || !canReplaceBoard()) return
  ofbdBusy = true
  showSaveState()
  const before = items
  const beforeText = input.value
  const beforeDraft = draftChange
  const beforeAreaName = areaNameChange
  const beforeSettings = JSON.stringify(currentOfbdSettings())
  let loaded
  try {
    loaded = await decodeOfbd(file)
    ofbdCheck(before === items && beforeText === input.value && beforeDraft === draftChange &&
      beforeAreaName === areaNameChange && beforeSettings === JSON.stringify(currentOfbdSettings()) &&
      !importingImages && !motion && !gesture && !drag && !composing,
    '読み込み中に操作が行われました。操作を終えてから開き直してください')
    if (!confirmBoardReplacement('ボードを開いて')) return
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
    finishBoardReplacement(loaded.settings, { handle, fileName: file.name, fromFile: !restore, restoring: !!restore })
    if (restore) await restore()
    announce(restore ? 'ボードを復元しました' : 'ボードを開きました')
    return true
  } catch (error) {
    announce('ボードを開けませんでした。' + error.message)
  } finally {
    for (const bitmap of loaded?.bitmaps.values() || []) bitmap.close()
    ofbdBusy = false
    showSaveState()
  }
}
// 復旧（#20）はこの識別子で保存中の版と後続の編集を区別する。
function manualSaveVersion(settings = currentOfbdSettings()) {
  return JSON.stringify([saveDocumentId, board.revision, settings])
}
function hasUnsavedChanges() {
  return cleanVersion !== manualSaveVersion() || draftEdited || hasAreaNameDraft()
}
function showSaveState() {
  const state = ofbdBusy ? '処理中' : !saved || hasUnsavedChanges() ? '未保存' : '保存済み'
  byId('saveState').textContent = state
  observeRecovery()
}
function resetManualSave(fromFile) {
  saveDocumentId = crypto.randomUUID()
  saveHandle = null
  pendingDownload = null
  cleanVersion = manualSaveVersion()
  saved = fromFile
}
function savedVersion(version, method, file, name) {
  cleanVersion = version
  saved = true
  showSaveState()
  document.dispatchEvent(new CustomEvent('offboard:manual-saved', {
    detail: Object.freeze({ version, method, file, name })
  }))
}
function ofbdFileName(name) {
  return (name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'Offboard') + '.ofbd'
}
function downloadFile({ file, name }) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(file)
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function offerOfbdDownload(file, name, version, message) {
  pendingDownload = { file, name, version }
  downloadFile(pendingDownload)
  byId('downloadMessage').textContent = message ? `${message} ダウンロードを開始しました。` : 'ダウンロードを開始しました。'
  byId('downloadConfirmation').showModal()
  announce('保存先の確認を待っています')
}

async function saveOfbd(mode) {
  if (ofbdBusy || importingImages || motion || gesture || drag || composing || dialog.open ||
      byId('downloadConfirmation').open || byId('storageDialog').open) return
  byId('files').hidePopover()
  if (draftEdited) return announce('先に編集中の文字・書式を反映してください')
  applyAreaNameEdit()
  finishWheel()
  ofbdBusy = true
  showSaveState()
  try {
    const records = board.snapshot(), settings = currentOfbdSettings()
    const version = manualSaveVersion(settings), name = ofbdFileName(settings.name)
    let handle = mode === 'write' ? saveHandle : null
    let fallback = ''
    if (mode !== 'download') {
      const reusing = Boolean(handle)
      try {
        if (reusing) {
          if (await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
            handle = null
            fallback = '上書きの許可を得られませんでした。'
          }
        } else if (typeof window.showSaveFilePicker === 'function') {
          handle = await window.showSaveFilePicker({ suggestedName: name, types: [
            { description: 'Offboard ボード', accept: { 'application/zip': ['.ofbd'] } }
          ], excludeAcceptAllOption: true })
        } else fallback = 'この環境では直接保存を利用できません。'
      } catch (error) {
        if (error.name === 'AbortError') return announce('保存を取り消しました')
        if (!['NotAllowedError', 'SecurityError', 'NotSupportedError'].includes(error.name)) throw error
        handle = null
        fallback = '直接保存を利用できませんでした。'
      }
    }
    const file = await encodeOfbd(records, settings)
    if (!handle) return offerOfbdDownload(file, name, version, fallback)
    let writable
    try {
      writable = await handle.createWritable()
      await writable.write(file)
      await writable.close()
    } catch (error) {
      if (writable) {
        try { await writable.abort() } catch { /* 既に終了したストリーム。 */ }
      }
      offerOfbdDownload(file, name, version, 'ファイルに書き込めませんでした。')
      return
    }
    saveHandle = handle
    showBoardName(handle.name)
    savedVersion(version, 'direct', file, handle.name || name)
    announce(hasUnsavedChanges() ? '保存しました。後から行った変更は未保存です' : 'ボードを保存しました')
  } catch (error) {
    announce('ボードを保存できませんでした。' + error.message)
  } finally {
    ofbdBusy = false
    showSaveState()
  }
}
function setupOfbd() {
  resetManualSave(false)
  const picker = byId('boardFile')
  for (const [id, sample] of [['newBoard', false], ['openSampleBoard', true]]) {
    byId(id).onclick = () => {
      byId('files').hidePopover()
      openStarterBoard(sample)
    }
  }
  byId('openBoard').onclick = async () => {
    if (ofbdBusy) return
    byId('files').hidePopover()
    if (typeof window.showOpenFilePicker !== 'function') return picker.click()
    ofbdBusy = true
    showSaveState()
    let file, handle
    try {
      const handles = await window.showOpenFilePicker({ types: [
        { description: 'Offboard ボード', accept: { 'application/zip': ['.ofbd'] } }
      ], excludeAcceptAllOption: true })
      handle = handles[0]
      file = await handle.getFile()
    } catch (error) {
      if (error.name === 'AbortError') announce('読み込みを取り消しました')
      else if (['NotAllowedError', 'SecurityError', 'NotSupportedError'].includes(error.name)) {
        byId('openBoardFallback').hidden = false
        byId('files').showPopover()
        announce('ファイル選択で開く、を選んでください')
      } else announce('ボードを開けませんでした。' + error.message)
    } finally {
      ofbdBusy = false
      showSaveState()
    }
    if (file) openOfbd(file, handle)
  }
  byId('openBoardFallback').onclick = () => {
    if (ofbdBusy) return
    byId('files').hidePopover()
    picker.click()
  }
  picker.onchange = () => {
    const [file] = picker.files
    picker.value = ''
    openOfbd(file)
  }
  byId('writeBoard').onclick = () => saveOfbd('write')
  byId('writeBoardAs').onclick = () => saveOfbd('new')
  byId('saveBoard').onclick = () => saveOfbd('download')
  const confirmation = byId('downloadConfirmation')
  confirmation.onclose = () => {
    if (confirmation.open) return
    if (pendingDownload) announce('ダウンロードの保存は未確認です')
    pendingDownload = null
  }
  byId('confirmDownload').onclick = () => {
    if (!pendingDownload) return
    const { version, file, name } = pendingDownload
    pendingDownload = null
    savedVersion(version, 'download', file, name)
    confirmation.close()
    announce(hasUnsavedChanges() ? '保存を確認しました。後から行った変更は未保存です' : 'ダウンロード保存を確認しました')
  }
  byId('retryDownload').onclick = () => { if (pendingDownload) downloadFile(pendingDownload) }
  byId('closeDownload').onclick = () => confirmation.close()
  window.addEventListener('beforeunload', event => {
    if (!ofbdBusy && !hasUnsavedChanges()) return
    event.preventDefault()
    event.returnValue = true
  })
}
