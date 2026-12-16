const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
const fs=require('node:fs')
const JSZip=require('jszip')
async function measure(){
  await window.ready
  const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve))
  await tick();await tick()
  const ready=performance.now(),base=cam.z
  const times=[]
  let last=await tick()
  for(let i=0;i<70;i++){
    const t=i*Math.PI/30
    cam={x:-100*(1+Math.sin(t)),y:0,z:base*(1.25+.25*Math.cos(t))}
    render()
    const next=await tick()
    if(i>=10)times.push(next-last)
    last=next
  }
  cam={x:0,y:0,z:base};render()
  const start=performance.now(),bytes=await pack(),saved=performance.now()
  await restore(bytes)
  const loaded=performance.now()
  assert(nodes.size===n)
  return {ready,fps:60000/times.reduce((a,b)=>a+b),p95:times.sort((a,b)=>a-b)[56],
    save:saved-start,load:loaded-saved,bytes:bytes.length}
}
async function verify(){
  const click=k=>$(k).click()
  const old=first('card'),root=first('group'),asset=first('image').asset
  const orig=JSON.stringify([...nodes.values()])
  click('move')
  assert(first('group').x===root.x+12&&first('card').y===old.y+6)
  click('rotate')
  const a=endpoint(first('card'),1)
  assert(a[1]!==old.y+6)
  click('copy')
  const copies=[...nodes.values()].slice(-5),line=copies[4]
  assert(copies[1].parent===copies[0].id&&copies[2].parent===copies[1].id&&
    line.a===copies[2].id&&line.b===copies[3].id&&line.a!==old.id)
  click('flip')
  assert(first('image').flip&&first('image').asset===asset)
  const text='締切 12月20日'
  input.value=text;input.setSelectionRange(3,text.length)
  input.dispatchEvent(new CompositionEvent('compositionstart'))
  input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}))
  assert(first('card').text===old.text)
  input.dispatchEvent(new CompositionEvent('compositionend'))
  click('bold')
  const bytes=await pack()
  assert(historyBack.length===5)
  for(let i=0;i<5;i++)click('undo')
  assert(JSON.stringify([...nodes.values()])===orig)
  for(let i=0;i<5;i++)click('redo')
  await restore(bytes)
  const card=first('card')
  assert(!historyBack.length&&card.id===old.id&&card.text===text&&card.bold.join()==='3,9'&&
    first('image').flip&&nodes.get(line.id).a===copies[2].id&&endpoint(card,1)[1]===a[1])
  const current=nodes
  const loading=restore(bytes)
  click('move')
  const moved=first('card')
  const rejected=await loading.then(()=>false,()=>true)
  assert(rejected&&nodes===current&&first('card')===moved)
  click('undo')
  const broken=bytes.slice();broken[50]^=1
  const parts=unpack(bytes),data=JSON.parse(dec.decode(parts[1]))
  data[0].parent=data[1].id
  parts[1]=enc.encode(JSON.stringify(data))
  for(const bad of [broken,archive(parts),bytes.slice(0,-1)]){
    let rejected=false
    try{await restore(bad)}catch{rejected=true}
    assert(rejected&&nodes===current)
  }
}
async function run(channel){
  const browser=await chromium.launch({channel,headless:true})
  try{
    for(const count of [500,2000,10000]){
      for(let trial=1;trial<=3;trial++){
        const p=await browser.newPage({offline:true,viewport:{width:1280,height:900}})
        const errors=[]
        p.on('pageerror',e=>errors.push(e.message))
        p.on('request',r=>{if(/^https?:/.test(r.url()))errors.push('network')})
        await p.goto(pathToFileURL(path.join(__dirname,'canvas.html')).href+'?n='+count)
        if(errors.length)throw Error(errors.join())
        const result=await p.evaluate(measure)
        if(count===500){
          await p.evaluate(verify)
          const cdp=await p.context().newCDPSession(p)
          async function heap(){
            await cdp.send('HeapProfiler.collectGarbage')
            return (await cdp.send('Runtime.getHeapUsage')).usedSize
          }
          result.before=await heap()
          await p.evaluate(()=>{
            for(let i=0;i<101;i++)$('move').click()
            assert(historyBack.length===100)
          })
          result.after=await heap()
          await p.evaluate(()=>{
            const x=first('card').x
            for(let i=0;i<101;i++)$('undo').click()
            assert(Math.abs(first('card').x-(x-1200))<1e-8&&historyBack.length===0&&future.length===100)
            for(let i=0;i<100;i++)$('redo').click()
            assert(first('card').x===x)
          })
          const download=p.waitForEvent('download')
          await p.click('#save')
          const file=await (await download).path()
          const zip=await JSZip.loadAsync(fs.readFileSync(file),{checkCRC32:true})
          if(Object.keys(zip.files).length!==4)throw Error('ZIP')
          const image=await zip.file('assets/image.png').async('nodebuffer')
          await p.setInputFiles('#photo',{name:'test.png',mimeType:'image/png',buffer:image})
          await p.waitForFunction(()=>!!first('image').asset.blob)
          await p.setInputFiles('#open',file)
          await p.waitForFunction(()=>historyBack.length===0&&nodes.size===505)
        }
        if(errors.length)throw Error(errors.join())
        console.log(JSON.stringify({channel,version:browser.version(),count,trial,...result}))
        await p.close()
      }
    }
  }finally{await browser.close()}
}
run('chrome').then(()=>run('msedge')).catch(e=>{console.error(e);process.exitCode=1})
