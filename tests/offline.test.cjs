const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, copyFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')

function build() {
  execFileSync(process.execPath, ['scripts/build.mjs'])
  return readFileSync('dist/offboard.html')
}
const html = build()

async function recoveryStorageTest(browser, url) {
  const context = await browser.newContext({ offline: true, acceptDownloads: true })
  const movedDir = mkdtempSync(join(tmpdir(), 'offboard-moved-'))
  const movedFile = join(movedDir, '移動済み.html')
  copyFileSync('dist/offboard.html', movedFile)
  try {
    let page = await context.newPage()
    const open = async () => {
      const now = new Date('2026-01-01T00:00:00Z')
      await page.clock.install({ time: now })
      await page.clock.pauseAt(new Date(now.getTime() + 1000))
      await page.goto(url)
      await page.waitForFunction(() => recoveryReady)
    }
    await open()
    await page.evaluate(() => openStarterBoard(true))
    const clock = ms => page.clock.runFor(ms)
    const edit = text => page.evaluate(text => {
      const entry = items.find(item => item.type === 'card')
      board.edit({ update: [{ ...entry, text }] })
      syncBoard()
      observeRecovery()
    }, text)
    const rows = store => page.evaluate(store =>
      storageTransaction([store], 'readonly', entries => storageResult(entries.getAll()).then(values =>
        values.map(({ file, ...value }) => value))), store)
    const versions = () => rows('recovery').then(values => values.map(value => value.version))
    const version = () => page.evaluate(() => manualSaveVersion())
    const waitVersion = async expected => {
      // waitForFunction treats a Promise as truthy before the storage read completes.
      const deadline = Date.now() + 5000
      let actual
      do {
        actual = await page.evaluate(async () => {
          const record = await storageTransaction(['recovery'], 'readonly', store => storageResult(store.get(saveDocumentId)))
          return record?.version
        })
        if (actual === expected) return
        await delay(20)
      } while (Date.now() < deadline)
      assert.equal(actual, expected)
    }
    const settle = () => page.evaluate(async () => { await storageQueue })
    const settings = async () => {
      await page.click('#file')
      await page.click('#storageSettings')
      await page.waitForFunction(() => !storageDialogBusy)
    }
    const mockFileHandle = () => page.evaluate(() => {
      window.testSave = {}
      const handle = {
        name: '試験.ofbd',
        requestPermission: async () => testSave.denied ? 'denied' : 'granted',
        async createWritable() {
          return {
            async write() {},
            async close() {
              if (testSave.hold) await new Promise(resolve => { testSave.release = resolve })
              if (testSave.fail) throw new DOMException('試験', 'NotReadableError')
            },
            async abort() {}
          }
        }
      }
      window.showSaveFilePicker = async () => {
        if (testSave.cancel) throw new DOMException('試験', 'AbortError')
        return handle
      }
    })
    const save = mode => page.evaluate(mode => saveOfbd(mode), mode)
    const setSave = options => page.evaluate(options => Object.assign(testSave, options), options)

    assert.equal(await page.locator('#autoRecovery').isChecked(), true)
    assert.equal(await page.locator('#autoBackup').isChecked(), false)
    await edit('最初の復旧版')
    await clock(4999)
    assert.deepEqual(await versions(), [])
    await clock(1)
    await waitVersion(await version())
    const first = await versions()
    for (let i = 0; i < 8; i++) {
      await edit('連続編集' + i)
      if (i < 7) await clock(4000)
    }
    await clock(1999)
    assert.deepEqual(await versions(), first)
    await clock(1)
    await waitVersion(await version())
    await mockFileHandle()

    const directVersion = await version()
    await setSave({ hold: true })
    await page.evaluate(() => { saveOfbd('new') })
    await page.waitForFunction(() => typeof testSave.release === 'function')
    await edit('書き込み中に進んだ版')
    await clock(5000)
    const laterVersion = await version()
    assert.notEqual(laterVersion, directVersion)
    await waitVersion(laterVersion)
    await page.evaluate(() => testSave.release())
    await page.waitForFunction(() => !ofbdBusy)
    await settle()
    assert.deepEqual(await versions(), [laterVersion])
    assert.deepEqual(await rows('backups'), [])

    await setSave({ hold: false, cancel: true })
    await save('new')
    await settle()
    assert.deepEqual(await versions(), [laterVersion])
    for (const options of [{ denied: true, fail: false }, { denied: false, fail: true }]) {
      await setSave({ ...options, cancel: false })
      const started = page.waitForEvent('download')
      await save('write')
      await started
      await settle()
      assert.deepEqual(await versions(), [laterVersion])
      const retried = page.waitForEvent('download')
      await page.click('#retryDownload')
      await retried
      await page.click('#closeDownload')
      await settle()
      assert.deepEqual(await versions(), [laterVersion])
    }
    const confirmed = page.waitForEvent('download')
    await save('download')
    await confirmed
    assert.deepEqual(await versions(), [laterVersion])
    await page.click('#confirmDownload')
    await settle()
    assert.deepEqual(await versions(), [])

    const holdRecoveryEncoding = async () => {
      await page.evaluate(() => {
        const encode = encodeOfbd
        encodeOfbd = async (...args) => {
          encodeOfbd = encode
          await new Promise(resolve => { window.releaseRecoveryEncoding = resolve })
          return encode(...args)
        }
      })
      await clock(5000)
      await page.waitForFunction(() => !!window.releaseRecoveryEncoding)
    }
    const releaseRecoveryEncoding = async () => {
      await page.evaluate(() => {
        window.releaseRecoveryEncoding()
        delete window.releaseRecoveryEncoding
      })
      await page.waitForFunction(() => !recoveryCapture)
    }
    await setSave({ fail: false })
    await edit('自動復旧用のエンコード中に手動保存')
    await holdRecoveryEncoding()
    await save('write')
    await settle()
    await releaseRecoveryEncoding()
    assert.deepEqual(await versions(), [])

    await settings()
    await page.uncheck('#autoRecovery')
    await page.waitForFunction(() => !storageDialogBusy)
    await page.click('#closeStorage')
    await edit('自動復旧無効中')
    await clock(30000)
    assert.deepEqual(await versions(), [])
    await settings()
    await page.check('#autoRecovery')
    await page.waitForFunction(() => !storageDialogBusy)
    await clock(5000)
    await waitVersion(await version())
    await page.check('#autoBackup')
    await page.waitForFunction(() => !storageDialogBusy)
    await page.click('#closeStorage')
    for (let i = 1; i <= 4; i++) {
      await edit('バックアップ' + i)
      await save('write')
      await settle()
    }
    assert.equal((await rows('backups')).length, 3)
    const contents = await page.evaluate(async () => {
      const records = await storageTransaction(['backups'], 'readonly', store => storageResult(store.getAll()))
      return Promise.all(records.map(async ({ file }) =>
        (await decodeOfbd(file)).candidate.snapshot().find(item => item.type === 'card').text))
    })
    assert.deepEqual(contents, ['バックアップ2', 'バックアップ3', 'バックアップ4'])

    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'recovery') {
          IDBObjectStore.prototype.put = put
          throw new DOMException('試験', 'QuotaExceededError')
        }
        return put.apply(this, args)
      }
    })
    const prior = await versions()
    await edit('容量不足')
    await clock(5000)
    await page.locator('#storageWarning').waitFor()
    assert.match(await page.textContent('#storageWarning'), /保存容量が不足/)
    assert.deepEqual(await versions(), prior)
    await edit('次回起動で復元')
    await clock(5000)
    await waitVersion(await version())
    const beforeRestart = await rows('recovery')
    assert.ok(beforeRestart[0].name.endsWith('.ofbd') && beforeRestart[0].editedAt > 0)
    await page.close()

    const moved = await context.newPage()
    await moved.goto(pathToFileURL(movedFile).href)
    await moved.waitForFunction(() => recoveryReady)
    assert.equal(await moved.locator('#storageDialog').isVisible(), false)
    await moved.close()

    page = await context.newPage()
    await open()
    await page.locator('#storageDialog').waitFor()
    assert.match(await page.locator('#recoveryList').textContent(), /\.ofbd — \d{4}/)
    await page.locator('#recoveryList').getByRole('button', { name: '復元', exact: true }).click()
    await page.waitForFunction(() => !ofbdBusy && !byId('storageDialog').open)
    assert.equal(await page.evaluate(() => items.find(item => item.type === 'card').text), '次回起動で復元')
    assert.equal(await page.evaluate(() => saveHandle), null)
    await waitVersion(await version())
    await mockFileHandle()
    await save('new')
    await settle()
    assert.deepEqual(await versions(), [])
    assert.equal((await rows('backups')).length, 3)

    await settings()
    page.once('dialog', dialog => dialog.accept())
    await page.locator('#backupList').getByRole('button', { name: '削除', exact: true }).last().click()
    await page.waitForFunction(() => !storageDialogBusy)
    assert.equal((await rows('backups')).length, 2)
    await page.locator('#backupList').getByRole('button', { name: '別のボードとして復元' }).last().click()
    await page.waitForFunction(() => !ofbdBusy && !byId('storageDialog').open)
    assert.equal(await page.evaluate(() => saveHandle), null)
    assert.equal(await page.evaluate(() => hasUnsavedChanges()), true)
    await waitVersion(await version())
    await edit('一括削除の前からエンコード中')
    await holdRecoveryEncoding()
    await settings()
    page.once('dialog', dialog => dialog.accept())
    await page.click('#clearRecovery')
    await page.waitForFunction(() => !storageDialogBusy)
    await releaseRecoveryEncoding()
    assert.deepEqual(await versions(), [])
    await page.click('#closeStorage')
    await edit('明示破棄')
    await clock(5000)
    await waitVersion(await version())
    page.once('dialog', dialog => dialog.accept())
    await page.click('#file')
    await Promise.all([page.waitForEvent('load'), page.click('#discardCurrentBoard')])
    await page.waitForFunction(() => recoveryReady)
    assert.deepEqual(await versions(), [])
    assert.equal(await page.locator('#storageDialog').isVisible(), false)
  } finally {
    await context.close()
    unlinkSync(movedFile)
    rmdirSync(movedDir)
  }
}

test('同一入力でバイト単位に再現できる', () => assert.deepEqual(build(), html))
test('生成HTMLのCSPは埋め込んだJSとCSSのハッシュだけを許可する', () => {
  const source = html.toString('utf8')
  const policy = source.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)[1]
  const directives = policy.split(';').map(value => value.trim())
  for (const name of ['default-src', 'connect-src', 'base-uri', 'form-action']) {
    assert.ok(directives.includes(name + " 'none'"))
  }
  for (const tag of ['script', 'style']) {
    const blocks = [...source.matchAll(new RegExp('<' + tag + '>(.*?)</' + tag + '>', 'gs'))]
    assert.equal(blocks.length, 1)
    const hash = createHash('sha256').update(blocks[0][1]).digest('base64')
    assert.deepEqual(directives.filter(d => d.startsWith(tag + '-src')),
      [tag + "-src 'sha256-" + hash + "'"])
  }
})

async function openDisclosure(page, id) {
  const disclosure = page.locator('#' + id)
  if (!(await disclosure.evaluate(el => el.open))) await disclosure.locator('summary').click()
}

async function selectFileAction(page, id) {
  await page.click('#file')
  await page.click('#' + id)
}

async function openSampleFixture(page) {
  // 既存の描画・編集試験が参照する初期のサンプル要素を記録する。
  await selectFileAction(page, 'openSampleBoard')
  await page.evaluate(() => {
    const [home, notes, card] = items
    Object.assign(window, { home, notes, card })
  })
}

async function reloadSample(page) {
  await page.reload()
  await openSampleFixture(page)
}

test('縮小デコードした JPEG を含む .ofbd を保存して再読込できる', async () => {
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, args: ['--max-decoded-image-size-mb=1']
  })
  try {
    const url = pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href
    const page = await browser.newPage({ offline: true })
    await page.goto(url)
    const { bytes, dimensions } = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 2000
      canvas.height = 1500
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = '#536b9a'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg'))
      await importImages([jpeg], { x: 0, y: 0 })
      const { asset } = items.find(item => item.type === 'image')
      const file = await encodeOfbd(board.snapshot(), currentOfbdSettings())
      return { bytes: [...new Uint8Array(await file.arrayBuffer())], dimensions: imageMeta.get(asset) }
    })
    assert.deepEqual(dimensions, { w: 1000, h: 750 })
    const fresh = await browser.newPage({ offline: true })
    await fresh.goto(url)
    const restored = await fresh.evaluate(async bytes => {
      const file = new File([Uint8Array.from(bytes)], '縮小デコード.ofbd')
      if (!await openOfbd(file)) throw Error(byId('status').textContent)
      const { asset } = items.find(item => item.type === 'image')
      return imageMeta.get(asset)
    }, bytes)
    assert.deepEqual(restored, dimensions)
  } finally {
    await browser.close()
  }
})

