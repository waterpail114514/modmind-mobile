import {useEffect,useState} from 'react'
import {LoaderCircle,RotateCcw,Unlink} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {ModuleAssociationPreview} from '../shared/moduleAssociations'
import {rpc} from './bridge'
import {size,waitJob} from './jobs'

const sideLabels={both:'双端',client:'客户端',server:'服务端',unknown:'待选择'}
const serverLabels={selected:'当前入包',excluded:'当前已排除',skipped:'当前未入包',conflict:'同名 JAR 待检查'}

export default function PackModuleAssociation({projectId,operation,namespace,disabled,onClose,onApplied,onWorking}:{
  projectId:string;operation:'remove'|'restore';namespace:string;disabled:boolean;onClose():void;onApplied():void;onWorking(working:boolean):void
}){
  const [preview,setPreview]=useState<ModuleAssociationPreview>()
  const [loading,setLoading]=useState(true)
  const [working,setWorking]=useState(false)
  const [attempt,setAttempt]=useState(0)
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()
  const removing=operation==='remove'

  useEffect(()=>{
    let active=true
    setLoading(true);setError('');setPreview(undefined)
    void rpc<ModuleAssociationPreview>('project',{projectId,operation:'module_'+operation+'_preview',...(removing?{namespace}:{})})
      .then(value=>{if(active)setPreview(value)})
      .catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[projectId,operation,namespace,removing,attempt])

  async function apply(){
    if(!preview||working||disabled)return
    const accepted=await confirm({
      title:removing?'移除模块关联？':'恢复模块关联？',
      message:removing?'此模块将从整合包发布和服务端清单移除。源码、同步 JAR 与已有导出会保留。':'恢复上次移除的模块及可用的服务端选择。重新核验后可用于发布。',
      confirmLabel:removing?'确认移除':'确认恢复'
    })
    if(!accepted)return
    setWorking(true);onWorking(true);setError('')
    try{
      const {id}=await rpc<{id:string}>('project',{projectId,operation:'module_'+operation,namespace:preview.namespace,revision:preview.revision,confirmed:true})
      await waitJob(id,()=>{})
      onApplied()
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setWorking(false);onWorking(false)}
  }

  return <section className="task" aria-label={removing?'模块移除预览':'模块恢复预览'}>
    {loading?<div className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>正在核验模块引用</div>:null}
    {preview?<div style={{overflowWrap:'anywhere'}}>
      <strong>{removing?'移除':'恢复'} {preview.name}</strong>
      <p>{preview.namespace} · {sideLabels[preview.side]}</p>
      <ul>
        <li>整合包清单 · {removing?'解除关联':'重新关联'}</li>
        <li>整合包发布 · {preview.references.bundled==='include'?preview.artifact.entry:preview.references.bundled==='conflict'?'同名 JAR 待检查':'需要构建模块'}</li>
        <li>服务端 · {serverLabels[preview.references.serverState]}{preview.references.serverChoice.lastChange?' · 含选择记录':''}</li>
        <li>服务端部署 · 需重新核验</li>
        <li>{preview.source.state==='present'?'保留源码 '+preview.source.path:preview.source.state==='external'?'保留外部源码':'源码当前不可用'}</li>
        <li>保留已导出的归档{preview.artifact.state==='verified'?'和同步 JAR':''}</li>
      </ul>
      {preview.artifact.state==='verified'?<details><summary>同步 JAR · {size(preview.artifact.size!)}</summary><p>{preview.artifact.sha256}</p></details>
        :preview.artifact.state==='invalid'?<p className="muted">同步 JAR 校验未通过</p>:null}
    </div>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    <div className="test-actions">
      <button className="text-button" disabled={working} onClick={onClose}>返回模块</button>
      {error?<button className="text-button" disabled={working} onClick={()=>setAttempt(value=>value+1)}>重新核验</button>:null}
      {preview?<button className="secondary-button" disabled={disabled||working||Boolean(error)} onClick={()=>void apply()}>
        {working?<LoaderCircle size={16} className="spin"/>:removing?<Unlink size={16}/>:<RotateCcw size={16}/>}
        {removing?'移除关联':'恢复关联'}
      </button>:null}
    </div>
    {dialog}
  </section>
}
