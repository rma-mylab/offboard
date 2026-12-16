const { chromium } = require('playwright')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { execFileSync } = require('node:child_process')
const root = path.resolve(process.argv[2])
const mixed = process.argv.includes('--mixed')
const revision = '3755f8dda82e57f47090db5253c9c595c5bb784b'
const read = file => execFileSync('git', ['-C', root, 'show', revision + ':' + file], {encoding:'utf8'})
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'offboard-render-'))
const imports = {}
for (const name of ['editor','geometry','palette','store','shapes','freehand']) {
  const source = read('packages/core/src/' + name + '.js')
    .replace(/from '\.\/(\w+)\.js'/g, "from 'qd-$1'")
  imports['qd-' + name] = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
}
const probe = fs.readFileSync(path.join(__dirname,'scene.js'),'utf8')
function build(engine) {
  const modules = engine === 'qd' ? '<!--' + read('LICENSE') + '--><script type="importmap">' +
    JSON.stringify({imports}) + '</script>' : ''
  const html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'">
<style>body{margin:0}main,canvas{position:absolute;inset:0;width:100%;height:100%}</style>
<main></main>${modules}<script type="module">
${modules ? "import {Editor} from 'qd-editor'" : "const Editor = null"}
${probe}</script>`
  const file = path.join(dir,engine+'.html')
  fs.writeFileSync(file,html)
  return pathToFileURL(file).href
}
const files = {qd:build('qd'),canvas:build('canvas')}
async function run(channel) {
  const browser = await chromium.launch({channel,headless:true})
  try {
    for (const count of [500,2000,10000]) {
      for (let trial=1; trial<=3; trial++) {
        for (const engine of trial===2 ? ['canvas','qd'] : ['qd','canvas']) {
          const page = await browser.newPage({offline:true,viewport:{width:1280,height:720},deviceScaleFactor:1})
          const errors = []
          page.on('pageerror', e=>errors.push(e.message))
          page.on('request', r=>{if (/^(https?|wss?):/.test(r.url())) errors.push('network')})
          page.on('console', m=>{if(m.type()==='error') errors.push(m.text())})
          await page.goto(files[engine]+'?n='+count+(mixed?'&mixed':''))
          if (errors.length) throw Error(errors.join())
          const result = await page.evaluate(()=>window.testScene())
          if (errors.length) throw Error(errors.join())
          console.log(JSON.stringify({channel,version:browser.version(),engine,count,trial,mixed,...result}))
          await page.close()
        }
      }
    }
  } finally { await browser.close() }
}
run('chrome').then(()=>run('msedge')).catch(e=>{console.error(e);process.exitCode=1})