for (const channel of ['chrome', 'msedge']) {
  test(channel + ' エリア名のインライン編集・空欄・配置の保存', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 780 } })
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.waitForFunction(() => recoveryReady)
      const id = await page.evaluate(() => {
        const area = board.create('area', { x: -200, y: -100, w: 400, h: 200, z: 0, text: '議題' })
        board.load([area])
        selectItems([area])
        syncBoard()
        showPanel('rightToggle', true)
        return area.id
      })
      const field = page.locator('#areaNameInput')
      const name = page.locator('[data-area=text]')
      const align = page.locator('[data-area=headingAlign]')
      const record = () => page.evaluate(id => board.get(id), id)
      const point = async (x, y) => {
        const bounds = await page.locator('main > canvas').boundingBox()
        return { x: bounds.x + bounds.width / 2 + x, y: bounds.y + bounds.height / 2 + y }
      }
      const open = async x => {
        const heading = await point(x, -74)
        await page.mouse.dblclick(heading.x, heading.y)
        await field.waitFor()
      }
      const drawnHeading = options => page.evaluate(({ id, options }) => {
        const surface = document.createElement('canvas')
        const context = surface.getContext('2d')
        const headings = []
        context.fillText = (text, x, y) => headings.push({ text, x, y, align: context.textAlign })
        paint(context, [board.get(id)], { x: 0, y: 0, zoom: 1 }, 500, 300, options)
        return headings
      }, { id, options })
      assert.equal(await align.inputValue(), 'center')
      assert.deepEqual(await drawnHeading(), [{ text: '議題', x: 0, y: -74, align: 'center' }])
      const body = await point(0, 0)
      await page.mouse.dblclick(body.x, body.y)
      assert.equal(await field.isVisible(), false)
      await open(0)
      await field.fill('変換中')
      await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
      assert.equal(await field.isVisible(), true)
      await field.press('Escape')
      assert.equal((await record()).text, '議題')
      await open(0)
      await field.fill('  設計  ')
      await field.press('Enter')
      assert.equal((await record()).text, '設計')

      await align.selectOption('left')
      assert.deepEqual(await drawnHeading({ output: true }), [{ text: '設計', x: -184, y: -74, align: 'left' }])
      await open(-172)
      await field.fill('   ')
      await field.press('Enter')
      assert.equal((await record()).text, '')
      assert.deepEqual(await drawnHeading(), [])
      assert.deepEqual(await drawnHeading({ output: true }), [])
      assert.equal(await page.locator('#area option').last().textContent(), '無題のエリア')
      await page.click('#undo')
      assert.equal((await record()).text, '設計')
      await page.click('#redo')
      assert.equal((await record()).text, '')

      const reloaded = await page.evaluate(async id => {
        const file = await encodeOfbd(board.snapshot(), currentOfbdSettings())
        const { candidate } = await decodeOfbd(file)
        const area = candidate.get(id)
        board.load(candidate.snapshot())
        syncBoard()
        return area
      }, id)
      assert.equal(reloaded.text, '')
      assert.equal(reloaded.headingAlign, 'left')
      await name.fill('資料')
      await name.press('Tab')
      await align.selectOption('right')
      assert.deepEqual(await drawnHeading({ output: true }), [{ text: '資料', x: 184, y: -74, align: 'right' }])
      assert.deepEqual(await drawnHeading({ output: true, areaHeadings: false }), [])
      await open(172)
      await field.fill('参考資料')
      await name.focus()
      await field.waitFor({ state: 'hidden' })
      assert.equal((await record()).text, '参考資料')
      await align.selectOption('center')
      assert.equal(Object.hasOwn(await record(), 'headingAlign'), false)

      const frontId = await page.evaluate(() => {
        const front = board.create('area', { x: -45, y: -95, w: 90, h: 60, z: 1, text: '' })
        commitScene({ add: [front] })
        syncBoard()
        return front.id
      })
      await open(0)
      assert.equal(await field.inputValue(), '参考資料')
      await field.press('Escape')
      await page.evaluate(id => {
        commitScene({ update: [{ ...board.get(id), transparency: 0 }] })
        syncBoard()
      }, frontId)
      const covered = await point(0, -74)
      await page.mouse.dblclick(covered.x, covered.y)
      assert.equal(await field.isVisible(), false)
      await page.evaluate(id => {
        commitScene({ remove: [id] })
        syncBoard()
        resetManualSave(true)
        showSaveState()
      }, frontId)

      await open(0)
      await field.fill('編集中')
      assert.equal(await page.textContent('#saveState'), '未保存')
      const warning = page.waitForEvent('dialog', { timeout: 5000 })
      await page.evaluate(() => { setTimeout(() => location.reload(), 0) })
      const confirmation = await warning
      assert.equal(confirmation.type(), 'beforeunload')
      await confirmation.dismiss()
      assert.equal(await field.inputValue(), '編集中')
      await field.press('Escape')
      await page.waitForFunction(() => byId('saveState').textContent === '保存済み')

      await page.evaluate(async () => {
        const file = await encodeOfbd([], currentOfbdSettings())
        const decode = decodeOfbd
        decodeOfbd = async file => {
          await new Promise(resolve => { window.releaseAreaOpen = resolve })
          return decode(file)
        }
        window.pendingAreaOpen = openOfbd(file).finally(() => { decodeOfbd = decode })
      })
      await open(0)
      await field.fill('読み込み中の入力')
      const loaded = await page.evaluate(() => {
        window.releaseAreaOpen()
        return window.pendingAreaOpen
      })
      assert.equal(loaded, undefined)
      assert.match(await page.textContent('#status'), /読み込み中に操作/)
      assert.equal((await record()).text, '参考資料')
      assert.equal(await field.inputValue(), '読み込み中の入力')

      await field.press('Control+p')
      await page.locator('#outputDialog').waitFor()
      await page.selectOption('#outputScope', 'area')
      assert.equal((await record()).text, '読み込み中の入力')
      assert.equal(await page.locator('#outputArea option').textContent(), '読み込み中の入力')
      assert.match(await page.locator('#outputAreas').textContent(), /読み込み中の入力/)
      await page.evaluate(() => {
        window.outputClosed = new Promise(resolve => outputDialog.addEventListener('close', resolve, { once: true }))
      })
      await page.click('#closeOutput')
      await page.evaluate(() => window.outputClosed.then(() => {}))

      const textId = await page.evaluate(() => {
        const text = '前面の文字'
        const front = board.create('text', { x: -100, y: -100, w: 200, h: 160, z: 1,
          text, rich: { base: initialStyle, box: initialBox,
            runs: [{ start: 0, end: text.length, style: initialStyle }] } })
        commitScene({ add: [front] })
        syncBoard()
        return front.id
      })
      await page.waitForFunction(() => !frame)
      await open(0)
      assert.equal(await field.inputValue(), '読み込み中の入力')
      await field.press('Escape')
      const foregroundText = await point(0, -20)
      await page.mouse.dblclick(foregroundText.x, foregroundText.y)
      await page.waitForFunction(id => inlineDraftId === id, textId, { timeout: 5000 })
      assert.equal(await field.isVisible(), false)
      await page.keyboard.press('Escape')
      await page.evaluate(id => {
        const front = board.get(id)
        const text = '左          右'
        commitScene({ update: [{ ...front, y: -104, h: 60, text, rich: { ...front.rich,
          runs: [{ start: 0, end: text.length, style: { ...initialStyle, underline: true } }] } }] })
        syncBoard()
      }, textId)
      await open(0)
      assert.equal(await field.inputValue(), '読み込み中の入力')
      await field.press('Escape')
      const underline = await page.evaluate(id => {
        const density = canvasDensity()
        const layer = document.createElement('canvas')
        layer.width = canvas.width
        layer.height = canvas.height
        const c = layer.getContext('2d')
        c.scale(density, density)
        paint(c, [board.get(id)], camera.view, width, height, { background: null })
        const x = Math.floor(width / 2), y = Math.floor(height / 2 - 65)
        const pixelX = Math.floor(x * density)
        const foundY = [y, y + 1, y + 2].find(row =>
          c.getImageData(pixelX, Math.floor(row * density), 1, 1).data[3] > 0)
        const rect = canvas.getBoundingClientRect()
        return { x: Math.floor(rect.left) + x, y: Math.floor(rect.top) + foundY }
      }, textId)
      assert.ok(Number.isFinite(underline.y))
      await page.mouse.dblclick(underline.x, underline.y)
      await page.waitForFunction(id => inlineDraftId === id, textId, { timeout: 5000 })
      assert.equal(await field.isVisible(), false)
      await page.keyboard.press('Escape')
      await page.evaluate(id => {
        selectItems([board.get(id)])
        resetManualSave(true)
        syncBoard()
        window.showSaveFilePicker = async () => ({
          name: '試験.ofbd',
          createWritable: async () => ({
            write: async blob => { window.areaSaveBlob = blob },
            close: async () => {}
          })
        })
      }, id)
      await name.fill('')
      assert.equal(await page.textContent('#saveState'), '未保存')
      assert.equal(await page.evaluate(() =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), true)
      await name.press('Control+Shift+s')
      await page.waitForFunction(() => !ofbdBusy && window.areaSaveBlob)
      assert.equal(await page.evaluate(async id => {
        const { candidate } = await decodeOfbd(window.areaSaveBlob)
        return candidate.get(id).text
      }, id), '')
      assert.equal(await page.textContent('#saveState'), '保存済み')
      const hitMismatches = await page.evaluate(() => {
        const area = board.create('area', { x: -210, y: -120, w: 420, h: 240, z: 0,
          text: '重なった見出しの判定を確認' })
        const text = 'MMMM          MMMM'
        const front = board.create('text', { x: -150, y: -140, w: 300, h: 92, angle: 12, z: 1,
          text, rich: { base: initialStyle, box: initialBox,
            runs: [{ start: 0, end: text.length, style: { ...initialStyle, underline: true } }] } })
        board.load([area, front])
        syncBoard()
        const layer = document.createElement('canvas')
        layer.width = canvas.width
        layer.height = canvas.height
        const density = canvasDensity()
        const c = layer.getContext('2d')
        c.setTransform(density, 0, 0, density, 0, 0)
        paint(c, [front], camera.view, width, height, { background: null })
        const pixels = c.getImageData(0, 0, layer.width, layer.height).data
        let mismatches = 0, checked = 0
        for (let y = -104; y <= -84; y += 2) {
          for (let x = -110; x <= 110; x += 4) {
            const offsetX = Math.floor(width / 2) + x, offsetY = Math.floor(height / 2) + y
            if (!areaHeadingHit(area, cursorPoint({ offsetX, offsetY }))) continue
            const pixel = Math.floor(offsetY * density) * layer.width + Math.floor(offsetX * density)
            if (Boolean(visibleAreaHeading({ offsetX, offsetY })) !== (pixels[pixel * 4 + 3] === 0)) mismatches++
            checked++
          }
        }
        return { mismatches, checked }
      })
      assert.ok(hitMismatches.checked > 100)
      assert.equal(hitMismatches.mismatches, 0)
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 図形の縁をホバーしてサイズを変更する', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 780 } })
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.waitForFunction(() => recoveryReady)
      const { rectangle, ellipse, connector } = await page.evaluate(() => {
        const shape = (kind, x, y, angle, z) => board.create('drawing', {
          kind, x, y, w: 100, h: 80, angle, z, format: { ...defaults, radius: 0 },
          points: [{ x, y }, { x: x + 100, y: y + 80 }]
        })
        const rectangle = shape('R', -180, -80, 0, 0)
        const ellipse = shape('O', 40, -100, 90, 1)
        const connector = board.create('connector', {
          kind: 'L', x: -80, y: -40, w: 0, h: 120, z: 2, format: defaults,
          points: [{ x: -80, y: -40 }, { x: -80, y: 80 }],
          start: { targetId: rectangle.id, side: 'right' }
        })
        board.load([rectangle, ellipse, connector])
        syncBoard()
        return { rectangle: rectangle.id, ellipse: ellipse.id, connector: connector.id }
      })
      const surface = page.locator('main > canvas')
      const position = (x, y) => page.evaluate(({ x, y }) => {
        const rect = canvas.getBoundingClientRect()
        return { x: rect.left + width / 2 + x * camera.view.zoom, y: rect.top + height / 2 + y * camera.view.zoom }
      }, { x, y })
      const move = async (x, y) => {
        const point = await position(x, y)
        await page.mouse.move(point.x, point.y)
      }
      const cursor = () => surface.evaluate(element => getComputedStyle(element).cursor)
      const geometry = id => page.evaluate(id => {
        const { x, y, w, h } = board.get(id)
        return [x, y, w, h].map(Math.round)
      }, id)
      const resizeDrag = async (from, to) => {
        await move(...from)
        await page.mouse.down()
        await move(...to)
        await page.mouse.up()
      }

      await move(-130, -40)
      assert.equal(await cursor(), 'auto')
      await move(-180, -40)
      assert.equal(await cursor(), 'ew-resize')
      assert.equal(await page.evaluate(() => selected.size), 0)
      await page.waitForFunction(() => {
        const x = Math.floor(width / 2 - 180), y = Math.floor(height / 2 - 40)
        return ctx.getImageData(x, y, 1, 1).data.slice(0, 3).every(value => value === 255)
      })
      await move(-200, -40)
      assert.equal(await cursor(), 'auto')
      // Avoid the connector at the right midpoint, and resize from a corner.
      await move(-80, -80)
      assert.equal(await cursor(), 'nesw-resize')
      await resizeDrag([-80, -80], [-50, -100])
      assert.deepEqual(await geometry(rectangle), [-180, -100, 130, 100])
      assert.deepEqual(await page.evaluate(id => board.get(id).points, rectangle),
        [{ x: -180, y: -100 }, { x: -50, y: 0 }])
      assert.deepEqual(await page.evaluate(id => board.get(id).points[0], connector), { x: -50, y: -50 })
      await page.click('#undo')
      assert.deepEqual(await geometry(rectangle), [-180, -80, 100, 80])
      assert.deepEqual(await page.evaluate(id => board.get(id).points[0], connector), { x: -80, y: -40 })
      await page.click('#redo')
      assert.deepEqual(await geometry(rectangle), [-180, -100, 130, 100])
      await resizeDrag([-125, -50], [-110, -40])
      assert.deepEqual(await geometry(rectangle), [-165, -90, 130, 100])

      await page.evaluate(() => navigate({ ...camera.view, zoom: 2 }))
      await move(90, -10) // The local right side of the 90°-rotated ellipse.
      assert.equal(await cursor(), 'ns-resize')
      await page.mouse.down()
      await move(90, 10)
      assert.deepEqual(await geometry(ellipse), [40, -100, 100, 80])
      await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.deepEqual(await geometry(ellipse), [40, -100, 100, 80])
      await resizeDrag([90, -10], [90, 10])
      assert.deepEqual(await geometry(ellipse), [30, -90, 120, 80])

      await page.evaluate(() => command('position'))
      await move(90, 9)
      assert.equal(await cursor(), 'auto')
      await resizeDrag([90, 10], [90, 30])
      assert.deepEqual(await geometry(ellipse), [30, -90, 120, 80])

      const loadShapes = specs => page.evaluate(specs => {
        const shapes = specs.map(({ kind = 'R', x = -160, y = -60, w = 100, h = 80, ...format }, z) =>
          board.create('drawing', {
            kind, x, y, w, h, z, format: { ...defaults, radius: 0, ...format },
            points: [{ x, y }, { x: x + w, y: y + h }]
          }))
        board.load(shapes)
        selected.clear()
        syncBoard()
        return shapes.map(i => i.id)
      }, specs)
      const clickAt = async (x, y) => {
        const point = await position(x, y)
        await page.mouse.click(point.x, point.y)
      }
      await page.evaluate(() => navigate({ ...camera.view, zoom: 1 }))
      const [first, second, third] = await loadShapes([{}, { x: 20 }, { x: 160 }])
      await clickAt(-110, -20)
      await page.keyboard.down('Shift')
      await clickAt(70, -20)
      await page.keyboard.up('Shift')
      await move(-60, -20)
      assert.equal(await cursor(), 'auto')
      await resizeDrag([-60, -20], [-30, -5])
      assert.deepEqual(await geometry(first), [-130, -45, 100, 80])
      assert.deepEqual(await geometry(second), [50, -45, 100, 80])
      assert.equal(await page.evaluate(() => selected.size), 2)
      await move(260, -20)
      assert.equal(await cursor(), 'ew-resize')
      await resizeDrag([260, -20], [285, -20])
      assert.deepEqual(await geometry(third), [160, -60, 125, 80])
      assert.deepEqual(await geometry(first), [-130, -45, 100, 80])
      assert.deepEqual(await geometry(second), [50, -45, 100, 80])

      const [fillOnly] = await loadShapes([{ h: 36, line: false, weight: 40 }])
      await resizeDrag([-100, -39], [-80, -39])
      assert.deepEqual(await geometry(fillOnly), [-140, -60, 100, 36])
      await move(-40, -39)
      assert.equal(await cursor(), 'ew-resize')

      const [thickStroke] = await loadShapes([{ weight: 40 }])
      await move(-70, -20)
      assert.equal(await cursor(), 'ew-resize')
      await move(-46, -20)
      assert.equal(await cursor(), 'ew-resize')
      await page.keyboard.down('Control')
      assert.equal(await cursor(), 'auto')
      await page.keyboard.up('Control')
      assert.equal(await cursor(), 'ew-resize')
      await resizeDrag([-46, -20], [-26, -20])
      assert.deepEqual(await geometry(thickStroke), [-160, -60, 120, 80])
      const [shortStroke] = await loadShapes([{ h: 36, weight: 40 }])
      await move(-70, -42)
      assert.equal(await cursor(), 'ew-resize')
      await resizeDrag([-70, -42], [-40, -42])
      assert.deepEqual(await geometry(shortStroke), [-160, -60, 130, 36])

      const [small] = await loadShapes([{ h: 60 }])
      await page.evaluate(() => navigate({ ...camera.view, zoom: .15 }))
      await resizeDrag([-100, -25], [20, -25])
      assert.deepEqual(await geometry(small), [-40, -60, 100, 60])
      await move(60, -30)
      assert.equal(await cursor(), 'ew-resize')
      await page.evaluate(() => navigate({ ...camera.view, zoom: 1 }))

      const [triangle] = await loadShapes([{ kind: 'triangle' }])
      await move(-135, 20)
      assert.equal(await cursor(), 'ns-resize')
      await resizeDrag([-135, 20], [-115, 50])
      assert.deepEqual(await geometry(triangle), [-160, -60, 100, 110])

      const [unchanged] = await loadShapes([{}])
      await resizeDrag([-110, -20], [-90, -20])
      await page.click('#undo')
      const history = () => page.evaluate(() => [board.canUndo, board.canRedo])
      assert.deepEqual(await history(), [false, true])
      await resizeDrag([-60, -20], [-60, 0])
      assert.deepEqual(await geometry(unchanged), [-160, -60, 100, 80])
      assert.deepEqual(await history(), [false, true])
      await move(-60, -20)
      await page.mouse.down()
      await move(-40, -20)
      await move(-60, -20)
      await page.mouse.up()
      assert.deepEqual(await history(), [false, true])
      await page.click('#redo')
      assert.deepEqual(await geometry(unchanged), [-140, -60, 100, 80])

      const [circle] = await loadShapes([{ kind: 'O', x: -100, y: -100, h: 100 }])
      await move(-15, -15)
      assert.equal(await cursor(), 'nwse-resize')
      await resizeDrag([-15, -15], [45, 45])
      const points = await page.evaluate(id => {
        const { x, y, w, h } = board.get(id)
        const low = (1 - Math.SQRT1_2) / 2, high = 1 - low
        return [[x + w * low, y + h * low], [x + w * high, y + h * high]]
      }, circle)
      assert.ok(points[0].every(value => Math.abs(value - (-50 - 50 * Math.SQRT1_2)) < 1))
      assert.ok(points[1].every(value => Math.abs(value - 45) < 1))
      assert.equal(await cursor(), 'nwse-resize')
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 初回の編集パネルと詳細な描画設定', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 780 } })
      page.setDefaultTimeout(5000)
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.waitForFunction(() => recoveryReady)
      const hint = page.locator('#selectionHint')
      const details = page.locator('#drawingDetails')
      const dash = page.locator('#dash')
      assert.match(await hint.textContent(), /テキスト.*付箋/)
      assert.equal(await dash.isVisible(), false)
      await details.locator('summary').click()
      await dash.selectOption('破線')
      await details.locator('summary').click()
      assert.equal(await dash.isVisible(), false)

      await selectFileAction(page, 'openSampleBoard')
      assert.match(await hint.textContent(), /メモは、ダブルクリック/)
      const canvas = page.locator('main > canvas')
      await canvas.dblclick()
      await page.locator('#inlineEditor #boardTextInput').waitFor()
      await hint.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await selectFileAction(page, 'newBoard')
      assert.match(await hint.textContent(), /テキスト.*付箋/)
      await page.click('[data-key=O]')
      await dash.waitFor()
      assert.equal(await dash.inputValue(), '破線')
      assert.equal(await hint.isVisible(), false)
      const box = await canvas.boundingBox()
      await page.mouse.move(box.x + 100, box.y + 100)
      await page.mouse.down()
      await page.mouse.move(box.x + 210, box.y + 180)
      await page.mouse.up()
      await page.getByRole('heading', { name: '選択対象の書式' }).waitFor()
      await dash.waitFor()
      await page.keyboard.press('Escape')
      await dash.waitFor({ state: 'hidden' })
      assert.match(await hint.textContent(), /編集する対象を選択/)
      await page.click('[data-key=E]')
      await page.locator('#erase').waitFor()
      assert.equal(await dash.isVisible(), false)
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 空の新規ボードとサンプルの切り替え', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, acceptDownloads: true, viewport: { width: 1280, height: 780 } })
      page.setDefaultTimeout(5000)
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.waitForFunction(() => recoveryReady)
      const areasShown = () => page.locator('#area option').allTextContents()
      const editor = page.locator('#boardTextInput')
      const canvas = page.locator('main > canvas')
      assert.deepEqual(await page.evaluate(() => items), [])
      assert.deepEqual(await areasShown(), ['エリア移動'])
      assert.equal(await canvas.getAttribute('aria-label'), 'ボードの描画領域')

      await selectFileAction(page, 'openSampleBoard')
      assert.deepEqual(await areasShown(), ['エリア移動', '議題', '参考資料'])
      await canvas.dblclick()
      await editor.fill('入力途中の文字')
      const snapshot = () => page.evaluate(() => ({
        documentId: saveDocumentId, records: items, selection: [...selected], draftEdited, draft: input.value
      }))
      const draft = await snapshot()
      assert.equal(draft.draftEdited, true)
      for (const id of ['newBoard', 'openSampleBoard']) {
        let message
        page.once('dialog', dialog => {
          message = dialog.message()
          return dialog.dismiss()
        })
        await selectFileAction(page, id)
        assert.match(message, /未保存の変更/)
        assert.deepEqual(await snapshot(), draft)
        assert.ok(await editor.isVisible())
      }

      page.once('dialog', dialog => dialog.accept())
      await selectFileAction(page, 'newBoard')
      assert.deepEqual(await page.evaluate(() => ({
        records: items, draft: input.value, dirty: hasUnsavedChanges(),
        undo: board.canUndo, view: camera.view, handle: saveHandle
      })), { records: [], draft: '', dirty: false, undo: false, view: { x: 0, y: 0, zoom: 1 }, handle: null })
      assert.notEqual(await page.evaluate(() => saveDocumentId), draft.documentId)
      assert.deepEqual(await areasShown(), ['エリア移動'])
      await page.click('#presentationOpen')
      assert.ok(await page.locator('#presentationEmpty').isVisible())
      assert.ok(await page.locator('#presentationStart').isDisabled())
      await page.click('#presentationCancel')

      const { x, y } = await canvas.boundingBox()
      await canvas.focus()
      await page.keyboard.press('f')
      await page.mouse.move(x + 115, y + 120)
      await page.mouse.down()
      await page.mouse.move(x + 440, y + 400, { steps: 8 })
      await page.mouse.up()
      const [area] = await page.evaluate(() => items)
      assert.equal(area.type, 'area')
      await canvas.focus()
      await page.keyboard.press('t')
      await canvas.click({ position: { x: 245, y: 245 } })
      await editor.fill('新規ボードの内容')
      await editor.press('Enter')

      await page.click('#export')
      await page.click('#openPngOutput')
      assert.equal(await page.locator('#outputScope').inputValue(), 'board')
      assert.deepEqual(await page.evaluate(() => outputJobs()[0].records.map(({ type, text }) => [type, text])),
        [['area', area.text], ['text', '新規ボードの内容']])
      const [png] = await Promise.all([page.waitForEvent('download'), page.click('#confirmOutput')])
      assert.equal(readFileSync(await png.path()).toString('ascii', 1, 4), 'PNG')
      await page.click('#closeOutput')

      await page.click('#presentationOpen')
      assert.deepEqual(await page.evaluate(() => presentationDraft.map(({ id }) => id)), [area.id])
      await page.click('#presentationStart')
      assert.match(await page.textContent('#presentationPosition'), /^1 \/ 1/)
      await page.click('#presentationEnd')

      page.once('dialog', dialog => dialog.accept())
      await selectFileAction(page, 'openSampleBoard')
      assert.deepEqual(await areasShown(), ['エリア移動', '議題', '参考資料'])
      assert.equal(await page.evaluate(() => board.canUndo), false)
      assert.ok(await page.evaluate(() => items.every(({ id }) => id !== area.id)))
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 未反映の文字・書式があるとPNG出力を案内で止める', async t => {
    const url = pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href
    const browser = await chromium.launch({ channel, headless: true })
    try {
      t.diagnostic(browser.version())
      const context = await browser.newContext({ offline: true, acceptDownloads: true, viewport: { width: 721, height: 760 } })
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      await page.goto(url)
      await openSampleFixture(page)
      const canvas = page.locator('main > canvas')
      const editor = page.locator('#boardTextInput')
      const size = page.locator('#inlineSize')
      const apply = page.locator('#applyInlineText')
      const dialog = page.locator('#outputDialog')
      const preview = page.locator('#outputPreview')
      const status = page.getByRole('status').filter({ hasText: '先に編集中の文字・書式を反映してください' })
      const text = '出力確認'
      const openPng = async () => {
        await page.getByRole('button', { name: '出力', exact: true }).click()
        await page.getByRole('button', { name: 'PNG画像', exact: true }).click()
      }
      const expectBlocked = async (expectedText = text) => {
        await openPng()
        await status.waitFor()
        assert.ok(await status.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
        assert.equal(await dialog.isVisible(), false)
        assert.equal(await page.locator('#outputs').isVisible(), false)
        assert.equal(await editor.inputValue(), expectedText)
        assert.ok(await apply.isVisible())
      }
      const exportPng = async () => {
        await openPng()
        assert.equal(await page.locator('#outputScope').inputValue(), 'board')
        await preview.waitFor({ state: 'visible' })
        await page.waitForFunction(() => outputFrame === null)
        const pixels = await preview.evaluate(el => el.toDataURL())
        const [file] = await Promise.all([
          page.waitForEvent('download'), page.getByRole('button', { name: 'PNGを保存', exact: true }).click()
        ])
        assert.match(file.suggestedFilename(), /\.png$/)
        const bytes = readFileSync(await file.path())
        assert.equal(bytes.toString('ascii', 1, 4), 'PNG')
        await page.locator('#closeOutput').click()
        return { pixels, bytes }
      }

      const original = await exportPng()
      await canvas.dblclick()
      await editor.fill(text)
      await expectBlocked()
      assert.equal(await page.evaluate(() => board.get(card.id).text), '')
      await apply.click()
      assert.equal(await page.evaluate(() => board.get(card.id).text), text)
      const withText = await exportPng()
      assert.notEqual(withText.pixels, original.pixels)
      assert.notDeepEqual(withText.bytes, original.bytes)

      await page.setViewportSize({ width: 768, height: 760 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      await canvas.dblclick()
      await size.fill('34')
      await expectBlocked()
      assert.equal(await size.inputValue(), '34')
      await apply.click()
      assert.equal(await page.evaluate(() => board.get(card.id).text), text)
      assert.equal(await page.evaluate(() => board.get(card.id).rich.base.size), 34)
      const withFormat = await exportPng()
      assert.notEqual(withFormat.pixels, withText.pixels)
      assert.notDeepEqual(withFormat.bytes, withText.bytes)

      await page.setViewportSize({ width: 360, height: 640 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
      await canvas.dblclick()
      await editor.fill(text + 'の続き')
      await expectBlocked(text + 'の続き')
      await apply.click()
      assert.equal(await page.evaluate(() => board.get(card.id).text), text + 'の続き')
    } finally {
      await browser.close()
    }
  })

  test(channel + ' バージョンと作者情報をオフラインで表示する', async () => {
    const url = pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const context = await browser.newContext({ offline: true })
      const resources = []
      context.on('request', request => {
        if (request.url() !== url || request.resourceType() !== 'document') resources.push(request.url())
      })
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      const errors = []
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(url)
      const artifacts = () => page.evaluate(async () => {
        const records = board.snapshot()
        const file = await encodeOfbd(records, currentOfbdSettings())
        const png = await createOutputPng({ records, rect: outputBounds(records) },
          { w: 320, h: 180, margin: 0 }, { background: '#ffffff', guide: 'none' })
        return Promise.all([file, png].map(async blob =>
          [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))]))
      })
      const before = await artifacts()
      const fileMenu = page.getByRole('button', { name: 'ファイル', exact: true })
      const about = page.getByRole('button', { name: 'このアプリについて' })
      const dialog = page.getByRole('dialog', { name: 'このアプリについて' })
      const icon = dialog.locator('#authorIcon')
      const close = dialog.getByRole('button', { name: '閉じる' })
      const license = dialog.locator('pre')
      const licenseToggle = dialog.getByText('MIT ライセンス', { exact: true })
      for (const width of [1280, 360]) {
        await page.setViewportSize({ width, height: 740 })
        // The app dismisses popovers when the browser dispatches its resize event.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)))
        await fileMenu.press('Enter')
        await about.press('Enter')
        await icon.waitFor({ state: 'visible' })
        assert.ok(await icon.evaluate(canvas =>
          canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
            .some((value, index) => index % 4 === 3 && value > 0)))
        assert.ok(await dialog.getByText('© 2026 R.Matsu', { exact: true }).isVisible())
        assert.ok(await close.evaluate(el => el === document.activeElement))
        assert.equal(await license.isVisible(), false)
        assert.ok(await dialog.getByText('バージョン 0.98', { exact: true }).isVisible())
        await licenseToggle.press('Enter')
        assert.ok(await license.isVisible())
        assert.ok(await dialog.getByText('Copyright (c) 2026 R.Matsu（MIT License）', { exact: true }).isVisible())
        assert.equal((await license.textContent()).trim(),
          readFileSync('LICENSE', 'utf8').replace(/\r\n/g, '\n').trim())
        assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth))
        await licenseToggle.press('Enter')
        assert.equal(await license.isVisible(), false)
        if (width === 1280) await page.keyboard.press('Escape')
        else await close.press('Enter')
        await dialog.waitFor({ state: 'hidden' })
        assert.ok(await fileMenu.evaluate(el => el === document.activeElement))
      }
      assert.deepEqual(await artifacts(), before)
      assert.deepEqual(resources, [])
      assert.deepEqual(errors, [])
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 編集パネル外クリックで文字とIME変換を確定', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.evaluate(() => {
        openStarterBoard(true)
        const rich = { base: initialStyle, box: initialBox, runs: [] }
        const shape = board.create('drawing', {
          z: 3, kind: 'R', format: defaults, x: -240, y: -120, w: 140, h: 80, text: '図形', rich
        })
        const sticky = board.create('sticky', {
          z: 4, x: 100, y: -120, w: 140, h: 80, paper: paperColors[0], text: '付箋', rich
        })
        commitScene({ add: [shape, sticky] })
        syncBoard()
      })
      const text = page.locator('#boardTextInput')
      const editing = page.locator('#properties[data-text-editing]')
      const canvas = page.locator('main > canvas')
      const clickAt = (x, y) => canvas.evaluate((el, { x, y }) => ({
        x: width / 2 + (x - camera.view.x) * camera.view.zoom,
        y: height / 2 + (y - camera.view.y) * camera.view.zoom
      }), { x, y }).then(position => canvas.click({ position }))
      const saved = () => page.evaluate(() => items.filter(i => i.type === 'drawing' || i.type === 'sticky')
        .map(i => i.text))
      const shape = () => clickAt(-170, -80)
      const sticky = () => clickAt(170, -80)
      const openEditor = () => page.locator('#openTextEditor').click()
      await shape()
      await openEditor()
      await text.fill('編集した図形')
      await page.locator('#rich-color').click()
      await page.locator('#basicColors button[title="#2563eb"]').click()
      assert.equal(await editing.count(), 1)
      assert.deepEqual(await saved(), ['図形', '付箋'])
      await canvas.click({ position: { x: 4, y: 4 } })
      assert.equal(await editing.count(), 0)
      assert.equal(await page.evaluate(() => selected.size), 0)
      assert.deepEqual(await saved(), ['編集した図形', '付箋'])
      assert.equal(await page.evaluate(() => items.find(i => i.type === 'drawing').rich.base.color), '#2563eb')

      await sticky()
      await openEditor()
      await text.fill('取り消す付箋')
      await page.locator('#discardTextDraft').click()
      assert.deepEqual(await saved(), ['編集した図形', '付箋'])
      await openEditor()
      await text.fill('明示的に反映')
      await page.locator('#draw').click()
      assert.deepEqual(await saved(), ['編集した図形', '明示的に反映'])

      await openEditor()
      await text.fill('予定：')
      const session = await page.context().newCDPSession(page)
      try {
        const compose = value => session.send('Input.imeSetComposition', {
          text: value, selectionStart: value.length, selectionEnd: value.length
        })
        const revision = await page.evaluate(() => board.revision)
        await compose('かいぎ')
        await compose('会議')
        assert.equal(await page.evaluate(() => composing), true)
        assert.deepEqual(await saved(), ['編集した図形', '明示的に反映'])
        await shape()
        assert.equal(await editing.count(), 0)
        assert.equal(await page.evaluate(() => composing), false)
        assert.deepEqual(await saved(), ['編集した図形', '予定：会議'])
        assert.equal(await page.evaluate(() => board.revision), revision + 1)
        assert.equal(await page.evaluate(() => objects()[0]?.type), 'drawing')
        await openEditor()
        assert.equal(await text.inputValue(), '編集した図形')
        await text.press('Escape')
        await page.locator('#undo').click()
        assert.deepEqual(await saved(), ['編集した図形', '明示的に反映'])
      } finally {
        await session.detach()
      }
    } finally {
      await browser.close()
    }
  })

  test(channel + ' パネル文字の確定後もクリック先の操作を実行', async t => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      const text = page.locator('#boardTextInput')
      const saved = () => page.evaluate(() => board.get(card.id).text)

      await t.test('集中モードのファイルボタンと編集モードへの切り替え', async () => {
        await openSampleFixture(page)
        await page.locator('#focusMode').click()
        await page.mouse.move(1, 1)
        await text.fill('予定：')
        const ime = await page.context().newCDPSession(page)
        try {
          await ime.send('Input.imeSetComposition', { text: '会議', selectionStart: 2, selectionEnd: 2 })
          assert.equal(await page.evaluate(() => composing), true)
          await page.locator('#file').click()
          assert.equal(await page.evaluate(() => composing), false)
        } finally {
          await ime.detach()
        }
        assert.equal(await saved(), '予定：会議')
        assert.equal(await page.locator('#files').evaluate(el => el.matches(':popover-open')), true)
        await page.keyboard.press('Escape')
        await text.fill('集中モードを出る前に反映')
        await page.locator('#editMode').click()
        assert.equal(await saved(), '集中モードを出る前に反映')
        assert.equal(await page.locator('#editMode').getAttribute('aria-pressed'), 'true')
      })

      await t.test('キーボードで開いたエリア階層からの選択と移動', async () => {
        await reloadSample(page)
        const tree = page.locator('#areaTree')
        await text.fill('エリアへ移動する前に反映')
        const before = await page.evaluate(() => camera.view)
        await page.locator('button[popovertarget=areaTree]').press('Enter')
        assert.equal(await saved(), '')
        await tree.getByRole('button', { name: '参考資料', exact: true }).click()
        assert.equal(await saved(), 'エリアへ移動する前に反映')
        assert.deepEqual(await page.evaluate(() => [...selected]), [await page.evaluate(() => notes.id)])
        assert.notDeepEqual(await page.evaluate(() => camera.view), before)
        assert.equal(await tree.evaluate(el => el.matches(':popover-open')), false)
      })

      await t.test('右クリックメニューからキャンバス上の文字編集を開始', async () => {
        await reloadSample(page)
        const contextMenu = page.locator('#context')
        await text.fill('キャンバス上で続けて編集')
        await page.locator('main > canvas').click({ button: 'right' })
        assert.equal(await saved(), '')
        await contextMenu.getByRole('menuitem', { name: '文字を編集', exact: true }).click()
        assert.equal(await saved(), 'キャンバス上で続けて編集')
        assert.equal(await page.locator('#inlineEditor').isVisible(), true)
        assert.equal(await page.locator('#inlineEditor textarea').inputValue(), 'キャンバス上で続けて編集')
        assert.equal(await contextMenu.evaluate(el => el.matches(':popover-open')), false)
      })
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 旧版の .ofbd v1 を開き、不正なファイルから編集中の状態を守る', async () => {
    const browser = await chromium.launch({ channel, headless: true })
    try {
      const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
      await page.goto(pathToFileURL(join(process.cwd(), 'dist/offboard.html')).href)
      await page.evaluate(() => { window.showOpenFilePicker = undefined })
      const openFromMenu = async file => {
        const chooser = page.waitForEvent('filechooser')
        await page.locator('#file').press('Enter')
        await page.locator('#openBoard').press('Enter')
        await (await chooser).setFiles(file)
      }
      const legacyPath = join(__dirname, 'fixtures', 'legacy-v1-5642afb.ofbd')
      await openFromMenu(legacyPath)
      await page.waitForFunction(() => !ofbdBusy && byId('status').textContent === 'ボードを開きました')
      const old = await page.evaluate(() => {
        const memo = board.get('legacy-card'), image = board.get('legacy-image'), line = board.get('legacy-link')
        return {
          name: currentOfbdSettings().name,
          ids: items.map(i => i.id),
          memo: [memo.text, memo.areaId, memo.groupId, memo.lock, memo.rich.runs[0].style.bold],
          image: [image.asset === board.get('legacy-image-copy').asset, imageMeta.get(image.asset),
            image.flipX, image.crop],
          ports: [line.start, line.end]
        }
      })
      assert.deepEqual(old, {
        name: '旧版互換ボード',
        ids: ['legacy-area', 'legacy-group', 'legacy-card', 'legacy-image', 'legacy-image-copy', 'legacy-link'],
        memo: ['旧版のメモ {「引用」} " \\', 'legacy-area', 'legacy-group', 'position', true],
        image: [true, { w: 24, h: 16 }, true, [1, 2, 3, 4]],
        ports: [{ targetId: 'legacy-card', side: 'right' }, { targetId: 'legacy-image', side: 'left' }]
      })

      await page.evaluate(() => {
        const memo = board.get('legacy-card')
        board.edit({ update: [{ ...memo, x: 20 }] })
        board.edit({ update: [{ ...memo, x: 30 }] })
        board.undo()
        selectItems([memo])
        syncBoard()
        navigate({ x: 150, y: 70, zoom: 1.2 })
      })
      const text = page.locator('#boardTextInput')
      await text.fill('まだ反映していない編集')
      await text.evaluate(el => el.setSelectionRange(2, 5, 'backward'))
      const state = () => ({
        revision: board.revision, settings: currentOfbdSettings(), name: byId('boardName').textContent,
        past: camera.past, future: camera.future, selected: [...selected], undo: board.canUndo, redo: board.canRedo,
        saved: board.get('legacy-card').text, draft: input.value, range: [input.selectionStart, input.selectionEnd],
        direction: input.selectionDirection, editing: panelTextActive, changed: draftEdited,
        dirty: hasUnsavedChanges()
      })
      const before = await page.evaluate(state)
      assert.equal(before.undo && before.redo && before.editing && before.changed && before.dirty, true)
      const legacy = readFileSync(legacyPath)
      await openFromMenu({
        name: 'incomplete.ofbd', mimeType: 'application/zip', buffer: legacy.subarray(0, -1)
      })
      await page.waitForFunction(() => !ofbdBusy && byId('status').textContent.startsWith('ボードを開けません'))
      assert.deepEqual(await page.evaluate(state), before)

      const outcomes = await page.evaluate(async () => {
        const good = await encodeOfbd(board.snapshot(), currentOfbdSettings())
        const entries = new Map([...await readStoredZip(good)].map(([name, { blob }]) => [name, blob]))
        const manifest = JSON.parse(await entries.get('manifest.json').text())
        const payload = JSON.parse(await entries.get('board.json').text())
        const makeZip = entries => writeStoredZip({
          size: entries.length, [Symbol.iterator]: () => entries.values()
        }, { namePattern: /./ })
        const replace = (name, blob) => makeZip([...new Map(entries).set(name, blob)])
        const rename = name => makeZip([...entries].map(([path, blob]) =>
          [path === 'manifest.json' ? name : path, blob]))
        const original = await good.arrayBuffer()
        const corrupt = change => {
          const view = new DataView(original.slice(0))
          change(view)
          return new Blob([view.buffer])
        }
        const unicodeEscape = '\\u0076ersion'
        const tests = [
          ['BOM 付きのパス', rename('\uFEFFmanifest.json'), /ZIP/],
          ['許可外のパス', rename('../manifest.json'), /ZIP/],
          ['重複するパス', makeZip([...entries, ['manifest.json', entries.get('manifest.json')]]), /ZIP/],
          ['CRC 不一致', corrupt(view => {
            const offset = 30 + 'manifest.json'.length
            view.setUint8(offset, view.getUint8(offset) ^ 1)
          }), /ZIP/],
          ['圧縮方式の不一致', corrupt(view => view.setUint16(8, 8, true)), /ZIP/],
          ['ZIP 容量超過', new Blob(Array(111).fill(new Blob([new Uint8Array(1_000_000)]))), /ZIP/],
          ['重複する版', replace('manifest.json',
            new Blob(['{"version":2,"' + unicodeEscape + '":1,"format":"offboard","assets":[]}'])), /重複/],
          ['入れ子の重複', replace('board.json', new Blob([JSON.stringify(payload)
            .replace('"zoom":1.2', '"zoom":2,"zoom":1.2')])), /重複/],
          ['JSON の深さ', replace('board.json', new Blob(['['.repeat(17) + '0' + ']'.repeat(17)])), /入れ子/],
          ['不明な版', replace('manifest.json', ofbdJson({ ...manifest, version: 2 })), /バージョン/],
          ['画像寸法の不一致', replace('manifest.json', ofbdJson({
            ...manifest, assets: manifest.assets.map(a => ({ ...a, w: a.w + 1 }))
          })), /寸法/],
          ['画像の合計画素数超過', replace('manifest.json', ofbdJson({
            ...manifest, assets: Array.from({ length: 5 }, (_, n) =>
              ({ id: String(n).repeat(64), type: 'image/png', w: 4000, h: 4000, bytes: 1 }))
          })), /画素数/],
          ['グループの循環', replace('board.json', ofbdJson({
            ...payload, items: payload.items.map(i => i.type === 'group' ? { ...i, groupId: i.id } : i)
          })), /開けません/]
        ]
        const originalItems = items, originalAssets = [...imageBitmaps]
        const checked = []
        for (const [name, archive, error] of tests) {
          await openOfbd(new File([await archive], 'invalid.ofbd'))
          const status = byId('status').textContent
          if (!status.startsWith('ボードを開けません') || !error.test(status))
            throw Error(name + ' ' + status)
          if (items !== originalItems || imageBitmaps.size !== originalAssets.length ||
              originalAssets.some(([asset, bitmap]) => imageBitmaps.get(asset) !== bitmap))
            throw Error(name + ' ボードまたは画像キャッシュが変更されました')
          checked.push(name)
        }
        return checked
      })
      assert.equal(outcomes.length, 13)
      assert.deepEqual(await page.evaluate(state), before)
      await text.press('Enter')
      assert.equal(await page.evaluate(() => board.get('legacy-card').text), 'まだ反映していない編集')
    } finally {
      await browser.close()
    }
  })

  test(channel + ' 単一HTMLの初回起動と遮断検知', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'offboard-'))
    const file = join(dir, '初回 起動.html')
    copyFileSync('dist/offboard.html', file)
    t.after(() => {
      unlinkSync(file)
      rmdirSync(dir)
    })
    const url = pathToFileURL(file).href
    const browser = await chromium.launch({ channel, headless: true })
    try {
      t.diagnostic(browser.version())
      const context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
      const events = []
      context.on('request', request => {
        const target = request.url()
        if (/^(?:edge|chrome):\/\//.test(target)) return // ダウンロード一覧などのブラウザ内蔵画面。
        if (target !== url || request.resourceType() !== 'document') events.push(target)
      })
      await context.addInitScript(() => {
        window.violations = []
        document.addEventListener('securitypolicyviolation', e => window.violations.push(e.effectiveDirective))
      })
      const page = await context.newPage()
      page.setDefaultTimeout(5000)
      page.on('pageerror', e => events.push(e.message))
      page.on('websocket', ws => events.push(ws.url()))
      page.on('console', msg => { if (msg.type() === 'error') events.push(msg.text()) })
      await page.goto(url)
      await page.getByText('起動完了', { exact: true }).waitFor()
      assert.equal(await page.locator('header .brand svg').isVisible(), true)
      assert.equal(await page.locator('body').evaluate(el => getComputedStyle(el).display), 'grid')
      await openSampleFixture(page)
      const canvas = page.locator('main > canvas')
      const pixels = () => canvas.evaluate(el => el.toDataURL())
      const initial = await pixels()
      const input = page.getByRole('textbox', { name: 'カードの文字' })
      await input.fill('会議メモ')
      await input.dispatchEvent('compositionstart')
      await input.press('Enter')
      assert.ok((await pixels()) === initial, '変換中に反映された')
      await input.dispatchEvent('compositionend')
      await input.press('Enter')
      assert.ok((await pixels()) !== initial, '確定後も描画が変わらない')
      await input.fill('<b>議題</b>')
      await page.locator('#draw').click()
      await t.test('表示移動・背景・編集履歴の分離', () => navigation(page))
      await t.test('描画範囲と文字の復帰', () => rendering(page))
      assert.equal(await canvas.getAttribute('aria-label'), '<b>議題</b>')
      assert.equal(await page.locator('b').count(), 0)
      assert.deepEqual(await page.evaluate(() => window.violations), [])
      await reloadSample(page)
      await t.test('左の種類選択と固定・左右同期', async () => {
        await page.click('#closePanel')
        await page.click('[data-key=L]')
        await page.click('#pin')
        await page.focus('[data-key=L]')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Space')
        assert.equal(await page.inputValue('#kind'),'poly')
        const {x,y} = await canvas.boundingBox()
        await page.mouse.move(x+100,y+100)
        await page.mouse.down()
        await page.mouse.move(x+300,y+200)
        await page.mouse.up()
        assert.equal(await page.evaluate(() => items.at(-1).kind),'poly')
        assert.equal(await page.textContent('#activeTool'),'折れ線・固定')
        if (process.env.OFFBOARD_SHOTS)
          await page.screenshot({path:join(process.env.OFFBOARD_SHOTS,channel+'-poly.png')})
        await page.keyboard.press('Escape')
        await page.click('#rightToggle')
        for (const kind of ['round','triangle','diamond','bubble','both','poly']) {
          await page.selectOption('#kind',kind)
          assert.equal(await page.locator('[data-family]:visible [aria-pressed=true]').getAttribute('value'),kind)
        }
      })
      await reloadSample(page)
      await t.test('消去モードと手書き線の両端・中央の画素', () => eraser(page, channel))
      await reloadSample(page)
      await t.test('文字・付箋・合成IME・貼付',()=>richAcceptance(page))
      await reloadSample(page)
      await t.test('描画・消去・書式', () => drawing(page))
      await reloadSample(page)
      await t.test('共通パレットの適用先・履歴・狭幅キーボード操作', () => colorPaletteAcceptance(page))
      await reloadSample(page)
      await t.test('エリア操作・階層と所属', () => areaTest(page))
      await reloadSample(page)
      await t.test('グループと接続', () => groupsTest(page))
      await reloadSample(page)
      await t.test('選択・変形・ロックと配置', () => editingTest(page))
      await reloadSample(page)
      await t.test('画像の取込・編集とUndo', () => imagesTest(page))
      await reloadSample(page)
      await t.test('20 MB級画像の共有とメモリ', child => imageMemoryTest(page, child))
      await reloadSample(page)
      await t.test('パネル・テーマ・選択操作と編集履歴', () => panels(page))
      await reloadSample(page)
      await t.test('右クリックの表示範囲・選択・キー操作・所属のロック', async () => {
        const viewport = page.viewportSize()
        try {
          await contextMenuTest(page)
        } finally {
          await page.setViewportSize(viewport)
          await reloadSample(page)
        }
      })
      await t.test('編集パネルの選択・ロック・文字編集中の表示', async () => {
        const viewport = page.viewportSize()
        try {
          await selectionPanelTest(page)
        } finally {
          await page.setViewportSize(viewport)
          await reloadSample(page)
        }
      })
      await t.test('キャンバス上の文字編集と右ドラッグ', () => directEditingTest(page))
      await reloadSample(page)
      await t.test('編集中のボード履歴と選択解除', () => textEditingTransitionsTest(page))
      await reloadSample(page)
      await t.test('表示位置での範囲選択・部分書式・IME・ロック', () => inlineTextAcceptance(page, context))
      await reloadSample(page)
      await t.test('右パネルを閉じた状態の選択・文字編集ツールバー', () => canvasToolbarAcceptance(page))
      await reloadSample(page)
      await t.test('カードの枠外にある行とキャレットの描画', () => inlineOverflowTest(page))
      await reloadSample(page)
      await t.test('編集中に伸びた付箋でのクリックと範囲選択', () => inlineStickyGrowthTest(page))
      await reloadSample(page)
      await t.test('カーニングを含む文字列の行末と選択範囲', () => inlineKerningTest(page))
      await reloadSample(page)
      await t.test('PNGの6範囲・寸法・ZIPと印刷・PDF', () => outputAcceptance(page, channel))
      await reloadSample(page)
      await t.test('プレゼンテーションの順序・フィット・編集保護', () => presentationAcceptance(page))
      await reloadSample(page)
      await t.test('ツールの固定・連続使用・入力保護', () => toolKeys(page))
      await t.test('集中モードと全画面', () => displayModes(page))
      await t.test('共通の画面部品と狭幅メニュー', () => layout(page))
      await t.test('.ofbd の独立コンテキスト往復と読込失敗時の保持', () => ofbdRoundtrip(browser, url, dir))
      await t.test('手動保存、ダウンロード確認と保存対象の版', () => manualSaveTest(browser, url))
      await t.test('画像付きファイルを開き、同じ保存先に繰り返し書き込める', () => overwriteImageFileTest(browser, url))
      await t.test('IndexedDBの自動復旧と手動保存の3世代バックアップ', () => recoveryStorageTest(browser, url))
      await page.setViewportSize({width:390,height:740})
      assert.equal(await canvas.getAttribute('aria-label'), '入力中')
      assert.equal(await page.locator('b').count(), 0)
      await page.waitForSelector('#properties', { state: 'hidden' })
      assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
      await page.click('#rightToggle')
      await page.waitForSelector('#properties')
      assert.ok((await canvas.boundingBox()).width > 300)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      assert.deepEqual(events, [])
      assert.deepEqual(await page.evaluate(() => window.violations), [])

      // Exercise the connection guard first so a script alert cannot mask a missing network alert.
      await page.evaluate(() => fetch('https://offboard.invalid/check').catch(() => {}))
      await page.waitForFunction(() => window.violations.includes('connect-src'))
      assert.match(await page.locator('#status').textContent(), /遮断/)
      await page.locator('#draw').click()
      assert.match(await page.locator('#status').textContent(), /遮断/)
      await page.evaluate(async () => {
        const script = document.createElement('script')
        script.textContent = 'window.untrusted = true'
        document.body.append(script)
      })
      await page.waitForFunction(() => window.violations.includes('connect-src') &&
        window.violations.some(d => d.startsWith('script-src')))
      assert.equal(await page.evaluate(() => window.untrusted), undefined)
      assert.match(await page.locator('#status').textContent(), /遮断/)
    } finally {
      await browser.close()
    }
  })
}

