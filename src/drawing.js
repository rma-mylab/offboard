const kinds = {R:'四角形',O:'円・楕円',L:'直線',A:'矢印',P:'ペン',round:'角丸四角形',triangle:'三角形',diamond:'ひし形',both:'両端矢印',poly:'折れ線',bubble:'吹き出し'}
const defaults = {stroke:'#2563eb',fill:'#dbeafe',solid:true,line:true,weight:3,dash:'実線',fade:0,radius:16,tip:'三角'}
let preset = {...defaults}, copied, gesture, hover
const linear = k => ['L','A','both','poly','P'].includes(k)
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y)
function bounds(points) {
  let x=Infinity,y=Infinity,r=-Infinity,b=-Infinity
  for(const p of points) {
    x=Math.min(x,p.x)
    y=Math.min(y,p.y)
    r=Math.max(r,p.x)
    b=Math.max(b,p.y)
  }
  return {x,y,w:r-x,h:b-y}
}

const vertices = {
  triangle:[[.5,0],[1,1],[0,1]],
  diamond:[[.5,0],[1,.5],[.5,1],[0,.5]],
  bubble:[[0,0],[1,0],[1,.78],[.45,.78],[.18,1],[.25,.78],[0,.78]]
}
function outline({kind:k,x,y,w,h,points,format:f}) {
  const path=new Path2D()
  if(linear(k)) {
    path.moveTo(points[0].x,points[0].y)
    for(const p of points.slice(1)) path.lineTo(p.x,p.y)
    if(points.length===1) path.lineTo(x+.001,y)
  } else if(k==='O') path.ellipse(x+w/2,y+h/2,w/2,h/2,0,0,2*Math.PI)
  else if(k==='R'||k==='round') path.roundRect(x,y,w,h,f.radius)
  else {
    for(const [u,v] of vertices[k]) path.lineTo(x+w*u,y+h*v)
    path.closePath()
  }
  return path
}

function drawShape(c,i,zoom,chosen,hot) {
  const {kind:k,format:f,points,x,y,w,h}=i
  const path=outline(i)
  c.save()
  rotateCanvas(c,i)
  c.globalAlpha=1-f.fade/100
  c.lineCap=c.lineJoin='round'
  if(!linear(k)&&f.solid) {
    c.fillStyle=f.fill
    c.fill(path)
  }
  if(f.line) {
    c.strokeStyle=c.fillStyle=f.stroke
    c.lineWidth=f.weight
    c.setLineDash(f.dash==='破線'?[4*f.weight,3*f.weight]:f.dash==='点線'?[.01,2*f.weight]:[])
    c.stroke(path)
    c.setLineDash([])
    if((k==='A'||k==='both')&&points.length===2) {
      const [a,b]=points
      for(const [p,q] of k==='A'?[[a,b]]:[[a,b],[b,a]]) {
        c.save()
        c.translate(q.x,q.y)
        c.rotate(Math.atan2(q.y-p.y,q.x-p.x))
        const size=Math.min(distance(a,b)/3,9+2*f.weight)
        c.beginPath()
        if(f.tip==='丸') c.arc(0,0,size/2,0,2*Math.PI)
        else {
          c.moveTo(-size,-size/2)
          c.lineTo(0,0)
          c.lineTo(-size,size/2)
        }
        if(f.tip==='開き') c.stroke()
        else c.fill()
        c.restore()
      }
    }
  }
  c.globalAlpha=1
  c.strokeStyle='#2563eb'
  if(chosen) {
    c.lineWidth=1/zoom
    c.strokeRect(x-4/zoom,y-4/zoom,w+8/zoom,h+8/zoom)
  }
  if(hot) {
    if(byId('erase').selectedIndex) {
      c.beginPath()
      c.arc(hot.x,hot.y,radiusWorld(),0,2*Math.PI)
      c.clip()
    }
    c.globalAlpha=.5
    c.strokeStyle='#f97316'
    c.lineWidth=f.weight+6/zoom
    c.stroke(path)
  }
  c.restore()
}

function shapeHit(i,p,edgeOnly=false) {
  const open = linear(i.kind)
  const minSide = Math.min(i.w, i.h)
  const lineWidth = (edgeOnly && !i.format.line ? 0 : i.format.weight) + 8 / camera.view.zoom
  const margin = lineWidth / 2
  if (!open && (p.x < i.x - margin || p.x > i.x + i.w + margin ||
      p.y < i.y - margin || p.y > i.y + i.h + margin)) return false
  const path=outline(i)
  ctx.save()
  ctx.resetTransform()
  ctx.lineWidth=lineWidth
  ctx.lineCap='round'
  if (!open) ctx.lineJoin='round'
  // Reserve the central half of the shape for moving. Scaling the outline
  // keeps a short side from narrowing the resize region along a long side.
  const inside = !open && ctx.isPointInPath(path, p.x, p.y)
  const inMoveRegion = edgeOnly && minSide > 0 && inside &&
    ctx.isPointInPath(path, 2 * p.x - (i.x + i.w / 2), 2 * p.y - (i.y + i.h / 2))
  const hit = !inMoveRegion && (ctx.isPointInStroke(path, p.x, p.y) || !edgeOnly && inside)
  ctx.restore()
  return hit
}

