import {useEffect,useRef,useState} from 'react'
import {mobileVisible,onMobileVisibility,rpc} from './bridge'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {Document,Artifact} from './types'
import ArtifactResult from './ArtifactResult'
type Mode='inspect'|'intent'|'refine'|'advanced'|'ysm'|'reference'
type Plan={mode:Mode;actions:object[];intentHash:string;summary:{parts?:number;animations?:number};diagnostics:{severity:string;message:string}[]}
type View={view:string;dataUrl:string}
const names={isometric_right:'等距视图',north:'正视图',east:'侧视图'}
const samples={
  intent:{version:1,metadata:{name:'两段模型'},model:{format:'free',textureWidth:32,textureHeight:32,parts:[{id:'body',kind:'body',size:[8,6,4]},{id:'head',kind:'head',parent:'body',offset:[0,6,0],size:[4,4,4]}]}},
  advanced:{
    version:1,metadata:{name:'关节模型'},
    model:{format:'free',primitives:[{id:'joint',type:'cylinder',radius:2,height:8,segments:8,center:[0,4,0]}]},
    texture:{name:'joint_atlas',width:32,height:32,fill:'#2c607cff',strokes:[{color:'#e8a631ff',size:2,points:[[2,2],[9,2]]}]},
    rig:{name:'skeleton',bones:[{id:'base'},{id:'tip',parent:'base',origin:[0,6,0]}],
      weightRules:[{mesh:'joint',lowerBone:'base',upperBone:'tip',axis:1,split:4,blend:4}],
      locators:[{id:'socket',position:[0,8,0],parent:'joint'}],
      ik:[{id:'handle',position:[0,10,0],target:'tip',source:'base',lockRotation:true}]}
  },
  refine:{version:1,metadata:{name:'调整主体'},parts:[{id:'body',size:[10,6,4]}]}
}
const origin='https://studio.modmind.invalid'
export default function ModelPlanPanel({projectId,doc,readOnly,reload}:{projectId:string;doc:Document;readOnly:boolean;reload():Promise<void>}){
  const [mode,setMode]=useState<Mode>('inspect'),[program,setProgram]=useState('')
  const [plan,setPlan]=useState<Plan>(),[pending,setPending]=useState<Plan>(),[review,setReview]=useState<{id:string;views:View[]}>()
  const [artifact,setArtifact]=useState<Artifact>(),[applied,setApplied]=useState<string>()
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const frame=useRef<HTMLIFrameElement>(null),dialog=useConfirmDialog()
  const args={projectId,path:doc.path,revision:doc.revision}
  useEffect(()=>{setReview(undefined);setPlan(undefined);setPending(undefined);setArtifact(undefined);setBusy(false)},[doc.revision,doc.path])
  useEffect(()=>{
    if(!pending)return
    let current=true,submitted=false
    const fail=(message:string)=>{if(current){setPending(undefined);setError(message);setBusy(false)}}
    const timer=setTimeout(()=>fail('模型预览超时，请缩小模型并重试'),30000)
    const stop=onMobileVisibility(()=>{if(!mobileVisible())fail('预览已暂停，返回后可重新生成')})
    function message(event:MessageEvent){
      const data=event.data,child=frame.current?.contentWindow
      if(!child||event.origin!==origin||event.source!==child||data?.studio!=='blockbench')return
      if(data.type==='ready')child.postMessage({studio:'blockbench',type:'compile-preview',mode:pending!.mode,actions:pending!.actions,intentHash:pending!.intentHash,content:doc.content,name:doc.path.split('/').pop()},origin)
      if(data.type==='error')fail(data.message||'编辑器无法生成预览')
      if(data.type==='candidate'&&!submitted){
        submitted=true
        void rpc<{id:string}>('project',{...args,operation:'model_preview_store',mode:pending!.mode,intentHash:pending!.intentHash,content:data.content,views:data.views,...(data.nativeExport?{nativeExport:data.nativeExport}:{})}).then(receipt=>{
          if(current){setReview({id:receipt.id,views:data.views});setBusy(false);setPending(undefined);setNotice('三视图已就绪')}
        }).catch(e=>fail(e.message))
      }
    }
    window.addEventListener('message',message)
    return()=>{current=false;clearTimeout(timer);stop();window.removeEventListener('message',message)}
  },[pending])
  function choose(selected:Mode){setMode(selected);setProgram(selected==='inspect'||selected==='ysm'||selected==='reference'?'':JSON.stringify(samples[selected],null,2));setReview(undefined);setPlan(undefined);setError('');setNotice('')}
  async function compile(){
    setBusy(true);setError('');setNotice('');setReview(undefined)
    try{
      const result=await rpc<Plan>('project',{...args,operation:'model_plan',mode,...(mode==='inspect'?{}:{program})})
      setPlan(result)
      if(result.diagnostics.some(d=>d.severity==='error')){setBusy(false);return}
      setPending(result)
    }catch(e){setBusy(false);setError(e instanceof Error?e.message:String(e))}
  }
  async function apply(){
    if(!review||!await dialog.confirm({title:'将候选模型应用到当前文件？',message:doc.path,confirmLabel:'应用模型',cancelLabel:'取消'}))return
    setBusy(true);setError('')
    try{const saved=await rpc<{revision:string}>('project',{...args,operation:'model_preview_apply',receiptId:review.id,confirmed:true});await reload();setApplied(saved.revision);setNotice('候选模型已保存')}
    catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  async function undo(){
    if(!await dialog.confirm({title:'恢复应用候选前的模型？',message:doc.path,confirmLabel:'恢复模型',cancelLabel:'取消'}))return
    setBusy(true);setError('')
    try{await rpc('write',{...args,operation:'restore',revision:applied});await reload();setApplied(undefined);setNotice('已恢复上次模型')}
    catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  async function exportModel(){
    if(!review)return
    setBusy(true);setError('')
    try{const result=await rpc<{artifact:Artifact}>('project',{...args,operation:'model_preview_export',receiptId:review.id});setArtifact(result.artifact)}
    catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  return <details className="model-plan" onToggle={e=>{if(e.target===e.currentTarget&&!e.currentTarget.open&&pending){setPending(undefined);setBusy(false)}}}><summary>结构化建模与三视图</summary>
    <label className="field">建模操作<select disabled={busy} value={mode} onChange={e=>choose(e.target.value as Mode)}><option value="inspect">检查当前模型</option>{!readOnly&&<><option value="intent">编译建模意图</option><option value="advanced">网格、贴图与骨架</option><option value="reference">按参考图轮廓建模</option><option value="ysm">从 YSM 源码导入</option><option value="refine">细化当前模型</option></>}</select></label>
    {(mode==='ysm'||mode==='reference')&&<label className="field">{mode==='ysm'?'YSM 来源':'参考图 PNG'}<input value={program} maxLength={240} placeholder={mode==='ysm'?'项目内的 ysm.json 或源码 ZIP':'项目内的 PNG，最长边 256 像素'} disabled={busy} onChange={e=>{setProgram(e.target.value);setPlan(undefined);setReview(undefined);setNotice('')}}/></label>}
    {mode!=='inspect'&&mode!=='ysm'&&mode!=='reference'&&<label className="field">结构化程序<textarea rows={7} value={program} maxLength={32768} disabled={busy} onChange={e=>{setProgram(e.target.value);setPlan(undefined);setReview(undefined);setNotice('')}}/></label>}
    <button disabled={busy} onClick={()=>void compile()}>{mode==='inspect'?'生成模型三视图':'编译并预览'}</button>
    {pending&&<iframe ref={frame} title="候选模型渲染器" sandbox="allow-scripts allow-same-origin" src={origin+'/blockbench/index.html'} style={{width:'100%',height:150,pointerEvents:'none',border:0}}/>}
    {plan?.diagnostics.map((d,i)=><p key={i} className={d.severity==='error'?'inline-error':'muted'}>{d.message}</p>)}
    {review&&<><p>{plan?.summary.parts??0} 个部件 · {plan?.summary.animations??0} 段动画</p><div className="model-review-views">{review.views.map(v=><img key={v.view} src={v.dataUrl} alt={names[v.view as keyof typeof names]}/>)}</div>
      {mode!=='inspect'&&!readOnly&&<button disabled={busy} onClick={()=>void apply()}>应用此候选</button>}
      {mode==='inspect'&&!readOnly&&<button disabled={busy} onClick={()=>void exportModel()}>导出模型与三视图</button>}</>}
    {artifact&&<ArtifactResult artifact={artifact} label="模型资产包"/>}
    {!readOnly&&applied===doc.revision&&applied&&<button disabled={busy} onClick={()=>void undo()}>撤销上次应用</button>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" className="inline-error">{error}</p>}{dialog.dialog}
  </details>
}