async function imagesTest(page) {
  const makeFixtures = () => {
    const el = document.createElement('canvas')
    el.width = 120
    el.height = 80
    const ctx = el.getContext('2d')
    for (const [j, color] of ['#f00','#00f','#0f0','#ff0'].entries()) {
      ctx.fillStyle = color
      ctx.fillRect(j % 2 * 60, Math.floor(j / 2) * 40, 60, 40)
    }
    return Promise.all(['png', 'jpeg', 'webp'].map(ext => new Promise(resolve =>
      el.toBlob(blob => resolve(new File([blob], 'image.' + ext, { type: blob.type })), 'image/' + ext))))
  }
  const fixtures = await page.evaluateHandle(makeFixtures)
  const payloads = (await fixtures.evaluate(async files => Promise.all(files.map(async f =>
    ({ name: f.name, mimeType: f.type, bytes: Array.from(new Uint8Array(await f.arrayBuffer())) })))))
    .map(({ bytes, ...fields }) => ({ ...fields, buffer: Buffer.from(bytes) }))
  const canvas = page.locator('main > canvas')
  const click = id => page.locator('#' + id).click()
  const images = () => page.evaluate(() => items.filter(i => i.type === 'image').map(({ asset, ...fields }) =>
    ({ ...fields, mime: asset.type, size: asset.size })))
  const count = n => page.waitForFunction(n => !importingImages && items.filter(i => i.type === 'image').length === n, n)
  const picker = async (button, files) => {
    const opened = page.waitForEvent('filechooser')
    await button.click()
    await (await opened).setFiles(files)
  }
  const transfer = (event, handle = fixtures) => canvas.evaluate((el, { event, handle }) => {
    const data = new DataTransfer()
    for (const file of handle) data.items.add(file)
    const options = { bubbles: true, cancelable: true }
    if (event === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { ...options, clipboardData: data }))
    else {
      const r = el.getBoundingClientRect()
      el.dispatchEvent(new DragEvent('dragover', { ...options, dataTransfer: data, clientX: r.x + 80, clientY: r.y + 80 }))
      el.dispatchEvent(new DragEvent('drop', { ...options, dataTransfer: data, clientX: r.x + 80, clientY: r.y + 80 }))
    }
  }, { event, handle })

  await picker(page.locator('[data-key=I]'), payloads.map(f => ({ ...f, mimeType: 'application/octet-stream' })))
  await count(3)
  assert.equal(await page.evaluate(() => tool), 'V')
  assert.deepEqual((await images()).map(i => i.mime), ['image/png','image/jpeg','image/webp'])
  await transfer('drop')
  await count(6)
  assert.ok(Math.abs((await images())[3].x + 60 - await page.evaluate(() => worldAt(camera.view, 80 - width / 2, 80 - height / 2).x)) < 1)
  await transfer('paste')
  await count(9)
  assert.equal(await page.evaluate(() => new Set(items.filter(i => i.asset).map(i => i.asset)).size), 3)
  assert.equal(await page.evaluate(() => imageBitmaps.size), 3)
  await click('undo')
  await count(6)
  await click('redo')
  await count(9)

  // Chromium の OS クリップボード経由では画像が PNG に正規化される。
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const writePng = () => fixtures.evaluate(async ([png]) => navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]))
  await writePng()
  await canvas.focus()
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Control+c')
  await page.keyboard.press('Control+v')
  await count(18)
  await click('undo')
  await count(9)
  await writePng()
  await canvas.focus()
  await page.keyboard.press('Control+v')
  await count(10)
  await page.evaluate(() => navigator.clipboard.writeText(''))
  await click('undo')
  await count(9)

  const refused = await page.evaluateHandle(async () => {
    const el = document.createElement('canvas')
    el.width = 8193
    el.height = 1
    const wide = await new Promise(resolve => el.toBlob(resolve))
    el.width = 4001
    el.height = 4000
    const pixels = await new Promise(resolve => el.toBlob(resolve))
    return [new File([new Uint8Array(20_000_001)], 'too-large.png'),
      new File([wide], 'too-wide.png'), new File([pixels], 'too-many-pixels.png'),
      new File(['invalid'], 'fake.webp', { type: 'image/webp' })]
  })
  for (const [j, message] of [/20 MB/, /寸法/, /画素数/, /有効な/].entries()) {
    const file = await refused.evaluateHandle((files, j) => [files[j]], j)
    await transfer('drop', file)
    await count(9)
    assert.match(await page.textContent('#status'), message)
    await file.dispose()
  }
  await refused.dispose()
  for (const event of ['drop','paste']) {
    assert.ok(await canvas.evaluate((el, event) => {
      const data = new DataTransfer()
      data.setData('text/uri-list', 'https://offboard.invalid/image.png')
      const options = { bubbles: true, cancelable: true }
      return !el.dispatchEvent(event === 'paste' ? new ClipboardEvent('paste', { ...options, clipboardData: data }) :
        new DragEvent('drop', { ...options, dataTransfer: data }))
    }, event))
    assert.match(await page.textContent('#status'), /URL/)
  }
  await click('undo')
  await click('undo')
  await click('undo')
  await count(0)
  assert.equal(await page.evaluate(() => imageBitmaps.size), 0)
  await picker(page.locator('[data-key=I]'), [payloads[0]])
  await count(1)
  await page.waitForFunction(() => imageBitmaps.size === 1)
  const state = async () => (await images())[0]
  const { id } = await state()
  const sample = (u, v) => canvas.evaluate((el, {u,v,id}) => {
    const i = board.get(id), point = turn(i, { x: i.x + i.w * u, y: i.y + i.h * v })
    const dx = width / 2 + (point.x - camera.view.x) * camera.view.zoom
    const dy = height / 2 + (point.y - camera.view.y) * camera.view.zoom
    return Array.from(ctx.getImageData(dx * ctx.getTransform().a, dy * ctx.getTransform().d, 1, 1).data)
  }, {u,v,id})
  const field = async (selector, value) => {
    if (selector.startsWith('#number-')) await openDisclosure(page, 'dimensions')
    const el = page.locator(selector)
    await el.fill(String(value))
    await el.press('Tab')
  }
  const red = [255,0,0,255], blue = [0,0,255,255], yellow = [255,255,0,255]
  assert.deepEqual(await sample(.25,.25), red)
  await field('#number-w', 180)
  assert.deepEqual([(await state()).w, (await state()).h], [180,120])
  await field('#number-angle', 90)
  assert.equal((await state()).angle, 90)
  assert.deepEqual(await sample(.25,.25), red)
  await click('imageFlipX')
  assert.deepEqual(await sample(.25,.25), blue)
  await click('imageFlipY')
  assert.deepEqual(await sample(.25,.25), yellow)
  await field('#imageOpacity', 0)
  assert.notDeepEqual(await sample(.25,.25), yellow)
  await click('undo')
  assert.deepEqual(await sample(.25,.25), yellow)
  for (const [index,value] of [[0,50],[1,50]]) await page.locator('[data-crop]').nth(index).fill(String(value))
  await click('imageCropApply')
  assert.deepEqual([(await state()).w, (await state()).h, (await state()).crop], [90,60,[50,50,0,0]])
  assert.deepEqual(await sample(.75,.75), yellow)
  const cropped = await state()
  await picker(page.locator('#imageReplace'), [payloads[1]])
  await page.waitForFunction(() => !importingImages && items.find(i => i.type === 'image').asset.type === 'image/jpeg')
  assert.equal((await state()).crop, null)
  assert.equal((await state()).id, id)
  await click('undo')
  assert.deepEqual(await state(), cropped)
  await page.waitForFunction(() => imageBitmaps.size === 1)
  await click('imageCropReset')
  assert.deepEqual([(await state()).w, (await state()).h], [180,120])
  assert.equal((await state()).areaId, await page.evaluate(() => home.id))
  const at = (u, v) => canvas.evaluate((el, {u,v,id}) => {
    const r = el.getBoundingClientRect(), i = board.get(id)
    const p = turn(i, { x: i.x + i.w * u, y: i.y + i.h * v })
    return { x: r.x + width / 2 + (p.x - camera.view.x) * camera.view.zoom,
      y: r.y + height / 2 + (p.y - camera.view.y) * camera.view.zoom }
  }, {u,v,id})
  const draw = async (p, q) => {
    await page.mouse.move(p.x,p.y)
    await page.mouse.down()
    await page.mouse.move(q.x,q.y)
    await page.mouse.up()
  }
  await draw(await at(1,1), await at(1.25,1.25))
  const resized = await state()
  assert.ok(resized.w > 215 && Math.abs(resized.w / resized.h - 1.5) < 1e-10)
  await click('undo')
  await page.locator('[data-key=A]').click()
  const port = await at(.5,0)
  await draw(port, { x: port.x + 48, y: port.y + 42 })
  const start = () => page.evaluate(() => items.find(i => i.type === 'connector').start)
  assert.deepEqual(await start(), { targetId: id, side: 'top' })
  const center = await at(.5,.5)
  await page.mouse.click(center.x,center.y)
  await field('#number-angle', 45)
  assert.ok(await page.evaluate(id => {
    const link = items.find(i => i.type === 'connector')
    const point = ports(board.get(id)).find(p => p.ref.side === 'top').point
    return distance(link.points[0], point) < 1e-10
  }, id))
  await page.locator('[data-op=position]').click()
  assert.equal(await page.locator('#imageReplace').isDisabled(), true)
  assert.equal(await page.locator('#imageOpacity').isEnabled(), true)
  await page.locator('[data-op=full]').click()
  assert.equal(await page.locator('#imageOpacity').isDisabled(), true)
  assert.equal(await page.locator('#imageFlipY').isDisabled(), true)
  await fixtures.dispose()
}

async function imageMemoryTest(page, t) {
  const canvas = page.locator('main > canvas')
  const cdp = await page.context().newCDPSession(page)
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    const { usedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage')
    return { usedSize, backingStorageSize }
  }
  const fixture = await page.evaluateHandle(async () => {
    const el = document.createElement('canvas')
    el.width = 2440
    el.height = 2300
    const ctx = el.getContext('2d'), pixels = ctx.createImageData(el.width, el.height)
    let n = 123456789
    for (let j = 0; j < pixels.data.length; j += 4) {
      n ^= n << 13
      n ^= n >>> 17
      n ^= n << 5
      pixels.data[j] = n & 255
      pixels.data[j + 1] = (n >>> 8) & 255
      pixels.data[j + 2] = (n >>> 16) & 255
      pixels.data[j + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0)
    return new File([await new Promise(resolve => el.toBlob(resolve))], 'large.png', { type: 'image/png' })
  })
  const bytes = await fixture.evaluate(f => f.size)
  assert.ok(bytes > 16_000_000 && bytes <= 20_000_000, '20 MB級の実PNG')
  const measure = async n => {
    await page.waitForFunction(n => !importingImages && items.filter(i => i.asset).length === n && imageBitmaps.size === 1, n)
    return { ...(await heap()), ...(await page.evaluate(() => {
      const unique = new Set(items.filter(i => i.asset).map(i => i.asset))
      return {
        blobs: unique.size,
        blobBytes: [...unique].reduce((sum, asset) => sum + asset.size, 0),
        decodedRgbaEstimate: [...imageBitmaps.values()].reduce((sum,b) => sum + b.width * b.height * 4, 0)
      }
    })) }
  }
  const paste = times => canvas.evaluate((el, { fixture, times }) => {
    const data = new DataTransfer()
    for (let i = 0; i < times; i++) data.items.add(fixture)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, cancelable: true, bubbles: true }))
  }, { fixture, times })
  const baseline = await heap()
  await paste(1)
  const single = await measure(1)
  await paste(8)
  const repeated = await measure(9)
  assert.equal(single.blobs, 1)
  assert.equal(repeated.blobs, 1)
  assert.equal(repeated.blobBytes, bytes)
  assert.equal(repeated.decodedRgbaEstimate, 2440 * 2300 * 4)
  await page.locator('#undo').click()
  await page.locator('#undo').click()
  assert.equal(await page.evaluate(() => imageBitmaps.size), 0)
  await page.locator('#redo').click()
  const restored = await measure(1)
  assert.equal(restored.blobBytes, bytes)
  await fixture.dispose()
  t.diagnostic(JSON.stringify({ baseline, single, repeated, restored }))
  await cdp.detach()
}

