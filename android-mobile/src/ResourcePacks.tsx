import {lazy,Suspense,useCallback,useEffect,useMemo,useState} from 'react'
import {ChevronRight,File,LoaderCircle} from 'lucide-react'
import {suggestedResourcePackFormat,type ResourceFileContent,type ResourcePackInfo,type ResourcePackValidation} from '../../src/shared/resourcePack'
import type {CuboidDimensions} from '../../src/shared/modelCuboid'
import {useConfirmDialog,usePromptDialog} from '../../src/renderer/src/components/InteractionDialogs'
import ArtifactResult from './ArtifactResult'
import ResourcePreviewThumb from './ResourcePreviewThumb'
import {BudgetedCache} from '../../src/renderer/src/lib/budgetedCache'
import {native,rpc} from './bridge'
import {waitJob} from './jobs'
import type {Artifact,Project} from './types'

type Pack = Omit<ResourcePackInfo,'files'> & {files:number}
type Page = {pack:Pack;entries:ResourcePackInfo['files'];nextOffset:number|null}
type Report = ResourcePackValidation & {truncated:boolean}
type Document = Partial<ResourceFileContent> & {projectPath?:string;kind:string}
type History = {id:string;operation:string;path:string;to?:string;at:string}
type Edit = {pack:Pack;path:string;references:number}
const editable = /\.(json|mcmeta|txt|md|lang|properties|fsh|vsh|glsl|bbmodel)$/i
const historyNames:Record<string,string> = {asset:'导入',save:'保存',move:'重命名',remove:'删除',processed_image:'图片处理',model_resize:'修改模型尺寸'}
const message = (reason:unknown) => reason instanceof Error ? reason.message : String(reason)
const ResourceImageProcessing = lazy(() => import('./ResourceImageProcessing'))
const ResourceModelPreview = lazy(() => import('./ResourceModelPreview'))

