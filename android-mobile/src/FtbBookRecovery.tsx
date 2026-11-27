import {useCallback,useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {rpc} from './bridge'

type Catalog={
  revision:string
  files:{path:string;sha256:string}[]
  backups:({id:string;createdAt:string;reason?:'manual'|'before-restore'|'before-save';files:number;revision:string;compatible:boolean}|{id:string;damaged:true})[]
}
type Backup=Catalog['backups'][number]
const message=(error:unknown)=>error instanceof Error?error.message:String(error)

export default function FtbBookRecovery({projectId,readOnly,onBack}:{projectId:string;readOnly:boolean;onBack():void}){
  const [catalog,setCatalog]=useState<Catalog>()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()

  const load=useCallback(()=>rpc<Catalog>('project',{operation:'ftb_book_backups',projectId}),[projectId])
  useEffect(()=>{
    let current=true
    void load().then(value=>{if(current)setCatalog(value)}).catch(reason=>{if(current)setError(message(reason))})
    return()=>{current=false}
  },[load])
  useEffect(()=>{
    window.__modmindToolGuard=async()=>!busy
    window.__modmindToolBack=()=>{if(!busy)onBack();return true}
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[busy,onBack])

  const perform=async(operation?:string,input:object={})=>{
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{
      if(operation){
        const value=await rpc<{files?:number;restored?:number;removed?:number}>('project',{operation,projectId,...input})
        setNotice(operation==='ftb_book_backup'?`已备份 ${value.files} 个文件`:operation==='ftb_book_restore'?`已恢复 ${value.restored} 个文件，移除 ${value.removed} 个新增文件`:'已删除备份')
      }
      setCatalog(await load())
    }catch(reason){setError(message(reason))}
    finally{setBusy(false)}
  }
  const restore=async(backup:Backup)=>{
    if(!catalog||readOnly||'damaged' in backup)return
    const allowed=await confirm({title:'恢复整本任务书？',message:`恢复此备份中的 ${backup.files} 个任务书文件。当前版本会先单独备份。`,confirmLabel:'恢复任务书',cancelLabel:'取消'})
    if(allowed)await perform('ftb_book_restore',{snapshotId:backup.id,revision:catalog.revision,confirmed:true})
  }
  const remove=async(backup:Backup)=>{
    if(readOnly)return
    const allowed=await confirm({title:'删除此任务书备份？',message:'当前任务书内容会保留。',confirmLabel:'删除备份',cancelLabel:'取消',tone:'danger'})
    if(allowed)await perform('ftb_backup_remove',{snapshotId:backup.id,confirmed:true})
  }

  return <div className="panel-scroll data-packs" aria-busy={busy}>
    <div className="section-toolbar">
      <button className="text-button" disabled={busy} onClick={onBack}>返回章节</button>
      <button className="text-button" disabled={busy} onClick={()=>void perform()}>刷新备份</button>
    </div>
    {catalog?<>
      {!readOnly?<button className="primary-button" disabled={busy||!catalog.files.length} onClick={()=>void perform('ftb_book_backup',{revision:catalog.revision})}>备份当前任务书</button>:null}
      <details>
        <summary>当前任务书 · {catalog.files.length} 个文件</summary>
        {catalog.files.map(file=><p key={file.path} className="muted" style={{overflowWrap:'anywhere'}}>{file.path}</p>)}
      </details>
      {catalog.backups.length?catalog.backups.map(backup=><div className="setting-row" key={backup.id}>
        <div>
          {'damaged' in backup?<strong>备份损坏</strong>:<><strong>{new Date(backup.createdAt).toLocaleString()}</strong><div className="muted">{backup.files} 个文件{backup.reason==='before-restore'?' · 恢复前备份':backup.reason==='before-save'?' · 保存前备份':''}{backup.compatible?'':' · 任务书目录已变化'}</div></>}
        </div>
        {!readOnly?<div>
          {!('damaged' in backup)&&backup.compatible?<button className="text-button" disabled={busy||backup.revision===catalog.revision} onClick={()=>void restore(backup)}>恢复</button>:null}
          <button className="text-button" disabled={busy} onClick={()=>void remove(backup)}>删除</button>
        </div>:null}
      </div>):<p className="muted">当前项目没有任务书备份。</p>}
    </>:!error?<div className="loading-row" role="status">正在读取任务书备份</div>:null}
    {notice?<p className="muted" role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {dialog}
  </div>
}