async function navigation(page) {
  const view = () => page.evaluate(() => camera.view)
  const click = id => page.locator('#' + id).click()
  const box = await page.locator('main > canvas').boundingBox()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const start = await view()
  assert.equal(await page.evaluate(() => board.undo()), true)
  await page.mouse.click(x, y)
  await click('selection')
  assert.ok((await view()).zoom > 1)
  await click('reset')
  assert.deepEqual(await view(), start)
  await click('all')
  assert.ok(await page.evaluate(() => items.every(i =>
    Math.abs(i.x + i.w / 2 - camera.view.x) + i.w / 2 <= width / 2 / camera.view.zoom &&
    Math.abs(i.y + i.h / 2 - camera.view.y) + i.h / 2 <= height / 2 / camera.view.zoom)))
  await page.selectOption('#area', { label: '参考資料' })
  const area = await view()
  assert.equal(area.x, 1600)
  assert.equal(area.y, 600)
  await click('origin')
  assert.deepEqual(await view(), { ...start, zoom: area.zoom })
  await click('reset')
  await page.mouse.move(x, y)
  await page.mouse.down({ button: 'middle' })
  await page.mouse.move(x + 60, y - 40, { steps: 4 })
  await page.mouse.up({ button: 'middle' })
  const pan = { x: -60, y: 40, zoom: 1 }
  assert.deepEqual(await view(), pan)
  await click('back')
  assert.deepEqual(await view(), start)
  await click('next')
  assert.deepEqual(await view(), pan)
  await page.mouse.click(x, y)
  await page.keyboard.down('Space')
  await page.mouse.down()
  await page.mouse.move(x + 20, y)
  await page.mouse.up()
  await page.keyboard.up('Space')
  assert.equal((await view()).x, -80)
  await click('back')
  await page.evaluate(() => {
    for (let i = 0; i < 3; i++)
      canvas.dispatchEvent(new WheelEvent('wheel', { clientX: canvas.getBoundingClientRect().left + width / 2 + 100,
        clientY: Math.floor(canvas.getBoundingClientRect().top + height / 2) + 50, deltaY: -100 }))
  })
  const zoomed = await view()
  assert.ok(zoomed.zoom > 1)
  assert.ok(Math.abs(zoomed.x + 100 / zoomed.zoom - 40) < .01)
  assert.ok(Math.abs(zoomed.y + 50 / zoomed.zoom - 90) < 1)
  await page.waitForFunction(() => !wheelStart && frame === null)
  assert.equal(await page.isDisabled('#next'), true)
  await click('back')
  assert.deepEqual(await view(), pan)
  assert.deepEqual(await page.evaluate(() => [
    board.get(card.id).text, board.redo(), board.get(card.id).text, board.redo()
  ]), ['会議メモ', true, '<b>議題</b>', false])

  const corner = () => page.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    return Array.from(ctx.getImageData(0, 0, 64, 64).data)
  })
  assert.ok((await corner()).every(n => n === 255))
  await openDisclosure(page, 'canvasSettings')
  await page.fill('#background', '#123456')
  const plain = await corner()
  assert.deepEqual(plain.slice(0, 4), [18, 52, 86, 255])
  await page.selectOption('#guide', 'dots')
  const dots = await corner()
  await page.selectOption('#guide', 'grid')
  const grid = await corner()
  const changed = pixels => pixels.filter((n, i) => n !== plain[i]).length
  assert.ok(changed(dots) > 0 && changed(grid) > changed(dots))
}

async function rendering(page) {
  const result = await page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d')
    const calls = []
    context.fillText = text => calls.push(text)
    const scene = [-1100, -550, 0, 550].map(x => ({ type: 'card', x, y: 0, w: 100, h: 50, text: String(x) }))
    for (const options of [{ moving: true }, {}, { moving: true, output: true }]) {
      paint(context, scene, { x: 0, y: 0, zoom: .1 }, 100, 100, options)
      calls.push('|')
    }
    return calls
  })
  assert.deepEqual(result, ['|', '-550', '0', '|', '-550', '0', '|'])
  await page.evaluate(() => {
    window.labels = []
    const draw = ctx.fillText.bind(ctx)
    ctx.fillText = (...args) => { window.labels.push(args[0]); draw(...args) }
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 5000, clientX: canvas.getBoundingClientRect().left + width / 2,
      clientY: canvas.getBoundingClientRect().top + height / 2 }))
  })
  await page.waitForFunction(() => frame === null && wheelStart !== null)
  assert.deepEqual(await page.evaluate(() => window.labels), [])
  await page.waitForFunction(() => window.labels.length === 3)
  assert.equal(await page.evaluate(() => camera.view.zoom), .05)
  assert.deepEqual(await page.evaluate(() => window.labels), ['議題', '参考資料', '<b>議題</b>'])
  assert.equal(await page.evaluate(() => zoomAt(camera.view, 0, 0, Infinity).zoom), 32)
}

async function panels(page) {
  const canvas = page.locator('main > canvas')
  const box = await canvas.boundingBox()
  const click = id => page.locator('#' + id).click()
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  for (const [id, panel] of [['leftToggle', 'tools'], ['rightToggle', 'properties']]) {
    await click(id)
    assert.equal(await page.isVisible('#' + panel), false)
    assert.ok((await canvas.boundingBox()).width > box.width)
    await click(id)
    assert.deepEqual(await canvas.boundingBox(), box)
  }
  const panelWidth = () => page.locator('.panelBody').evaluate(el => el.offsetWidth)
  assert.equal(await panelWidth(), 340)
  const splitter = page.locator('#splitter')
  await splitter.press('ArrowLeft')
  assert.equal(await panelWidth(), 350)
  await splitter.press('End')
  assert.equal(await panelWidth(), 640)
  await splitter.press('Home')
  assert.equal(await panelWidth(), 280)
  await splitter.dblclick()
  assert.equal(await panelWidth(), 340)
  const grip = await splitter.boundingBox()
  await page.mouse.move(grip.x + 4, grip.y + 50)
  await page.mouse.down()
  await page.mouse.move(grip.x - 36, grip.y + 50)
  await page.mouse.up()
  assert.equal(await panelWidth(), 380)
  await splitter.dblclick()
  assert.equal(await panelWidth(), 340)
  await click('plus')
  assert.equal(await page.evaluate(() => camera.view.zoom), 1.2)
  await click('minus')
  assert.equal(await page.evaluate(() => camera.view.zoom), 1)
  const color = () => page.locator('header').evaluate(el => getComputedStyle(el).backgroundColor)
  const light = await color()
  await click('menu')
  await click('theme')
  assert.notEqual(await color(), light)
  await click('menu')
  await click('theme')
  assert.equal(await color(), light)
  await page.mouse.click(x, y)
  await page.waitForSelector('#floating')
  const floating = await page.locator('#floating').boundingBox()
  assert.ok(floating.y + floating.height <= y - 54)
  await applyHexColor(page, 'ink', '#123456')
  await click('undo')
  assert.match(await page.getAttribute('#ink', 'aria-label'), /#1e40af$/)
  await click('redo')
  assert.match(await page.getAttribute('#ink', 'aria-label'), /#123456$/)
  await page.locator('#floating [data-action=clear]').click()
  await page.waitForSelector('#floating', { state: 'hidden' })
  await page.mouse.click(box.x + box.width - 2, box.y + box.height - 2, { button: 'right' })
  const popup = await page.locator('#context').boundingBox()
  assert.ok(popup.x + popup.width <= box.x + box.width && popup.y + popup.height <= box.y + box.height)
  assert.equal(await page.isDisabled('#context [data-action=edit]'), true)
  await page.mouse.click(x, y, { button: 'right' })
  await page.locator('#context [data-action=edit]').click()
  assert.equal(await page.evaluate(() => document.activeElement === input), true)
  await canvas.focus()
}

async function contextMenuTest(page) {
  const canvas = page.locator('main > canvas')
  const menu = page.getByRole('menu', { name: 'キャンバスの操作' })
  const membership = menu.locator('[data-action=membership]')
  const field = page.locator('#membership')
  const keys = page.keyboard
  const activeAction = () => page.evaluate(() => document.activeElement.dataset.action)
  const state = () => page.evaluate(() => ({ items: board.snapshot(), selection: [...selected] }))
  const assertInsideCanvas = async popup => {
    await popup.waitFor()
    const bounds = await popup.boundingBox()
    const boardBounds = await canvas.boundingBox()
    assert.ok(bounds.x >= boardBounds.x && bounds.y >= boardBounds.y)
    assert.ok(bounds.x + bounds.width <= boardBounds.x + boardBounds.width + .1)
    assert.ok(bounds.y + bounds.height <= boardBounds.y + boardBounds.height + .1)
    assert.ok(await popup.evaluate(el => el.scrollWidth <= el.clientWidth))
  }

  const viewport = page.viewportSize()
  for (const [width, height] of [[1280, 800], [740, 330], [390, 740]]) {
    await page.setViewportSize({ width, height })
    const bounds = await canvas.boundingBox()
    for (const x of [2, bounds.width - 2]) for (const y of [2, bounds.height - 2]) {
      await canvas.click({ button: 'right', position: { x, y } })
      await menu.waitFor()
      await assertInsideCanvas(menu)
      await keys.press('Escape')
    }
  }
  await page.setViewportSize({ width: 570, height: 480 })
  await page.locator('#rightToggle').click()
  const boardBounds = await canvas.boundingBox()
  await canvas.click({position: {x: 154, y: boardBounds.height / 2}})
  const floating = page.locator('#floating')
  await assertInsideCanvas(floating)
  const [toolbarBounds, panelBounds] = await Promise.all([
    floating.boundingBox(),
    page.locator('#properties').boundingBox()
  ])
  assert.ok(toolbarBounds.x + toolbarBounds.width <= panelBounds.x + .1)
  await page.locator('#splitter').press('End')
  await floating.waitFor({state: 'hidden'})
  await page.locator('#splitter').press('Home')
  await assertInsideCanvas(floating)
  await floating.locator('[data-action=clear]').click()
  await canvas.focus()
  await keys.press('ContextMenu')
  await menu.locator('[data-action=origin]').click()
  await menu.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 721, height: 480 })
  await page.locator('#splitter').press('End')
  await canvas.click()
  await assertInsideCanvas(page.locator('#floating'))
  await page.setViewportSize(viewport)
  await reloadSample(page)

  await canvas.click()
  const selectedCard = await state()
  await keys.press('Shift+F10')
  assert.equal(await activeAction(), 'edit')
  await keys.press('ArrowDown')
  assert.equal(await activeAction(), 'membership')
  await keys.press('End')
  assert.equal(await activeAction(), 'origin')
  await keys.press('ArrowDown')
  assert.equal(await activeAction(), 'edit')
  await keys.press('ArrowUp')
  assert.equal(await activeAction(), 'origin')
  await keys.press('Home')
  await keys.press('Delete')
  assert.deepEqual(await state(), selectedCard)
  await keys.press('Escape')
  assert.deepEqual(await state(), selectedCard)
  assert.ok(await canvas.evaluate(el => document.activeElement === el))
  await keys.press('Shift+F10')
  await keys.press('Tab')
  await menu.waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), selectedCard)
  await canvas.focus()
  await keys.press('Shift+F10')
  await keys.press('Enter')
  const inline = page.locator('#inlineEditor textarea')
  assert.ok(await inline.evaluate(el => document.activeElement === el))
  await inline.press('Escape')

  await page.evaluate(() => {
    command('full')
    byId('undo').click()
  })
  await canvas.focus()
  await keys.press('Shift+F10')
  await membership.click()
  assert.ok(await field.evaluate(el => document.activeElement === el))
  await page.evaluate(() => {
    byId('redo').click()
    const field = byId('membership')
    field.value = notes.id
    field.dispatchEvent(new Event('change', { bubbles: true }))
  })
  assert.ok(await field.isDisabled())
  assert.deepEqual(await page.evaluate(() => [board.get(card.id).lock, board.get(card.id).areaId]),
    ['full', await page.evaluate(() => home.id)])
  await canvas.focus()
  await keys.press('Shift+F10')
  await membership.waitFor({ state: 'hidden' })
  await page.evaluate(() => byId('undo').click())
  await menu.waitFor({ state: 'hidden' })

  const groupSelection = await page.evaluate(() => {
    const group = board.create('group', { z: 3, x: card.x, y: card.y, w: card.w, h: card.h })
    const other = board.create('card', { z: 4, x: 200, y: 0, w: 50, h: 50 })
    commitScene({ add: [group, other], update: [{ ...board.get(card.id), groupId: group.id }] })
    selectItems([group, other])
    syncBoard()
    return [group.id, other.id]
  })
  await canvas.click({ button: 'right' })
  assert.deepEqual((await state()).selection, groupSelection)
  assert.equal(await membership.isVisible(), false)
  await keys.press('Escape')
  await canvas.click({ modifiers: ['Alt'] })
  await canvas.click({ button: 'right' })
  assert.deepEqual((await state()).selection, selectedCard.selection)
  await membership.click()
  assert.ok(await page.getByLabel('親グループの所属エリア').isVisible())
}

async function selectionPanelTest(page) {
  const canvas = page.locator('main > canvas')
  const editor = page.getByRole('textbox', {name: 'カードの文字'})
  const dimensions = page.locator('#dimensions summary')
  const canvasSettings = page.locator('#canvasSettings summary')
  const op = name => page.locator('#editing [data-op="' + name + '"]')
  const select = (...keys) => page.evaluate(ids => {
    selectItems(ids.map(id => board.get(id)))
    render()
  }, keys)
  const ids = await page.evaluate(() => ({card: card.id, area: home.id}))
  await page.locator('#splitter').press('Home')
  assert.ok(await page.locator('#selectionHint').isVisible())
  assert.ok(await op('all').isVisible())
  assert.ok(!(await op('paste').isVisible()))
  assert.ok(!(await page.locator('#dimensions').isVisible()))
  assert.ok(await canvasSettings.isVisible())
  assert.ok(!(await page.locator('#background').isVisible()))
  await canvasSettings.press('Enter')
  assert.ok(await page.locator('#background').isVisible())
  await canvasSettings.click()
  assert.ok(!(await page.locator('#background').isVisible()))
  await canvas.click()
  await dimensions.waitFor()
  assert.ok(!(await page.locator('#number-x').isVisible()))
  assert.ok(await page.locator('#membership').isVisible())
  await dimensions.press('Space')
  assert.ok(await page.locator('#number-x').isVisible())
  assert.ok(!(await canvas.evaluate(el => el.classList.contains('pan'))))
  await dimensions.click()
  assert.ok(!(await page.locator('#number-x').isVisible()))
  assert.equal(await page.locator('#basis').inputValue(), 'area')
  assert.ok(await op('x0').isVisible())
  assert.ok(!(await op('xgap').isVisible()))
  await op('position').click()
  assert.ok(!(await page.locator('#dimensions').isVisible()))
  assert.ok(await page.locator('#openTextEditor').isVisible())
  await page.locator('#openTextEditor').click()
  assert.ok(await editor.evaluate(el => el === document.activeElement))
  const textOnly = async () => {
    await page.locator('#properties[data-text-editing]').waitFor()
    assert.equal(await page.locator('#properties [data-selection-setting]:visible').count(), 0)
    for (const selector of ['#textTarget', '#rich', '#draw', '#discardTextDraft'])
      assert.ok(await page.locator(selector).isVisible(), selector)
  }
  await textOnly()
  await editor.fill('未反映のカード')
  assert.match(await page.locator('#textTarget').textContent(), /未反映/)
  const reflect = await page.locator('#draw').boundingBox()
  const inputBox = await editor.boundingBox()
  assert.ok(reflect.y >= inputBox.y + inputBox.height && reflect.y - inputBox.y - inputBox.height <= 16)
  const range = () => editor.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection])
  await editor.evaluate(el => el.setSelectionRange(1, 4, 'backward'))
  await editor.press('Alt+F10')
  assert.ok(await page.locator('#draw').evaluate(el => el === document.activeElement))
  await select(ids.area)
  assert.equal(await editor.inputValue(), '未反映のカード')
  assert.deepEqual(await range(), [1, 4, 'backward'])
  assert.match(await page.locator('#textTarget').textContent(), /選択外.*未反映/)
  await textOnly()
  await page.locator('#draw').click()
  assert.ok(await page.locator('#areaPanel').isVisible())
  assert.ok(await canvasSettings.isVisible())
  assert.equal(await page.evaluate(() => board.get(card.id).text), '未反映のカード')

  await select(ids.card)
  await page.evaluate(() => editCard(board.get(card.id)))
  await textOnly()
  assert.ok(await page.locator('#inlineEditor').isVisible())
  await editor.fill('キャンバスの草稿')
  await editor.evaluate(el => el.setSelectionRange(0, 4, 'backward'))
  const color = page.locator('#rich-color')
  await color.click()
  assert.match(await page.locator('#colorScope').textContent(), /選択した文字/)
  await page.locator('#basicColors [aria-label="#059669"]').click()
  assert.deepEqual(await range(), [0, 4, 'backward'])
  await page.locator('#showTextFormatting').click()
  await textOnly()
  assert.ok(!(await page.locator('#inlineEditor').isVisible()))
  assert.equal(await editor.inputValue(), 'キャンバスの草稿')
  assert.deepEqual(await range(), [0, 4, 'backward'])
  await page.locator('#draw').click()
  assert.ok(await op('unlock').isVisible())
  assert.deepEqual(await page.evaluate(() => board.get(card.id).rich.runs.map(run =>
    [run.start, run.end, run.style.color])), [[0, 4, '#059669'], [4, 8, '#1e293b']])

  await select(ids.card, ids.area)
  assert.match(await page.locator('#summary').textContent(), /2 件/)
  assert.match(await page.locator('#operationScope').textContent(), /操作 1 件/)
  assert.ok(await op('copy').isVisible())
  assert.ok(!(await op('group').isVisible()))
  await op('full').click()
  assert.ok(await op('duplicate').isVisible())
  assert.ok(await op('unlock').isVisible())
  assert.ok(!(await op('delete').isVisible()))
  assert.ok(!(await editor.isVisible()))
  await op('copy').click()
  await select()
  assert.ok(await op('paste').isVisible())
  assert.ok(!(await op('copy').isVisible()))

  await page.setViewportSize({width: 390, height: 740})
  await page.locator('#properties').waitFor({state:'hidden'})
  await page.locator('#rightToggle').click()
  assert.ok(await op('paste').isVisible())
  await select(ids.card)
  assert.ok(await op('unlock').isVisible())
  await op('unlock').click()
  const second = await page.evaluate(() => {
    const item = board.create('card', {z: items.at(-1).z + 1, x: 300, y: 0, w: 120, h: 80, text: '二枚目'})
    commitScene({add: [item]})
    syncBoard()
    return item.id
  })
  await page.locator('#openTextEditor').click()
  await textOnly()
  await editor.fill('破棄する草稿')
  await select(ids.card, second)
  await textOnly()
  await page.locator('#discardTextDraft').click()
  assert.equal(await page.evaluate(() => board.get(card.id).text), 'キャンバスの草稿')
  await op('group').waitFor()
  assert.ok(await op('position').isVisible())
  assert.ok(!(await editor.isVisible()))
  await op('group').click()
  assert.ok(await op('ungroup').isVisible())
  await page.locator('[data-key=R]').click()
  await page.locator('#editing').waitFor({state:'hidden'})
  assert.ok(await page.locator('#drawingSettings').isVisible())
  assert.ok(!(await page.locator('#editing').isVisible()))
  assert.ok(!(await editor.isVisible()))
  assert.ok(await page.locator('.panelBody').evaluate(el => el.scrollWidth <= el.clientWidth))
}

async function presentationAcceptance(page) {
  const setup = page.locator('#presentationSetup')
  const stage = page.locator('#presentationStage')
  const surface = page.locator('#presentationSurface')
  const projection = page.locator('#presentationCanvas')
  const laser = page.locator('#presentationLaser')
  const position = page.locator('#presentationPosition')
  const entry = page.locator('#presentationOpen')
  const viewport = page.viewportSize()
  await page.waitForFunction(() => recoveryReady)
  await page.evaluate(() => {
    const extra = board.create('area', { z:3, x:-200, y:500, w:160, h:100, text:'投影しないエリア' })
    commitScene({ add:[extra], update:[
      {...board.get(home.id),fill:'#f7b9b9',transparency:0},
      {...board.get(notes.id),fill:'#b9f7ca',transparency:0}
    ], preserve:true })
    syncBoard()
  })
  await page.locator('main > canvas').click()
  await page.locator('#boardTextInput').fill('発表前の草稿')
  await page.locator('#plus').click()
  await page.waitForFunction(() => frame === null)
  const editingState = () => page.evaluate(() => ({
    items:board.snapshot(), revision:board.revision, undo:board.canUndo, redo:board.canRedo,
    settings:currentOfbdSettings(), saveVersion:manualSaveVersion(),
    past:camera.past, future:camera.future, tool, selection:[...selected],
    draft:input.value, edited:draftEdited
  }))
  const original = await editingState()
  const exportBytes = async () => Buffer.from(await page.evaluate(async () => {
    const blob = await encodeOfbd(board.snapshot(), currentOfbdSettings())
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  }))
  const beforeSave = await exportBytes()

  await entry.click()
  await setup.getByRole('checkbox', {name:'投影しないエリア'}).uncheck()
  await setup.getByRole('button', {name:'参考資料を上へ'}).click()
  await page.locator('#presentationStart').click()
  await stage.waitFor()
  assert.match(await position.textContent(), /^1 \/ 2.*参考資料/)
  assert.ok(await page.locator('#presentationPrevious').isDisabled())
  const assertFit = async () => {
    await page.waitForFunction(() => {
      const width = byId('presentationSurface').getBoundingClientRect().width
      return presentationFrame === null && Math.abs(presentationCanvas.width / Math.min(devicePixelRatio,2) - width) <= 1
    })
    const fitted = await projection.evaluate(canvas => {
      const width = canvas.width, height = canvas.height
      const pixels = canvas.getContext('2d').getImageData(0,0,width,height).data
      let left = width, right = -1, top = height, bottom = -1
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (pixels[i] !== 185 || pixels[i+1] !== 247 || pixels[i+2] !== 202) continue
        left = Math.min(left,x)
        right = Math.max(right,x)
        top = Math.min(top,y)
        bottom = Math.max(bottom,y)
      }
      return {width,height,left,right,top,bottom}
    })
    const {width,height,left,right,top,bottom} = fitted
    assert.ok(left > 0 && top > 0 && right < width-1 && bottom < height-1)
    assert.ok(Math.abs((right-left)/(bottom-top)-1.5) < .02)
    assert.ok((right-left) / width > .9 || (bottom-top) / height > .9)
  }
  await assertFit()
  await page.setViewportSize({width:440,height:670})
  try {
    await assertFit()
  } finally {
    await page.setViewportSize(viewport)
  }

  const rect = await surface.boundingBox()
  await page.mouse.move(rect.x + 50, rect.y + 80)
  await page.mouse.down()
  await page.mouse.move(rect.x + 120, rect.y + 130)
  assert.ok(await laser.isVisible())
  assert.match(await laser.evaluate(el => el.style.transform), /translate\(120px, 130px\)/)
  await page.mouse.up()
  await page.keyboard.press('ArrowRight')
  assert.match(await position.textContent(), /^2 \/ 2.*議題/)
  assert.ok(await page.locator('#presentationNext').isDisabled())
  assert.ok(!(await laser.isVisible()))
  await page.keyboard.press('ArrowRight')
  assert.match(await position.textContent(), /^2 \/ 2/)
  await page.keyboard.press('ArrowLeft')
  assert.match(await position.textContent(), /^1 \/ 2.*参考資料/)
  await page.mouse.click(rect.x + 70, rect.y + 95)
  assert.ok(await laser.isVisible())
  await laser.waitFor({ state:'hidden' })

  for (const key of ['r','Delete','Control+z','Control+s','Control+p']) await page.keyboard.press(key)
  await stage.evaluate(el => {
    const data = new DataTransfer()
    data.items.add(new File(['synthetic'],'shape.png',{type:'image/png'}))
    el.dispatchEvent(new ClipboardEvent('cut',{clipboardData:data,bubbles:true,cancelable:true}))
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}))
    el.dispatchEvent(new DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}))
  })
  assert.ok(await stage.isVisible())
  assert.ok(!(await page.locator('#outputDialog').isVisible()))
  assert.deepEqual(await editingState(), original)
  assert.deepEqual(await exportBytes(), beforeSave)
  await page.keyboard.press('Escape')
  await stage.waitFor({state:'hidden'})
  assert.deepEqual(await editingState(), original)
  assert.ok(await entry.evaluate(el => el === document.activeElement))

  await entry.click()
  assert.equal(await setup.locator('li').first().getByRole('checkbox').getAttribute('type'), 'checkbox')
  assert.match(await setup.locator('li').first().textContent(), /参考資料/)
  assert.ok(!(await setup.getByRole('checkbox', {name:'投影しないエリア'}).isChecked()))
  await page.locator('#presentationCancel').click()
  await page.locator('#menu').click()
  await page.locator('#fullscreen').click()
  await page.waitForFunction(() => !!document.fullscreenElement)
  await entry.click()
  await page.locator('#presentationStart').click()
  await stage.waitFor()
  await page.evaluate(() => document.exitFullscreen())
  await stage.waitFor({state:'hidden'})
  assert.deepEqual(await editingState(), original)
  await page.locator('#boardTextInput').fill('通常表示で続ける')
  await page.locator('#draw').click()
  assert.equal(await page.evaluate(() => board.get(card.id).text), '通常表示で続ける')

  await page.evaluate(() => {
    commitScene({update:[{...board.get(notes.id),text:'長いエリアの見出し'.repeat(60)}],preserve:true})
    syncBoard()
  })
  await page.setViewportSize({width:360,height:560})
  try {
    await entry.click()
    await page.locator('#presentationStart').click()
    await page.waitForFunction(() => presentationFrame === null)
    const projected = await surface.boundingBox()
    const screen = await stage.boundingBox()
    assert.equal(projected.x, screen.x)
    assert.equal(projected.width, screen.width)
    assert.ok(projected.height > 400)
    await page.locator('#presentationEnd').click()
    await stage.waitFor({state:'hidden'})
  } finally {
    await page.setViewportSize(viewport)
  }
}

