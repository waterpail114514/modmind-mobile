import {useEffect,useState} from 'react'
import {rpc} from './bridge'
import type {Task} from './types'
import {workLedgerKinds,workLedgerSources,workLedgerStates,type WorkLedger,type WorkLedgerEntry} from '../shared/workLedger'

const blank=():WorkLedgerEntry=>({id:crypto.randomUUID(),kind:'requirement',state:'unverified',text:'',source:{kind:'reference',value:''}})
const taskStatus:Record<string,string>={completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'}

export default function WorkLedger({projectId,readOnly,onFile,onTasks}:{projectId:string;readOnly:boolean;onFile(path:string):void;onTasks():void}) {
  const [ledger,setLedger]=useState<WorkLedger>(),[draft,setDraft]=useState(blank),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
  const [tasks,setTasks]=useState<Task[]>()
  const load=()=>rpc<WorkLedger>('query',{operation:'work_ledger',projectId}).then(setLedger)
  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setError('');setNotice('')
    try{await action()}catch(error){setError(error instanceof Error?error.message:String(error))}finally{setBusy(false)}
  }
  useEffect(()=>{
    let active=true
    void rpc<WorkLedger>('query',{operation:'work_ledger',projectId}).then(value=>{if(active)setLedger(value)}).catch(error=>{if(active)setError(error.message)})
    return()=>{active=false}
  },[projectId])
  const usesTask=draft.source.kind==='task'
  useEffect(()=>{
    if(!usesTask)return
    let active=true
    void rpc<{tasks:Task[]}>('query',{operation:'tasks',projectId}).then(value=>{if(active)setTasks(value.tasks.filter(task=>task.status!=='running'))}).catch(error=>{if(active)setError(error.message)})
    return()=>{active=false}
  },[usesTask,projectId])
  const record=ledger?.entries.find(item=>item.id===draft.id)
  const select=(id:string)=>{
    const item=ledger?.entries.find(entry=>entry.id===id)
    if(item){const {id,kind,state,text,source}=item;setDraft({id,kind,state,text,source})}
    else setDraft(blank())
    setNotice('');setError('')
  }
  return <>
    {error?<p role="alert" className="inline-error">{error}</p>:null}
    <div className="setting-row"><label className="field">记录<select aria-label="台账记录" value={record?.id??''} onChange={event=>select(event.target.value)}>
      <option value="">{readOnly?'选择记录':'新条目'}</option>
      {workLedgerKinds.map(([kind,label])=><optgroup key={kind} label={label}>{ledger?.entries.filter(item=>item.kind===kind).map(item=><option key={item.id} value={item.id}>{item.text.slice(0,60)}</option>)}</optgroup>)}
    </select></label><button className="text-button" disabled={busy} onClick={()=>void run(load)}>刷新</button></div>
    {ledger&&(!readOnly||record)?<>
      <label className="field">类别<select aria-label="台账类别" disabled={readOnly||busy} value={draft.kind} onChange={event=>setDraft({...draft,kind:event.target.value as WorkLedgerEntry['kind']})}>
        {workLedgerKinds.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="field">状态<select aria-label="台账状态" disabled={readOnly||busy} value={draft.state} onChange={event=>setDraft({...draft,state:event.target.value as WorkLedgerEntry['state']})}>
        {workLedgerStates.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="field">内容<textarea aria-label="台账内容" maxLength={2000} readOnly={readOnly||busy} value={draft.text} onChange={event=>setDraft({...draft,text:event.target.value})}/></label>
      <label className="field">来源<select aria-label="台账来源类型" disabled={readOnly||busy} value={draft.source.kind} onChange={event=>setDraft({...draft,source:{kind:event.target.value as WorkLedgerEntry['source']['kind'],value:''}})}>
        {workLedgerSources.map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select></label>
      {usesTask?<label className="field">本地任务<select aria-label="台账来源" disabled={readOnly||busy} value={draft.source.value} onChange={event=>setDraft({...draft,source:{...draft.source,value:event.target.value}})}>
        <option value="">{tasks?'选择已结束任务':'正在读取任务'}</option>
        {draft.source.value&&!tasks?.some(task=>task.id===draft.source.value)?<option value={draft.source.value}>{draft.source.value}</option>:null}
        {tasks?.map(task=><option key={task.id} value={task.id}>{task.phase} · {new Date(task.startedAt).toLocaleString()}</option>)}
      </select></label>:<label className="field">{draft.source.kind==='file'?'项目内路径':'来源说明'}<input aria-label="台账来源" maxLength={512} readOnly={readOnly||busy} value={draft.source.value} onChange={event=>setDraft({...draft,source:{...draft.source,value:event.target.value}})}/></label>}
      {record?.evidence?<div className="setting-row">
        {record.source.kind==='file'?<button className="text-button" onClick={()=>onFile(record.source.value)}>打开来源文件</button>:<button className="text-button" onClick={onTasks}>查看构建记录</button>}
        <details><summary>来源校验</summary>{record.evidence.status?<p>{taskStatus[record.evidence.status]}</p>:null}{[record.evidence.revision,...(record.evidence.artifactHashes??[])].filter(Boolean).map((hash,index)=><p key={index} className="ledger-hash">{hash}</p>)}</details>
      </div>:null}
      {!readOnly?<button className="primary-button" disabled={busy||!draft.text.trim()||!draft.source.value.trim()} onClick={()=>void run(async()=>{
        const saved=await rpc<WorkLedger>('write',{operation:'work_ledger_save',projectId,revision:ledger.revision,entry:draft})
        setLedger(saved);setNotice('已保存台账')
      })}>保存记录</button>:null}
    </>:null}
    {notice?<p role="status">{notice}</p>:null}
  </>
}
