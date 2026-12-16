const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { readFileSync, mkdtempSync, copyFileSync, unlinkSync, rmdirSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')

function build() {
  execFileSync(process.execPath, ['scripts/build.mjs'])
  return readFileSync('dist/offboard.html')
}
const html = build()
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

for (const channel of ['chrome', 'msedge']) {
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
        if (request.url() !== url || request.resourceType() !== 'document') events.push(request.url())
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
      const canvas = page.locator('canvas')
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
      await page.reload()
      await t.test('パネル・テーマ・選択操作と編集履歴', () => panels(page))
      await t.test('ツールの固定・連続使用・入力保護', () => toolKeys(page))
      await t.test('集中モードと全画面', () => displayModes(page))
      await t.test('共通の画面部品と狭幅メニュー', () => layout(page))
      await page.setViewportSize({width:390,height:740})
      assert.equal(await canvas.getAttribute('aria-label'), '入力中')
      assert.equal(await page.locator('b').count(), 0)
      await page.waitForSelector('#properties', { state: 'hidden' })
      assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true)
      await page.click('#rightToggle')
      await page.waitForSelector('#properties')
      assert.ok((await canvas.boundingBox()).width > 300)
      await page.locator('#file').click()
      await page.locator('#about').click()
      assert.match(await page.locator('dialog p').textContent(), /2026 R\.Matsu/)
      assert.equal((await page.locator('pre').textContent()).trim(),
        readFileSync('LICENSE','utf8').replace(/\r\n/g,'\n').trim())
      await page.locator('#close').click()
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

async function navigation(page) {
  const view = () => page.evaluate(() => camera.view)
  const click = id => page.locator('#' + id).click()
  const box = await page.locator('canvas').boundingBox()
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
  const canvas = page.locator('canvas')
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
  await page.fill('#ink', '#123456')
  await click('undo')
  assert.equal(await page.inputValue('#ink'), '#1e40af')
  await click('redo')
  assert.equal(await page.inputValue('#ink'), '#123456')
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

async function toolKeys(page) {
  const press = key => page.keyboard.press(key)
  const active = () => page.locator('#palette [aria-pressed=true]').getAttribute('data-key')
  const canvas = page.locator('canvas')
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
  const canvas = page.locator('canvas')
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
