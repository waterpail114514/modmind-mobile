import { useEffect, useRef, useState } from 'react'
import type { MobileWorkflowArtifact } from '../backend/workflow'
import type { InspirationWorkflowRecord } from '../../src/shared/inspirationKnowledge'
import { rpc } from './bridge'
import Reply from './Reply'
import Sheet from './Sheet'
import './workflow.css'

type Value = MobileWorkflowArtifact & { knowledge?: InspirationWorkflowRecord | null }
export default function WorkflowReply({projectId,conversationId,turnId,generation,running,latest,onContinue,onHandoff,onFile}: {
  projectId:string;conversationId:string;turnId:string;generation:number;running:boolean;latest:boolean
  onContinue(text:string):void;onHandoff(text:string,id:string):Promise<void>;onFile(path:string):void
}) {
  const [value,setValue]=useState<Value|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [editing,setEditing]=useState(false),[edited,setEdited]=useState(''),[knowledge,setKnowledge]=useState(false)
  const [answers,setAnswers]=useState<Record<string,string>>({}),[chosen,setChosen]=useState<Record<number,boolean>>({})
  const [edits,setEdits]=useState<Record<number,{title:string;content:string}>>({}),[notice,setNotice]=useState('')
  const alive=useRef(true), draftKey=`modmind.workflow.${projectId}.${conversationId}.${turnId}`
  const identity={projectId,conversationId,turnId,generation}
  const refresh=async()=> {
    const result=await rpc<Value|null>('ai',{operation:'workflow_read',...identity})
    if(alive.current){setValue(result);if(result?.answers)setAnswers(result.answers)}
  }
  useEffect(()=>{
    alive.current=true
    let timer:ReturnType<typeof setTimeout>
    const poll=async()=>{try{await refresh()}catch(e){if(alive.current)setError((e as Error).message)}if(alive.current&&running)timer=setTimeout(poll,1500)}
    void poll()
    return()=>{alive.current=false;clearTimeout(timer)}
  },[projectId,conversationId,turnId,generation,running])
  const operate=async(operation:string,extra:Record<string,unknown>={})=> {
    if(busy||!value)return
    setBusy(true);setError('');setNotice('')
    try {
      const result=await rpc<any>('ai',{operation,...identity,revision:value.revision,...extra})
      await refresh()
      return result
    }catch(e){setError((e as Error).message)}finally{setBusy(false)}
  }
  if(!value)return error?<p role="alert" className="inline-error">{error}<button className="text-button" onClick={()=>void refresh().catch(e=>setError(e.message))}>重新读取讨论产物</button></p>:null
  const {workflow,finalized}=value, active=latest&&finalized&&!running&&!busy
  const prompt=value.promptEdit??workflow.prompt?.text??''
  const changes=value.knowledge?.changes??[]
  const saved=value.knowledge?.status==='saved', undone=value.knowledge?.status==='undone'
  return <div className="workflow-reply" aria-label="讨论产物">
    {workflow.prompt?<section className="workflow-prompt" aria-label="制作提示词">
      <header><strong>制作提示词</strong><span>{workflow.prompt.state==='draft'?'待确认':!finalized?'整理中':'可交接'}</span></header>
      {editing?<textarea aria-label="编辑制作提示词" value={edited} maxLength={20000} onChange={e=>{setEdited(e.target.value);try{localStorage.setItem(draftKey,JSON.stringify({text:e.target.value,at:Date.now()}))}catch{}}}/>:<Reply text={prompt} onFile={onFile}/>}
      <div className="workflow-actions">
        <button className="text-button" disabled={!prompt} onClick={()=>void navigator.clipboard.writeText(editing?edited:prompt).then(()=>setNotice('已复制提示词')).catch(()=>setError('复制失败，请长按选择提示词'))}>复制提示词</button>
        {editing?<><button className="text-button" disabled={!active||!edited.trim()} onClick={()=>void operate('workflow_edit',{text:edited}).then(result=>{if(result){setEditing(false);localStorage.removeItem(draftKey)}})}>保存编辑</button><button className="text-button" disabled={busy} onClick={()=>setEditing(false)}>取消编辑</button></>:<>
          <button className="text-button" disabled={!active} onClick={()=>{let text=prompt;try{const draft=JSON.parse(localStorage.getItem(draftKey)||'null');if(draft?.at>Date.now()-7*86400000)text=draft.text}catch{}setEdited(text);setEditing(true)}}>编辑提示词</button>
          {value.promptEdit!==undefined?<button className="text-button" disabled={!active} onClick={()=>void operate('workflow_edit',{text:null})}>恢复 AI 版本</button>:null}
          <button className="primary-button" disabled={!active||workflow.prompt.state!=='ready'} onClick={()=>void operate('workflow_handoff').then(async result=>{if(result)try{await onHandoff(result.content,result.id)}catch(e){setError((e as Error).message)}})}>交给工作台</button>
        </>}
      </div>
      {!latest?<p className="muted">此前版本，可复制内容；按最新需求重新整理后交接。</p>:workflow.prompt.state==='draft'?<p className="muted">补齐关键要求后继续整理。</p>:null}
    </section>:null}
    {workflow.questions.length?<form className="workflow-questions" onSubmit={e=>{e.preventDefault();void operate('workflow_answer',{answers}).then(result=>{if(result)onContinue(workflow.questions.filter(q=>answers[q.id]?.trim()).map(q=>q.text+'\n我的选择：'+answers[q.id]).join('\n\n'))})}}>
      {workflow.questions.map(question=><fieldset key={question.id} disabled={!active}><legend>{question.text}{question.blocking?' *':''}</legend><div className="workflow-options">{question.options.map(option=><button type="button" title={option.reason} key={option.id} aria-pressed={answers[question.id]===option.label} onClick={()=>setAnswers(old=>({...old,[question.id]:option.label}))}>{option.label}</button>)}</div><input aria-label={question.text} maxLength={2000} value={answers[question.id]??''} onChange={e=>setAnswers(old=>({...old,[question.id]:e.target.value}))}/></fieldset>)}
      <button className="secondary-button" disabled={!active||!Object.values(answers).some(text=>text.trim())||workflow.questions.some(q=>q.blocking&&!answers[q.id]?.trim())}>填入回答</button>
    </form>:null}
    {workflow.suggestions.map(suggestion=><div className="workflow-suggestion" key={suggestion.id}><div><p>{suggestion.text}</p>{suggestion.reason?<details><summary>建议理由</summary>{suggestion.reason}</details>:null}</div><button className="text-button" disabled={!active||value.adopted?.includes(suggestion.id)} onClick={()=>void operate('workflow_adopt',{suggestionId:suggestion.id}).then(result=>{if(result)onContinue('采用建议：'+suggestion.text)})}>{value.adopted?.includes(suggestion.id)?'已采用':'采用'}</button></div>)}
    {workflow.knowledgeCandidates.length?<div className="workflow-actions"><button className="text-button" onClick={()=>setKnowledge(true)}>知识更新 · {workflow.knowledgeCandidates.length}</button>{saved?<><span role="status">已保存</span><button className="text-button" disabled={busy||running} onClick={()=>void operate('workflow_commit',{undo:true})}>撤销保存</button></>:undone?<span role="status">已撤销</span>:<span role="status">待确认</span>}</div>:null}
    {knowledge?<Sheet title="知识更新" close={()=>setKnowledge(false)} className="context-sheet"><div className="panel-scroll workflow-knowledge">
      {workflow.knowledgeCandidates.map((candidate,index)=><section key={index}><label><input type="checkbox" disabled={saved||undone||!active} checked={chosen[index]!==false} onChange={e=>setChosen(old=>({...old,[index]:e.target.checked}))}/>{candidate.scope==='task'?'本次任务':'当前项目'}</label>
        <label className="field">标题<input aria-label={'知识候选标题 '+(index+1)} readOnly={saved||undone} maxLength={120} value={edits[index]?.title??candidate.title} onChange={e=>setEdits(old=>({...old,[index]:{title:e.target.value,content:old[index]?.content??candidate.content}}))}/></label>
        <label className="field">内容<textarea aria-label={'知识候选内容 '+(index+1)} readOnly={saved||undone} maxLength={20000} value={edits[index]?.content??candidate.content} onChange={e=>setEdits(old=>({...old,[index]:{title:old[index]?.title??candidate.title,content:e.target.value}}))}/></label>
        <details><summary>用户原文</summary><blockquote>{candidate.sourceQuote}</blockquote></details>{changes[index]?.before?<details><summary>原有知识</summary><Reply text={changes[index].before!.content}/></details>:null}
      </section>)}
      {value.knowledge?.error?<p role="alert" className="inline-error">{value.knowledge.error}</p>:null}
      {!saved&&!undone?<button className="primary-button" disabled={!active||!changes.length||workflow.knowledgeCandidates.every((_,index)=>chosen[index]===false)} onClick={()=>void operate('workflow_commit',{edits:workflow.knowledgeCandidates.map((candidate,index)=>({index,...(edits[index]??{title:candidate.title,content:candidate.content})})).filter(item=>chosen[item.index]!==false)})}>确认保存知识</button>:null}
      {error?<p role="alert" className="inline-error">{error}</p>:null}
    </div></Sheet>:null}
    {notice?<p role="status">{notice}</p>:null}{error?<p className="inline-error" role="alert">{error}</p>:null}
  </div>
}
