'use strict'

const recoveryDelay = 5000
const recoveryLimit = 30000
const recoveryStores = ['settings', 'recovery', 'backups']
const recoveryDatabase = 'offboard-storage:' + location.pathname
const recoveryDefaults = { autoRecovery: true, autoBackup: false, generation: 0 }
let recoverySettings = recoveryDefaults
let storageDb, recoveryReady = false, storageDialogBusy = false
let storageQueue = Promise.resolve()
let observedRecoveryVersion, recoveryTimer, recoveryCapture
let firstRecoveryEdit, lastRecoveryEdit

function storageConnection() {
  storageDb ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(recoveryDatabase, 1)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('settings')
      db.createObjectStore('recovery', { keyPath: 'id' })
      db.createObjectStore('backups', { keyPath: 'id', autoIncrement: true })
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); storageDb = undefined }
      resolve(db)
    }
    request.onerror = () => reject(request.error)
  }).catch(error => {
    storageDb = undefined
    throw error
  })
  return storageDb
}

function storageResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function storageTransaction(names, mode, run) {
  const db = await storageConnection()
  const transaction = db.transaction(names, mode)
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error || Error('保存処理が中止されました'))
  })
  const result = Promise.resolve().then(() => run(...names.map(name => transaction.objectStore(name))))
  try {
    const [value] = await Promise.all([result, done])
    return value
  } catch (error) {
    try { transaction.abort() } catch { /* 完了済み */ }
    throw error
  }
}

function queueStorage(action) {
  const result = storageQueue.then(action)
  storageQueue = result.catch(() => {})
  return result
}

function readStorageSettings(store) {
  return storageResult(store.get('options')).then(value => value || recoveryDefaults)
}

function warnStorage(message, error) {
  const warning = byId('storageWarning')
  warning.textContent = message + (error?.name === 'QuotaExceededError' ? ' ブラウザーの保存容量が不足しています。' : '')
  warning.hidden = false
}

function stopRecoverySchedule() {
  clearTimeout(recoveryTimer)
  recoveryTimer = undefined
  firstRecoveryEdit = undefined
}

function invalidateRecovery() {
  stopRecoverySchedule()
  if (recoveryCapture) recoveryCapture.cancelled = true
}

function scheduleRecovery() {
  clearTimeout(recoveryTimer)
  recoveryTimer = undefined
  if (!recoverySettings.autoRecovery || firstRecoveryEdit === undefined || recoveryCapture) return
  const deadline = Math.min(lastRecoveryEdit + recoveryDelay, firstRecoveryEdit + recoveryLimit)
  recoveryTimer = setTimeout(captureRecovery, Math.max(0, deadline - Date.now()))
}

function observeRecovery() {
  if (!recoveryReady) return
  const version = manualSaveVersion()
  if (version === observedRecoveryVersion) return
  observedRecoveryVersion = version
  if (version === cleanVersion || !recoverySettings.autoRecovery) return stopRecoverySchedule()
  lastRecoveryEdit = Date.now()
  firstRecoveryEdit ??= lastRecoveryEdit
  scheduleRecovery()
}

async function captureRecovery() {
  recoveryTimer = undefined
  const settings = currentOfbdSettings()
  const version = manualSaveVersion(settings)
  if (version === cleanVersion || !recoverySettings.autoRecovery) return stopRecoverySchedule()
  const capture = {
    id: saveDocumentId, version, name: saveHandle?.name || ofbdFileName(settings.name),
    editedAt: lastRecoveryEdit, generation: recoverySettings.generation, cancelled: false
  }
  const records = board.snapshot()
  recoveryCapture = capture
  firstRecoveryEdit = undefined
  try {
    const file = await encodeOfbd(records, settings)
    await queueStorage(async () => {
      if (capture.cancelled) return
      const { id, version, name, editedAt, generation } = capture
      await storageTransaction(['settings', 'recovery'], 'readwrite', async (options, recovery) => {
        const current = await readStorageSettings(options)
        recoverySettings = current
        if (current.autoRecovery && current.generation === generation && !capture.cancelled)
          await storageResult(recovery.put({ id, version, name, editedAt, file }))
      })
      if (byId('storageDialog').open) await refreshStorageDialog()
    })
  } catch (error) {
    if (!capture.cancelled) warnStorage('自動復旧用に保存できませんでした。', error)
  } finally {
    recoveryCapture = undefined
    scheduleRecovery()
  }
}

