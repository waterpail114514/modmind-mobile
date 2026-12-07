import type { AiSurface } from '../../src/shared/types'
import {Backdrop} from './Backdrop'
import ApprovalsPanel from './ApprovalsPanel'
import AppUpdatePanel from './AppUpdatePanel'
import {AnimatePresence} from 'motion/react'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { BookOpen, Box, Check, ChevronRight, FolderOpen, Laptop, Layers3, LoaderCircle, Menu, Plug, Plus, Search, Settings, X, Upload, Download, MoreHorizontal } from 'lucide-react'
import { environment, native, rpc } from './bridge'
import { idOf, linkRequest, record, string, type LinkRecord } from './linkClient'
import { connectionFor, ensureDevicePairing, readLinkResult, submitLinkJob, useLinkCatalog, type LinkProjectSelection } from './linkCatalog'
import Sheet from './Sheet'
import RemoteProjectTarget, { type RemoteProjectSelection } from './RemoteProjectTarget'
import modmindLogo from '../../src/renderer/src/assets/logo.png'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {waitJob,size} from './jobs'
import type { ProjectTransferRequest } from './projectTransferFlow'
const ProjectManager=lazy(()=>import('./ProjectManager'))
const ProjectTransfer=lazy(()=>import('./ProjectTransfer'))
const RecyclePanel=lazy(()=>import('./RecyclePanel'))
import type { Environment, Project, Studio, TextReference } from './types'
import type {StarterTool} from './ProjectStarter'
import type {SettingsShortcut} from './SettingsPanel'
const StudioPanel=lazy(()=>import('./StudioPanel'))
const ResourcePacks=lazy(()=>import('./ResourcePacks'))
const PatchouliBooks=lazy(()=>import('./PatchouliBooks'))
const FtbChapters=lazy(()=>import('./FtbChapters'))
const DataPacks=lazy(()=>import('./DataPacks'))
const ItemCatalog=lazy(()=>import('./ItemCatalog'))
const ItemAssets=lazy(()=>import('./ItemAssets'))
const BuildingScenes=lazy(()=>import('./BuildingScenes'))
const KeybindPreset=lazy(()=>import('./KeybindPreset'))
const GameServer=lazy(()=>import('./GameServer'))
const ProjectTools=lazy(()=>import('./ProjectTools'))
const ProjectStarter=lazy(()=>import('./ProjectStarter'))
const SettingsPanel=lazy(()=>import('./SettingsPanel'))
const LinkPanel=lazy(()=>import('./LinkPanel'))
const LinkWorkbench=lazy(()=>import('./LinkWorkbench'))
import {themeCssVariables} from '../../src/shared/appTheme'
import {defaultMobilePreferences,type MobilePreferences} from '../shared/settings'
import {defaultMobileFabricVersion,mobileFabricVersions} from '../shared/fabricTargets'
import {mobileJava17ModVersion,mobileNeoForgeVersion,mobileQuiltVersion} from '../shared/modTargets'
import {mobilePluginNames,mobilePluginPlatforms,mobilePluginTarget,mobilePluginVersion,mobilePluginVersions,mobileVelocityVersion} from '../shared/serverPlugin'
import {mobileAddonTarget,mobileAddonTargets} from '../shared/addonTargets'
import { officialProjectServerCore } from '../shared/gameServer'
import {readToolLayout,readWorkspaceMode,toolLayoutStorageKey,workspaceModeStorageKey,type ToolLayoutEntry,type WorkspaceMode} from './toolLayout'
const SoundStudio=lazy(()=>import('./SoundStudio'))
const ExtensionStorePanel=lazy(()=>import('./ExtensionStorePanel'))
const DeveloperStudio=lazy(()=>import('./DeveloperStudio'))
const IrisStudio=lazy(()=>import('./IrisStudio'))
const SkinStudio=lazy(()=>import('./SkinStudio'))
const MusicStudio=lazy(()=>import('./MusicStudio'))
const ImageStudio=lazy(()=>import('./ImageStudio'))
const ModLibrary=lazy(()=>import('./ModLibrary'))
const DependenciesPanel=lazy(()=>import('./DependenciesPanel'))
const ExecutionTools=lazy(()=>import('./ExecutionTools'))
const ModelInspector=lazy(()=>import('./ModelInspector'))
const Knowledge=lazy(()=>import('./Knowledge'))
type Surface='workspace'|'inspiration'
type Overlay={kind:'image-studio'|'mods'|'dependencies'|'execution-tools'|'files'|'tasks'|'notes'|'model'|'data-packs'|'resource-packs'|'item-catalog'|'item-assets'|'game-server'|'patchouli'|'ftb-quests'|'keybinds'|'buildings'|'music'|'skins'|'iris'|'sounds'|'developer'|'extensions';path?:string;line?:number;entry?:string;revision?:string}
const message=(e:unknown)=>e instanceof Error?e.message:String(e)
const importKey='modmind.mobile.import'
const receiptKey='modmind.link.receipts'
const recentKey='modmind.mobile.recent-projects'
const recentLimit=20
const quiltOption=`quilt-${mobileQuiltVersion}` as const
const forgeOption=`forge-${mobileJava17ModVersion}` as const
const neoForgeOption=`neoforge-${mobileNeoForgeVersion}` as const
const managedModOptions = {
  [quiltOption]: {loader:'quilt',minecraftVersion:mobileQuiltVersion},
  [forgeOption]: {loader:'forge',minecraftVersion:mobileJava17ModVersion},
  [neoForgeOption]: {loader:'neoforge',minecraftVersion:mobileNeoForgeVersion}
} as const
const readRecent=():string[]=>{
  try {
    const saved=localStorage.getItem(recentKey)
    if(saved!==null){const ids:unknown=JSON.parse(saved);return Array.isArray(ids)?ids.filter((id):id is string=>typeof id==='string').slice(0,recentLimit):[]}
    const selected=localStorage.getItem('modmind.mobile.project')
    return selected?[selected]:[]
  }catch{return []}
}
type ImportDraft={ticket:string;name?:string;online?:boolean;jobId?:string;linkTransferId?:string}
const savedImport=():ImportDraft|undefined=>{try{return JSON.parse(localStorage.getItem(importKey)??'null')??undefined}catch{return undefined}}
const rememberImport=(draft:ImportDraft)=>localStorage.setItem(importKey,JSON.stringify(draft))
const pendingReceipts=():string[]=>{
  try {const entries:unknown=JSON.parse(localStorage.getItem(receiptKey)||'[]');return Array.isArray(entries)?entries.filter(id=>typeof id==='string'&&/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(id)).slice(0,20):[]}
  catch{return []}
}
const flushReceipts=async()=>{
  for(const id of pendingReceipts()){
    try{
      await linkRequest('/transfers/'+encodeURIComponent(id)+'/receipts','POST',{status:'applied'},'applied-'+id)
      localStorage.setItem(receiptKey,JSON.stringify(pendingReceipts().filter(entry=>entry!==id)))
    }catch{break}
  }
}
export default function App(){
  const settingsConfirm=useConfirmDialog()
  const closeSettings=()=>{void(async()=>{if(document.querySelector('[data-settings-dirty="true"]')&&!await settingsConfirm.confirm({title:'放弃尚未保存的设置？',message:'已保存的修改会保留。',confirmLabel:'放弃修改'}))return;setAccount(false);setAccountRevision(old=>old+1)})()}
  const [env,setEnv]=useState<Environment|null>(null),[connecting,setConnecting]=useState(false),[projects,setProjects]=useState<Project[]>([]),[project,setProject]=useState<Project|null>(null),[ready,setReady]=useState(false),[error,setError]=useState('')
  const [surface,setSurface]=useState<Surface>(()=>localStorage.getItem('modmind.mobile.surface')==='inspiration'?'inspiration':'workspace'),[drawer,setDrawer]=useState(false),[account,setAccount]=useState(false),[accountRevision,setAccountRevision]=useState(0),[creating,setCreating]=useState(false),[overlay,setOverlay]=useState<Overlay|null>(null)
  const [kind,setKind]=useState<Studio>('mod'),[name,setName]=useState(''),[namespace,setNamespace]=useState(''),[search,setSearch]=useState(''),[busy,setBusy]=useState(false),[dark,setDark]=useState(document.documentElement.dataset.themeMode==='dark')
  const [draftProject,setDraftProject]=useState(false)
  const [modTarget,setModTarget]=useState<string>(defaultMobileFabricVersion)
  const selectedModTarget = kind === 'modpack' && modTarget.includes('/') ? defaultMobileFabricVersion : modTarget
  const [pluginTarget,setPluginTarget]=useState(`paper/${mobilePluginVersion}`)
  const [recycling,setRecycling]=useState(false)
  const [guide,setGuide]=useState(false)
  const [linkPanel,setLinkPanel]=useState(false)
  const [remote,setRemote]=useState<LinkProjectSelection>()
  const [projectTransfer,setProjectTransfer]=useState<ProjectTransferRequest>()
  const [managing,setManaging]=useState<Project|null>(null)
  const [remoteDevice,setRemoteDevice]=useState('')
  const [remoteTarget,setRemoteTarget]=useState<RemoteProjectSelection>()
  const [linkRefresh,setLinkRefresh]=useState(0)
  const remoteCreate=useRef<{ signature:string; jobId:string }|undefined>(undefined)
  const [connectingRemote,setConnectingRemote]=useState(false)
  const desktop=useLinkCatalog(ready&&(drawer||creating||Boolean(remote)||Boolean(managing)||Boolean(projectTransfer)),drawer,linkRefresh)
  const [notificationTarget,setNotificationTarget]=useState<{opened:number;jobId:string;conversationId:string;deviceId:string;projectId:string;surface:AiSurface}>()
  useEffect(()=>{
    if(!ready)return
    let alive=true, opening=false
    const open=async()=>{
      if(opening)return
      opening=true
      try{
        const notice=await native<LinkRecord>('remoteNoticeTap')
        if(!alive||!notice?.jobId)return
        const roster=await desktop.refreshRoster()
        if(!alive)return
        const deviceId=string(notice.deviceId), projectId=string(notice.projectId), jobId=string(notice.jobId)
        const device=roster.devices.find(item=>idOf(item,'device')===deviceId)
        if(roster.me===notice.owner&&device&&connectionFor(roster.pairings,roster.me,deviceId)?.status==='confirmed'){
          const surface=notice.surface==='inspiration'?'inspiration':'workspace'
          setNotificationTarget({opened:Date.now(),jobId,conversationId:string(notice.conversationId),projectId,deviceId,surface})
          setRemote({device,project:{id:projectId,name:'电脑项目',summaryOnly:true}})
          setSurface(surface);setDrawer(false);setCreating(false);setAccount(false);setOverlay(null);setLinkPanel(false)
        }
        await native('remoteNoticeTap',{consumed:jobId})
      }catch{/* Recheck the saved destination on resume. */}finally{opening=false}
    }
    const resume=()=>{if(!document.hidden)void open()}
    window.addEventListener('modmind-remote-tap',resume);window.addEventListener('modmind:visibility',resume);void open()
    return()=>{alive=false;window.removeEventListener('modmind-remote-tap',resume);window.removeEventListener('modmind:visibility',resume)}
  },[ready,desktop.refreshRoster])
  const linkOwner=useRef<string>()
  useEffect(()=>{
    if(linkOwner.current&&linkOwner.current!==desktop.me){setRemoteDevice('');setRemoteTarget(undefined);remoteCreate.current=undefined;setProjectTransfer(undefined)}
    if(desktop.me||desktop.checked)linkOwner.current=desktop.me
  },[desktop.me,desktop.checked])
  const onlineDevices=desktop.devices.filter(device=>device.online===true)
  const chosenDevice=onlineDevices.find(device=>idOf(device,'device')===remoteDevice)
  const validRemoteTarget=remoteTarget?.deviceId===remoteDevice&&remoteTarget.kind===kind?remoteTarget:undefined
  const refreshLink=()=>{setLinkPanel(false);setLinkRefresh(value=>value+1)}
  useEffect(()=>{
    if(remote&&desktop.checked&&connectionFor(desktop.pairings,desktop.me,idOf(remote.device,'device'))?.status!=='confirmed')setRemote(undefined)
  },[remote,desktop.checked,desktop.me,desktop.pairings])
  useEffect(()=>{if(linkPanel)void flushReceipts()},[linkPanel])
  const [starterTool,setStarterTool]=useState<StarterTool>()
  const [recent,setRecent]=useState(readRecent),[recentOnly,setRecentOnly]=useState(false)
  const [transfer,setTransfer]=useState<any>(),[transferJob,setTransferJob]=useState<any>(),[importOnline,setImportOnline]=useState(false)
  const [preferences,setPreferences]=useState<MobilePreferences>(defaultMobilePreferences),[settingsStart,setSettingsStart]=useState('root')
  useEffect(()=>{if(ready)void native('remoteNoticeSettings',{enabled:preferences.notificationsEnabled}).catch(()=>{})},[ready,preferences.notificationsEnabled])
  const [toolLayout,setToolLayout]=useState(readToolLayout)
  const [workspaceMode,setWorkspaceMode]=useState(readWorkspaceMode)
  const saveWorkspaceMode=(value:WorkspaceMode)=>{localStorage.setItem(workspaceModeStorageKey,value);setWorkspaceMode(value)}
  const saveToolLayout=(value:ToolLayoutEntry[])=>{localStorage.setItem(toolLayoutStorageKey,JSON.stringify(value));setToolLayout(value)}
  const applyPreferences=(value:MobilePreferences)=>{setPreferences(value);const night=value.theme==='system'?matchMedia('(prefers-color-scheme: dark)').matches:value.theme==='dark';setDark(night);for(const [key,color]of Object.entries(themeCssVariables(value.themePreset,night?'dark':'light',value.customThemeColors)))document.documentElement.style.setProperty(key,color);void native('appearance',{fontScale:value.fontScale}).catch(()=>{})}
  const referenceReceiver=useRef<((scope:string,reference:TextReference|string)=>boolean)|null>(null)
  const started=useRef(false)
  const forgetRecent=(id:string)=>setRecent(ids=>ids.filter(value=>value!==id))
  useEffect(()=>{try{localStorage.setItem(recentKey,JSON.stringify(recent))}catch{/* Keep the current list if WebView storage is unavailable. */}},[recent])
  const openProject=(selected:Project,remember=true)=>{
    setRemote(undefined);setProject(selected);setKind(selected.kind);setDrawer(false);setError('');setOverlay(null)
    localStorage.setItem('modmind.mobile.project',selected.id)
    if(remember)setRecent(ids=>[selected.id,...ids.filter(id=>id!==selected.id)].slice(0,recentLimit))
  }
  const connect=async()=>{
    if(connecting)return;setConnecting(true);setError('')
    try{
      let status=await native<Environment>('connect');setEnv(status)
      for(let attempt=0;!status.connected&&attempt<90;attempt++){await new Promise(resolve=>setTimeout(resolve,1000));status=await environment();setEnv(status);if(!status.connected&&status.message&&status.message!=='本地环境尚未启动')throw Error(status.message)}
      if(!status.connected)throw Error('环境启动较慢，请重试')
      const result=await rpc<{projects:Project[]}>('query',{operation:'projects'});setProjects(result.projects)
      const last=result.projects.find(p=>p.id===localStorage.getItem('modmind.mobile.project'))||result.projects[0];if(last)openProject(last,false)
      applyPreferences(await rpc<MobilePreferences>('settings',{operation:'read'}));setReady(true)
      await restoreImport(result.projects)
    }catch(e){setError(message(e))}finally{setConnecting(false)}
  }
  useEffect(()=>{if(!started.current){started.current=true;void connect()}},[])
  useEffect(()=>{document.documentElement.dataset.themeMode=dark?'dark':'light';localStorage.setItem('modmind.mobile.theme',dark?'dark':'light');void native('theme',{dark,canvas:getComputedStyle(document.documentElement).getPropertyValue('--theme-panel').trim()}).catch(()=>{})},[dark])
  useEffect(()=>{localStorage.setItem('modmind.mobile.surface',surface)},[surface])
  useEffect(()=>{
    window.__modmindBack=()=>{
      if(document.querySelector('.modal-backdrop')){window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return true}
      const dialogs=Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]')),modal=dialogs.filter(d=>d.dataset.exiting!=='true').at(-1)
      if(modal){modal.dispatchEvent(new Event('cancel',{cancelable:true}));return true}
      return dialogs.length>0
    }
    return()=>{delete window.__modmindBack}
  },[])
  const toolOverlay=overlay?.kind==='extensions'||overlay?.kind==='developer'||overlay?.kind==='sounds'||overlay?.kind==='iris'||overlay?.kind==='skins'||overlay?.kind==='music'||overlay?.kind==='model'||overlay?.kind==='image-studio'||overlay?.kind==='files'||overlay?.kind==='tasks'||overlay?.kind==='data-packs'||overlay?.kind==='resource-packs'||overlay?.kind==='patchouli'||overlay?.kind==='ftb-quests'||overlay?.kind==='item-assets'||overlay?.kind==='keybinds'||overlay?.kind==='buildings'
  const closeOverlay=()=>{void(async()=>{if(toolOverlay){if(window.__modmindToolGuard&&!await window.__modmindToolGuard())return}setOverlay(null)})()}
  const create=async(e:React.FormEvent)=>{
    e.preventDefault();setBusy(true);setError('')
    try{
      const [addonLoader, addonVersion] = selectedModTarget.split('/')
      const addon = kind === 'mod' && mobileAddonTarget(addonLoader, addonVersion)
      const target = kind !== 'server-plugin'
        ? addon ? { loader: addon.loader, minecraftVersion: addon.minecraftVersion }
          : selectedModTarget === quiltOption || selectedModTarget === forgeOption || selectedModTarget === neoForgeOption
            ? managedModOptions[selectedModTarget] : { minecraftVersion: selectedModTarget }
        : { minecraftVersion: pluginTarget.split('/')[1], loader: pluginTarget.split('/')[0] }
      if(remoteDevice){
        if(!chosenDevice||!desktop.me)throw Error('电脑暂未连通，请确认电脑在线')
        if(!validRemoteTarget)throw Error('请先读取电脑支持的游戏版本')
        setConnectingRemote(true)
        await ensureDevicePairing(desktop.me,remoteDevice,'workbench')
        await desktop.refreshRoster()
        setConnectingRemote(false)
        const instruction=JSON.stringify({kind,namespace,loader:validRemoteTarget.loader,minecraftVersion:validRemoteTarget.minecraftVersion})
        const signature=JSON.stringify([remoteDevice,name.trim(),instruction])
        const jobId=remoteCreate.current?.signature===signature?remoteCreate.current.jobId:
          await submitLinkJob(remoteDevice,'create_project',{title:name.trim(),instruction})
        remoteCreate.current={signature,jobId}
        const result=record((await readLinkResult(jobId)).project)
        if(!idOf(result,'project'))throw Error('电脑没有返回新项目')
        remoteCreate.current=undefined
        desktop.storeProject(remoteDevice,result)
        setRemote({device:chosenDevice,project:result});setSurface('workspace');setDrawer(false);setOverlay(null);setCreating(false)
        return
      }
      const result=await rpc<Project>('create',{name,namespace,kind,...target,draft:draftProject})
      setProjects(old=>[result,...old]);openProject(result);setCreating(false)
      if(starterTool&&result.kind==='modpack'){setSurface('workspace');setOverlay({kind:starterTool})}
      setStarterTool(undefined)
    }catch(e){setError(message(e))}finally{setBusy(false);setConnectingRemote(false)}
  }
  const refreshProjects=async()=>{const result=await rpc<{projects:Project[]}>('query',{operation:'projects'});setProjects(result.projects);return result.projects}
  useEffect(()=>{if(drawer&&ready)void refreshProjects().catch(e=>setError(message(e)))},[drawer,ready])
  const clearImport=()=>{localStorage.removeItem(importKey);setTransfer(undefined);setImportOnline(false)}
  const watchImport=async(id:string)=>{
    const source=savedImport()?.linkTransferId
    const result=await waitJob(id,job=>{
      setTransferJob(job)
      const draft=savedImport();if(draft?.jobId===id&&job.status!=='running')rememberImport({...draft,jobId:undefined})
    })
    if(source){
      localStorage.setItem(receiptKey,JSON.stringify([...new Set([source,...pendingReceipts()])].slice(0,20)))
      void flushReceipts()
    }
    clearImport();openProject(result.project);await refreshProjects()
    const incomplete=(result.warnings as string[]|undefined)?.find(warning=>warning.includes('部分交接对话未恢复'))
    if(incomplete)setError(incomplete)
  }
  const restoreImport=async(list:Project[])=>{
    const draft=savedImport();if(!draft)return
    const published=list.find(item=>item.id===draft.ticket)
    if(published){clearImport();openProject(published);return}
    const pending=await rpc<any>('project',{operation:'import_preview',ticket:draft.ticket}).catch(()=>undefined)
    if(!pending){clearImport();return}
    setTransfer({...pending,name:draft.name??pending.name,linkTransferId:draft.linkTransferId});setImportOnline(Boolean(draft.online&&pending.remote&&!pending.remote.error))
    if(!draft.jobId)return
    const job=await rpc<any>('job',{operation:'status',jobId:draft.jobId}).catch(()=>undefined)
    if(!job){rememberImport({...draft,jobId:undefined});return}
    setBusy(true)
    try{await watchImport(draft.jobId)}catch(e){setError(message(e))}finally{setBusy(false);setTransferJob(undefined)}
  }
  const importProject=async(fromFolder=false)=>{setBusy(true);setError('');try{const result=await native<any>(fromFolder?'pickProjectFolder':'pickProject');if(result?.id){rememberImport({ticket:result.id});setTransfer(result);setImportOnline(false);setDrawer(false)}}catch(e){setError(message(e));setDrawer(true)}finally{setBusy(false)}}
  const receiveLink=(preview:LinkRecord)=>{
    if(savedImport()||typeof preview.id!=='string')throw new Error('请先完成当前的导入预览')
    const linkTransferId=typeof preview.linkTransferId==='string'?preview.linkTransferId:undefined
    rememberImport({ticket:preview.id,linkTransferId});setTransfer(preview);setImportOnline(false);setDrawer(false);setLinkPanel(false)
  }
  const discardImport=async()=>{if(busy)return;setBusy(true);try{await rpc('project',{operation:'import_discard',ticket:transfer.id});clearImport();setError('')}catch(e){setError(message(e))}finally{setBusy(false)}}
  const confirmImport=async()=>{
    setBusy(true);setError('')
    try{
      const existing=savedImport()?.jobId
      if(existing){await watchImport(existing);return}
      const draft:ImportDraft={ticket:transfer.id,name:transfer.name,online:importOnline,linkTransferId:transfer.linkTransferId}
      rememberImport(draft)
      const job=await rpc<any>('project',{operation:'import_start',ticket:draft.ticket,name:draft.name,online:draft.online})
      rememberImport({...draft,jobId:job.id});setTransferJob(job);await watchImport(job.id)
    }catch(e){setError(message(e))}finally{setBusy(false);setTransferJob(undefined)}
  }
  const newProject=()=>{setStarterTool(undefined);setName('');setNamespace('');setRemoteDevice('');setRemoteTarget(undefined);setModTarget(defaultMobileFabricVersion);setError('');setDrawer(false);setCreating(true)}
  const openGuide=()=>{setDrawer(false);setGuide(true)}
  const openSettingsShortcut=(shortcut:SettingsShortcut)=>{
    closeSettings()
    if(shortcut==='devices')setLinkPanel(true)
    else if(shortcut==='recycle')setRecycling(true)
    else openGuide()
  }
  const startFromGuide=(choice:Studio,tool?:StarterTool)=>{setGuide(false);newProject();setKind(choice);setStarterTool(tool)}
  const matchingProjects=projects.filter(value=>value.kind===kind&&value.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const visibleProjects=recentOnly?recent.flatMap(id=>matchingProjects.filter(value=>value.id===id)):matchingProjects
  const selectedDesktop=remote&&desktop.devices.find(device=>idOf(device,'device')===idOf(remote.device,'device'))
  const beginProjectTransfer=(request:ProjectTransferRequest)=>{setDrawer(false);setManaging(null);setProjectTransfer(request)}
  const sendProject=async(value:Project,deviceId?:string)=>{
    try {
      const roster=deviceId?desktop:await desktop.refreshRoster()
      const target=roster.devices.find(device=>device.online===true&&(!deviceId||idOf(device,'device')===deviceId))
      if(!target||!roster.me)throw Error('电脑暂未连通，请确认电脑在线')
      setError('')
      beginProjectTransfer({direction:'send',name:value.name,project:value,device:target,me:roster.me})
    }catch(reason){setError(message(reason))}
  }
  const receiveProject=(device:LinkRecord,value:LinkRecord)=>{if(desktop.me&&device.online===true)beginProjectTransfer({direction:'receive',name:string(value.name||value.title),project:value,device,me:desktop.me})}
  const remoteRows=desktop.devices.flatMap(device=>{
    const deviceId=idOf(device,'device')
    return (desktop.catalog[deviceId]?.entries??[]).filter(item=>(item.kind??'mod')===kind&&string(item.name||item.title).toLocaleLowerCase().includes(search.toLocaleLowerCase())&&
      (!recentOnly||remote&&idOf(remote.project,'project')===idOf(item,'project')&&idOf(remote.device,'device')===deviceId)).map(item=>({device,item,deviceId}))
  })
  return <div className="mobile-app"><Backdrop active={ready&&!drawer&&!account&&!overlay&&!remote&&!guide&&!projectTransfer}/>
    <AppUpdatePanel compact />
    {remote&&ready?<Suspense fallback={<div className="loading-row"><LoaderCircle size={20} className="spin"/></div>}><LinkWorkbench key={idOf(remote.device,'device')+':'+idOf(remote.project,'project')+':'+surface+':'+(notificationTarget?.opened??'')} notice={notificationTarget?.deviceId===idOf(remote.device,'device')&&notificationTarget.projectId===idOf(remote.project,'project')&&notificationTarget.surface===surface?notificationTarget:undefined} surface={surface} onSurface={setSurface} device={selectedDesktop??remote.device} project={remote.project} online={selectedDesktop?.online===true&&connectionFor(desktop.pairings,desktop.me,idOf(remote.device,'device'))?.status==='confirmed'} onProjects={()=>setDrawer(true)} onProjectChanged={next=>{setRemote({...remote,project:next});desktop.storeProject(idOf(remote.device,'device'),next)}}/></Suspense>:project&&ready?<Suspense fallback={<div className="loading-row"><LoaderCircle size={20} className="spin"/></div>}><StudioPanel key={project.id+surface} project={project} surface={surface} onSurface={value=>{setOverlay(null);setSurface(value)}} onProjects={()=>setDrawer(true)} onAccount={()=>{setSettingsStart('account');setAccount(true)}} preferences={preferences} toolLayout={toolLayout} workspaceMode={workspaceMode} accountRevision={accountRevision} referenceReceiver={referenceReceiver} onAction={kind=>setOverlay({kind})} onFile={(path,line,source)=>setOverlay(/\.bbmodel$/i.test(path)?{kind:'model',path}:{kind:'files',path,line,...source})} onModel={path=>setOverlay({kind:'model',path})}/></Suspense>:<><header className="chat-header"><button className="icon-button" aria-label="切换项目" onClick={()=>setDrawer(true)}><Menu size={21}/></button><span className="app-name">ModMind</span></header>{!ready?<div className="startup"><LoaderCircle size={22} className={connecting?'spin':''}/><p>{connecting?'正在准备工作台':error||env?.message||'本地环境尚未连接'}</p>{!connecting?<button className="secondary-button" onClick={()=>void connect()}>重新连接</button>:null}</div>:<div className="first-project"><img className="empty-logo" src={modmindLogo} alt="ModMind" width={56} height={56}/><h1>从一个想法开始</h1><button className="primary-button" onClick={newProject}><Plus size={18}/>新建项目</button><button className="text-button" disabled={busy} onClick={()=>void importProject()}>导入已有项目</button><button className="text-button" onClick={openGuide}>制作指南</button></div>}</>}
    <AnimatePresence>
    {projectTransfer?<Suspense key="project-transfer" fallback={null}><ProjectTransfer request={projectTransfer} close={()=>setProjectTransfer(undefined)} imported={value=>{setProjects(old=>old.some(item=>item.id===value.id)?old:[value,...old]);openProject(value)}}/></Suspense>:null}
    {drawer?<Sheet key="projects" title="项目" close={()=>setDrawer(false)} className="projects-sheet" side><div className="project-drawer"><div className="drawer-tools"><label className="drawer-search"><Search size={17}/><input aria-label="搜索项目" placeholder="搜索项目" value={search} onChange={e=>setSearch(e.target.value)}/></label><button className="icon-button" disabled={!ready||busy} aria-label="导入完整项目" onClick={()=>void importProject()}><Upload size={20}/></button><button className="icon-button" disabled={!ready} aria-label="新建项目" onClick={newProject}><Plus size={22}/></button></div><div className="kind-filter"><button aria-pressed={kind==='mod'} onClick={()=>setKind('mod')}>模组</button><button aria-pressed={kind==='modpack'} onClick={()=>setKind('modpack')}>整合包</button><button aria-pressed={kind==='server-plugin'} onClick={()=>setKind('server-plugin')}>插件</button><button aria-pressed={recentOnly} onClick={()=>setRecentOnly(value=>!value)}>最近</button></div><div className="project-list">{error?<p className="inline-error" role="alert">{error}</p>:null}{visibleProjects.map(p=><div className="project-list-row" key={p.id}><button className="project-row" aria-pressed={!remote&&project?.id===p.id} key={p.id} onClick={()=>openProject(p)}>{p.kind==='mod'?<Box size={19}/>:p.kind==='server-plugin'?<Plug size={19}/>:<Layers3 size={19}/>}<span>{p.name}</span>{!remote&&project?.id===p.id?<Check size={16}/>:<ChevronRight size={16}/>}</button><button className="icon-button" aria-label={"管理项目 "+p.name} onClick={()=>{setDrawer(false);setManaging(p)}}><MoreHorizontal size={19}/></button></div>)}{remoteRows.map(({device,item,deviceId})=>{const id=idOf(item,'project');return <div className="project-list-row" key={deviceId+':'+id}><button className="project-row remote-project-row" aria-pressed={idOf(remote?.project??{},'project')===id&&idOf(remote?.device??{},'device')===deviceId} onClick={()=>{setNotificationTarget(undefined);setRemote({device,project:item});setSurface('workspace');setDrawer(false);setOverlay(null);setError('')}}><Laptop size={18}/><span><span>{string(item.name||item.title)}</span><small>{string(device.name)||'电脑'}{device.online===true?'':' · 离线'}</small></span></button>{device.online===true?<button className="icon-button" aria-label={"将该项目转到手机 "+string(item.name||item.title)} onClick={()=>receiveProject(device,item)}><Download size={18}/></button>:null}</div>})}{desktop.syncError?<button className="text-button" onClick={()=>setLinkRefresh(value=>value+1)}>继续同步电脑项目</button>:null}{desktop.syncing&&!remoteRows.length?<p className="empty-small" role="status">正在同步电脑项目</p>:null}{!visibleProjects.length&&!remoteRows.length&&!desktop.syncing&&!desktop.syncError?<p className="empty-small">{search?'没有匹配项目':recentOnly?'没有最近打开的项目':'还没有'+(kind==='mod'?'模组':kind==='server-plugin'?'插件':'整合包')+'项目'}</p>:null}</div><footer className="drawer-footer"><button className="drawer-settings" disabled={busy} onClick={()=>void importProject(true)}><FolderOpen size={20}/><span>从授权文件夹复制</span><ChevronRight size={16}/></button>
      <button className="drawer-settings" onClick={()=>{setDrawer(false);setSettingsStart('root');setAccount(true)}}><Settings size={20}/><span>设置</span><ChevronRight size={16}/></button>
    </footer></div></Sheet>:null}
    {guide?<Sheet key="project-guide" title="制作指南" close={()=>setGuide(false)} className="context-sheet"><Suspense fallback={<div className="loading-row">正在打开</div>}><ProjectStarter open={startFromGuide}/></Suspense></Sheet>:null}
    {recycling?<Sheet key="project-recycle" title="项目回收站" close={()=>setRecycling(false)} className="context-sheet"><Suspense fallback={<div className="loading-row">正在读取</div>}><RecyclePanel onRestored={()=>{void refreshProjects().catch(e=>setError(message(e)))}}/></Suspense></Sheet>:null}
    {managing?<Sheet key="manage" title="项目管理" close={()=>{setManaging(null);setError('')}} className="context-sheet">{error?<p className="inline-error" role="alert">{error}</p>:null}<Suspense fallback={<div className="loading-row">正在读取</div>}><ProjectManager project={managing} transferTargets={onlineDevices.map(device=>({id:idOf(device,'device'),name:string(device.name)||'电脑'}))} onTransfer={deviceId=>void sendProject(managing,deviceId)} onOpenMigration={copy=>{setProjects(old=>old.some(item=>item.id===copy.id)?old:[copy,...old]);setManaging(null);openProject(copy);setSurface('workspace');setOverlay({kind:'tasks'})}} onForgetRecent={recent.includes(managing.id)?()=>forgetRecent(managing.id):undefined} onChanged={updated=>{setProjects(old=>old.map(p=>p.id===updated.id?updated:p));setManaging(updated);if(project?.id===updated.id)setProject(updated)}} onRemoved={()=>{forgetRecent(managing.id);setManaging(null);void refreshProjects().then(list=>{if(project?.id===managing.id){if(list[0])openProject(list[0],false);else{setProject(null);localStorage.removeItem('modmind.mobile.project')}}})}}/></Suspense></Sheet>:null}
    {linkPanel?<Suspense key="link-devices" fallback={<div className="loading-row">正在打开</div>}><LinkPanel project={project} close={refreshLink} onImport={()=>{setLinkPanel(false);void importProject()}} onReceive={receiveLink}/></Suspense>:null}
    {transfer?<Sheet key="transfer" title="导入项目" close={()=>void discardImport()}><div className="panel-scroll">
      <label className="field">项目名称<input aria-label="导入项目名称" value={transfer.name} disabled={busy} onChange={e=>setTransfer({...transfer,name:e.target.value})}/></label>
      <p>{transfer.kind==='mod'?'模组':transfer.kind==='server-plugin'?'服务端插件':'整合包'} · {transfer.minecraftVersion}</p>
      <p className="muted">{transfer.files} 个文件 · 展开约 {size(transfer.bytes)}，跳过 {transfer.skipped} 项缓存或生成文件</p>
      {transfer.link?.conversations>0?<p className="muted">包含 {transfer.link.conversations} 条对话</p>:null}
      {transfer.remote?.error?<p className="inline-error">{transfer.remote.error}</p>:transfer.remote?<label className="setting-row"><span>{transfer.remote.files?'联网获取 '+transfer.remote.files+' 个文件 · '+size(transfer.remote.bytes):'核对清单和内嵌覆盖文件'}</span><input type="checkbox" checked={importOnline} disabled={busy} onChange={e=>setImportOnline(e.target.checked)}/></label>:null}
      {transfer.warnings.filter((warning:string)=>!importOnline||!warning.startsWith('本次只导入本地文件')).map((warning:string,i:number)=><p className="inline-error" key={i}>{warning}</p>)}
      {error?<p className="inline-error" role="alert">{error}</p>:null}
      {transferJob?<div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><span>{transferJob.phase}</span><button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId:transferJob.id}).catch(e=>setError(message(e)))}>取消</button></div>:null}
      <button className="primary-button" disabled={busy||!transfer.name.trim()} onClick={()=>void confirmImport()}>{busy?'正在导入':'导入并打开'}</button>
    </div></Sheet>:null}
    {creating?<Sheet key="create" title="新建项目" close={()=>{if(!busy)setCreating(false)}} className="create-sheet"><form className="panel-scroll create-project" onSubmit={e=>void create(e)}>{(onlineDevices.length||remoteDevice)&&!starterTool?<label className="field">创建位置<select value={remoteDevice} disabled={busy} onChange={event=>{setRemoteDevice(event.target.value);setRemoteTarget(undefined);setError('')}}><option value="">本机</option>{onlineDevices.map(device=><option key={idOf(device,'device')} value={idOf(device,'device')}>{string(device.name)||'电脑'}</option>)}{remoteDevice&&!chosenDevice?<option value={remoteDevice} disabled>电脑已离线</option>:null}</select></label>:null}<div className="kind-filter"><button type="button" aria-pressed={kind==='mod'} onClick={()=>{setKind('mod');setStarterTool(undefined)}}><Box size={17}/>模组制作</button><button type="button" aria-pressed={kind==='modpack'} onClick={()=>setKind('modpack')}><Layers3 size={17}/>整合包制作</button><button type="button" aria-pressed={kind==='server-plugin'} onClick={()=>{setKind('server-plugin');setStarterTool(undefined)}}><Plug size={17}/>插件制作</button></div><label className="field">项目名称<input autoFocus aria-label="项目名称" value={name} required maxLength={100} onChange={e=>setName(e.target.value)}/></label><label className="field">项目标识<input aria-label="项目标识" value={namespace} autoCapitalize="none" autoCorrect="off" pattern="[a-z][a-z0-9_]{1,47}" maxLength={48} placeholder="例如 my_first_mod" required onChange={e=>setNamespace(e.target.value)}/></label>{remoteDevice?<RemoteProjectTarget key={remoteDevice+':'+kind} deviceId={remoteDevice} me={desktop.me} kind={kind} disabled={busy||!chosenDevice} onChange={setRemoteTarget}/>:kind!=='server-plugin'?<label className="field">Minecraft 版本<select aria-label="Minecraft 版本" value={selectedModTarget} onChange={event=>setModTarget(event.target.value)}>{mobileFabricVersions.map(version=><option key={version} value={version}>Fabric {version}</option>)}<option value={quiltOption}>Quilt {mobileQuiltVersion}</option><option value={forgeOption}>Forge {mobileJava17ModVersion}</option><option value={neoForgeOption}>NeoForge {mobileNeoForgeVersion}</option>{kind==='mod'?<optgroup label="Add-On">{mobileAddonTargets.map(target=><option key={target.loader+'/'+target.minecraftVersion} value={target.loader+'/'+target.minecraftVersion}>{target.label}</option>)}</optgroup>:null}</select></label>:<label className="field">插件目标<select value={pluginTarget} onChange={event=>setPluginTarget(event.target.value)}>{mobilePluginPlatforms.flatMap(platform=>(platform==='velocity'?[mobileVelocityVersion]:mobilePluginVersions.filter(version=>mobilePluginTarget(platform,version))).map(version=><option key={platform+'/'+version} value={platform+'/'+version}>{mobilePluginNames[platform]} {version}</option>))}</select></label>}{!remoteDevice?<label className="setting-row"><span>先聊天，稍后初始化工程</span><input type="checkbox" checked={draftProject} disabled={busy} onChange={e=>setDraftProject(e.target.checked)}/></label>:null}{error?<p className="inline-error" role="alert">{error}</p>:null}<button className="primary-button create-submit" disabled={busy||Boolean(remoteDevice&&(!chosenDevice||!validRemoteTarget))}>{busy?<LoaderCircle size={17} className="spin"/>:<Plus size={17}/>}{connectingRemote?'正在连接电脑':'创建项目'}</button></form></Sheet>:null}
    {account?<Sheet key="settings" title="设置" back={()=>Boolean(window.__modmindSettingsBack?.())} close={closeSettings} className="settings-sheet"><Suspense fallback={<div className="loading-row">正在读取账号</div>}><SettingsPanel close={closeSettings} surface={surface} initial={settingsStart} toolLayout={toolLayout} workspaceMode={workspaceMode} onWorkspaceMode={saveWorkspaceMode} onToolLayout={saveToolLayout} onSaved={applyPreferences} onOpenShortcut={openSettingsShortcut}/>{settingsConfirm.dialog}</Suspense></Sheet>:null}
    <ApprovalsPanel key="approvals" ready={ready} projects={projects}/>{overlay&&project?<Sheet key="context" title={overlay.kind==='extensions'?'功能管理':overlay.kind==='developer'?'扩展开发':overlay.kind==='sounds'?'声音工坊':overlay.kind==='iris'?'Iris 光影':overlay.kind==='skins'?'皮肤工坊':overlay.kind==='music'?'音乐制作':overlay.kind==='image-studio'?'图片工坊':overlay.kind==='mods'?'模组与下载':overlay.kind==='dependencies'?'开发依赖与联动':overlay.kind==='execution-tools'?'执行工具':overlay.kind==='files'?'项目文件':overlay.kind==='tasks'?(project.kind==='modpack'?'导出整合包':mobileAddonTarget(project.loader,project.minecraftVersion)?'Add-On 打包':'构建记录'):overlay.kind==='model'?overlay.path!.split('/').pop()!:overlay.kind==='data-packs'?'数据包':overlay.kind==='resource-packs'?'资源包':overlay.kind==='patchouli'?'Patchouli 指南书':overlay.kind==='ftb-quests'?'FTB 任务书':overlay.kind==='item-assets'?'物品资源':overlay.kind==='keybinds'?'玩家预设':overlay.kind==='buildings'?'建筑场景':overlay.kind==='item-catalog'?'原版物品':overlay.kind==='game-server'?(officialProjectServerCore(project)?'本地服务端':'服务端模组清单'):'项目知识'} close={closeOverlay} back={()=>Boolean(toolOverlay&&window.__modmindToolBack?.())} className="context-sheet"><Suspense fallback={<div className="loading-row">正在打开</div>}>{overlay.kind==='extensions'?<ExtensionStorePanel key={project.id} projectId={project.id} onDraft={value=>{if(!referenceReceiver.current?.(project.id+':'+surface,value))return false;setOverlay(null);return true}}/>:overlay.kind==='sounds'?<SoundStudio key={project.id} project={project}/>:overlay.kind==='developer'?<DeveloperStudio key={project.id} projectId={project.id} onDraft={value=>{if(!referenceReceiver.current?.(project.id+':'+surface,value))return false;setOverlay(null);return true}}/>:overlay.kind==='iris'?<IrisStudio key={project.id} projectId={project.id} surface={surface} onDraft={value=>{if(!referenceReceiver.current?.(project.id+':'+surface,value))return false;setOverlay(null);return true}}/>:overlay.kind==='skins'?<SkinStudio key={project.id} projectId={project.id}/>:overlay.kind==='music'?<MusicStudio key={project.id} projectId={project.id}/>:overlay.kind==='image-studio'?<ImageStudio key={project.id} projectId={project.id} readOnly={surface==='inspiration'}/>:overlay.kind==='mods'?<ModLibrary projectId={project.id} readOnly={surface==='inspiration'}/>:overlay.kind==='dependencies'?<DependenciesPanel projectId={project.id} readOnly={surface==='inspiration'}/>:overlay.kind==='execution-tools'?<ExecutionTools projectId={project.id} readOnly={surface==='inspiration'}/>:overlay.kind==='model'?<ModelInspector key={project.id+overlay.path} projectId={project.id} path={overlay.path!} readOnly={surface==='inspiration'} onSource={()=>setOverlay({kind:'files',path:overlay.path})}/>:overlay.kind==='notes'?<Knowledge key={project.id} projectId={project.id} readOnly={surface==='inspiration'} onFile={path=>setOverlay({kind:'files',path})} onTasks={()=>setOverlay({kind:'tasks'})}/>:overlay.kind==='item-catalog'?<ItemCatalog key={project.id} project={project}/>:overlay.kind==='item-assets'?<ItemAssets key={project.id} projectId={project.id} readOnly={surface==='inspiration'} onFile={path=>setOverlay({kind:'files',path})}/>:overlay.kind==='keybinds'?<KeybindPreset key={project.id} projectId={project.id} readOnly={surface==='inspiration'} onFile={path=>setOverlay({kind:'files',path})}/>:overlay.kind==='buildings'?<BuildingScenes key={project.id} project={project} readOnly={surface==='inspiration'}/>:overlay.kind==='game-server'?<GameServer key={project.id} project={project}/>:overlay.kind==='resource-packs'?<ResourcePacks key={project.id} project={project} readOnly={surface==='inspiration'} onFile={path=>setOverlay({kind:'files',path})}/>:overlay.kind==='ftb-quests'?<FtbChapters key={project.id} projectId={project.id} readOnly={surface==='inspiration'} canCreate={surface==='workspace'&&project.minecraftVersion==='1.21.1'} onFile={path=>setOverlay({kind:'files',path})}/>:overlay.kind==='patchouli'?<PatchouliBooks key={project.id} projectId={project.id} readOnly={surface==='inspiration'}/>:overlay.kind==='data-packs'?<DataPacks project={project} readOnly={surface==='inspiration'} onFile={path=>setOverlay({kind:'files',path})}/>:<ProjectTools key={project.id+overlay.kind+(overlay.path||'')} project={project} defaultOffline={preferences.offlineBuild} initialScreen={overlay.kind} initialPath={overlay.path} initialLine={overlay.line} initialSource={{entry:overlay.entry,revision:overlay.revision}} readOnly={surface==='inspiration'} onReference={reference=>{if(!referenceReceiver.current?.(project.id+':'+surface,reference))return false;setOverlay(null);return true}} onOpenModel={path=>setOverlay({kind:'model',path})}/>}</Suspense></Sheet>:null}
  </AnimatePresence></div>
}
