'use strict'

const OFBD_ASSETS = 1024
const OFBD_JSON = 8_000_000
const OFBD_MANIFEST = 512_000
const OFBD_PREVIEW = 1_000_000
const OFBD_JSON_DEPTH = 16
const ofbdNumber = (min, max) => v => Number.isFinite(v) && v >= min && v <= max
const ofbdEnum = (...values) => v => values.includes(v)
const ofbdString = max => v => typeof v === 'string' && v.length <= max
const ofbdId = v => typeof v === 'string' && /^[\w-]{1,128}$/.test(v)
const ofbdColor = v => typeof v === 'string' && /^#[a-f0-9]{6}$/i.test(v)
const ofbdHash = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const ofbdBool = v => typeof v === 'boolean'
const ofbdNullable = valid => v => v === null || valid(v)
const ofbdCoord = ofbdNumber(-1e12, 1e12)
const ofbdExtent = ofbdNumber(0, 1e12)
const ofbdPercent = ofbdNumber(0, 100)
const ofbdInteger = (min, max) => v => Number.isSafeInteger(v) && v >= min && v <= max

function ofbdCheck(ok, message = 'ボードデータが .ofbd v1 の形式と一致しません') {
  if (!ok) throw Error(message)
}

function parseOfbdJson(text) {
  const containers = []
  // Check nesting and member names before JSON.parse discards repeated keys.
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '{' || char === '[') {
      ofbdCheck(containers.length < OFBD_JSON_DEPTH, 'JSON の入れ子が上限を超えています')
      containers.push(char === '{' ? new Set() : null)
    } else if (char === '}' || char === ']') {
      containers.pop()
    } else if (char === '"') {
      const start = i++
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++
        i++
      }
      const keys = containers.at(-1)
      if (!keys) continue
      let next = i + 1
      while (next < text.length && ' \t\r\n'.includes(text[next])) next++
      if (text[next] !== ':') continue
      const key = JSON.parse(text.slice(start, i + 1))
      ofbdCheck(!keys.has(key), 'JSON に重複した項目名があります')
      keys.add(key)
    }
  }
  return JSON.parse(text)
}

function ofbdRecord(value, required, optional = {}) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(required).every(([k, valid]) => Object.hasOwn(value, k) && valid(value[k])) &&
    Object.keys(value).every(k => Object.hasOwn(required, k) ||
      (Object.hasOwn(optional, k) && optional[k](value[k])))
}
function ofbdTextStyle(value) {
  return ofbdRecord(value, {
    font: ofbdEnum('sans-serif', 'serif', 'monospace', 'Meiryo', 'Yu Gothic', 'Yu Mincho', 'Arial'),
    size: ofbdNumber(8, 120), color: ofbdColor, spacing: ofbdNumber(1, 4),
    indent: ofbdNumber(0, 8), list: ofbdEnum('', 'dot', 'number')
  }, {
    marker: ofbdNullable(ofbdColor), bold: ofbdBool, italic: ofbdBool, underline: ofbdBool, strike: ofbdBool
  })
}
function ofbdRich(value, length) {
  return ofbdRecord(value, {
    base: ofbdTextStyle,
    box: v => ofbdRecord(v, {
      align: ofbdEnum('left', 'center', 'right'), vertical: ofbdEnum('top', 'middle', 'bottom'),
      padding: ofbdNumber(0, 80)
    }),
    runs: runs => {
      if (!Array.isArray(runs) || runs.length > length) return false
      let end = 0
      for (const run of runs) {
        if (!ofbdRecord(run, { start: n => n === end, end: ofbdInteger(end + 1, length), style: ofbdTextStyle }))
          return false
        end = run.end
      }
      return end === length
    }
  })
}
function ofbdLineFormat(value) {
  return ofbdRecord(value, {
    stroke: ofbdColor, fill: ofbdColor, solid: ofbdBool, line: ofbdBool,
    weight: ofbdNumber(0, 200), dash: ofbdEnum('実線', '破線', '点線'), fade: ofbdPercent,
    radius: ofbdNumber(0, 500), tip: ofbdEnum('三角', '開き', '丸')
  })
}
const ofbdPoint = v => ofbdRecord(v, { x: ofbdCoord, y: ofbdCoord })
const ofbdPort = ofbdNullable(v => ofbdRecord(v, { targetId: ofbdId, side: ofbdEnum('top','bottom','left','right') }))
const ofbdCrop = ofbdNullable(v => Array.isArray(v) && v.length === 4 && v.every(ofbdPercent) &&
  v[0] + v[2] < 100 && v[1] + v[3] < 100)