async function outputAcceptance(page, channel) {
  const boardCanvas = page.locator('main > canvas')
  const dialog = page.locator('#outputDialog')
  const scope = page.locator('#outputScope')
  const preview = page.locator('#outputPreview')
  const save = page.locator('#confirmOutput')
  const settle = () => page.waitForFunction(() => outputFrame === null)
  const dimensions = page.locator('#outputDimensions')
  const select = async value => {
    await scope.selectOption(value)
    await settle()
  }
  const open = async id => {
    await page.locator('#export').click()
    await page.locator(id).click()
    await dialog.waitFor()
    await settle()
  }
  const download = async () => {
    const [file] = await Promise.all([page.waitForEvent('download'), save.click()])
    return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) }
  }
  const dragRange = async () => {
    await page.locator('#pickOutputRegion').click()
    const rect = await boardCanvas.boundingBox()
    await page.mouse.move(rect.x + 40, rect.y + 50)
    await page.mouse.down()
    await page.mouse.move(rect.x + 160, rect.y + 140, {steps: 4})
    await page.mouse.up()
    await dialog.waitFor()
    await settle()
  }
  const pngSize = bytes => {
    assert.deepEqual([...bytes.subarray(0, 8)], [137,80,78,71,13,10,26,10])
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  }
  await page.evaluate(async () => {
    const start = board.get(home.id)
    const end = board.get(notes.id)
    const child = board.create('area', {z:3,x:-245,y:-128,w:90,h:64,text:'子エリア',parentAreaId:start.id})
    const surface = document.createElement('canvas')
    surface.width = surface.height = 16
    const paint = surface.getContext('2d')
    paint.fillStyle = '#712db3'
    paint.fillRect(0,0,16,16)
    const asset = await new Promise(resolve => surface.toBlob(resolve,'image/png'))
    imageBitmaps.set(asset, await decodeImage(asset))
    const image = board.create('image', {z:4,x:-228,y:-95,w:22,h:15,asset,areaId:child.id})
    commitScene({ update: [
      {...start, fill:'#f7b9b9', transparency:0},
      {...end, fill:'#b9f7ca', transparency:0},
      {...board.get(card.id), text:'縮小しても出力する文字'}
    ], add:[child,image], preserve:true })
    byId('background').value = '#dfecfb'
    syncBoard()
  })
  await boardCanvas.click()
  const revision = await page.evaluate(() => board.revision)
  await open('#openPngOutput')
  assert.equal(await scope.inputValue(), 'board')
  assert.ok(await preview.isVisible())
  assert.ok(await page.evaluate(() => outputJobs()[0].rect.w > 2000))
  await select('view')
  assert.equal(await page.evaluate(() => outputJobs()[0].rect.w), (await boardCanvas.boundingBox()).width)
  await select('selected')
  assert.equal(await page.evaluate(() => outputJobs()[0].records[0].id), await page.evaluate(() => card.id))
  assert.match(await dimensions.textContent(), /^360 × 108 px/)
  await select('area')
  assert.match(await dimensions.textContent(), /^520 × 300 px/)
  assert.deepEqual(await page.evaluate(() => outputJobs()[0].records.map(item => item.type)), ['area','card','area','image'])
  assert.deepEqual(await preview.evaluate(el => {
    const scale = el.width / 520
    return [...el.getContext('2d').getImageData(Math.round(43 * scale),Math.round(62 * scale),1,1).data]
  }), [113,45,179,255])
  for (const scale of [2,3,4,1]) {
    await page.selectOption('#outputScale', String(scale))
    await settle()
    assert.match(await dimensions.textContent(), new RegExp('^' + 520 * scale + ' × ' + 300 * scale + ' px'))
  }
  const pixels = async () => createHash('sha256').update(await preview.evaluate(el => el.toDataURL())).digest('hex')
  const original = await pixels()
  for (const option of ['#outputBorders','#outputHeadings']) {
    await page.uncheck(option)
    await settle()
    assert.notEqual(await pixels(), original, option)
    await page.check(option)
    await settle()
    assert.equal(await pixels(), original)
  }
  await select('view')
  const withoutGuide = await pixels()
  await page.selectOption('#outputGuide','grid')
  await settle()
  const grid = await pixels()
  assert.notEqual(grid, withoutGuide, 'grid')
  await page.selectOption('#outputGuide','dots')
  await settle()
  assert.notEqual(await pixels(), grid, 'dots')
  await page.selectOption('#outputGuide','none')
  await select('selected')
  await page.fill('#outputWidth','25000')
  await settle()
  assert.ok(await save.isDisabled())
  assert.match(await page.locator('#outputFeedback').textContent(), /上限.*縮小/)
  await page.locator('#reduceOutput').click()
  await settle()
  assert.ok(await save.isEnabled())
  await page.fill('#outputWidth','320')
  await page.fill('#outputHeight','180')
  await page.fill('#outputMargin','12')
  await settle()
  const previewCorner = () => preview.evaluate(el => [...el.getContext('2d').getImageData(0,0,1,1).data])
  assert.deepEqual(await previewCorner(), [223,236,251,255])
  await page.selectOption('#outputBackground','white')
  await settle()
  assert.deepEqual(await previewCorner(), [255,255,255,255])
  await page.selectOption('#outputBackground','transparent')
  await settle()
  const transparent = await download()
  assert.deepEqual(pngSize(transparent.bytes), [320,180])
  assert.equal(await page.evaluate(async bytes => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(bytes)], {type:'image/png'}))
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    return context.getImageData(0,0,1,1).data[3]
  }, [...transparent.bytes]), 0)
  await page.fill('#outputWidth','')
  await page.fill('#outputHeight','')
  await page.fill('#outputMargin','0')
  await select('region')
  assert.ok(await save.isDisabled())
  await dragRange()
  assert.match(await dimensions.textContent(), /^120 × 90 px/)
  await select('batch')
  await dialog.getByRole('checkbox', {name:'参考資料',exact:true}).check()
  await settle()
  const zip = await download()
  assert.match(zip.name, /\.zip$/)
  const entries = []
  let offset = 0
  while (zip.bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(zip.bytes.readUInt16LE(offset + 6), 0x800)
    const length = zip.bytes.readUInt32LE(offset + 18)
    const nameLength = zip.bytes.readUInt16LE(offset + 26)
    const start = offset + 30 + nameLength
    entries.push([zip.bytes.toString('utf8',offset + 30,start),pngSize(zip.bytes.subarray(start,start+length))])
    offset = start + length
  }
  assert.deepEqual(entries, [['001-議題.png',[520,300]],['002-参考資料.png',[600,400]]])
  await page.locator('#closeOutput').click()

  await page.evaluate(() => {
    camera.view = {...camera.view, zoom:.05}
    refresh()
  })
  await open('#openPngOutput')
  await select('view')
  assert.equal(await page.evaluate(() => {
    const surface = document.createElement('canvas')
    const context = surface.getContext('2d')
    const painted = []
    context.fillText = text => painted.push(text)
    const job = outputJobs()[0]
    paint(context, paintOrder(job.records), {...camera.view}, width, height, { moving:true, output:true })
    return painted.includes('縮小しても出力する文字')
  }), true)
  await page.locator('#closeOutput').click()
  await page.locator('#reset').click()
  await page.evaluate(() => {
    window.printCalls = 0
    window.print = () => { window.printCalls++ }
  })
  await page.keyboard.press('Control+p')
  await dialog.waitFor()
  await settle()
  assert.match(await page.locator('#outputHeading').textContent(), /印刷・PDF/)
  assert.equal(await scope.locator('option:not([hidden])').count(), 5)
  for (const value of ['board','view','selected']) {
    await select(value)
    assert.ok(await save.isEnabled())
  }
  await select('region')
  await dragRange()
  assert.ok(await save.isEnabled())
  await page.locator('#closeOutput').click()
  await open('#openPrintOutput')
  await select('area')
  await dialog.getByRole('checkbox', {name:'参考資料',exact:true}).check()
  await dialog.getByRole('button', {name:'参考資料を上へ'}).click()
  await settle()
  assert.match(await dimensions.textContent(), /2 ページ/)
  for (const landscape of [false,true]) {
    await save.click()
    assert.deepEqual(await page.locator('#printPages canvas').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('aria-label'))), ['参考資料','議題'])
    const path = process.env.OFFBOARD_OUTPUT_PROOFS ?
      join(process.env.OFFBOARD_OUTPUT_PROOFS, channel + (landscape ? '-landscape' : '') + '.pdf') : undefined
    const pdf = await page.pdf({ path, format:'A4', landscape, margin:{top:'12mm',right:'10mm',bottom:'12mm',left:'10mm'} })
    assert.equal((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length, 2)
  }
  assert.equal(await page.evaluate(() => window.printCalls), 2)
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  assert.equal(await page.locator('#printPages canvas').count(), 0)
  assert.equal(await page.evaluate(() => board.revision), revision)
  await page.locator('#closeOutput').click()
}

async function textEditingTransitionsTest(page) {
  const canvas = page.locator('main > canvas')
  const text = page.locator('#boardTextInput')
  const inline = page.locator('#inlineEditor')
  const operations = page.locator('#editing')
  const saved = () => page.evaluate(() => board.get(card.id).text)
  const range = () => text.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection])
  const leaveSelection = async () => {
    await canvas.click({ position: { x: 4, y: 4 } })
    await page.waitForFunction(() => !selected.size && frame === null)
  }

  for (const value of ['変更前', '変更後']) {
    await text.fill(value)
    await text.press('Enter')
  }
  await canvas.dblclick()
  await page.locator('#showTextFormatting').click()
  await page.locator('#undo').click()
  assert.equal(await text.inputValue(), '変更前')
  await page.locator('#redo').click()
  assert.equal(await text.inputValue(), '変更後')
  await page.locator('#undo').click()
  await text.press('End')
  await text.press('X')
  await page.locator('#draw').click()
  assert.equal(await saved(), '変更前X')

  await canvas.dblclick()
  await inline.waitFor()
  await leaveSelection()
  await inline.waitFor({ state: 'hidden' })
  await operations.waitFor()

  await canvas.dblclick()
  await text.fill('変更中の草稿')
  await text.evaluate(el => el.setSelectionRange(1, 3, 'backward'))
  await leaveSelection()
  assert.ok(await inline.isVisible())
  assert.equal(await text.inputValue(), '変更中の草稿')
  assert.deepEqual(await range(), [1, 3, 'backward'])
  assert.ok(await canvas.evaluate(el => el === document.activeElement))
  await page.keyboard.press('Escape')
  await inline.waitFor({ state: 'hidden' })
  await operations.waitFor()
  assert.equal(await saved(), '変更前X')
}

async function directEditingTest(page) {
  const canvas = page.locator('main > canvas')
  const inline = page.locator('#inlineEditor')
  const text = page.locator('#boardTextInput')
  const panel = page.locator('#properties')
  const menu = page.locator('#context')
  const other = await page.evaluate(() => {
    const item = board.create('text', { z: 3, x: 200, y: -130, w: 150, h: 64, text: '別の文字' })
    commitScene({add:[item]})
    syncBoard()
    return item.id
  })
  const point = (x, y) => canvas.evaluate((el, {x,y}) => {
    const {left, top} = el.getBoundingClientRect()
    const view = camera.view
    return {x:left+width/2+(x-view.x)*view.zoom,y:top+height/2+(y-view.y)*view.zoom}
  }, {x,y})
  const saved = () => page.evaluate(() => board.get(card.id).text)
  const state = () => page.evaluate(() => ({
    view:camera.view, views:camera.past.length, revision:board.revision,
    selection:[...selected], tool, pinned
  }))
  const doubleClick = async (x, y) => {
    const p = await point(x,y)
    await page.mouse.dblclick(p.x,p.y)
  }

  await page.locator('#closePanel').click()
  await doubleClick(0,0)
  assert.ok(await inline.isVisible() && !(await panel.isVisible()))
  assert.ok(await text.evaluate(el => el === document.activeElement && !!el.closest('#inlineEditor')))
  await text.fill('編集中')
  await page.locator('#plus').click()
  await page.waitForFunction(() => camera.view.zoom > 1 && frame === null)
  const surface = await canvas.boundingBox()
  const editor = await inline.boundingBox()
  assert.ok(editor.x >= surface.x && editor.x + editor.width <= surface.x + surface.width)
  assert.ok(editor.y >= surface.y && editor.y + editor.height <= surface.y + surface.height)
  await doubleClick(275,-98)
  assert.equal(await text.inputValue(), '編集中')
  assert.notEqual(await text.getAttribute('data-id'), other)
  await text.press('Escape')
  assert.ok(!(await inline.isVisible()) && !(await panel.isVisible()))
  assert.equal(await saved(), '')

  await page.locator('#reset').click()
  await doubleClick(0,0)
  await text.fill('直接編集')
  await text.press('Shift+Enter')
  await page.keyboard.insertText('2行目')
  await text.press('Enter')
  assert.equal(await saved(), '直接編集\n2行目')
  assert.ok(!(await inline.isVisible()) && !(await panel.isVisible()))
  await page.locator('#undo').click()
  assert.equal(await saved(), '')
  await page.locator('#redo').click()
  assert.equal(await saved(), '直接編集\n2行目')

  const selected = await point(0,0)
  const beforeClick = await state()
  await page.mouse.move(selected.x,selected.y)
  await page.mouse.down({button:'right'})
  await page.mouse.move(selected.x+2,selected.y+1)
  await page.mouse.up({button:'right'})
  await menu.waitFor()
  assert.deepEqual(await state(), beforeClick)
  await page.keyboard.press('Escape')

  const pan = async () => {
    await page.mouse.move(surface.x+30,surface.y+40)
    await page.mouse.down({button:'right'})
    await page.mouse.move(surface.x+100,surface.y+75,{steps:6})
    await page.mouse.up({button:'right'})
  }
  await pan()
  const afterPan = await state()
  assert.deepEqual(afterPan, {...beforeClick, view:{x:-70,y:-35,zoom:1}, views:beforeClick.views+1})
  assert.ok(!(await menu.isVisible()))
  await page.locator('#back').click()
  assert.deepEqual((await state()).view, beforeClick.view)

  await page.locator('[data-key=P]').click()
  await page.locator('#pin').click()
  const beforePen = await state()
  await pan()
  assert.deepEqual(await state(), {...beforePen, view:{x:-70,y:-35,zoom:1}, views:beforePen.views+1})
  assert.ok(!(await menu.isVisible()))
  await page.mouse.move(surface.x+80,surface.y+80)
  await page.mouse.down()
  await page.mouse.move(surface.x+140,surface.y+140,{steps:8})
  await page.mouse.up()
  assert.ok(await page.evaluate(() => items.at(-1).kind === 'P'))

  const beforeCancel = await state()
  await page.mouse.move(surface.x+30,surface.y+40)
  await page.mouse.down({button:'right'})
  await page.mouse.move(surface.x+100,surface.y+75)
  await page.keyboard.press('Escape')
  await page.mouse.up({button:'right'})
  assert.deepEqual(await state(), beforeCancel)
  assert.ok(!(await menu.isVisible()))

  const viewport = page.viewportSize()
  try {
    await page.setViewportSize({width:390,height:740})
    await reloadSample(page)
    await panel.waitFor({state:'hidden'})
    await doubleClick(0,0)
    assert.ok(await inline.isVisible() && !(await panel.isVisible()))
    const narrowSurface = await canvas.boundingBox()
    const narrowEditor = await inline.boundingBox()
    assert.ok(narrowEditor.x >= narrowSurface.x && narrowEditor.x + narrowEditor.width <= narrowSurface.x + narrowSurface.width)
    await text.fill('書式へ移す草稿')
    await page.locator('#showTextFormatting').click()
    assert.ok(!(await inline.isVisible()) && await panel.isVisible())
    assert.equal(await text.inputValue(), '書式へ移す草稿')
    await page.locator('#rich-bold').check()
    await page.locator('#draw').click()
    assert.equal(await saved(), '書式へ移す草稿')
    assert.ok(await page.evaluate(() => board.get(card.id).rich.base.bold))
  } finally {
    await page.setViewportSize(viewport)
  }
}

async function inlineTextAcceptance(page, context) {
  const canvas = page.locator('main > canvas')
  const editor = page.locator('#inlineEditor')
  const input = page.locator('#boardTextInput')
  const panel = page.locator('#properties')
  const entries = await page.evaluate(() => {
    const base = {...initialStyle,size:20,color:'#172554'}
    const bold = {...base,bold:true,color:'#b91c1c',underline:true}
    const rich = {base,box:{align:'right',vertical:'bottom',padding:12},runs:[
      {start:0,end:2,style:base},{start:2,end:4,style:bold},{start:4,end:9,style:base}
    ]}
    const text = 'あいうえおかきくけ'
    const memo = {...board.get(card.id),w:140,x:-170,y:-90,text,rich}
    const make = (type, fields) => board.create(type,{w:155,h:88,text,rich,...fields})
    const added = [
      make('sticky',{z:3,x:45,y:-115,paper:'#fff2ad'}),
      make('text',{z:4,x:45,y:18}),
      make('drawing',{z:5,kind:'R',format:defaults,x:-170,y:26,angle:18}),
      make('drawing',{z:6,kind:'L',format:defaults,x:-110,y:155,w:220,h:0,angle:-13,
        points:[{x:-110,y:155},{x:110,y:155}]})
    ]
    commitScene({update:[memo],add:added})
    syncBoard()
    return [memo,...added].map(i=>i.id)
  })
  const saved = id => page.evaluate(id => board.get(id).text,id)
  const point = (id, row, index) => canvas.evaluate((el,{id,row,index}) => {
    const item = board.get(id)
    const line = textLayout(ctx,item,expandText(item)).lines[row]
    const p = screenTextPoint(item,line.x+line.stops[index].x,line.y+line.h/2)
    const rect = el.getBoundingClientRect()
    return {x:rect.left+p.x,y:rect.top+p.y}
  },{id,row,index})
  const open = async (id,row=0,index=2) => {
    const p = await point(id,row,index)
    await page.mouse.dblclick(p.x,p.y)
  }
  const range = () => input.evaluate(el=>[el.selectionStart,el.selectionEnd])
  const original = 'あいうえおかきくけ'
  const [cardId,stickyId,textId] = entries
  await page.locator('#closePanel').click()
  await open(cardId)
  await editor.waitFor()
  assert.deepEqual(await range(),[2,2])
  const first = await point(cardId,0,2), last = await point(cardId,0,4)
  await page.mouse.move(first.x,first.y)
  await page.mouse.down()
  await page.mouse.move(last.x,last.y,{steps:5})
  await page.mouse.up()
  assert.deepEqual(await range(),[2,4])
  await page.keyboard.insertText('漢字')
  assert.equal(await input.inputValue(),'あい漢字おかきくけ')
  assert.equal(await saved(cardId),original)
  await input.press('Control+z')
  assert.equal(await input.inputValue(),original)
  assert.deepEqual(await range(),[2,4])
  await input.press('Control+y')
  assert.equal(await input.inputValue(),'あい漢字おかきくけ')
  await input.press('End')
  await input.press('ArrowDown')
  assert.deepEqual(await range(),[9,9])
  await open(stickyId)
  assert.equal(await input.getAttribute('data-id'),cardId)
  assert.equal(await input.inputValue(),'あい漢字おかきくけ')
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(id=>board.get(id).rich.runs.map(({start,end,style})=>[start,end,!!style.bold]),cardId),
    [[0,2,false],[2,4,true],[4,9,false]])
  await page.locator('#undo').click()
  assert.equal(await saved(cardId),original)
  await page.locator('#redo').click()
  assert.equal(await saved(cardId),'あい漢字おかきくけ')

  await page.evaluate(id=>{
    commitScene({update:[{...board.get(id),lock:'position'}]})
    syncBoard()
  },stickyId)
  await open(stickyId)
  await input.press('Control+End')
  const ime = await context.newCDPSession(page)
  try {
    await ime.send('Input.imeSetComposition',{text:'にほん',selectionStart:3,selectionEnd:3})
    assert.equal(await input.inputValue(),original+'にほん')
    // 変換時のEnter/Escは草稿の反映・破棄を起こさない。
    for(const key of ['Enter','Escape']) await input.dispatchEvent('keydown',{key,isComposing:true})
    assert.equal(await saved(stickyId),original)
    await ime.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0})
    assert.equal(await input.inputValue(),original)
    assert.equal(await page.evaluate(()=>draftEdited),false)
    await ime.send('Input.imeSetComposition',{text:'にほん',selectionStart:3,selectionEnd:3})
    await ime.send('Input.insertText',{text:'日本'})
    assert.equal(await input.inputValue(),original+'日本')
    await input.press('Control+z')
    assert.equal(await input.inputValue(),original)
    await input.press('Control+y')
    await input.press('Shift+Enter')
    await page.keyboard.insertText('追記')
    await input.press('Enter')
    assert.equal(await saved(stickyId),original+'日本\n追記')
    assert.equal(await page.evaluate(id=>board.get(id).h,stickyId),88)
  } finally {
    await ime.detach()
  }

  await open(textId)
  await input.press('Shift+ArrowRight')
  await page.locator('#showTextFormatting').click()
  assert.ok(await panel.isVisible())
  assert.deepEqual(await range(),[2,3])
  await page.locator('#rich-italic').check()
  assert.equal(await page.evaluate(() => prepareInlineText(items).layout.lines[0].glyphs.some(g=>g.s.italic)),true)
  await page.locator('#draw').click()
  await page.locator('#closePanel').click()
  await page.evaluate(id=>{
    commitScene({update:[{...board.get(id),lock:'full'}]})
    syncBoard()
  },textId)
  await open(textId)
  assert.ok(!(await editor.isVisible()))

  for(const id of entries.slice(3)) {
    await open(id)
    assert.equal(await input.getAttribute('data-id'),id)
    assert.deepEqual(await range(),[2,2])
    await input.press('Shift+Enter')
    assert.equal(await input.inputValue(),'あい\nうえおかきくけ')
    await input.press('Escape')
    assert.equal(await saved(id),original)
  }

  const legacy = await page.evaluate(()=>{
    const item=board.create('card',{z:7,x:-45,y:-192,w:120,h:55,text:'旧カード',ink:'#166534'})
    commitScene({add:[item]})
    syncBoard()
    const p=screenTextPoint(item,item.x+item.w/2,item.y+item.h/2), rect=canvas.getBoundingClientRect()
    return {id:item.id,x:p.x+rect.left,y:p.y+rect.top}
  })
  await page.mouse.dblclick(legacy.x,legacy.y)
  await input.press('End')
  await page.keyboard.insertText('追記')
  await input.press('Enter')
  assert.equal(await saved(legacy.id),'旧カード追記')
  assert.deepEqual(await page.evaluate(id=>[board.get(id).ink,board.get(id).rich],legacy.id),['#166534',undefined])

  const viewport = page.viewportSize()
  try {
    await page.setViewportSize({width:390,height:740})
    await page.waitForFunction(()=>narrow.matches && width===canvas.getBoundingClientRect().width)
    await page.evaluate(id=>{
      const item=board.get(id), line=textLayout(ctx,item,expandText(item)).lines[0]
      camera.view={x:line.x+line.stops[0].x+width/4-7,y:line.y+height/4-11,zoom:2}
      refresh()
    },cardId)
    await page.waitForFunction(()=>frame===null)
    await open(cardId,0,0)
    await editor.waitFor()
    await input.press('End')
    await page.waitForFunction(()=>frame===null)
    assert.ok(!(await panel.isVisible()))
    const surface=await canvas.boundingBox()
    for(const target of [input,editor.locator('.text-actions')]) {
      const rect=await target.boundingBox()
      assert.ok(rect.x>=surface.x && rect.x+rect.width<=surface.x+surface.width+.5)
      assert.ok(rect.y>=surface.y && rect.y+rect.height<=surface.y+surface.height+.5)
    }
    const anchor=await page.evaluate(()=>{
      const {item,row,stop}=inlineText
      return screenTextPoint(item,row.x+stop.x,row.y+row.h/2)
    })
    assert.ok(anchor.x>0 && anchor.x<surface.width && anchor.y>0 && anchor.y<surface.height)
  } finally {
    await page.setViewportSize(viewport)
  }
}

