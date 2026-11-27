import {lazy,Suspense,useEffect,useState} from 'react'
import {ChevronRight,FileText} from 'lucide-react'
import {maxFtbQueuedEdits,type FtbChapterDetail,type FtbChapterDiagnostic,type FtbChapterList,type FtbChapterRead,type FtbQueuedEdit} from '../shared/ftbChapters'
import type {FtbDraftPlan} from './FtbBookDraft'
import {rpc} from './bridge'

const FtbChapterDraft=lazy(()=>import('./FtbChapterDraft'))
const FtbQuestEdit=lazy(()=>import('./FtbQuestEdit'))
const FtbBookRecovery=lazy(()=>import('./FtbBookRecovery'))
const FtbBookDraft=lazy(()=>import('./FtbBookDraft'))
const ItemReference=lazy(()=>import('./ItemReference'))
const taskNames:Record<string,string>={checkmark:'确认',item:'物品'}
const rewardNames:Record<string,string>={item:'物品',xp:'经验'}
const errorText=(reason:unknown)=>reason instanceof Error?reason.message:String(reason)
const sameQuest=(a:FtbQueuedEdit,b:FtbQueuedEdit)=>a.chapterId===b.chapterId&&a.questId===b.questId

function QuestReference({projectId,itemId}:{projectId:string;itemId:string}){
  const [open,setOpen]=useState(false)
  return <>
    <button className="text-button" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>物品参照</button>
    {open?<Suspense fallback={<div className="loading-row">正在打开物品参照</div>}><ItemReference projectId={projectId} itemId={itemId}/></Suspense>:null}
  </>
}

function Diagnostics({items,onFile}:{items:FtbChapterDiagnostic[];onFile(path:string):void}){
  if(!items.length)return null
  return <details>
    <summary>文件诊断 · {items.length}</summary>
    {items.map((item,index)=><div key={index}>
      <p className={item.severity==='error'?'inline-error':'muted'} style={{overflowWrap:'anywhere'}}>{item.message}</p>
      {item.path?<button className="text-button" onClick={()=>onFile(item.path!)} aria-label={'查看源文件 '+item.path}>查看源文件</button>:null}
    </div>)}
  </details>
}