const ofbdRef = ofbdNullable(ofbdId)
const ofbdMeta = v => ofbdRecord(v, {
  name: ofbdString(200), background: ofbdColor, guide: ofbdEnum('none', 'dots', 'grid'),
  view: p => ofbdRecord(p, { x: ofbdCoord, y: ofbdCoord, zoom: ofbdNumber(.05, 32) })
})

function ofbdItem(item) {
  const required = { id: ofbdId, type: () => true, z: ofbdInteger(-1e12, 1e12),
    x: ofbdCoord, y: ofbdCoord, w: ofbdExtent, h: ofbdExtent }
  const optional = { areaId: ofbdRef, groupId: ofbdRef, angle: ofbdCoord,
    lock: ofbdEnum(null, 'full', 'position'), ink: ofbdColor }
  const textFields = { text: ofbdString(10_000), rich: v => ofbdRich(v, item.text?.length || 0) }
  switch (item?.type) {
    case 'area':
      Object.assign(optional, { text: ofbdString(10_000), parentAreaId: ofbdRef,
        headingAlign: ofbdEnum('left', 'center', 'right'),
        fill: ofbdColor, border: ofbdColor, transparency: ofbdPercent,
        weight: ofbdNumber(0, 12), dash: ofbdEnum('solid', 'dash', 'dot'),
        points: v => Array.isArray(v) && v.length === 1 && v.every(ofbdPoint) })
      break
    case 'group':
      optional.name = ofbdString(10_000)
      break
    case 'card':
    case 'text':
    case 'sticky':
      Object.assign(optional, textFields)
      if (item.type !== 'card') required.rich = textFields.rich
      if (item.type === 'sticky') required.paper = ofbdColor
      break
    case 'image':
      required.assetId = ofbdHash
      Object.assign(optional, { crop: ofbdCrop, flipX: ofbdBool, flipY: ofbdBool, opacity: ofbdPercent })
      if (!(item.w > 0 && item.h > 0)) return false
      break
    case 'connector':
    case 'drawing': {
      const line = item.type === 'connector'
      Object.assign(required, { kind: line ? ofbdEnum('L','A','both') :
        ofbdEnum('R','O','P','round','triangle','diamond','poly','bubble'),
        format: ofbdLineFormat, points: v => Array.isArray(v) && v.every(ofbdPoint) &&
          (line ? v.length === 2 : item.kind === 'P' ? v.length > 0 && v.length <= 200_000 :
            v.length === (item.kind === 'poly' ? 3 : 2)) })
      Object.assign(optional, textFields)
      if (item.text) required.rich = textFields.rich
      if (line) Object.assign(optional, { start: ofbdPort, end: ofbdPort })
      else optional.locked = ofbdBool
      break
    }
    default: return false
  }
  return ofbdRecord(item, required, optional)
}

function ofbdBoard(v) {
  return ofbdRecord(v, {
    settings: ofbdMeta,
    items: list => Array.isArray(list) && list.length <= 10_000 && list.every(ofbdItem)
  })
}
function ofbdAsset(v) {
  return ofbdRecord(v, {
    id: ofbdHash, type: ofbdEnum('image/png','image/jpeg','image/webp'),
    bytes: ofbdInteger(1, IMAGE_MAX_BYTES), w: ofbdInteger(1, IMAGE_MAX_SIDE),
    h: ofbdInteger(1, IMAGE_MAX_SIDE)
  }) && v.w * v.h <= IMAGE_MAX_PIXELS
}