async function canvasToolbarAcceptance(page) {
  const viewport = page.viewportSize()
  const panel = page.locator('#properties')
  const canvas = page.locator('main > canvas')
  const floating = page.locator('#floating')
  const toolbar = page.locator('#inlineToolbar')
  const tooltip = page.locator('#canvasTooltip')
  const palette = page.locator('#colorPalette')
  const text = page.locator('#boardTextInput')
  const bold = page.locator('#inlineBold')
  const size = page.locator('#inlineSize')
  const ink = page.locator('#canvasInk')
  const duplicate = page.locator('#canvasDuplicate')
  const sizeOf = async locator => {
    await locator.waitFor()
    return locator.boundingBox()
  }
  const inside = (a,b) => a.x >= b.x && a.y >= b.y && a.x+a.width <= b.x+b.width && a.y+a.height <= b.y+b.height
  const overlaps = (a,b) => a.x < b.x+b.width && a.x+a.width > b.x && a.y < b.y+b.height && a.y+a.height > b.y
  const range = () => text.evaluate(el=>[el.selectionStart,el.selectionEnd,el.selectionDirection])
  const styles = () => page.evaluate(() => marks.map(s=>[s.color,!!s.bold,s.size]))
  const setup = async (edge, lock) => {
    await page.waitForFunction(() => {
      const rect = canvas.getBoundingClientRect()
      return rect.width === width && rect.height === height && frame === null
    })
    return page.evaluate(({edge,lock}) => {
      const base = {...initialStyle}
      const x = width/2-130, y = edge === 'top' ? 4-height/2 : height/2-112
      const memo = {...board.get(card.id),x,y,w:180,lock,text:'あいうえおか',
        rich:{base,box:initialBox,runs:[]}}
      commitScene({update:[memo]})
      syncBoard()
      const rect = canvas.getBoundingClientRect()
      return {x:rect.left+width/2+x+50,y:rect.top+height/2+y+54}
    },{edge,lock})
  }
  try {
    await page.locator('#closePanel').click()
    const point = await setup('bottom','position')
    await page.mouse.click(point.x,point.y)
    await floating.waitFor()
    await canvas.press('Alt+F10')
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'selection')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(()=>document.activeElement.id),'canvasInk')
    await tooltip.filter({hasText:'選択対象の文字色'}).waitFor()
    await duplicate.hover()
    await tooltip.filter({hasText:/^複製$/}).waitFor()
    assert.equal(await page.evaluate(()=>document.activeElement.id),'canvasInk')
    await page.keyboard.press('Tab')
    assert.equal(await page.evaluate(()=>document.activeElement.id),'canvasDuplicate')
    await page.keyboard.press('Shift+Tab')
    await tooltip.filter({hasText:'選択対象の文字色'}).waitFor()
    await page.keyboard.press('Enter')
    await palette.waitFor()
    assert.match(await page.locator('#colorScope').textContent(), /文字全体/)
    await palette.getByRole('button',{name:'#2563eb',exact:true}).click()
    assert.equal(await page.evaluate(()=>board.get(card.id).rich.base.color),'#2563eb')
    await page.locator('#undo').click()
    await duplicate.hover()
    await tooltip.filter({hasText:'複製'}).waitFor()
    const count = await page.evaluate(()=>items.length)
    await duplicate.click()
    assert.equal(await page.evaluate(()=>items.length),count+1)
    await page.locator('#undo').click()
    assert.equal(await page.evaluate(()=>items.length),count)

    const area = await page.evaluate(() => {
      const item = items.find(isArea)
      selectItems([item])
      refresh()
      return item.id
    })
    await floating.waitFor()
    await ink.waitFor()
    assert.equal(await page.evaluate(()=>selected.values().next().value),area)
    assert.ok(!(await duplicate.isVisible()))

    const ids = await page.evaluate(() => {
      const shape = board.create('drawing',{kind:'R',format:defaults,z:3,x:-140,y:-80,w:60,h:50})
      const line = board.create('drawing',{kind:'L',format:defaults,z:4,x:-50,y:-30,w:90,h:0,
        points:[{x:-50,y:-30},{x:40,y:-30}]})
      commitScene({add:[shape,line]})
      selectItems([shape,line])
      syncBoard()
      return [shape.id,line.id]
    })
    await page.locator('#canvasFill').click()
    await palette.getByRole('button',{name:'#059669',exact:true}).click()
    assert.deepEqual(await page.evaluate(ids=>ids.map(id=>board.get(id).format.fill),ids),
      ['#059669',await page.evaluate(()=>defaults.fill)])
    assert.ok(await page.locator('#canvasStroke').isVisible() && !(await ink.isVisible()))
    assert.ok(!(await floating.locator('[data-action=edit]').isVisible()))

    for (const edge of ['top','bottom']) {
      await page.setViewportSize({width:390,height:480})
      const point = await setup(edge,edge === 'top' ? null : 'position')
      await page.mouse.click(point.x,point.y)
      const handle = await canvas.evaluate(el => {
        const p = handle(board.get(card.id))
        const rect = el.getBoundingClientRect()
        return {x:rect.left+width/2+p.x-9,y:rect.top+height/2+p.y-9,width:18,height:18}
      })
      assert.ok(!overlaps(await sizeOf(floating),handle))
      await page.mouse.dblclick(point.x,point.y)
      await toolbar.waitFor()
      await text.press('Control+End')
      await text.press('ArrowLeft')
      await text.press('Shift+ArrowLeft')
      await text.press('Shift+ArrowLeft')
      assert.deepEqual(await range(),[3,5,'backward'])
      const before = await styles()
      const beforePixels = await canvas.evaluate(el=>el.toDataURL())
      assert.ok(inside(await sizeOf(toolbar),await sizeOf(canvas)))
      const caret = await page.evaluate(() => {
        const {item,row,stop} = inlineText
        const p = screenTextPoint(item,row.x+stop.x,row.y)
        const rect = canvas.getBoundingClientRect()
        return {x:rect.left+p.x-2,y:rect.top+p.y,width:4,height:row.h*camera.view.zoom}
      })
      assert.ok(!overlaps(await sizeOf(toolbar),caret))
      assert.ok(!overlaps(await sizeOf(toolbar),handle))

      await page.keyboard.press('Tab')
      await tooltip.filter({hasText:/^文字色$/}).waitFor()
      await page.keyboard.press('Enter')
      await palette.waitFor()
      assert.ok(inside(await sizeOf(palette),{x:0,y:0,width:390,height:480}))
      assert.ok(!overlaps(await sizeOf(palette),caret))
      assert.deepEqual(await range(),[3,5,'backward'])
      assert.match(await page.locator('#colorScope').textContent(),/選択した文字/)
      for (let i=0; i<10 && await page.evaluate(()=>document.activeElement.getAttribute('aria-label')) !== '#2563eb'; i++)
        await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(()=>document.activeElement.getAttribute('aria-label')),'#2563eb')
      await page.keyboard.press('Enter')
      await palette.waitFor({state:'hidden'})
      await page.keyboard.press('Tab')
      await tooltip.filter({hasText:/^太字$/}).waitFor()
      await page.keyboard.press('Space')
      assert.equal(await bold.getAttribute('aria-pressed'),'true')
      await page.keyboard.press('Tab')
      await tooltip.filter({hasText:/^文字サイズ$/}).waitFor()
      await size.fill('30')
      await page.keyboard.press('Enter')
      const after = before.map((s,i)=>i>=3 && i<5 ? ['#2563eb',true,30] : s)
      assert.deepEqual(await styles(),after)
      assert.deepEqual(await range(),[3,5,'backward'])
      assert.ok(!(await panel.isVisible()))
      await page.waitForFunction(()=>frame===null && inlineText?.layout.lines.some(line=>line.glyphs.some(g=>g.s.size===30)))
      assert.notEqual(await canvas.evaluate(el=>el.toDataURL()),beforePixels)
      await page.keyboard.press('Control+z')
      assert.equal((await styles())[3][2],18)
      await page.keyboard.press('Control+y')
      assert.deepEqual(await styles(),after)
      await page.keyboard.press('Escape')
      assert.ok(await text.evaluate(el=>document.activeElement===el))
      assert.deepEqual(await range(),[3,5,'backward'])
      await page.keyboard.press('Enter')
      assert.deepEqual(await page.evaluate(()=>expandText(board.get(card.id)).map(s=>[s.color,!!s.bold,s.size])),after)
      await page.locator('#undo').click()
      assert.deepEqual(await page.evaluate(()=>expandText(board.get(card.id)).map(s=>[s.color,!!s.bold,s.size])),before)
      await page.locator('#redo').click()
      assert.deepEqual(await page.evaluate(()=>expandText(board.get(card.id)).map(s=>[s.color,!!s.bold,s.size])),after)
    }

    for (const viewport of [{width:1200,height:800},{width:390,height:300}]) {
      await page.setViewportSize(viewport)
      if (viewport.width > 720) await page.locator('#closePanel').click()
      await panel.waitFor({state:'hidden'})
      for (const edge of ['left','right']) {
        await page.waitForFunction(() => {
          const rect = canvas.getBoundingClientRect()
          return rect.width === width && rect.height === height && frame === null
        })
        const point = await page.evaluate(edge => {
          camera.view = {x:0,y:0,zoom:1}
          const rect = canvas.getBoundingClientRect()
          const x = edge === 'left' ? 4-width/2 : width/2-184
          const y = -height/2 + (height-100)*.13
          const memo = {...board.get(card.id),x,y,w:180,h:100,lock:null,text:'abcdefghijklmno',
            rich:{base:initialStyle,box:initialBox,runs:[]}}
          commitScene({update:[memo]})
          syncBoard()
          return {x:rect.left+width/2+x+90,y:rect.top+height/2+y+50}
        },edge)
        await page.mouse.dblclick(point.x,point.y)
        await toolbar.waitFor()
        await page.keyboard.press('Control+End')
        await page.keyboard.press('Tab')
        await page.keyboard.press('Enter')
        await palette.waitFor()
        await page.waitForFunction(()=>frame===null)
        const {caret,rotation} = await page.evaluate(() => {
          const {item,row,stop} = inlineText
          const p = screenTextPoint(item,row.x+stop.x,row.y)
          const grip = handle(board.get(card.id))
          const rect = canvas.getBoundingClientRect()
          return {
            caret:{x:rect.left+p.x-2,y:rect.top+p.y,width:4,height:row.h},
            rotation:{x:rect.left+width/2+grip.x-9,y:rect.top+height/2+grip.y-9,width:18,height:18}
          }
        })
        const menu = await sizeOf(palette)
        assert.ok(inside(menu,{x:0,y:0,...viewport}), `${edge} ${viewport.width}: パレットが画面内に収まる`)
        assert.ok(!overlaps(menu,caret), `${edge} ${viewport.width}: キャレットを覆わない`)
        assert.ok(!overlaps(menu,rotation), `${edge} ${viewport.width}: 回転ハンドルを覆わない`)
        assert.ok(!overlaps(menu,await sizeOf(toolbar)))
        const swatch = palette.getByRole('group',{name:'基本色'}).getByRole('button',{name:'#dc2626',exact:true})
        for (let i=0; i<16 && !(await swatch.evaluate(el=>document.activeElement===el)); i++)
          await page.keyboard.press('Tab')
        assert.ok(await swatch.evaluate(el=>document.activeElement===el))
        await page.keyboard.press('Enter')
        assert.ok(await page.evaluate(()=>marks.every(style=>style.color==='#dc2626')))
        await page.locator('#cancelInlineText').click()
      }
    }
    await page.setViewportSize({width:390,height:480})
    const locked = await setup('bottom','full')
    await page.mouse.dblclick(locked.x,locked.y)
    assert.ok(!(await toolbar.isVisible()) && !(await ink.isVisible()))
    assert.ok(!(await floating.locator('[data-action=edit]').isVisible()))
    await canvas.press('Shift+F10')
    await page.locator('#context').waitFor()
    assert.ok(!(await page.locator('#context [data-action=edit]').isVisible()))
    await page.keyboard.press('Escape')
  } finally {
    await page.setViewportSize(viewport)
  }
}

async function inlineOverflowTest(page) {
  const input = page.locator('#boardTextInput')
  await page.locator('#closePanel').click()
  await page.locator('main > canvas').dblclick()
  const text = Array.from({length:80},(_,i)=>'行 '+i).join('\n')
  await input.fill(text)
  await input.press('Control+End')
  await page.waitForFunction(()=>frame===null && inlineText?.stop.offset===input.value.length)

  const result = await page.evaluate(()=>{
    const {item,row,stop} = inlineText
    const top = camera.view.y-height/2/camera.view.zoom
    const caret = screenTextPoint(item,row.x+stop.x,row.y+row.h/4)
    const density = Math.min(2,devicePixelRatio)
    const pixels = ctx.getImageData(Math.floor(caret.x*density)-1,Math.floor(caret.y*density),3,1).data
    return {
      cardOffscreen:item.y+item.h < top-2/camera.view.zoom,
      caretOnscreen:caret.x>0 && caret.x<width && caret.y>0 && caret.y<height,
      caretPainted:[pixels[0],pixels[4],pixels[8]].some(red=>red<100)
    }
  })
  assert.deepEqual(result,{cardOffscreen:true,caretOnscreen:true,caretPainted:true})
  await page.keyboard.insertText('追記')
  assert.equal(await input.inputValue(),text+'追記')
  await input.press('Escape')
}

async function inlineStickyGrowthTest(page) {
  const input = page.locator('#boardTextInput')
  await page.locator('#closePanel').click()
  await page.waitForFunction(()=>width===canvas.getBoundingClientRect().width)
  const openingPoint = await page.evaluate(()=>{
    const item = board.create('sticky',{z:3,x:-100,y:-100,w:200,h:90,paper:'#fff2ad',text:'付箋',
      rich:{base:initialStyle,box:{...initialBox,vertical:'top'},runs:[]}})
    commitScene({add:[item]})
    syncBoard()
    const {x,y} = screenTextPoint(item,0,-55), rect = canvas.getBoundingClientRect()
    return {x:x+rect.left,y:y+rect.top}
  })
  await page.mouse.dblclick(openingPoint.x,openingPoint.y)
  const draft = '最初の行\n2行目\n3行目\n4行目\n5行目\n6行目\n最後の行'
  await input.fill(draft)
  await page.waitForFunction(()=>frame===null && inlineText?.layout.lines.length===7)
  const target = await page.evaluate(()=>{
    const {item,layout} = inlineText
    const row = layout.lines.at(-1)
    const rect = canvas.getBoundingClientRect()
    const points = row.stops.slice(0,3).map(stop=>{
      const {x,y} = screenTextPoint(item,row.x+stop.x,row.y+row.h/2)
      return {x:x+rect.left,y:y+rect.top}
    })
    return {points,inGrownArea:row.y>item.y+board.get(item.id).h}
  })
  assert.ok(target.inGrownArea)
  const [start,inside,end] = target.points
  const offset = draft.lastIndexOf('最後')
  const range = () => input.evaluate(el=>[el.selectionStart,el.selectionEnd,document.activeElement===el])
  await page.mouse.click(inside.x,inside.y)
  assert.deepEqual(await range(),[offset+1,offset+1,true])
  await page.mouse.move(start.x,start.y)
  await page.mouse.down()
  await page.mouse.move(end.x,end.y,{steps:4})
  await page.mouse.up()
  assert.deepEqual(await range(),[offset,offset+2,true])
  await page.keyboard.insertText('追加')
  assert.equal(await input.inputValue(),draft.replace('最後','追加'))
  await input.press('Escape')
}

async function inlineKerningTest(page) {
  const input = page.locator('#boardTextInput')
  await page.locator('#closePanel').click()
  await page.waitForFunction(()=>width===canvas.getBoundingClientRect().width)
  const text = 'AV'.repeat(12)
  const {start,end} = await page.evaluate(text=>{
    const base = {...initialStyle,font:'Arial',size:32}
    const item = {...board.get(card.id),w:720,x:-360,text,rich:{
      base,box:initialBox,runs:[{start:0,end:text.length,style:base}]
    }}
    commitScene({update:[item]})
    syncBoard()
    const rect = canvas.getBoundingClientRect(), middle = centerOf(item)
    ctx.save()
    ctx.font = '32px Arial'
    const width = ctx.measureText(text).width
    const prefixWidth = ctx.measureText(text.slice(0,-2)).width
    ctx.restore()
    const point = advance=>{
      const {x,y} = screenTextPoint(item,middle.x-width/2+advance,middle.y)
      return {x:x+rect.left,y:y+rect.top}
    }
    return {start:point(prefixWidth),end:point(width)}
  },text)
  await page.mouse.dblclick(end.x,end.y)
  const range = () => input.evaluate(el=>[el.selectionStart,el.selectionEnd])
  assert.deepEqual(await range(),[text.length,text.length])
  await page.mouse.move(start.x,start.y)
  await page.mouse.down()
  await page.mouse.move(end.x,end.y,{steps:4})
  await page.mouse.up()
  assert.deepEqual(await range(),[text.length-2,text.length])
  await page.keyboard.insertText('XY')
  await input.press('Enter')
  assert.equal(await page.evaluate(()=>board.get(card.id).text),text.slice(0,-2)+'XY')
}

async function toolKeys(page) {
  const press = key => page.keyboard.press(key)
  const active = () => page.locator('#palette [data-key][aria-pressed=true]').getAttribute('data-key')
  const canvas = page.locator('main > canvas')
  const memo = page.getByLabel('カードの文字')
  for (const key of 'VHROLATSPEF') {
    await press(key.toLowerCase())
    assert.equal(await active(), key)
    // 後続の描画ツールが操作確定時に呼ぶ共通処理。
    await page.evaluate(() => completeTool())
    assert.equal(await active(), 'HPE'.includes(key) ? key : 'V')
  }
  await press('r')
  await page.click('#pin')
  await page.evaluate(() => { completeTool(); completeTool() })
  assert.equal(await active(), 'R')
  await press('Escape')
  assert.equal(await active(), 'V')
  assert.equal(await page.getAttribute('#pin', 'aria-pressed'), 'false')
  assert.equal(await page.evaluate(() => selected.size), 0)
  await canvas.dispatchEvent('compositionstart')
  await press('p')
  await canvas.dispatchEvent('compositionend')
  await canvas.dispatchEvent('keydown', { key: 'p', isComposing: true })
  assert.equal(await active(), 'V')
  await press('t')
  await canvas.click()
  await memo.pressSequentially('vhrolatspef')
  assert.equal(await memo.inputValue(), 'vhrolatspef')
  assert.equal(await active(), 'T')
  await memo.fill('入力中')
  await memo.press('Enter')
  assert.equal(await active(), 'V')
  await page.click('[data-key=T]')
  await page.click('#pin')
  await canvas.click()
  await memo.press('Enter')
  assert.equal(await active(), 'T')
  await canvas.click()
  await memo.fill('未確定')
  await memo.dispatchEvent('compositionstart')
  await memo.press('Escape')
  assert.equal(await active(), 'T')
  await memo.dispatchEvent('compositionend')
  await memo.press('Escape')
  assert.equal(await active(), 'V')
  assert.equal(await memo.inputValue(), '入力中')
  await press('h')
  const box = await canvas.boundingBox()
  await page.mouse.move(box.x + 20, box.y + 20)
  await page.mouse.down()
  await page.mouse.move(box.x + 70, box.y + 50)
  await page.mouse.up()
  assert.deepEqual(await page.evaluate(() => camera.view), { x: -50, y: -30, zoom: 1 })
  await press('Escape')
}

async function displayModes(page) {
  await page.click('#menu')
  await page.click('#fullscreen')
  await page.waitForFunction(() => !!document.fullscreenElement)
  await page.click('#focusMode')
  for (const selector of ['header', '#tools', '#properties', 'nav'])
    assert.equal(await page.isVisible(selector), false)
  await page.keyboard.press('p')
  assert.equal(await page.getAttribute('[data-key=P]', 'aria-pressed'), 'true')
  const canvas = page.locator('main > canvas')
  const box = await canvas.boundingBox()
  await page.mouse.move(1, 1)
  await page.waitForSelector('header')
  assert.deepEqual(await canvas.boundingBox(), box)
  await page.mouse.move(box.width / 2, box.height / 2)
  await page.waitForSelector('header', { state: 'hidden' })
  await page.keyboard.press('t')
  await canvas.click()
  const memo = page.getByLabel('カードの文字')
  await memo.press('Enter')
  await page.waitForSelector('header', { state: 'hidden' })
  assert.equal(await page.evaluate(() => document.activeElement === canvas), true)
  await page.keyboard.press('Escape')
  await page.waitForSelector('header')
  if (await page.evaluate(() => !!document.fullscreenElement)) {
    await page.click('#menu')
    await page.click('#fullscreen')
  }
  await page.waitForFunction(() => !document.fullscreenElement)
}

async function layout(page) {
  const box = selector => page.locator(selector).boundingBox()
  assert.equal((await box('header')).height, 56)
  assert.equal((await box('#rightToggle')).height, 32)
  assert.equal((await box('#rightToggle svg')).width, 16)
  assert.equal(await page.isVisible('#rightToggle span'), true)
  for (const width of [1151, 1024, 721, 720, 390, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await page.waitForFunction(w => innerWidth === w, width)
    await page.evaluate(() => new Promise(requestAnimationFrame))
    assert.equal(await page.isVisible('#rightToggle span'), width > 1150)
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width)
    assert.ok((await box('#export')).x + (await box('#export')).width <= width)
  }
  for (const [id, menu] of [['menu', 'options'], ['file', 'files'], ['export', 'outputs']]) {
    await page.click('#' + id)
    const rect = await box('#' + menu)
    assert.ok(rect.x >= 8 && rect.x + rect.width <= 312)
    await page.keyboard.press('Escape')
  }
}

async function eraser(page, channel) {
  await page.click('#closePanel')
  const canvas = page.locator('main > canvas')
  const {x,y} = await canvas.boundingBox()
  const move = (u,v) => page.mouse.move(x+u,y+v)
  async function inspect(name, expected) {
    await page.mouse.move(10,10)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const samples = await canvas.evaluate(el => [120,320,520].map(u =>
      Array.from(el.getContext('2d').getImageData(u,100,1,1).data).slice(0,3).join(',')))
    assert.deepEqual(samples, expected, name)
    if (process.env.OFFBOARD_SHOTS)
      await page.screenshot({path:join(process.env.OFFBOARD_SHOTS,channel+'-'+name+'.png')})
  }
  const blue = '37,99,235', white = '255,255,255'
  const full = [blue,blue,blue]
  await page.click('[data-key=P]')
  await move(80,100)
  await page.mouse.down()
  await move(560,100)
  await page.mouse.up()
  await page.keyboard.press('e')
  assert.match(await page.textContent('#activeTool'),/一筆消去/)
  await page.keyboard.press('e')
  await page.focus('[data-key=E]')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.equal(await page.inputValue('#erase'),'部分消去')
  await page.click('#rightToggle')
  await page.fill('#size','80')
  assert.match(await page.textContent('#activeTool'),/部分消去/)
  async function cross() {
    await move(320,50)
    await page.mouse.down()
    await move(320,150)
    await page.mouse.up()
  }
  await page.click('#closePanel')
  await inspect('before',full)
  await cross()
  await inspect('partial',[blue,white,blue])
  await page.click('#undo')
  await inspect('undo',full)
  await page.click('[data-family=E] [value=一筆消去]')
  assert.equal(await page.inputValue('#erase'),'一筆消去')
  await cross()
  await inspect('whole',[white,white,white])
  await page.click('#undo')
  await page.click('[data-key=V]')
  await page.mouse.click(x+120,y+100)
  await page.click('#rightToggle')
  await page.check('#lockPen')
  await page.click('[data-key=E]')
  await page.selectOption('#erase','部分消去')
  await page.click('#closePanel')
  await cross()
  assert.equal(await page.textContent('[data-family=E] [aria-pressed=true]'),'部分消去')
  await inspect('locked',full)

  await page.click('#undo') // 消去ロックを解除
  await page.keyboard.press('r')
  await move(450,70)
  await page.mouse.down()
  await move(550,130)
  await page.mouse.up()
  await page.keyboard.press('Escape')
  await page.keyboard.press('e')
  const front = '219,234,254'
  await inspect('overlap-before',[blue,blue,front])
  await cross()
  await inspect('overlap-partial',[blue,white,front])
  await page.click('#undo')
  await inspect('overlap-undo',[blue,blue,front])
  await page.click('#redo')
  await inspect('overlap-redo',[blue,white,front])
}

async function drawing(page) {
  const box = await page.locator('main > canvas').boundingBox()
  const move = (x,y) => page.mouse.move(box.x+x,box.y+y)
  async function draw(x,y,u,v,preview=false) {
    await move(x,y)
    await page.mouse.down()
    if (preview) await page.evaluate(() => render())
    await page.mouse.move(box.x+u,box.y+v,{steps:6})
    await page.mouse.up()
  }
  const pixels = () => page.evaluate(() => {
    render()
    return canvas.toDataURL()
  })
  const pens = () => page.evaluate(() => items.filter(i => i.kind === 'P'))
  const base = await pixels()
  const history = await page.evaluate(() => camera.past.length)
  for (const kind of ['R','O','A','L','round','triangle','diamond','both','bubble','poly','P']) {
    await page.selectOption('#kind',kind)
    await draw(50,60,240,135,kind==='A'||kind==='both')
    assert.equal(await page.evaluate(() => items.at(-1).kind),kind)
    assert.equal(await page.evaluate(() => tool),kind === 'P'?'P':'V')
    await page.keyboard.press('Escape')
    assert.ok(await pixels() !== base,kind)
    await page.click('#undo')
    assert.ok(await pixels() === base,kind)
  }
  await page.click('#redo')
  await move(50,60)
  await page.mouse.click(box.x+50,box.y+60)
  await page.check('#lockPen')
  await page.click('[data-key=P]')
  await draw(50,160,240,160)
  await draw(50,200,240,200)
  const before = await pens()
  assert.equal(before.length,3)
  assert.ok(before[0].locked)
  await page.keyboard.press('e')
  await move(140,145)
  const cold = await pixels()
  await move(140,160)
  assert.ok(await pixels() !== cold)
  await draw(140,40,140,220)
  assert.deepEqual(await pens(),before.slice(0,1))
  await page.click('#undo')
  assert.deepEqual(await pens(),before)
  await page.selectOption('#erase',{index:1})
  await page.fill('#size','40')
  await draw(140,40,140,220)
  const parts = await pens()
  assert.equal(parts.length,5)
  assert.deepEqual(parts[0],before[0])
  assert.ok(parts[1].w < 71)
  await page.click('#undo')
  assert.deepEqual(await pens(),before)
  assert.equal(await page.evaluate(() => camera.past.length),history)
  await page.keyboard.press('Escape')
  await page.keyboard.press('r')
  await draw(300,60,420,120)
  await applyHexColor(page, 'stroke', '123456')
  await page.selectOption('#dash','破線')
  await page.selectOption('#tip','丸')
  await page.fill('#fade','45')
  await page.press('#fade','Tab')
  await page.uncheck('#solid')
  await page.click('#copyStyle')
  await page.click('[data-key=O]')
  await draw(300,160,420,220)
  await page.click('#pasteStyle')
  const [a,b] = await page.evaluate(() => items.slice(-2).map(i => i.format))
  assert.deepEqual(a,b)
  assert.equal(a.stroke,'#123456')
  assert.equal(a.fade,45)
  assert.equal(a.solid,false)
  await page.click('#stroke')
  assert.equal(await page.locator('#recentColors button').count(),1)
  await page.keyboard.press('Escape')
  await page.selectOption('#kind','round')
  await page.click('#pin')
  await draw(310,260,430,310)
  await draw(310,330,430,380)
  assert.equal(await page.evaluate(() => tool),'R')
  const count = await page.evaluate(() => items.length)
  await move(40,40)
  await page.mouse.down()
  await move(130,100)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await page.evaluate(() => items.length), count)
  await page.mouse.click(box.x+355,box.y+355)
  const visible = await pixels()
  for (const [id,value] of [['radius','28'],['weight','8'],['fade','100']]) {
    await page.fill('#'+id,value)
    await page.press('#'+id,'Tab')
    assert.equal(await page.evaluate(key => items.at(-1).format[key],id),+value)
  }
  assert.ok(await pixels() !== visible)
  await page.click('#undo')
  await page.click('#fill')
  await page.click('#basicColors button[title="#059669"]')
  await page.uncheck('#line')
  const format = await page.evaluate(() => items.at(-1).format)
  assert.equal(format.fill,'#059669')
  assert.equal(format.line,false)
}

