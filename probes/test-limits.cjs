const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
const url=pathToFileURL(path.join(__dirname,'canvas.html')).href
async function scaleTest(){
  await window.ready
  const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve))
  const base=cam.z, fps=[]
  for(const simple of [false,true,true,false]){
    let start
    for(let i=0;i<35;i++){
      if(i===5)start=await tick()
      const t=2*Math.PI*i/30
      cam={x:-100*(1+Math.sin(t)),y:0,z:base*(1.25+.25*Math.cos(t))}
      render(simple)
      await tick()
    }
    fps.push(30000/(performance.now()-start))
  }
  return fps
}
// Separate ZIP experiment. Do not change the interactive loader's accepted profile.
async function largeTest(){
  await window.ready
  const el=document.createElement('canvas')
  el.width=2560;el.height=1930
  const ctx=el.getContext('2d'),pixels=ctx.createImageData(el.width,el.height)
  let seed=1
  const images=[],paths=[]
  for(let i=0;i<5;i++){
    for(let j=0;j<pixels.data.length;j++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      pixels.data[j]=seed>>>24
    }
    ctx.putImageData(pixels,0,0)
    const data=await bytesOf(await png(el))
    assert(data.length<=20000000)
    images.push(data);paths.push('assets/'+i+'.png')
  }
  const records=[...nodes.values()]
  const imageNodes=records.filter(o=>o.kind==='image')
  const decoded=await Promise.all(images.map(data=>createImageBitmap(new Blob([data]))))
  imageNodes.forEach((o,i)=>{o.asset={bitmap:decoded[i%5]};o.src=paths[i%5]})
  render()
  const t=performance.now()
  const board=records.map(({asset,...o})=>o)
  const parts=[enc.encode(JSON.stringify({version:'large-test',count:500})),enc.encode(JSON.stringify(board)),
    ...images,await bytesOf(await png(canvas))]
  const files=['manifest.json','board.json',...paths,'preview.png']
  const data=archive(parts,files)
  const saved=performance.now()
  assert(data.length<=100000000)
  const loaded=unpack(data,files,[1024,10000000,...paths.map(()=>20000000),10000000])
  const copy=JSON.parse(dec.decode(loaded[1]))
  const assets=new Map()
  for(const [i,name] of paths.entries()){
    const bitmap=await createImageBitmap(new Blob([loaded[i+2]]))
    assert(bitmap.width===2560&&bitmap.height===1930)
    assets.set(name,{bitmap})
  }
  for(const o of copy)if(o.kind==='image'){
    o.asset=assets.get(o.src);assert(o.asset)
  }
  nodes=new Map(copy.map(o=>[o.id,o]))
  assert(nodes.size===500&&new Set(images.map(crc)).size===5)
  render()
  const end=performance.now()
  return {bytes:data.length,save:saved-t,load:end-saved}
}
async function recovery(write){
  const db=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('probe-recovery',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('drafts')
    req.onsuccess=()=>resolve(req.result)
    req.onerror=()=>reject(req.error)
  })
  await window.ready
  const bytes=write?await pack():null
  const tx=db.transaction('drafts',write?'readwrite':'readonly')
  const store=tx.objectStore('drafts')
  if(write)store.put(bytes,'revision')
  const result=store.get('revision')
  await new Promise((resolve,reject)=>{
    tx.oncomplete=resolve
    tx.onabort=()=>reject(tx.error)
  })
  db.close()
  if(!write)await restore(result.result)
  return [first('card').id,first('card').text,nodes.size]
}
async function run(channel){
  const browser=await chromium.launch({channel,headless:true})
  try{
    const ctx=await browser.newContext({offline:true})
    const p=await ctx.newPage()
    await p.goto(url+'?n=500')
    await p.evaluate(()=>window.ready)
    const session=await ctx.newCDPSession(p)
    await p.fill('#title','')
    await session.send('Input.imeSetComposition',{text:'かいぎ',selectionStart:3,selectionEnd:3})
    await session.send('Input.insertText',{text:'会議資料'})
    await p.click('#apply')
    const original=await p.evaluate(recovery,true)
    if(original[1]!=='会議資料')throw Error('composition')
    const crashed=p.waitForEvent('crash')
    session.send('Page.crash').catch(()=>{})
    await crashed
    await p.close()
    const next=await ctx.newPage()
    await next.goto(url+'?n=500')
    const restored=await next.evaluate(recovery,false)
    if(JSON.stringify(original)!==JSON.stringify(restored))throw Error('recovery')
    console.log(JSON.stringify({channel,recovered:true,imeSimulation:true}))
    console.log(JSON.stringify({channel,large:await next.evaluate(largeTest)}))
    await next.goto(url+'?n=10000')
    console.log(JSON.stringify({channel,fps:await next.evaluate(scaleTest)}))
  }finally{await browser.close()}
}
run('chrome').then(()=>run('msedge')).catch(e=>{console.error(e);process.exitCode=1})
