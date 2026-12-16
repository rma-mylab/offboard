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
      const input = page.getByRole('textbox')
      await input.fill('会議メモ')
      await input.dispatchEvent('compositionstart')
      await input.press('Enter')
      assert.ok((await pixels()) === initial, '変換中に反映された')
      await input.dispatchEvent('compositionend')
      await input.press('Enter')
      assert.ok((await pixels()) !== initial, '確定後も描画が変わらない')
      await input.fill('<b>議題</b>')
      await page.locator('#draw').click()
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