// 各線分と消去円の交点で切り分け、円外の連続区間を残す。
function cut(points,p,r) {
  if(points.length===1) return distance(points[0],p)<=r?[]:null
  let run=[points[0]], changed=false
  const parts=[]
  for(let j=1;j<points.length;j++) {
    const a=points[j-1],b=points[j],dx=b.x-a.x,dy=b.y-a.y
    const len=dx*dx+dy*dy
    if(!len) continue
    const at=t=>({x:a.x+t*dx,y:a.y+t*dy})
    const mid=((p.x-a.x)*dx+(p.y-a.y)*dy)/len
    const span=Math.sqrt((r*r-distance(p,at(mid))**2)/len)
    const lo=Math.max(0,mid-span),hi=Math.min(1,mid+span)
    if(!(lo<hi)) {run.push(b);continue}
    changed=true
    if(lo>0) run.push(at(lo))
    if(run.length>1) parts.push(run)
    run=hi<1?[at(hi),b]:[]
  }
  if(run.length>1) parts.push(run)
  return changed?parts:null
}

const radiusWorld=()=>Number(byId('size').value)/2/camera.view.zoom
function eraseAt(p) {
  const r=radiusWorld()
  for(const i of items) {
    if(i.kind!=='P'||i.locked||motionLocked(i)) continue
    const range=r+i.format.weight/2
    if(!i.angle&&(p.x<i.x-range||p.x>i.x+i.w+range||p.y<i.y-range||p.y>i.y+i.h+range)) continue
    const runs=gesture.changes.get(i)??[i.points.map(q=>turn(i,q))]
    const next=[]
    let touched=false
    for(const run of runs) {
      const pieces=cut(run,p,range)
      if(!pieces) next.push(run)
      else {
        touched=true
        if(byId('erase').selectedIndex) next.push(...pieces)
      }
    }
    if(touched) gesture.changes.set(i,next)
  }
}
function preview() {
  if(gesture?.draft) return [...items,gesture.draft]
  if(!gesture?.changes.size) return items
  return items.flatMap(i=>gesture.changes.get(i)?.map(points=>({...i,angle:0,points,...bounds(points)}))??[i])
}
function cursorPoint(e) {
  return worldAt(camera.view,e.offsetX-width/2,e.offsetY-height/2)
}
function beginDrawing(e) {
  const p=cursorPoint(e)
  selected.clear()
  canvas.setPointerCapture(e.pointerId)
  const draft=tool==='E'?null:tool==='F'?
    board.create('area',{text:'エリア '+(areas().length+1),points:[p],z:(items.at(-1)?.z??-1)+1,...bounds([p])}):
    board.create('drawing',{kind:byId('kind').value,format:{...preset},
    points:[p],z:(items.at(-1)?.z??-1)+1,...bounds([p])})
  if(draft&&['L','A','both'].includes(draft.kind)) {
    const {point,ref}=snap(p)
    Object.assign(draft,{type:'connector',start:ref,points:[point]},bounds([point]))
  }
  gesture={id:e.pointerId,last:p,draft,changes:new Map()}
  moveDrawing(e)
}
function moveDrawing(e) {
  const p=cursorPoint(e)
  if(tool==='E') hover=p
  if(gesture?.id===e.pointerId) {
    const {last,draft}=gesture
    if(!draft) {
      const n=Math.max(1,Math.ceil(distance(last,p)/radiusWorld()*2))
      for(let j=1;j<=n;j++) eraseAt({x:last.x+(p.x-last.x)*j/n,y:last.y+(p.y-last.y)*j/n})
    } else if(distance(last,p)) {
      if(draft.kind==='poly') draft.points=[draft.points[0],{x:p.x,y:draft.points[0].y},p]
      else if(draft.kind==='P') draft.points.push(p)
      else if(draft.type==='connector') {
        const {point,ref}=snap(p)
        draft.end=ref
        draft.points[1]=point
      } else draft.points[1]=p
      Object.assign(draft,bounds(draft.points))
    }
    gesture.last=p
  }
  refresh()
}
function finishDrawing(cancel) {
  hover=null
  if(!gesture) return
  const {id,draft,changes}=gesture
  hints=[]
  gesture=null
  canvas.releasePointerCapture(id)
  if(!cancel&&draft&&(draft.kind==='P'||draft.w+draft.h>0)) {
    if(isArea(draft)) {
      delete draft.points
      if(Math.min(draft.w,draft.h)<48) return refresh()
      draft.parentAreaId=movedParent(draft,draft)
    }
    commitScene({add:[draft]})
    if(tool!=='P') selected.add(draft.id)
    completeTool()
  } else if(!cancel&&changes.size) {
    // 背面から断片を元の位置に挿入し、重なる z だけを繰り上げる。
    let nextZ=Number.MIN_SAFE_INTEGER
    const update=[],add=[],remove=[]
    for(const i of items) {
      const runs=changes.get(i)
      if(runs?.length===0) {
        remove.push(i.id)
        continue
      }
      nextZ=Math.max(nextZ,i.z)
      if(!runs) {
        if(nextZ!==i.z) update.push({...i,z:nextZ})
        nextZ++
        continue
      }
      runs.forEach((points,index)=>{
        const part={...i,angle:0,points,...bounds(points),z:nextZ++}
        if(index) add.push(board.create(i.type,part))
        else update.push(part)
      })
    }
    commitScene({update,add,remove})
  }
  items=board.snapshot()
  refresh()
}

