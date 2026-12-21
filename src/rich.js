const writableText=i=>i&&(['card','sticky','text','connector'].includes(i.type)||i.type==='drawing'&&i.kind!=='P')
const stickyGrip=i=>turn(i,{x:i.x+i.w,y:i.y+i.h})
const paperColors=['#fff2ad','#ffcedd','#c8f3dc','#cce6ff','#e1d4ff']
const initialStyle={font:'sans-serif',size:18,color:'#1e293b',spacing:1.4,indent:0,list:''}
const initialBox={align:'center',vertical:'middle',padding:8}
let draftText, marks, baseStyle, loadedTextBase, boxStyle, paper, shape, lastSticky
let loadedTextSource
let draftEdited = false, draftChange = 0
let beforeTextInput, compositionBackup
const textPast = [], textFuture = []
const controls=new Map()
const paragraphs=['spacing','indent','list']
const inlineToolbar = byId('inlineToolbar')
const inlineColor = byId('inlineColor')
const inlineBold = byId('inlineBold')
const inlineSize = byId('inlineSize')

// textarea と同じ UTF-16 オフセット。編集時のみ展開し、Board は連続した書式ごとに保持。
function expandText(i) {
  const styles=Array(i.text?.length||0).fill(i.rich?.base||initialStyle)
  for(const {start,end,style} of i.rich?.runs||[]) styles.fill(style,start,end)
  return styles
}
function textSource({id, type, text, ink, paper, rich} = {}) {
  return JSON.stringify([id, type, text, ink, paper, rich])
}
function loadText(i={}) {
  if (draftEdited) draftChange++
  draftEdited = false
  textPast.length = textFuture.length = 0
  compositionBackup = beforeTextInput = undefined
  inlineAffinity = preferredTextX = null
  loadedTextSource = textSource(i)
  draftText=input.value=i.text||''
  const legacy=i.type==='card'&&i.text&&!i.rich
  loadedTextBase=baseStyle=i.rich?.base||(legacy ?
    {...initialStyle,size:21,bold:true,color:i.ink||'#1e40af'} : {...initialStyle,color:i.ink||initialStyle.color})
  marks=i.rich ? expandText(i) : Array(draftText.length).fill(baseStyle)
  boxStyle=i.rich?.box||initialBox
  paper=i.paper||paperColors[0]
  shape=''
  for(const key of ['paper','shape']) controls.get(key).parentElement.hidden=i.type!=='sticky'
  showStyle()
}
function showStyle(syncSize = false) {
  const style=input.selectionStart===input.selectionEnd?baseStyle:marks[input.selectionStart]||baseStyle
  for(const [key,el] of controls) {
    const value=({paper,shape,...boxStyle,...style})[key]
    if(key==='color') showColor(el, textRangeColors())
    else if(el.type==='checkbox') el.checked=!!value
    else el.value=value??'#ffff80'
  }
  if (inlineEditor.hidden) return
  const { selectionStart: start, selectionEnd: end } = input
  const styles = start === end ? [baseStyle, ...marks] : marks.slice(start, end)
  const bold = !!styles[0].bold
  inlineBold.setAttribute('aria-pressed', styles.every(style => !!style.bold === bold) ? String(bold) : 'mixed')
  if (syncSize || document.activeElement !== inlineSize) {
    inlineSize.value = inlineSize.defaultValue =
      styles.every(style => style.size === styles[0].size) ? styles[0].size : ''
    inlineSize.placeholder = styles[0].size
  }
  showColor(inlineColor, styles.map(style => style.color))
}
function textRangeColors() {
  const { selectionStart: start, selectionEnd: end } = input
  if (start !== end) return marks.slice(start, end).map(style => style.color)
  return [baseStyle.color, ...marks.map(style => style.color)]
}
for (const event of ['select','click','keyup','selectionchange','focus','blur']) input.addEventListener(event,()=>{
  if (event!=='blur') showStyle()
  if (!inlineEditor.hidden) {
    if (event==='keyup' && document.activeElement===input) revealTextCaret = true
    refresh()
  }
})

