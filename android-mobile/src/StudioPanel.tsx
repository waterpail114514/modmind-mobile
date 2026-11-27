import { mobileAddonTarget } from '../shared/addonTargets'
import {AnimatePresence,motion} from 'motion/react'
import {useMobileMotion,mobileEase} from './motion'
import { lazy,Suspense,useEffect, useLayoutEffect, useRef, useState, useMemo, type MutableRefObject } from 'react'
import { ArrowDown, ArrowUp, BookOpen, Boxes, Check, ChevronDown, Ellipsis, FolderOpen, Music2, Shirt, Sun, AudioLines, Gamepad2, Keyboard, Library, ListChecks, Pin, Plus, Images, Package, SlidersHorizontal, Square, SquarePen, StickyNote, Trash2, X } from 'lucide-react'
import { rpc } from './bridge'
import {useConfirmDialog,usePromptDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type { ConversationSummary } from '../../src/shared/types'
import type { Project, TextReference } from './types'
import Sheet from './Sheet'
import ChatHeader from './ChatHeader'
import { quotaModelMetadata } from '../../src/shared/quotaModels'
import MobileTurn from './MobileTurn'
import {mobileTimeline} from './mobileTimeline'
import {conversationPageSize,conversationWindowLimit,emptyConversationWindow,joinConversationWindows,type ConversationWindow} from '../shared/conversationWindow'
import type {MobilePreferences} from '../shared/settings'
import { officialProjectServerCore } from '../shared/gameServer'
import {isPrimaryTool,projectToolEntries,type ProjectToolId,type ToolLayoutEntry,type WorkspaceMode} from './toolLayout'
import ChatEmpty from './ChatEmpty'
import HistoryCopy from './HistoryCopy'
import {allTurnCapabilities,turnCapabilityOptions,type TurnCapability} from '../shared/turnCapabilities'
import {INSPIRATION_FEATURES,readInspirationFeatures} from '../../src/shared/inspirationFeatures'
import type {MobileAttachment} from '../shared/attachments'
const AttachmentPicker=lazy(()=>import('./AttachmentPicker'))
const actionIcons={'image-studio':Images,mods:Package,dependencies:Boxes,'execution-tools':SlidersHorizontal,files:FolderOpen,tasks:ListChecks,'game-server':Gamepad2,notes:StickyNote,'resource-packs':Images,'data-packs':Package,'item-catalog':Library,'item-assets':Package,patchouli:BookOpen,'ftb-quests':ListChecks,keybinds:Keyboard,buildings:Boxes,music:Music2,skins:Shirt,iris:Sun,sounds:AudioLines,developer:SlidersHorizontal,extensions:Package}
const referenceKey=(value:TextReference)=>JSON.stringify([value.path,value.segment,value.from,value.to])
const message=(e:unknown)=>e instanceof Error?e.message:String(e)
type Surface='workspace'|'inspiration'
type MobileConversation = ConversationSummary & { titlePending?: boolean }
type Props={preferences:MobilePreferences;project:Project;surface:Surface;onSurface(value:Surface):void;onProjects():void;onAccount():void;toolLayout:ToolLayoutEntry[];workspaceMode:WorkspaceMode;onAction(kind:ProjectToolId):void;onFile(path:string,line?:number,source?:{entry?:string;revision?:string}):void;onModel(path:string):void;accountRevision:number;referenceReceiver:MutableRefObject<((scope:string,reference:TextReference|string)=>boolean)|null>}
const toolLabel=(event:any)=>{
  const tool=event.payload?.mobileTool,operation=tool?.operation||''
  if(!tool){const text=event.payload?.content||'';return /mobile_write/.test(text)?'更新项目':/mobile_task/.test(text)?'构建项目':'读取项目'}
  return ({read:'读取文件',files:'查看项目',project:'查看项目',save:'保存文件',build:'构建模组',export:'导出整合包',image_draft:'准备图片',model_create:'制作模型',model_preview:'查看模型',note_save:'保存知识',notes:'读取知识',image:'查看图片',images:'读取图片',tasks:'检查构建',check:'检查项目',test:'运行项目测试',archive:'归档项目',snapshot:'创建恢复点',restore_snapshot:'恢复文件'} as Record<string,string>)[operation]||'处理项目'
}
export default function StudioPanel({preferences,project,surface,onSurface,onProjects,onAccount,onAction,onFile,onModel,accountRevision,referenceReceiver,toolLayout,workspaceMode}:Props){
  const javaProject=['fabric','quilt','forge','neoforge'].includes(project.loader)
  const localServer=Boolean(officialProjectServerCore(project))
  const availableTools=toolLayout.filter(({id})=>{
    if(id==='mods')return project.kind==='modpack'&&javaProject
    if(id==='dependencies')return project.kind==='mod'&&javaProject||project.kind==='server-plugin'
    if(id==='music'||id==='skins'||id==='iris'||id==='sounds'||id==='developer'||id==='extensions')return surface==='workspace'
    if(id==='tasks')return surface==='workspace'
    if(id==='game-server')return surface==='workspace'&&(localServer&&project.loader==='vanilla'||javaProject&&(localServer||project.kind==='modpack'))
    if(id==='resource-packs'||id==='data-packs'||id==='item-catalog')return javaProject
    if(id==='item-assets')return surface==='workspace'&&javaProject&&project.kind==='mod'
    if(id==='buildings')return javaProject||project.loader==='vanilla'
    if(id==='patchouli'||id==='ftb-quests'||id==='keybinds')return javaProject&&project.kind==='modpack'
    return true
  })
  const inMain=(tool:ToolLayoutEntry)=>tool.group==='main'&&(workspaceMode==='advanced'||isPrimaryTool(tool.id))
  const mainTools=availableTools.filter(tool=>!tool.hidden&&inMain(tool))
  const moreTools=availableTools.filter(tool=>!tool.hidden&&!inMain(tool))
  const renderAction=({id}:ToolLayoutEntry)=>{
    const Icon=actionIcons[id]
    const label=id==='tasks'?(project.kind==='modpack'?'导出整合包':mobileAddonTarget(project.loader,project.minecraftVersion)?'Add-On 打包':'构建记录')
      :id==='game-server'&&!localServer?'服务端模组清单'
      :projectToolEntries.find(([key])=>key===id)![1]
    return <button key={id} onClick={()=>{setActions(false);onAction(id)}}><Icon size={21}/><span>{label}</span></button>
  }
  const confirm=useConfirmDialog(), reviewConfirm=useConfirmDialog(), renameDialog=usePromptDialog(),[totalConversations,setTotalConversations]=useState(0)
  const [conversations,setConversations]=useState<MobileConversation[]>([]),[selected,setSelected]=useState(''),[running,setRunning]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[next,setNext]=useState<number|null>(null)
  const [liveWindow,setLiveWindow]=useState(emptyConversationWindow),[pastWindow,setPastWindow]=useState<ConversationWindow>(),[paging,setPaging]=useState(false)
  const displayed=pastWindow??liveWindow,events=displayed.events
  const [history,setHistory]=useState(false),[actions,setActions]=useState(false),[search,setSearch]=useState(''),[account,setAccount]=useState<any>(),[more,setMore]=useState(false),[loading,setLoading]=useState(true)
  const [showArchived,setShowArchived]=useState(false),[historyMenu,setHistoryMenu]=useState('')
  const [showCapabilities,setShowCapabilities]=useState(false)
  const [capabilities,setCapabilities]=useState<TurnCapability[]>(allTurnCapabilities)
  const [hiddenTurns,setHiddenTurns]=useState<string[]>([])
  const [showAnalysis,setShowAnalysis]=useState(false)
  const [showEngine,setShowEngine]=useState(false),[externalAgents,setExternalAgents]=useState<any[]>([])
  const [engine,setEngine]=useState(()=>localStorage.getItem('modmind.mobile.engine.'+project.id+':'+surface)??'codex-native')
  useEffect(()=>{localStorage.setItem('modmind.mobile.engine.'+project.id+':'+surface,engine)},[project.id,surface,engine])
  useEffect(()=>{if(showEngine)void rpc('agents',{operation:'list'}).then(value=>setExternalAgents(value.agents)).catch(e=>setError(e.message))},[showEngine])
  const [features,setFeatures]=useState(()=>readInspirationFeatures(localStorage.getItem('modmind.mobile.analysis.'+project.id)))
  useEffect(()=>{try{localStorage.setItem('modmind.mobile.analysis.'+project.id,JSON.stringify(features))}catch{}},[project.id,features])
  const restrictCapabilities=surface==='workspace'&&capabilities.length!==allTurnCapabilities.length
  const visibleConversations = conversations.filter(conversation => Boolean(conversation.archived) === showArchived && conversation.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const selectedArchived = conversations.some(conversation => conversation.id === selected && conversation.archived)
  const draftKey=project.id+':'+surface
  const [text,setText]=useState(()=>{try{return JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').find((v:any)=>v.key===draftKey)?.text||''}catch{return ''}})
  const [references,setReferences]=useState<TextReference[]>(()=>{
    try{return JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').find((v:any)=>v.key===draftKey)?.references?.slice(0,3)||[]}catch{return []}
  })
  const [pickingAttachment,setPickingAttachment]=useState(false)
  const [attachments,setAttachments]=useState<MobileAttachment[]>(()=>{try{return JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').find((value:any)=>value.key===draftKey)?.attachments?.slice(0,3)??[]}catch{return []}})
  useEffect(()=>{
    referenceReceiver.current=(scope,reference)=>{
      if (scope!==draftKey||busy) return false
      if(typeof reference==='string'){
        const combined=[text,reference].filter(Boolean).join('\n\n')
        if(combined.length>20000)return false
        setText(combined)
        return true
      }
      const next=references.filter(item=>referenceKey(item)!==referenceKey(reference))
      if(next.length>=3||next.reduce((sum,item)=>sum+item.bytes,reference.bytes)>48*1024)return false
      setReferences([...next,reference])
      return true
    }
    return()=>{referenceReceiver.current=null}
  },[draftKey,references,text,busy,referenceReceiver])
  const scroll=useRef<HTMLDivElement>(null),sticky=useRef(true),input=useRef<HTMLTextAreaElement>(null),owner=useRef(0),selection=useRef(selected),initial=useRef(true)
  const pageRequest=useRef(0),wake=useRef<()=>void>(()=>{})
  const anchor=useRef<{id?:string;top:number}|undefined>(undefined)
  const windows=useRef({liveWindow,pastWindow})
  windows.current={liveWindow,pastWindow}
  const captureAnchor=()=>{
    const el=scroll.current,top=el?.getBoundingClientRect().top??0
    const first=Array.from(el?.querySelectorAll<HTMLElement>('[data-turn-id]')??[]).find(turn=>turn.getBoundingClientRect().bottom>top)
    anchor.current={id:first?.dataset.turnId,top:first?.getBoundingClientRect().top??top}
  }
  selection.current=selected
  const refreshList=async()=>{const r=await rpc<{conversations:MobileConversation[];total:number}>('ai',{operation:'list',projectId:project.id,surface,includeArchived:true});setConversations(r.conversations);setTotalConversations(r.total);return r.conversations}
  useEffect(()=>{
    if (!history) return
    let active = true, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const result = await rpc<{conversations:MobileConversation[];total:number}>('ai',{operation:'list',projectId:project.id,surface,includeArchived:true})
        if (active) { setConversations(result.conversations); setTotalConversations(result.total) }
      } catch { /* Keep the current history visible during a transient read failure. */ }
      if (active) timer = setTimeout(poll, 2000)
    }
    timer = setTimeout(poll, 750)
    return () => { active = false; clearTimeout(timer) }
  },[history,project.id,surface])
  useEffect(()=>{let active=true;void rpc('account',{operation:'status',scope:surface}).then(value=>{if(active)setAccount(value)}).catch(()=>{});return()=>{active=false}},[accountRevision])
  useEffect(()=>{const mark=++owner.current;setLoading(true);void refreshList().then(list=>{if(mark!==owner.current)return;let stored='';try{stored=JSON.parse(localStorage.getItem('modmind.mobile.active')||'[]').find((v:any)=>v.key===draftKey)?.id||''}catch{};if(initial.current)setSelected(list.some((c:any)=>c.id===stored)?stored:'');initial.current=false;setLoading(false)}).catch(e=>{setError(message(e));setLoading(false)});return()=>{owner.current++}},[draftKey])
  useEffect(()=>{try{const old=JSON.parse(localStorage.getItem('modmind.mobile.active')||'[]').filter((v:any)=>v.key!==draftKey);if(!loading)localStorage.setItem('modmind.mobile.active',JSON.stringify([{key:draftKey,id:selected},...old].slice(0,16)))}catch{}},[selected,draftKey,loading])
  useEffect(()=>{try{const saved=JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]'),source=saved.find((v:any)=>v.key===draftKey),old=saved.filter((v:any)=>v.key!==draftKey&&v.at>Date.now()-7*86400000);localStorage.setItem('modmind.mobile.messages',JSON.stringify((text||references.length||attachments.length?[{...source,key:draftKey,text,references,attachments,at:Date.now()},...old]:old).slice(0,8)))}catch{}},[draftKey,text,references,attachments])
  useEffect(()=>{const el=input.current;if(el){el.style.height='0px';el.style.height=Math.max(48,Math.min(el.scrollHeight,150))+'px'}},[text])
  useLayoutEffect(()=>{
    ++pageRequest.current;anchor.current=undefined;sticky.current=true;setLiveWindow(emptyConversationWindow);setPastWindow(undefined);setPaging(false);setMore(false);setNext(null);setRunning(false)
    if(!selected)return
    let active=true,fetching=false,pendingWake=false,cursor:number|undefined,timer:ReturnType<typeof setTimeout>
    const poll=async()=>{
      if(!active||fetching)return
      fetching=true
      try{
        const r=await rpc<ConversationWindow & {running:boolean;nextSequence:number|null;hiddenTurns:string[]}>('ai',{operation:'read',projectId:project.id,conversationId:selected,...(cursor===undefined?{tail:true}:{afterSequence:cursor})})
        if(!active)return
        if(cursor===undefined||r.windowEnd>cursor){
          const previous=windows.current
          if(!sticky.current&&!previous.pastWindow&&previous.liveWindow.windowEnd&&r.windowEnd-previous.liveWindow.windowStart>=conversationWindowLimit){
            captureAnchor();setPastWindow(previous.liveWindow)
          }
          setLiveWindow(old=>joinConversationWindows(old,r,'newest'))
        }
        cursor=r.windowEnd
        setRunning(r.running);setNext(r.nextSequence);setHiddenTurns(r.hiddenTurns??[])
        timer=setTimeout(poll,r.nextSequence!==null?60:r.running?450:4000)
      }catch(e){if(active){setError(message(e));timer=setTimeout(poll,4000)}}finally{
        fetching=false
        if(active&&pendingWake){pendingWake=false;wake.current()}
      }
    }
    wake.current=()=>{if(fetching){pendingWake=true;return}clearTimeout(timer);void poll()}
    void poll()
    return()=>{active=false;++pageRequest.current;wake.current=()=>{};clearTimeout(timer)}
  },[selected,project.id])
  useLayoutEffect(()=>{
    const el=scroll.current,position=anchor.current
    anchor.current=undefined
    if(!el)return
    if(position){
      const retained=Array.from(el.querySelectorAll<HTMLElement>('[data-turn-id]')).find(turn=>turn.dataset.turnId===position.id)
      if(retained)el.scrollTop+=retained.getBoundingClientRect().top-position.top
      else el.scrollTop=0
    }else if(sticky.current&&!pastWindow)el.scrollTop=el.scrollHeight
  },[displayed,pastWindow,running])
  useEffect(()=>{if(!sticky.current&&liveWindow.events.length)setMore(true)},[liveWindow])
  const jumpLatest=()=>{
    ++pageRequest.current;anchor.current=undefined;sticky.current=true;setPaging(false);setPastWindow(undefined);setMore(false)
    if(scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight
  }
  const pageHistory=async(direction:'oldest'|'newest')=>{
    if(!selected||paging)return
    const request=++pageRequest.current,conversationId=selected
    setPaging(true);setError('')
    try{
      const beforeSequence=direction==='oldest'?displayed.windowStart:Math.min(liveWindow.windowEnd,displayed.windowEnd+conversationPageSize)+1
      const page=await rpc<ConversationWindow>('ai',{operation:'read',projectId:project.id,conversationId,beforeSequence})
      if(request!==pageRequest.current||selection.current!==conversationId)return
      captureAnchor()
      sticky.current=false
      setPastWindow(joinConversationWindows(displayed,page,direction))
    }catch(e){if(request===pageRequest.current)setError(message(e))}finally{if(request===pageRequest.current)setPaging(false)}
  }
  const send=async()=>{
    if(!text.trim()||busy||running||selectedArchived)return
    const content=text;const handoffId=JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').find((value:any)=>value.key===draftKey)?.handoffId;setBusy(true);setError('')
    try{
      let confirmUnknownImages=false
      if(attachments.some(value=>value.kind==='image')){
        const vision=await rpc<{status:string;model:string}>('account',{operation:'vision',scope:surface})
        if(vision.status==='unsupported')throw Error('当前模型标注不支持图片输入，请先更换模型')
        if(vision.status==='unknown'){
          if(!await confirm.confirm({title:'向当前模型发送参考图？',message:vision.model+' 的目录尚未标注图片输入能力。发送会使用当前模型额度；失败后可重新选择模型。',confirmLabel:'发送参考图'}))return
          confirmUnknownImages=true
        }
      }
      const conversation=selected?{id:selected}:await rpc<any>('ai',{operation:'create',projectId:project.id,surface})
      setSelected(conversation.id)
      await rpc('ai',{operation:'send',projectId:project.id,conversationId:conversation.id,content,engine,...(handoffId?{handoffId}:{}),attachments:attachments.map(({path,kind,revision})=>({path,kind,revision})),confirmUnknownImages,references:references.map(({path,revision,segment,from,to})=>({path,revision,segment,from,to})),...(restrictCapabilities?{capabilities}:{}),...(surface==='inspiration'?{features}:{})})
      jumpLatest();setText('');setReferences([]);setAttachments([]);setSelected(conversation.id);setRunning(true);wake.current();await refreshList()
    }catch(e){setError(message(e))}finally{setBusy(false)}
  }
  const reviewInterrupted=async(turnId:string)=>{
    if (!selected||running||busy||selectedArchived) return
    const conversationId=selected
    if(!await reviewConfirm.confirm({title:'核对中断前的工作？',message:'AI 会读取当前项目并列出已完成和待办事项。此操作会调用所选模型，项目文件和草稿会保留。',confirmLabel:'开始只读核对',actionIcon:'continue'})||selection.current!==conversationId)return
    setBusy(true);setError('')
    try {
      await rpc('ai',{operation:'review_interrupted',projectId:project.id,conversationId,turnId,engine})
      if(selection.current===conversationId){jumpLatest();setRunning(true);wake.current()}
    } catch(e) {setError(message(e))} finally {setBusy(false)}
  }
  const forkConversation=async(turnId:string)=>{
    const conversationId=selected
    const generation=events.find(event=>event.turnId===turnId)?.generation
    if(!conversationId||busy||running||generation===undefined)return
    setBusy(true);setError('')
    try {
      const branch=await rpc<{id:string}>('ai',{operation:'fork',projectId:project.id,conversationId,turnId,generation})
      if(selection.current===conversationId)setSelected(branch.id)
      await refreshList()
    } catch(reason) {setError(message(reason))}
    finally {setBusy(false)}
  }
  const changeConversation = async (conversation: ConversationSummary, operation: 'rename'|'pin'|'archive') => {
    const title = operation === 'rename' ? await renameDialog.prompt({
      title: '重命名对话', inputLabel: '对话名称', value: conversation.title, confirmLabel: '保存名称'
    }) : null
    if (operation === 'rename' && title === null) return
    const change = operation === 'rename' ? { title } : operation === 'pin' ? { pinned: !conversation.pinned } : { archived: !conversation.archived }
    setBusy(true); setError('')
    try {
      await rpc('ai', { operation, projectId: project.id, conversationId: conversation.id, ...change })
      setHistoryMenu('')
      await refreshList()
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const changeTitle = async (conversation: MobileConversation) => {
    const cancel = conversation.titlePending
    if (!cancel && !await confirm.confirm({
      title: conversation.titleSource === 'ai' ? '重新生成标题？' : '生成会话标题？',
      message: '会向当前工作台选择的模型发送首轮问答摘要请求，可能消耗模型额度。', confirmLabel: '生成标题'
    })) return
    setError('')
    if (!cancel) setConversations(previous => previous.map(item => item.id === conversation.id ? { ...item, titlePending: true } : item))
    try {
      await rpc('ai', { operation: cancel ? 'title_cancel' : 'title_generate', projectId: project.id, conversationId: conversation.id, ...(!cancel ? { confirmed: true } : {}) })
    } catch (reason) { setError(message(reason)) }
    finally { await refreshList().catch(() => undefined) }
  }
  const removeConversation=async(c:ConversationSummary)=>{
    if(!await confirm.confirm({title:'删除「'+c.title+'」？',message:'此对话的消息和运行记录将永久删除，项目文件保留。',confirmLabel:'删除对话',tone:'danger'}))return
    setBusy(true);setError('')
    try{await rpc('ai',{operation:'delete',projectId:project.id,conversationId:c.id,confirmed:true});if(selection.current===c.id)setSelected('');await refreshList()}catch(e){setError(message(e))}finally{setBusy(false)}
  }
  const liveRunning=running&&!pastWindow
  const continueWorkflow=(content:string)=>{
    setText((previous:string)=>previous.trim()?previous+'\n\n'+content:content)
    input.current?.focus()
  }
  const handoffWorkflow=async(content:string,handoffId:string)=>{
    const key=project.id+':workspace'
    const drafts=JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]') as any[]
    const previous=drafts.find(draft=>draft.key===key)
    const receipts=JSON.parse(localStorage.getItem('modmind.mobile.handoff-receipts')||'[]') as string[]
    if(!receipts.includes(handoffId)&&previous?.handoffId!==handoffId){
      if(previous?.text?.trim()&&!await confirm.confirm({title:'将提示词追加到工作台草稿？',message:'工作台已有尚未发送的内容，确认后在末尾追加本次提示词。',confirmLabel:'追加并打开'}))return
      const text=previous?.text?.trim()?previous.text+'\n\n'+content:content
      if(text.length>20000)throw Error('合并后的草稿超过 20000 字符，请先整理工作台草稿')
      localStorage.setItem('modmind.mobile.messages',JSON.stringify([{key,text,references:previous?.references??[],handoffId,source:{conversationId:selected,projectId:project.id},at:Date.now()},...drafts.filter(draft=>draft.key!==key)].slice(0,8)))
      localStorage.setItem('modmind.mobile.handoff-receipts',JSON.stringify([handoffId,...receipts].slice(0,100)))
    }
    onSurface('workspace')
  }
  const pickAttachment=(value:MobileAttachment)=>{
    setAttachments(previous=>{const rest=previous.filter(item=>item.path!==value.path);if(rest.length>=3){setError('每轮最多附入 3 件参考附件');return previous}return [...rest,value]})
  }
  const timeline=useMemo(()=>mobileTimeline(events,liveRunning),[events,liveRunning])
  const turns=useMemo(()=>{
    const grouped=new Map<string,{id:string;items:typeof timeline;events:any[]}>()
    for(const item of timeline){
      if(!item.turnId)continue
      const turn=grouped.get(item.turnId)
      if(turn)turn.items.push(item)
      else grouped.set(item.turnId,{id:item.turnId,items:[item],events:[]})
    }
    for(const event of events)grouped.get(event.turnId)?.events.push(event)
    return [...grouped.values()]
  },[timeline,events])
  const markHistory=async(turnId:string,hidden:boolean)=>{if(!selected||running||busy)return;const generation=events.find(event=>event.turnId===turnId)?.generation;setBusy(true);setError('');try{const result=await rpc('ai',{operation:'history_entry',projectId:project.id,conversationId:selected,turnId,generation,hidden});setHiddenTurns(result.hiddenTurns)}catch(e){setError(message(e))}finally{setBusy(false)}}
  const reset=()=>{initial.current=false;setSelected('');jumpLatest();setError('');setHistory(false);setText('');setReferences([]);setAttachments([])}
  const {reduce,keyboard}=useMobileMotion()
  return <motion.section className="chat-shell" initial={{opacity:keyboard?1:.6,transform:reduce||keyboard?'none':'translateY(4px)'}} animate={{opacity:1,transform:'none'}} transition={{duration:keyboard?0:.15,ease:mobileEase}}>
    <ChatHeader name={project.name} detail={/^\d+(?:\.\d+){1,2}$/.test(project.minecraftVersion)?project.minecraftVersion:undefined} surface={surface} onSurface={onSurface} onProjects={onProjects} onHistory={()=>{setHistory(true);void refreshList().catch(e=>setError(message(e)))}} onNew={reset}/>
    <div className="conversation" ref={scroll} onScroll={()=>{const el=scroll.current!;sticky.current=!pastWindow&&el.scrollHeight-el.scrollTop-el.clientHeight<90;if(sticky.current)setMore(false)}}>
      {displayed.windowStart>1?<button className="text-button conversation-page" disabled={paging} onClick={()=>void pageHistory('oldest')}>读取更早的记录</button>:null}
      {!turns.length?<ChatEmpty surface={surface}/>:turns.map(({id,items,events},index)=>{
        const latest=index===turns.length-1
        if(hiddenTurns.includes(id))return <div className="history-collapsed" key={id}><button className="text-button" disabled={busy||running} onClick={()=>void markHistory(id,false)}>展开已收起的这一轮</button></div>
        return <MobileTurn onHide={!running&&!busy?()=>void markHistory(id,true):undefined} key={id} items={items} events={events} project={project} readOnly={surface==='inspiration'} running={liveRunning&&latest} onReview={!pastWindow&&latest&&next===null&&!selectedArchived?()=>void reviewInterrupted(id):undefined} reviewDisabled={busy||running} onFork={selected&&!busy&&!running?()=>void forkConversation(id):undefined} onFile={onFile} onModel={onModel} onAction={onAction} expandReasoning={preferences.reasoningExpanded} workflow={selected?{conversationId:selected,latest:latest&&!pastWindow,onContinue:continueWorkflow,onHandoff:handoffWorkflow}:undefined} onRetry={value=>{setText(value);setReferences(events.find(event=>event.kind==='user')?.payload?.references||[]);setAttachments(events.find(event=>event.kind==='user')?.payload?.attachments||[]);input.current?.focus()}}/>
      })}
      {pastWindow&&displayed.windowEnd<liveWindow.windowEnd?<button className="text-button conversation-page" disabled={paging} onClick={()=>void pageHistory('newest')}>读取较新的记录</button>:null}
      {paging||!pastWindow&&next!==null?<div className="loading-row" role="status">正在载入记录</div>:null}
      {liveRunning?<div className="working-status" role="status"><span className="activity-dot"/><span>{(events.at(-1)?.payload as {kind?:string}|undefined)?.kind==='tool'?toolLabel(events.at(-1)):'正在思考'}</span></div>:null}
    </div>
    {more||pastWindow?<button className="jump-latest icon-button" aria-label="回到最新消息" onClick={jumpLatest}><ArrowDown size={18}/></button>:null}
    {error?<div className="composer-error" role="alert"><span>{error}</span><button className="icon-button" aria-label="关闭错误" onClick={()=>setError('')}><X size={16}/></button></div>:null}
    {selectedArchived?<p className="composer-error">此对话已归档，可在对话历史中恢复。</p>:null}
    <form className="composer" onSubmit={e=>{e.preventDefault();void send()}}>{references.length?<div className="composer-references" aria-label="文字引用">{references.map(reference=><div className="composer-reference" key={referenceKey(reference)}>
      <details><summary title={reference.path}>{reference.path.split('/').at(-1)}{reference.segment!==undefined?' · 第 '+(reference.segment+1)+' 段':''}{reference.firstLine?' · '+reference.firstLine+'–'+reference.lastLine+' 行':''}</summary><pre>{reference.path}{'\n\n'}{reference.preview}</pre></details>
      <button type="button" className="icon-button" disabled={busy} aria-label={'移除引用 '+reference.path} onClick={()=>setReferences(old=>old.filter(value=>referenceKey(value)!==referenceKey(reference)))}><X size={16}/></button>
    </div>)}</div>:null}{attachments.length?<div className="composer-references" aria-label="参考附件">{attachments.map(value=><div className="composer-reference" key={value.path}><details><summary>{value.path.split('/').at(-1)}</summary><pre>{value.preview}</pre></details><button type="button" className="icon-button" disabled={busy} aria-label={'移除附件 '+value.path} onClick={()=>setAttachments(previous=>previous.filter(item=>item.path!==value.path))}><X size={16}/></button></div>)}</div>:null}<textarea ref={input} rows={1} readOnly={busy} aria-label="AI 消息" value={text} maxLength={20000} placeholder={surface==='inspiration'?'聊聊你的想法':'描述你想制作的内容'} onChange={e=>setText(e.target.value)}/><div className="composer-bottom"><button type="button" className="icon-button" aria-label="添加项目内容" onClick={()=>setActions(true)}><Plus size={22}/></button>{surface==='workspace'?<button type="button" className="icon-button turn-capabilities-button" data-restricted={restrictCapabilities} aria-label="本轮制作能力" aria-expanded={showCapabilities} onClick={()=>setShowCapabilities(true)}><SlidersHorizontal size={19}/></button>:null}{surface==="inspiration"?<button type="button" className="icon-button" aria-label="分析功能" aria-expanded={showAnalysis} onClick={()=>setShowAnalysis(true)}><SlidersHorizontal size={19}/></button>:null}<button type="button" className="model-choice" aria-label="选择 AI 模型" onClick={onAccount}><span>{account?.connected?(account.preferences.model?quotaModelMetadata(account.preferences.model).name:'选择模型'):'登录账号'}</span><ChevronDown size={12}/></button>{running?<button type="button" className="send-button" aria-label="停止 AI" onClick={()=>{void rpc('ai',{operation:'cancel',projectId:project.id,conversationId:selected}).catch(e=>setError(message(e)))}}><Square size={17} fill="currentColor"/></button>:<button className="send-button" aria-label="发送消息" disabled={busy||!text.trim()||loading||selectedArchived}><ArrowUp size={22}/></button>}</div></form>
    {reviewConfirm.dialog}
    {!history?confirm.dialog:null}
    <AnimatePresence>{history?<Sheet key="history" title="对话" close={()=>{setHistory(false);setHistoryMenu('')}} className="history-sheet" side="right">
      <div className="panel-scroll">
        <input className="history-search" aria-label="搜索对话" value={search} placeholder="搜索对话" onChange={event=>setSearch(event.target.value)}/>
        <button className="history-row history-new" onClick={reset}><SquarePen size={18}/><span>新建对话</span><Plus size={16}/></button>
        <div className="section-toolbar history-filter">
          <button className="text-button" aria-pressed={!showArchived} onClick={()=>{setShowArchived(false);setHistoryMenu('')}}>最近</button>
          <button className="text-button" aria-pressed={showArchived} onClick={()=>{setShowArchived(true);setHistoryMenu('')}}>已归档</button>
          {totalConversations>=80?<span className="muted" aria-label="项目对话容量">{totalConversations} / 100</span>:null}
        </div>
        {error?<p className="inline-error" role="alert">{error}</p>:null}
        {visibleConversations.map(conversation => <div key={conversation.id}>
          <div className="history-entry">
            <button className="history-row" aria-label={conversation.title} disabled={busy} aria-pressed={selected===conversation.id} onClick={()=>{
              initial.current=false;setSelected(conversation.id);setHistory(false);setHistoryMenu('');setError('')
            }}>
              {conversation.pinned?<Pin size={15} aria-label="已置顶"/>:null}
              <HistoryCopy title={conversation.title} updatedAt={conversation.updatedAt}/>{selected===conversation.id?<Check size={16}/>:null}
            </button>
            <button className="icon-button" aria-label={'对话操作 '+conversation.title} aria-expanded={historyMenu===conversation.id}
              disabled={busy} onClick={()=>setHistoryMenu(previous=>previous===conversation.id?'':conversation.id)}><Ellipsis size={19}/></button>
          </div>
          {historyMenu===conversation.id?<div className="history-actions">
            <button className="text-button" disabled={busy||running&&selected===conversation.id} onClick={()=>void changeConversation(conversation,'rename')}>重命名</button>
            {!conversation.archived && conversation.titleSource !== 'manual' ? <button className="text-button" disabled={busy||running&&selected===conversation.id} onClick={()=>void changeTitle(conversation)}>{conversation.titlePending?'停止生成标题':conversation.titleSource==='ai'?'重新生成标题':'生成标题'}</button> : null}
            <button className="text-button" disabled={busy} onClick={()=>void changeConversation(conversation,'pin')}>{conversation.pinned?'取消置顶':'置顶'}</button>
            <button className="text-button" disabled={busy||running&&selected===conversation.id} onClick={()=>void changeConversation(conversation,'archive')}>{conversation.archived?'恢复对话':'归档'}</button>
            <button className="icon-button" aria-label={'删除对话 '+conversation.title} disabled={busy||running&&selected===conversation.id} onClick={()=>void removeConversation(conversation)}><Trash2 size={17}/></button>
          </div>:null}
        </div>)}
        {!visibleConversations.length?<p className="muted">{search?'没有匹配对话':showArchived?'还没有归档对话':'还没有对话'}</p>:null}
      </div>{confirm.dialog}{renameDialog.dialog}
    </Sheet>:null}
    {showEngine?<Sheet key="engine" title="执行引擎" close={()=>setShowEngine(false)} className="actions-sheet"><label className="field">本轮引擎<select aria-label="本轮执行引擎" value={engine} onChange={e=>setEngine(e.target.value)}><option value="codex-native">Codex 过程通道</option><option value="codex-sdk">Codex SDK</option>{externalAgents.filter(value=>value.state==='ready').map(value=><option key={value.id} value={'external:'+value.id}>{value.name}</option>)}</select></label><p className="muted">更换引擎后先回读项目和任务；外部 Agent 接收最近 12 条可见消息。已完成的写入保留，继续时核对当前状态。</p><button className="text-button" onClick={()=>{setShowEngine(false);onAction('execution-tools')}}>管理外部 Agent</button></Sheet>:null}
    {showCapabilities?<Sheet key="turn-capabilities" title="本轮制作能力" close={()=>setShowCapabilities(false)} className="actions-sheet">
      <div className="turn-capabilities" role="group" aria-label="允许使用的工具">
        {turnCapabilityOptions.map(([id,label])=><label key={id}><input type="checkbox" checked={capabilities.includes(id)} onChange={event=>{
          const enabled=event.currentTarget.checked
          setCapabilities(previous=>enabled?[...previous,id]:previous.filter(value=>value!==id))
        }}/>{label}</label>)}
      </div>
    </Sheet>:null}
    {showAnalysis?<Sheet key="analysis" title="分析功能" close={()=>setShowAnalysis(false)} className="actions-sheet"><div className="analysis-options" role="group" aria-label="本轮分析功能">{INSPIRATION_FEATURES.map(({id,label})=><label key={id}><input type="checkbox" checked={features[id]} onChange={e=>setFeatures(previous=>({...previous,[id]:e.target.checked}))}/>{label==='图像工坊效果图'?'概念效果图':label}</label>)}</div></Sheet>:null}
    {pickingAttachment?<Suspense fallback={null}><AttachmentPicker projectId={project.id} close={()=>setPickingAttachment(false)} onPick={pickAttachment}/></Suspense>:null}
    {actions?<Sheet key="actions" title={surface==='inspiration'?'加入讨论':'制作当前项目'} close={()=>setActions(false)} className="actions-sheet">
      <div className="action-options"><button onClick={()=>{setActions(false);setShowEngine(true)}}><SlidersHorizontal size={21}/><span>执行引擎</span></button>
        <button disabled={busy||attachments.length>=3} onClick={()=>{setActions(false);setPickingAttachment(true)}}><FolderOpen size={21}/><span>参考附件</span></button>
        {mainTools.map(renderAction)}
        {moreTools.length>0?<details><summary>更多工具</summary>{moreTools.map(renderAction)}</details>:null}
        {availableTools.some(tool=>tool.hidden)?<details><summary>已隐藏的工具</summary>{availableTools.filter(tool=>tool.hidden).map(renderAction)}</details>:null}
      </div>
    </Sheet>:null}
  </AnimatePresence></motion.section>
}
