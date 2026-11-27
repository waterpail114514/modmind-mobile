import {useEffect,useState} from 'react'
import type {FtbQueuedEdit} from '../shared/ftbChapters'
import {rpc} from './bridge'

export type FtbDraftPlan={revision:string;edits:(FtbQueuedEdit&{title?:string})[]}

export default function FtbBookDraft({projectId,plan,onBack,onRemove,onSaved}:{projectId:string;plan:FtbDraftPlan;onBack():void;onRemove(edit:FtbQueuedEdit):void;onSaved(written:number):void}){
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')

  useEffect(()=>{
    window.__modmindToolGuard=async()=>!busy
    window.__modmindToolBack=()=>{if(!busy)onBack();return true}
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[busy,onBack])

  const save=async()=>{
    if(busy)return
    setBusy(true);setError('')
    try{
      const questEdits=plan.edits.map(({title:_title,...edit})=>edit)
      const saved=await rpc<{written:number}>('project',{operation:'ftb_book_save',projectId,revision:plan.revision,questEdits})
      onSaved(saved.written)
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }
  const chapters=[...new Set(plan.edits.map(edit=>edit.chapterId))]
  return <div className="panel-scroll data-packs">
    <button className="text-button" disabled={busy} onClick={onBack}>返回章节</button>
    <p className="muted">{plan.edits.length} 项任务改动 · {chapters.length} 个章节</p>
    {chapters.map(chapter=><details key={chapter} open>
      <summary style={{overflowWrap:'anywhere'}}>{chapter}</summary>
      {plan.edits.filter(edit=>edit.chapterId===chapter).map(edit=><div key={edit.questId} className="setting-row">
        <span style={{overflowWrap:'anywhere'}}>{edit.title||edit.questId}</span>
        <button className="text-button" disabled={busy} aria-label={'移除暂存任务 '+edit.questId} onClick={()=>onRemove(edit)}>移除</button>
      </div>)}
    </details>)}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    <button className="primary-button" disabled={busy} onClick={()=>void save()}>{busy?'正在保存任务书':'保存整本任务书'}</button>
  </div>
}
