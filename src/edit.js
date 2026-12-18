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
function groupCommand(op,list) {
  const [first]=list
  if(!first||list.some(motionLocked)) return
  const parent=first.groupId??null
  if(list.some(i=>(i.groupId??null)!==parent)) return
  if(op==='group'&&list.length>1) {
    const g=board.create('group',{name:'グループ',groupId:parent,z:items.at(-1).z+1})
    commitScene({add:[g],update:list.map(i=>({...i,groupId:g.id}))})
    selectItems([g])
  } else if(op==='join'&&first.type==='group'&&list.length>1) {
    commitScene({update:list.slice(1).map(i=>({...i,groupId:first.id}))})
    selectItems([first])
  } else if(op==='extract'&&parent) {
    commitScene({update:list.map(i=>({...i,groupId:ancestors(i)[0].groupId}))})
  } else if(op==='ungroup'&&first.type==='group'&&list.length===1) {
    const children=items.filter(i=>i.groupId===first.id)
    commitScene({remove:[first.id],update:children.map(i=>({...i,groupId:parent}))})
    selectItems(children)
  } else if(op==='rename'&&first.type==='group') {
    const name=prompt('グループ名',first.name)
    if(name!==null) commitScene({update:[{...first,name}]})
  } else return
  syncBoard()
}
function arrange(op,list) {
  const [k,d]=op.startsWith('x')?['x','w']:['y','h']
  const last=list.find(i=>i.id===[...selected].at(-1))||list.at(-1)
  const mode=byId('basis').value
  const ref=mode==='last'?box(last):envelope(list)
  const movable=list.filter(i=>!motionLocked(i))
  if(op.startsWith('size')) return movable.filter(i=>i!==last).map(i=>transform(i,{
    w:op==='sizeH'?i.w:last.w,h:op==='sizeW'?i.h:last.h
  }))
  if(op.endsWith('gap')) {
    const sorted=list.slice().sort((a,b)=>box(a)[k]-box(b)[k])
    const update=[]
    // 固定要素を区切りとして各区間の隙間を揃える。
    let start=0
    for(let end=1;end<sorted.length;end++) {
      if(!motionLocked(sorted[end])&&end!==sorted.length-1) continue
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
    const target=mode==='area'?items.find(a=>a.id===rootOf(i).areaId):ref
    if(!target||mode==='last'&&i===last) return []
    const delta=anchors(target,k,d)[index]-anchors(box(i),k,d)[index]
    return delta?[transform(i,{[k]:i[k]+delta})]:[]
  })
}
function reorder(op,list) {
  const order=items.filter(i=>i.type!=='area'&&i.type!=='group')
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
  if(op==='parent') {
    selectItems(list.map(i=>ancestors(i)[0]||i))
    return refresh()
  }
  if(['group','join','extract','rename','ungroup'].includes(op)) return groupCommand(op,list)
  if(op==='all') selectItems(items.filter(i=>i.type!=='area'&&!i.groupId))
  else if(op==='clear') selected.clear()
  else if(op==='paste'||op==='duplicate') {
    add=duplicate(op==='paste'?clipboard:expand(list),20,20)
    if(op==='paste') {
      try { imageBudget(new Set([...items,...add].map(i=>i.asset).filter(Boolean))) }
      catch(error) { return announce(error.message) }
    }
    if(add.length) selectItems(add.filter(i=>!i.groupId))
  } else if(['cut','copy','delete'].includes(op)) {
    const allowed=expand(list.filter(i=>!inherited(i)&&i.lock!=='full'&&(i.type!=='group'||!motionLocked(i))))
    if(op!=='delete'&&list.length) clipboard=op==='copy'?expand(list):allowed
    if(op!=='copy') remove=allowed.map(i=>i.id)
  } else if(['full','position','unlock','unlockAll'].includes(op)) {
    const lock=op.startsWith('unlock')?null:op
    update=(op==='unlockAll'?items:list.filter(i=>!inherited(i))).filter(i=>(i.lock||null)!==lock && !(lock==='position'&&i.lock==='full')).map(i=>({...i,lock}))
  } else if(['front','up','down','back'].includes(op)) update=reorder(op,expand(list.filter(i=>!inherited(i)&&!(i.type==='group'&&motionLocked(i)))))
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
function startMotion(e,hit) {
  const p=cursorPoint(e), list=objects()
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
  if(m.sizing) {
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
  if(!motion&&list.length===1&&list[0].type==='sticky'&&!motionLocked(list[0]))
    dots.push(stickyGrip(list[0]))
  if(!motion&&list.length===1&&list[0].type==='image'&&!motionLocked(list[0]))
    dots.push(imageGrip(list[0]))
  if(!motion&&list.length===1&&list[0].type==='connector'&&!motionLocked(list[0]))
    dots.push(...list[0].points.map(p=>turn(list[0],p)))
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
    {group:'グループ化',ungroup:'グループ解除',rename:'名前変更',join:'追加',extract:'取り出し',parent:'親を選択'},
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
    field.disabled=list.length!==1||!!motionLocked(i)
    if(document.activeElement!==field) field.value=list.length===1?Number((i[key]||0).toFixed(4)):''
  }
  if(list.length===1&&(i.lock||inherited(i))) byId('summary').textContent+=fullyLocked(i)?' 完全ロック':' 位置ロック'
  const memo=list.find(writableText)||items.find(o=>o.type==='card')
  if(input.dataset.id!==memo?.id) {
    input.dataset.id=memo?.id||''
    loadText(memo)
  }
  byId('rich').disabled=input.disabled=byId('draw').disabled=!memo||fullyLocked(memo)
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
