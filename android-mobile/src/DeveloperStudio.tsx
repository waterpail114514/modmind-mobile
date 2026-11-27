import {lazy,Suspense,useEffect,useState} from 'react'
import {native,rpc} from './bridge'
import type {Artifact} from './types'
import ArtifactResult from './ArtifactResult'
import ExtensionDebugger from './ExtensionDebugger'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {FeaturePluginManifest} from '../../src/shared/featurePlugins'
import PackageConfiguration from '../../src/renderer/src/components/developer/PackageConfiguration'
const CodeEditor=lazy(()=>import('./CodeEditor'))
type Project={extension:string;name:string;kind:'feature'|'studio';sourceMode?:string;files?:{path:string;readOnly:boolean;bytes:number}[]}
type FileDoc={path:string;content:string;revision:string}
type Draft=FileDoc&{projectId:string;extension:string}
const draftKey='modmind.mobile.extension-drafts'
function drafts():Draft[]{try{return JSON.parse(localStorage.getItem(draftKey)||'[]')}catch{return []}}
type Checkpoint={id:string;path:string;revision:string}
export default function DeveloperStudio({projectId,onDraft}:{projectId:string;onDraft:(value:string)=>boolean}){
  const confirm=useConfirmDialog()
  const [checkpoint,setCheckpoint]=useState<Checkpoint|null>(null)
  const [items,setItems]=useState<Project[]>([]),[project,setProject]=useState<Project>(),[doc,setDoc]=useState<FileDoc>(),[text,setText]=useState('')
  const [id,setId]=useState(''),[name,setName]=useState(''),[kind,setKind]=useState<'feature'|'studio'>('feature'),[source,setSource]=useState('')
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState(''),[artifact,setArtifact]=useState<Artifact>()
  const [memoryOnly,setMemoryOnly]=useState(false)
  const [form,setForm]=useState(true)
  const [previewPage,setPreviewPage]=useState(''),[narrow,setNarrow]=useState(false),[previewDark,setPreviewDark]=useState(document.documentElement.dataset.themeMode==='dark')
  const [previewPages,setPreviewPages]=useState<{id:string;label:string}[]>([])
  const [builtManifest,setBuiltManifest]=useState<FeaturePluginManifest>()
  const [assetPath,setAssetPath]=useState(''),[assetSource,setAssetSource]=useState(''),[assetInfo,setAssetInfo]=useState<{revision:string|null;bytes:number}>()
  useEffect(()=>{
    window.__modmindToolGuard=async()=>!busy&&!memoryOnly
    return()=>{delete window.__modmindToolGuard}
  },[busy,memoryOnly])
  const call=<T,>(operation:string,fields={})=>rpc<T>('project',{projectId,operation,...fields})
  const list=async()=>setItems((await call<{projects:Project[]}>('developer_list')).projects)
  useEffect(()=>{void list().catch(e=>setError(e.message))},[projectId])
  async function run(action:()=>Promise<void>){setBusy(true);setError('');setNotice('');try{await action()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}}
  function store(next:string,selected:Project,file:FileDoc){
    const rest=drafts().filter(row=>!(row.projectId===projectId&&row.extension===selected.extension&&row.path===file.path))
    const updated=next===file.content?rest:[{...file,content:next,extension:selected.extension,projectId},...rest]
    if(updated.length>8)throw Error('已有八个未保存草稿，请先保存其中一个')
    localStorage.setItem(draftKey,JSON.stringify(updated))
  }
  function edit(next:string){
    if(!doc||!project)return
    setText(next);setArtifact(undefined)
    try{store(next,project,doc);setError('');setMemoryOnly(false)}catch(e){setError(String(e));setMemoryOnly(true)}
  }
  async function openFile(selected:Project,file:string){
    if(memoryOnly)throw Error('本机草稿空间已满，请先保存当前文件')
    const [saved,history]=await Promise.all([call<FileDoc>('developer_read',{extension:selected.extension,path:file}),
      call<{checkpoint:Checkpoint|null}>('developer_checkpoint_read',{extension:selected.extension})])
    setCheckpoint(history.checkpoint)
    const local=drafts().find(row=>row.projectId===projectId&&row.extension===selected.extension&&row.path===file)
    setDoc(local&&local.revision!==saved.revision?{...saved,revision:local.revision}:saved)
    setText(local?.content??saved.content);setArtifact(undefined)
    if(local)setNotice(local.revision===saved.revision?'已恢复本机草稿':'原文件已变化，草稿可另存')
  }
  async function select(selected:Project){if(memoryOnly)throw Error('请先保存当前开发文件');setProject(selected);setDoc(undefined);setText('');setAssetInfo(undefined);setAssetPath('');setAssetSource('');await list();await openFile(selected,'manifest.json')}
  async function save(copy:boolean){
    if(!doc||!project)return
    const to=copy?doc.path.replace(/(\.[^/.]+)?$/,(_,ext)=>'-draft-'+Date.now()+(ext||'')):doc.path
    const saved=await call<FileDoc>('developer_write',{extension:project.extension,path:to,revision:copy?null:doc.revision,content:text})
    store(doc.content,project,doc);setMemoryOnly(false)
    const refreshed=await call<Project>('developer_open',{extension:project.extension})
    setProject(refreshed);setDoc(saved);setText(saved.content);setNotice(copy?'已保留草稿副本':'开发文件已保存')
  }
  const readOnly=project?.files?.find(f=>f.path===doc?.path)?.readOnly
  async function changeCheckpoint(mode:'save'|'restore'){
    if(!doc||!project||doc.content!==text)return
    if(mode==='restore'||checkpoint&&checkpoint.path!==doc.path){
      if(!await confirm.confirm({title:mode==='restore'?'恢复当前文件？':'替换此扩展的文件恢复点？',
        message:mode==='restore'?doc.path:checkpoint!.path+' → '+doc.path,
        confirmLabel:mode==='restore'?'恢复文件':'替换恢复点'}))return
    }
    await call('developer_checkpoint_write',{mode,extension:project.extension,path:doc.path,revision:doc.revision,previous:checkpoint?.id??null,confirmed:true})
    await openFile(project,doc.path)
    setNotice(mode==='save'?'已保存文件恢复点':'已恢复开发文件')
  }
  return <div className="developer-studio">
    {items.length>0&&<label className="field">打开扩展工程<select value={project?.extension??''} disabled={busy} onChange={e=>void run(async()=>select(await call<Project>('developer_open',{extension:e.target.value})))}><option value="" disabled>选择工程</option>{items.map(p=><option key={p.extension} value={p.extension}>{p.name} · {p.extension}</option>)}</select></label>}
    <details open={!items.length||undefined}><summary>新建或导入扩展</summary>
      <label className="field">扩展类型<select value={kind} onChange={e=>setKind(e.target.value as typeof kind)}><option value="feature">功能包</option><option value="studio">工作台包</option></select></label>
      <label className="field">扩展名称<input value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label>
      <label className="field">包标识<input value={id} maxLength={64} autoCapitalize="none" onChange={e=>setId(e.target.value)}/></label>
      <button disabled={busy||!name||!id} onClick={()=>void run(async()=>select(await call<Project>('developer_create',{extension:id,name,kind})))}>创建开发工程</button>
      <label className="field">已有扩展包<input value={source} placeholder="项目中的 .mmfeature 或 .mmstudio" onChange={e=>setSource(e.target.value)}/></label>
      <button disabled={busy} onClick={()=>void run(async()=>{const picked=await native<{path?:string}>('pickAsset',{projectId,directory:''});if(picked.path)setSource(picked.path)})}>从手机选包</button>
      <button disabled={busy||!source} onClick={()=>void run(async()=>select(await call<Project>('developer_import',{source})))}>导入为开发副本</button>
    </details>
    {project&&<label className="field">开发文件<select value={doc?.path??''} disabled={busy} onChange={e=>void run(()=>openFile(project,e.target.value))}><option disabled value="">选择文件</option>{project.files?.filter(f=>f.bytes<=256*1024&&/\.(json|tsx?|jsx?|cjs|css|md|txt|svg|html)$/i.test(f.path)).map(f=><option key={f.path}>{f.path}</option>)}</select></label>}
    {doc&&<>{doc.path==='manifest.json'&&<div className="test-actions"><button aria-pressed={form} onClick={()=>setForm(true)}>清单表单</button><button aria-pressed={!form} onClick={()=>setForm(false)}>清单源码</button></div>}
      {doc.path==='manifest.json'&&form?<PackageConfiguration content={text} readOnly={busy} onChange={edit}/>:<Suspense fallback={null}><CodeEditor key={doc.path} value={text} onChange={edit} file={doc.path} dark={document.documentElement.dataset.themeMode==='dark'} readOnly={busy||readOnly===true} eol={doc.content.includes('\r\n')?'\r\n':'\n'}/></Suspense>}
      {!readOnly&&<div className="test-actions"><button disabled={busy||text===doc.content} onClick={()=>void run(()=>save(false))}>保存开发文件</button>
        {text!==doc.content&&<button disabled={busy} onClick={()=>void run(()=>save(true))}>另存草稿副本</button>}</div>}
      {project&&!readOnly&&<details><summary>开发会话与恢复点</summary>
        {checkpoint&&<p>{checkpoint.path} · {checkpoint.revision.slice(0,12)}</p>}
        <div className="test-actions"><button disabled={busy||text!==doc.content} onClick={()=>void run(()=>changeCheckpoint('save'))}>保存文件恢复点</button>
          {checkpoint?.path===doc.path&&<button disabled={busy||text!==doc.content||checkpoint.revision===doc.revision} onClick={()=>void run(()=>changeCheckpoint('restore'))}>从恢复点撤销</button>}
          <button disabled={busy||text!==doc.content} onClick={()=>{if(!onDraft('扩展开发工程 '+project.extension+'，文件 '+doc.path+'，已保存修订 '+doc.revision+'。请先用 developer_read 读取这个文件；修改前请保留文件恢复点。'))setError('请先打开工作台会话')}}>加入工作台草稿</button>
        </div></details>}
      {project&&doc.path==='manifest.json'&&<button disabled={busy||text!==doc.content} onClick={()=>void run(async()=>{
        setArtifact(undefined)
        const result=await call<{artifact:Artifact}>('developer_export',{extension:project.extension,revision:doc.revision})
        const manifest=JSON.parse(doc.content),pages=[...(manifest.views??[]),...(manifest.settings??[])]
        setBuiltManifest(manifest)
        setPreviewPages(pages);setPreviewPage(pages[0]?.id??'');setArtifact(result.artifact)
      })}>{project.sourceMode==='package'?'重新导出扩展包':'检查类型并构建扩展包'}</button>}
    </>}
    {project&&<details><summary>扩展资源文件</summary>
      <label className="field">目标资源<input placeholder="assets/icon.png" value={assetPath} onChange={e=>{setAssetPath(e.target.value);setAssetInfo(undefined)}}/></label>
      <label className="field">资源来源<input placeholder="项目内文件路径" value={assetSource} onChange={e=>setAssetSource(e.target.value)}/></label>
      <button disabled={busy} onClick={()=>void run(async()=>{const picked=await native<{path?:string}>('pickAsset',{projectId,directory:''});if(picked.path){setAssetSource(picked.path);if(!assetPath){setAssetPath('assets/'+picked.path.split('/').pop());setAssetInfo(undefined)}}})}>从手机选择资源</button>
      <button disabled={busy||!assetPath} onClick={()=>void run(async()=>setAssetInfo(await call('developer_asset_info',{extension:project.extension,path:assetPath})))}>核对目标资源</button>
      {assetInfo&&<><p>{assetInfo.revision?'当前 '+assetInfo.bytes+' 字节 · '+assetInfo.revision.slice(0,12):'新资源'}</p>
        <button disabled={busy||!assetSource} onClick={()=>void run(async()=>{setAssetInfo(await call('developer_asset_replace',{extension:project.extension,path:assetPath,source:assetSource,revision:assetInfo.revision}));setProject(await call('developer_open',{extension:project.extension}));setArtifact(undefined);setNotice('扩展资源已保存')})}>保存扩展资源</button></>}
    </details>}
    {artifact&&<><ArtifactResult artifact={artifact}/>
      {project&&builtManifest&&<ExtensionDebugger key={artifact.id} artifact={artifact} extension={project.extension} manifest={builtManifest}/>}
      {previewPages.length>0&&<details><summary>扩展页面预览</summary>
        {previewPages.length>1&&<label className="field">预览页面<select value={previewPage} onChange={e=>setPreviewPage(e.target.value)}>{previewPages.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>}
        <label className="field">预览宽度<select value={narrow?'320':'fit'} onChange={e=>setNarrow(e.target.value==='320')}><option value="fit">适应屏幕</option><option value="320">320 px</option></select></label>
        <label className="field">预览主题<select value={previewDark?'dark':'light'} onChange={e=>setPreviewDark(e.target.value==='dark')}><option value="light">浅色</option><option value="dark">深色</option></select></label>
        <button disabled={busy} onClick={()=>void run(async()=>{await native('extensionPreview',{projectId,artifactId:artifact.id,page:previewPage,dark:previewDark,narrow})})}>打开独立预览</button>
      </details>}</>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert" className="inline-error">{error}</p>}{confirm.dialog}
  </div>
}