function recordManualSave({ detail: { version, file, name } }) {
  if (recoveryCapture?.version === version) recoveryCapture.cancelled = true
  if (observedRecoveryVersion === version) stopRecoverySchedule()
  const id = saveDocumentId
  const savedAt = Date.now()
  // A backup uses the file that was actually written or confirmed.
  queueStorage(async () => {
    await storageTransaction(['recovery'], 'readwrite', async recovery => {
      const record = await storageResult(recovery.get(id))
      if (record?.version === version) await storageResult(recovery.delete(id))
    })
    await storageTransaction(['settings', 'backups'], 'readwrite', async (options, backups) => {
      if (!(await readStorageSettings(options)).autoBackup) return
      await storageResult(backups.add({ name, editedAt: savedAt, file }))
      const keys = await storageResult(backups.getAllKeys())
      for (const key of keys.slice(0, -3)) await storageResult(backups.delete(key))
    })
    if (byId('storageDialog').open) await refreshStorageDialog()
  }).catch(error => warnStorage('復旧データまたはバックアップを更新できませんでした。', error))
}

function storageButton(label, action) {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = label
  button.onclick = () => runStorageDialogAction(action)
  return button
}

function storageListRows(store, rows) {
  const recovery = store === 'recovery'
  const fragment = document.createDocumentFragment()
  for (const record of rows) {
    const row = document.createElement('li')
    const details = document.createElement('span')
    details.textContent = record.name + ' — ' + new Date(record.editedAt).toLocaleString('ja-JP')
    row.append(details, storageButton(recovery ? '復元' : '別のボードとして復元', () => restoreStoredBoard(store, record)),
      storageButton(recovery ? '破棄' : '削除', async () => {
        if (!confirm(record.name + (recovery ? ' の復旧データを破棄しますか？' : ' のバックアップを削除しますか？'))) return
        if (recovery && record.id === saveDocumentId) invalidateRecovery()
        await queueStorage(() => storageTransaction([store], 'readwrite', async entries => {
          if (recovery && (await storageResult(entries.get(record.id)))?.version !== record.version) return
          await storageResult(entries.delete(record.id))
        }))
      }))
    fragment.append(row)
  }
  if (!rows.length) {
    const empty = document.createElement('li')
    empty.textContent = recovery ? '復旧データはありません。' : 'バックアップはありません。'
    fragment.append(empty)
  }
  return fragment
}

async function refreshStorageDialog() {
  const [recoveries, backups] = await storageTransaction(['recovery', 'backups'], 'readonly', (recovery, backup) =>
    Promise.all([storageResult(recovery.getAll()), storageResult(backup.getAll())]))
  byId('recoveryList').replaceChildren(storageListRows('recovery', recoveries.sort((a, b) => b.editedAt - a.editedAt)))
  byId('backupList').replaceChildren(storageListRows('backups', backups.reverse()))
  byId('clearRecovery').disabled = !recoveries.length
  byId('clearBackups').disabled = !backups.length
  return recoveries.length > 0
}

async function restoreStoredBoard(store, record) {
  const isRecovery = store === 'recovery'
  const restored = await openOfbd(record.file, null, async () => {
    invalidateRecovery()
    const id = saveDocumentId, version = manualSaveVersion()
    observedRecoveryVersion = version
    try {
      await queueStorage(() => storageTransaction(['settings', 'recovery'], 'readwrite', async (options, recovery) => {
        const current = await readStorageSettings(options)
        if (current.generation !== recoverySettings.generation) return
        const sameVersion = isRecovery && (await storageResult(recovery.get(record.id)))?.version === record.version
        if (!sameVersion && !current.autoRecovery) return
        if (sameVersion) await storageResult(recovery.delete(record.id))
        await storageResult(recovery.put({ id, version, name: record.name, editedAt: record.editedAt, file: record.file }))
      }))
    } catch (error) {
      warnStorage('復元したボードを自動復旧用に保存できませんでした。', error)
    }
  })
  if (restored) byId('storageDialog').close()
}

