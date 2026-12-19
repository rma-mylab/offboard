const writableText=i=>i&&(['card','sticky','text','connector'].includes(i.type)||i.type==='drawing'&&i.kind!=='P')
const stickyGrip=i=>turn(i,{x:i.x+i.w,y:i.y+i.h})
const paperColors=['#fff2ad','#ffcedd','#c8f3dc','#cce6ff','#e1d4ff']
const initialStyle={font:'sans-serif',size:18,color:'#1e293b',spacing:1.4,indent:0,list:''}
const initialBox={align:'center',vertical:'middle',padding:8}
let draftText, marks, baseStyle, boxStyle, paper, shape, lastSticky
let draftEdited = false, draftChange = 0
const controls=new Map()
const paragraphs=['spacing','indent','list']

// textarea と同じ UTF-16 オフセット。編集時のみ展開し、Board は連続した書式ごとに保持。
function expandText(i) {
  const styles=Array(i.text?.length||0).fill(i.rich?.base||initialStyle)
  for(const {start,end,style} of i.rich?.runs||[]) styles.fill(style,start,end)
  return styles
}
function loadText(i={}) {
  if (draftEdited) draftChange++
  draftEdited = false
  draftText=input.value=i.text||''
  marks=expandText(i)
  baseStyle=i.rich?.base||{...initialStyle,color:i.ink||initialStyle.color}
  boxStyle=i.rich?.box||initialBox
  paper=i.paper||paperColors[0]
  shape=''
  for(const key of ['paper','shape']) controls.get(key).parentElement.hidden=i.type!=='sticky'
  showStyle()
}
function showStyle() {
  const style=input.selectionStart===input.selectionEnd?baseStyle:marks[input.selectionStart]||baseStyle
  for(const [key,el] of controls) {
    const value=({paper,shape,...boxStyle,...style})[key]
    if(key==='color') showColor(el, textRangeColors())
    else if(el.type==='checkbox') el.checked=!!value
    else el.value=value??'#ffff80'
  }
}
function textRangeColors() {
  const { selectionStart: start, selectionEnd: end } = input
  if (start !== end) return marks.slice(start, end).map(style => style.color)
  return [baseStyle.color, ...marks.map(style => style.color)]
}
input.addEventListener('select',showStyle)
input.addEventListener('click',showStyle)
input.addEventListener('keyup',showStyle)
let editStart
input.onbeforeinput=e=>{
  if(composing&&e.inputType==='insertLineBreak') e.preventDefault()
  editStart=input.selectionStart
}
input.oninput=()=>{
  const next=input.value
  if (next !== draftText) {
    const wasEdited=draftEdited
    draftEdited = true
    draftChange++
    if(!wasEdited) showTextDraftStatus(items.find(i=>i.id===input.dataset.id))
    showSaveState()
  }
  let a=0,b=draftText.length,c=next.length
  while(a<(editStart??b)&&a<b&&a<c&&draftText[a]===next[a]) a++
  while(b>a&&c>a&&draftText[b-1]===next[c-1]) { b--; c-- }
  // 強調範囲の境界に挿入する文字には通常書式を使う。
  const left=marks[a-1],right=marks[a]
  const style=b>a?right||baseStyle:left===right?left||baseStyle:baseStyle
  marks.splice(a,b-a,...Array(c-a).fill(style))
  draftText=next
  editStart=undefined
  showStyle()
}
function formatText(key,value) {
  const wasEdited=draftEdited
  draftEdited = true
  draftChange++
  if(!wasEdited) showTextDraftStatus(items.find(i=>i.id===input.dataset.id))
  showSaveState()
  let a=input.selectionStart,b=input.selectionEnd
  if(a===b) { a=0; b=draftText.length }
  if(paragraphs.includes(key)) {
    a=draftText.slice(0,a).lastIndexOf('\n')+1
    const end=draftText.indexOf('\n',Math.max(a,b-1))
    b=end<0?draftText.length:end+1
  }
  if(key==='paper') paper=value
  else if(key==='shape') shape=value
  else if(key in initialBox) boxStyle={...boxStyle,[key]:value}
  else {
    if(!a&&b===draftText.length) baseStyle={...baseStyle,[key]:value}
    for(let j=a;j<b;j++) marks[j]={...marks[j],[key]:value}
  }
  showStyle()
}
function indentText(delta) {
  formatText('indent',Math.min(8,Math.max(0,Number(controls.get('indent').value)+delta)))
}
function styleField(key,title,options,fields='textStyle') {
  if (key === 'color') {
    const button = document.createElement('button')
    button.id = 'rich-color'
    button.type = 'button'
    button.textContent = title
    button.title = '文字欄から Ctrl＋Shift＋Enter で開く'
    bindColor(button, () => {
      const memo = board.get(input.dataset.id)
      if (!writableText(memo) || fullyLocked(memo)) return
      const { selectionStart: start, selectionEnd: end } = input
      return {
        key: [memo.id, draftChange, start, end].join(','),
        colors: textRangeColors(),
        scope: textTargetName(memo) + (start === end ? ' の文字全体（反映前）' : ' の選択した文字（反映前）')
      }
    }, color => formatText('color', color))
    byId(fields).append(button)
    controls.set(key, button)
    return
  }
  const label=document.createElement('label')
  label.textContent=title
  const el=document.createElement(Array.isArray(options)?'select':'input')
  if(Array.isArray(options)) for(const [v,name] of options) el.add(new Option(name,v))
  else if(typeof options==='object') Object.assign(el,{type:'number',...options})
  else el.type=options||'checkbox'
  el.id='rich-'+key
  el.onchange=()=>formatText(key,el.type==='checkbox'?el.checked:el.type==='number'?
    Math.max(+el.min,Math.min(+el.max,Number(el.value))):el.value)
  label.append(el)
  byId(fields).append(label)
  controls.set(key,el)
}
styleField('font','フォント',[
  ['sans-serif','ゴシック'],['serif','明朝'],['monospace','等幅'],['Meiryo','メイリオ'],
  ['Yu Gothic','游ゴシック'],['Yu Mincho','游明朝'],['Arial','Arial']
])
styleField('size','サイズ',{min:8,max:120})
styleField('color','文字色')
styleField('marker','マーカー','color')
for(const [k,t] of Object.entries({bold:'太字',italic:'斜体',underline:'下線',strike:'取消線'})) styleField(k,t)
const clearMarker=document.createElement('button')
clearMarker.textContent='マーカー解除'
clearMarker.onclick=()=>formatText('marker',null)
byId('textStyle').append(clearMarker)
styleField('list','リスト',[['','なし'],['dot','箇条書き'],['number','番号付き']],'textLayoutFields')
styleField('spacing','行間',{min:1,max:4,step:.1},'textLayoutFields')
styleField('indent','字下げ',{min:0,max:8},'textLayoutFields')
styleField('padding','余白',{min:0,max:80},'textLayoutFields')
styleField('align','水平',[['left','左'],['center','中央'],['right','右']],'textLayoutFields')
styleField('vertical','垂直',[['top','上'],['middle','中央'],['bottom','下']],'textLayoutFields')
styleField('shape','付箋',[['','維持'],['square','正方形'],['wide','横長'],['tall','縦長']])
styleField('paper','紙色','color')
const colors=document.createElement('datalist')
colors.id='pastels'
for(const color of paperColors) colors.append(new Option(color,color))
controls.get('paper').setAttribute('list',colors.id)
byId('rich').append(colors)

