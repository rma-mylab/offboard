'use strict'

const IMAGE_MAX_BYTES = 20_000_000
const IMAGE_MAX_SIDE = 8192
const IMAGE_MAX_PIXELS = 16_000_000
const pngCrcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let j = 0; j < 8; j++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0)
  return i
})

function validPngCrc(data, start, end) {
  let crc = 0xffffffff
  for (let p = start; p < end; p++) crc = (crc >>> 8) ^ pngCrcTable[(crc ^ data.getUint8(p)) & 255]
  return ((crc ^ 0xffffffff) >>> 0) === data.getUint32(end)
}

function checkImageSize(w, h) {
  if (!w || !h || w > IMAGE_MAX_SIDE || h > IMAGE_MAX_SIDE || w * h > IMAGE_MAX_PIXELS)
    throw Error('画像の寸法または画素数が上限を超えています')
}

// デコーダーを呼ぶ前に実形式、コンテナ境界と画像の寸法を調べる。
function inspectImage(bytes) {
  const d = new DataView(bytes)
  const n = d.byteLength
  const tag = (p, value) => p + value.length <= n &&
    [...value].every((c, j) => d.getUint8(p + j) === c.charCodeAt(0))
  const invalid = () => { throw Error('有効な PNG・JPEG・WebP ファイルを選択してください') }
  const animated = () => { throw Error('アニメーション画像には対応していません') }

  if (n >= 33 && d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a) {
    if (!tag(12, 'IHDR') || d.getUint32(8) !== 13 || !validPngCrc(d, 12, 29)) return invalid()
    const w = d.getUint32(16), h = d.getUint32(20)
    checkImageSize(w, h)
    let data = false
    for (let p = 33; p + 12 <= n;) {
      const size = d.getUint32(p)
      const end = p + 12 + size
      if (end > n || !validPngCrc(d, p + 4, end - 4) || tag(p + 4, 'IHDR')) return invalid()
      if (tag(p + 4, 'acTL')) return animated()
      if (tag(p + 4, 'IDAT')) data = true
      if (tag(p + 4, 'IEND')) return data && !size && end === n ? { type: 'image/png', w, h } : invalid()
      p = end
    }
  } else if (n >= 4 && d.getUint16(0) === 0xffd8 && d.getUint16(n - 2) === 0xffd9) {
    let frame
    for (let p = 2; p + 4 <= n;) {
      if (d.getUint8(p++) !== 0xff) return invalid()
      while (p < n && d.getUint8(p) === 0xff) p++
      if (p + 3 > n) return invalid()
      const marker = d.getUint8(p++)
      const size = d.getUint16(p)
      if (size < 2 || p + size > n) return invalid()
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        if (size < 8 || frame) return invalid()
        frame = { w: d.getUint16(p + 5), h: d.getUint16(p + 3) }
        checkImageSize(frame.w, frame.h)
      }
      if (marker === 0xda) return frame && p + size < n - 2 ? { type: 'image/jpeg', ...frame } : invalid()
      p += size
    }
  } else if (n >= 20 && tag(0, 'RIFF') && tag(8, 'WEBP') && d.getUint32(4, true) === n - 8) {
    let frame, p = 12
    const u24 = q => d.getUint16(q, true) + d.getUint8(q + 2) * 65536
    for (; p + 8 <= n;) {
      const size = d.getUint32(p + 4, true), q = p + 8
      const end = q + size + (size % 2)
      if (end > n) return invalid()
      if (tag(p, 'VP8X')) {
        if (p !== 12 || size !== 10) return invalid()
        if (d.getUint8(q) & 2) return animated()
        checkImageSize(1 + u24(q + 4), 1 + u24(q + 7))
      } else if (tag(p, 'ANIM') || tag(p, 'ANMF')) return animated()
      else if (tag(p, 'VP8 ') || tag(p, 'VP8L')) {
        if (frame) return invalid()
        if (tag(p, 'VP8 ')) {
          if (size < 10 || !tag(q + 3, '\x9d\x01\x2a')) return invalid()
          frame = { w: d.getUint16(q + 6, true) & 0x3fff, h: d.getUint16(q + 8, true) & 0x3fff }
        } else {
          if (size < 5 || d.getUint8(q) !== 0x2f) return invalid()
          const header = d.getUint32(q + 1, true)
          frame = { w: 1 + (header & 0x3fff), h: 1 + ((header >>> 14) & 0x3fff) }
        }
        checkImageSize(frame.w, frame.h)
      }
      p = end
    }
    if (frame && p === n) return { type: 'image/webp', ...frame }
  }
  return invalid()
}

async function identifyImage(file) {
  if (!file.size || file.size > IMAGE_MAX_BYTES) throw Error('画像は1枚20 MBまでです')
  const bytes = await file.arrayBuffer()
  const format = inspectImage(bytes)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const key = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('')
  return { ...format, key, bytes }
}
