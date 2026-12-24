const radians = i => (i.angle || 0)*Math.PI/180
const centerOf = i => ({x:i.x+i.w/2,y:i.y+i.h/2})
function turn(i,p,sign=1) {
  const a=radians(i)*sign, c=centerOf(i)
  const x=p.x-c.x,y=p.y-c.y
  return {x:c.x+x*Math.cos(a)-y*Math.sin(a),y:c.y+x*Math.sin(a)+y*Math.cos(a)}
}
function rotateCanvas(c,i) {
  const {x,y}=centerOf(i)
  c.translate(x,y)
  c.rotate(radians(i))
  c.translate(-x,-y)
}
function box(i) {
  if(i.type==='group'||!i.angle) return i
  const {x,y,w,h}=i
  if(linear(i.kind)) return bounds(i.points.map(p=>turn(i,p)))
  if(vertices[i.kind]) return bounds(vertices[i.kind].map(([u,v])=>turn(i,{x:x+u*w,y:y+v*h})))
  // 楕円の投影幅、または角丸矩形の内側の矩形と半径から外接矩形を求める。
  const c=Math.abs(Math.cos(radians(i))),s=Math.abs(Math.sin(radians(i)))
  const radius=i.type==='image'?0:Math.min(w/2,h/2,i.format?.radius??14)
  const extent=(a,b)=>i.kind==='O'?Math.hypot(a*c,b*s):
    (a-2*radius)*c+(b-2*radius)*s+2*radius
  const width=extent(w,h),height=extent(h,w)
  return {x:x+(w-width)/2,y:y+(h-height)/2,w:width,h:height}
}
function transform(i,fields) {
  const n={...i,...fields}
  if(i.type==='image' && (n.w!==i.w || n.h!==i.h)) {
    const scale=n.w===i.w?n.h/i.h:n.h===i.h?n.w/i.w:Math.min(n.w/i.w,n.h/i.h)
    n.w=i.w*scale
    n.h=i.h*scale
  }
  if(i.points) {
    if(!i.w&&linear(i.kind)) n.w=0
    if(!i.h&&linear(i.kind)) n.h=0
    n.points=i.points.map(p=>({
      x:n.x+(p.x-i.x)*n.w/(i.w||1),
      y:n.y+(p.y-i.y)*n.h/(i.h||1)
    }))
  }
  if(i.type==='sticky'&&(n.w!==i.w||n.h!==i.h)) return growSticky(n)
  return n
}
const shiftItem=(i,x,y)=>transform(i,{x:i.x+x,y:i.y+y})
function ancestors(i) {
  const chain=[]
  while(i.groupId) {
    i=items.find(g=>g.id===i.groupId)
    chain.push(i)
  }
  return chain
}
const rootOf=i=>ancestors(i).at(-1)||i
const fullyLocked=i=>i.lock==='full'||ancestors(i).some(g=>g.lock==='full')
const inherited=i=>ancestors(i).some(g=>g.lock)
function expand(list) {
  const ids=new Set(list.map(i=>i.id))
  return items.filter(i=>ids.has(i.id)||ancestors(i).some(g=>ids.has(g.id)))
}
const motionLocked=i=>i.lock||inherited(i)||i.type==='group'&&expand([i]).some(j=>j.lock)
function objects() {
  return [...selected].map(id=>items.find(i=>i.id===id))
    .filter(i=>i&&i.type!=='area'&&!ancestors(i).some(g=>selected.has(g.id)))
}
function ports(i) {
  const {x,y,w,h}=i
  const positions={top:[.5,0],bottom:[.5,1],left:[0,.5],right:[1,.5]}
  const polygon=vertices[i.kind]
  if(polygon) {
    // 正規化された輪郭と中心線の交点を各軸で求める。
    for(const axis of [0,1]) {
      const cross=1-axis,values=[]
      polygon.forEach((a,j)=>{
        const b=polygon[(j+1)%polygon.length]
        if(a[cross]===b[cross]) return
        const t=(.5-a[cross])/(b[cross]-a[cross])
        if(t>=0&&t<=1) values.push(a[axis]+t*(b[axis]-a[axis]))
      })
      positions[axis?'top':'left'][axis]=Math.min(...values)
      positions[axis?'bottom':'right'][axis]=Math.max(...values)
    }
  }
  return Object.entries(positions)
    .map(([side,[u,v]])=>({point:turn(i,{x:x+w*u,y:y+h*v}),ref:{targetId:i.id,side}}))
}
let hints=[]
function snap(p) {
  hints=[]
  let best=12,result={point:p,ref:null}
  for(const i of items) if(i.type==='image'||i.kind&&!linear(i.kind)) {
    for(const port of ports(i)) {
      const d=distance(port.point,p)*camera.view.zoom
      if(d<36) hints.push(port.point)
      if(d<=best) {
        best=d
        result=port
      }
    }
  }
  return result
}
function endpoints(i,points) {
  return {...i,angle:0,points,...bounds(points)}
}
function follow(i,map) {
  if(!i.start&&!i.end) return i
  const next={...i}
  const points=['start','end'].map((key,j)=>{
    const ref=i[key],target=map.get(ref?.targetId)
    if(target) return ports(target).find(p=>p.ref.side===ref.side).point
    next[key]=null
    return turn(i,i.points[j])
  })
  return endpoints(next,points)
}
// 同じ編集後の座標で端点を解決し、内側からグループ境界を更新する。
function commitScene({update=[],remove=[],add=[],preserve=false}) {
  const map=new Map(items.map(i=>[i.id,i]))
  for(const id of remove) map.delete(id)
  for(const i of [...update,...add]) map.set(i.id,i)
  const members=new Map()
  for(const i of map.values()) {
    if(i.groupId) {
      if(!members.has(i.groupId)) members.set(i.groupId,[])
      members.get(i.groupId).push(i.id)
    }
    if(i.start||i.end) {
      const n=follow(i,map)
      if(JSON.stringify(n)!==JSON.stringify(i)) map.set(i.id,n)
    }
  }
  const pending=new Set([...map.values()].filter(i=>i.type==='group').map(i=>i.id))
  while(pending.size) {
    const before=pending.size
    for(const id of pending) {
      const ids=members.get(id)||[]
      if(ids.some(k=>pending.has(k))) continue
      pending.delete(id)
      const children=ids.map(k=>map.get(k)).filter(Boolean)
      if(!children.length) map.delete(id)
      else {
        const i=map.get(id),b=envelope(children)
        if(['x','y','w','h'].some(k=>i[k]!==b[k])) map.set(id,{...i,...b})
      }
    }
    if(before===pending.size) throw Error('Invalid hierarchy')
  }
  if(!preserve) assignAreas(map)
  return board.edit({
    add:add.map(i=>map.get(i.id)).filter(Boolean),
    remove:items.filter(i=>!map.has(i.id)).map(i=>i.id),
    update:items.filter(i=>map.has(i.id)&&map.get(i.id)!==i).map(i=>map.get(i.id))
  })
}
function cascade(changes) {
  return changes.flatMap(n=>{
    if(n.type!=='group') return [n]
    const g=items.find(i=>i.id===n.id)
    const scale=n.w!==g.w?n.w/g.w:n.h!==g.h?n.h/g.h:1
    if(!Number.isFinite(scale)||scale<=0) return []
    const angle=(n.angle||0)-(g.angle||0)
    return expand([g]).map(i=>{
      const c=turn({...g,angle},centerOf(i))
      return transform(i,{x:n.x+(c.x-g.x-i.w/2)*scale,y:n.y+(c.y-g.y-i.h/2)*scale,
        w:i.w*scale,h:i.h*scale,angle:(i.angle||0)+angle})
    })
  })
}
const anchors=(b,k,d)=>[b[k],b[k]+b[d]/2,b[k]+b[d]]
function envelope(list) {
  return bounds(list.flatMap(i=>{
    const {x,y,w,h}=box(i)
    return [{x,y},{x:x+w,y:y+h}]
  }))
}
function selectItems(list) {
  selected.clear()
  for(const i of list) selected.add(i.id)
}
let clipboard=[], motion
function duplicate(list,x,y) {
  const copies=list.map((i,j)=>board.create(i.type,{...shiftItem(i,x,y),z:(items.at(-1)?.z??-1)+j+1}))
  const ids=new Map(list.map((i,j)=>[i.id,copies[j].id]))
  for(const i of copies) {
    const key=parentKey(i)
    if(i[key]) i[key]=ids.get(i[key])??i[key]
    if(i.groupId) i.groupId=ids.get(i.groupId)??null
    for(const key of ['start','end']) if(i[key]) {
      const targetId=ids.get(i[key].targetId)
      i[key]=targetId?{...i[key],targetId}:null
    }
  }
  return copies
}
function groupActions(list) {
  const [first]=list
  if(!first||list.some(motionLocked)) return []
  const parent=first.groupId??null
  if(list.some(i=>(i.groupId??null)!==parent)) return []
  const actions=parent?['extract']:[]
  if(list.length>1) actions.push('group')
  if(first.type==='group') actions.push(list.length>1?'join':'ungroup','rename')
  return actions
}
function groupCommand(op,list) {
  if(!groupActions(list).includes(op)) return
  const [first]=list, parent=first.groupId??null
  if(op==='group') {
    const g=board.create('group',{name:'グループ',groupId:parent,z:items.at(-1).z+1})
    commitScene({add:[g],update:list.map(i=>({...i,groupId:g.id}))})
    selectItems([g])
  } else if(op==='join') {
    commitScene({update:list.slice(1).map(i=>({...i,groupId:first.id}))})
    selectItems([first])
  } else if(op==='extract') {
    const grandparent=ancestors(first)[0].groupId
    commitScene({update:list.map(i=>({...i,groupId:grandparent}))})
  } else if(op==='ungroup') {
    const children=items.filter(i=>i.groupId===first.id)
    commitScene({remove:[first.id],update:children.map(i=>({...i,groupId:parent}))})
    selectItems(children)
  } else if(op==='rename') {
    const name=prompt('グループ名',first.name)
    if(name!==null) commitScene({update:[{...first,name}]})
  }
  syncBoard()
}
function arrangementLast(list) {
  const lastId=[...selected].at(-1)
  return list.find(i=>i.id===lastId)||list.at(-1)
}
const arrangementArea=i=>items.find(a=>a.id===rootOf(i).areaId)
function alignmentTargets(list,movable,last,mode) {
  if(mode==='area') return movable.filter(arrangementArea)
  if(list.length<2) return []
  return mode==='last'?movable.filter(i=>i!==last):movable
}
function gapSegments(list,movable,axis) {
  if(list.length<3||!movable.length) return []
  const sorted=list.slice().sort((a,b)=>box(a)[axis]-box(b)[axis])
  const free=new Set(movable)
  const segments=[]
  // 固定要素を区切りとして各区間の隙間を揃える。
  let start=0
  for(let end=1;end<sorted.length;end++) {
    if(free.has(sorted[end])&&end!==sorted.length-1) continue
    if(end-start>1) segments.push(sorted.slice(start,end+1))
    start=end
  }
  return segments
}
function arrange(op,list) {
  const [k,d]=op.startsWith('x')?['x','w']:['y','h']
  const last=arrangementLast(list), movable=list.filter(i=>!motionLocked(i))
  if(op.startsWith('size')) return alignmentTargets(list,movable,last,'last').map(i=>transform(i,{
    w:op==='sizeH'?i.w:last.w,h:op==='sizeW'?i.h:last.h
  }))
  if(op.endsWith('gap')) {
    return gapSegments(list,movable,k).flatMap(segment=>{
      const middle=segment.slice(1,-1)
      let pos=anchors(box(segment[0]),k,d)[2]
      const gap=(box(segment.at(-1))[k]-pos-middle.reduce((s,i)=>s+box(i)[d],0))/(segment.length-1)
      return middle.map(i=>{
        pos+=gap
        const next=transform(i,{[k]:i[k]+pos-box(i)[k]})
        pos+=box(i)[d]
        return next
      })
    })
  }
  const mode=byId('basis').value
  const ref=mode==='last'?box(last):mode==='range'?envelope(list):null
  const index=Number(op[1])
  return alignmentTargets(list,movable,last,mode).flatMap(i=>{
    const target=ref||arrangementArea(i)
    const delta=anchors(target,k,d)[index]-anchors(box(i),k,d)[index]
    return delta?[transform(i,{[k]:i[k]+delta})]:[]
  })
}
const removable=i=>!inherited(i)&&i.lock!=='full'&&(i.type!=='group'||!motionLocked(i))
const lockValue=op=>op.startsWith('unlock')?null:op
function lockTargets(op,list) {
  const lock=lockValue(op)
  return (op==='unlockAll'?items:list.filter(i=>!inherited(i)))
    .filter(i=>(i.lock||null)!==lock&&!(lock==='position'&&i.lock==='full'))
}
const selectableRoots=()=>items.filter(i=>i.type!=='area'&&!i.groupId)
function reorder(op,list) {
  const order=items.filter(i=>i.type!=='area'&&i.type!=='group')
  const slots=order.map(i=>i.z)
  const moving=new Set(expand(list.filter(removable)))
  if(op==='back'||op==='down') order.reverse()
  if(op==='front'||op==='back') order.sort((a,b)=>moving.has(a)-moving.has(b))
  else for(let j=order.length-2;j>=0;j--) {
    if(moving.has(order[j])&&!moving.has(order[j+1]))
      [order[j],order[j+1]]=[order[j+1],order[j]]
  }
  if(op==='back'||op==='down') order.reverse()
  return order.flatMap((i,j)=>i.z===slots[j]?[]:[{...i,z:slots[j]}])
}
function command(op,fields) {
  if(gesture||drag||motion) return
  const list=objects()
  let update=[],remove=[],add=[]
  if(op==='parent') {
    selectItems(list.map(i=>ancestors(i)[0]||i))
    return refresh()
  }
  if(['group','join','extract','rename','ungroup'].includes(op)) return groupCommand(op,list)
  if(op==='all') selectItems(selectableRoots())
  else if(op==='clear') selected.clear()
  else if(op==='paste'||op==='duplicate') {
    add=duplicate(op==='paste'?clipboard:expand(list),20,20)
    if(op==='paste') {
      try { imageBudget(new Set([...items,...add].map(i=>i.asset).filter(Boolean))) }
      catch(error) { return announce(error.message) }
    }
    if(add.length) selectItems(add.filter(i=>!i.groupId))
  } else if(['cut','copy','delete'].includes(op)) {
    const allowed=expand(list.filter(removable))
    if(op!=='delete'&&list.length) clipboard=op==='copy'?expand(list):allowed
    if(op!=='copy') remove=allowed.map(i=>i.id)
  } else if(['full','position','unlock','unlockAll'].includes(op)) {
    update=lockTargets(op,list).map(i=>({...i,lock:lockValue(op)}))
  } else if(['front','up','down','back'].includes(op)) update=reorder(op,list)
  else if(op==='fields') update=list.filter(i=>!motionLocked(i)).map(i=>transform(i,fields))
  else if(op.startsWith('Arrow')) {
    const [x,y]={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[op]
    update=list.filter(i=>!motionLocked(i)).map(i=>shiftItem(i,x,y))
  } else if(list.length) update=arrange(op,list)
  if(op==='fields'||op.startsWith('Arrow')||/^(x|y|size)/.test(op)) update=cascade(update)
  if(commitScene({update,remove,add})) syncBoard()
  else refresh()
}
function handle(i) {
  const b=box(i)
  return {x:b.x+b.w/2,y:b.y+b.h+18/camera.view.zoom}
}
const imageGrip=i=>turn(i,{x:i.x+i.w,y:i.y+i.h})
function resizeGrips(i) {
  if (i.type==='sticky') return [stickyGrip(i)]
  if (i.type==='image') return [imageGrip(i)]
  if (i.type==='connector') return i.points.map(p=>turn(i,p))
  return []
}
let shapeGrip
function setShapeGrip(grip = null) {
  if (!grip && !shapeGrip) return
  shapeGrip = grip
  const cursor = (motion?.shapeResize || grip)?.cursor
  if (cursor) canvas.style.setProperty('--shape-resize-cursor', cursor)
  else canvas.style.removeProperty('--shape-resize-cursor')
  refresh()
}
function polygonResizeGrip(i, p) {
  const points = vertices[i.kind].map(([u, v]) => ({ x: i.x + u * i.w, y: i.y + v * i.h }))
  let closest, best = Infinity
  for (const [j, a] of points.entries()) {
    const b = points[(j + 1) % points.length]
    const dx = b.x - a.x, dy = b.y - a.y
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)))
    const point = { x: a.x + t * dx, y: a.y + t * dy }
    const d = distance(p, point)
    if (d >= best) continue
    const corner = t === 0 || t === 1
    closest = { point, resizeX: dy !== 0 || corner, resizeY: dx !== 0 || corner }
    best = d
  }
  return closest
}
function shapeResizeGrip(i, p, zoom) {
  const { x, y, w, h, kind } = i
  let point = p, resizeX, resizeY
  let u = w ? (p.x - x) / w * 2 - 1 : Math.sign(p.x - x) || 1
  let v = h ? (p.y - y) / h * 2 - 1 : Math.sign(p.y - y) || 1
  const ellipse = kind === 'O' && w && h
  const polygon = vertices[kind] && w && h
  if (ellipse) {
    // Find the closest point in the pointer's quadrant of the ellipse.
    const a = w / 2, b = h / 2, px = Math.abs(u) * a, py = Math.abs(v) * b
    let low = 0, high = Math.PI / 2
    for (let j = 0; j < 32; j++) {
      const angle = (low + high) / 2
      const sin = Math.sin(angle), cos = Math.cos(angle)
      const tangent = -a * sin * (a * cos - px) + b * cos * (b * sin - py)
      if (tangent < 0) low = angle
      else high = angle
    }
    const angle = (low + high) / 2
    u = (u < 0 ? -1 : 1) * Math.cos(angle)
    v = (v < 0 ? -1 : 1) * Math.sin(angle)
    point = { x: x + (u + 1) * w / 2, y: y + (v + 1) * h / 2 }
    const diagonalSlope = Math.tan(Math.PI / 8)
    resizeX = Math.abs(u) >= Math.abs(v) * diagonalSlope
    resizeY = Math.abs(v) >= Math.abs(u) * diagonalSlope
  } else if (polygon) {
    ({ point, resizeX, resizeY } = polygonResizeGrip(i, p))
    u = (point.x - x) / w * 2 - 1
    v = (point.y - y) / h * 2 - 1
  } else {
    const nearSide = (1 - Math.abs(u)) * w / 2 <= Math.min(10 / zoom, w / 4)
    const nearEnd = (1 - Math.abs(v)) * h / 2 <= Math.min(10 / zoom, h / 4)
    resizeX = nearSide || !nearEnd && Math.abs(u) >= Math.abs(v)
    resizeY = nearEnd || !nearSide && Math.abs(v) > Math.abs(u)
  }
  const anchor = {
    x: ellipse || polygon ? (u + 1) / 2 : Number(u >= 0),
    y: ellipse || polygon ? (v + 1) / 2 : Number(v >= 0)
  }
  // On an ellipse the fixed point is the opposite point on the curve. A
  // polygon or rectangle uses the opposite extent on each enabled axis.
  const fixed = {
    x: resizeX ? ellipse ? 1 - anchor.x : Number(u < 0) : anchor.x,
    y: resizeY ? ellipse ? 1 - anchor.y : Number(v < 0) : anchor.y
  }
  return { point, anchor, fixed }
}
function shapeGripAt(e, hit) {
  if (e.pointerType !== 'mouse' || tool !== 'V' || !inlineEditor.hidden ||
      e.shiftKey || e.ctrlKey || e.metaKey || canvas.classList.contains('pan')) return null
  if (hit === undefined) hit = hitAt(e)
  if (!hit?.kind || linear(hit.kind) || hit.locked || motionLocked(hit) ||
      selected.size > 1 && selected.has(hit.id) ||
      hit.groupId && !e.altKey && !selected.has(hit.id)) return null

  const p = cursorPoint(e), zoom = camera.view.zoom, list = objects()
  if (list.length === 1 && !motionLocked(list[0]) &&
      [handle(list[0]), ...resizeGrips(list[0])].some(q => distance(q, p) * zoom < 10)) return null
  const local = turn(hit, p, -1)
  if (!shapeHit(hit, local, true)) return null
  const grip = shapeResizeGrip(hit, local, zoom)
  const { anchor, fixed } = grip
  const angle = Math.atan2(Math.sign(anchor.y - fixed.y), Math.sign(anchor.x - fixed.x)) + radians(hit)
  const cursors = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize']
  const direction = Math.round(angle / (Math.PI / 4))
  return { ...grip, item: hit, cursor: cursors[(direction % 4 + 4) % 4] }
}
function resizeShape(i, grip, from, to) {
  const start = turn(i, from, -1), end = turn(i, to, -1)
  const { anchor, fixed } = grip
  const extent = (size, delta, span) => {
    if (!span || Math.abs(delta) * camera.view.zoom < 1e-7) return size
    return Math.max(Math.min(1, size), size + delta / span)
  }
  const w = extent(i.w, end.x - start.x, anchor.x - fixed.x)
  const h = extent(i.h, end.y - start.y, anchor.y - fixed.y)
  if (w === i.w && h === i.h) return null
  // Transform the new center from the original local axes into board coordinates.
  const c = centerOf(i)
  const next = turn(i, { x: c.x + (.5 - fixed.x) * (w - i.w), y: c.y + (.5 - fixed.y) * (h - i.h) })
  return transform(i, { x: next.x - w / 2, y: next.y - h / 2, w, h })
}
function startMotion(e,hit) {
  const p=cursorPoint(e), list=objects()
  const shapeResize = shapeGripAt(e, hit)
  if (shapeResize) {
    selectItems([hit])
    motion = { id: e.pointerId, p, hit, shapeResize }
    setShapeGrip(shapeResize)
    canvas.setPointerCapture(e.pointerId)
    return
  }
  setShapeGrip()
  if(hit&&!selected.has(hit.id)&&!e.altKey) hit=rootOf(hit)
  const single=list.length===1&&!motionLocked(list[0])&&list[0]
  const endpoint=single?.type==='connector'?single.points.findIndex(q=>distance(turn(single,q),p)*camera.view.zoom<9):-1
  const sizing=(single?.type==='sticky'&&distance(stickyGrip(single),p)*camera.view.zoom<10 ||
    single?.type==='image'&&distance(imageGrip(single),p)*camera.view.zoom<10)
  if(endpoint>=0||sizing) hit=single
  const spin=endpoint<0&&single&&distance(handle(list[0]),p)*camera.view.zoom<9
  // エリア上ではクリック確定まで選択を保留し、ドラッグは範囲選択にする。
  const area=!spin&&hit?.type==='area'?hit:null
  const grip=area&&areaGrip(area,p)
  if(area) hit=null
  const toggle=e.shiftKey&&hit&&selected.has(hit.id)
  if(!spin) {
    if(!e.shiftKey&&(!hit||!selected.has(hit.id))) selected.clear()
    if(hit) selected.add(hit.id)
  }
  motion={id:e.pointerId,p,hit,area,grip,sizing,spin,endpoint,toggle,shift:e.shiftKey,copy:e.ctrlKey&&endpoint<0,base:new Set(selected),list:objects().filter(i=>!motionLocked(i))}
  canvas.setPointerCapture(e.pointerId)
  refresh()
}
function moveMotion(e) {
  const m=motion,p=cursorPoint(e)
  if(!m.active&&distance(m.p,p)*camera.view.zoom<3) return
  m.active=true
  let x=p.x-m.p.x,y=p.y-m.p.y
  if (m.shapeResize) {
    const resized = resizeShape(m.hit, m.shapeResize, m.p, p)
    m.update = resized ? [resized] : undefined
  } else if(m.sizing) {
    m.copy=false
    const i=m.list[0],q=turn(i,p,-1)
    let n
    if(i.type==='image') {
      const scale=Math.max(1/Math.max(i.w,i.h),((q.x-i.x)*i.w+(q.y-i.y)*i.h)/(i.w*i.w+i.h*i.h))
      n={...i,w:i.w*scale,h:i.h*scale}
    } else n=growSticky({...i,w:Math.max(40,q.x-i.x),h:Math.max(40,q.y-i.y)})
    const c=turn(i,centerOf(n))
    m.update=[{...n,x:c.x-n.w/2,y:c.y-n.h/2}]
  } else if(m.grip) {
    selectItems([m.area])
    m.copy=false
    m.update=areaChanges(m,x,y)
  } else if(m.endpoint>=0) {
    const i=m.list[0],points=i.points.map(q=>turn(i,q))
    const {point,ref}=snap(p)
    points[m.endpoint]=point
    m.update=[{...endpoints(i,points),[m.endpoint?'end':'start']:ref}]
  } else if(m.spin) {
    const i=m.list[0],c=centerOf(i)
    const angle=q=>Math.atan2(q.y-c.y,q.x-c.x)*180/Math.PI
    const a=(i.angle||0)+angle(p)-angle(m.p)
    m.update=[{...i,angle:e.shiftKey?Math.round(a/15)*15:a}]
  } else if(!m.hit) {
    const b=m.rect=bounds([p,m.p])
    selectItems(items.filter(i=>{
      const r=box(i)
      return m.base.has(i.id)||!i.groupId&&i.type!=='area'&&r.x>=b.x&&r.y>=b.y&&r.x+r.w<=b.x+b.w&&r.y+r.h<=b.y+b.h
    }))
  } else {
    if(e.shiftKey) {
      if(Math.abs(x)>Math.abs(y)) y=0
      else x=0
    }
    m.update=m.list.map(i=>shiftItem(i,x,y))
  }
  refresh()
}
function stopMotion(cancel) {
  const m=motion
  if(!m) return
  hints=[]
  motion=null
  setShapeGrip()
  canvas.releasePointerCapture(m.id)
  if(!cancel&&!m.active&&m.area) {
    if(!m.shift||!selected.delete(m.area.id)) selected.add(m.area.id)
  } else if(!cancel&&!m.active&&m.toggle) selected.delete(m.hit.id)
  else if(!cancel&&!m.active&&m.hit&&!m.spin&&!m.shift) selectItems([m.hit])
  if(!cancel&&m.update?.length) {
    if(m.grip) commitScene({update:m.update,preserve:true})
    else if(m.copy&&!m.spin) {
      const add=duplicate(cascade(m.update),0,0)
      commitScene({add})
      selectItems(add.filter(i=>!i.groupId))
    } else commitScene({update:cascade(m.update)})
    syncBoard()
  }
  refresh()
}
function scene() {
  if(!motion?.update) return preview()
  const update=motion.grip?motion.update:cascade(motion.update)
  if(motion.copy&&!motion.spin) return items.concat(update)
  const changes=new Map([...items,...update].map(i=>[i.id,i]))
  return [...changes.values()].map(i=>follow(i,changes))
}
function overlay() {
  if(tool!=='V'&&!hints.length) return
  const {zoom,x,y}=camera.view
  ctx.save()
  ctx.translate(width/2-x*zoom,height/2-y*zoom)
  ctx.scale(zoom,zoom)
  ctx.lineWidth=1/zoom
  ctx.strokeStyle='#2563eb'
  const list=objects()
  for(const i of list) if(i.type==='group') ctx.strokeRect(i.x,i.y,i.w,i.h)
  if(motion?.update&&!motion.grip) for(const n of motion.update) {
    const a=destination(n)
    if(a) {
      ctx.save()
      ctx.lineWidth=4/zoom
      ctx.strokeRect(a.x,a.y,a.w,a.h)
      ctx.restore()
    }
  }
  const dots=hints.slice()
  const grip = motion?.shapeResize || shapeGrip
  if (grip && !drag && !wheelStart && inlineEditor.hidden && !canvas.classList.contains('pan')) {
    const n = motion?.update?.[0]
    const { item, point, anchor, fixed } = grip
    const p = turn(item, n ? {
      x: point.x + (anchor.x - fixed.x) * (n.w - item.w),
      y: point.y + (anchor.y - fixed.y) * (n.h - item.h)
    } : point)
    ctx.fillStyle = 'white'
    ctx.fillRect(p.x - 4/zoom, p.y - 4/zoom, 8/zoom, 8/zoom)
    ctx.strokeRect(p.x - 4/zoom, p.y - 4/zoom, 8/zoom, 8/zoom)
  }
  if(!motion&&list.length===1&&!motionLocked(list[0]))
    dots.push(...resizeGrips(list[0]))
  for(const p of dots) {
    ctx.beginPath()
    ctx.arc(p.x,p.y,5/zoom,0,Math.PI*2)
    ctx.fillStyle='white'
    ctx.fill()
    ctx.stroke()
  }
  if(motion?.rect) {
    const b=motion.rect
    ctx.strokeRect(b.x,b.y,b.w,b.h)
  } else if(!motion&&list.length===1&&!motionLocked(list[0])) {
    const p=handle(list[0])
    ctx.beginPath()
    ctx.arc(p.x,p.y,6/zoom,0,Math.PI*2)
    ctx.stroke()
  } else if(motion?.update?.length&&!motion.spin) {
    const b=envelope(motion.update)
    const others=items.filter(i=>!selected.has(i.id)&&i.type!=='area').map(box)
    ctx.strokeStyle='#db2777'
    const line=(a,b,c,d)=>{
      ctx.beginPath()
      ctx.moveTo(a,b)
      ctx.lineTo(c,d)
      ctx.stroke()
    }
    for(const [k,d] of [['x','w'],['y','h']]) {
      const horizontal=k==='x'
      const cross=horizontal?'y':'x'
      const span=horizontal?'h':'w'
      const draw=(a,t,c,u)=>horizontal?line(a,t,c,u):line(t,a,u,c)
      let before=-Infinity,after=Infinity
      for(const r of others) {
        for(const v of anchors(b,k,d)) if(anchors(r,k,d).some(n=>Math.abs(n-v)*zoom<3))
          draw(v,Math.min(r[cross],b[cross]),v,Math.max(r[cross]+r[span],b[cross]+b[span]))
        if(r[k]+r[d]<=b[k]) before=Math.max(before,r[k]+r[d])
        if(r[k]>=b[k]+b[d]) after=Math.min(after,r[k])
      }
      if(Math.abs(b[k]-before-(after-b[k]-b[d]))*zoom<3) {
        const t=b[cross]+b[span]/2
        draw(before,t,b[k],t)
        draw(b[k]+b[d],t,after,t)
      }
    }
  }
  ctx.restore()
}
let preferredBasis='range'
function setupEditing() {
  const panel=byId('editing')
  const properties=byId('properties')
  document.addEventListener('pointerdown', event => {
    if (!panelTextActive || event.button !== 0 || !event.isPrimary ||
        properties.contains(event.target) ||
        colorPalette.contains(event.target) && properties.contains(colorSource)) return
    // Let the browser finish the IME composition before reading the draft or changing selection.
    if (composing) input.blur()
    commit({ focusCanvas: false })
  }, true)
  byId('basis').onchange=e=>{preferredBasis=e.target.value}
  byId('openTextEditor').onclick=()=>openPanelText()
  panelTextEditor.addEventListener('focusin',()=>{
    if(inlineEditor.hidden&&!input.disabled) panelTextActive=true
    refresh()
  })
  panelTextEditor.addEventListener('focusout',refresh)
  panelTextEditor.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||composing||event.keyCode===229) return
    if(textHistoryKey(event)) return
    if(event.key==='Escape') {
      event.preventDefault()
      cancelText()
    }
  })
  const dimensions=byId('dimensions')
  for(const [key,label] of Object.entries({x:'X',y:'Y',w:'幅',h:'高さ',angle:'角度'})) {
    const field=document.createElement('input')
    field.type='number'
    field.step='any'
    field.id='number-'+key
    field.onchange=()=>{
      const n=field.valueAsNumber
      if(Number.isFinite(n)&&Math.abs(n)<=1e7&&(!['w','h'].includes(key)||n>0)) command('fields',{[key]:n})
      else field.value=objects()[0]?.[key]||0
    }
    const row=document.createElement('label')
    row.append(label,field)
    dimensions.append(row)
  }
  for(const [title,actions] of [
    ['選択・クリップボード',{all:'全選択',clear:'選択解除',copy:'コピー',paste:'貼付',duplicate:'複製',cut:'切り取り',delete:'削除'}],
    ['グループ',{group:'グループ化',ungroup:'グループ解除',parent:'親を選択',rename:'名前変更',join:'追加',extract:'取り出し'}],
    ['整列',{x0:'左',x1:'左右中央',x2:'右',y0:'上',y1:'上下中央',y2:'下'}],
    ['間隔・サイズ',{xgap:'横等間隔',ygap:'縦等間隔',sizeW:'幅を揃える',sizeH:'高さを揃える',sizeWH:'幅・高さを揃える'}],
    ['重なり順',{front:'最前面',up:'1段前',down:'1段後ろ',back:'最背面'}],
    ['ロック',{full:'完全ロック',position:'位置ロック',unlock:'解除',unlockAll:'全解除'}]
  ]) {
    const section=document.createElement('div')
    section.className='editing-actions'
    const heading=document.createElement('h4')
    heading.textContent=title
    section.append(heading)
    if(actions.x0) section.append(byId('basis'))
    const row=document.createElement('div')
    for(const [op,label] of Object.entries(actions)) {
      const button=document.createElement('button')
      button.textContent=label
      button.dataset.op=op
      button.onclick=()=>command(op)
      row.append(button)
    }
    section.append(row)
    panel.append(section)
  }
}
function shownActions(list,movable) {
  const last=arrangementLast(list), basis=byId('basis')
  const modes=[...basis.options].filter(option=>{
    option.disabled=!alignmentTargets(list,movable,last,option.value).length
    return !option.disabled
  })
  // 未選択・位置固定などで整列できない間は選んだ基準を保持する。
  if(modes.length) basis.value=modes.some(option=>option.value===preferredBasis)?preferredBasis:modes[0].value
  const shown=new Set(groupActions(list))
  if(selectableRoots().length) shown.add('all')
  if(selected.size) shown.add('clear')
  if(list.length) { shown.add('copy'); shown.add('duplicate') }
  if(clipboard.length) shown.add('paste')
  if(list.some(removable)) { shown.add('cut'); shown.add('delete') }
  if(list.some(i=>i.groupId)) shown.add('parent')
  for(const op of ['full','position','unlock','unlockAll']) if(lockTargets(op,list).length) shown.add(op)
  if(modes.length) for(const op of ['x0','x1','x2','y0','y1','y2']) shown.add(op)
  if(gapSegments(list,movable,'x').length) shown.add('xgap')
  if(gapSegments(list,movable,'y').length) shown.add('ygap')
  if(alignmentTargets(list,movable,last,'last').length) for(const op of ['sizeW','sizeH','sizeWH']) shown.add(op)
  if(list.some(removable)) for(const op of ['front','up','down','back']) shown.add(op)
  return shown
}
function objectTypeLabel(item) {
  return kinds[item.kind]||{area:'エリア',card:'カード',sticky:'付箋',text:'テキスト',
    group:'グループ',image:'画像',connector:'接続線'}[item.type]||'オブジェクト'
}
function textTargetName(item) {
  const preview=item.text?.trim().replace(/\s+/g,' ').slice(0,30)
  return objectTypeLabel(item)+(preview?'「'+preview+'」':item.type==='card'?'（無題）':'')
}
function showEditing(target) {
  const list=objects(), i=list[0]
  const panel=byId('editing'), dimensions=byId('dimensions')
  panel.hidden=dimensions.hidden=tool!=='V'
  if(tool==='V') {
    const movable=list.filter(i=>!motionLocked(i))
    const single=selected.size===1&&list.length===1
    const shown=shownActions(list,movable)
    const scope=byId('operationScope')
    scope.hidden=selected.size<2
    if(!scope.hidden) scope.textContent='オブジェクト操作 '+list.length+' 件 · 位置を変更可能 '+movable.length+' 件'
    dimensions.hidden=!single||!movable.length
    for(const field of dimensions.querySelectorAll('input')) {
      const key=field.id.slice(7)
      field.disabled=dimensions.hidden
      if(document.activeElement!==field) field.value=single?Number((i[key]||0).toFixed(4)):''
    }
    for(const section of panel.querySelectorAll('.editing-actions')) {
      const buttons=[...section.querySelectorAll('button')]
      for(const button of buttons) button.hidden=button.disabled=!shown.has(button.dataset.op)
      section.hidden=buttons.every(button=>button.hidden)
    }
    panel.hidden=!shown.size
  }
  const current=board.get(input.dataset.id)
  if(!writableText(current) ||
    !inlineEditor.hidden&&!draftEdited&&!composing&&!selected.has(current.id)) endTextEditing()
  const active=textEditingActive()
  const keepTarget=(active||draftEdited)&&writableText(current)
  let memo=target||(keepTarget?current:null)
  if(!memo&&tool==='V') {
    if(selected.size===1&&writableText(i)) memo=i
    if(!selected.size) memo=items.find(o=>o.type==='card')
  }
  if(input.dataset.id!==(memo?.id||'')) {
    inlineDraftId=undefined
    input.dataset.id=memo?.id||''
    loadText(memo||undefined)
  }
  byId('properties').toggleAttribute('data-text-editing',active)
  panelTextInput.hidden=!inlineEditor.hidden
  panelTextEditor.hidden=!memo||!active&&!draftEdited&&fullyLocked(memo)
  byId('applyInlineText').disabled=byId('rich').disabled=input.disabled=byId('draw').disabled=!memo||fullyLocked(memo)
  inlineColor.disabled = inlineBold.disabled = inlineSize.disabled = input.disabled
  showTextDraftStatus(memo)
}
function showTextDraftStatus(memo) {
  const openEditor=byId('openTextEditor')
  openEditor.hidden=!memo||textEditingActive()||(!selected.has(memo.id)&&!draftEdited)||fullyLocked(memo)
  openEditor.textContent=draftEdited?'未反映の編集に戻る':'文字を編集'
  byId('discardTextDraft').hidden=!memo||!textEditingActive()&&!draftEdited
  if(!memo) return
  const fallback=!selected.has(memo.id)
  byId('textTarget').textContent=(fallback?'選択外の編集対象':'編集対象')+'　'+textTargetName(memo)+
    (draftEdited?'（未反映）':'')
}
function editKey(e) {
  if(e.altKey||e.metaKey||motion||drag||gesture) return false
  const op=e.ctrlKey?({g:e.shiftKey?'ungroup':'group',a:'all',c:'copy',x:'cut',v:'paste',d:'duplicate',z:e.shiftKey?'redo':'undo',y:'redo'})[e.key.toLowerCase()]:
    e.key.startsWith('Arrow')?e.key:e.key==='Delete'?'delete':null
  if(!op||tool!=='V'&&!['undo','redo'].includes(op)) return false
  if(['copy','cut','paste'].includes(op)) return false
  e.preventDefault()
  if(['undo','redo'].includes(op)) byId(op).click()
  else command(op)
  return true
}