async function runStorageDialogAction(action) {
  if (storageDialogBusy || ofbdBusy) return
  storageDialogBusy = true
  const status = byId('storageStatus')
  status.textContent = ''
  try {
    await action()
    if (byId('storageDialog').open) await refreshStorageDialog()
  } catch (error) {
    status.textContent = '復旧データまたはバックアップを操作できませんでした。'
    warnStorage(status.textContent, error)
  } finally {
    byId('autoRecovery').checked = recoverySettings.autoRecovery
    byId('autoBackup').checked = recoverySettings.autoBackup
    storageDialogBusy = false
  }
}

function changeStorageOption(key, value) {
  if (key === 'autoRecovery' && !value) invalidateRecovery()
  return queueStorage(async () => {
    recoverySettings = await storageTransaction(['settings'], 'readwrite', async store => {
      const current = await readStorageSettings(store)
      const next = { ...current, [key]: value }
      if (key === 'autoRecovery' && !value) next.generation++
      await storageResult(store.put(next, 'options'))
      return next
    })
    if (key === 'autoRecovery' && value) {
      observedRecoveryVersion = undefined
      observeRecovery()
    }
  })
}

function clearStorageList(store) {
  const recovery = store === 'recovery'
  if (!confirm((recovery ? '復旧データ' : 'バックアップ') + 'をすべて削除しますか？')) return
  if (recovery) invalidateRecovery()
  return queueStorage(async () => {
    await storageTransaction(['settings', store], 'readwrite', async (options, entries) => {
      if (recovery) {
        const settings = await readStorageSettings(options)
        await storageResult(options.put({ ...settings, generation: settings.generation + 1 }, 'options'))
      }
      await storageResult(entries.clear())
    })
    if (recovery) recoverySettings = await storageTransaction(['settings'], 'readonly', readStorageSettings)
  })
}

function discardAndRestart() {
  if (ofbdBusy || !confirm('現在のボードを保存せずに閉じ、復旧データを破棄しますか？')) return
  invalidateRecovery()
  const id = saveDocumentId
  const version = manualSaveVersion()
  const draft = draftChange
  const nameChange = areaNameChange
  ofbdBusy = true
  queueStorage(() => storageTransaction(['recovery'], 'readwrite', store => storageResult(store.delete(id))))
    .then(() => {
      ofbdBusy = false
      if (version !== manualSaveVersion() || draft !== draftChange || nameChange !== areaNameChange) {
        observeRecovery()
        return announce('操作中に編集されたため、ボードを開いたままにしました')
      }
      cleanVersion = version
      draftEdited = false
      finishAreaNameEdit(false)
      location.reload()
    })
    .catch(error => {
      ofbdBusy = false
      warnStorage('復旧データを破棄できませんでした。ボードは開いたままです。', error)
    })
}

function setupRecovery() {
  const dialog = byId('storageDialog')
  document.addEventListener('offboard:manual-saved', recordManualSave)
  byId('storageSettings').onclick = () => {
    byId('files').hidePopover()
    dialog.showModal()
    runStorageDialogAction(async () => {
      recoverySettings = await storageTransaction(['settings'], 'readonly', readStorageSettings)
    })
  }
  byId('discardCurrentBoard').onclick = () => {
    byId('files').hidePopover()
    discardAndRestart()
  }
  for (const key of ['autoRecovery', 'autoBackup'])
    byId(key).onchange = event => runStorageDialogAction(() => changeStorageOption(key, event.target.checked))
  byId('clearRecovery').onclick = () => runStorageDialogAction(() => clearStorageList('recovery'))
  byId('clearBackups').onclick = () => runStorageDialogAction(() => clearStorageList('backups'))
  byId('closeStorage').onclick = () => dialog.close()
  queueStorage(async () => {
    recoverySettings = await storageTransaction(['settings'], 'readonly', readStorageSettings)
    byId('autoRecovery').checked = recoverySettings.autoRecovery
    byId('autoBackup').checked = recoverySettings.autoBackup
    if (await refreshStorageDialog() && !dialog.open) dialog.showModal()
  }).catch(() => {}).finally(() => {
    recoveryReady = true
    observeRecovery()
  })
}
