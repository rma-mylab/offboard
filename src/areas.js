const isArea=i=>i?.type==='area'
const areaLabel = area => area.text || '無題のエリア'
const AREA_HEADING_FONT = '600 21px system-ui'

function areaHeading(area) {
  const align = area.headingAlign ?? 'center'
  const inset = Math.min(16, area.w / 2)
  const left = area.x + inset, right = area.x + area.w - inset
  const x = align === 'left' ? left : align === 'right' ? right : (left + right) / 2
  return { align, x, y: area.y + 26, width: Math.max(1, right - left) }
}

function areaHeadingHit(area, point) {
  if (!area.text) return false
  const { align, x, y, width } = areaHeading(area)
  if (Math.abs(point.y - y) > 13) return false
  ctx.save()
  ctx.font = AREA_HEADING_FONT
  const textWidth = Math.min(width, ctx.measureText(area.text).width)
  ctx.restore()
  const left = align === 'left' ? x : align === 'right' ? x - textWidth : x - textWidth / 2
  return point.x >= left && point.x <= left + textWidth
}

const areaNameInput = document.getElementById('areaNameInput')
const panelAreaName = document.querySelector('[data-area=text]')
let areaNameTarget, areaNameChange = 0

function hasAreaNameDraft() {
  const field = areaNameTarget ? areaNameInput : panelAreaName
  if (!areaNameTarget && document.activeElement !== field) return false
  const area = board.get(areaNameTarget ?? field.dataset.owner)
  return isArea(area) && field.value.trim() !== (area.text ?? '')
}

function applyAreaNameEdit() {
  finishAreaNameEdit(true, true)
  if (document.activeElement === panelAreaName && hasAreaNameDraft()) {
    panelAreaName.onchange()
  }
}

function discardAreaNameEdit() {
  finishAreaNameEdit(false)
  if (document.activeElement === panelAreaName) {
    panelAreaName.value = board.get(panelAreaName.dataset.owner)?.text ?? ''
  }
}

function positionAreaNameEditor() {
  if (!areaNameTarget) return
  const area = board.get(areaNameTarget)
  if (!isArea(area)) return finishAreaNameEdit(false)
  const heading = areaHeading(area)
  const point = turn(area, heading)
  const view = camera.view
  const x = width / 2 + (point.x - view.x) * view.zoom
  const y = height / 2 + (point.y - view.y) * view.zoom
  const inputWidth = Math.min(width, Math.max(80, heading.width * view.zoom + 8))
  const offset = heading.align === 'left' ? 4 : heading.align === 'right' ? inputWidth - 4 : inputWidth / 2
  Object.assign(areaNameInput.style, {
    width: inputWidth + 'px',
    left: Math.max(0, Math.min(width - inputWidth, x - offset)) + 'px',
    top: Math.max(0, Math.min(height - areaNameInput.offsetHeight, y - areaNameInput.offsetHeight / 2)) + 'px',
    textAlign: heading.align
  })
}

function beginAreaNameEdit(area) {
  if (fullyLocked(area) || composing) return
  if (draftEdited) return continueTextDraft()
  endTextEditing()
  selectItems([area])
  areaNameTarget = area.id
  areaNameInput.value = area.text
  areaNameInput.hidden = false
  positionAreaNameEditor()
  areaNameInput.focus({ preventScroll: true })
  areaNameInput.select()
  refresh()
}

function finishAreaNameEdit(apply, restoreFocus = false) {
  if (!areaNameTarget) return
  const area = board.get(areaNameTarget)
  const value = areaNameInput.value.trim()
  areaNameTarget = undefined
  areaNameInput.hidden = true
  if (apply && isArea(area) && !fullyLocked(area)) updateAreaField(area, 'text', value)
  if (restoreFocus) canvas.focus({ preventScroll: true })
  refresh()
}

for (const field of [areaNameInput, panelAreaName]) {
  field.addEventListener('input', () => {
    areaNameChange++
    showSaveState()
  })
}
areaNameInput.addEventListener('blur', () => finishAreaNameEdit(true))
areaNameInput.addEventListener('keydown', event => {
  if (composing || event.isComposing || event.keyCode === 229) return
  if (event.key !== 'Enter' && event.key !== 'Escape') return
  event.preventDefault()
  finishAreaNameEdit(event.key === 'Enter', true)
})

