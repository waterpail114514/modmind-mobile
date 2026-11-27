import {useEffect,useState} from 'react'
import {Download,LoaderCircle,Trash2,Upload} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {ShaderpackDetail} from '../shared/packShaders'
import ArtifactResult from './ArtifactResult'
import {native,rpc} from './bridge'
import {size,waitJob} from './jobs'
import type {Artifact} from './types'

export default function PackShaders({projectId,selected,readOnly,onChanged}:{
  projectId:string;selected?:string;readOnly:boolean;onChanged(path?:string):void
}){
  const [source,setSource]=useState('')
  const [detail,setDetail]=useState<ShaderpackDetail>()
  const [artifact,setArtifact]=useState<Artifact>()
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const [recheck,setRecheck]=useState(0)
  const [removed,setRemoved]=useState<{id:string;path:string}>()
  const [notice,setNotice]=useState('')
  const confirm=useConfirmDialog()

  useEffect(()=>{
    setDetail(undefined)
    setArtifact(undefined)
    setError('')
    if(!selected){setLoading(false);return}
    let active=true
    setLoading(true)
    void rpc<ShaderpackDetail>('project',{operation:'shaderpack_inspect',projectId,path:selected})
      .then(result=>{if(active)setDetail(result)})
      .catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[projectId,selected,recheck])

  async function act(operation:'pick'|'import'|'export'){
    if(busy||readOnly)return
    setBusy(operation==='export'?'正在准备 ZIP':'正在导入光影包')
    setError('')
    try{
      if(operation==='export'){
        if(!detail)return
        const job=await rpc<{id:string}>('project',{operation:'shaderpack_export',projectId,path:detail.path,sha256:detail.sha256})
        setArtifact(await waitJob(job.id,()=>{}))
        return
      }
      const imported=operation==='pick'?await native<Partial<ShaderpackDetail>>('pickShaderPack',{projectId})
        :await rpc<{id:string}>('project',{operation:'shaderpack_import',projectId,path:source.trim()}).then(job=>waitJob(job.id,()=>{}))
      if(imported.path){setSource('');onChanged(imported.path);if(imported.path===selected)setRecheck(value=>value+1)}
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy('')}
  }

  async function recycle(restore=false){
    if(busy||readOnly||(restore?!removed:!detail))return
    setBusy(restore?'正在恢复光影包':'正在移除光影包')
    setError('');setNotice('')
    try{
      if(restore&&removed){
        const result=await rpc<{path:string}>('project',{operation:'restore_recycled',projectId,entryId:removed.id,confirmed:true})
        setRemoved(undefined);setNotice('已恢复光影包');onChanged(result.path)
      }else if(detail){
        const name=detail.path.split('/').pop()
        if(!await confirm.confirm({title:'移除光影包？',message:'将 '+name+' 移到项目回收站，可恢复到原位置。',confirmLabel:'移到回收站',tone:'danger'}))return
        const job=await rpc<{id:string}>('project',{operation:'shaderpack_remove',projectId,path:detail.path,sha256:detail.sha256,confirmed:true})
        const result=await waitJob(job.id,()=>{})
        setRemoved(result.entry);setNotice('已移到项目回收站');onChanged()
      }
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy('')}
  }

  return <div className="pack-module-card" aria-label="光影包管理">
    {!readOnly?<>
      <div className="test-actions"><button className="secondary-button" disabled={Boolean(busy)} onClick={()=>void act('pick')}><Upload size={16}/>导入光影 ZIP</button></div>
      <details className="task"><summary>从项目文件导入</summary>
        <form onSubmit={event=>{event.preventDefault();void act('import')}}>
          <label className="file-search"><input value={source} maxLength={512} aria-label="光影 ZIP 项目相对路径" placeholder="例如 shader.zip" onChange={event=>setSource(event.target.value)}/></label>
          <button className="text-button" disabled={Boolean(busy)||!/\.zip$/i.test(source.trim())}>添加到光影包</button>
        </form>
      </details>
    </>:null}
    {selected?<div className="task" aria-label="光影 ZIP 检查">
      <strong style={{overflowWrap:'anywhere'}}>{selected.split('/').pop()}</strong>
      {loading?<p className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>正在检查 ZIP</p>:null}
      {detail?<><p>{detail.stages} 个光影阶段 · {detail.files} 个文件 · {size(detail.size)}</p>
        <p className="muted" style={{overflowWrap:'anywhere'}}>{detail.root}{detail.properties?' · 含 shaders.properties':''}</p>
        {detail.source?<p className="muted" style={{overflowWrap:'anywhere'}}>{detail.source.kind==='remote'?'下载来源 '+detail.source.host:(detail.source.kind==='device'?'系统文件 ':'项目文件 ')+detail.source.path}</p>:null}
        <details><summary>归档条目与 SHA-256</summary>
          <ul>{detail.stagePaths.map(entry=><li key={entry} style={{overflowWrap:'anywhere'}}>{entry}</li>)}</ul>
          <p style={{overflowWrap:'anywhere'}}>{detail.sha256}</p>
        </details>
        {!readOnly?<div className="test-actions">
          <button className="text-button" disabled={Boolean(busy)} onClick={()=>void act('export')}><Download size={16}/>准备原 ZIP</button>
          {detail.source?.kind!=='remote'?<button className="text-button" disabled={Boolean(busy)} onClick={()=>void recycle()}><Trash2 size={16}/>移除光影包</button>:null}
        </div>:null}
      </>:!loading?<button className="text-button" disabled={Boolean(busy)} onClick={()=>setRecheck(value=>value+1)}>重新检查 ZIP</button>:null}
    </div>:null}
    {busy?<p className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>{busy}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {notice?<p className="inline-notice" role="status">{notice}</p>:null}
    {!readOnly&&removed?<button className="text-button" disabled={Boolean(busy)} onClick={()=>void recycle(true)}>恢复刚移除的光影包</button>:null}
    {artifact?<ArtifactResult artifact={artifact} label="光影包 ZIP"/>:null}
    {confirm.dialog}
  </div>
}
