import TaskLog from './TaskLog'
import PackModules from './PackModules'
import PackExportPanel from './PackExportPanel'
import ArtifactResult from './ArtifactResult'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Box, Check, ChevronLeft, ChevronRight, File, FileCode2, FilePlus2, FolderPlus, Trash2, Folder, FolderOpen, Hammer, Layers3, LoaderCircle, Moon, Package, Plus, RotateCcw, Save, Search, Sun, Upload, X, CircleAlert, RefreshCw, Download, ListChecks, MoreHorizontal } from 'lucide-react'
import RecyclePanel from './RecyclePanel'
import { useConfirmDialog, usePromptDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { native, rpc } from './bridge'
import {waitJob} from './jobs'
import { chooseBuildMode } from './buildPreparation'
import { mobileModTarget } from '../shared/modTargets'
import {packScriptRole} from '../shared/packContent'
import { mobilePluginTarget, officialPaperCore } from '../shared/serverPlugin'
import { mobileAddonTarget } from '../shared/addonTargets'
import { isJavaMappingProject } from '../shared/mappings'
import VerificationReport from './VerificationReport'
import type { Document, FileEntry, Project, Task, TextReference } from './types'
import { EDITABLE_TEXT } from '../backend/filePolicy'
import { uploadedLogPath } from '../shared/uploadedLog'
import { uploadedJarPath, type UploadedJarSource } from '../shared/uploadedJar'
import {editorTabLimit,readEditorTabs,writeEditorTabs,type EditorContext,type EditorTab} from './editorTabs'
const CodeEditor = lazy(() => import('./CodeEditor'))
const TestMatrix = lazy(() => import('./TestMatrix'))
const UploadedLog = lazy(() => import('./UploadedLog'))
const UploadedJar = lazy(() => import('./UploadedJar'))
const JarComparison = lazy(() => import('./JarComparison'))
const PackModsReconcile = lazy(() => import('./PackModsReconcile'))
const PackContentPanel = lazy(() => import('./PackContentPanel'))
const PackScriptCheck = lazy(() => import('./PackScriptCheck'))
const ServerPluginProfile = lazy(() => import('./ServerPluginProfile'))
const PaperServerTest = lazy(() => import('./PaperServerTest'))
const Mappings = lazy(() => import('./Mappings'))
const MavenDependency = lazy(() => import('./MavenDependency'))
const AddonPackagePanel = lazy(() => import('./AddonPackagePanel'))

const MESSAGE = (error: unknown) => error instanceof Error ? error.message : String(error)
const SIZE = (bytes: number) => bytes < 1024 ? bytes + ' B' : bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KiB' : (bytes / 1024 / 1024).toFixed(1) + ' MiB'
const draftKey = 'modmind.mobile.drafts'
type Draft = { projectId: string; path: string; content: string; revision: string | null; segment?: number; at: number }
type AssetInfo = { path: string; size: number; revision: string; image: boolean; previewable: boolean }
type AssetPreview = { dataUrl: string; width: number; height: number }
const draftLimit = 12
const readDrafts = (): Draft[] => { try { return JSON.parse(localStorage.getItem(draftKey) || '[]').slice(0, draftLimit) } catch { return [] } }
const storeDraft = (draft: Draft, remove = false) => {
  const old = readDrafts().filter(value => !(value.projectId === draft.projectId && value.path === draft.path && value.segment === draft.segment))
  try { localStorage.setItem(draftKey, JSON.stringify((remove ? old : [draft, ...old]).slice(0, draftLimit))) } catch { /* Keep the live editor when storage is full. */ }
}
function phase(task: Task) {
  if (task.status !== 'running') return task.phase
  if (/compile/i.test(task.phase)) return '编译代码'
  if (/remap/i.test(task.phase)) return '处理模组映射'
  if (/jar|resources/i.test(task.phase)) return '打包模组'
  return '正在构建'
}

export default function ProjectTools({project,initialScreen='files',initialPath,initialLine,initialSource,readOnly=false,defaultOffline=true,onOpenModel,onReference}:{project:Project;initialScreen?:'files'|'tasks';initialPath?:string;initialLine?:number;initialSource?:{entry?:string;revision?:string};readOnly?:boolean;defaultOffline?:boolean;onOpenModel(path:string):void;onReference?(reference:TextReference):boolean}) {
  const maven = project.buildSystem === 'maven'
  const modTarget = !project.buildSystem && mobileModTarget(project.loader, project.minecraftVersion)
  const plugin = project.kind === 'server-plugin' ? mobilePluginTarget(project.loader, project.minecraftVersion) : undefined
  const addon = project.kind === 'mod' && mobileAddonTarget(project.loader, project.minecraftVersion)
  const canBuild = project.kind !== 'modpack' && (maven || Boolean(modTarget || plugin))
  const canQueryMappings = isJavaMappingProject(project)
  const [screen,setScreen]=useState<'files'|'editor'|'asset'|'tasks'|'recycle'|'mod-reconcile'|'pack-content'|'mappings'>(initialScreen),[directory,setDirectory]=useState(''),[entries,setEntries]=useState<FileEntry[]>([])
  const [asset,setAsset]=useState<AssetInfo|null>(null),[preview,setPreview]=useState<AssetPreview|null>(null),[previewError,setPreviewError]=useState('')
  const [jarBaseline, setJarBaseline] = useState<UploadedJarSource | null>(null)
  const [nextOffset,setNextOffset]=useState<number|null>(null),[filter,setFilter]=useState(''),[doc,setDoc]=useState<Document|null>(null),[content,setContent]=useState('')
  const [tabs,setTabs]=useState(()=>readEditorTabs(project.id))
  const tabsRef=useRef(tabs)
  const [editorContext,setEditorContext]=useState<EditorContext>()
  const [tasks,setTasks]=useState<Task[]>([]),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[loading,setLoading]=useState(false),[offline,setOffline]=useState(defaultOffline)
  const [fileBusy,setFileBusy]=useState<'preview'|'read'|''>('')
  const browseBusy=Boolean(fileBusy || (busy && !['check','export','import','build','test','preflight'].includes(busy)))
  const [report,setReport]=useState<any>(),[checking,setChecking]=useState<any>()
  const [showMatrix,setShowMatrix]=useState(false)
  const [showPlugin,setShowPlugin]=useState(false)
  const [showPaper,setShowPaper]=useState(false)
  const [showMavenDependency,setShowMavenDependency]=useState(false)
  const [searchResults,setSearchResults]=useState<{path:string;line?:number;text?:string}[]|null>(null)
  const [searchQuery,setSearchQuery]=useState(''),[editorLocation,setEditorLocation]=useState<{line:number}>()
  const [dark]=useState(document.documentElement.dataset.themeMode==='dark')
  const confirmDialog=useConfirmDialog(),promptDialog=usePromptDialog()
  const directoryRef=useRef(directory)
  directoryRef.current=directory
  const sequence=useRef(0),previewRequest=useRef(0),projectRef=useRef(project),docRef=useRef(doc),contentRef=useRef(content)
  projectRef.current=project;docRef.current=doc;contentRef.current=content
  const updateTabs=(next:EditorTab[])=>{
    tabsRef.current=next
    setTabs(next)
    writeEditorTabs(project.id,next)
  }
  const rememberEditorContext=(path:string,segment:number|undefined,context:EditorContext)=>{
    const tab=tabsRef.current.find(value=>value.path===path&&value.segment===segment)
    if(!tab)return
    const prior=tab.context
    if(prior&&prior.anchor===context.anchor&&prior.head===context.head&&prior.top===context.top&&prior.left===context.left)return
    const next=tabsRef.current.map(value=>value===tab?{...value,context}:value)
    tabsRef.current=next
    writeEditorTabs(project.id,next)
  }
  const selectedRange = useRef<{from:number;to:number}|null>(null)
  const referenceFile = async (selectionOnly: boolean) => {
    if (!doc?.revision || dirty || !onReference) return
    const range = selectedRange.current
    if (selectionOnly && !range) { setError('请先在编辑器中选中文字'); return }
    setBusy('reference'); setError('')
    try {
      const reference = await rpc<TextReference>('query', {
        operation:'text_reference',projectId:project.id,path:doc.path,revision:doc.revision,
        segment:doc.segment?.index,...(selectionOnly ? range : {})
      })
      if (!onReference(reference)) setError('每条消息最多附带 3 个引用，合计不超过 48 KiB')
    } catch (error) { setError(MESSAGE(error)) }
    finally { setBusy('') }
  }
  const dirty=Boolean(doc&&content!==doc.content),ready=true
  const retainDraft = useCallback(() => {
    if (projectRef.current && docRef.current && contentRef.current !== docRef.current.content) storeDraft({ projectId: projectRef.current.id, path: docRef.current.path, content: contentRef.current, revision: docRef.current.revision, segment: docRef.current.segment?.index, at: Date.now() })
  }, [])
  const guard = useCallback(async () => {
    if (busy === 'import') return false
    if (!docRef.current || contentRef.current === docRef.current.content) return true
    const proceed = await confirmDialog.confirm({ title: '保留草稿并离开？', message: '当前文件还没有保存，草稿会保留在这部手机。', confirmLabel: '保留草稿并离开', cancelLabel: '继续编辑', actionIcon: 'continue' })
    if (proceed) retainDraft()
    return proceed
  }, [busy, confirmDialog.confirm, retainDraft])
  useEffect(() => { const timer = setTimeout(retainDraft, 350); return () => clearTimeout(timer) }, [content, retainDraft])
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 3000); return () => clearTimeout(timer) }, [notice])
  useEffect(() => { const handler = () => retainDraft(); document.addEventListener('visibilitychange', handler); return () => document.removeEventListener('visibilitychange', handler) }, [retainDraft])
  const loadFiles = useCallback(async (selected: Project, relative: string, offset = 0) => {
    const requestId = ++sequence.current; setLoading(true)
    try {
      const result = await rpc<{ entries: FileEntry[]; nextOffset: number | null }>('query', { operation: 'files', projectId: selected.id, path: relative, offset })
      if (requestId !== sequence.current || projectRef.current?.id !== selected.id) return
      setEntries(old => offset ? [...old, ...result.entries] : result.entries); setNextOffset(result.nextOffset)
    } catch (reason) { if (requestId === sequence.current) setError(MESSAGE(reason)) } finally { if (requestId === sequence.current) setLoading(false) }
  }, [])
  useEffect(() => { if (project && ready && screen === 'files') void loadFiles(project, directory) }, [project, ready, screen, directory, loadFiles])
  useEffect(() => {
    if (!project || !ready) return
    let alive = true, timer: ReturnType<typeof setTimeout>
    const poll = async () => { try { const result = await rpc<{ tasks: Task[] }>('query', { operation: 'tasks', projectId: project.id }); if (alive) { setTasks(result.tasks); if (result.tasks.some(task => task.status === 'running')) timer = setTimeout(poll, 1200) } } catch (reason) { if (alive) setError(MESSAGE(reason)) } }
    void poll(); return () => { alive = false; clearTimeout(timer) }
  }, [project, ready, screen, busy, tasks[0]?.id])
  const closeAsset = useCallback(() => {
    ++previewRequest.current
    setFileBusy('')
    setAsset(null); setPreview(null); setScreen('files')
  }, [])
  const chooseJarForComparison = (baseline: UploadedJarSource) => {
    setJarBaseline(baseline)
    setFilter('')
    setSearchResults(null)
    closeAsset()
  }
  useEffect(()=>{window.__modmindToolGuard=guard;window.__modmindToolBack=()=>{if(busy==='import')return true;if(screen==='asset'){closeAsset();return true}if(screen==='recycle'||screen==='mod-reconcile'||screen==='pack-content'||screen==='mappings'){setScreen('files');return true}if(screen==='editor'){void guard().then(ok=>{if(ok)setScreen('files')});return true}if(screen==='files'&&directory){setDirectory(directory.split('/').slice(0,-1).join('/'));return true}if(screen==='files'&&jarBaseline){setJarBaseline(null);return true}return false};return()=>{delete window.__modmindToolBack;delete window.__modmindToolGuard}},[screen,directory,guard,busy,closeAsset,jarBaseline])
  const openAsset = async (path: string) => {
    const request = ++previewRequest.current
    setFileBusy('preview'); setError('')
    try {
      const value = await rpc<AssetInfo>('query', { operation: 'asset', projectId: project.id, path })
      if (request !== previewRequest.current || projectRef.current.id !== project.id) return
      setDoc(null); setAsset(value); setScreen('asset'); setPreview(null); setPreviewError('')
      if (!value.previewable) return
      try {
        const result = await native<AssetPreview>('previewAsset', { projectId: project.id, path })
        if (request === previewRequest.current) setPreview(result)
      } catch (reason) { if (request === previewRequest.current) setPreviewError(MESSAGE(reason)) }
    } catch (reason) {
      if (request === previewRequest.current && projectRef.current.id === project.id) setError(MESSAGE(reason))
    } finally {
      if (request === previewRequest.current && projectRef.current.id === project.id) setFileBusy('')
    }
  }
  const openFile = async (entry: FileEntry, segment?: number, searchMatch?: {line:number;query:string}) => {
    if (browseBusy) return
    if(/\.bbmodel$/i.test(entry.path)&&!initialPath){onOpenModel(entry.path);return}
    if (entry.directory) { setDirectory(entry.path); setFilter(''); return }
    if (uploadedLogPath(entry.path) || !EDITABLE_TEXT.test(entry.path)) { await openAsset(entry.path); return }
    const selected = project
    const request = ++previewRequest.current
    retainDraft()
    const drafts = readDrafts().filter(value => value.projectId === selected.id && value.path === entry.path)
    const tab = tabsRef.current.find(value=>value.path===entry.path)
    const index = searchMatch ? 0 : segment ?? tab?.segment ?? drafts[0]?.segment ?? 0
    setFileBusy('read'); setError('')
    try {
      const document = await rpc<Document>('query', { operation: 'read', projectId: selected.id, path: entry.path, segment: index })
      if (request !== previewRequest.current || projectRef.current.id !== selected.id) return
      const cached = drafts.find(value => value.segment === document.segment?.index)
      const text = cached?.content ?? document.content
      const context=tab?.segment===document.segment?.index?tab?.context:undefined
      setEditorContext(context)
      updateTabs([{path:entry.path,segment:document.segment?.index,context},...tabsRef.current.filter(value=>value.path!==entry.path)].slice(0,editorTabLimit))
      setEditorLocation(undefined)
      let notice = initialPath===entry.path&&initialSource?.revision&&initialSource.revision!==document.revision?'来源文件已变化，当前展示新版本；请重新核对原结论':cached && screen !== 'editor' ? '已恢复本机草稿' : ''
      if (searchMatch) {
        let nearest = 0, distance = Infinity
        if (!document.segment) {
          const query = searchMatch.query.toLocaleLowerCase()
          for (const [offset, line] of text.split(/\r\n?|\n/).entries()) {
            const currentDistance = Math.abs(offset + 1 - searchMatch.line)
            if (currentDistance >= distance || !line.toLocaleLowerCase().includes(query)) continue
            nearest = offset + 1
            distance = currentDistance
            if (!distance) break
          }
        }
        if (nearest) setEditorLocation({ line: nearest })
        else notice = [notice, '搜索位置已变化，请返回文件列表重新搜索'].filter(Boolean).join(' · ')
      }
      setDoc(cached ? { ...document, revision: cached.revision } : document); setContent(text); setScreen('editor'); setNotice(notice)
    } catch (reason) { if (request === previewRequest.current) setError(MESSAGE(reason)) } finally { if (request === previewRequest.current) setFileBusy('') }
  }
  const closeEditorTab=(tab:EditorTab)=>{
    if(doc?.path===tab.path){retainDraft();setDoc(null);if(screen==='editor')setScreen('files')}
    updateTabs(tabsRef.current.filter(value=>value.path!==tab.path))
  }
  const renderTabs=()=>(tabs.length>0&&!jarBaseline?<div className="editor-tabs" role="group" aria-label="打开的文件">
    {tabs.map(tab=><div className="editor-tab" key={tab.path} data-active={screen==='editor'&&doc?.path===tab.path}>
      <button className="text-button" aria-label={'打开标签 '+tab.path} aria-pressed={screen==='editor'&&doc?.path===tab.path}
        disabled={browseBusy} onClick={()=>{if(screen!=='editor'||doc?.path!==tab.path)void openFile({name:tab.path.split('/').pop()!,path:tab.path,directory:false,size:0},tab.segment)}}>{tab.path.split('/').pop()}</button>
      <button className="icon-button" aria-label={'关闭标签 '+tab.path} disabled={browseBusy} onClick={()=>closeEditorTab(tab)}><X size={15}/></button>
    </div>)}
  </div>:null)
  const openSegment = async (index: number) => {
    if (!doc || browseBusy || !await guard()) return
    await openFile({ name: doc.path, path: doc.path, directory: false, size: 0 }, index)
  }
  useEffect(()=>{if(initialPath)void openFile({name:initialPath.split('/').pop()!,path:initialPath,directory:false,size:0},undefined,initialLine?{line:initialLine,query:''}:undefined)},[initialPath,initialLine])
  const save = async () => {
    if (!doc || !project) return false
    setBusy('save'); setError('')
    try { const saved = await rpc<Document>('write', { operation: 'save', projectId: project.id, path: doc.path, content, revision: doc.revision, segment: doc.segment?.index }); setDoc(saved); setContent(saved.content); storeDraft({ projectId: project.id, path: doc.path, segment: doc.segment?.index } as Draft, true); return true }
    catch (reason) { retainDraft(); setError(MESSAGE(reason)); return false } finally { setBusy('') }
  }
  const newFile = async () => {
    const file = await promptDialog.prompt({ title: '新建文本文件', inputLabel: '文件名或相对路径', placeholder: '例如 config/example.json', confirmLabel: '打开编辑' })
    if (!file?.trim()) return
    if (!EDITABLE_TEXT.test(file)) { setError('请选择支持的文本文件后缀'); return }
    if(/\.bbmodel$/i.test(file)){const relative=directory?directory+'/'+file:file;await rpc('models',{operation:'create',projectId:project.id,path:relative}).then(()=>onOpenModel(relative)).catch(reason=>setError(MESSAGE(reason)));return}
    await openFile({ name: file, path: directory ? directory + '/' + file : file, directory: false, size: 0 })
  }
  const newDirectory=async()=>{
    const name=await promptDialog.prompt({title:'新建文件夹',inputLabel:'文件夹名称',confirmLabel:'创建文件夹'})
    if(!name?.trim())return
    setBusy('mkdir');setError('')
    try{await rpc('project',{operation:'mkdir',projectId:project.id,path:directory?directory+'/'+name:name});await loadFiles(project,directory)}catch(e){setError(MESSAGE(e))}finally{setBusy('')}
  }
  const manageDirectory=async(entry:FileEntry,remove=false)=>{
    setBusy('directory');setError('')
    try{
      const info=await rpc<any>('project',{operation:'directory_info',projectId:project.id,path:entry.path})
      let to:string|null=null
      if(remove){if(!await confirmDialog.confirm({title:'回收「'+entry.name+'」？',message:'此目录及其内容将移入文件回收站，可稍后恢复。',confirmLabel:'回收目录',tone:'danger'}))return}
      else{to=await promptDialog.prompt({title:'移动或重命名目录',inputLabel:'新项目相对路径',value:entry.path,confirmLabel:'移动目录'});if(!to||to===entry.path)return}
      await rpc('project',{operation:remove?'remove_directory':'move_directory',projectId:project.id,path:entry.path,revision:info.revision,...(remove?{confirmed:true}:{to})})
      await loadFiles(project,directory);setNotice(remove?'已移入文件回收站':'已移动目录')
    }catch(e){setError(MESSAGE(e))}finally{setBusy('')}
  }
  const checkProject=async()=>{setBusy('check');setScreen('tasks');setError('');try{const job=await rpc<any>('project',{operation:'check',projectId:project.id});setChecking(job);setReport(await waitJob(job.id,setChecking))}catch(e){setError(MESSAGE(e))}finally{setBusy('');setChecking(undefined)}}
  const submitBuild = async (operation: 'build' | 'test' | 'preflight', module?: string, recover = false) => {
    setBusy(operation)
    setScreen('tasks')
    setError('')
    try {
      const selected = operation === 'preflight' ? true : await chooseBuildMode(project.id, offline, confirmDialog.confirm, module, recover)
      if (selected === undefined) return
      const task = await rpc<Task>('task', { operation, projectId: project.id, ...(module ? { module } : {}),
        ...(operation !== 'preflight' ? { offline: selected } : {}) })
      setTasks(old => [task, ...old.filter(value => value.id !== task.id)])
    } catch (reason) { setError(MESSAGE(reason)) }
    finally { setBusy('') }
  }
  const runProjectTask = async (operation: 'test' | 'preflight') => {
    if (dirty && !await save()) return
    await submitBuild(operation)
  }
  const retryBuildOnline = async (task: Task) => {
    if (dirty && !await save()) return
    await submitBuild(task.kind === 'project-test' ? 'test' : 'build', task.module, true)
  }
  const searchProject=async()=>{const query=filter.trim();if(!query){setSearchResults(null);return}setBusy('search');setError('');try{const result=await rpc<any>('project',{operation:'search',projectId:project.id,query,content:true});setSearchQuery(query);setSearchResults(result.matches);if(result.truncated)setNotice('显示前 100 条或已扫描 8 MiB，请缩小搜索范围')}catch(e){setError(MESSAGE(e))}finally{setBusy('')}}
  const moveFile=async()=>{if(!doc)return;if(dirty&&!await save())return;const to=await promptDialog.prompt({title:'移动或重命名文件',inputLabel:'新项目相对路径',value:doc.path,confirmLabel:'移动文件'});if(!to||to===doc.path)return;setBusy('move');setError('');try{const current=await rpc<Document>('query',{operation:'read',projectId:project.id,path:doc.path,segment:0});await rpc('project',{operation:'move',projectId:project.id,path:doc.path,to,revision:current.revision});for(const draft of readDrafts())if(draft.projectId===project.id&&draft.path===doc.path)storeDraft(draft,true);updateTabs(tabsRef.current.filter(tab=>tab.path!==doc.path));docRef.current=null;await openFile({name:to.split('/').pop()!,path:to,directory:false,size:0})}catch(e){setError(MESSAGE(e))}finally{setBusy('')}}
  const deleteFile=async()=>{if(!doc||!await confirmDialog.confirm({title:'移除 '+doc.path.split('/').pop()+'？',message:'先保存未提交的编辑，再将此文件移入回收站。',confirmLabel:'移除文件',tone:'danger'}))return;if(dirty&&!await save())return;setBusy('delete');setError('');try{const current=await rpc<Document>('query',{operation:'read',projectId:project.id,path:doc.path,segment:0});await rpc('project',{operation:'remove_file',projectId:project.id,path:doc.path,revision:current.revision,confirmed:true});for(const draft of readDrafts())if(draft.projectId===project.id&&draft.path===doc.path)storeDraft(draft,true);updateTabs(tabsRef.current.filter(tab=>tab.path!==doc.path));docRef.current=null;setDoc(null);setScreen('files');await loadFiles(project,directory)}catch(e){setError(MESSAGE(e))}finally{setBusy('')}}
  useEffect(()=>{if(screen==='tasks')void rpc<any>('job',{operation:'list',projectId:project.id}).then(value=>{const previous=value.jobs.find((j:any)=>j.title==='检查项目'&&j.status==='completed');if(previous)setReport(previous.result)}).catch(()=>{})},[screen,project.id])
  const build = async () => {
    if (!project) return
    if (dirty && !await confirmDialog.confirm({ title: '保存文件并构建？', message: '构建会使用保存后的项目内容。', confirmLabel: '保存并构建', actionIcon: 'continue' })) return
    if (dirty && !await save()) return
    await submitBuild('build')
  }
  const importFile = async (mod = false) => {
    setBusy('import'); setError(''); setNotice('')
    try {
      const result = await native<{ path?: string; mods?: unknown[] }>(mod ? 'pickMod' : 'pickAsset', { projectId: project.id, directory })
      if ((!result.path && !Array.isArray(result.mods)) || projectRef.current.id !== project.id) return
      if (directoryRef.current === directory) { setFilter(''); setSearchResults(null); await loadFiles(project, directory) }
      setNotice(mod ? '模组已导入 mods' : '已导入 ' + result.path?.split('/').pop())
    } catch (reason) { setError(MESSAGE(reason)) }
    finally { setBusy('') }
  }
  const manageAsset = async (value: AssetInfo, remove: boolean) => {
    let to: string | null = null
    if (remove) {
      if (!await confirmDialog.confirm({ title: '移除「' + value.path.split('/').pop() + '」？', message: '可在文件回收站恢复。', confirmLabel: '移除文件', tone: 'danger' })) return
    } else {
      to = await promptDialog.prompt({ title: '移动或重命名文件', inputLabel: '新项目相对路径', value: value.path, confirmLabel: '移动文件' })
      if (!to || to === value.path) return
    }
    setBusy('asset'); setError('')
    try {
      await rpc('project', { operation: remove ? 'remove_file' : 'move', projectId: project.id, path: value.path, revision: value.revision, ...(remove ? { confirmed: true } : { to }) })
      if (to) await openAsset(to)
      else { closeAsset(); setNotice('已移入文件回收站') }
    } catch (reason) { setError(MESSAGE(reason)) }
    finally { setBusy('') }
  }
  const restore = async () => {
    if (!doc || !await confirmDialog.confirm({ title: '恢复上次保存前的内容？', message: '当前内容会保留为下一次可恢复记录。', confirmLabel: '恢复文件', actionIcon: 'restore' })) return
    setBusy('restore'); setError('')
    try { const restored = await rpc<Document>('write', { operation: 'restore', projectId: project!.id, path: doc.path, revision: doc.revision }); setDoc(restored); setContent(restored.content); setNotice('已恢复文件') } catch (reason) { setError(MESSAGE(reason)) } finally { setBusy('') }
  }
  const reloadFile = async () => {
    if (!doc || !project) return
    if (dirty && !await confirmDialog.confirm({ title: '重新读取并放弃草稿？', message: '载入文件的最新保存内容，当前未保存的草稿会被清除。', confirmLabel: '放弃草稿并读取', cancelLabel: '继续编辑', actionIcon: 'continue' })) return
    setBusy('read'); setError('')
    try {
      const latest = await rpc<Document>('query', { operation: 'read', projectId: project.id, path: doc.path, segment: doc.segment?.index ?? 0 })
      setDoc(latest); setContent(latest.content); storeDraft({ projectId: project.id, path: doc.path, segment: doc.segment?.index } as Draft, true); setNotice('已读取最新内容')
    } catch (reason) { setError(MESSAGE(reason)) } finally { setBusy('') }
  }
  const running = tasks.find(task => task.status === 'running')
  const lastBuild = tasks.find(task => task.kind !== 'dependency-preflight')
  const recovery = lastBuild && (
    lastBuild.status === 'failed' && Boolean(lastBuild.networkFailures?.length) ||
    (lastBuild.status === 'cancelled' || lastBuild.status === 'interrupted') && lastBuild.offline === false
  ) ? lastBuild : undefined
  const retryBuild = tasks.find(task => !task.kind || task.kind === 'build')?.status === 'interrupted'
  const retryTest = tasks.find(task => task.kind === 'project-test')?.status === 'interrupted'
  const visible = entries.filter(entry => entry.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase())
    && (!jarBaseline || entry.directory || entry.path !== jarBaseline.path && uploadedJarPath(entry.path)))
  const removeMod = async (entry: FileEntry) => {
    if (!await confirmDialog.confirm({ title: '移出 ' + entry.name + '？', message: '仅移出当前整合包。原始导入文件仍保留，需要时可以重新导入。', confirmLabel: '移出整合包', cancelLabel: '保留模组', tone: 'danger', actionIcon: 'delete' })) return
    setBusy('remove'); setError('')
    try { await rpc('write', { operation: 'remove_mod', projectId: project!.id, fileName: entry.name }); await loadFiles(project!, directory); setNotice('已移出整合包') }
    catch (reason) { setError(MESSAGE(reason)) } finally { setBusy('') }
  }
  const renderEntry = (entry: FileEntry) => {
    const body = <>{entry.directory ? <Folder size={21} /> : EDITABLE_TEXT.test(entry.path) ? <FileCode2 size={21} /> : <File size={21} />}<span>{entry.name}</span>{entry.directory ? <ChevronRight size={17} /> : <small>{SIZE(entry.size)}</small>}</>
    if (!jarBaseline && !readOnly && project?.kind === 'modpack' && entry.path === 'mods/' + entry.name && uploadedJarPath(entry.name)) return <details className="pack-jar" key={entry.path}><summary className="file-row">{body}<ChevronRight size={17} /></summary><button className="text-button" disabled={browseBusy} onClick={() => { if (!browseBusy) void openAsset(entry.path) }}>查看 JAR</button><button className="text-button" disabled={Boolean(busy)} onClick={() => { void removeMod(entry) }}>移出整合包</button></details>
    return <div className="file-entry-row" key={entry.path}><button className="file-row" disabled={browseBusy} onClick={() => { void openFile(entry) }}>{body}</button>{entry.directory&&!readOnly?<details className="file-actions"><summary aria-label={'目录操作 '+entry.name}><MoreHorizontal size={20}/></summary><div><button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void manageDirectory(entry)}}>移动或重命名目录</button><button disabled={Boolean(busy)} className="danger" onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void manageDirectory(entry,true)}}>回收目录</button></div></details>:null}</div>
  }

  return <section className="project-tools">
    {error?<p className="inline-error" role="alert">{error}<button className="icon-button" aria-label="关闭错误" onClick={()=>setError('')}><X size={16}/></button></p>:null}
    {notice?<p className="inline-notice" role="status">{notice}</p>:null}
    {screen === 'files' && jarBaseline ? <div className="section-toolbar"><span>选择另一个 JAR</span><button className="text-button" onClick={() => setJarBaseline(null)}>取消比较</button></div> : null}
    <div className="tool-body">{screen === 'mappings' ? <>
      <div className="file-toolbar"><button className="text-button" onClick={() => setScreen('files')}><ArrowLeft size={18}/>返回文件</button><span>映射查询</span></div>
      <Suspense fallback={<div className="loading-row">正在打开</div>}><Mappings key={`${project.id}:${project.loader}:${project.minecraftVersion}`} projectId={project.id} version={project.minecraftVersion} loader={project.loader}/></Suspense>
    </> : screen === 'pack-content' ? <>
      <div className="file-toolbar"><button className="text-button" onClick={()=>setScreen('files')}><ArrowLeft size={18}/>返回文件</button><span>分类浏览</span></div>
      <Suspense fallback={<div className="loading-row">正在打开</div>}><PackContentPanel projectId={project.id} sourceId={`${project.loader}/${project.minecraftVersion}`} readOnly={readOnly} onOpen={entry=>{
        if(entry.editable)void openFile({path:entry.path,name:entry.path.split('/').at(-1)!,directory:false,size:entry.bytes??0})
        else if(entry.kind==='ui'&&!entry.directory&&/\.png$/i.test(entry.path))void openAsset(entry.path)
        else{setDirectory(entry.directory?entry.path:entry.path.split('/').slice(0,-1).join('/'));setFilter('');setSearchResults(null);setScreen('files')}
      }}/></Suspense>
    </> : screen === 'mod-reconcile' ? <>
      <div className="file-toolbar"><button className="text-button" onClick={()=>setScreen('files')}><ArrowLeft size={18}/>返回文件</button><span>对账模组</span></div>
      <Suspense fallback={<div className="loading-row">正在打开</div>}><PackModsReconcile projectId={project.id}/></Suspense>
    </> : screen === 'recycle' ? <><div className="file-toolbar"><button className="text-button" onClick={()=>setScreen('files')}><ArrowLeft size={18}/>返回文件</button><span>文件回收站</span></div><RecyclePanel projectId={project.id}/></> : screen === 'files' ? <>{renderTabs()}<div className="file-toolbar"><button className="path-button" disabled={!directory || browseBusy} onClick={() => { setDirectory(directory.split('/').slice(0, -1).join('/')); setFilter('') }}>{directory ? <ArrowLeft size={16} /> : <FolderOpen size={17} />}<span>{directory || '项目文件'}</span></button><button className="icon-button" aria-label="刷新文件" disabled={loading || browseBusy} onClick={() => { setError(''); void loadFiles(project, directory) }}><RefreshCw size={19} /></button><button hidden={readOnly} className="icon-button" aria-label="新建文件" disabled={Boolean(busy)} onClick={() => { void newFile() }}><FilePlus2 size={20} /></button><details hidden={readOnly&&project.kind!=='modpack'&&!canQueryMappings} className="file-actions"><summary aria-label="文件列表操作" aria-busy={busy === 'import'}>{busy === 'import' ? <LoaderCircle size={19} className="spin"/> : <MoreHorizontal size={20}/>}</summary><div><button hidden={readOnly} disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void importFile()}}><Upload size={17}/>导入文件</button><button hidden={readOnly} disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void newDirectory()}}><FolderPlus size={17}/>新建文件夹</button><button hidden={readOnly} disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');setScreen('recycle')}}><Trash2 size={17}/>文件回收站</button>{canQueryMappings?<button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');setScreen('mappings')}}><Search size={17}/>映射查询</button>:null}{project.kind==='modpack'?<button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');setScreen('pack-content')}}><FolderOpen size={17}/>分类浏览</button>:null}{project.kind==='modpack'&&!readOnly?<button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');setScreen('mod-reconcile')}}><RefreshCw size={17}/>对账模组</button>:null}</div></details>{project.kind === 'modpack' && !readOnly ? <button className="icon-button" aria-label="导入模组 JAR" disabled={Boolean(busy)} onClick={() => { void importFile(true) }}><Upload size={20} /></button> : null}</div><label className="file-search"><Search size={17} /><input aria-label="筛选已载入文件" placeholder="筛选已载入文件" value={filter} onChange={event => {setFilter(event.target.value);setSearchResults(null)}} /><button className="icon-button" aria-label="搜索项目内容" disabled={Boolean(busy || jarBaseline)} onClick={()=>void searchProject()}><Search size={18}/></button></label><div className="file-list" aria-busy={loading}>{searchResults?searchResults.map((result,i)=><button className="file-row search-result" key={result.path+':'+i} onClick={()=>void openFile({name:result.path.split('/').pop()!,path:result.path,directory:false,size:0},undefined,result.line?{line:result.line,query:searchQuery}:undefined)}><span>{result.path}{result.line?':'+result.line:''}<small>{result.text}</small></span></button>):visible.map(renderEntry)}{loading ? <div className="loading-row"><LoaderCircle size={18} className="spin" />正在读取文件</div> : !(searchResults?searchResults.length:visible.length) ? <div className="empty"><FolderOpen size={28} /><p>{filter ? '没有匹配文件' : jarBaseline ? '此目录没有可比较的 JAR' : '此目录还没有文件'}</p></div> : null}{nextOffset !== null && !searchResults ? <button className="load-more" onClick={() => { void loadFiles(project, directory, nextOffset) }}>载入更多文件</button> : null}</div></>
                : screen === 'asset' && asset ? <>
                  <div className="editor-toolbar">
                    <button className="icon-button" aria-label="返回文件列表" disabled={busy === 'asset'} onClick={closeAsset}><ArrowLeft size={19}/></button>
                    <div><strong>{asset.path.split('/').pop()}</strong><small>{SIZE(asset.size)}{preview ? ' · ' + preview.width + ' × ' + preview.height : ''}</small></div>
                    <details className="file-actions">
                      <summary aria-label="文件操作"><MoreHorizontal size={20}/></summary>
                      <div>
                        <button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void openAsset(asset.path)}}><RefreshCw size={17}/>重新读取</button>
                        {!readOnly ? <>
                          <button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void manageAsset(asset,false)}}>移动或重命名</button>
                          <button disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void manageAsset(asset,true)}}>移除文件</button>
                        </> : null}
                      </div>
                    </details>
                  </div>
                  {uploadedLogPath(asset.path) ? <Suspense fallback={<p className="muted">正在打开日志</p>}><UploadedLog key={asset.path + ':' + asset.revision} projectId={project.id} path={asset.path}/></Suspense>
                    : uploadedJarPath(asset.path) ? <Suspense fallback={<p className="muted">正在打开 JAR</p>}>
                        {jarBaseline && jarBaseline.path !== asset.path
                          ? <JarComparison key={asset.path + ':' + asset.revision} projectId={project.id} baseline={jarBaseline} path={asset.path} onCancel={() => setJarBaseline(null)}/>
                          : <UploadedJar key={asset.path + ':' + asset.revision} projectId={project.id} path={asset.path} initialSource={initialPath===asset.path?initialSource:undefined} initialLine={initialLine} readOnly={readOnly} onCompare={chooseJarForComparison}/>}
                      </Suspense>
                    : <div className="project-asset-preview" aria-busy={fileBusy === 'preview'}>
                    {preview ? <img src={preview.dataUrl} alt={asset.path.split('/').pop()}/> : <div className="empty">
                      {fileBusy === 'preview' && asset.previewable ? <LoaderCircle size={22} className="spin" aria-label="正在准备预览"/> : <File size={28}/>}
                      {fileBusy === 'preview' && asset.previewable ? null : <p>{previewError || (asset.image ? '图片超出预览范围' : '此文件可保留在项目中')}</p>}
                      {previewError ? <button className="text-button" onClick={()=>void openAsset(asset.path)}>重试</button> : null}
                    </div>}
                  </div>}
                </> : screen === 'editor' && doc ? <><div className="editor-toolbar"><button className="icon-button" aria-label="返回文件列表" onClick={() => { void guard().then(ok => { if (ok) setScreen('files') }) }}><ArrowLeft size={19} /></button><div><strong>{doc.path.split('/').pop()}</strong><small>{dirty ? '有未保存修改' : doc.exists ? '已保存' : '新文件'}</small></div><details hidden={readOnly&&!onReference} className="file-actions"><summary aria-label="文件操作"><MoreHorizontal size={20} /></summary><div>{onReference?<><button disabled={Boolean(busy)||dirty||!doc.revision} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void referenceFile(false)}}>{doc.segment?'引用本段':'引用文件'}</button><button disabled={Boolean(busy)||dirty||!doc.revision} onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');void referenceFile(true)}}>引用选区</button></>:null}<button hidden={readOnly} disabled={Boolean(busy)} onClick={event=>{event.currentTarget.closest("details")?.removeAttribute("open");void moveFile()}}>移动或重命名</button><button hidden={readOnly} disabled={Boolean(busy)||!doc.exists} onClick={event=>{event.currentTarget.closest("details")?.removeAttribute("open");void deleteFile()}}>移除文件</button><button disabled={Boolean(busy)} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void reloadFile() }}><RefreshCw size={17} />重新读取</button><button hidden={readOnly||Boolean(doc.segment)} disabled={Boolean(busy) || !doc.exists} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); void restore() }}><RotateCcw size={17} />恢复上次保存</button></div></details><button className="primary-button" disabled={readOnly || Boolean(doc.segment?.reason) || !dirty || Boolean(busy || fileBusy)} onClick={() => { void save() }}>{busy === 'save' ? <LoaderCircle size={16} className="spin" /> : <Save size={16} />}保存</button></div>{renderTabs()}{doc.segment?<div className="editor-segments" aria-label="文件分段">
                  <button className="icon-button" aria-label="上一段" disabled={browseBusy||doc.segment.index===0} onClick={()=>void openSegment(doc.segment!.index-1)}><ChevronLeft size={18}/></button>
                  <span>{doc.segment.index+1} / {doc.segment.count}{doc.segment.reason?' · 仅查看':''}</span>
                  <button className="icon-button" aria-label="下一段" disabled={browseBusy||doc.segment.index>=doc.segment.count-1} onClick={()=>void openSegment(doc.segment!.index+1)}><ChevronRight size={18}/></button>
                </div>:null}{doc.segment?.reason?<p className="empty-small">{doc.segment.reason}</p>:null}{project.kind==='modpack'&&!doc.segment&&doc.revision&&packScriptRole(doc.path)?<Suspense fallback={null}><PackScriptCheck key={doc.path+':'+doc.revision} projectId={project.id} path={doc.path} revision={doc.revision} disabled={dirty||Boolean(busy)} onLine={line=>setEditorLocation({line})}/></Suspense>:null}<Suspense fallback={<div className="loading-row">正在准备编辑器</div>}><CodeEditor key={doc.segment?.index} readOnly={readOnly||Boolean(doc.segment?.reason)} file={doc.path} eol={doc.segment?.eol} segment={doc.segment?.index} location={editorLocation} context={editorContext} onContext={rememberEditorContext} value={content} onChange={setContent} onSelection={range=>{selectedRange.current=range}} dark={dark} /></Suspense></>
                  : addon ? <Suspense fallback={<div className="loading-row">正在打开</div>}><AddonPackagePanel project={project} readOnly={readOnly}/></Suspense>
                  : <section className="task-list">
                    {project.kind==='modpack'?<PackExportPanel projectId={project.id} disabled={Boolean(busy||running)} readOnly={readOnly} onBusy={active=>setBusy(active?'export':'')}/>:null}
                    {recovery && !readOnly ? <div className="test-actions"><button className="text-button" disabled={Boolean(busy||running)}
                      onClick={() => void retryBuildOnline(recovery)}>
                      {recovery.module ? recovery.module + ' · ' : ''}联网重试{recovery.kind === 'project-test' ? '测试' : '构建'}
                    </button></div> : null}
                    {plugin?.loader === 'paper' && project.minecraftVersion === officialPaperCore.version ? <details className="task" onToggle={event => setShowPaper(event.currentTarget.open)}>
                      <summary>Paper 本地测试</summary>{showPaper ? <Suspense fallback={<p className="muted">正在打开</p>}>
                        <PaperServerTest projectId={project.id} buildRevision={`${tasks[0]?.id}:${tasks[0]?.status}`} readOnly={readOnly} disabled={Boolean(busy || running)}/>
                      </Suspense> : null}
                    </details> : null}
                    {maven && !readOnly ? <details className="task" onToggle={event=>setShowMavenDependency(event.currentTarget.open)}>
                      <summary>Maven 依赖</summary>{showMavenDependency ? <Suspense fallback={<p className="muted">正在打开</p>}>
                        <MavenDependency key={project.id} projectId={project.id} disabled={Boolean(busy || running)}
                          onFile={()=>void openFile({name:'pom.xml',path:'pom.xml',directory:false,size:0})}/>
                      </Suspense> : null}
                    </details> : null}
                    <div className="test-actions"><button className="text-button" disabled={Boolean(busy)||Boolean(running)} onClick={()=>void checkProject()}>检查项目</button>{canBuild&&!readOnly?<button className="text-button" disabled={Boolean(busy||running)} onClick={()=>void runProjectTask('preflight')}>{plugin?'检查插件依赖与源码':maven?'检查 Maven POM':'检查构建依赖'}</button>:null}{canBuild&&!readOnly?<button className="text-button" disabled={Boolean(busy)||Boolean(running)} onClick={()=>void runProjectTask('test')}>{retryTest?'重新运行项目测试':'运行项目测试'}</button>:null}</div>{checking?<div className="job-progress"><LoaderCircle size={17} className="spin"/><span>{checking.phase}</span><button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId:checking.id})}>取消</button></div>:null}{report?<VerificationReport report={report} onFile={file=>void openFile({name:file.split('/').pop()!,path:file,directory:false,size:0})}/>:null}{plugin?<details className="task" onToggle={event=>setShowPlugin(event.currentTarget.open)}><summary>插件描述</summary>{showPlugin?<Suspense fallback={<p className="muted">正在打开</p>}><ServerPluginProfile projectId={project.id} onFile={path=>void openFile({name:path.split('/').pop()!,path,directory:false,size:0})}/></Suspense>:null}</details>:null}<details className="task" onToggle={event=>setShowMatrix(event.currentTarget.open)}><summary>测试矩阵</summary>{showMatrix?<Suspense fallback={<p className="muted">正在打开</p>}><TestMatrix project={project} revision={tasks[0]?.id+':'+tasks[0]?.status}/></Suspense>:null}</details><div className="section-toolbar"><span>{project.kind !== 'modpack' ? '构建任务' : '构建设置'}</span><label className="check-field"><input type="checkbox" checked={offline} onChange={event => setOffline(event.target.checked)} />离线构建</label></div>{project.kind==='modpack'?<PackModules project={project} offline={offline} disabled={Boolean(busy||running)} readOnly={readOnly} revision={tasks[0]?.id+':'+tasks[0]?.status} onBuild={task=>setTasks(old=>[task,...old.filter(item=>item.id!==task.id)])} onFiles={path=>{setDirectory(path);setFilter('');setScreen('files')}}/>:null}{project.kind !== 'modpack' && !tasks.length ? <div className="empty"><Hammer size={30} /><p>{canBuild?'保存项目后即可构建':project.buildSystem?`已识别 ${project.buildSystem}，可编辑源码和检查项目`:`可编辑源码和检查项目 · ${project.minecraftVersion}`}</p></div> : null}{tasks.map(task => <article className="task" key={task.id}><div className="task-title">{task.status === 'running' ? <LoaderCircle size={18} className="spin" /> : task.status === 'completed' ? <Check size={18} /> : <CircleAlert size={18} />}<strong>{task.module?task.module+' · ':''}{phase(task)}</strong>{task.status === 'running' && task.phase !== '正在同步模块产物' ? <button className="text-button" onClick={() => { void rpc<Task>('task', { operation: 'cancel', projectId: project.id, taskId: task.id }).then(result => setTasks(old => old.map(value => value.id === task.id ? result : value))).catch(reason => setError(MESSAGE(reason))) }}>取消</button> : <small>{task.endedAt && task.status !== 'interrupted' ? Math.max(1, Math.round((Date.parse(task.endedAt) - Date.parse(task.startedAt)) / 1000)) + ' 秒' : ''}</small>}</div>{task.evidence?<p className="muted">游戏运行尚未验证</p>:null}{task.error ? <p className="task-error">{task.error}</p> : null}{task.artifacts.map(artifact => <ArtifactResult key={artifact.id} artifact={artifact}/>)}<TaskLog task={task} onLocation={({path,line})=>void openFile({name:path.split('/').pop()!,path,directory:false,size:0},undefined,{line,query:''})}/></article>)}</section>}</div>
            {!readOnly && (screen==='files'&&(canBuild||project.kind==='modpack')||screen==='tasks'&&canBuild) ? <footer className="bottom-bar"><button className="primary-button" disabled={Boolean(busy) || Boolean(running)} onClick={() => { if(project.kind!=='modpack')void build();else setScreen('tasks') }}>{busy || running ? <LoaderCircle size={17} className="spin" /> : project.kind !== 'modpack' ? <Hammer size={17} /> : <Package size={17} />}{project.kind !== 'modpack' ? running ? '构建中' : retryBuild ? '重新构建' : plugin ? '构建插件' : maven ? '构建 JAR' : '构建模组' : '导出整合包'}</button></footer> : null}
    {confirmDialog.dialog}{promptDialog.dialog}
  </section>
}
