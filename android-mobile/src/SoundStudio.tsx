import './soundWorkbench.css'
import {useEffect,useRef,useState} from 'react'
import {changeEffectParameter,effectParameter,effectPresetLabels,effectSettings,newStudioDraft,parseStudioDraft,type EffectPreset,type StudioDraft,type StudioLayer} from '../../src/shared/soundStudio'
import type {SoundEvent,SoundLibraryAudio,SoundLibraryItem} from '../../src/shared/soundLibrary'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import ArtifactResult from './ArtifactResult'
import {native,rpc,mobileVisible,onMobileVisibility} from './bridge'
import type {Artifact,Document,Project} from './types'

type Catalog={items:SoundLibraryItem[];events:SoundEvent[];warnings:string[];nextOffset:number|null;total:number}
type Job={id:string;phase:string;status:string;result?:Artifact;error?:string}
const file='audio/effect.json'
const origins={project:'项目',pack:'资源包',mod:'模组',library:'导入素材',vanilla:'原版'}
const modes={effect:'音效制作',library:'素材库',events:'声音事件'}
const initialDefinition=JSON.stringify({sounds:[]},null,2)

export default function SoundStudio({project}:{project:Project}){
  const projectId=project.id,call=<T,>(operation:string,fields={})=>rpc<T>('project',{projectId,operation,...fields})
  const [tab,setTab]=useState<keyof typeof modes>('effect'),[draft,setDraft]=useState<StudioDraft>()
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [dirty,setDirty]=useState(false),[conflict,setConflict]=useState(false)
  const baseline=useRef<string|null>(null),history=useRef<StudioDraft[]>([]),alive=useRef(true)
  const [job,setJob]=useState<Job>(),[artifact,setArtifact]=useState<Artifact>(),[audio,setAudio]=useState<SoundLibraryAudio>()
  const player=useRef<HTMLAudioElement>(null),dialog=useConfirmDialog()
  const [catalog,setCatalog]=useState<Catalog>(),[query,setQuery]=useState(''),[origin,setOrigin]=useState(''),[kind,setKind]=useState('')
  const [folder,setFolder]=useState(''),[game,setGame]=useState(false)
  const [selected,setSelected]=useState<SoundEvent>(),[namespace,setNamespace]=useState(project.namespace),[eventId,setEventId]=useState('')
  const [definition,setDefinition]=useState(initialDefinition),[eventDirty,setEventDirty]=useState(false)
  const [format,setFormat]=useState<'ogg'|'wav'>('ogg'),[reverse,setReverse]=useState(false)
  async function load(){
    const doc=await rpc<Document>('query',{operation:'read',projectId,path:file})
    const data=doc.exists?parseStudioDraft(doc.content):newStudioDraft()
    if(data.mode!=='effect')throw Error('该文件需要音效制作草稿')
    baseline.current=doc.revision;setDraft(data);setDirty(false);setConflict(false);history.current=[]
  }
  async function scan(offset=0){
    const result=await call<Catalog>('sound_catalog',{query,...(origin?{sourceType:origin}:{}),...(kind?{kind}:{}),offset,refresh:offset===0})
    if(alive.current)setCatalog(prev=>offset&&prev?{...result,events:[...prev.events,...result.events],items:[...prev.items,...result.items]}:result)
  }
  useEffect(()=>{
    alive.current=true
    void load().catch(e=>setError(e.message))
    const pause=()=>{if(!mobileVisible())player.current?.pause()}
    const stop=onMobileVisibility(pause)
    return()=>{alive.current=false;stop()}
  },[projectId])
  useEffect(()=>{
    window.__modmindToolGuard=async()=>!busy&&(!(dirty||eventDirty)||await dialog.confirm({title:'放弃未保存的声音修改？',message:dirty?file:eventId,confirmLabel:'放弃修改',cancelLabel:'继续编辑'}))
    return()=>{delete window.__modmindToolGuard}
  })
  async function run(work:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await work()}catch(e){if(alive.current)setError(e instanceof Error?e.message:String(e))}
    finally{if(alive.current)setBusy(false)}
  }
  function change(next:StudioDraft){
    if(draft)history.current=[...history.current.slice(-15),draft]
    setDraft(next);setDirty(true);setNotice('');setArtifact(undefined)
  }
  function layer(index:number,updates:Partial<StudioLayer>){
    if(draft)change({...draft,effect:{...draft.effect,layers:draft.effect.layers.map((old,i)=>i===index?{...old,...updates}:old)}})
  }
  async function save(){
    if(!draft)return
    const path=conflict?'audio/effect-copy-'+Date.now()+'.json':file
    try{
      const saved=await rpc<Document>('write',{operation:'save',projectId,path,revision:conflict?null:baseline.current,content:JSON.stringify(draft)})
      if(!conflict)baseline.current=saved.revision
      setDirty(false);setNotice('已保存到 '+path)
    }catch(e){if(/其他操作修改|CONFLICT/.test(String(e)))setConflict(true);throw e}
  }
  async function render(soundId?:string){
    if(!draft)return
    setAudio(undefined);setArtifact(undefined)
    let task=await call<Job>('sound_render',{draft:JSON.stringify(draft),format,reverse,...(soundId?{soundId}:{})})
    try{
      while(alive.current&&task.status==='running'){
        setJob(task);await new Promise(r=>setTimeout(r,300))
        task=await rpc<Job>('job',{operation:'status',jobId:task.id})
      }
      if(!alive.current)return
      if(task.status!=='completed'||!task.result)throw Error(task.error||task.phase)
      setArtifact(task.result);setNotice('声音产物已生成')
    }finally{if(alive.current)setJob(undefined)}
  }
  async function chooseEvent(event?:SoundEvent){
    if(eventDirty&&!await dialog.confirm({title:'放弃当前事件修改？',message:eventId,confirmLabel:'放弃修改',cancelLabel:'继续编辑'}))return
    setSelected(event);setNamespace(event?.namespace??project.namespace);setEventId(event?.id??'')
    setDefinition(event?JSON.stringify(event.definition,null,2):initialDefinition);setEventDirty(false)
  }
  async function eventSave(){
    const value=JSON.parse(definition)
    await call('sound_event_save',{event:{id:eventId,namespace,definition:value,...(selected?{key:selected.key,revision:selected.revision}:{})}})
    const result=await call<Catalog>('sound_catalog',{query:namespace+':'+eventId,refresh:true})
    const saved=result.events.find(e=>e.id===eventId&&e.namespace===namespace&&e.editable)
    if(saved){setSelected(saved);setDefinition(JSON.stringify(saved.definition,null,2))}
    setEventDirty(false);setNotice('声音事件已保存');await scan()
  }
  const outputs=<div className="test-actions"><label>导出格式 <select aria-label="声音导出格式" value={format} onChange={e=>setFormat(e.target.value as typeof format)}><option value="ogg">OGG Vorbis</option><option value="wav">PCM WAV</option></select></label>
    <label className="check-field"><input type="checkbox" checked={reverse} onChange={e=>setReverse(e.target.checked)}/>倒放</label></div>
  return <div className="sound-workbench">
    <nav className="test-actions" aria-label="声音工具">{(Object.keys(modes) as (keyof typeof modes)[]).map(key=><button key={key} disabled={busy} aria-pressed={tab===key} onClick={()=>{setTab(key);if(key!=='effect'&&!catalog)void run(()=>scan())}}>{modes[key]}</button>)}</nav>
    {tab==='effect'&&draft&&<>
      <label className="field">音效预设<select value={draft.effect.preset} disabled={busy} onChange={e=>{const preset=e.target.value as EffectPreset;change({...draft,effect:{...draft.effect,preset,settings:effectSettings(preset)}})}}>{Object.entries(effectPresetLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}</select></label>
      <label className="field">总增益 {draft.gain}<input type="range" min=".01" max="1" step=".01" value={draft.gain} onChange={e=>change({...draft,gain:Number(e.target.value)})}/></label>
      {(['attack','sustain','decay'] as const).map((key,index)=>{const p=effectParameter(draft.effect.settings,key);return <label className="field" key={key}>{['起音','持续','衰减'][index]} · {Number(p.value).toFixed(2)} 秒<input type="range" aria-label={key} min={p.minValue??0} max={p.maxValue??2} step=".01" value={Number(p.value)} onChange={e=>change({...draft,effect:{...draft.effect,settings:changeEffectParameter(draft.effect.settings,key,Number(e.target.value))}})}/></label>})}
      {draft.effect.layers.map((row,i)=><details key={i}><summary>{i+1} · {row.name}</summary>{(['gain','offset','rate'] as const).map((key,n)=><label className="field" key={key}>{['图层增益','偏移秒数','播放倍率'][n]} · {row[key]}<input type="range" min={key==='rate'?.5:0} max={key==='offset'?30:2} step=".05" value={row[key]} onChange={e=>layer(i,{[key]:Number(e.target.value)})}/></label>)}<button disabled={busy} onClick={()=>change({...draft,effect:{...draft.effect,layers:draft.effect.layers.filter((_,index)=>i!==index)}})}>移除这层</button></details>)}
      <div className="test-actions"><button disabled={busy} onClick={()=>void run(save)}>{conflict?'另存音效副本':'保存音效草稿'}</button><button disabled={busy||!history.current.length} onClick={()=>{setDraft(history.current.pop());setDirty(true);setArtifact(undefined)}}>撤销调整</button></div>
      {outputs}<button className="primary-button" disabled={busy} onClick={()=>void run(()=>render())}>生成音效</button>
    </>}
    {tab!=='effect'&&<>
      <form className="field" onSubmit={e=>{e.preventDefault();void run(()=>scan())}}><input aria-label="搜索声音" value={query} maxLength={180} placeholder="名称、路径或声音事件" onChange={e=>setQuery(e.target.value)}/>
        <div className="test-actions"><select aria-label="声音来源" value={origin} onChange={e=>setOrigin(e.target.value)}><option value="">全部来源</option>{Object.entries(origins).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
        {tab==='library'&&<select aria-label="素材类型" value={kind} onChange={e=>setKind(e.target.value)}><option value="">全部类型</option><option value="effect">音效</option><option value="music">音乐</option><option value="unknown">未分类</option></select>}<button disabled={busy}>查询声音</button></div></form>
      {catalog?.warnings.map((w,i)=><p key={i} className="inline-error">{w}</p>)}
    </>}
    {tab==='library'&&<>
      <details><summary>添加素材来源</summary><button disabled={busy} onClick={()=>void run(async()=>{const {directory}=await call<{directory:string}>('sound_import_directory');const picked=await native<{path?:string}>('pickAsset',{projectId,directory});if(picked?.path){await scan();setNotice('已导入 '+picked.path)}})}>从手机导入文件</button>
        <button disabled={busy} onClick={()=>void run(async()=>{const result=await native<{files?:number}>('pickSoundFolder',{projectId});if(result.files){await scan();setNotice('已导入 '+result.files+' 个声音文件')}})}>从手机导入文件夹</button>
        <label className="field">项目内目录<input value={folder} onChange={e=>setFolder(e.target.value)} placeholder="例如素材/环境音"/></label>
        <label className="check-field"><input type="checkbox" checked={game} onChange={e=>setGame(e.target.checked)}/>Minecraft 游戏资源目录</label>
        <button disabled={busy||!folder} onClick={()=>void run(async()=>{const {revision}=await call<{revision:string|null}>('sound_sources');await call('sound_folder',{path:folder,game,revision});await scan();setNotice('来源已关联')})}>关联目录</button></details>
      {outputs}
      {catalog&&<p>{catalog.total} 条素材</p>}
      {catalog?.items.map(item=><article className="task" key={item.id}><strong>{item.name}</strong><small>{item.path} · {origins[item.source]}</small>{item.available?<div className="test-actions">
        <button disabled={busy} onClick={()=>void run(async()=>setAudio(await call('sound_audio',{soundId:item.id})))}>载入试听</button>
        {/\.wav$/i.test(item.path)&&draft&&<><button disabled={busy||draft.effect.layers.length>=4} onClick={()=>{change({...draft,effect:{...draft.effect,layers:[...draft.effect.layers,{sourceId:item.id,name:item.name,offset:0,gain:1,rate:1}]}});setTab('effect')}}>加入混音</button>
        <button disabled={busy} onClick={()=>void run(()=>render(item.id))}>转码此素材</button></>}</div>:<small>引用文件缺失</small>}</article>)}
    </>}
    {tab==='events'&&<>
      <div className="test-actions"><button disabled={busy} onClick={()=>void chooseEvent()}>新建事件</button>
        <button disabled={busy||eventDirty} onClick={()=>void run(async()=>{if(await dialog.confirm({title:'撤销最近一次事件写入？',message:project.name,confirmLabel:'撤销写入',cancelLabel:'取消'})){await call('sound_event_undo',{confirmed:true});await chooseEvent();await scan();setNotice('已撤销事件写入')}})}>撤销事件写入</button></div>
      {catalog?.events.map(event=><button key={event.key} disabled={busy} onClick={()=>void chooseEvent(event)}>{event.namespace}:{event.id}{event.editable?'':' · 只读'}</button>)}
      <label className="field">命名空间<input value={namespace} disabled={busy||Boolean(selected)} onChange={e=>{setNamespace(e.target.value);setEventDirty(true)}}/></label>
      <label className="field">事件 ID<input value={eventId} disabled={busy||selected?.editable===false} onChange={e=>{setEventId(e.target.value);setEventDirty(true)}}/></label>
      <label className="field">事件定义<textarea rows={6} value={definition} disabled={busy||selected?.editable===false} onChange={e=>{setDefinition(e.target.value);setEventDirty(true)}}/></label>
      {catalog?.items.filter(i=>selected&&i.eventKey===selected.key).map(item=><small key={item.id}>{item.path} · {item.available?'存在':'引用文件缺失'}</small>)}
      <button disabled={busy||!eventId||selected?.editable===false} onClick={()=>void run(eventSave)}>保存声音事件</button>
    </>}
    {tab!=='effect'&&catalog?.nextOffset!=null&&<button disabled={busy} onClick={()=>void run(()=>scan(catalog.nextOffset!))}>更多结果</button>}
    {job&&<div role="status">{job.phase}<button onClick={()=>void rpc('job',{operation:'cancel',jobId:job.id}).catch(e=>setError(e.message))}>取消处理</button></div>}
    {artifact&&<><ArtifactResult artifact={artifact}/><button disabled={busy} onClick={()=>void run(async()=>setAudio(await call('sound_result',{artifactId:artifact.id})))}>载入产物试听</button></>}
    {audio&&<div><p>{audio.name}</p><audio key={audio.dataUrl} ref={player} controls preload="metadata" src={audio.dataUrl} onError={()=>setError('系统播放器无法解码此文件')}/></div>}
    {!draft&&error&&<button disabled={busy} onClick={()=>void run(load)}>重读音效工程</button>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" className="inline-error">{error}</p>}
    {dialog.dialog}
  </div>
}
