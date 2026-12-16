const count = Number(new URLSearchParams(location.search).get('n'))
const mixed = new URLSearchParams(location.search).has('mixed')
const container = document.querySelector('main')
const editor = Editor && new Editor({container,grid:'none'})
const canvas = editor?.canvas ?? container.appendChild(document.createElement('canvas'))
const width = canvas.width = innerWidth
const height = canvas.height = innerHeight
const ctx = canvas.getContext('2d')
const cols = Math.ceil(Math.sqrt(count*16/9))
const records = Array.from({length:count}, (_,i)=>({
  id:'s'+i,typeName:'shape',type:'geo',z:i,rot:0,
  x:i%cols*100,y:Math.floor(i/cols)*100,
  props:{geo:i%2?'ellipse':'rectangle',w:80,h:60,color:'blue',size:'m',dash:'solid',fill:'solid'}
}))
function connect(a,b,line) {
  const x=a.x+40+40*Math.cos(a.rot), y=a.y+30+40*Math.sin(a.rot)
  return {...line,x,y,props:{...line.props,dx:b.x-x,dy:b.y+30-y}}
}
if(mixed) {
  for(let i=2;i<count;i++) {
    const s=records[i]
    if(i%5===2 && (i-2)%cols<cols-1) {
      s.type='line'
      records[i]=connect(records[i-2],records[i-1],s)
    } else if(i%5===3) Object.assign(s.props,{label:'会議',font:'sans'})
    else if(i%5===4) s.rot=Math.PI/6
  }
}
let scene = records
if (editor) editor.store.loadSnapshot({document:{store:Object.fromEntries(records.map(s=>[s.id,s]))}})
function draw(cam) {
  if (editor) {
    editor.camera = cam
    editor.render()
    return
  }
  ctx.resetTransform()
  ctx.fillStyle = 'white'
  ctx.fillRect(0,0,width,height)
  ctx.setTransform(cam.z,0,0,cam.z,cam.x*cam.z,cam.y*cam.z)
  ctx.fillStyle = '#dfe5fb'
  ctx.strokeStyle = '#4263eb'
  ctx.lineWidth = 4
  const right=(width+64)/cam.z, bottom=(height+64)/cam.z, min=-64/cam.z
  for (const {x,y,props:p,type,rot} of scene) {
    if(x+cam.x>right || y+cam.y>bottom || x+cam.x+p.w<min || y+cam.y+p.h<min) continue
    ctx.beginPath()
    if(type==='line') {
      ctx.moveTo(x,y)
      ctx.lineTo(x+p.dx,y+p.dy)
      ctx.stroke()
      continue
    }
    if(rot) {
      ctx.save()
      ctx.translate(x+40,y+30)
      ctx.rotate(rot)
      ctx.translate(-x-40,-y-30)
    }
    if(p.geo==='ellipse') ctx.ellipse(x+p.w/2,y+p.h/2,p.w/2,p.h/2,0,0,2*Math.PI)
    else ctx.rect(x,y,p.w,p.h)
    ctx.fill()
    ctx.stroke()
    if(rot) ctx.restore()
    if(p.label) {
      ctx.save()
      ctx.fillStyle=ctx.strokeStyle
      ctx.font="500 20px -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif"
      ctx.textAlign='center'
      ctx.textBaseline='middle'
      ctx.fillText(p.label,x+40,y+30)
      ctx.restore()
    }
  }
}
function camera(i) {
  const z = width/(cols*100)*(1.2+0.2*Math.sin(i*Math.PI/30))
  return {z,x:(width/z-cols*100)*(0.5+0.5*Math.cos(i*Math.PI/30)),y:0}
}
const frame = ()=>new Promise(resolve=>requestAnimationFrame(resolve))
const check = ok=>{if(!ok) throw Error('scene verification failed')}
draw(camera(0))
window.testScene = async ()=>{
  await frame()
  await frame()
  const ready = performance.now()
  for(let i=0;i<10;i++){draw(camera(i));await frame()}
  const times=[], cpu=[]
  let last=await frame()
  for(let i=0;i<60;i++){
    const start=performance.now()
    draw(camera(i))
    cpu.push(performance.now()-start)
    const now=await frame()
    times.push(now-last)
    last=now
  }
  const get = id=>editor ? editor.store.get(id) : scene.find(s=>s.id===id)
  const put = s=>{if(editor) editor.store.put(s); else scene[s.z]=s}
  const move = () => {
    for(const id of ['s0','s1']){
      const s=get(id)
      put({...s,x:s.x+15,rot:mixed && id==='s0'?Math.PI/2:0})
    }
    if(mixed) put(connect(get('s0'),get('s1'),get('s2')))
  }
  const before=scene.slice(0,3)
  if(editor) editor.store.transact(move)
  else move()
  check(get('s0').x===15 && get('s1').x===115)
  if(mixed) {
    const line=get('s2')
    check(Math.abs(line.x-55)<0.01 && line.y===70 && line.x+line.props.dx===115 && line.props.dy===-40)
  }
  if(editor) editor.store.undo()
  else scene.splice(0,3,...before)
  check(get('s0').x===0 && get('s1').x===100)
  if(mixed) check(get('s0').rot===0 && get('s2').x===80 && get('s2').props.dx===20)
  draw({x:0,y:0,z:1})
  for(const x of [40,140]) check(ctx.getImageData(x,30,1,1).data[0]===223)
  const png = await new Promise(resolve=>canvas.toBlob(resolve))
  check(png?.type==='image/png' && png.size>100)
  const p95 = values=>values.sort((a,b)=>a-b)[56]
  return {ready,fps:60000/times.reduce((a,b)=>a+b),frame95:p95(times),draw95:p95(cpu)}
}
