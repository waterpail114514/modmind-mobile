import {useEffect,useState} from 'react'
import {Download,FileImage,FilePenLine,LoaderCircle} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {PackUiAsset} from '../shared/packUiAssets'
import ArtifactResult from './ArtifactResult'
import {rpc} from './bridge'
import {size,waitJob} from './jobs'
import type {Artifact} from './types'

export default function PackUiAssets({projectId,path,readOnly,onOpen,onChanged}:{
  projectId:string;path:string;readOnly:boolean;onOpen():void;onChanged():void
}){
  const [asset,setAsset]=useState<PackUiAsset>()
  const [artifact,setArtifact]=useState<Artifact>()
  const [source,setSource]=useState('')
  const [snapshotId,setSnapshotId]=useState('')
  const [scan,setScan]=useState(0)
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const confirmation=useConfirmDialog()
  const image=/\.png$/i.test(path)

  useEffect(()=>{
    let active=true
    setAsset(undefined);setArtifact(undefined);setError('');setLoading(true)
    void rpc<PackUiAsset>('project',{operation:'ui_asset_inspect',projectId,path})
      .then(value=>{if(active)setAsset(value)})
      .catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[path,projectId,scan])

  async function run(operation:'export'|'replace'|'restore'){
    if(!asset||readOnly||busy)return
    if(operation!=='export'){
      const replacing=operation==='replace'
      const accepted=await confirmation.confirm({
        title:replacing?'替换界面图片？':'恢复界面图片？',
        message:replacing?'使用所选项目 PNG 替换原路径的图片。当前图片会保留在项目恢复点。':'仅恢复当前图片。恢复前的版本也会保留在项目恢复点。',
        confirmLabel:replacing?'替换图片':'恢复图片'
      })
      if(!accepted)return
    }
    setBusy(true);setNotice('');setError('')
    try{
      const args=operation==='replace'?{source:source.trim(),confirmed:true}:operation==='restore'?{snapshotId,confirmed:true}:{}
      const job=await rpc<{id:string}>('project',{operation:'ui_asset_'+operation,projectId,path,sha256:asset.sha256,...args})
      const result=await waitJob(job.id,()=>{})
      if(operation==='export'){setArtifact(result as Artifact);return}
      setAsset(result as PackUiAsset);setSource('');setSnapshotId('');setArtifact(undefined)
      setNotice(operation==='replace'?'已替换图片':'已恢复图片')
      onChanged()
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  const versions=asset?.versions.filter(version=>version.sha256!==asset.sha256)??[]
  return <div className="task" aria-label="界面资源文件">
    <strong style={{overflowWrap:'anywhere'}}>{path.split('/').pop()}</strong>
    <p className="muted" style={{overflowWrap:'anywhere'}}>{path}{asset?' · '+size(asset.size):''}</p>
    <div className="test-actions">
      <button className="secondary-button" disabled={busy} onClick={onOpen}>
        {image?<FileImage size={16}/>:<FilePenLine size={16}/>}
        {image?'查看图片':readOnly?'查看文本':'打开编辑器'}
      </button>
      {!readOnly&&asset?<button className="text-button" disabled={busy} onClick={()=>void run('export')}><Download size={16}/>准备原文件</button>:null}
    </div>
    {!readOnly&&image&&asset?<details className="task"><summary>替换或恢复图片</summary>
      <form onSubmit={event=>{event.preventDefault();void run('replace')}}>
        <label className="file-search"><input aria-label="替换图片的项目相对路径" placeholder="项目内 PNG 的相对路径" maxLength={512} value={source} onChange={event=>setSource(event.target.value)}/></label>
        <button className="text-button" disabled={busy||!/\.png$/i.test(source.trim())}>替换界面图片</button>
      </form>
      {versions.length?<form onSubmit={event=>{event.preventDefault();void run('restore')}}>
        <div className="file-toolbar">
          <select aria-label="界面图片恢复点" value={snapshotId} onChange={event=>setSnapshotId(event.target.value)}>
            <option value="">选择图片恢复点</option>
            {versions.map(version=><option key={version.id} value={version.id}>{version.label} · {new Date(version.createdAt).toLocaleString()}</option>)}
          </select>
        </div>
        <button className="text-button" disabled={busy||!snapshotId}>恢复所选图片</button>
      </form>:null}
    </details>:null}
    {loading||busy?<p className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>正在读取或处理文件</p>:null}
    {notice?<p role="status">{notice}</p>:null}
    {error?<><p className="inline-error" role="alert">{error}</p><button className="text-button" disabled={busy} onClick={()=>setScan(value=>value+1)}>重新读取资源</button></>:null}
    {artifact?<ArtifactResult artifact={artifact} label="界面资源"/>:null}
    {confirmation.dialog}
  </div>
}