async function applyHexColor(page, trigger, value) {
  await page.click('#' + trigger)
  await page.fill('#colorHex', value)
  await page.press('#colorHex', 'Enter')
  await page.locator('#colorPalette').waitFor({ state: 'hidden' })
}

async function colorPaletteAcceptance(page) {
  const viewport = page.viewportSize()
  const palette = page.locator('#colorPalette')
  const stroke = page.locator('#stroke')
  const scope = () => palette.locator('#colorScope').textContent()
  const focus = () => page.evaluate(() => document.activeElement.id)
  const formats = () => page.evaluate(() => items.filter(i => i.kind).map(i => [i.format.stroke, i.format.fill]))
  await page.setViewportSize({ width: 320, height: 390 })
  await page.click('#rightToggle')
  await stroke.press('Enter')
  assert.equal(await stroke.getAttribute('aria-expanded'), 'true')
  assert.equal(await focus(), 'colorTitle')
  assert.equal(await scope(), '次の描画')
  const bounds = await palette.boundingBox()
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 390)
  await page.keyboard.press('Tab')
  assert.equal(await focus(), 'closeColors')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  assert.equal(await focus(), 'stroke')
  assert.equal(await stroke.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await page.evaluate(() => [preset.stroke, preset.fill, board.canUndo]), ['#172554', '#dbeafe', false])
  await page.locator('#fill').press('Space')
  await page.fill('#colorHex', '#zzzzzz')
  await page.press('#colorHex', 'Enter')
  assert.equal(await palette.isVisible(), true)
  assert.equal(await page.evaluate(() => preset.fill), '#dbeafe')
  await page.keyboard.press('Escape')
  assert.equal(await focus(), 'fill')
  await applyHexColor(page, 'fill', 'A1B2C3')
  await page.setViewportSize(viewport)
  await page.locator('canvas').first().focus()
  await page.keyboard.press('r')
  const b = await page.locator('main > canvas').boundingBox()
  await page.mouse.move(b.x + 40, b.y + 60)
  await page.mouse.down()
  await page.mouse.move(b.x + 140, b.y + 120)
  await page.mouse.up()
  assert.deepEqual(await formats(), [['#172554', '#a1b2c3']])

  // 完全ロックと位置ロックを含む選択を用意し、パレットから一括変更する。
  await page.evaluate(() => {
    const first = items.find(i => i.kind)
    const locked = board.create('drawing', {
      kind: 'R', format: { ...first.format, fill: '#ffffff' }, x: 60, y: 80, w: 100, h: 60,
      z: first.z + 1, lock: 'full'
    })
    board.edit({ add: [locked], update: [{ ...first, lock: 'position' }] })
    selected.add(first.id)
    selected.add(locked.id)
    syncBoard()
  })
  await stroke.click()
  assert.match(await scope(), /選択中の図形 1 件（完全ロックを除く）/)
  await page.click('#recentColors button[title="#a1b2c3"]')
  assert.deepEqual(await formats(), [['#a1b2c3', '#a1b2c3'], ['#172554', '#ffffff']])
  await page.click('#undo')
  assert.equal((await formats())[0][0], '#172554')
  await page.click('#redo')
  assert.equal((await formats())[0][0], '#a1b2c3')
  await page.evaluate(() => {
    selected.clear()
    selected.add(items.find(i => i.lock === 'full').id)
    syncBoard()
  })
  assert.equal(await stroke.isDisabled(), true)
  assert.equal(await page.locator('#fill').isDisabled(), true)

  await page.evaluate(() => {
    selected.clear()
    selected.add(card.id)
    syncBoard()
  })
  const memo = page.locator('#boardTextInput')
  await memo.fill('会議資料')
  await memo.press('Home')
  await memo.press('Shift+ArrowRight')
  await memo.press('Shift+ArrowRight')
  await memo.press('Control+Shift+Enter')
  assert.match(await scope(), /選択した文字（反映前）/)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  assert.deepEqual(await memo.evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 2])
  assert.equal(await page.evaluate(() => board.get(card.id).text), '')
  await page.click('#draw')
  const text = () => page.evaluate(() => board.get(card.id))
  assert.equal((await text()).text, '会議資料')
  assert.deepEqual((await text()).rich.runs.map(({ start, end, style }) => [start, end, style.color]),
    [[0, 2, '#a1b2c3'], [2, 4, '#1e293b']])
  await page.click('#undo')
  assert.equal((await text()).text, '')
  await page.click('#redo')
  assert.equal((await text()).rich.runs[0].style.color, '#a1b2c3')
  await memo.press('End')
  await page.click('#rich-color')
  assert.match(await scope(), /文字全体（反映前）/)
  assert.match(await page.textContent('#colorCurrent'), /複数の色/)
  await page.keyboard.press('Escape')
  await memo.press('Escape')
  assert.equal((await text()).rich.runs[1].style.color, '#1e293b')
}

async function editingTest(page) {
  const b=await page.locator('main > canvas').boundingBox()
  const key=k=>page.keyboard.press(k)
  const op=k=>page.click('[data-op="'+k+'"]')
  const click=(x,y)=>page.mouse.click(b.x+x,b.y+y)
  const draw=async(x,y,u,v)=>{
    await page.mouse.move(b.x+x,b.y+y)
    await page.mouse.down()
    await page.mouse.move(b.x+u,b.y+v,{steps:4})
    await page.mouse.up()
  }
  const cx=b.width/2,cy=b.height/2
  await draw(cx-220,cy+90,cx-219,cy+89)
  assert.deepEqual(await page.evaluate(()=>[selected.size,selected.has(home.id)]),[1,true])
  await page.locator('#selection:enabled').waitFor()
  await applyHexColor(page, 'ink', '#123456')
  assert.equal(await page.evaluate(()=>board.get(home.id).ink),'#123456')
  await page.click('#undo')
  assert.match(await page.getAttribute('#ink', 'aria-label'), /#1e40af$/)
  await page.click('#redo')
  await page.click('#selection')
  assert.ok(await page.evaluate(()=>camera.view.zoom===fit([home],width,height).zoom))
  await page.click('#back')
  await key('Delete')
  assert.equal(await page.evaluate(()=>board.get(home.id).ink),'#123456')
  await draw(cx-220,cy+90,cx+220,cy-90)
  assert.deepEqual(await page.evaluate(()=>[selected.size,selected.has(card.id)]),[1,true])
  await reloadSample(page)
  // 回転前の矩形の四隅で代用すると、左端が約12pxずれる。
  await page.selectOption('#kind','O')
  await draw(60,70,180,110)
  await openDisclosure(page, 'dimensions')
  await page.fill('#number-angle','45')
  await page.locator('#number-angle').press('Tab')
  await page.selectOption('#kind','R')
  // 楕円を選択したときのフローティング操作より下に置く。
  await draw(200,205,275,240)
  await key('Escape')
  await click(120,90)
  await page.keyboard.down('Shift')
  await click(230,225)
  await page.keyboard.up('Shift')
  await page.selectOption('#basis','last')
  await op('x0')
  const chosenShapes=await page.evaluate(()=>objects())
  assert.deepEqual(chosenShapes.map(i=>i.kind),['O','R'])
  const [ellipse,rect]=chosenShapes
  assert.ok(Math.abs(ellipse.x+60-Math.sqrt(2000)-rect.x)<1e-6)
  await key('Escape')
  const edges=await page.evaluate(()=>{
    render()
    // 背景とエリア枠を除き、青い輪郭の左端を帯ごとに走査する。
    return [35,195].map((top,j)=>{
      const pixels=ctx.getImageData(150,top,150,j?60:110).data
      let left=150
      for(let i=0;i<pixels.length;i+=4)
        if(pixels[i]<120&&pixels[i+2]>180) left=Math.min(left,(i/4)%150)
      return left
    })
  })
  assert.ok(Math.abs(edges[0]-edges[1])<=1&&edges[0]<60)
  await reloadSample(page)
  const state=()=>page.evaluate(()=>board.snapshot())
  const chosen=()=>page.evaluate(()=>objects())
  const replay=async before=>{
    const after=await state()
    assert.notDeepEqual(after,before)
    await page.click('#undo')
    assert.deepEqual(await state(),before)
    await page.click('#redo')
    assert.deepEqual(await state(),after)
  }
  await click(b.width/2,b.height/2)
  await page.selectOption('#basis','area')
  await op('x0')
  assert.equal((await chosen())[0].x,-260)
  await op('position')
  await page.fill('.editor textarea','位置固定')
  await page.click('#draw')
  assert.equal((await chosen())[0].text,'位置固定')
  await op('full')
  assert.ok(await page.isDisabled('.editor textarea'))
  const locked=await state()
  await draw(b.width/2,b.height/2,b.width/2+50,b.height/2)
  await key('ArrowRight')
  await key('Delete')
  await key('Control+x')
  assert.deepEqual(await state(),locked)
  assert.ok(await page.evaluate(()=>{
    const clone=new Board()
    clone.load(JSON.parse(JSON.stringify(board.snapshot())))
    return clone.get(card.id).lock==='full'
  }))
  await op('unlockAll')
  await page.selectOption('#kind','R')
  await draw(60,100,180,140)
  await openDisclosure(page, 'dimensions')
  await page.fill('#number-angle','90')
  await page.locator('#number-angle').press('Tab')
  await key('Escape')
  assert.deepEqual(await page.evaluate(()=>{
    render()
    const pixel=x=>Array.from(ctx.getImageData(x,80,1,1).data)
    return [pixel(120),pixel(160)]
  }),[[219,234,254,255],[255,255,255,255]])
  await click(75,120)
  assert.equal((await chosen()).length,0)
  await click(120,80)
  assert.equal((await chosen())[0].angle,90)
  await page.keyboard.down('Shift')
  await draw(120,198,175,160)
  await page.keyboard.up('Shift')
  const angle=(await chosen())[0].angle
  assert.ok(angle!==90&&angle%15===0)
  await page.click('#undo')
  const initial=await state()
  await page.keyboard.down('Control')
  await page.keyboard.down('Shift')
  await draw(120,110,235,130)
  await page.keyboard.up('Shift')
  await page.keyboard.up('Control')
  assert.equal((await chosen())[0].y,initial.at(-1).y)
  assert.notEqual((await chosen())[0].id,initial.at(-1).id)
  await replay(initial)
  await key('Escape')
  await draw(35,35,275,190)
  assert.equal((await chosen()).length,2)
  await op('full')
  const frozen=await state()
  await page.evaluate(()=>applyFormat({fill:'#ff0000'}))
  assert.equal(await page.locator('[data-op=x1]').isVisible(),false)
  await page.evaluate(()=>command('x1'))
  assert.deepEqual(await state(),frozen)
  await op('unlockAll')
  await key('Escape')
  await click(235,110)
  await page.keyboard.down('Shift')
  await click(120,110)
  await page.keyboard.up('Shift')
  await page.selectOption('#basis','last')
  const before=await state()
  await op('x0')
  assert.equal((await chosen())[1].x,before.at(-2).x)
  await replay(before)
  await page.click('#undo')
  await key('Escape')
  await click(235,110)
  await key('Control+c')
  await key('Control+v')
  assert.equal(new Set((await state()).map(i=>i.id)).size,6)
  await key('Control+x')
  assert.equal((await state()).length,5)
  await key('Control+v')
  for(const action of ['back','up','front','down']) {
    const start=await state()
    await op(action)
    await replay(start)
    assert.equal(new Set((await state()).map(i=>i.z)).size,6)
  }
  await key('Escape')
  await draw(35,35,300,220)
  assert.equal((await chosen()).length,3)
  const gapStart=await state()
  await op('xgap')
  await replay(gapStart)
  const xs=(await chosen()).map(i=>i.x).sort((a,b)=>a-b)
  assert.equal(xs[2]-xs[1],xs[1]-xs[0])
  await page.selectOption('#basis','range')
  await op('y0')
  assert.equal(new Set((await chosen()).map(i=>i.y)).size,1)
  await key('Escape')
  await click(120,110)
  await page.fill('#number-w','90')
  await page.locator('#number-w').press('Tab')
  await key('Escape')
  await draw(310,240,35,25)
  await op('sizeWH')
  assert.deepEqual((await chosen()).map(i=>i.w),[120,120,120])
  await key('Escape')
  await page.mouse.move(b.x+120,b.y+110)
  await page.mouse.down()
  await page.mouse.move(b.x+110,b.y+110)
  assert.ok(await page.evaluate(()=>{
    render()
    const data=ctx.getImageData(0,0,canvas.width,canvas.height).data
    for(let n=0;n<data.length;n+=4)
      if(data[n]>190&&data[n+1]<165&&data[n+2]>100) return true
    return false
  }))
  await page.mouse.up()
  await page.selectOption('#kind','P')
  await draw(50,255,170,255)
  await key('Escape')
  await click(100,255)
  await op('full')
  const ink=await state()
  assert.equal(ink.at(-1).lock,'full')
  await key('e')
  await draw(100,240,100,270)
  assert.deepEqual(await state(),ink)
}

async function groupsTest(page) {
  const b=await page.locator('main > canvas').boundingBox()
  const drag=async(x,y,u,v)=>{
    await page.mouse.move(b.x+x,b.y+y)
    await page.mouse.down()
    await page.mouse.move(b.x+u,b.y+v,{steps:4})
    await page.mouse.up()
  }
  const draw=async(k,...args)=>{
    await page.selectOption('#kind',k)
    await drag(...args)
  }
  const click=(x,y)=>page.mouse.click(b.x+x,b.y+y)
  const op=k=>page.click('[data-op="'+k+'"]')
  const state=()=>page.evaluate(()=>board.snapshot())
  for(const k of ['L','A','both']) {
    await reloadSample(page)
    await draw('R',80,100,160,160)
    await draw('R',300,100,380,160)
    await draw(k,160,130,300,130)
    const before=await state()
    const line=before.at(-1)
    assert.equal(line.kind,k)
    assert.equal(line.start.side,'right')
    assert.equal(line.end.side,'left')
    assert.ok(await page.evaluate(()=>{
      const p=centerOf(items.at(-1)),{x,y,zoom}=camera.view
      const [r,g,b]=ctx.getImageData(width/2+(p.x-x)*zoom,height/2+(p.y-y)*zoom,1,1).data
      return b>r+60
    }))
    await drag(300,130,250,200)
    assert.equal((await state()).at(-1).end,null)
    await drag(250,200,340,160)
    await drag(160,130,120,100)
    const after=await state()
    assert.equal(after.at(-1).start.side,'top')
    assert.equal(after.at(-1).end.side,'bottom')
    await page.keyboard.press('Control+z')
    assert.equal((await state()).at(-1).start.side,'right')
    await page.keyboard.press('Control+y')
    assert.deepEqual(await state(),after)
    await click(100,140)
    await page.keyboard.press('ArrowRight')
    assert.equal((await state()).at(-1).points[0].x,after.at(-1).points[0].x+1)
    await openDisclosure(page, 'dimensions')
    for(const [field,value] of [['w','100'],['angle','90']]) {
      await page.fill('#number-'+field,value)
      await page.locator('#number-'+field).press('Tab')
    }
    const moved=await state()
    assert.ok(Math.abs(moved.at(-1).points[0].x-moved[3].x-80)<1e-6)
    for(let n=0;n<3;n++) await page.click('#undo')
    assert.deepEqual(await state(),after)
    await click(230,130)
  }
  await page.keyboard.down('Shift')
  await click(100,140)
  await page.keyboard.up('Shift')
  await page.keyboard.press('Control+g')
  assert.equal((await state()).at(-1).type,'group')
  page.once('dialog',d=>d.accept('内側'))
  await op('rename')
  assert.equal((await state()).at(-1).name,'内側')
  await op('duplicate')
  const copy=(await state()).slice(-3)
  assert.equal(copy[1].start.targetId,copy[0].id)
  assert.equal(copy[1].end,null)
  assert.equal(copy[0].groupId,copy[2].id)
  await page.click('#undo')
  await click(100,140)
  await page.keyboard.down('Shift')
  await click(360,120)
  await page.keyboard.up('Shift')
  await op('group')
  const nested=await state()
  assert.equal(nested.at(-2).groupId,nested.at(-1).id)
  await op('full')
  await page.mouse.dblclick(b.x+100,b.y+140)
  assert.equal(await page.evaluate(()=>objects()[0].kind),'R')
  await page.keyboard.press('Delete')
  assert.equal((await state()).length,nested.length)
  await op('unlockAll')
  await op('full')
  await click(360,120)
  const locked=await state()
  await page.keyboard.press('ArrowRight')
  assert.deepEqual(await state(),locked)
  await op('unlockAll')
  await page.keyboard.press('ArrowRight')
  await openDisclosure(page, 'dimensions')
  for(const [key,value] of [['w','450'],['angle','90']]) {
    await page.fill('#number-'+key,value)
    await page.locator('#number-'+key).press('Tab')
  }
  const transformed=await state()
  assert.equal(transformed[3].w,120)
  assert.equal(transformed[3].angle,90)
  assert.ok(Math.abs(transformed[5].points[0].x-transformed[3].x-105)<1e-6)
  await page.click('#undo')
  assert.equal((await state())[3].angle,0)
  await page.click('#redo')
  assert.deepEqual(await state(),transformed)
  await op('duplicate')
  const clones=(await state()).slice(-5)
  assert.equal(clones[2].start.targetId,clones[0].id)
  assert.equal(clones[2].end.targetId,clones[1].id)
  assert.equal(clones[3].groupId,clones[4].id)
  assert.deepEqual(await page.evaluate(()=>{
    const clone=new Board()
    clone.load(JSON.parse(JSON.stringify(items)))
    return clone.snapshot()
  }),await state())
  await op('ungroup')
  await page.evaluate(()=>{selectItems(objects().reverse());render()})
  await op('join')
  assert.equal((await state()).at(-3).groupId,clones[3].id)
  await page.evaluate(()=>{selectItems([items[3]]);render()})
  await op('extract')
  assert.equal((await state())[3].groupId,transformed.at(-1).id)
  await op('delete')
  assert.equal((await state()).find(i=>i.id===transformed[5].id).start,null)
  await page.click('#undo')
  assert.equal((await state())[5].start.targetId,transformed[3].id)
  await reloadSample(page)
  await draw('R',80,100,160,160)
  await page.keyboard.down('Shift')
  await click(b.width/2,b.height/2)
  await page.keyboard.up('Shift')
  await op('group')
  await op('position')
  const memo=page.locator('#boardTextInput')
  const openCard=()=>page.mouse.dblclick(b.x+b.width/2,b.y+b.height/2)
  await openCard()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
  assert.ok(await memo.evaluate(el=>el===document.activeElement))
  assert.ok(await page.isDisabled('#number-x'))
  assert.match(await page.textContent('#summary'),/位置ロック/)
  await memo.fill('編集可能')
  await page.click('#applyInlineText')
  assert.equal((await state())[2].text,'編集可能')
  await page.mouse.dblclick(b.x+100,b.y+140)
  await page.locator('#cancelInlineText').click()
  assert.ok(await page.isEnabled('#weight'))
  await page.fill('#weight','7')
  await page.locator('#weight').press('Tab')
  assert.equal((await state())[3].format.weight,7)
  await op('parent')
  await op('full')
  await openCard()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
  assert.ok(await memo.isDisabled())
  assert.ok(await page.isDisabled('#ink'))
  assert.match(await page.textContent('#summary'),/完全ロック/)
  await page.mouse.dblclick(b.x+100,b.y+140)
  await page.waitForSelector('#weight:disabled',{state:'attached',timeout:2000})
  await reloadSample(page)
  await draw('R',80,100,160,160)
  await draw('R',170,100,250,160)
  await page.keyboard.down('Shift')
  await click(100,140)
  await page.keyboard.up('Shift')
  await op('group')
  await draw('R',120,120,220,180)
  const stacked=await state()
  await op('down')
  assert.deepEqual((await state()).filter(i=>i.kind).map(i=>i.id),
    [stacked[3].id,stacked[6].id,stacked[4].id])
  await op('up')
  assert.deepEqual(await state(),stacked)
  await page.click('#undo')
  assert.equal((await state())[4].id,stacked[6].id)
  await reloadSample(page)
  await draw('triangle',150,65,270,185)
  await draw('L',50,125,180,125)
  const triangle=await state()
  assert.equal(triangle[4].end.side,'left')
  assert.equal(triangle[4].points[1].x,triangle[3].x+30)
  await page.keyboard.press('Escape')
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
  assert.ok(await page.evaluate(()=>{
    const [r,g,b]=ctx.getImageData(165,125,1,1).data
    return b>r+60
  }))
}

async function areaTest(page) {
  const b=await page.locator('main > canvas').boundingBox()
  const mouse=page.mouse, cx=b.x+b.width/2, cy=b.y+b.height/2
  const state=()=>page.evaluate(()=>board.snapshot())
  const last=async()=> (await state()).at(-1)
  async function drag(x,y,u,v,key) {
    if(key) {
      await page.focus('canvas')
      await page.keyboard.press(key)
    }
    await mouse.move(cx+x,cy+y)
    await mouse.down()
    await mouse.move(cx+u,cy+v,{steps:4})
    await mouse.up()
  }
  async function roundtrip(action) {
    const before=await state()
    await action()
    const after=await state()
    assert.notDeepEqual(after,before)
    await page.click('#undo')
    assert.deepEqual(await state(),before)
    await page.click('#redo')
    assert.deepEqual(await state(),after)
  }
  await drag(-240,-140,-10,-60,'f')
  const a=await last()
  assert.equal(a.parentAreaId,(await state())[0].id)
  await page.fill('[data-area=text]','設計')
  await page.press('[data-area=text]','Tab')
  await page.fill('[data-area=fill]','#328765')
  await page.fill('[data-area=border]','#456789')
  await page.press('[data-area=weight]','ArrowRight')
  await page.press('[data-area=transparency]','ArrowLeft')
  assert.deepEqual([(await last()).border,(await last()).weight,(await last()).transparency],['#456789',3,99])
  await page.selectOption('[data-area=dash]','dot')
  assert.deepEqual([(await last()).text,(await last()).fill,(await last()).dash],['設計','#328765','dot'])
  await page.click('#freeze')
  await drag(-200,-115,-180,-110)
  assert.equal((await last()).x,a.x)
  await mouse.click(cx-200,cy-115)
  await page.click('#freeze')
  await drag(-170,-130,-70,-70,'f')
  const child=await last()
  assert.equal(child.parentAreaId,a.id)
  await drag(-150,-110,-120,-80,'r')
  assert.equal((await last()).areaId,child.id)
  await roundtrip(()=>drag(-210,-115,-200,-115))
  assert.equal((await last()).x,-140)
  const shape=await last()
  await roundtrip(()=>drag(-230,-90,-225,-90))
  assert.deepEqual(await last(),shape)
  await mouse.click(cx-200,cy-115)
  await roundtrip(()=>page.click('#clone'))
  const copies=(await state()).slice(-3)
  assert.equal(copies[2].areaId,copies[1].id)
  assert.equal(copies[1].parentAreaId,copies[0].id)
  await mouse.click(cx-190,cy-95)
  await roundtrip(()=>page.click('#drop'))
  assert.equal((await state()).at(-2).parentAreaId,a.parentAreaId)
  await mouse.click(cx-65,cy-85)
  page.once('dialog',d=>d.accept())
  await roundtrip(()=>page.click('#purge'))
  assert.equal((await state()).length,6)
  await page.click('[popovertarget=areaTree]')
  await page.getByRole('button',{name:'設計',exact:true}).click()
  assert.equal(await page.evaluate(()=>camera.view.x),-112.5)

  await reloadSample(page)
  await drag(-240,-140,-10,-60,'f')
  const left=await last()
  await drag(-190,-130,-70,-70,'f')
  const inner=await last()
  await drag(10,-140,240,-60,'f')
  const right=await last()
  await drag(-160,-120,-120,-90,'r')
  assert.equal((await last()).areaId,inner.id)
  await page.selectOption('#basis','area')
  await roundtrip(()=>page.click('[data-op=x0]'))
  assert.equal((await last()).x,inner.x)
  await mouse.click(cx-170,cy-105,{button:'right'})
  await page.locator('#context [data-action=membership]').click()
  await roundtrip(()=>page.selectOption('#membership',right.id))
  assert.equal((await last()).areaId,right.id)
  await roundtrip(()=>page.click('[data-op=x0]'))
  assert.equal((await last()).x,right.x)
  await roundtrip(()=>drag(30,-105,-215,-105))
  assert.equal((await last()).areaId,left.id)
  await roundtrip(()=>page.click('[data-op=x0]'))
  assert.equal((await last()).x,left.x)

  await reloadSample(page)
  await drag(-240,-140,-40,-60,'f')
  const back=await last()
  await drag(-120,-135,90,-65,'f')
  const front=await last()
  assert.equal(front.parentAreaId,back.parentAreaId)
  await drag(-135,-120,-75,-90,'r')
  assert.equal((await last()).areaId,front.id)
  await mouse.click(cx+40,cy-105,{button:'right'})
  await page.locator('#context [data-action=membership]').click()
  await roundtrip(()=>page.selectOption('#membership',back.id))
  await roundtrip(()=>drag(40,-105,60,-105))
  assert.equal((await state()).at(-2).parentAreaId,back.id)
  await roundtrip(()=>drag(60,-105,150,-105))
  assert.equal((await state()).at(-2).parentAreaId,back.parentAreaId)

  await reloadSample(page)
  await drag(-240,-140,-20,-60,'f')
  const container=await last()
  await drag(30,-130,130,-70,'f')
  await roundtrip(()=>drag(80,-105,-120,-105))
  assert.equal((await last()).parentAreaId,container.id)
  await roundtrip(()=>drag(-120,-105,-20,-105))
  assert.equal((await last()).parentAreaId,container.id)
  await roundtrip(()=>drag(-20,-105,80,-105))
  assert.equal((await last()).parentAreaId,container.parentAreaId)

  await reloadSample(page)
  for(let j=0;j<5;j++) {
    await drag(-240+j*20,-140+j*3,240-j*20,-60-j*3,'f')
    const s=await state()
    assert.equal(s.at(-1).parentAreaId,j===4?null:j?s.at(-2).id:s[0].id)
  }
  const tree=await state()
  await mouse.click(cx-230,cy-115,{button:'right'})
  await page.locator('#context [data-action=membership]').click()
  const options=await page.locator('#membership option').evaluateAll(nodes=>nodes.map(n=>n.value))
  assert.ok(!options.includes(tree[4].id))
  await page.keyboard.press('Escape')
  await page.click('[popovertarget=areaTree]')
  const rows=page.locator('#areaTree button')
  await rows.last().dragTo(rows.nth(5))
  assert.deepEqual(await state(),tree)
  await rows.last().dragTo(rows.nth(2))
  assert.equal((await last()).parentAreaId,tree[3].id)

  await reloadSample(page)
  await drag(-240,-140,240,-60,'f')
  await drag(-160,-120,-100,-80,'r')
  await drag(100,-120,160,-80,'r')
  await drag(-100,-100,100,-100,'a')
  await mouse.click(cx-130,cy-100)
  await page.keyboard.down('Shift')
  await mouse.click(cx+130,cy-100)
  await page.keyboard.up('Shift')
  await page.click('[data-op=group]')
  const grouped=await state()
  assert.equal(grouped.at(-1).areaId,grouped[3].id)
  await roundtrip(()=>drag(-210,-120,-200,-110))
  await mouse.click(cx-210,cy-100)
  await roundtrip(()=>page.click('#clone'))
  const result=await state()
  for(const key of ['id','z']) assert.equal(new Set(result.map(i=>i[key])).size,result.length)
  const [copy,r1,r2,line,group]=result.slice(-5)
  assert.equal(group.areaId,copy.id)
  assert.equal(r1.groupId,group.id)
  assert.equal(line.start.targetId,r1.id)
  assert.equal(line.end.targetId,r2.id)
  await mouse.click(cx-190,cy-95)
  page.once('dialog',d=>d.dismiss())
  await page.click('#purge')
  assert.deepEqual(await state(),result)
  page.once('dialog',d=>d.accept())
  await roundtrip(()=>page.click('#purge'))
  assert.equal((await state()).length,grouped.length)

  // 子を先に作成しても、不透明な親の上で子を表示・選択できる。
  await reloadSample(page)
  await drag(-190,-125,-100,-65,'f')
  const early=await last()
  await page.fill('[data-area=fill]','#ff0000')
  await page.press('[data-area=transparency]','Home')
  await drag(-230,-145,-70,-55,'f')
  const late=await last()
  await page.fill('[data-area=fill]','#00ff00')
  await page.press('[data-area=transparency]','Home')
  await page.click('[popovertarget=areaTree]')
  await rows.nth(2).dragTo(rows.nth(3))
  assert.equal((await state()).at(-2).parentAreaId,late.id)
  await page.keyboard.press('Escape')
  await mouse.click(cx-150,cy-95)
  assert.deepEqual(await page.evaluate(()=>[...selected]),[early.id])
  assert.deepEqual(await page.evaluate(()=>Array.from(ctx.getImageData(width/2-180,height/2-75,1,1).data)),[255,0,0,255])
  await drag(-170,-115,-130,-85,'r')
  assert.equal((await last()).areaId,early.id)
}
async function richAcceptance(page) {
  const edit=page.locator('#boardTextInput')
  const last=()=>page.evaluate(()=>items.at(-1))
  const commit=async()=>await page.locator('#inlineEditor').isVisible()
    ? page.locator('#applyInlineText').click() : page.locator('#draw').click()
  const b=await page.locator('main > canvas').boundingBox()
  const x=Math.floor(b.x+b.width/2),y=Math.floor(b.y+b.height/2)
  const drag=async(u,v,w,h)=>{
    await page.mouse.move(u,v)
    await page.mouse.down()
    await page.mouse.move(u+w,v+h,{steps:5})
    await page.mouse.up()
  }
  const date='12月18日'
  await edit.fill('予定は'+date+'です')
  await edit.evaluate(el=>el.setSelectionRange(3,9))
  await page.check('#rich-bold')
  await commit()
  await page.mouse.dblclick(x,y)
  await edit.press('Control+Home')
  const session=await page.context().newCDPSession(page)
  const compose=text=>session.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length})
  await compose('とりけし')
  await compose('')
  await compose('らいしゅう')
  await compose('来週')
  await page.keyboard.insertText('来週の')
  await commit()
  assert.equal((await last()).text,'来週の予定は'+date+'です')
  assert.deepEqual(await page.evaluate(()=>{
    const copy=new Board()
    copy.load(JSON.parse(JSON.stringify(board.snapshot())))
    const i=copy.get(card.id)
    return i.rich.runs.filter(r=>r.style.bold).map(r=>i.text.slice(r.start,r.end))
  }),[date])
  const literal='<img src="https://example.invalid/x" onerror="window.bad=1"><script>window.bad=1</script>'
  await edit.selectText()
  await edit.evaluate((el,text)=>{
    const data=new DataTransfer()
    data.setData('text/plain',text)
    data.setData('text/html',text)
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,cancelable:true,bubbles:true}))
  },literal)
  await commit()
  assert.equal((await last()).text,literal)
  assert.equal(await page.evaluate(()=>!!window.bad||!!document.querySelector('img[src*="invalid"]')),false)
  await page.click('[data-key=T]')
  await page.mouse.click(x-200,y-120)
  await edit.fill('一行目')
  await edit.press('Shift+Enter')
  await page.keyboard.insertText('二行目')
  await edit.evaluate(el=>el.setSelectionRange(0,3))
  await openDisclosure(page, 'textLayout')
  await page.selectOption('#rich-list','dot')
  await commit()
  const box=await last()
  assert.equal(box.type,'text')
  assert.equal(box.text,'一行目\n二行目')
  assert.equal(box.rich.runs[0].end,4)
  assert.equal(box.rich.runs[1].style.list,'')
  await reloadSample(page)
  await page.click('[data-key=S]')
  await page.mouse.click(x-160,y-100)
  await edit.fill('予定')
  await edit.press('Tab')
  assert.equal((await last()).type,'sticky')
  assert.equal(await page.evaluate(()=>items.length),4)
  await openDisclosure(page, 'textLayout')
  for(const key of ['bold','italic','underline','strike']) await page.check('#rich-'+key)
  await applyHexColor(page, 'rich-color', '#334455')
  for(const [key,value] of Object.entries({size:'22',spacing:'1.6',marker:'#ffaa00',paper:'#cce6ff'})) {
    await page.fill('#rich-'+key,value)
    await page.locator('#rich-'+key).press('Tab')
  }
  for(const [key,value] of Object.entries({font:'serif',list:'number',shape:'wide'}))
    await page.selectOption('#rich-'+key,value)
  await commit()
  const i=await last()
  assert.deepEqual([i.w,i.h,i.paper],[240,160,'#cce6ff'])
  assert.deepEqual(i.rich.base,{font:'serif',size:22,color:'#334455',marker:'#ffaa00',spacing:1.6,indent:1,list:'number',
    bold:true,italic:true,underline:true,strike:true})
  await drag(x+80,y+60,25,15)
  assert.deepEqual([(await last()).w,(await last()).h],[265,175])
  await page.keyboard.press('Tab')
  const next=await last()
  assert.equal(next.x,i.x+265+16)
  assert.equal(next.paper,i.paper)
  assert.deepEqual(next.rich.base,i.rich.base)
  await edit.fill('行\n'.repeat(12))
  await page.selectOption('#rich-list','dot')
  await page.selectOption('#rich-shape','tall')
  await commit()
  assert.ok((await last()).h>240)
  assert.equal((await last()).w,160)
  await page.keyboard.press('Control+z')
  assert.equal((await last()).text,'')
  await page.keyboard.press('Control+y')
  assert.equal((await last()).rich.base.list,'dot')
  await reloadSample(page)
  for(const key of ['R','A']) {
    await page.click('[data-key='+key+']')
    await drag(x-150,y-120,120,key==='R'?150:0)
    await page.mouse.dblclick(x-90,y-(key==='R'?45:120))
    await edit.fill('日本語の折り返し')
    await page.click('#showTextFormatting')
    await openDisclosure(page, 'textLayout')
    await page.selectOption('#rich-align','right')
    await page.selectOption('#rich-vertical','bottom')
    await page.fill('#rich-padding','12')
    await commit()
    assert.equal((await last()).text,'日本語の折り返し')
    if(key==='R') {
      await openDisclosure(page, 'dimensions')
      await page.fill('#number-angle','45')
      await page.press('#number-angle','Tab')
      assert.equal((await last()).angle,45)
    }
    const calls=await page.evaluate(()=>{
      const calls=[],c=document.createElement('canvas').getContext('2d')
      c.fillText=(t,x,y)=>calls.push([t,x,y,c.getTransform().a])
      paint(c,items.slice(-1),camera.view,width,height,{})
      return calls
    })
    assert.equal(calls.map(a=>a[0]).join(''),'日本語の折り返し')
    if(key==='R') {
      assert.ok(calls.length>1&&calls[0][3]<1)
      assert.ok(calls[0][2]<calls.at(-1)[2]&&calls[0][1]<calls.at(-1)[1])
    } else assert.equal((await last()).type,'connector')
  }
}

