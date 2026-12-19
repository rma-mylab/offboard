const isArea=i=>i?.type==='area'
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
      button.textContent=i?.text||'最上位に移す'
      button.style.paddingLeft=(10+depth*16)+'px'
      tree.append(button)
      if(i) {
        areaList.add(new Option('　'.repeat(depth)+i.text,i.id))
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
    if(document.activeElement!==field||field.dataset.owner!==a.id) field.value=a[key]??field.defaultValue??'solid'
    field.dataset.owner=a.id
    field.onchange=()=>{
      const value=field.type==='range'?Number(field.value):field.value.trim()||'エリア'
      commitScene({update:[{...a,[key]:value}]})
      syncBoard()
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
    for(const area of areas()) if(canNest(target,area)) field.add(new Option(area.text,area.id))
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