export default function FtbChapters({projectId,canCreate,readOnly,onFile}:{projectId:string;canCreate:boolean;readOnly:boolean;onFile(path:string):void}){
  const [list,setList]=useState<FtbChapterList>()
  const [detail,setDetail]=useState<FtbChapterRead>()
  const [selected,setSelected]=useState('')
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const [creating,setCreating]=useState(false)
  const [editing,setEditing]=useState('')
  const [showBackups,setShowBackups]=useState(false)
  const [showQueue,setShowQueue]=useState(false)
  const [saved,setSaved]=useState('')
  const [bookNotice,setBookNotice]=useState('')
  const draftKey='modmind.mobile.ftb-draft.'+projectId
  const [plan,setPlan]=useState<FtbDraftPlan|undefined>(()=>{
    try{
      const draft=JSON.parse(sessionStorage.getItem(draftKey)??'null')
      if(draft&&typeof draft.revision==='string'&&Array.isArray(draft.edits)&&draft.edits.length<=maxFtbQueuedEdits)return draft
    }catch{}
  })

  useEffect(()=>{
    if(plan)sessionStorage.setItem(draftKey,JSON.stringify(plan))
    else sessionStorage.removeItem(draftKey)
  },[draftKey,plan])

  useEffect(()=>{
    let current=true
    void rpc<FtbChapterList>('project',{operation:'ftb_chapters',projectId}).then(value=>{if(current)setList(value)}).catch(reason=>{if(current)setError(errorText(reason))})
    return()=>{current=false}
  },[projectId,retry])
  useEffect(()=>{
    if(!selected)return
    let current=true
    void rpc<FtbChapterRead>('project',{operation:'ftb_chapter_read',projectId,chapterId:selected}).then(value=>{if(current)setDetail(value)}).catch(reason=>{if(current)setError(errorText(reason))})
    return()=>{current=false}
  },[projectId,selected,retry])
  useEffect(()=>{
    if(creating||editing||showBackups||showQueue)return
    window.__modmindToolBack=()=>{
      if(!selected)return false
      setSelected('');setDetail(undefined);setError('');setSaved('')
      return true
    }
    return()=>{delete window.__modmindToolBack}
  },[selected,creating,editing,showBackups,showQueue])

  const choose=(source:string)=>{setSelected(source);setDetail(undefined);setError('');setSaved('')}
  const finishDraft=(chapter:FtbChapterDetail)=>{
    choose(chapter.source)
    setSaved(chapter.sha256)
    setRetry(value=>value+1)
    setCreating(false)
    setEditing('')
  }
  const retryLoad=()=>{setError('');setRetry(value=>value+1)}
  const chapter=detail?.chapter
  const editingQuest=editing?chapter?.quests.find(quest=>quest.id===editing):undefined
  const addToQueue=async(edit:FtbQueuedEdit)=>{
    const edits=plan?.edits.filter(value=>!sameQuest(value,edit))??[]
    if(edits.length>=maxFtbQueuedEdits)throw Error('最多暂存 12 项任务改动，请先保存')
    const revision=plan?.revision??(await rpc<{revision:string}>('project',{operation:'ftb_book_backups',projectId})).revision
    setPlan({revision,edits:[...edits,{...edit,title:editingQuest?.title}]})
    setBookNotice('')
    setEditing('')
  }
  const removeQueued=(edit:FtbQueuedEdit)=>{
    if(!plan)return
    const edits=plan.edits.filter(value=>!sameQuest(value,edit))
    if(edits.length)setPlan({...plan,edits})
    else{setPlan(undefined);setShowQueue(false)}
  }
  const finishQueue=(written:number)=>{
    setPlan(undefined);setShowQueue(false)
    setBookNotice(`已保存并回读 ${written} 个章节`)
    retryLoad()
  }
  if(creating)return <Suspense fallback={<div className="loading-row" role="status">正在打开章节表单</div>}><FtbChapterDraft projectId={projectId} onCancel={()=>setCreating(false)} onSaved={finishDraft}/></Suspense>
  if(chapter&&editingQuest)return <Suspense fallback={<div className="loading-row" role="status">正在打开任务表单</div>}><FtbQuestEdit projectId={projectId} chapter={chapter} quest={editingQuest} queued={plan?.edits.find(edit=>edit.chapterId===chapter.source&&edit.questId===editingQuest.id)?.questChanges} batchActive={Boolean(plan)} onQueue={addToQueue} onCancel={()=>setEditing('')} onSaved={finishDraft}/></Suspense>
  if(showBackups)return <Suspense fallback={<div className="loading-row" role="status">正在打开任务书备份</div>}><FtbBookRecovery projectId={projectId} readOnly={readOnly} onBack={()=>{setShowBackups(false);retryLoad()}}/></Suspense>
  if(showQueue&&plan)return <Suspense fallback={<div className="loading-row" role="status">正在读取暂存任务</div>}><FtbBookDraft projectId={projectId} plan={plan} onBack={()=>setShowQueue(false)} onRemove={removeQueued} onSaved={finishQueue}/></Suspense>
  return <div className="panel-scroll data-packs">
    {selected?<>
      <div className="section-toolbar">
        <button className="text-button" onClick={()=>choose('')}>返回章节</button>
        {chapter?<button className="text-button" onClick={()=>onFile(chapter.path)}>查看源文件</button>:null}
      </div>
      {chapter?<>
        {saved===chapter.sha256?<p className="muted" role="status">已保存并回读章节</p>:null}
        <p className="data-pack-entry-name" style={{overflowWrap:'anywhere'}}>{chapter.title}</p>
        <p className="muted" style={{overflowWrap:'anywhere'}}>{chapter.source} · {detail.format.toUpperCase()}</p>
        <Diagnostics items={detail.diagnostics} onFile={onFile}/>
        {chapter.quests.map((quest,index)=><details key={index}>
          <summary style={{overflowWrap:'anywhere'}}>{quest.title}</summary>
          {quest.description?<p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{quest.description}</p>:null}
          {quest.tasks.length?<ul>{quest.tasks.map((task,index)=><li key={index} style={{overflowWrap:'anywhere'}}>{task.title||taskNames[task.type]||task.type}{task.item?' · '+task.item:''}</li>)}</ul>:null}
          {quest.rewards.length?<p style={{overflowWrap:'anywhere'}}>奖励 · {quest.rewards.map(reward=>reward.item?`${reward.item} × ${reward.count??1}`:reward.xp!==undefined?`${reward.xp} 经验`:rewardNames[reward.type]??reward.type).join('、')}</p>:null}
          {quest.dependencies.length?<p className="muted" style={{overflowWrap:'anywhere'}}>前置 · {quest.dependencies.map(id=>chapter.quests.find(candidate=>candidate.id===id)?.title??id).join('、')}</p>:null}
          {quest.icon?<QuestReference projectId={projectId} itemId={quest.icon}/>:null}
          {canCreate&&detail.format==='snbt'&&quest.id&&(quest.tasks.some(task=>task.type==='item'&&task.id)||quest.rewards.some(reward=>['item','xp'].includes(reward.type)&&reward.id)||quest.dependencies.length>0||chapter.quests.some(value=>value.id&&value.id!==quest.id))?<button className="text-button" onClick={()=>setEditing(quest.id)}>编辑任务</button>:null}
        </details>)}
      </>:!error?<div className="loading-row" role="status">正在读取章节</div>:null}
    </>:list?<>
      <div className="section-toolbar">
        {canCreate&&!plan?<button className="text-button" onClick={()=>setCreating(true)}>新建章节</button>:null}
        <button className="text-button" onClick={()=>setShowBackups(true)}>任务书备份</button>
        {plan&&!readOnly?<button className="text-button" onClick={()=>setShowQueue(true)}>暂存任务 · {plan.edits.length}</button>:null}
      </div>
      {bookNotice?<p className="muted" role="status">{bookNotice}</p>:null}
      {list.chapters.length?list.chapters.map(chapter=><button className="file-row data-pack-entry" key={chapter.source} aria-label={chapter.title+' '+chapter.source} onClick={()=>choose(chapter.source)}>
        <FileText size={17}/><span><strong>{chapter.title}</strong><small className="muted" style={{display:'block',overflow:'hidden',textOverflow:'ellipsis'}}>{chapter.quests} 个任务 · {chapter.source}</small></span><ChevronRight size={15}/>
      </button>):<p className="muted">当前项目还没有可读取的任务章节。</p>}
      <Diagnostics items={list.diagnostics} onFile={onFile}/>
      <p className="muted">游戏加载待验证{list.runtime.missing.length?' · 整合包清单未识别 FTB Quests':''}</p>
    </>:!error?<div className="loading-row" role="status">正在读取任务书</div>:null}
    {error?<><p className="inline-error" role="alert">{error}</p><button className="text-button" onClick={retryLoad}>重试</button></>:null}
  </div>
}