async function ofbdRoundtrip(browser, url, dir) {
  const source = await browser.newContext({ offline: true, viewport: { width: 1280, height: 800 } })
  const page = await source.newPage()
  await page.goto(url)
  await openSampleFixture(page)
  await page.evaluate(async () => {
    const surface = document.createElement('canvas')
    surface.width = 40
    surface.height = 30
    const g = surface.getContext('2d')
    g.fillStyle = '#ae5977'
    g.fillRect(0, 0, 40, 30)
    const asset = await new Promise(resolve => surface.toBlob(resolve))
    const nested = board.create('area', { z: 3, x: 0, y: 0, w: 130, h: 90, text: '小区画', parentAreaId: home.id })
    const group = board.create('group', { z: 4, x: 0, y: 0, w: 70, h: 40, name: '試験組', areaId: nested.id })
    const shape = board.create('drawing', {
      z: 5, kind: 'round', groupId: group.id, x: 0, y: 0, w: 70, h: 40,
      format: { ...defaults }, points: [{ x: 0, y: 0 }, { x: 70, y: 40 }],
      text: '日付', rich: { base: initialStyle, box: initialBox,
        runs: [{ start: 0, end: 2, style: { ...initialStyle, bold: true } }] }, lock: 'position'
    })
    const image = board.create('image', { z: 6, x: 20, y: 50, w: 40, h: 30, asset, areaId: nested.id, flipX: true, crop: [49.9, 0, 50, 0] })
    const copy = board.create('image', { ...image, z: 7, x: 80 })
    const line = board.create('connector', {
      z: 8, kind: 'A', x: 35, y: 40, w: 5, h: 10, angle: 0, points: [{ x: 35, y: 40 }, { x: 40, y: 50 }],
      format: { ...defaults }, start: { targetId: shape.id, side: 'bottom' }, end: { targetId: image.id, side: 'top' }
    })
    board.edit({ add: [nested, group, shape, image, copy, line] })
    selected.clear()
    selected.add(shape.id)
    syncBoard()
  })
  await page.locator('#radius').fill('500')
  await page.locator('#radius').press('Tab')
  await page.waitForFunction(() => imageBitmaps.size === 1 && items.find(i => i.kind === 'round').format.radius === 500)
  const serial = () => ({
    settings: currentOfbdSettings(),
    items: board.snapshot().map(({ asset, ...item }) => ({ ...item, ...(asset ? { assetSize: asset.size } : {}) }))
  })
  const expected = await page.evaluate(serial)
  const downloadEvent = page.waitForEvent('download')
  await page.click('#file')
  await page.click('#saveBoard')
  const saved = await downloadEvent
  const path = join(dir, 'roundtrip.ofbd')
  await saved.saveAs(path)
  const context = await browser.newContext({ offline: true })
  try {
    const fresh = await context.newPage()
    await fresh.goto(url)
    await fresh.evaluate(() => { window.showOpenFilePicker = undefined })
    const chooser = fresh.waitForEvent('filechooser')
    await fresh.click('#file')
    await fresh.click('#openBoard')
    await (await chooser).setFiles(path)
    await fresh.waitForFunction(() => !ofbdBusy && byId('status').textContent === 'ボードを開きました')
    assert.equal(await fresh.textContent('#boardName'), 'roundtrip.ofbd')
    assert.deepEqual(await fresh.evaluate(serial), expected)
    assert.equal(await fresh.evaluate(() => new Set(items.flatMap(i => i.asset ? [i.asset] : [])).size), 1)
    assert.equal(await fresh.evaluate(() => !board.canUndo && !board.canRedo && !selected.size), true)
    assert.deepEqual(await fresh.evaluate(() => {
      const shape = items.find(i => i.kind === 'round')
      selected.add(shape.id)
      command('ArrowRight')
      return [board.get(shape.id).lock, board.get(shape.id).x, board.canUndo]
    }), ['position', 0, false])

    const failures = await fresh.evaluate(async () => {
      const source = await encodeOfbd(board.snapshot(), currentOfbdSettings())
      const fields = new Map([...await readStoredZip(source)].map(([path, { blob }]) => [path, blob]))
      const manifest = JSON.parse(await fields.get('manifest.json').text())
      const payload = JSON.parse(await fields.get('board.json').text())
      const group = payload.items.find(i => i.type === 'group')
      const cases = [
        ['manifest.json', { ...manifest, version: 2 }],
        ['manifest.json', { ...manifest, assets: manifest.assets.map(a => ({ ...a, w: a.w + 1 })) }],
        ['preview.png', null],
        ['board.json', { ...payload, items: [...payload.items, payload.items[0]] }],
        ['board.json', { ...payload, items: payload.items.map(i => i === group ? { ...i, groupId: group.id } : i) }],
        ['board.json', { ...payload, items: payload.items.map(i => i.type === 'image' ? { ...i, assetId: '0'.repeat(64) } : i) }]
      ]
      const before = JSON.stringify(board.snapshot())
      for (const [path, value] of cases) {
        const entries = new Map(fields)
        if (value === null) entries.delete(path)
        else entries.set(path, ofbdJson(value))
        await openOfbd(await writeStoredZip(entries))
        if (!byId('status').textContent.startsWith('ボードを開けません') || JSON.stringify(board.snapshot()) !== before)
          return false
      }
      return true
    })
    assert.equal(failures, true)
    assert.equal(await fresh.textContent('#boardName'), 'roundtrip.ofbd')
    await page.evaluate(() => { board.undo(); syncBoard() })
    const stable = await page.evaluate(() => [items, [...selected], board.canUndo, board.canRedo])
    assert.deepEqual(stable.slice(2), [true, true])
    const bytes = readFileSync(path)
    await page.locator('#boardFile').setInputFiles({
      name: 'incomplete.ofbd', mimeType: 'application/zip', buffer: bytes.subarray(0, -1)
    })
    await page.waitForFunction(() => !ofbdBusy && byId('status').textContent.startsWith('ボードを開けません'))
    assert.deepEqual(await page.evaluate(() => [items, [...selected], board.canUndo, board.canRedo]), stable)
  } finally {
    await context.close()
    await source.close()
    unlinkSync(path)
  }
}

async function manualSaveTest(browser, url) {
  const context = await browser.newContext({ offline: true, acceptDownloads: true })
  try {
    const page = await context.newPage()
    await page.goto(url)
    await openSampleFixture(page)
    await page.evaluate(() => {
      const verify = window.saveVerify = { events: [], blobs: [], pickers: 0, aborted: 0 }
      document.addEventListener('offboard:manual-saved', ({ detail: { version, method } }) => verify.events.push({ version, method }))
      const handle = {
        name: 'Meeting-A.ofbd',
        async requestPermission() { return verify.denied ? 'denied' : 'granted' },
        async createWritable() {
          let payload
          return {
            async write(file) { payload = file },
            async close() {
              if (verify.wait) await new Promise(resolve => { verify.finish = resolve })
              if (verify.failClose) throw new DOMException('試験', 'NotReadableError')
              verify.blobs.push(payload)
            },
            async abort() { verify.aborted++ }
          }
        }
      }
      window.showSaveFilePicker = async options => {
        verify.pickers++
        verify.active = navigator.userActivation.isActive
        verify.suggestedName = options.suggestedName
        if (verify.cancel) throw new DOMException('試験', 'AbortError')
        return handle
      }
    })
    const get = name => page.evaluate(name => window.saveVerify[name], name)
    const set = (name, value) => page.evaluate(([name,value]) => { window.saveVerify[name] = value }, [name,value])
    const save = async (id = 'writeBoard') => {
      await page.click('#file')
      await page.click('#' + id)
    }
    const edit = async value => {
      await page.locator('.editor textarea').fill(value)
      await page.click('#draw')
    }
    const waitState = value => page.waitForFunction(value => !ofbdBusy && byId('saveState').textContent === value, value)
    const confirm = page.locator('#downloadConfirmation')
    const checkStateLayoutAt = async (value, width) => {
      await page.setViewportSize({ width, height: 800 })
      await waitState(value)
      const badge = await page.locator('#saveState').boundingBox()
      const file = await page.locator('#file').boundingBox()
      const zoom = await page.locator('.zoom').boundingBox()
      const fits = box => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 800
      assert.ok(fits(badge), `${width}px: ${value} が画面内に表示される`)
      assert.ok(fits(zoom), `${width}px: ズーム操作が画面内に収まる`)
      assert.ok(file.y + file.height <= badge.y && badge.x + badge.width <= zoom.x,
        `${width}px: ${value} がファイル・ズーム操作と重ならない`)
    }
    const checkStateLayout = async value => {
      for (const width of [1440, 1024, 1060, 1061, 1024]) {
        await checkStateLayoutAt(value, width)
      }
      await page.setViewportSize({ width: 1280, height: 720 })
    }

    await page.locator('.editor textarea').fill('未反映')
    await page.keyboard.press('Control+s')
    assert.match(await page.textContent('#status'), /反映/)
    assert.equal(await get('pickers'), 0)
    await page.click('#draw')
    await page.locator('#rich-bold').check()
    await page.locator('#file').press('Enter')
    await page.locator('#writeBoard').press('Enter')
    assert.match(await page.textContent('#status'), /反映/)
    assert.equal(await get('pickers'), 0)
    await page.click('#draw')
    await save('writeBoardAs')
    await checkStateLayout('保存済み')
    assert.equal(await page.textContent('#boardName'), 'Meeting-A.ofbd')
    assert.equal(await page.locator('#boardName').getAttribute('title'), 'Meeting-A.ofbd')
    assert.equal(await page.evaluate(() => currentOfbdSettings().name), 'サンプルボード')
    assert.equal(await get('pickers'), 1)
    assert.equal(await get('active'), true)
    assert.match(await get('suggestedName'), /\.ofbd$/)
    assert.equal((await get('events')).length, 1)
    const before = await page.evaluate(() => manualSaveVersion())
    await edit('上書きする版')
    await checkStateLayout('未保存')
    const written = await page.evaluate(() => manualSaveVersion())
    await set('wait', true)
    await save()
    await page.waitForFunction(() => !!saveVerify.finish)
    await edit('書込中の変更')
    await page.evaluate(() => saveVerify.finish())
    await waitState('未保存')
    await set('wait', false)
    assert.equal(await get('pickers'), 1)
    assert.deepEqual(await get('events'), [{version:before, method:'direct'}, {version:written, method:'direct'}])
    assert.equal(await page.evaluate(async () => {
      const { candidate } = await decodeOfbd(saveVerify.blobs.at(-1))
      return candidate.snapshot().find(item => item.type === 'card').text
    }), '上書きする版')
    await page.click('#undo')
    await waitState('保存済み')
    await page.click('#redo')
    await waitState('未保存')

    await set('cancel', true)
    await save('writeBoardAs')
    await waitState('未保存')
    assert.match(await page.textContent('#status'), /取り消し/)
    assert.equal(await confirm.isVisible(), false)
    assert.equal((await get('events')).length, 2)
    await set('cancel', false)
    await set('denied', true)
    let download = page.waitForEvent('download')
    await save()
    const deniedFile = await download
    await confirm.waitFor()
    assert.match(await page.textContent('#downloadMessage'), /許可/)
    assert.equal((await get('events')).length, 2)
    download = page.waitForEvent('download')
    await page.click('#retryDownload')
    assert.equal((await download).suggestedFilename(), deniedFile.suggestedFilename())
    assert.equal((await get('events')).length, 2)
    await page.click('#closeDownload')
    await confirm.waitFor({ state: 'hidden' })
    await waitState('未保存')

    await set('denied', false)
    await set('failClose', true)
    download = page.waitForEvent('download')
    await save()
    await download
    await confirm.waitFor()
    assert.match(await page.textContent('#downloadMessage'), /書き込めません/)
    assert.equal(await get('aborted'), 1)
    assert.equal((await get('events')).length, 2)
    const downloaded = await page.evaluate(() => pendingDownload.version)
    await page.evaluate(() => {
      const record = board.get(card.id)
      board.edit({ update: [{ ...record, text: 'より新しい版' }] })
      syncBoard()
    })
    await page.click('#confirmDownload')
    await waitState('未保存')
    assert.deepEqual((await get('events')).at(-1), { version: downloaded, method: 'download' })
    assert.equal(await page.textContent('#boardName'), 'Meeting-A.ofbd')

    await page.evaluate(() => {
      const verify = window.saveVerify
      verify.open = 'cancel'
      verify.openName = 'Meeting-A.ofbd'
      window.showOpenFilePicker = async () => {
        if (verify.open === 'cancel') throw new DOMException('試験', 'AbortError')
        return [{
          name: verify.openName,
          async getFile() {
            return new File([verify.open === 'invalid' ? '試験' : verify.blobs[0]], verify.openName)
          },
          async requestPermission() { return 'granted' },
          async createWritable() {
            return { async write(blob) { verify.openedWrite = blob }, async close() {}, async abort() {} }
          }
        }]
      }
    })
    const originalHandle = await page.evaluateHandle(() => saveHandle)
    for (const [scenario, message] of [['cancel', /取り消し/], ['invalid', /開けません/]]) {
      await set('open', scenario)
      await save('openBoard')
      await waitState('未保存')
      assert.match(await page.textContent('#status'), message)
      assert.equal(await page.evaluate(handle => saveHandle === handle, originalHandle), true)
      assert.equal(await page.textContent('#boardName'), 'Meeting-A.ofbd')
    }
    await set('open', 'valid')
    page.once('dialog', e => e.accept())
    await save('openBoard')
    await waitState('保存済み')
    assert.equal(await page.evaluate(handle => saveHandle === handle, originalHandle), false)
    assert.equal(await page.textContent('#boardName'), 'Meeting-A.ofbd')

    await set('openName', '定例会議.ofbd')
    await save('openBoard')
    await page.waitForFunction(() => !ofbdBusy && byId('boardName').textContent === '定例会議.ofbd')
    await edit('開いたファイルに上書き')
    await save()
    await waitState('保存済み')
    assert.equal(await page.evaluate(() => saveVerify.openedWrite instanceof Blob), true)
    assert.equal(await get('pickers'), 2)

    await edit('保存後の編集')
    await page.click('#palette [data-key=E]')
    for (const [width, warning] of [
      [1024, '自動復旧用に保存できませんでした。'],
      [800, '復旧データまたはバックアップを更新できませんでした。']
    ]) {
      await page.evaluate(message => warnStorage(message, new DOMException('', 'QuotaExceededError')), warning)
      await checkStateLayoutAt('未保存', width)
      assert.ok(await page.locator('#storageWarning').evaluate(el =>
        el.clientWidth > 0 && el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
        `${width}px: 容量不足の警告が欠けずに表示される`)
    }

    page.once('dialog', dialog => dialog.dismiss())
    await save('newBoard')
    assert.equal(await page.textContent('#boardName'), '定例会議.ofbd')
    page.once('dialog', dialog => dialog.accept())
    await save('newBoard')
    await page.waitForFunction(() => byId('boardName').textContent === '無題のボード')
    await save('openSampleBoard')
    assert.equal(await page.textContent('#boardName'), 'サンプルボード')
  } finally {
    await context.close()
  }
}

async function overwriteImageFileTest(browser, url) {
  const context = await browser.newContext({ offline: true })
  try {
    const page = await context.newPage()
    await page.goto(url)
    await page.evaluate(async () => {
      const surface = document.createElement('canvas')
      surface.width = 16
      surface.height = 12
      const g = surface.getContext('2d')
      g.fillStyle = '#6444a2'
      g.fillRect(0, 0, 16, 12)
      const image = await new Promise(resolve => surface.toBlob(resolve))
      await importImages([image], { x: 20, y: 20 })
      let stored = await encodeOfbd(board.snapshot(), currentOfbdSettings())
      // FileSystemFileHandle の元ファイルが更新されると、以前の File は読めない。
      let generation = 0
      const snapshot = (blob, captured) => {
        const slice = blob.slice.bind(blob), bytes = blob.arrayBuffer.bind(blob)
        blob.slice = (...args) => snapshot(slice(...args), captured)
        blob.arrayBuffer = async () => {
          if (captured !== generation) throw new DOMException('obsolete snapshot', 'NotReadableError')
          return bytes()
        }
        return blob
      }
      window.readWriteCount = () => generation
      window.showOpenFilePicker = async () => [{
        async getFile() { return snapshot(stored.slice(), generation) },
        async requestPermission() { return 'granted' },
        async createWritable() {
          let pending
          return { async write(file) { pending = file }, async close() { stored = pending; generation++ } }
        }
      }]
      // 読み込む側が取り込み時の画像を再利用しないよう、別ボードに切り替える。
      board.load([])
      imageRefs.clear()
      syncBoard()
      resetManualSave(true)
    })
    await page.click('#file')
    await page.click('#openBoard')
    await page.waitForFunction(() => !ofbdBusy && byId('saveState').textContent === '保存済み')
    for (const expected of [1, 2]) {
      await page.click('#file')
      await page.click('#writeBoard')
      await page.waitForFunction(expected => !ofbdBusy && readWriteCount() === expected, expected)
    }
    await page.click('#file')
    await page.click('#openBoard')
    await page.waitForFunction(() => !ofbdBusy && byId('status').textContent === 'ボードを開きました')
    assert.ok(await page.evaluate(() => items.some(i => i.asset && imageBitmaps.has(i.asset))))
  } finally {
    await context.close()
  }
}