function applyText(i) {
  const runs=[]
  let previous
  for(const [start,style] of marks.entries()) {
    const token=JSON.stringify(style)
    if(token===previous) runs.at(-1).end++
    else runs.push({start,end:start+1,style})
    previous=token
  }
  let n={...i,text:draftText,ink:baseStyle.color,rich:{base:baseStyle,runs,box:boxStyle}}
  if(i.type==='sticky') {
    n.paper=paper
    if(!motionLocked(i)) {
      if(shape) Object.assign(n,{w:shape==='wide'?240:160,h:shape==='tall'?240:160})
      n=growSticky(n)
    }
    lastSticky=n
  }
  if(JSON.stringify(n)!==JSON.stringify(i)) commitScene({update:[n]})
}
function newText(p,sticky,source=lastSticky) {
  if(draftEdited) return continueTextDraft()
  const i=board.create(sticky?'sticky':'text',{...p,z:(items.at(-1)?.z??-1)+1,text:'',
    w:sticky?source?.w||160:240,h:sticky?source?.h||160:90,
    rich:{base:sticky&&source?.rich?.base||initialStyle,box:sticky&&source?.rich?.box||initialBox,runs:[]}})
  if(sticky) i.paper=source?.paper||paperColors[0]
  commitScene({add:[i]})
  selectItems([i])
  syncBoard()
  editCard(i,false)
}
function growSticky(i) {
  const h=Math.max(i.h,layoutText(ctx,i,false))
  return h===i.h?i:{...i,h}
}