export default function ResourcePacks({project,readOnly,onFile}:{project:Project;readOnly:boolean;onFile(path:string):void}) {
  const [packs,setPacks] = useState<Pack[]>()
  const [selected,setSelected] = useState('')
  const [offset,setOffset] = useState(0)
  const [page,setPage] = useState<Page>()
  const [refresh,setRefresh] = useState(0)
  const [name,setName] = useState('')
  const [description,setDescription] = useState('')
  const [format,setFormat] = useState(() => String(suggestedResourcePackFormat(project.minecraftVersion) ?? ''))
  const [report,setReport] = useState<Report>()
  const [artifact,setArtifact] = useState<Artifact>()
  const [file,setFile] = useState<{path:string;value:Document;draft:string}>()
  const [imageTools,setImageTools] = useState(false)
  const [modelTools,setModelTools] = useState(false)
  const [history,setHistory] = useState<History[]>()
  const [notice,setNotice] = useState('')
  const [busy,setBusy] = useState(false)
  const [jobId,setJobId] = useState('')
  const [error,setError] = useState('')
  const pack = packs?.find(value=>value.id===selected)
  const thumbnails=useMemo(()=>new BudgetedCache<string,string>(256*1024,80,url=>url.length*2),[project.id,selected,refresh])
  const {confirm,dialog} = useConfirmDialog()
  const {prompt,dialog:promptDialog} = usePromptDialog()
  const dirty = Boolean(file&&file.value.text!==undefined&&file.value.text!==file.draft)

  const guard = useCallback(async()=>!busy&&(!dirty||await confirm({title:'放弃未保存的修改？',message:'已保存的资源文件会保留。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'})),[busy,dirty,confirm])
  useEffect(()=>{
    window.__modmindToolGuard=guard
    window.__modmindToolBack=()=>{
      if(!file)return false
      void guard().then(allowed=>{if(allowed)setFile(undefined)})
      return true
    }
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[guard,file])

  useEffect(() => {
    let live = true
    void rpc<{packs:Pack[];truncated:boolean}>('project',{operation:'resource_packs',projectId:project.id}).then(value=>{
      if (!live) return
      setPacks(value.packs)
      setSelected(previous=>value.packs.some(item=>item.id===previous)?previous:value.packs[0]?.id??'')
      if (value.truncated) setError('仅显示前 50 个资源包')
    }).catch(reason=>{if(live){setPacks([]);setError(message(reason))}})
    return () => {live=false}
  },[project.id,refresh])

  useEffect(() => {
    if (!pack || pack.error) return
    let live = true
    void rpc<Page>('project',{operation:'resource_pack_entries',projectId:project.id,packId:pack.id,offset}).then(value=>{
      if(live)setPage(value)
    }).catch(reason=>{if(live)setError(message(reason))})
    return () => {live=false}
  },[project.id,pack,offset])

  const choose = (packId:string) => {
    setSelected(packId);setOffset(0);setPage(undefined);setReport(undefined);setArtifact(undefined);setFile(undefined);setHistory(undefined);setError('');setNotice('')
  }
  const run = async (operation:()=>Promise<void>) => {
    setBusy(true);setError('')
    try { await operation() }
    catch (reason) { setError(message(reason)) }
    finally { setJobId('');setBusy(false) }
  }
  const added = (value:Pack) => {
    if (!value.id) return
    setPacks(previous=>[...(previous??[]).filter(item=>item.id!==value.id),value])
    choose(value.id)
    setRefresh(previous=>previous+1)
  }
  const verifyOrExport = (operation:'resource_pack_validate'|'resource_pack_export'|'resource_pack_deploy') => void run(async () => {
    const job = await rpc<{id:string}>('project',{operation,projectId:project.id,packId:selected})
    setJobId(job.id)
    const result = await waitJob(job.id,()=>{})
    if (operation==='resource_pack_validate') setReport(result)
    else if(operation==='resource_pack_export')setArtifact(result)
    else {setNotice(`已部署 ${result.path}`);setRefresh(value=>value+1)}
  })
  const open = (file:string) => {
    if (!pack) return
    void run(async()=>{
      const value = await rpc<Document>('project',{operation:'resource_pack_read',projectId:project.id,packId:pack.id,path:file})
      setImageTools(false)
      setModelTools(false)
      setFile({path:file,value,draft:value.text??''})
    })
  }
  const operation = <T,>(name:string,input:object={}) => rpc<T>('project',{operation:'resource_pack_'+name,projectId:project.id,packId:selected,...input})
  const reloadFile = async (path:string,text:string) => {
    const value=await operation<Document>('read',{path})
    setFile({path,value,draft:value.text??''});setHistory(undefined);setReport(undefined);setArtifact(undefined);setNotice(text)
    setRefresh(value=>value+1)
  }
  const reloadAfterEdit = () => {
    setFile(undefined);setOffset(0);setPage(undefined);setReport(undefined);setArtifact(undefined);setHistory(undefined);setRefresh(value=>value+1)
  }
  const addAsset = async () => {
    const directory = await prompt({title:'导入素材',inputLabel:'包内目录',value:`assets/${project.namespace}/textures/item`,confirmLabel:'选择文件'})
    if(!directory)return
    void run(async()=>{
      const result = await native<Edit>('pickResourceAsset',{projectId:project.id,packId:selected,directory})
      if(result.pack){reloadAfterEdit();setNotice('已导入 '+result.path)}
    })
  }
  const addFile = async () => {
    const path = await prompt({title:'新建资源文件',inputLabel:'包内路径',value:`assets/${project.namespace}/lang/zh_cn.json`,confirmLabel:'新建'})
    if(!path)return
    void run(async()=>{
      await operation<Edit>('save',{path,baseline:null,content:/\.(json|mcmeta)$/i.test(path)?'{}\n':''})
      reloadAfterEdit();setNotice('已新建 '+path)
    })
  }
  const rename = async () => {
    if(!file?.value.baseline||dirty)return
    const to = await prompt({title:'重命名资源',message:'包内识别到的模型、纹理或声音引用会同步更新。',inputLabel:'新路径',value:file.path,confirmLabel:'重命名'})
    if(!to||to===file.path)return
    void run(async()=>{
      const job = await operation<{id:string}>('move',{path:file.path,to,baseline:file.value.baseline,confirmed:true})
      setJobId(job.id)
      const result:Edit=await waitJob(job.id,()=>{})
      reloadAfterEdit();setNotice(`已重命名 · 更新 ${result.references} 处引用`)
    })
  }
  const remove = async () => {
    if(!file?.value.baseline||dirty||!await confirm({title:'删除此资源？',message:file.path,detail:'可在资源历史中撤销。校验可定位其余文件中的引用。',confirmLabel:'删除资源',tone:'danger'}))return
    void run(async()=>{
      await operation('remove',{path:file.path,baseline:file.value.baseline,confirmed:true})
      reloadAfterEdit();setNotice('已删除资源')
    })
  }
  const undo = async (record:History) => {
    if(!await confirm({title:'撤销这次资源修改？',message:record.path,confirmLabel:'撤销修改'}))return
    void run(async()=>{
      await operation('undo',{historyId:record.id,confirmed:true})
      reloadAfterEdit();setNotice('已恢复资源文件及其引用')
    })
  }
  const replaceImage = async (previewId:string) => {
    if(!file?.value.baseline||!await confirm({title:'替换原图？',message:file.path,detail:'资源路径和引用会保留。可在资源历史中撤销。',confirmLabel:'替换原图'}))return
    void run(async()=>{
      await operation('image_replace',{previewId,baseline:file.value.baseline,confirmed:true})
      await reloadFile(file.path,'已保存到原图')
      setImageTools(false)
    })
  }
  const resizeModel = (dimensions:CuboidDimensions) => {
    if(!file?.value.baseline||dirty)return
    void run(async()=>{
      await operation('model_resize',{path:file.path,baseline:file.value.baseline,dimensions})
      await reloadFile(file.path,'已保存模型尺寸')
    })
  }

  if(file)return <div className="panel-scroll data-packs">
    <div className="section-toolbar">
      <button className="text-button" disabled={busy} onClick={()=>void guard().then(allowed=>{if(allowed)setFile(undefined)})}>返回资源包</button>
      {file.value.projectPath ? <button className="text-button" disabled={busy} onClick={()=>void guard().then(allowed=>{if(allowed)onFile(file.value.projectPath!)})}>{file.value.kind==='text'?'打开项目文件':'预览文件'}</button> : null}
    </div>
    <p className="data-pack-entry-name" style={{overflowWrap:'anywhere'}}>{file.path}</p>
    {/^(?:[a-z0-9_.-]+\/)?assets\/[^/]+\/models\/.+\.json$/i.test(file.path)?<button className="text-button" disabled={busy||dirty} aria-expanded={modelTools} onClick={()=>setModelTools(value=>!value)}>{modelTools?'关闭模型预览':'模型预览'}</button>:null}
    {modelTools&&!dirty?<Suspense fallback={<div className="resource-model-stage" aria-busy="true"/>}>
      <ResourceModelPreview key={file.path+':'+file.value.baseline} projectId={project.id} packId={selected} path={file.path} onOpen={path=>void guard().then(allowed=>{if(allowed)open(path)})} editor={!readOnly&&!file.value.readOnly&&file.value.baseline&&file.value.text!==undefined?{content:file.value.text,busy,save:resizeModel}:undefined}/>
    </Suspense>:null}
    {file.value.text!==undefined ? <form onSubmit={event=>{event.preventDefault();void run(async()=>{
      await operation('save',{path:file.path,baseline:file.value.baseline,content:file.draft})
      const value = await operation<Document>('read',{path:file.path})
      setFile({path:file.path,value,draft:value.text??''});setHistory(undefined);setReport(undefined);setArtifact(undefined);setNotice('已保存')
    })}}>
      <label className="field">文件内容<textarea rows={12} value={file.draft} readOnly={readOnly||file.value.readOnly||!editable.test(file.path)} disabled={busy} onChange={event=>setFile({...file,draft:event.target.value})}/></label>
      {!readOnly&&!file.value.readOnly&&editable.test(file.path) ? <button className="primary-button" disabled={busy||!dirty||!file.value.baseline}>保存</button> : null}
    </form> : !file.value.projectPath?<p className="muted">导入可编辑副本后查看此文件。</p>:null}
    {imageTools?<Suspense fallback={<p className="muted" role="status">正在打开图片处理</p>}>
      <ResourceImageProcessing key={file.path} projectId={project.id} packId={selected} namespace={project.namespace} path={file.path} busy={busy} run={run} setJob={setJobId} saved={path=>{reloadAfterEdit();setNotice('已另存 '+path)}} replace={previewId=>void replaceImage(previewId)}/>
    </Suspense>:null}
    {!readOnly&&file.value.baseline&&!file.value.readOnly&&file.path!=='pack.mcmeta' ? <div className="test-actions">
      {file.path.endsWith('.png')?<button className="text-button" disabled={busy} aria-expanded={imageTools} onClick={()=>setImageTools(value=>!value)}>图片处理</button>:null}
      <button className="text-button" disabled={busy||dirty} onClick={()=>void rename()}>重命名</button>
      <button className="text-button danger" disabled={busy||dirty} onClick={()=>void remove()}>删除</button>
    </div> : null}
    {jobId ? <div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId}).catch(reason=>setError(message(reason)))}>取消</button></div> : null}
    {notice ? <p role="status" className="muted">{notice}</p> : null}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    {dialog}{promptDialog}
  </div>

  return <div className="panel-scroll data-packs">
    <label className="field">资源包<select value={selected} disabled={busy||!packs?.length} onChange={event=>choose(event.target.value)}>
      {!packs?.length ? <option value="">{packs?'还没有资源包':'正在读取'}</option> : null}
      {packs?.map(value=><option key={value.id} value={value.id}>{value.name}</option>)}
    </select></label>
    {!readOnly ? <>
      <button className="text-button" disabled={busy} onClick={()=>void run(async()=>added(await native<Pack>('pickResourcePack',{projectId:project.id})))}>导入资源包 ZIP</button>
      <details><summary>新建资源包</summary>
        <form onSubmit={event=>{event.preventDefault();const details=event.currentTarget.closest('details');void run(async()=>{
          added(await rpc<Pack>('project',{operation:'resource_pack_create',projectId:project.id,name,description,packFormat:Number(format)}))
          setName('');setDescription('');details?.removeAttribute('open')
        })}}>
          <label className="field">名称<input required value={name} maxLength={80} disabled={busy} onChange={event=>setName(event.target.value)}/></label>
          <label className="field">描述<input value={description} maxLength={4000} disabled={busy} onChange={event=>setDescription(event.target.value)}/></label>
          <label className="field">格式版本<input type="number" required min={1} max={10000} value={format} disabled={busy} onChange={event=>setFormat(event.target.value)}/></label>
          <button className="secondary-button" disabled={busy||!name.trim()||!format}>创建资源包</button>
        </form>
      </details>
    </> : null}
    {pack?.error ? <p className="inline-error" role="alert">{pack.error}</p> : null}
    {pack && !pack.error ? <>
      <p className="muted">{pack.packFormat ? `格式 ${pack.packFormat}` : '未声明格式'} · {pack.files} 个文件{pack.readOnly?' · ZIP':''}</p>
      <div className="test-actions">
        <button className="text-button" disabled={busy} onClick={()=>verifyOrExport('resource_pack_validate')}>校验</button>
        {!readOnly && pack.origin!=='project' ? <button className="text-button" disabled={busy} onClick={()=>verifyOrExport('resource_pack_export')}>生成 ZIP</button> : null}
        {!readOnly&&project.kind==='modpack'&&!pack.origin ? <button className="text-button" disabled={busy} onClick={()=>verifyOrExport('resource_pack_deploy')}>部署到整合包</button> : null}
      </div>
      {!readOnly&&!pack.readOnly ? <div className="test-actions">
        <button className="text-button" disabled={busy} onClick={()=>void addFile()}>新建文件</button>
        <button className="text-button" disabled={busy} onClick={()=>void addAsset()}>导入素材</button>
        <button className="text-button" disabled={busy} onClick={()=>history?setHistory(undefined):void run(async()=>setHistory((await operation<{entries:History[]}>('history')).entries))}>资源历史</button>
      </div> : null}
      {history ? <div className="file-list">
        {!history.length ? <p className="muted">暂无可撤销的修改</p> : null}
        {history.map((record,index)=><div className="restore-row" key={record.id}>
          <span><strong>{historyNames[record.operation]} · {record.path}</strong><small>{new Date(record.at).toLocaleString()}</small></span>
          {index===0 ? <button className="text-button" disabled={busy} onClick={()=>void undo(record)}>撤销修改</button> : null}
        </div>)}
      </div> : null}
      {artifact ? <ArtifactResult key={artifact.id} artifact={artifact} label="资源包 ZIP"/> : null}
      {report ? <details open className="data-pack-report"><summary>{report.success?'静态校验完成':'发现资源错误'} · {report.checked} 个文件</summary>
        {report.issues.map((issue,index)=><div key={index} className={issue.severity==='error'?'inline-error':'muted'}>
          {issue.path !== 'pack.mcmeta' || page?.entries.some(file=>file.path===issue.path) ? <button className="text-button" disabled={busy} onClick={()=>open(issue.path)}>{issue.path}</button> : <strong>{issue.path}</strong>}
          <p>{issue.message}</p>
        </div>)}
        {report.truncated ? <p className="muted">仅显示前 60 条结果</p> : null}
      </details> : null}
      <div className="file-list" aria-busy={!page}>
        {page?.entries.map(entry=><button className="file-row search-result" key={entry.path} disabled={busy} onClick={()=>open(entry.path)}>{entry.kind==='image'&&/\.png$/i.test(entry.path)?<ResourcePreviewThumb projectId={project.id} packId={selected} path={entry.path} cache={thumbnails}/>:<File size={18}/>}<span>{entry.path}</span><ChevronRight size={16}/></button>)}
        {page && !page.entries.length ? <p className="muted">暂无资源文件</p> : null}
        {offset || page?.nextOffset!=null ? <div className="section-toolbar">
          <button className="text-button" disabled={!offset||busy} onClick={()=>{setPage(undefined);setOffset(offset-50)}}>上一页</button>
          <button className="text-button" disabled={page?.nextOffset==null||busy} onClick={()=>{if(page?.nextOffset!=null){setOffset(page.nextOffset);setPage(undefined)}}}>下一页</button>
        </div> : null}
      </div>
    </> : null}
    {busy ? <div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><span>正在处理</span>{jobId ? <button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId}).catch(reason=>setError(message(reason)))}>取消</button> : null}</div> : null}
    {notice ? <p className="muted" role="status">{notice}</p> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {dialog}{promptDialog}
  </div>
}
