'use strict'

// Version 1 uses a bounded ZIP32 STORE profile. The original images are already compressed.
const zipEncoder = new TextEncoder()
const ZIP_MAX = 110_000_000
const ZIP_ENTRIES = 1027
const ZIP_NAME = /^(?:manifest\.json|board\.json|preview\.png|assets\/[a-f0-9]{64}\.(?:png|jpg|webp))$/
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
  return n
})
function zipCheck(ok) {
  if (!ok) throw Error('対応する .ofbd ZIP 形式ではないか、ファイルが破損しています')
}
async function zipCRC(blob) {
  let crc = 0xffffffff
  for await (const chunk of blob.stream()) {
    for (const byte of chunk) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]
  }
  return (crc ^ 0xffffffff) >>> 0
}
function zipHeader(size, name, fields) {
  const bytes = new Uint8Array(size + name.length)
  const view = new DataView(bytes.buffer)
  for (const [offset, value, wide] of fields) {
    if (wide) view.setUint32(offset, value, true)
    else view.setUint16(offset, value, true)
  }
  bytes.set(name, size)
  return bytes
}
async function writeStoredZip(entries, { namePattern = ZIP_NAME, utf8 = false, check = zipCheck } = {}) {
  check(entries.size > 0 && entries.size <= ZIP_ENTRIES)
  const local = [], directory = []
  const flags = utf8 ? 0x0800 : 0
  let offset = 0, directorySize = 0
  for (const [path, blob] of entries) {
    check(namePattern.test(path) && blob.size > 0)
    const name = zipEncoder.encode(path)
    check(offset + blob.size + name.length + 30 <= ZIP_MAX)
    const crc = await zipCRC(blob)
    local.push(zipHeader(30, name, [
      [0, 0x04034b50, true], [4, 20], [6, flags], [12, 33], [14, crc, true],
      [18, blob.size, true], [22, blob.size, true], [26, name.length]
    ]), blob)
    directory.push(zipHeader(46, name, [
      [0, 0x02014b50, true], [4, 20], [6, 20], [8, flags], [14, 33], [16, crc, true],
      [20, blob.size, true], [24, blob.size, true], [28, name.length], [42, offset, true]
    ]))
    offset += 30 + name.length + blob.size
    directorySize += 46 + name.length
  }
  check(offset + directorySize + 22 <= ZIP_MAX)
  const end = zipHeader(22, new Uint8Array(), [
    [0, 0x06054b50, true], [8, entries.size], [10, entries.size],
    [12, directorySize, true], [16, offset, true]
  ])
  return new Blob([...local, ...directory, end], { type: 'application/zip' })
}
async function readStoredZip(blob) {
  zipCheck(blob.size >= 22 && blob.size <= ZIP_MAX)
  const end = new DataView(await blob.slice(-22).arrayBuffer())
  const count = end.getUint16(10, true)
  const size = end.getUint32(12, true)
  const start = end.getUint32(16, true)
  zipCheck(end.getUint32(0, true) === 0x06054b50 && end.getUint32(4, true) === 0 &&
    end.getUint16(8, true) === count && end.getUint16(20, true) === 0 && count > 0 &&
    count <= ZIP_ENTRIES && size <= count * 128 && start + size === blob.size - 22)
  const bytes = new Uint8Array(await blob.slice(start, start + size).arrayBuffer())
  const dir = new DataView(bytes.buffer)
  const entries = new Map()
  let p = 0, offset = 0
  for (let i = 0; i < count; i++) {
    zipCheck(p + 46 <= size)
    const nameLength = dir.getUint16(p + 28, true)
    const length = dir.getUint32(p + 24, true)
    const crc = dir.getUint32(p + 16, true)
    const dataStart = offset + 30 + nameLength
    zipCheck(dir.getUint32(p, true) === 0x02014b50 && dir.getUint16(p + 6, true) <= 20 &&
      dir.getUint32(p + 8, true) === 0 && dir.getUint32(p + 20, true) === length && length > 0 &&
      dir.getUint32(p + 30, true) === 0 && dir.getUint16(p + 34, true) === 0 &&
      dir.getUint32(p + 42, true) === offset && nameLength <= 82 &&
      p + 46 + nameLength <= size && dataStart + length <= start)
    const nameBytes = bytes.subarray(p + 46, p + 46 + nameLength)
    // Match the literal ASCII path, including its first byte.
    zipCheck(nameBytes.every(byte => byte >= 0x21 && byte <= 0x7e))
    const name = String.fromCharCode(...nameBytes)
    zipCheck(ZIP_NAME.test(name) && !entries.has(name))
    const header = new Uint8Array(await blob.slice(offset, dataStart).arrayBuffer())
    const local = new DataView(header.buffer)
    zipCheck(local.getUint32(0, true) === 0x04034b50 &&
      local.getUint16(4, true) === dir.getUint16(p + 6, true) && local.getUint32(6, true) === 0 &&
      local.getUint32(10, true) === dir.getUint32(p + 12, true) && local.getUint32(14, true) === crc &&
      local.getUint32(18, true) === length && local.getUint32(22, true) === length &&
      local.getUint16(26, true) === nameLength && local.getUint16(28, true) === 0 &&
      header.subarray(30).every((byte, j) => byte === bytes[p + 46 + j]))
    entries.set(name, { blob: blob.slice(dataStart, dataStart + length), crc })
    offset = dataStart + length
    p += 46 + nameLength
  }
  zipCheck(p === size && offset === start)
  return entries
}
