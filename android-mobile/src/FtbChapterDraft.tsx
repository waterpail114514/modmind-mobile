import {useCallback,useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {FtbQuestInput} from '../../feature-plugins/modpack-content/src/main/modpackContentService'
import type {FtbChapterDetail} from '../shared/ftbChapters'
import {rpc} from './bridge'

type Quest=FtbQuestInput['quests'][number]
type Task=Quest['tasks'][number]
type Reward=NonNullable<Quest['rewards']>[number]
const newTask=(id:string):Task=>({id,type:'checkmark',title:'确认完成'})
const newQuest=(id:string):Quest=>({id,title:'',description:'',tasks:[newTask('goal_1')],rewards:[],dependencies:[]})
const newDraft=():FtbQuestInput=>({chapterId:'',title:'',quests:[newQuest('quest_1')]})

function nextId(prefix:string,items:readonly {id:string}[]){
  let index=1
  while(items.some(item=>item.id===prefix+'_'+index))index++
  return prefix+'_'+index
}

export default function FtbChapterDraft({projectId,onCancel,onSaved}:{projectId:string;onCancel():void;onSaved(chapter:FtbChapterDetail):void}){
  const [draft,setDraft]=useState(newDraft)
  const [questId,setQuestId]=useState('quest_1')
  const [dirty,setDirty]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()
  const quest=draft.quests.find(value=>value.id===questId)??draft.quests[0]
  const rewards=quest.rewards??[],dependencies=quest.dependencies??[]
  const guard=useCallback(async()=>!busy&&(!dirty||await confirm({title:'放弃未保存的章节？',message:'当前草稿会被清除。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'})),[busy,dirty,confirm])
  const cancel=useCallback(()=>{void guard().then(allowed=>{if(allowed)onCancel()})},[guard,onCancel])

  useEffect(()=>{
    window.__modmindToolGuard=guard
    window.__modmindToolBack=()=>{cancel();return true}
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[guard,cancel])

  const update=(change:Partial<FtbQuestInput>)=>{setDraft(current=>({...current,...change}));setDirty(true);setError('')}
  const updateQuest=(change:Partial<Quest>)=>update({quests:draft.quests.map(value=>value.id===quest.id?{...value,...change}:value)})
  const updateTask=(task:Task)=>updateQuest({tasks:quest.tasks.map(value=>value.id===task.id?task:value)})
  const updateReward=(reward:Reward)=>updateQuest({rewards:rewards.map(value=>value.id===reward.id?reward:value)})
  const addQuest=()=>{
    const id=nextId('quest',draft.quests)
    update({quests:[...draft.quests,newQuest(id)]});setQuestId(id)
  }
  const removeQuest=()=>{
    const quests=draft.quests.filter(value=>value.id!==quest.id).map(value=>({...value,dependencies:value.dependencies?.filter(id=>id!==quest.id)}))
    update({quests});setQuestId(quests[0].id)
  }
  const save=async()=>{
    if(busy)return
    const unnamed=draft.quests.find(value=>!value.title.trim())
    if(unnamed){setQuestId(unnamed.id);setError('请填写任务名称');return}
    setBusy(true);setError('')
    try{
      const {chapter}=await rpc<{chapter:FtbChapterDetail}>('project',{operation:'ftb_chapter_generate',projectId,chapter:draft})
      onSaved(chapter)
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  return <div className="panel-scroll data-packs">
    <button className="text-button" disabled={busy} onClick={cancel}>返回章节</button>
    <form className="data-pack-fields" onInvalid={event=>{if(event.target instanceof HTMLElement)event.target.closest('details')?.setAttribute('open','')}} onSubmit={event=>{event.preventDefault();void save()}}>
      <label className="field">章节标识<input required disabled={busy} maxLength={56} pattern="[a-z0-9]+(?:_[a-z0-9]+)*" placeholder="first_steps" value={draft.chapterId} onChange={event=>update({chapterId:event.target.value})}/></label>
      <label className="field">章节名称<input required disabled={busy} maxLength={160} value={draft.title} onChange={event=>update({title:event.target.value})}/></label>
      <div className="section-toolbar">
        <button type="button" className="text-button" disabled={busy||draft.quests.length>=24} onClick={addQuest}>新增任务</button>
        {draft.quests.length>1?<button type="button" className="text-button" disabled={busy} onClick={removeQuest}>移除此任务</button>:null}
      </div>
      {draft.quests.length>1?<label className="field">编辑任务<select aria-label="编辑任务" disabled={busy} value={quest.id} onChange={event=>setQuestId(event.target.value)}>
        {draft.quests.map((value,index)=><option key={value.id} value={value.id}>{value.title||'任务 '+(index+1)}</option>)}
      </select></label>:null}
      <label className="field">任务名称<input required disabled={busy} maxLength={160} value={quest.title} onChange={event=>updateQuest({title:event.target.value})}/></label>
      <label className="field">任务说明<textarea disabled={busy} rows={2} maxLength={2000} value={quest.description??''} onChange={event=>updateQuest({description:event.target.value})}/></label>
      {quest.tasks.map((task,index)=><details key={quest.id+task.id} open={index===0||undefined}>
        <summary>目标 {index+1} · {task.title||'未命名'}</summary>
        <label className="field">目标类型<select aria-label="目标类型" disabled={busy} value={task.type} onChange={event=>updateTask({...task,type:event.target.value as Task['type'],item:event.target.value==='item'?'minecraft:book':undefined})}><option value="checkmark">确认</option><option value="item">物品</option></select></label>
        <label className="field">目标名称<input required disabled={busy} maxLength={160} value={task.title} onChange={event=>updateTask({...task,title:event.target.value})}/></label>
        {task.type==='item'?<label className="field">目标物品<input required disabled={busy} maxLength={180} value={task.item??''} onChange={event=>updateTask({...task,item:event.target.value})}/></label>:null}
        {quest.tasks.length>1?<button type="button" className="text-button" disabled={busy} onClick={()=>updateQuest({tasks:quest.tasks.filter(value=>value.id!==task.id)})}>移除目标</button>:null}
      </details>)}
      <button type="button" className="text-button" disabled={busy||quest.tasks.length>=12} onClick={()=>updateQuest({tasks:[...quest.tasks,newTask(nextId('goal',quest.tasks))]})}>新增目标</button>
      {rewards.map((reward,index)=><details key={quest.id+reward.id} open={index===0||undefined}>
        <summary>奖励 {index+1} · {reward.type==='item'?'物品':'经验'}</summary>
        <label className="field">奖励类型<select aria-label="奖励类型" disabled={busy} value={reward.type} onChange={event=>updateReward(event.target.value==='item'?{id:reward.id,type:'item',item:'minecraft:emerald',count:1}:{id:reward.id,type:'xp',xp:1})}><option value="item">物品</option><option value="xp">经验</option></select></label>
        {reward.type==='item'?<>
          <label className="field">奖励物品<input required disabled={busy} maxLength={180} value={reward.item??''} onChange={event=>updateReward({...reward,item:event.target.value})}/></label>
          <label className="field">奖励数量<input required disabled={busy} type="number" min={1} max={64} value={reward.count??''} onChange={event=>updateReward({...reward,count:event.target.valueAsNumber||undefined})}/></label>
        </>:<label className="field">经验值<input required disabled={busy} type="number" min={1} max={10000} value={reward.xp??''} onChange={event=>updateReward({...reward,xp:event.target.valueAsNumber||undefined})}/></label>}
        <button type="button" className="text-button" disabled={busy} onClick={()=>updateQuest({rewards:rewards.filter(value=>value.id!==reward.id)})}>移除奖励</button>
      </details>)}
      <button type="button" className="text-button" disabled={busy||rewards.length>=12} onClick={()=>updateQuest({rewards:[...rewards,{id:nextId('reward',rewards),type:'item',item:'minecraft:emerald',count:1}]})}>新增奖励</button>
      {draft.quests.length>1?<fieldset className="data-pack-fields">
        <legend>前置任务</legend>
        {draft.quests.map((value,index)=>value.id!==quest.id?<label className="setting-row" key={value.id}>
          <span style={{overflowWrap:'anywhere'}}>{value.title||'任务 '+(index+1)}</span>
          <input type="checkbox" checked={dependencies.includes(value.id)} disabled={busy||(dependencies.length>=12&&!dependencies.includes(value.id))} onChange={event=>updateQuest({dependencies:event.target.checked?[...dependencies,value.id]:dependencies.filter(id=>id!==value.id)})}/>
        </label>:null)}
      </fieldset>:null}
      {error?<p className="inline-error" role="alert">{error}</p>:null}
      <button className="primary-button" disabled={busy}>{busy?'正在保存章节':'保存章节'}</button>
    </form>
    {dialog}
  </div>
}