const graphemes=new Intl.Segmenter('ja')
function layoutText(c,i,draw) {
  c.save()
  const styles=expandText(i),base=i.rich.base
  const {padding,align,vertical}=i.rich.box
  const label=linear(i.kind)
  const width=label?Math.max(i.w,180):i.w
  const center=centerOf(i)
  const lines=[]
  let offset=0,number=0,total=0
  for(const paragraph of i.text.split('\n')) {
    const first=styles[offset]||base
    number=first.list==='number'?number+1:0
    const prefix=number?number+'. ':first.list==='dot'?'• ':''
    const indent=first.indent*first.size
    let line
    function nextLine() {
      line={glyphs:[],w:indent,h:first.size*first.spacing}
      lines.push(line)
    }
    nextLine()
    for(const {segment,index} of graphemes.segment(prefix+paragraph)) {
      const s=index<prefix.length?first:styles[offset+index-prefix.length]
      const font=(s.italic?'italic ':'')+(s.bold?'bold ':'')+s.size+'px '+s.font
      c.font=font
      const w=c.measureText(segment).width
      if(line.glyphs.length&&line.w+w>width-padding*2) nextLine()
      const prev=line.glyphs.at(-1)
      if(prev&&prev.s===s) {
        prev.segment+=segment
        prev.w+=w
      } else line.glyphs.push({segment,font,s,w,x:line.w})
      line.w+=w
      line.h=Math.max(line.h,s.size*first.spacing)
    }
    offset+=paragraph.length+1
  }
  for(const l of lines) total+=l.h
  let y=label?center.y-total/2:vertical==='top'?i.y+padding:
    vertical==='bottom'?i.y+i.h-padding-total:center.y-total/2
  if(draw) {
    c.textAlign='left'
    c.textBaseline='middle'
    if(!label) {
      c.beginPath()
      c.rect(i.x,i.y,i.w,i.h)
      c.clip()
    }
    for(const l of lines) {
      const left=align==='left'?center.x-width/2+padding:
        align==='right'?center.x+width/2-padding-l.w:center.x-l.w/2
      const mid=y+l.h/2
      if(label) {
        c.fillStyle='white'
        c.fillRect(left,y,l.w,l.h)
      }
      for(const g of l.glyphs) {
        const {s,w}=g,x=left+g.x
        c.font=g.font
        if(s.marker) {
          c.fillStyle=s.marker
          c.fillRect(x,y,w,l.h)
        }
        c.fillStyle=s.color
        c.fillText(g.segment,x,mid)
        if(s.underline) c.fillRect(x,mid+s.size*.48,w,1)
        if(s.strike) c.fillRect(x,mid,w,1)
      }
      y+=l.h
    }
  }
  c.restore()
  return total+2*padding
}
input.onpaste=e=>{
  e.preventDefault()
  if(composing) return
  const plain=e.clipboardData?.getData('text/plain')
  if(!plain) return
  const a=input.selectionStart,b=input.selectionEnd
  const text=plain.replace(/\r\n?/g,'\n').slice(0,input.maxLength-input.value.length+b-a)
  if(!text) return
  editStart=a
  input.setRangeText(text,a,b,'end')
  input.dispatchEvent(new Event('input',{bubbles:true}))
}
let compositionBackup
input.addEventListener('compositionstart',()=>{
  compositionBackup={text:draftText,marks:marks.slice(),edited:draftEdited}
})
input.addEventListener('compositionend',()=>{
  if(compositionBackup?.text===draftText) {
    marks=compositionBackup.marks
    draftEdited=compositionBackup.edited
    showTextDraftStatus(items.find(i=>i.id===input.dataset.id))
    showSaveState()
  }
  compositionBackup=null
  showStyle()
})
