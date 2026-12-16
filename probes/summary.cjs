const fs = require('node:fs')
const path = require('node:path')
const rows = JSON.parse(fs.readFileSync(path.join(__dirname,'results.json'),'utf8'))
const metrics = ['ready','fps','frame95','draw95']
if(rows.length!==72) throw Error('Expected 72 runs')
for(const mixed of [false,true]) {
  for(const channel of ['chrome','msedge']) {
    for(const count of [500,2000,10000]) {
      const data = ['qd','canvas'].map(engine=>{
        const runs = rows.filter(r=>r.mixed===mixed && r.channel===channel && r.count===count && r.engine===engine)
        if(runs.map(r=>r.trial).sort().join()!=='1,2,3') throw Error('Missing or duplicate trial')
        return metrics.map(key=>{
          const values = runs.map(r=>r[key]).sort((a,b)=>a-b)
          if(!values.every(Number.isFinite)) throw Error(key)
          return values[1].toFixed(1)
        })
      })
      const cells=metrics.map((_,i)=>data[0][i]+' / '+data[1][i])
      console.log('| '+[mixed?'混合':'図形',channel==='chrome'?'Chrome':'Edge',count,...cells].join(' | ')+' |')
    }
  }
}
