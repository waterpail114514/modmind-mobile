import {useEffect,useRef,useState,type PointerEvent} from 'react'
import {skinParts,uvMasks,validateSkinPixels,type SkinModel} from '../../src/shared/minecraftSkin'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import ArtifactResult from './ArtifactResult'
import {rpc} from './bridge'
import type {Artifact} from './types'

type Saved = {model:SkinModel; image:string; revision:string}
type View = 'front'|'back'|'side'
function blank(canvas:HTMLCanvasElement,model:SkinModel) {
  const context=canvas.getContext('2d')!
  context.clearRect(0,0,64,64)
  context.fillStyle='#ca9877'
  for(const pixel of uvMasks(model).base){
    const [x,y]=pixel.split(',').map(Number)
    context.fillRect(x,y,1,1)
  }
}
function preview(canvas:HTMLCanvasElement,target:HTMLCanvasElement,model:SkinModel,view:View) {
  const ctx=target.getContext('2d')!, arm=model==='slim'?3:4
  ctx.clearRect(0,0,target.width,target.height)
  ctx.imageSmoothingEnabled=false
  const positions=[[4,0],[4,8],[4-arm,8],[12,8],[4,20],[8,20]]
  for (const [index,[u,v,w,d,h,dx,dy]] of skinParts(model).entries()) {
    if(view==='side' && (index===3||index===5))continue
    const width=view==='side'?d:w, start=view==='side'?u:view==='front'?u+d:u+2*d+w
    const [frontX,y]=positions[index]
    const x=view==='side'?(16-width)/2:view==='back'?16-frontX-w:frontX
    for(const [ox,oy] of [[0,0],[dx,dy]])ctx.drawImage(canvas,start+ox,v+d+oy,width,h,x,y,width,h)
  }
}
export default function SkinStudio({projectId}:{projectId:string}){
  const canvas=useRef<HTMLCanvasElement>(null),figure=useRef<HTMLCanvasElement>(null)
  const undo=useRef<ImageData[]>([]),last=useRef<[number,number]>(),revision=useRef<string|null>(null),loaded=useRef('')
  const [model,setModel]=useState<SkinModel>('classic'),[view,setView]=useState<View>('front')
  const [color,setColor]=useState('#365a79'),[erase,setErase]=useState(false),[name,setName]=useState('我的皮肤')
  const [names,setNames]=useState<string[]>([]),[offset,setOffset]=useState<number|null>(null),[dirty,setDirty]=useState(false)
  const [step,setStep]=useState(0),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
  const [artifact,setArtifact]=useState<Artifact>()
  const dialog=useConfirmDialog()
  const action=<T,>(operation:string,fields={})=>rpc<T>('project',{operation,projectId,...fields})
  async function list(start=0) {
    const rows=await action<{names:string[];nextOffset:number|null}>('skin_list',{offset:start})
    setNames(prev=>start?[...prev,...rows.names]:rows.names);setOffset(rows.nextOffset)
  }
  function change(){setDirty(true);setNotice('');setError('');setArtifact(undefined);setStep(v=>v+1)}
  const discard=()=>!dirty||dialog.confirm({title:'放弃未保存的皮肤修改？',message:name,confirmLabel:'放弃修改',cancelLabel:'继续编辑',tone:'danger'})
  useEffect(()=>{blank(canvas.current!,'classic');setStep(v=>v+1);void list().catch(e=>setError(e.message))},[projectId])
  useEffect(()=>{if(canvas.current&&figure.current)preview(canvas.current,figure.current,model,view)},[step,model,view])
  useEffect(()=>{window.__modmindToolGuard=async()=>!busy&&await discard();return()=>{delete window.__modmindToolGuard}})
  async function run(work:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await work()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  async function open(key:string,op='skin_read') {
    const saved=await action<Saved>(op,{name:key,...(op==='skin_restore'?{revision:revision.current,confirmed:true}:{})})
    const image=new Image();image.src=saved.image;await image.decode()
    const ctx=canvas.current!.getContext('2d')!
    ctx.clearRect(0,0,64,64);ctx.drawImage(image,0,0)
    revision.current=saved.revision;loaded.current=key;undo.current=[];setName(key);setModel(saved.model)
    setArtifact(undefined);setDirty(false);setStep(v=>v+1)
  }
  async function fresh(next:SkinModel){
    if(!await discard())return
    blank(canvas.current!,next);undo.current=[];revision.current=null;loaded.current='';setModel(next);setName('我的皮肤');change()
  }
  function paint(event:PointerEvent<HTMLCanvasElement>){
    const element=event.currentTarget,rect=element.getBoundingClientRect(),ctx=element.getContext('2d')!
    const x=Math.max(0,Math.min(63,Math.floor((event.clientX-rect.left)*64/rect.width)))
    const y=Math.max(0,Math.min(63,Math.floor((event.clientY-rect.top)*64/rect.height)))
    const [sx,sy]=last.current??[x,y],count=Math.max(1,Math.abs(sx-x),Math.abs(sy-y))
    ctx.fillStyle=color
    for(let i=0;i<=count;i++){
      const px=Math.round(sx+(x-sx)*i/count),py=Math.round(sy+(y-sy)*i/count)
      if(erase)ctx.clearRect(px,py,1,1);else ctx.fillRect(px,py,1,1)
    }
    last.current=[x,y];change()
  }
  const key=name.trim().normalize('NFC').toLowerCase()
  async function save() {
    const saved=await action<Saved>('skin_save',{name:key,model,image:canvas.current!.toDataURL('image/png'),revision:key===loaded.current?revision.current:null})
    revision.current=saved.revision;loaded.current=key;setName(key);setDirty(false);setNotice('皮肤已保存');await list()
  }
  function validate(){
    const rgba=canvas.current!.getContext('2d')!.getImageData(0,0,64,64)
    const result=validateSkinPixels(rgba.data,model)
    setError(result.passed?'':result.errors[0].message+' · '+result.errors[0].xy?.join(','))
    setNotice(result.passed?'UV 与透明度检查通过':'')
  }
  return <div className="mobile-skin">
    <div className="test-actions"><button disabled={busy} onClick={()=>void fresh('classic')}>新建 Classic</button><button disabled={busy} onClick={()=>void fresh('slim')}>新建 Slim</button></div>
    {(names.length>0||offset!==null)&&<label className="field">项目皮肤<select disabled={busy} value={names.includes(loaded.current)?loaded.current:''} onChange={e=>{const target=e.target.value;if(target)void run(async()=>{if(await discard())await open(target)})}}><option value="">选择皮肤</option>{names.map(n=><option key={n}>{n}</option>)}</select></label>}
    {offset!==null&&<button disabled={busy} onClick={()=>void run(()=>list(offset))}>更多皮肤</button>}
    <label className="field">皮肤名称<input maxLength={60} value={name} disabled={busy} onChange={e=>{setName(e.target.value);setDirty(true)}}/></label>
    <span>{model==='slim'?'Slim · 三像素手臂':'Classic · 四像素手臂'}</span>
    <canvas aria-label="皮肤像素画布" ref={canvas} width={64} height={64}
      onPointerDown={e=>{if(busy||!e.isPrimary)return;const c=e.currentTarget;c.setPointerCapture(e.pointerId);undo.current=[...undo.current.slice(-15),c.getContext('2d')!.getImageData(0,0,64,64)];last.current=undefined;paint(e)}}
      onPointerMove={e=>{if(last.current&&e.isPrimary&&e.currentTarget.hasPointerCapture(e.pointerId))paint(e)}}
      onPointerUp={()=>{last.current=undefined}} onPointerCancel={()=>{last.current=undefined}}/>
    <div className="test-actions"><label>颜色 <input type="color" value={color} onChange={e=>{setColor(e.target.value);setErase(false)}}/></label>
      <button aria-pressed={erase} onClick={()=>setErase(v=>!v)}>{erase?'切换画笔':'橡皮擦'}</button>
      <button disabled={busy||undo.current.length===0} onClick={()=>{canvas.current!.getContext('2d')!.putImageData(undo.current.pop()!,0,0);change()}}>撤销笔画</button>
      <button onClick={validate}>检查皮肤</button></div>
    <div className="skin-projection"><canvas aria-label="皮肤模型预览" ref={figure} width={16} height={32}/><select aria-label="预览方向" value={view} onChange={e=>setView(e.target.value as View)}><option value="front">正面</option><option value="back">背面</option><option value="side">侧面</option></select></div>
    <div className="test-actions"><button className="primary-button" disabled={busy||!key} onClick={()=>void run(save)}>保存皮肤</button>
      <button disabled={busy||dirty||!revision.current} onClick={()=>void run(async()=>setArtifact(await action('skin_export',{name:key,revision:revision.current})))}>生成 PNG</button>
      {revision.current&&<button disabled={busy} onClick={()=>void run(async()=>{if(await dialog.confirm({title:'恢复上次保存的皮肤？',message:loaded.current,confirmLabel:'恢复皮肤',cancelLabel:'取消'})){await open(loaded.current,'skin_restore');setNotice('已恢复皮肤')}})}>恢复上次保存</button>}</div>
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" className="inline-error">{error}</p>}
    {artifact&&<ArtifactResult artifact={artifact}/>}
    {dialog.dialog}
  </div>
}
