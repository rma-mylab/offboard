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
  if(!i.angle) return i
  const {x,y,w,h}=i
  if(linear(i.kind)) return bounds(i.points.map(p=>turn(i,p)))
  if(vertices[i.kind]) return bounds(vertices[i.kind].map(([u,v])=>turn(i,{x:x+u*w,y:y+v*h})))
  // 楕円の投影幅、または角丸矩形の内側の矩形と半径から外接矩形を求める。
  const c=Math.abs(Math.cos(radians(i))),s=Math.abs(Math.sin(radians(i)))
  const radius=Math.min(w/2,h/2,i.format?.radius??14)
  const extent=(a,b)=>i.kind==='O'?Math.hypot(a*c,b*s):
    (a-2*radius)*c+(b-2*radius)*s+2*radius
  const width=extent(w,h),height=extent(h,w)
  return {x:x+(w-width)/2,y:y+(h-height)/2,w:width,h:height}
}
function transform(i,fields) {
  const n={...i,...fields}
  if(i.points) {
    if(!i.w&&linear(i.kind)) n.w=0
    if(!i.h&&linear(i.kind)) n.h=0
    n.points=i.points.map(p=>({
      x:n.x+(p.x-i.x)*n.w/(i.w||1),
      y:n.y+(p.y-i.y)*n.h/(i.h||1)
    }))
  }
  return n
}
const shiftItem=(i,x,y)=>transform(i,{x:i.x+x,y:i.y+y})
const objects=()=>items.filter(i=>i.type!=='area'&&selected.has(i.id))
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
  return list.map((i,j)=>board.create(i.type,{...shiftItem(i,x,y),z:items.at(-1).z+j+1}))
}
function arrange(op,list) {
  const [k,d]=op.startsWith('x')?['x','w']:['y','h']
  const last=list.find(i=>i.id===[...selected].at(-1))||list.at(-1)
  const mode=byId('basis').value
  const ref=mode==='last'?box(last):envelope(list)
  const movable=list.filter(i=>!i.lock)
  if(op.startsWith('size')) return movable.filter(i=>i!==last).map(i=>transform(i,{
    w:op==='sizeH'?i.w:last.w,h:op==='sizeW'?i.h:last.h
  }))
  if(op.endsWith('gap')) {
    const sorted=list.slice().sort((a,b)=>box(a)[k]-box(b)[k])
    const update=[]
    // 固定要素を区切りとして各区間の隙間を揃える。
    let start=0
    for(let end=1;end<sorted.length;end++) {
      if(!sorted[end].lock&&end!==sorted.length-1) continue
      const middle=sorted.slice(start+1,end)
      let pos=anchors(box(sorted[start]),k,d)[2]
      const gap=(box(sorted[end])[k]-pos-middle.reduce((s,i)=>s+box(i)[d],0))/(end-start)
      for(const i of middle) {
        pos+=gap
        update.push(transform(i,{[k]:i[k]+pos-box(i)[k]}))
        pos+=box(i)[d]
      }
      start=end
    }
    return update
  }
  const index=Number(op[1])
  return movable.flatMap(i=>{
    const target=mode==='area'?items.find(a=>a.id===i.areaId):ref
    if(!target||mode==='last'&&i===last) return []
    const delta=anchors(target,k,d)[index]-anchors(box(i),k,d)[index]
    return delta?[transform(i,{[k]:i[k]+delta})]:[]
  })
}
function reorder(op,list) {
  const order=items.filter(i=>i.type!=='area')
  const slots=order.map(i=>i.z)
  const moving=new Set(list.filter(i=>i.lock!=='full'))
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
  if(op==='all') selectItems(items.filter(i=>i.type!=='area'))
  else if(op==='clear') selected.clear()
  else if(op==='paste'||op==='duplicate') {
    add=duplicate(op==='paste'?clipboard:list,20,20)
    if(add.length) selectItems(add)
  } else if(['cut','copy','delete'].includes(op)) {
    const allowed=list.filter(i=>i.lock!=='full')
    if(op!=='delete'&&list.length) clipboard=op==='copy'?list:allowed
    if(op!=='copy') remove=allowed.map(i=>i.id)
  } else if(['full','position','unlock','unlockAll'].includes(op)) {
    const lock=op.startsWith('unlock')?null:op
    update=(op==='unlockAll'?items:list).filter(i=>(i.lock||null)!==lock && !(lock==='position'&&i.lock==='full')).map(i=>({...i,lock}))
  } else if(['front','up','down','back'].includes(op)) update=reorder(op,list)
  else if(op==='fields') update=list.filter(i=>!i.lock).map(i=>transform(i,fields))
  else if(op.startsWith('Arrow')) {
    const [x,y]={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[op]
    update=list.filter(i=>!i.lock).map(i=>shiftItem(i,x,y))
  } else if(list.length) update=arrange(op,list)
  if(board.edit({update,remove,add})) syncBoard()
  else refresh()
}
function handle(i) {
  const b=box(i)
  return {x:b.x+b.w/2,y:b.y+b.h+18/camera.view.zoom}
}
function startMotion(e,hit) {
  const p=cursorPoint(e), list=objects()
  const spin=list.length===1&&!list[0].lock&&distance(handle(list[0]),p)*camera.view.zoom<9
  // エリア上ではクリック確定まで選択を保留し、ドラッグは範囲選択にする。
  const area=!spin&&hit?.type==='area'?hit:null
  if(area) hit=null
  const toggle=e.shiftKey&&hit&&selected.has(hit.id)
  if(!spin) {
    if(!e.shiftKey&&(!hit||!selected.has(hit.id))) selected.clear()
    if(hit) selected.add(hit.id)
  }
  motion={id:e.pointerId,p,hit,area,spin,toggle,shift:e.shiftKey,copy:e.ctrlKey,base:new Set(selected),list:objects().filter(i=>!i.lock)}
  canvas.setPointerCapture(e.pointerId)
  refresh()
}
function moveMotion(e) {
  const m=motion,p=cursorPoint(e)
  if(!m.active&&distance(m.p,p)*camera.view.zoom<3) return
  m.active=true
  let x=p.x-m.p.x,y=p.y-m.p.y
  if(m.spin) {
    const i=m.list[0],c=centerOf(i)
    const angle=q=>Math.atan2(q.y-c.y,q.x-c.x)*180/Math.PI
    const a=(i.angle||0)+angle(p)-angle(m.p)
    m.update=[{...i,angle:e.shiftKey?Math.round(a/15)*15:a}]
  } else if(!m.hit) {
    const b=m.rect=bounds([p,m.p])
    selectItems(items.filter(i=>{
      const r=box(i)
      return m.base.has(i.id)||i.type!=='area'&&r.x>=b.x&&r.y>=b.y&&r.x+r.w<=b.x+b.w&&r.y+r.h<=b.y+b.h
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
  motion=null
  canvas.releasePointerCapture(m.id)
  if(!cancel&&!m.active&&m.area) {
    if(!m.shift||!selected.delete(m.area.id)) selected.add(m.area.id)
  } else if(!cancel&&!m.active&&m.toggle) selected.delete(m.hit.id)
  else if(!cancel&&!m.active&&m.hit&&!m.spin&&!m.shift) selectItems([m.hit])
  if(!cancel&&m.update?.length) {
    if(m.copy&&!m.spin) {
      const add=duplicate(m.update,0,0)
      board.edit({add})
      selectItems(add)
    } else board.edit({update:m.update})
    syncBoard()
  }
  refresh()
}
function scene() {
  if(!motion?.update) return preview()
  if(motion.copy&&!motion.spin) return items.concat(motion.update)
  const changes=new Map(motion.update.map(i=>[i.id,i]))
  return items.map(i=>changes.get(i.id)||i)
}
function overlay() {
  if(tool!=='V') return
  const {zoom,x,y}=camera.view
  ctx.save()
  ctx.translate(width/2-x*zoom,height/2-y*zoom)
  ctx.scale(zoom,zoom)
  ctx.lineWidth=1/zoom
  ctx.strokeStyle='#2563eb'
  const list=objects()
  if(motion?.rect) {
    const b=motion.rect
    ctx.strokeRect(b.x,b.y,b.w,b.h)
  } else if(!motion&&list.length===1&&!list[0].lock) {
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
function setupEditing() {
  const panel=byId('editing')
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
    panel.append(row)
  }
  for(const group of [
    {all:'全選択',clear:'選択解除',copy:'コピー',cut:'切り取り',paste:'貼付',duplicate:'複製',delete:'削除'},
    {full:'完全ロック',position:'位置ロック',unlock:'解除',unlockAll:'全解除'},
    {x0:'左',x1:'左右中央',x2:'右',y0:'上',y1:'上下中央',y2:'下',xgap:'横等間隔',ygap:'縦等間隔'},
    {sizeW:'幅を揃える',sizeH:'高さを揃える',sizeWH:'両方'},
    {front:'最前面',up:'1段前',down:'1段後ろ',back:'最背面'}
  ]) {
    if(group.x0) panel.append(byId('basis'))
    const row=document.createElement('div')
    for(const [op,label] of Object.entries(group)) {
      const button=document.createElement('button')
      button.textContent=label
      button.dataset.op=op
      button.onclick=()=>command(op)
      row.append(button)
    }
    panel.append(row)
  }
}
function showEditing() {
  const list=objects(),i=list[0]
  byId('editing').hidden=tool!=='V'
  for(const field of document.querySelectorAll('#editing input')) {
    const key=field.id.slice(7)
    field.disabled=list.length!==1||!!i.lock
    if(document.activeElement!==field) field.value=list.length===1?Number((i[key]||0).toFixed(4)):''
  }
  if(i?.lock&&list.length===1) byId('summary').textContent+=i.lock==='full'?' 完全ロック':' 位置ロック'
  const memo=list.find(o=>o.type==='card')||items.find(o=>o.type==='card')
  if(input.dataset.id!==memo?.id) {
    input.dataset.id=memo?.id||''
    input.value=memo?.text||''
  }
  input.disabled=byId('draw').disabled=!memo||memo.lock==='full'
}
function editKey(e) {
  if(e.altKey||e.metaKey||motion||drag||gesture) return false
  const op=e.ctrlKey?({a:'all',c:'copy',x:'cut',v:'paste',d:'duplicate',z:e.shiftKey?'redo':'undo',y:'redo'})[e.key.toLowerCase()]:
    e.key.startsWith('Arrow')?e.key:e.key==='Delete'?'delete':null
  if(!op||tool!=='V'&&!['undo','redo'].includes(op)) return false
  e.preventDefault()
  if(['undo','redo'].includes(op)) byId(op).click()
  else command(op)
  return true
}
