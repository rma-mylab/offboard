import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const inputs = ['src/index.html', 'src/style.css', 'src/board.js', 'src/view.js', 'src/drawing.js', 'src/edit.js', 'src/areas.js', 'src/app.js', 'src/ui.js', 'src/colors.js', 'src/rich.js', 'src/inline.js', 'src/image-format.js', 'src/images.js', 'src/zip.js', 'src/ofbd-schema.js', 'src/ofbd.js', 'src/recovery.js', 'src/output.js', 'src/presentation.js', 'src/logo.svg', 'LICENSE']
const [template, css, model, view, drawing, editing, areas, app, ui, colors, rich, inline, imageFormat, images, zip, ofbdSchema, ofbd, recovery, output, presentation, logo, license] = await Promise.all(inputs.map(async path =>
  (await readFile(new URL(path, root), 'utf8')).replace(/\r\n?/g, '\n')
))
const js = [model, view, drawing, editing, areas, app, colors, rich, inline, imageFormat, images, zip, ofbdSchema, ofbd, recovery, output, presentation, ui].join('\n;\n')
const hash = text => createHash('sha256').update(text).digest('base64')
if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw Error('Unsafe inline closing tag')
const fields = {
  policy: [
    "default-src 'none'", "base-uri 'none'", "form-action 'none'",
    "connect-src 'none'", "object-src 'none'", "worker-src 'none'",
    "script-src 'sha256-" + hash(js) + "'",
    "style-src 'sha256-" + hash(css) + "'"
  ].join('; '),
  css, js, logo,
  authorIcon: (await readFile(new URL('src/author-icon.webp', root))).toString('base64'),
  license: license.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
}
const html = template.replace(/@@(\w+)@@/g, (_, key) => {
  if (!Object.hasOwn(fields, key)) throw Error('Unknown template field: ' + key)
  const value = fields[key]
  delete fields[key]
  return value
})
if (Object.keys(fields).length) throw Error('Missing template field')
await mkdir(new URL('dist/', root), { recursive: true })
await writeFile(new URL('dist/offboard.html', root), html)
console.log('dist/offboard.html  SHA-256 (base64) ' + hash(html))
