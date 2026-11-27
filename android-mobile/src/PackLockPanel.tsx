import {useEffect, useState} from 'react'
import {LoaderCircle, ShieldCheck} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {modpackLockTitles, type MobileModpackLockResult} from '../../src/shared/modpackLock'
import type {MobileJob} from '../backend/jobs'
import {rpc} from './bridge'
import {waitJob} from './jobs'

type Operation = keyof typeof modpackLockTitles
const message = (error:unknown) => error instanceof Error?error.message:String(error)

export default function PackLockPanel({projectId}:{projectId:string}) {
  const [busy,setBusy]=useState<Operation>()
  const [loading,setLoading]=useState(true)
  const [job,setJob]=useState<MobileJob>()
  const [preview,setPreview]=useState<MobileModpackLockResult>()
  const [repairId,setRepairId]=useState<string>()
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const confirm=useConfirmDialog()

  useEffect(()=>{
    let active=true
    setLoading(true)
    void rpc<{jobs:MobileJob[]}>('job',{operation:'list',projectId}).then(({jobs})=>{
      if(!active)return
      const latest=jobs.find(item=>item.status==='completed'&&Object.values(modpackLockTitles).some(title=>title===item.title))
      const lastRepair=jobs.find(item=>item.status==='completed'&&(
        item.title===modpackLockTitles.modpack_lock_repair&&item.result?.undo ||
        item.title===modpackLockTitles.modpack_lock_restore&&item.result?.restored
      ))
      if(lastRepair?.title===modpackLockTitles.modpack_lock_repair)setRepairId(lastRepair.id)
      if(latest?.title===modpackLockTitles.modpack_lock_inspect)setPreview(latest.result)
    }).catch(reason=>{if(active)setError(message(reason))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[projectId])

  const run=async(operation:Operation)=>{
    if(operation==='modpack_lock_repair'){
      if(!preview?.revision||!preview.canRepair)return
      if(!await confirm.confirm({title:'修复重复的来源记录？',message:'先保存原来源锁的备份，再按磁盘上的 JAR 合并已核验记录。',confirmLabel:'备份并修复'}))return
    }
    if(operation==='modpack_lock_restore'){
      if(!repairId)return
      if(!await confirm.confirm({title:'撤销来源锁修复？',message:'将来源锁恢复为这次修复前的内容。',confirmLabel:'撤销修复'}))return
    }
    setBusy(operation);setError('');setNotice('')
    try{
      const started=await rpc<MobileJob>('project',{projectId,operation,
        ...(operation==='modpack_lock_repair'?{revision:preview!.revision,confirmed:true}:{}),
        ...(operation==='modpack_lock_restore'?{repairId,confirmed:true}:{})
      })
      setJob(started)
      const result=await waitJob(started.id,setJob)
      if(operation==='modpack_lock_inspect')setPreview(result)
      if(operation==='modpack_lock_repair'){
        if(result.undo){setRepairId(started.id);setPreview(undefined);setNotice('来源锁已修复，原记录已备份。')}
        else setPreview(result)
      }
      if(operation==='modpack_lock_restore'){
        setPreview(undefined);setRepairId(undefined);setNotice('已恢复修复前的来源锁。')
      }
    }catch(reason){setError(message(reason))}
    finally{setBusy(undefined);setJob(undefined)}
  }

  return <div style={{overflowWrap:'anywhere'}}>
    {confirm.dialog}
    <div className="test-actions">
      <button className="text-button" disabled={Boolean(loading||busy)}
        onClick={()=>void run('modpack_lock_inspect')}><ShieldCheck size={17}/>核验来源锁</button>
      {repairId?<button className="text-button" disabled={Boolean(busy)} onClick={()=>void run('modpack_lock_restore')}>撤销上次修复</button>:null}
    </div>
    {busy?<div className="job-progress" role="status">
      <LoaderCircle size={17} className="spin"/><span>{job?.phase??modpackLockTitles[busy]}</span>
      {job?.status==='running'?<button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId:job.id}).catch(reason=>setError(message(reason)))}>取消</button>:null}
    </div>:null}
    {notice?<p role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {preview?.revision===null?<p>当前整合包还没有来源锁。手工导入的 JAR 可在模组清单里核对。</p>:preview?<div>
      <p>{preview.records} 条记录 · {preview.files} 个文件 · {preview.errorCount} 处异常</p>
      {preview.errors.map((item,index)=><p className="muted" key={index}>{item.fileName} {item.message}</p>)}
      {preview.errorCount>preview.errors.length?<p>另有 {preview.errorCount-preview.errors.length} 处异常</p>:null}
      {preview.duplicateCount?<details className="task" open>
        <summary>重复记录 {preview.duplicateCount} 组</summary>
        <ul>{preview.duplicateFiles.map(file=><li key={file}>{file}</li>)}</ul>
        {preview.duplicateCount>preview.duplicateFiles.length?<p>另有 {preview.duplicateCount-preview.duplicateFiles.length} 组</p>:null}
        {preview.canRepair?<><p>预览 · 备份后将 {preview.records} 条记录合并为 {preview.recordsAfterRepair} 条。</p>
          <button className="text-button" disabled={Boolean(busy)} onClick={()=>void run('modpack_lock_repair')}>修复重复记录</button></>:null}
      </details>:null}
    </div>:null}
  </div>
}