function textSnapshot() {
  return {text:draftText,marks:marks.slice(),baseStyle,boxStyle,paper,shape,edited:draftEdited,
    start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection}
}

function updateTextDraft(edited=true) {
  draftEdited = edited
  draftChange++
  showTextDraftStatus(items.find(i=>i.id===input.dataset.id))
  showSaveState()
  showStyle()
  if (inlineDraftId===input.dataset.id) refresh()
}

function rememberText(snapshot) {
  textPast.push(snapshot)
  if(textPast.length>100) textPast.shift()
  textFuture.length=0
}

function travelText(forward) {
  const from=forward?textFuture:textPast,to=forward?textPast:textFuture
  if(!from.length || composing || input.disabled || document.querySelector('dialog[open]') || !outputPicker.hidden) return
  to.push(textSnapshot())
  const next=from.pop()
  ;({marks,baseStyle,boxStyle,paper,shape}=next)
  input.value=draftText=next.text
  input.setSelectionRange(next.start,next.end,next.direction)
  inlineAffinity = preferredTextX = null
  revealTextCaret = !inlineEditor.hidden
  updateTextDraft(next.edited)
}

function textHistoryKey(e) {
  if (!(e.ctrlKey||e.metaKey) || e.altKey || !['z','y'].includes(e.key.toLowerCase())) return false
  e.preventDefault()
  travelText(e.shiftKey||e.key.toLowerCase()==='y')
  return true
}

