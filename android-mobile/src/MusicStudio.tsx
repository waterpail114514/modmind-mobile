import {useEffect, useRef, useState} from 'react'
import BeepBoxEditor from '../../feature-plugins/sound-studio/components/BeepBoxEditor'
import {hasLegacyMusic,newStudioDraft,parseStudioDraft,type StudioDraft} from '../../src/shared/soundStudio'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {mobileVisible,onMobileVisibility,rpc} from './bridge'
import type {Artifact,Document} from './types'
import ArtifactResult from './ArtifactResult'

const projectFile = 'music/studio.json'
const origin = 'https://studio.modmind.invalid'
export default function MusicStudio({projectId}:{projectId:string}) {
  const panel=useRef<HTMLDivElement>(null), revision=useRef<string|null>(null), baseline=useRef<string>()
  const [draft,setDraft]=useState<StudioDraft>(), [view,setView]=useState<'notes'|'tracks'|'settings'>('notes')
  const [ready,setReady]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [retry,setRetry]=useState(0),[conflict,setConflict]=useState(false)
  const [artifact,setArtifact]=useState<Artifact>()
  const confirm=useConfirmDialog()
  useEffect(()=>onMobileVisibility(()=>{
    if(!mobileVisible())panel.current?.querySelector('iframe')?.contentWindow?.postMessage({type:'modmind-beepbox:pause'},origin)
  }),[])
  useEffect(()=>{
    let active=true
    void rpc<Document>('query',{operation:'read',projectId,path:projectFile}).then(doc=>{
      if(!active)return
      const data=doc.exists?parseStudioDraft(doc.content):newStudioDraft()
      revision.current=doc.revision; setDraft(data); setError('')
    }).catch(e=>{if(active)setError(e.message)})
    return ()=>{active=false}
  },[projectId,retry])
  useEffect(()=>{
    if (!draft || ready || !window.ModMindTransport) return
    const timeout=setTimeout(()=>setError('音乐编辑器未就绪，请重新打开'),20000)
    return ()=>clearTimeout(timeout)
  },[draft,ready])
  function snapshot() {
    const source=panel.current?.querySelector('iframe')?.contentWindow
    return new Promise<string>((resolve,reject)=>{
      if(!source) {reject(Error('音乐编辑器未就绪'));return}
      const id=crypto.randomUUID()
      function cleanup(){clearTimeout(timer);window.removeEventListener('message',receive)}
      function receive(event:MessageEvent){
        const data=event.data
        if(event.source!==source || event.origin!==origin || data?.type!=='modmind-beepbox:snapshot' || data.id!==id)return
        cleanup()
        if(typeof data.song==='string' && data.song.length>0 && data.song.length<=200000)resolve(data.song)
        else reject(Error('音乐工程为空或超过容量'))
      }
      const timer=setTimeout(()=>{cleanup();reject(Error('读取乐谱超时'))},4000)
      window.addEventListener('message',receive);source.postMessage({type:'modmind-beepbox:snapshot',id},origin)
    })
  }
  async function midi(){
    setBusy(true);setError('')
    try{setArtifact(await rpc<Artifact>('project',{operation:'sound_legacy_midi',projectId,revision:revision.current}))}
    catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  async function save(song:string,copy=false) {
    if(!draft || busy)return false
    setBusy(true);setError('');setNotice('')
    try{
      const path=copy?'music/studio-copy-'+Date.now()+'.json':projectFile
      const content=JSON.stringify({...draft,mode:'music',music:{...draft.music,beepboxSong:song}})
      const doc=await rpc<Document>('write',{operation:'save',projectId,path,revision:copy?null:revision.current,content})
      if(!copy)revision.current=doc.revision
      baseline.current=song
      setNotice('已保存到 '+path)
      return true
    }catch(e){const message=e instanceof Error?e.message:String(e);setError(message);if(/其他操作修改|CONFLICT/.test(message))setConflict(true);return false}
    finally{setBusy(false)}
  }
  useEffect(()=>{
    window.__modmindToolGuard=async()=>{
      if(busy)return false
      if(!ready)return true
      try{
        const song=await snapshot()
        if(song===baseline.current)return true
        if(!await confirm.confirm({title:'保存乐谱并离开？',message:conflict?'原文件已变化，乐谱将另存为副本。':projectFile,confirmLabel:'保存并离开',cancelLabel:'继续编辑'}))return false
        return save(song,conflict)
      }catch(e){setError(String(e));return false}
    }
    return ()=>{delete window.__modmindToolGuard}
  })
  return <div ref={panel} className="music-studio">
    {error && <p role="alert" className="inline-error">{error}</p>}
    {!draft && error && <button className="text-button" onClick={()=>setRetry(x=>x+1)}>重试</button>}
    {notice && <p role="status">{notice}</p>}
    {draft && window.ModMindTransport ? <>
      <div className="test-actions"><select aria-label="音乐视图" value={view} onChange={e=>setView(e.target.value as typeof view)}>
        <option value="notes">音符</option><option value="tracks">音轨</option><option value="settings">乐器与设置</option></select>
        <button className="primary-button" disabled={!ready||busy} onClick={()=>void snapshot().then(song=>save(song,conflict)).catch(e=>setError(e.message))}>{conflict?'另存乐谱副本':'保存乐谱'}</button></div>
      {hasLegacyMusic(draft)&&<button disabled={busy} onClick={()=>void midi()}>导出旧 MIDI</button>}
      {artifact&&<ArtifactResult artifact={artifact} label="旧版音轨 MIDI"/>}
      <BeepBoxEditor mobile song={draft.music.beepboxSong||''} view={view} onChange={song=>{
        if(baseline.current===undefined)baseline.current=song
        setReady(true)
      }}/>
    </> : draft ? <p>更新系统 WebView 后可使用音乐编辑器</p> : !error && <p>正在打开乐谱</p>}
    {confirm.dialog}
  </div>
}