function updateAreaField(area, key, value) {
  if (value === (area[key] ?? (key === 'headingAlign' ? 'center' : undefined))) return
  const next = { ...area, [key]: value }
  if (next.headingAlign === 'center') delete next.headingAlign
  commitScene({ update: [next] })
  syncBoard()
}

// z 順にたどり、未描画の祖先だけを子の直前へ繰り上げる。
function areaLayers(scene) {
  const nodes=new Map(scene.filter(isArea).map(a=>[a.id,a]))
  const order=[]
  function visit(a) {
    if(!a||!nodes.delete(a.id)) return
    visit(nodes.get(a.parentAreaId))
    order.push(a)
  }
  for(const a of nodes.values()) visit(a)
  return order
}
const areas=()=>areaLayers(items)
const paintOrder=scene=>[...areaLayers(scene),...scene.filter(i=>!isArea(i))]
const parentKey=i=>isArea(i)?'parentAreaId':'areaId'
function lineage(i) {
  const path=[]
  while(i[parentKey(i)]) {
    i=items.find(a=>a.id===i[parentKey(i)])
    if(!i) break
    path.push(i)
  }
  return path
}
function canNest(i,a) {
  if(!a||!isArea(i)) return true
  if(a.id===i.id||lineage(a).includes(i)) return false
  const depth=lineage(a).length+2
  return depth<=5&&areas().every(child=>lineage(child).indexOf(i)+1+depth<=5)
}
function destination(i) {
  const {x,y,w,h}=isArea(i)?i:{...centerOf(i),w:0,h:0}
  const matches=areas().filter(a=>a.id!==i.id&&
    (!isArea(i)||!lineage(a).some(p=>p.id===i.id))&&x>=a.x&&y>=a.y&&x+w<=a.x+a.w&&y+h<=a.y+a.h)
  const outer=new Set(matches.flatMap(lineage))
  return matches.findLast(a=>!outer.has(a))
}
function movedParent(i,base) {
  const target=destination(i)
  const parents=lineage(base),p=parents[0]
  const overlaps=p&&i.x<p.x+p.w&&i.y<p.y+p.h&&i.x+i.w>p.x&&i.y+i.h>p.y
  if(overlaps&&parents.includes(target)) return p.id
  if(target&&canNest(base,target)) return target.id
  return overlaps?p.id:null
}
// グループ境界と接続端点が確定してから、移動した単位だけ再判定する。
function assignAreas(map) {
  const old=new Map(items.map(i=>[i.id,i]))
  for(const i of map.values()) {
    if(isArea(i)) continue
    const prev=old.get(i.id)
    if(prev&&prev.groupId===i.groupId&&distance(centerOf(prev),centerOf(i))<1e-8) continue
    const areaId=i.groupId?null:destination(i)?.id??null
    if((i.areaId??null)!==areaId) map.set(i.id,{...i,areaId})
  }
}
function subtree(a) {
  return items.filter(i=>i===a||lineage(rootOf(i)).includes(a))
}
function areaGrip(a,p) {
  if(a.lock) return
  const d=6/camera.view.zoom
  const edges=[Math.abs(p.x-a.x)<d,Math.abs(p.y-a.y)<d,
    Math.abs(p.x-a.x-a.w)<d,Math.abs(p.y-a.y-a.h)<d]
  if(edges.some(Boolean)) return edges
  if(p.y-a.y<=40) return 'move'
}
function areaChanges(m,x,y) {
  const a=m.area
  if(m.grip==='move') {
    const list=subtree(a)
    if(list.some(i=>i.lock)) {
      announce('内部の位置ロックを解除してください')
      return []
    }
    const changes=list.map(i=>shiftItem(i,x,y))
    const n=changes[list.indexOf(a)]
    n.parentAreaId=movedParent(n,a)
    return changes
  }
  const [l,t,r,b]=m.grip
  const w=Math.max(48,a.w+(l?-x:r?x:0)),h=Math.max(48,a.h+(t?-y:b?y:0))
  return [{...a,w,h,x:l?a.x+a.w-w:a.x,y:t?a.y+a.h-h:a.y}]
}
function setParent(itemId,id) {
  const i=items.find(o=>o.id===itemId)
  const a=areas().find(o=>o.id===id)
  if(!i||id&&!a||motion||gesture||drag||motionLocked(i)||!canNest(i,a))
    return announce('ロックまたは階層制限のため変更できません')
  commitScene({update:[{...i,[parentKey(i)]:a?.id??null}]})
  syncBoard()
}
function areaCommand(a,op) {
  const list=subtree(a)
  if(op==='clone') {
    const add=duplicate(list,20,20)
    commitScene({add,preserve:true})
    selectItems([add[list.indexOf(a)]])
  } else if(op==='drop') {
    const update=list.filter(i=>i[parentKey(i)]===a.id).map(i=>({...i,[parentKey(i)]:a.parentAreaId??null}))
    commitScene({remove:[a.id],update,preserve:true})
  } else if(op==='purge') {
    if(list.some(i=>i.lock)) return announce('ロックを解除してください')
    if(!confirm('子エリアと内部要素を含む '+list.length+' 件を削除しますか？')) return
    commitScene({remove:list.map(i=>i.id),preserve:true})
  } else commitScene({update:[{...a,lock:a.lock?null:'position'}]})
  syncBoard()
}
let listedItems
function showAreas(a) {
  if(listedItems!==items) {
    listedItems=items
    areaList.options.length=1
    const tree=byId('areaTree')
    tree.replaceChildren()
    function row(i,depth) {
      const button=document.createElement('button')
      button.textContent=i?areaLabel(i):'最上位に移す'
      button.style.paddingLeft=(10+depth*16)+'px'
      tree.append(button)
      if(i) {
        areaList.add(new Option('　'.repeat(depth)+areaLabel(i),i.id))
        button.draggable=true
        button.ondragstart=e=>e.dataTransfer.setData('application/x-area',i.id)
        button.onclick=()=>{
          selectItems([i])
          navigate(fit([i],width,height))
          tree.hidePopover()
        }
      }
      button.ondragover=e=>e.preventDefault()
      button.ondrop=e=>{
        e.preventDefault()
        const id=e.dataTransfer.getData('application/x-area')
        if(items.some(o=>o.id===id&&isArea(o))) setParent(id,i?.id)
      }
      for(const child of areas()) if((child.parentAreaId??null)===(i?.id??null)) row(child,i?depth+1:0)
    }
    row(null,0)
  }
  const panel=byId('areaPanel')
  panel.hidden=!isArea(a)||tool!=='V'
  if(panel.hidden) return
  byId('freeze').textContent=a.lock?'位置・サイズを解除':'位置・サイズを固定'
  for(const field of panel.querySelectorAll('[data-area]')) {
    const key=field.dataset.area
    const defaultValue = key === 'headingAlign' ? 'center' : field.defaultValue ?? 'solid'
    if(document.activeElement!==field||field.dataset.owner!==a.id) field.value=a[key]??defaultValue
    field.dataset.owner=a.id
    if (key === 'text' || key === 'headingAlign') field.disabled = fullyLocked(a)
    field.onchange=()=>{
      const value=field.type==='range'?Number(field.value):field.value.trim()
      const area = board.get(a.id)
      if (isArea(area) && !field.disabled) updateAreaField(area, key, value)
    }
  }
  for(const button of panel.querySelectorAll('button')) button.onclick=()=>areaCommand(a,button.id)
}
let membershipItems
function showMembership(item) {
  const panel=byId('membershipPanel'),field=byId('membership'),target=item&&rootOf(item)
  panel.hidden=!target
  if(!target) return false
  panel.querySelector('label').textContent=isArea(target)?'親エリア':
    target!==item?'親グループの所属エリア':'所属エリア'
  if(membershipItems!==items||field.dataset.owner!==target.id) {
    membershipItems=items
    field.dataset.owner=target.id
    field.replaceChildren(new Option(isArea(target)?'親なし':'所属なし',''))
    for(const area of areas()) if(canNest(target,area)) field.add(new Option(areaLabel(area),area.id))
  }
  const value=target[parentKey(target)]||''
  if(field.value!==value) field.value=value
  field.disabled=!!motionLocked(target)
  return !field.disabled
}

function changeMembership(e) {
  const field=e.currentTarget
  const item=selected.size===1&&items.find(i=>selected.has(i.id))
  if(item&&rootOf(item).id===field.dataset.owner) setParent(field.dataset.owner,field.value)
  showMembership(item&&items.find(i=>i.id===item.id))
}
