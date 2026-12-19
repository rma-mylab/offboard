'use strict'

// 画像本体は不変の Blob。編集可能な属性だけを複製し、履歴からも同じ Blob を参照する。
function copyItem(item) {
  const { asset, ...fields } = item
  const copy = structuredClone(fields)
  if (asset !== undefined) copy.asset = asset
  return copy
}

function validateBoard(items) {
  const layers = new Set()
  const checked = new Set()
  for (const item of items.values()) {
    const { id, type, z, groupId, areaId, parentAreaId, start, end, asset } = item
    if (typeof id !== 'string' || !id.trim() || typeof type !== 'string' || !type.trim())
      throw Error('Invalid identity')
    if (!Number.isSafeInteger(z) || layers.has(z)) throw Error('Invalid layer')
    layers.add(z)
    if (type === 'image' ? !(asset instanceof Blob) : asset != null) throw Error('Invalid asset')

    if (type === 'area') {
      if (groupId != null || areaId != null) throw Error('Invalid area membership')
      let depth = 1
      let parent = parentAreaId
      while (parent != null) {
        const area = items.get(parent)
        if (area?.type !== 'area' || ++depth > 5) throw Error('Invalid area hierarchy')
        parent = area.parentAreaId
      }
    } else {
      if (parentAreaId != null || (areaId != null && items.get(areaId)?.type !== 'area'))
        throw Error('Invalid area reference')
    }

    // 深い入れ子でも再帰せず、検査済みの祖先で打ち切る。
    const path = new Set()
    let group = groupId
    while (group != null && !checked.has(group)) {
      const parent = items.get(group)
      if (parent?.type !== 'group' || path.has(group)) throw Error('Invalid group hierarchy')
      path.add(group)
      group = parent.groupId
    }
    for (const key of path) checked.add(key)

    for (const point of [start, end]) {
      if (point == null) continue
      const target = items.get(point.targetId)
      if (type !== 'connector' || !target || ['connector', 'area', 'group'].includes(target.type)
          || !['top', 'bottom', 'left', 'right'].includes(point.side))
        throw Error('Invalid connection')
    }
  }
}

class Board {
  #items = new Map()
  #past = []
  #future = []
  #revision = 0
  #sequence = 0

  get revision() { return this.#revision }

  create(type, fields = {}) {
    return { ...fields, type, id: crypto.randomUUID() }
  }

  get(id) {
    const item = this.#items.get(id)
    return item && copyItem(item)
  }

  snapshot() {
    return [...this.#items.values()].sort((a, b) => a.z - b.z).map(copyItem)
  }

  load(records) {
    if (!Array.isArray(records)) throw Error('Invalid board')
    const next = new Map()
    for (const record of records) {
      const item = copyItem(record)
      if (next.has(item.id)) throw Error('Duplicate ID')
      next.set(item.id, item)
    }
    validateBoard(next)
    this.#items = next
    this.#past = []
    this.#future = []
    this.#revision = ++this.#sequence
  }

  edit({ add = [], update = [], remove = [] }) {
    const next = new Map(this.#items)
    const changes = new Map()
    const change = (id, after, inserting) => {
      const before = this.#items.get(id)
      if (changes.has(id) || inserting === Boolean(before)) throw Error('Invalid edit ID')
      if (after && before && before.type !== after.type) throw Error('Invalid type change')
      changes.set(id, { before, after })
      if (after) next.set(id, after)
      else next.delete(id)
    }
    for (const item of add) change(item.id, copyItem(item), true)
    for (const item of update) change(item.id, copyItem(item), false)
    for (const id of remove) change(id, undefined, false)
    if (!changes.size) return false
    validateBoard(next)
    this.#items = next
    this.#past.push({ changes, before: this.#revision, after: ++this.#sequence })
    this.#revision = this.#sequence
    if (this.#past.length > 100) this.#past.shift()
    this.#future = []
    return true
  }

  #replay(from, to, version) {
    const entry = from.pop()
    if (!entry) return false
    for (const [id, change] of entry.changes) {
      if (change[version]) this.#items.set(id, change[version])
      else this.#items.delete(id)
    }
    this.#revision = entry[version]
    to.push(entry)
    return true
  }

  get canUndo() { return this.#past.length > 0 }
  get canRedo() { return this.#future.length > 0 }
  undo() { return this.#replay(this.#past, this.#future, 'before') }
  redo() { return this.#replay(this.#future, this.#past, 'after') }
}

if (typeof module !== 'undefined') module.exports = { Board }
