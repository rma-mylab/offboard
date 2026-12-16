const { chromium } = require('playwright-core')
const { pathToFileURL } = require('node:url')

async function run(channel) {
  const browser = await chromium.launch({ channel })
  try {
    const page = await browser.newPage({ offline: true })
    await page.goto(pathToFileURL('dist/offboard.html').href)
    for (const count of [500, 2000, 10000]) {
      const result = await page.evaluate(async count => {
        const surface = document.createElement('canvas')
        surface.width = 1280
        surface.height = 720
        document.body.append(surface)
        const context = surface.getContext('2d')
        const items = Array.from({ length: count }, (_, i) => ({
          type: 'card', text: '会議メモ ' + i, w: 160, h: 80,
          x: i % 100 * 180, y: Math.floor(i / 100) * 100
        }))
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
        const rates = []
        for (const mode of ['detail', 'full', 'simple', 'simple', 'full', 'detail']) {
          let start
          for (let i = 0; i <= 35; i++) {
            const now = await frame()
            if (i === 5) start = now
            if (i === 35) {
              rates.push(+(30000 / (now - start)).toFixed(1))
              break
            }
            const view = { x: 9000 + i * 3, y: count / 2,
              zoom: (mode === 'detail' ? 1 : .065) * (1 + .03 * Math.sin(i)) }
            paint(context, items, view, 1280, 720, { moving: mode !== 'full' })
          }
        }
        surface.remove()
        return rates
      }, count)
      console.log(channel, browser.version(), count, result)
    }
  } finally {
    await browser.close()
  }
}
run('chrome').then(() => run('msedge'))
