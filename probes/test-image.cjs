const {chromium}=require('playwright')
const {pathToFileURL}=require('node:url')
const path=require('node:path')
async function run(channel){
  const browser=await chromium.launch({channel,headless:true})
  try{
    const page=await browser.newPage({offline:true})
    await page.goto(pathToFileURL(path.join(__dirname,'canvas.html')).href+'?n=500')
    const result=await page.evaluate(async()=>{
      await window.ready
      const el=document.createElement('canvas')
      el.width=2560;el.height=1860
      const ctx=el.getContext('2d'),pixels=ctx.createImageData(el.width,el.height)
      let seed=1234
      for(let i=0;i<pixels.data.length;i++){
        seed=(Math.imul(1664525,seed)+1013904223)>>>0
        pixels.data[i]=seed>>>24
      }
      ctx.putImageData(pixels,0,0)
      const blob=await png(el)
      const asset=await imageAsset(blob)
      edit([...nodes.values()].filter(o=>o.kind==='image').map(o=>({...o,asset})))
      const start=performance.now(),data=await pack(),saved=performance.now()
      await restore(data)
      const end=performance.now()
      const images=[...nodes.values()].filter(o=>o.kind==='image')
      assert(images.length===50&&new Set(images.map(o=>o.asset)).size===1)
      assert(images[0].asset.bitmap.width===2560&&images[0].asset.bitmap.height===1860)
      const tick=()=>new Promise(resolve=>requestAnimationFrame(resolve))
      for(let i=0;i<10;i++){render();await tick()}
      const begin=await tick()
      for(let i=0;i<60;i++){
        cam.x=-90*(1+Math.cos(i*Math.PI/30))
        cam.z=.23+.04*Math.sin(i*Math.PI/30)
        render()
        await tick()
      }
      return {source:blob.size,bytes:data.length,save:saved-start,load:end-saved,fps:60000/(performance.now()-begin)}
    })
    console.log(JSON.stringify({channel,...result}))
  }finally{await browser.close()}
}
run('chrome').then(()=>run('msedge')).catch(e=>{console.error(e);process.exitCode=1})
