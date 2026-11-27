import {useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {rpc} from './bridge'
import type {Document} from './types'

const labels={solid_background:'去除纯色背景',perfect_pixel:'还原像素网格'}
type Step=keyof typeof labels
type Recipe={version:1;source:string;target:string;steps:Step[]}
type Preview={width:number;height:number;dataUrl:string;sourceRevision:string;resultSha256:string}
const location='images/workflow.json'
function parse(raw:string):Recipe{
  const recipe=JSON.parse(raw)
  if(recipe?.version!==1||typeof recipe.source!=='string'||typeof recipe.target!=='string'||!Array.isArray(recipe.steps)||recipe.steps.length<1||recipe.steps.length>4||!recipe.steps.every((step:Step)=>Object.hasOwn(labels,step)))throw Error('图像流程格式无效')
  return recipe
}
export default function RasterWorkflow({projectId,readOnly}:{projectId:string;readOnly:boolean}){
  const [recipe,setRecipe]=useState<Recipe>({version:1,source:'textures/input.png',target:'textures/result.png',steps:['solid_background']})
  const [revision,setRevision]=useState<string|null>(null),[dirty,setDirty]=useState(false),[loaded,setLoaded]=useState(false)
  const [preview,setPreview]=useState<Preview>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const dialog=useConfirmDialog()
  async function load(){
    const doc=await rpc<Document>('query',{operation:'read',projectId,path:location})
    if(doc.exists)setRecipe(parse(doc.content))
    setRevision(doc.revision);setDirty(false);setLoaded(true);setPreview(undefined)
  }
  useEffect(()=>{void load().catch(e=>setError(e.message))},[projectId])
  useEffect(()=>{window.__modmindToolGuard=async()=>!busy&&(!dirty||await dialog.confirm({title:'放弃未保存的图像流程？',message:location,confirmLabel:'放弃修改',cancelLabel:'继续编辑'}));return()=>{delete window.__modmindToolGuard}})
  function update(next:Recipe){setRecipe(next);setDirty(true);setPreview(undefined);setNotice('')}
  async function run(work:()=>Promise<void>){if(busy)return;setBusy(true);setError('');setNotice('');try{await work()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}}
  const readSource=()=>rpc<{revision:string}>('raster',{projectId,operation:'read',path:recipe.source})
  return <div className="panel-scroll"><fieldset disabled={!loaded||busy||readOnly} className="workflow-fields">
    <label className="field">来源 PNG<input value={recipe.source} onChange={e=>update({...recipe,source:e.target.value})}/></label>
    {recipe.steps.map((step,i)=><div className="test-actions" key={i}><label>步骤 {i+1} <select value={step} onChange={e=>update({...recipe,steps:recipe.steps.map((s,j)=>i===j?e.target.value as Step:s)})}>{Object.entries(labels).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
      {i>0&&<button onClick={()=>{const steps=recipe.steps.slice();[steps[i-1],steps[i]]=[steps[i],steps[i-1]];update({...recipe,steps})}}>上移一步</button>}
      {recipe.steps.length>1&&<button onClick={()=>update({...recipe,steps:recipe.steps.filter((_,index)=>index!==i)})}>移除步骤</button>}</div>)}
    <button disabled={recipe.steps.length>=4} onClick={()=>update({...recipe,steps:[...recipe.steps,'perfect_pixel']})}>添加步骤</button>
    <label className="field">输出 PNG<input value={recipe.target} onChange={e=>update({...recipe,target:e.target.value})}/></label>
    <button onClick={()=>void run(async()=>{const doc=await rpc<Document>('write',{projectId,operation:'save',path:location,revision,content:JSON.stringify(recipe)});setRevision(doc.revision);setDirty(false);setNotice('流程已保存')})}>保存流程</button></fieldset>
    <div className="test-actions"><button disabled={busy||!loaded} onClick={()=>void run(async()=>{setPreview(undefined);const source=await readSource();setPreview(await rpc<Preview>('raster',{projectId,operation:'workflow_preview',path:recipe.source,revision:source.revision,steps:recipe.steps}))})}>运行预览</button>
      {preview&&<button onClick={()=>setPreview(undefined)}>清除预览</button>}</div>
    {preview&&<div><img src={preview.dataUrl} alt="本次流程输出" style={{maxWidth:'100%',maxHeight:260,imageRendering:'pixelated'}}/><p>{preview.width} × {preview.height}</p>
      <button disabled={busy||readOnly||recipe.source===recipe.target} onClick={()=>void run(async()=>{
        if((await readSource()).revision!==preview.sourceRevision)throw Error('来源图已变化，请重新运行预览')
        await rpc('raster',{operation:'save',projectId,path:recipe.target,revision:null,dataUrl:preview.dataUrl,confirmed:true});setNotice('已保存 '+recipe.target)
      })}>保存为新图片</button></div>}
    {error&&<p role="alert" className="inline-error">{error}</p>}{notice&&<p role="status">{notice}</p>}
    {!loaded&&error&&<button onClick={()=>void run(load)}>重读流程</button>}{dialog.dialog}
  </div>
}
