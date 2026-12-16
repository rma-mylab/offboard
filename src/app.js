'use strict'
const statusLine = document.querySelector('#status')
let blocked = false
document.addEventListener('securitypolicyviolation', () => {
  blocked = true
  statusLine.textContent = 'セキュリティ設定により処理を遮断しました'
})
const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const input = document.querySelector('input')
const board = new Board()
const card = board.create('card', { z: 0, text: '' })
board.load([card])
function render() {
  const { text } = board.get(card.id)
  const { width, height } = canvas.getBoundingClientRect()
  const scale = Math.min(2, window.devicePixelRatio)
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  ctx.scale(scale, scale)
  const w = Math.min(360, width * .94)
  ctx.translate(width / 2, height / 2)
  ctx.fillStyle = '#dbeafe'
  ctx.beginPath()
  ctx.roundRect(-w / 2, -92, w, 108, 14)
  ctx.fill()
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = '#1e40af'
  ctx.font = '600 21px system-ui'
  ctx.fillText(text || '最初のメモ', 0, -38, w - 32)
  canvas.setAttribute('aria-label', text || '最初のメモ')
}
function commit() {
  if (input.value !== board.get(card.id).text) {
    board.edit({ update: [{ ...card, text: input.value }] })
  }
  render()
  if (!blocked) statusLine.textContent = 'キャンバスに反映しました'
}
let composing = false
input.addEventListener('compositionstart', () => { composing = true })
input.addEventListener('compositionend', () => { composing = false })
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && !composing) commit()
})
document.querySelector('#draw').onclick = commit
const dialog = document.querySelector('dialog')
document.querySelector('#about').onclick = () => dialog.showModal()
document.querySelector('#close').onclick = () => dialog.close()
new ResizeObserver(render).observe(canvas)
render()
statusLine.textContent = '起動完了'
