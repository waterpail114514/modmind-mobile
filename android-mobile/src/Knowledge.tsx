import {lazy,Suspense,useEffect,useState} from 'react'
import {Plus} from 'lucide-react'
import {rpc} from './bridge'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {InspirationNote} from '../../src/shared/inspirationKnowledge'
const WorkLedger=lazy(()=>import('./WorkLedger'))
export default function Knowledge({projectId,readOnly,onFile,onTasks}:{projectId:string;readOnly:boolean;onFile(path:string):void;onTasks():void}) {
  const [ledger,setLedger]=useState(false),[notes,setNotes]=useState<InspirationNote[]>([]),[id,setId]=useState('')
  const [title,setTitle]=useState(''),[content,setContent]=useState(''),[scope,setScope]=useState<'task'|'project'>('project')
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[revision,setRevision]=useState<string>()
  const confirm=useConfirmDialog(),key='modmind.mobile.knowledge-draft.'+projectId
  const [conversationId]=useState<string|undefined>(()=>{try{return JSON.parse(localStorage.getItem('modmind.mobile.active')||'[]').find((v:any)=>v.key===projectId+':'+(readOnly?'inspiration':'workspace'))?.id}catch{return undefined}})
  const refresh=async()=>{const result=await rpc<{notes:InspirationNote[]}>('ai',{operation:'notes',projectId,conversationId});setNotes(result.notes)}
  useEffect(()=>{let active=true;void rpc<{notes:InspirationNote[]}>('ai',{operation:'notes',projectId,conversationId}).then(value=>{if(active)setNotes(value.notes)}).catch(e=>{if(active)setError(e.message)});try{const draft=JSON.parse(localStorage.getItem(key)||'null');if(draft&&draft.at>Date.now()-7*86400000){setId(draft.id??'');setTitle(draft.title??'');setContent(draft.content??'');setScope(draft.scope==='task'?'task':'project');setRevision(draft.revision)}}catch{}return()=>{active=false}},[projectId,conversationId])
  useEffect(()=>{const timer=setTimeout(()=>{try{if(title||content)localStorage.setItem(key,JSON.stringify({id,title,content,scope,revision,at:Date.now()}));else localStorage.removeItem(key)}catch{}},200);return()=>clearTimeout(timer)},[key,id,title,content,scope,revision])
  const change=async(note?:InspirationNote)=> {
    const previous=notes.find(note=>note.id===id)
    if((title||content)&&(title!==previous?.title||content!==previous?.content)&&!await confirm.confirm({title:'切换知识条目？',message:'当前编辑尚未保存。',confirmLabel:'放弃本次编辑'}))return
    setId(note?.id??'');setTitle(note?.title??'');setContent(note?.content??'');setScope(note?.scope??'project');setRevision(note?.updatedAt);setNotice('');setError('')
  }
  const save=async(remove=false)=> {
    if(busy)return
    if(remove&&!await confirm.confirm({title:'删除这条知识？',message:title,confirmLabel:'删除知识',tone:'danger'}))return
    setBusy(true);setError('');setNotice('')
    try {
      const result=await rpc<{notes:InspirationNote[]}>('ai',{operation:'note_save',projectId,conversationId,...(id?{noteId:id,expectedUpdatedAt:revision}:{}),title,content,scope,remove})
      setNotes(result.notes)
      if(remove){setId('');setTitle('');setContent('');setRevision(undefined);setNotice('已删除')}
      else {const saved=result.notes.find(note=>note.id===id)??result.notes.find(note=>note.title===title.trim()&&note.scope===scope);if(saved){setId(saved.id);setRevision(saved.updatedAt)}setNotice('已保存')}
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  const views=<nav className="section-toolbar" aria-label="项目知识视图"><button className="text-button" aria-pressed={!ledger} onClick={()=>setLedger(false)}>笔记</button><button className="text-button" aria-pressed={ledger} onClick={()=>setLedger(true)}>制作台账</button></nav>
  if(ledger)return <div className="panel-scroll knowledge-editor">{views}<Suspense fallback={<p className="muted">正在打开</p>}><WorkLedger key={projectId} projectId={projectId} readOnly={readOnly} onFile={onFile} onTasks={onTasks}/></Suspense></div>
  return <div className="panel-scroll knowledge-editor">{views}{error?<p role="alert" className="inline-error">{error}<button className="text-button" disabled={busy} onClick={()=>void refresh().catch(e=>setError(e.message))}>刷新知识</button></p>:null}
    <div className="knowledge-select"><select aria-label="项目知识" disabled={busy} value={id} onChange={e=>void change(notes.find(note=>note.id===e.target.value))}><option value="">新条目</option>{notes.map(note=><option key={note.id} value={note.id}>{note.scope==='task'?'[任务] ':''}{note.title}</option>)}</select><button className="icon-button" aria-label="新建知识" disabled={busy} onClick={()=>void change()}><Plus size={20}/></button></div>
    <label className="field">作用范围<select aria-label="知识作用范围" disabled={busy} value={scope} onChange={e=>setScope(e.target.value as 'task'|'project')}><option value="project">当前项目</option><option value="task" disabled={!conversationId}>当前对话任务</option></select></label>
    <label className="field">标题<input aria-label="知识标题" value={title} maxLength={120} onChange={e=>setTitle(e.target.value)}/></label><label className="field">内容<textarea aria-label="知识内容" value={content} maxLength={20000} onChange={e=>setContent(e.target.value)}/></label>
    <div className="setting-row"><button className="primary-button" disabled={busy||!title.trim()||!content.trim()} onClick={()=>void save()}>保存知识</button>{id?<button className="text-button" disabled={busy} onClick={()=>void save(true)}>删除</button>:null}{notice?<span role="status">{notice}</span>:null}</div>{confirm.dialog}
  </div>
}
