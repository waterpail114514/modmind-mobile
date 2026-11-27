import {useEffect,useState} from 'react'
import {Download,LoaderCircle,Upload} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {PackWorld,PackWorldImport} from '../shared/packWorlds'
import ArtifactResult from './ArtifactResult'
import {native,rpc} from './bridge'
import {size,waitJob} from './jobs'
import type {Artifact} from './types'

export default function PackWorlds({projectId,selected,readOnly,onImported,onOpen}:{projectId:string;selected?:string;readOnly:boolean;onImported(path:string):void;onOpen(path:string):void}){
  const confirm=useConfirmDialog()
  const [source,setSource]=useState('')
  const [plan,setPlan]=useState<PackWorldImport>()
  const [detail,setDetail]=useState<PackWorld>()
  const [artifact,setArtifact]=useState<Artifact>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState('')
  const [jobId,setJobId]=useState('')
  const [recheck,setRecheck]=useState(0)
  const [reading,setReading]=useState(false)

  useEffect(()=>{
    setDetail(undefined);setArtifact(undefined)
    if(!selected){setReading(false);return}
    let active=true
    setReading(true)
    void rpc<PackWorld>('project',{operation:'pack_world_inspect',projectId,path:selected})
      .then(value=>{if(active)setDetail(value)})
      .catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
      .finally(()=>{if(active)setReading(false)})
    return ()=>{active=false}
  },[projectId,selected,recheck])

  async function preview(pick:boolean){
    setError('');setPlan(undefined);setBusy('正在检查世界 ZIP')
    try{
      const path=pick?(await native<{path?:string}>('pickAsset',{projectId,directory:''})).path:source.trim()
      if(!path)return
      setSource(path)
      setPlan(await rpc<PackWorldImport>('project',{operation:'pack_world_preview',projectId,path}))
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy('')}
  }

  async function run(operation:'pack_world_import'|'pack_world_export'){
    const importing=operation==='pack_world_import'
    const input=importing?plan&&{path:plan.source,revision:plan.revision,confirmed:true}:detail&&{path:detail.path,revision:detail.revision}
    if(!input||busy)return
    setError('');setArtifact(undefined)
    setBusy(importing?'正在解包世界副本':'正在准备世界 ZIP')
    try{
      if(importing&&plan){
        const accepted=await confirm.confirm({
          title:'导入世界副本？',message:'将 '+plan.files+' 个文件解包到 '+plan.path+'，需要 '+size(plan.requiredBytes)+' 可用空间。原 ZIP 会保留。',
          confirmLabel:'导入副本'
        })
        if(!accepted)return
      }
      const job=await rpc<{id:string}>('project',{operation,projectId,...input})
      setJobId(job.id)
      if(importing){
        const result=await waitJob(job.id,()=>{}) as PackWorldImport
        setPlan(undefined);setSource('')
        onImported(result.path)
      }else setArtifact(await waitJob(job.id,()=>{}))
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setJobId('');setBusy('')}
  }

  return <div className="pack-module-card" aria-label="世界副本">
    {!readOnly?<><div className="test-actions">
      <button className="secondary-button" disabled={Boolean(busy)} onClick={()=>void preview(true)}><Upload size={16}/>选择世界 ZIP</button>
    </div><details className="task"><summary>使用项目内的 ZIP</summary>
      <form onSubmit={event=>{event.preventDefault();void preview(false)}}>
        <label className="file-search"><input value={source} maxLength={512} aria-label="世界 ZIP 项目相对路径" placeholder="例如 world.zip"
          onChange={event=>{setSource(event.target.value);setPlan(undefined)}} disabled={Boolean(busy)}/></label>
        <button className="text-button" disabled={Boolean(busy)||!/\.zip$/i.test(source.trim())}>预览导入</button>
      </form>
    </details></>:null}
    {plan?<div className="task" aria-label="世界导入预览">
      <strong>{plan.name}</strong><p style={{overflowWrap:'anywhere'}}>{plan.path}</p>
      <p>{plan.files} 个文件 · 解包 {size(plan.bytes)} · 需要 {size(plan.requiredBytes)} 可用空间</p>
      <button className="text-button" disabled={Boolean(busy)} onClick={()=>void run('pack_world_import')}>确认导入</button>
    </div>:null}
    {selected?<div className="task" aria-label="世界目录检查">
      <strong style={{overflowWrap:'anywhere'}}>{detail?.name??selected.split('/').pop()}</strong>
      {reading?<div className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>正在核对世界文件</div>:null}
      {detail?<><p>{detail.files} 个文件 · {size(detail.bytes)}{detail.dataVersion!==undefined?' · 数据版本 '+detail.dataVersion:''}</p>
        <button className="text-button" disabled={Boolean(busy)} onClick={()=>onOpen(detail.path)}>打开目录</button>
        {!readOnly?<button className="text-button" disabled={Boolean(busy)} onClick={()=>void run('pack_world_export')}><Download size={16}/>准备世界 ZIP</button>:null}
      </>:null}
      {!reading?<button className="text-button" disabled={Boolean(busy)} onClick={()=>{setError('');setRecheck(value=>value+1)}}>重新检查</button>:null}
    </div>:null}
    {busy?<p className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>{busy}</p>:null}
    {jobId?<button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId}).catch(reason=>setError(String(reason)))}>取消任务</button>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {artifact?<ArtifactResult artifact={artifact} label="世界 ZIP"/>:null}
    {confirm.dialog}
  </div>
}