const variants = {
  R: ['R', 'round', 'triangle', 'diamond', 'bubble'],
  L: ['L', 'poly'],
  A: ['A', 'both']
}

function setupDrawing() {
  byId('erase').onchange=updateTool
  const kind=byId('kind')
  kind.add(new Option('種類を選択',''))
  kind.options[0].disabled=true
  for(const [key,name] of Object.entries(kinds)) kind.add(new Option(name,key))
  kind.onchange=()=>{
    const value=kind.value
    chooseTool(Object.keys(variants).find(key => variants[key].includes(value)) || value)
    kind.value=value
    if(value==='round') preset.radius=16
    updateTool()
    canvas.focus()
  }
  for(const key of Object.keys(defaults)) {
    const field=byId(key)
    if (key === 'stroke' || key === 'fill') {
      bindColor(field, () => drawingColorContext(key), color => applyFormat({ [key]: color }))
      continue
    }
    field.onchange=()=>{
      const value=field.type==='checkbox'?field.checked:field.type==='number'?
        Math.max(+field.min,Math.min(+field.max,Math.round(+field.value))):field.value
      applyFormat({[key]:value})
    }
  }
  byId('copyStyle').onclick=()=>{
    copied={...targets()[0].format}
    refresh()
    announce('書式をコピーしました')
  }
  byId('pasteStyle').onclick=()=>applyFormat(copied)
  byId('lockPen').onchange=e=>{
    board.edit({update:targets().filter(i=>i.kind==='P'&&!fullyLocked(i)).map(i=>({...i,locked:e.target.checked}))})
    items=board.snapshot()
    refresh()
  }
}
function targets() {
  return tool==='V'?items.filter(i=>i.kind&&selected.has(i.id)):[]
}
function drawingColorContext(key, chosen = targets()) {
  if (tool === 'E') return
  if (!chosen.length) return { key: tool, scope: '次の描画', colors: [preset[key]] }
  const editable = chosen.filter(i => !fullyLocked(i))
  if (!editable.length) return
  return {
    key: editable.map(i => i.id).join(','),
    scope: '選択中の図形 ' + editable.length + ' 件' + (editable.length < chosen.length ? '（完全ロックを除く）' : ''),
    colors: editable.map(i => i.format[key])
  }
}
function applyFormat(change, chosen = targets()) {
  const update=chosen.filter(i=>!fullyLocked(i)).map(i=>({...i,format:{...i.format,...change}}))
  if(update.length) {
    board.edit({update})
    items=board.snapshot()
  } else if(!chosen.length) Object.assign(preset,change)
  refresh()
}
let drawingDetailsActive = false
function showDrawing() {
  if (!kinds[tool]) byId('kind').value=''
  const [i]=targets()
  const detailsActive = !!(i || kinds[tool])
  if (detailsActive !== drawingDetailsActive) {
    byId('drawingDetails').open = detailsActive
    drawingDetailsActive = detailsActive
  }
  byId('drawingHeading').textContent=tool==='E'?'消しゴム設定':i?'選択対象の書式':'次の描画の書式'
  byId('eraser').hidden=tool!=='E'
  byId('format').hidden=tool==='E'
  const fixed=!!i&&targets().every(fullyLocked)
  for(const field of document.querySelectorAll('#format input,#format select,#format button')) field.disabled=fixed
  byId('copyStyle').disabled=!i
  byId('pasteStyle').disabled=!copied||fixed
  byId('lockPen').parentElement.hidden=i?.kind!=='P'
  byId('lockPen').disabled=fixed
  byId('lockPen').checked=!!i?.locked
  for(const [key,value] of Object.entries(i?.format??preset)) {
    const field=byId(key)
    if (key === 'stroke' || key === 'fill') showColor(field, drawingColorContext(key)?.colors ?? [value])
    else if(document.activeElement!==field||field.type!=='number')
      field[typeof value==='boolean'?'checked':'value']=value
  }
}
