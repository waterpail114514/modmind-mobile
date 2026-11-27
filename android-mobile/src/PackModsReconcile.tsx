import {lazy, Suspense, useEffect, useState} from 'react'
import {LoaderCircle, RefreshCw} from 'lucide-react'
import {modpackModsRefreshTitle, type ModpackModsRefresh} from '../../src/shared/modpackModsRefresh'
import type {MobileJob} from '../backend/jobs'
import {rpc} from './bridge'

const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const PackLockPanel=lazy(()=>import('./PackLockPanel'))

export default function PackModsReconcile({projectId}:{projectId:string}) {
  const [job, setJob] = useState<MobileJob>()
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)
  const [readError, setReadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [showLock,setShowLock]=useState(false)

  useEffect(() => {
    let active = true
    setLoading(true)
    setReadError('')
    void rpc<{jobs:MobileJob[]}>('job',{operation:'list',projectId}).then(({jobs})=>{
      if(active)setJob(jobs.find(value=>value.title===modpackModsRefreshTitle))
    }).catch(error=>{if(active)setReadError(message(error))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[projectId,attempt])

  const runningId = job?.status==='running' ? job.id : undefined
  useEffect(()=>{
    if(!runningId)return
    let active=true
    let timer:ReturnType<typeof setTimeout>|undefined
    const poll=async()=>{
      try {
        const current=await rpc<MobileJob>('job',{operation:'status',jobId:runningId})
        if(!active)return
        setJob(current)
        if(current.status==='running')timer=setTimeout(poll,800)
      } catch(error) { if(active)setReadError(message(error)) }
    }
    void poll()
    return ()=>{active=false;clearTimeout(timer)}
  },[runningId,attempt])

  const start = async () => {
    setStarting(true)
    setActionError('')
    try {
      setJob(await rpc<MobileJob>('project',{operation:'modpack_mods_refresh',projectId,confirmed:true}))
    } catch(error) { setActionError(message(error)) }
    finally { setStarting(false) }
  }
  const cancel = async (jobId:string) => {
    try { await rpc('job',{operation:'cancel',jobId}) }
    catch(error) { setActionError(message(error)) }
  }
  const result:ModpackModsRefresh|undefined = job?.status==='completed' ? job.result : undefined
  const groups = result ? [['新增',result.added],['缺失',result.missing],['已替换',result.replaced]] as const : []

  return <section className="pack-modules" aria-label={modpackModsRefreshTitle}>
    <p className="muted">核对磁盘上的 JAR 并同步本地清单。所有 JAR 和来源锁定记录都会保留。</p>
    <div className="test-actions">
      <button className="primary-button" disabled={Boolean(loading||starting||runningId||readError)}
        onClick={()=>void start()}><RefreshCw size={17}/>扫描并更新清单</button>
      {readError?<button className="text-button" onClick={()=>setAttempt(value=>value+1)}>重新读取</button>:null}
    </div>
    {runningId?<div className="job-progress" role="status">
      <LoaderCircle size={17} className="spin"/><span>{job?.phase}</span>
      <button className="text-button" onClick={()=>void cancel(runningId)}>取消</button>
    </div>:null}
    {readError||actionError||job?.error?<p className="inline-error" role="alert">{readError||actionError||job?.error}</p>:null}
    {job?.status==='interrupted'?<p className="muted">{job.phase}</p>:null}
    {result?<div aria-live="polite" style={{overflowWrap:'anywhere'}}>
      <p>{result.directory} · 已扫描 {result.scanned} 个 JAR · {result.updated?'已更新清单':result.blockedByDuplicateNames?'重名待处理':'清单已是最新'}</p>
      {result.blockedByDuplicateNames?<p className="inline-error">处理仅大小写不同的文件名后，再重新扫描。</p>:null}
      {groups.map(([label,group])=><details key={label} className="task">
        <summary>{label} {group.count}</summary>
        {group.count?<ul>{group.files.map(file=><li key={file}>{file}</li>)}</ul>:null}
        {group.count>group.files.length?<p>另有 {group.count-group.files.length} 个文件</p>:null}
      </details>)}
      <details className="task"><summary>重复 {result.duplicates.count} 组</summary>
        {result.duplicates.groups.map((group,index)=><p key={index}>
          {group.kind==='name'?'重名':'内容相同'} · {group.files.join('、')}
          {group.count>group.files.length?` · 另有 ${group.count-group.files.length} 个文件`:''}
        </p>)}
        {result.duplicates.count>result.duplicates.groups.length?<p>另有 {result.duplicates.count-result.duplicates.groups.length} 组</p>:null}
      </details>
    </div>:null}
    <details className="task" onToggle={event=>{if(event.currentTarget.open)setShowLock(true)}}>
      <summary>来源锁</summary>
      {showLock?<Suspense fallback={<div className="loading-row">正在打开</div>}><PackLockPanel projectId={projectId}/></Suspense>:null}
    </details>
  </section>
}
