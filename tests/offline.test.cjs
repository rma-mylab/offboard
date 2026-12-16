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
      assert.equal(await page.locator('header svg').isVisible(), true)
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
      await page.setViewportSize({width:390,height:740})
      assert.equal(await canvas.getAttribute('aria-label'), '<b>議題</b>')
      assert.equal(await page.locator('b').count(), 0)
      await page.locator('#about').click()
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
      canvas.dispatchEvent(new WheelEvent('wheel', { clientX: width / 2 + 100,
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
    canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: 5000, clientX: width / 2,
      clientY: canvas.getBoundingClientRect().top + height / 2 }))
  })
  await page.waitForFunction(() => frame === null && wheelStart !== null)
  assert.deepEqual(await page.evaluate(() => window.labels), [])
  await page.waitForFunction(() => window.labels.length === 3)
  assert.equal(await page.evaluate(() => camera.view.zoom), .05)
  assert.deepEqual(await page.evaluate(() => window.labels), ['議題', '参考資料', '<b>議題</b>'])
  assert.equal(await page.evaluate(() => zoomAt(camera.view, 0, 0, Infinity).zoom), 32)
}
