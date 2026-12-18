'use strict'

// Run on Windows after npm run build. Measures sampled RSS of CDP-listed processes.
const { execFileSync, spawn } = require('node:child_process')
const { resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright-core')

function sample(pids) {
  const script = [
    '$ids = @(' + pids.join(',') + ')',
    'while ($true) {',
    '  $sum = (Get-Process -Id $ids -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum',
    '  [Console]::WriteLine($sum)',
    '  Start-Sleep -Milliseconds 25',
    '}'
  ].join('\n')
  const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true })
  let buffer = '', maximum = 0, observations = 0, baseline = 0
  const started = new Promise((ok, fail) => {
    proc.on('error', fail)
    proc.once('exit', () => { if (!observations) fail(Error('RSS sampler did not start')) })
    proc.stdout.on('data', bytes => {
      buffer += bytes.toString()
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop()
      for (const line of lines) {
        const value = Number(line)
        if (!(value > 0)) continue
        if (!observations) {
          baseline = value
          ok()
        }
        maximum = Math.max(maximum, value)
        observations++
      }
    })
  })
  return { started, stop() { proc.kill(); return { baseline, maximum, observations } } }
}

async function run(channel) {
  const browser = await chromium.launch({ channel })
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL(resolve('dist/offboard.html')).href)
    const total = await page.evaluate(async () => {
      let bytes = 0
      let seed = 123456789
      for (let i = 0; i < 5; i++) {
        const el = document.createElement('canvas')
        el.width = 2440
        el.height = 2300
        const g = el.getContext('2d'), pixels = g.createImageData(el.width, el.height)
        for (let j = 0; j < pixels.data.length; j += 4) {
          seed ^= seed << 13
          seed ^= seed >>> 17
          seed ^= seed << 5
          pixels.data[j] = seed & 255
          pixels.data[j + 1] = (seed >>> 8) & 255
          pixels.data[j + 2] = (seed >>> 16) & 255
          pixels.data[j + 3] = 255
        }
        g.putImageData(pixels, 0, 0)
        const asset = await new Promise(resolve => el.toBlob(resolve))
        bytes += asset.size
        el.width = el.height = 1
        await importImages([asset], { x: i * 100, y: 0 })
      }
      if (items.filter(i => i.asset).length !== 5 || imageBitmaps.size !== 5)
        throw Error('Five distinct images were not imported')
      return bytes
    })
    if (total < 90_000_000 || total > 100_000_000) throw Error('Unexpected workload size')
    const cdp = await browser.newBrowserCDPSession()
    const pids = (await cdp.send('SystemInfo.getProcessInfo')).processInfo.map(p => p.id).filter(Number.isSafeInteger)
    const phase = async action => {
      const sampler = sample(pids)
      let result, rss
      try {
        await sampler.started
        result = await page.evaluate(action)
      } finally {
        rss = sampler.stop()
      }
      return { ...result, rss }
    }
    const write = await phase(async () => {
      const start = performance.now()
      window.measuredFile = await encodeOfbd(board.snapshot(), currentOfbdSettings())
      return { bytes: measuredFile.size, ms: performance.now() - start }
    })
    await page.evaluate(() => {
      board.load([])
      imageRefs.clear()
      syncBoard()
      if (imageBitmaps.size) throw Error('Image cache was not cleared')
    })
    const read = await phase(async () => {
      const start = performance.now()
      const loaded = await decodeOfbd(measuredFile)
      const ms = performance.now() - start
      if (loaded.assets.size !== 5 || loaded.bitmaps.size !== 5) throw Error('Expected five cold decodes')
      for (const bitmap of loaded.bitmaps.values()) bitmap.close()
      return { ms }
    })
    console.log(JSON.stringify({ channel, version: browser.version(), sourceBytes: total, write, read }))
  } finally {
    await browser.close()
  }
}

if (process.platform !== 'win32') throw Error('This measurement uses Windows working set counters')
execFileSync(process.execPath, ['scripts/build.mjs'])
;(async () => {
  for (const channel of ['chrome', 'msedge']) await run(channel)
})().catch(error => {
  console.error(error)
  process.exitCode = 1
})