input.onbeforeinput=e=>{
  if (e.inputType==='historyUndo'||e.inputType==='historyRedo') {
    e.preventDefault()
    travelText(e.inputType==='historyRedo')
    return
  }
  if(composing&&e.inputType==='insertLineBreak') return e.preventDefault()
  beforeTextInput = compositionBackup || textSnapshot()
}
input.oninput=e=>{
  const next=input.value
  const snapshot=compositionBackup||beforeTextInput||textSnapshot()
  beforeTextInput=undefined
  const previous=snapshot.text
  if(next===draftText) return
  if(!compositionBackup) rememberText(snapshot)
  let a=0,b=previous.length,c=next.length
  const start=e.inputType?.endsWith('Backward') ? input.selectionStart : snapshot.start
  const end=e.inputType?.endsWith('Forward') ? snapshot.end+previous.length-next.length : snapshot.end
  while(a<start&&a<b&&a<c&&previous[a]===next[a]) a++
  while(b>Math.max(a,end)&&c>a&&previous[b-1]===next[c-1]) { b--; c-- }
  // 強調範囲の境界に挿入する文字には通常書式を使う。
  marks=snapshot.marks.slice()
  const left=marks[a-1],right=marks[a]
  const style=b>a?right||baseStyle:left===right?left||baseStyle:baseStyle
  marks.splice(a,b-a,...Array(c-a).fill(style))
  draftText=next
  inlineAffinity = preferredTextX = null
  revealTextCaret = !inlineEditor.hidden
  updateTextDraft()
}
function formatText(key,value) {
  if (input.disabled || composing) return
  rememberText(textSnapshot())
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
  if (!inlineEditor.hidden) revealTextCaret = true
  updateTextDraft()
}
function textColorContext() {
  const memo = board.get(input.dataset.id)
  if (!writableText(memo) || fullyLocked(memo) || composing) return
  const { selectionStart: start, selectionEnd: end } = input
  return {
    key: [memo.id, draftChange, start, end].join(','),
    colors: textRangeColors(),
    scope: textTargetName(memo) + (start === end ? ' の文字全体（反映前）' : ' の選択した文字（反映前）')
  }
}
bindColor(inlineColor, () => !inlineEditor.hidden && textColorContext(), color => formatText('color', color), inlineToolbar)
inlineBold.onclick = () => formatText('bold', inlineBold.getAttribute('aria-pressed') !== 'true')
function applyInlineSize() {
  if (inlineEditor.hidden) return
  if (inlineSize.value !== inlineSize.defaultValue && Number.isFinite(inlineSize.valueAsNumber)) {
    const size = Math.max(Number(inlineSize.min), Math.min(Number(inlineSize.max), inlineSize.valueAsNumber))
    formatText('size', size)
  }
  showStyle(true)
}
inlineSize.onchange = applyInlineSize
inlineToolbar.onkeydown = event => {
  if (event.isComposing || composing || event.keyCode === 229) return
  if (textHistoryKey(event)) {
    showStyle(true)
  } else if (event.key === 'Escape') {
    event.preventDefault()
    if (event.target === inlineSize) inlineSize.value = inlineSize.defaultValue
    input.focus({preventScroll:true})
  } else if (event.target === inlineSize && event.key === 'Enter') {
    event.preventDefault()
    applyInlineSize()
  }
}
for (const event of ['focusin','focusout']) {
  inlineToolbar.addEventListener(event, refresh)
  colorPalette.addEventListener(event, refresh)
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
    bindColor(button, textColorContext, color => formatText('color', color))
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
  if (usesLegacyCardText(i)) {
    if (draftText!==i.text) commitScene({update:[{...i,text:draftText}]})
    return
  }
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

function usesLegacyCardText(i) {
  return i.type==='card'&&!i.rich&&!!i.text&&!draftText.includes('\n')&&boxStyle===initialBox&&
    baseStyle===loadedTextBase&&marks.every(style=>style===baseStyle)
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
function textLayout(c,i,editableStyles,legacy=false) {
  c.save()
  const styles=editableStyles||expandText(i)
  const base=i.rich.base
  const {padding,align,vertical}=i.rich.box
  const label=linear(i.kind)
  const width=label?Math.max(i.w,180):i.w
  const center=centerOf(i)
  const lines=[]
  let offset=0,number=0,total=0
  for(const paragraph of (legacy ? i.text.replaceAll('\n',' ') : i.text).split('\n')) {
    const first=styles[offset]||base
    number=first.list==='number'?number+1:0
    const prefix=number?number+'. ':first.list==='dot'?'• ':''
    const indent=first.indent*first.size
    let line, wrapWidth
    function nextLine(start) {
      line={glyphs:[],w:indent,h:first.size*first.spacing}
      if(editableStyles) line.stops=[{offset:start,x:indent}]
      wrapWidth=indent
      lines.push(line)
    }
    nextLine(offset)
    for(const {segment,index} of graphemes.segment(prefix+paragraph)) {
      const generated=index<prefix.length
      const start=offset+Math.max(0,index-prefix.length)
      const s=generated?first:styles[start]||base
      const font=legacy?'600 21px system-ui':(s.italic?'italic ':'')+(s.bold?'bold ':'')+s.size+'px '+s.font
      c.font=font
      const w=c.measureText(segment).width
      if(!legacy&&line.glyphs.length&&wrapWidth+w>width-padding*2) nextLine(start)
      let run=line.glyphs.at(-1)
      if(run?.s!==s) {
        run={segment:'',font,s}
        if(line.stops) run.stops=[]
        line.glyphs.push(run)
      }
      run.segment+=segment
      wrapWidth+=w
      line.h=Math.max(line.h,s.size*first.spacing)
      if(line.stops) {
        const stop=generated?line.stops[0]:{offset:start+segment.length}
        if(!generated) line.stops.push(stop)
        run.stops.push({stop,length:run.segment.length})
      }
    }
    line.breakAfter=offset+paragraph.length<i.text.length
    offset+=paragraph.length+1
  }
  for(const l of lines) total+=l.h
  let y=label?center.y-total/2:vertical==='top'?i.y+padding:
    vertical==='bottom'?i.y+i.h-padding-total:center.y-total/2
  for(const line of lines) {
    // 折り返しは既存の幅を使い、行内は描画する書式のまとまりごとに測る。
    for(const run of line.glyphs) {
      c.font=run.font
      run.x=line.w
      run.w=c.measureText(run.segment).width
      for(const {stop,length} of run.stops||[]) {
        const advance=length===run.segment.length?run.w:c.measureText(run.segment.slice(0,length)).width
        stop.x=run.x+advance
      }
      line.w+=run.w
    }
    if(legacy&&line.w) {
      line.scale=Math.min(1,Math.max(1,i.w-32)/line.w)
      for(const stop of line.stops) stop.x*=line.scale
      line.w*=line.scale
    }
    line.x=align==='left'?center.x-width/2+padding:
      align==='right'?center.x+width/2-padding-line.w:center.x-line.w/2
    line.y=y
    y+=line.h
  }
  c.restore()
  return {lines,height:total+2*padding,label}
}

function layoutText(c,i,draw,editing) {
  const layout=editing?.layout||textLayout(c,i)
  if(!draw) return layout.height
  c.save()
  c.textAlign='left'
  c.textBaseline='middle'
  if(!layout.label&&!editing?.overflow) {
    c.beginPath()
    c.rect(i.x,i.y,i.w,i.h)
    c.clip()
  }
  for(const line of layout.lines) {
    const {x,y,w,h}=line,mid=y+h/2
    if(layout.label&&w) {
      c.fillStyle='white'
      c.fillRect(x,y,w,h)
    }
    for(const g of line.glyphs) {
      if(!g.s.marker) continue
      c.fillStyle=g.s.marker
      c.fillRect(x+g.x,y,g.w,h)
    }
    if(editing) drawTextSelection(c,line,editing)
    for(const g of line.glyphs) {
      const {s,w:glyphWidth}=g,left=x+g.x
      c.font=g.font
      c.fillStyle=s.color
      if(line.scale<1) c.fillText(g.segment,left,mid,w)
      else c.fillText(g.segment,left,mid)
      if(s.underline) c.fillRect(left,mid+s.size*.48,glyphWidth,1)
      if(s.strike) c.fillRect(left,mid,glyphWidth,1)
    }
  }
  c.restore()
  return layout.height
}

function textRunHit(c, run, x, y, lineHeight) {
  if (x < 0 || x > run.w) return false
  if (run.s.marker && y >= 0 && y <= lineHeight) return true
  const mid = lineHeight / 2
  const underline = mid + run.s.size * .48
  const margin = .5 / camera.view.zoom
  if ((run.s.underline && y >= underline - margin && y <= underline + 1 + margin) ||
      (run.s.strike && y >= mid - margin && y <= mid + 1 + margin)) return true
  if (y < 0 || y > lineHeight) return false
  if (!run.segment.trim()) return false
  const gaps = [...run.segment.matchAll(/\s+/gu)]
  if (!gaps.length) return true
  c.save()
  c.font = run.font
  let lo = 0, hi = gaps.length
  let inGap = false
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    const gap = gaps[mid]
    const left = c.measureText(run.segment.slice(0, gap.index)).width
    const right = c.measureText(run.segment.slice(0, gap.index + gap[0].length)).width
    if (x < left) hi = mid
    else if (x >= right) lo = mid + 1
    else {
      inGap = true
      break
    }
  }
  c.restore()
  return !inGap
}

input.onpaste=e=>{
  e.preventDefault()
  if(composing) return
  const plain=e.clipboardData?.getData('text/plain')
  if(!plain) return
  const a=input.selectionStart,b=input.selectionEnd
  const text=plain.replace(/\r\n?/g,'\n').slice(0,input.maxLength-input.value.length+b-a)
  if(!text) return
  beforeTextInput=textSnapshot()
  input.setRangeText(text,a,b,'end')
  input.dispatchEvent(new Event('input',{bubbles:true}))
}
input.addEventListener('compositionstart',()=>{
  compositionBackup=textSnapshot()
})
input.addEventListener('compositionend',()=>{
  const snapshot=compositionBackup
  compositionBackup=beforeTextInput=undefined
  if (!snapshot) return
  if(snapshot.text===draftText) {
    marks=snapshot.marks
    updateTextDraft(snapshot.edited)
  } else {
    rememberText(snapshot)
    refresh()
  }
})
