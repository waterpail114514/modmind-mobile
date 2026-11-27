import {useCallback,useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {FtbQuestChanges} from '../../feature-plugins/ftb-quests/src/main/ftbQuestBookService'
import type {FtbChapterDetail,FtbQueuedEdit} from '../shared/ftbChapters'
import {rpc} from './bridge'

type Quest=FtbChapterDetail['quests'][number]
type Reward=NonNullable<FtbQuestChanges['rewards']>[number]

export default function FtbQuestEdit({projectId,chapter,quest,queued,batchActive,onQueue,onCancel,onSaved}:{projectId:string;chapter:FtbChapterDetail;quest:Quest;queued?:FtbQuestChanges;batchActive:boolean;onQueue(edit:FtbQueuedEdit):Promise<void>;onCancel():void;onSaved(chapter:FtbChapterDetail):void}){
  const [originalTasks]=useState(()=>quest.tasks.flatMap(task=>task.type==='item'&&task.id?[{id:task.id,item:task.item??''}]:[]))
  const [originalRewards]=useState(()=>quest.rewards.flatMap<Reward>(reward=>{
    if(reward.type==='item'&&reward.id)return [{id:reward.id,item:reward.item??'',count:reward.count??1}]
    return reward.type==='xp'&&reward.id?[{id:reward.id,xp:reward.xp??1}]:[]
  }))
  const [tasks,setTasks]=useState(()=>originalTasks.map(task=>queued?.tasks?.find(value=>value.id===task.id)??task))
  const [rewards,setRewards]=useState(()=>originalRewards.map(reward=>queued?.rewards?.find(value=>value.id===reward.id)??reward))
  const [dependencies,setDependencies]=useState(queued?.dependencies??quest.dependencies)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()
  const choices=new Map(chapter.quests.filter(value=>value.id&&value.id!==quest.id).map(value=>[value.id,value.title]))
  for(const id of quest.dependencies)if(!choices.has(id))choices.set(id,id)

  const changedTasks=tasks.filter((task,index)=>task.item!==originalTasks[index].item)
  const changedRewards=rewards.filter((reward,index)=>{
    const original=originalRewards[index]
    return 'item' in reward?'item' in original&&(reward.item!==original.item||reward.count!==original.count):'xp' in original&&reward.xp!==original.xp
  })
  const changedDependencies=dependencies.length!==quest.dependencies.length||dependencies.some(id=>!quest.dependencies.includes(id))
  const dirty=Boolean(changedTasks.length||changedRewards.length||changedDependencies)
  const guard=useCallback(async()=>!busy&&(!dirty||await confirm({title:'放弃未保存的任务？',message:'当前修改会被清除。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'})),[busy,dirty,confirm])
  const cancel=useCallback(()=>{void guard().then(allowed=>{if(allowed)onCancel()})},[guard,onCancel])

  useEffect(()=>{
    window.__modmindToolGuard=guard
    window.__modmindToolBack=()=>{cancel();return true}
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[guard,cancel])

  const updateReward=(replacement:Reward)=>{setRewards(values=>values.map(value=>value.id===replacement.id?replacement:value));setError('')}
  const save=async(queue:boolean)=>{
    if(busy||!dirty)return
    const questChanges:FtbQuestChanges={}
    if(changedTasks.length)questChanges.tasks=changedTasks
    if(changedRewards.length)questChanges.rewards=changedRewards
    if(changedDependencies)questChanges.dependencies=dependencies
    setBusy(true);setError('')
    try{
      const edit={chapterId:chapter.source,revision:chapter.sha256,questId:quest.id,questChanges}
      if(queue)await onQueue(edit)
      else{
        const result=await rpc<{chapter:FtbChapterDetail}>('project',{operation:'ftb_chapter_update',projectId,...edit})
        onSaved(result.chapter)
      }
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  return <div className="panel-scroll data-packs">
    <button className="text-button" disabled={busy} onClick={cancel}>返回章节</button>
    <p className="data-pack-entry-name">{quest.title}</p>
    <form className="data-pack-fields" onSubmit={event=>{event.preventDefault();void save(batchActive||(event.nativeEvent as SubmitEvent).submitter?.getAttribute('value')==='queue')}}>
      {tasks.map((task,index)=><label key={task.id} className="field">目标物品 {index+1}
        <input required maxLength={180} disabled={busy} value={task.item} onChange={event=>{const item=event.target.value;setTasks(values=>values.map(value=>value.id===task.id?{...value,item}:value));setError('')}}/>
      </label>)}
      {rewards.map((reward,index)=>'item' in reward?<div key={reward.id}>
        <label className="field">奖励物品 {index+1}<input required maxLength={180} disabled={busy} value={reward.item} onChange={event=>updateReward({...reward,item:event.target.value})}/></label>
        <label className="field">奖励数量 {index+1}<input required type="number" min={1} max={64} disabled={busy} value={reward.count||''} onChange={event=>updateReward({...reward,count:event.target.valueAsNumber})}/></label>
      </div>:<label className="field" key={reward.id}>经验值 {index+1}<input required type="number" min={1} max={10000} disabled={busy} value={reward.xp||''} onChange={event=>updateReward({...reward,xp:event.target.valueAsNumber})}/></label>)}
      {choices.size?<fieldset className="data-pack-fields">
        <legend>前置任务</legend>
        {[...choices].map(([id,title])=><label key={id} className="setting-row">
          <span style={{overflowWrap:'anywhere'}}>{title}</span>
          <input type="checkbox" disabled={busy||(dependencies.length>=24&&!dependencies.includes(id))} checked={dependencies.includes(id)} onChange={event=>{setDependencies(event.target.checked?[...dependencies,id]:dependencies.filter(value=>value!==id));setError('')}}/>
        </label>)}
      </fieldset>:null}
      {error?<p className="inline-error" role="alert">{error}</p>:null}
      {batchActive?<button className="primary-button" disabled={busy||!dirty}>{busy?'正在暂存':'暂存任务'}</button>:<div className="section-toolbar">
        <button type="submit" className="text-button" value="queue" disabled={busy||!dirty}>暂存任务</button>
        <button className="primary-button" disabled={busy||!dirty}>{busy?'正在保存任务':'保存任务'}</button>
      </div>}
    </form>
    {dialog}
  </div>
}
