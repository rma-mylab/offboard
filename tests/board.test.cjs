const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Board } = require('../src/board.js')

const a = { id: 'a', type: 'area', z: 0 }
const b = { id: 'b', type: 'area', z: 1, parentAreaId: 'a' }
const g = { id: 'g', type: 'group', z: 2, areaId: 'b' }
const h = { id: 'h', type: 'group', z: 3, groupId: 'g' }
const card = { id: 'c', type: 'card', z: 4, groupId: 'h', x: 0 }
const other = { id: 'd', type: 'card', z: 5 }
const line = { id: 'l', type: 'connector', z: 6,
  start: { targetId: 'c', side: 'right' }, end: { targetId: 'd', side: 'left' } }
const records = [a, b, g, h, card, other, line]

test('新規IDは一意で、保存用データと履歴を外部の変更から守る', () => {
  const board = new Board()
  const first = board.create('card', { z: 0, style: { size: 10 } })
  const second = board.create('card', { z: 1, id: first.id })
  assert.notEqual(first.id, second.id)
  board.edit({ add: [second, first] })
  first.style.size = 20
  board.get(first.id).style.size = 30
  board.snapshot()[0].style.size = 40
  board.undo()
  board.redo()
  assert.equal(board.snapshot()[0].style.size, 10)
  assert.equal(board.snapshot()[0].id, first.id)
})

test('一括変更は1操作。保存は両履歴を維持し、読込はIDと関係だけを復元する', () => {
  const board = new Board()
  board.edit({ add: [...records].reverse() })
  board.edit({ update: [{ ...card, z: 5, x: 42 }, { ...other, z: 4 }, { ...line, end: null }] })
  const edited = board.snapshot()
  assert.equal(edited[4].id, 'd')
  board.undo()
  const saved = board.snapshot()
  assert.deepEqual(saved, records)
  assert.ok(board.redo())
  assert.deepEqual(board.snapshot(), edited)
  board.undo()
  board.load(JSON.parse(JSON.stringify(saved)))
  assert.deepEqual(board.snapshot(), records)
  assert.equal(board.undo(), false)
  assert.equal(board.redo(), false)
})

test('101操作のうち直近100件だけを往復できる', () => {
  const board = new Board()
  board.load([card, h, g, a, b])
  for (let x = 1; x <= 101; x++) board.edit({ update: [{ ...card, x }] })
  for (let i = 0; i < 100; i++) assert.ok(board.undo())
  assert.equal(board.undo(), false)
  assert.equal(board.get('c').x, 1)
  for (let i = 0; i < 100; i++) assert.ok(board.redo())
  assert.equal(board.redo(), false)
  assert.equal(board.get('c').x, 101)
})

test('不正な編集・読込は全体を拒否し、現在状態とRedoを維持する', () => {
  const board = new Board()
  board.load(records)
  board.edit({ remove: ['l', 'd'] })
  board.undo()
  for (const update of [
    { ...a, parentAreaId: 'b' }, { ...b, parentAreaId: 'c' }, { ...g, groupId: 'h' },
    { ...card, groupId: 'a' }, { ...card, areaId: 'g' }, { ...card, z: 0 },
    { ...line, start: { targetId: 'x', side: 'top' } },
    { ...line, end: { targetId: 'l', side: 'left' } },
    { ...line, end: { targetId: 'c', side: 'center' } }
  ]) assert.throws(() => board.edit({ update: [update], add: [board.create('card', { z: 7 })] }))
  assert.throws(() => board.edit({ remove: ['c'] }))
  assert.throws(() => board.edit({ add: [a] }))
  assert.throws(() => board.load([...records, a]))
  const areas = Array.from({ length: 6 }, (_, z) =>
    ({ type: 'area', id: String(z), z, parentAreaId: z ? String(z - 1) : null }))
  assert.throws(() => board.load(areas))
  assert.deepEqual(board.snapshot(), records)
  assert.ok(board.redo())
  assert.equal(board.get('d'), undefined)
  board.load(areas.slice(0, 5))
})

test('画像は共有し、削除を取り消せる。分岐時に古いRedoを破棄する', () => {
  const board = new Board()
  const asset = new Blob(['test'])
  const image = board.create('image', { z: 0, asset })
  board.edit({ add: [image, board.create('image', { z: 1, asset })] })
  const crop = [25, 0, 0, 0]
  board.edit({ update: [{ ...image, crop, flipX: true, opacity: 55 }] })
  crop[0] = 99
  assert.deepEqual(board.get(image.id).crop, [25, 0, 0, 0])
  const replacement = new Blob(['replacement'])
  board.edit({ update: [{ ...board.get(image.id), asset: replacement, crop: null }] })
  board.edit({ remove: [image.id] })
  board.undo()
  assert.equal(board.get(image.id).asset, replacement)
  board.undo()
  for (const item of board.snapshot()) assert.equal(item.asset, asset)
  assert.deepEqual(board.get(image.id).crop, [25, 0, 0, 0])
  board.edit({ remove: [image.id] })
  assert.equal(board.redo(), false)
})

test('履歴上限・分岐・読込で不要になった画像への強参照を解放する', async () => {
  const board = new Board()
  function insert() {
    const asset = new Blob(['test'])
    board.edit({ add: [{ id: 'img', type: 'image', asset, z: 9 }] })
    return new WeakRef(asset)
  }
  const expired = insert()
  board.edit({ remove: ['img'] })
  for (let z = 0; z < 100; z++) board.edit({ add: [board.create('card', { z: z + 10 })] })
  const branched = insert()
  board.undo()
  const retained = insert()
  board.edit({ remove: ['img'] })
  await new Promise(resolve => setImmediate(resolve))
  global.gc()
  assert.equal(expired.deref(), undefined)
  assert.equal(branched.deref(), undefined)
  assert.ok(retained.deref())
  board.load([])
  await new Promise(resolve => setImmediate(resolve))
  global.gc()
  assert.equal(retained.deref(), undefined)
})
