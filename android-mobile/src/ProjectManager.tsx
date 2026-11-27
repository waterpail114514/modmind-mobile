import {lazy,Suspense,useEffect,useState} from 'react'
import {Archive,Box,ChevronDown,Coffee,Download,FolderCode,GitCompare,GitPullRequest,History,Laptop,Layers3,LoaderCircle,Pencil,Plug,Share2,Trash2} from 'lucide-react'
import {native,rpc} from './bridge'
import type {Project} from './types'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {size,waitJob} from './jobs'
import type {SnapshotComparisonPage} from '../shared/snapshotComparison'
import { mobilePluginTarget } from '../shared/serverPlugin'
import { mobileFabricTarget } from '../shared/fabricTargets'
import ProjectSetup from './ProjectSetup'

type RecoveryPoint = {id:string;label:string;createdAt:string;files:number;bytes:number}
type RecoveryInfo = {points:RecoveryPoint[];bytes:number;limit:number;freeBytes:number;maxPerProject:number;automatic:boolean}
const recoveryPageSize=2
const SnapshotComparison=lazy(()=>import('./SnapshotComparison'))
const JavaRoles=lazy(()=>import('./JavaRoles'))
const FabricMigration=lazy(()=>import('./FabricMigration'))
const projectTypes={mod:{label:'模组',icon:Box},modpack:{label:'整合包',icon:Layers3},'server-plugin':{label:'插件',icon:Plug}}

export default function ProjectManager({project,onChanged,onRemoved,onForgetRecent,onOpenMigration,transferTargets=[],onTransfer}:{
  project:Project;onChanged(project:Project):void;onRemoved():void;onForgetRecent?():void;onOpenMigration(project:Project):void;
  transferTargets?:{id:string;name:string}[];onTransfer?(deviceId?:string):void
}){
  const [name,setName]=useState(project.name),[info,setInfo]=useState<RecoveryInfo>(),[scan,setScan]=useState<any>(),[error,setError]=useState(''),[notice,setNotice]=useState(''),[job,setJob]=useState<any>(),[busy,setBusy]=useState(false),confirm=useConfirmDialog()
  const [query,setQuery]=useState(''),[page,setPage]=useState(0),[selection,setSelection]=useState<string[]>([])
  const [preview,setPreview]=useState<RecoveryPoint>()
  const [showJava,setShowJava]=useState(false)
  const [showMigration,setShowMigration]=useState(false)
  const [editingName,setEditingName]=useState(false)
  const [showPoints,setShowPoints]=useState(false)
  const [choosingTransfer,setChoosingTransfer]=useState(false)
  const {label:kind,icon:ProjectIcon}=projectTypes[project.kind]
  const points=info?.points??[]
  const matches=points.filter(point=>point.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const lastPage=Math.max(0,Math.ceil(matches.length/recoveryPageSize)-1)
  const visiblePage=Math.min(page,lastPage)
  const visiblePoints=matches.slice(visiblePage*recoveryPageSize,(visiblePage+1)*recoveryPageSize)
  const selected=selection.filter(id=>points.some(point=>point.id===id))
  const refreshPoints=async()=>setInfo(await rpc<RecoveryInfo>('project',{operation:'snapshots',projectId:project.id}))
  const refreshScan=async()=>setScan(await rpc('project',{operation:'scan',projectId:project.id}))
  useEffect(()=>{
    void Promise.all([refreshPoints(),refreshScan()]).catch(e=>setError(e.message))
  },[project.id])
  const action=async(operation:string,extra:object={},archiveTarget:'export'|'share'='export')=>{
    setBusy(true);setError('');setNotice('')
    try{
      let result=await rpc<any>('project',{operation,projectId:project.id,...extra})
      if(result.status==='running'){setJob(result);result=await waitJob(result.id,setJob)}
      if(operation==='archive'){
        await native(archiveTarget,{artifactId:result.id})
        setNotice(archiveTarget==='share'?'已打开系统分享':'已保存到下载/ModMind')
      }else if(operation==='rename'){
        onChanged(result);setNotice('显示名已保存')
      }else if(operation==='delete'){
        onRemoved()
      }else{
        await refreshPoints()
        if(operation==='restore_snapshot')await refreshScan()
        if(operation==='remove_snapshots'){
          setSelection(result.retained)
          setNotice('已移除 '+result.removed.length+' 个恢复点'+(result.retained.length?'，'+result.retained.length+' 个保留':''))
        }else setNotice('已完成')
      }
      return true
    }catch(e){
      setError((e as Error).message)
      if(operation==='remove_snapshots')await refreshPoints().catch(()=>{})
    }finally{setBusy(false);setJob(undefined)}
  }
  const confirmArchive=async(target:'export'|'share')=>{
    if(busy||!scan)return
    const label=target==='share'?'分享':'导出'
    const location=target==='share'?'由你在系统分享面板选择接收应用。':'源码 ZIP 会保存到下载/ModMind。'
    if(await confirm.confirm({title:label+'完整项目源码？',message:'包含源码、配置和资源，排除构建缓存、游戏运行时及账号会话。当前文件约 '+size(scan.bytes)+'。'+location,confirmLabel:label+'源码 ZIP'}))
      await action('archive',{},target)
  }
  const removeSelected=async()=>{
    if(!selected.length||busy)return
    if(await confirm.confirm({title:'移除选中的恢复点？',message:'将移除 '+selected.length+' 个恢复点，当前项目文件保留。',confirmLabel:'移除所选恢复点',tone:'danger'}))
      await action('remove_snapshots',{snapshotIds:selected,confirmed:true})
  }
  const restore=async(report:SnapshotComparisonPage)=>{
    if(busy||preview?.id!==report.snapshotId)return
    if(await confirm.confirm({title:'恢复所保存的编辑文件？',message:'将补回 '+report.counts.add+' 个文件，替换 '+report.counts.replace+' 个文件。当前内容会先建立恢复点，其他文件继续保留。',confirmLabel:'确认恢复'})){
      if(await action('restore_snapshot',{snapshotId:report.snapshotId,revision:report.revision,confirmed:true}))setPreview(undefined)
    }
  }
  const status=<>
    {busy?<div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><span>{job?.phase||'正在处理'}</span>{job?<button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId:job.id}).catch(e=>setError(e.message))}>取消</button>:null}</div>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}{notice?<p className="inline-notice" role="status">{notice}</p>:null}
    {confirm.dialog}
  </>
  if(preview)return <div className="panel-scroll project-manage">
    <Suspense fallback={<div className="loading-row">正在打开比较</div>}>
      <SnapshotComparison key={preview.id} projectId={project.id} point={preview} busy={busy} back={()=>{setPreview(undefined);setError('')}} restore={report=>void restore(report)}/>
    </Suspense>
    {status}
  </div>
  return <div className="panel-scroll project-manage">
    <section className="manage-card manage-identity" aria-label="项目信息">
      <div className="manage-heading">
        <span className="manage-project-icon"><ProjectIcon size={22}/></span>
        <div className="manage-copy">
          <h3>{project.name}</h3>
          <small>{[kind,project.minecraftVersion].filter(Boolean).join(' · ')}</small>
          <small>{project.namespace}</small>
        </div>
        <button type="button" className="icon-button" aria-label="重命名项目" aria-expanded={editingName} disabled={busy}
          onClick={()=>{setName(project.name);setEditingName(!editingName)}}><Pencil size={18}/></button>
      </div>
      {editingName?<form onSubmit={async e=>{e.preventDefault();if(await action('rename',{name}))setEditingName(false)}}>
        <label className="field">项目显示名<input autoFocus value={name} maxLength={100} onChange={e=>setName(e.target.value)} disabled={busy}/></label>
        <div className="manage-actions">
          <button type="button" className="text-button" disabled={busy} onClick={()=>setEditingName(false)}>取消</button>
          <button className="primary-button" disabled={busy||!name.trim()||name===project.name}>保存名称</button>
        </div>
      </form>:null}
    </section>
    {status}
    {onTransfer?<section className="manage-card" aria-label="传输项目">
      <button className="secondary-button" aria-expanded={transferTargets.length>1?choosingTransfer:undefined}
        onClick={()=>transferTargets.length<=1?onTransfer(transferTargets[0]?.id):setChoosingTransfer(value=>!value)}>
        <Laptop size={17}/>将该项目转到电脑
      </button>
      {choosingTransfer?transferTargets.map(device=><button className="text-button" key={device.id} onClick={()=>onTransfer(device.id)}>{device.name}</button>):null}
    </section>:null}
    <section className="manage-card" aria-label="项目源码">
      <div className="manage-heading"><FolderCode size={20}/><div className="manage-copy">
        <h3>项目源码</h3><small>{scan?scan.files+' 个文件 · '+size(scan.bytes):error?'暂不可用':'正在读取'}</small>
      </div></div>
      <div className="manage-actions">
        <button className="secondary-button" aria-label="导出项目源码" disabled={busy||!scan} onClick={()=>void confirmArchive('export')}><Download size={16}/>导出源码</button>
        <button className="secondary-button" disabled={busy||!scan} onClick={()=>void confirmArchive('share')}><Share2 size={16}/>分享源码</button>
      </div>
    </section>
    <section className="manage-card" aria-label="恢复点">
      <div className="manage-heading"><History size={20}/><div className="manage-copy">
        <h3>恢复点</h3><small>{info?points.length+' 个 · '+size(info.bytes):error?'暂不可用':'正在读取'}</small>
      </div></div>
      <label className="manage-option"><span>AI 修改前自动创建</span><input type="checkbox" aria-label="AI 修改前创建恢复点" checked={info?.automatic??true} disabled={busy||!info} onChange={e=>{void action('recovery_settings',{automatic:e.target.checked})}}/></label>
      <div className="manage-actions">
        <button className="secondary-button" disabled={busy||!info} onClick={async()=>{if(await action('snapshot',{label:'手动恢复点'}))setShowPoints(true)}}>创建恢复点</button>
      </div>
      {points.length?<details open={showPoints} onToggle={event=>setShowPoints(event.currentTarget.open)}>
      <summary>查看恢复点</summary>
      <label className="field">搜索恢复点<input value={query} maxLength={80} onChange={event=>{setQuery(event.target.value);setPage(0)}}/></label>
      <div className="restore-list">{visiblePoints.map(point=><div className="restore-row" key={point.id}>
        <input type="checkbox" aria-label={'选择恢复点 '+point.label+' '+point.id} checked={selected.includes(point.id)} disabled={busy} onChange={event=>setSelection(current=>event.target.checked?[...current,point.id]:current.filter(id=>id!==point.id))}/>
        <span><strong>{point.label}</strong><small>{new Date(point.createdAt).toLocaleString()} · {point.files} 个文件 · {size(point.bytes)}</small></span>
        <button className="icon-button" aria-label={'比较恢复点 '+point.label} disabled={busy} onClick={()=>{setPreview(point);setError('');setNotice('')}}><GitCompare size={17}/></button>
      </div>)}</div>
      {!matches.length?<p className="muted">没有匹配的恢复点</p>:null}
      {lastPage>0?<div className="section-toolbar">
        <button className="text-button" disabled={visiblePage===0} onClick={()=>setPage(visiblePage-1)}>上一页</button>
        <span>{visiblePage+1} / {lastPage+1}</span>
        <button className="text-button" disabled={visiblePage===lastPage} onClick={()=>setPage(visiblePage+1)}>下一页</button>
      </div>:null}
      <button className="text-button danger" disabled={busy||!selected.length} onClick={()=>void removeSelected()}>移除所选{selected.length?' · '+selected.length:''}</button>
      </details>:null}
      {info?<details><summary>恢复范围与容量</summary>
        <p className="muted">每个项目最多 {info.maxPerProject} 个。恢复点可保存文本和不超过 4 MiB 的 PNG。相同文件只计一次，达到上限时会清理较旧的恢复点。</p>
        <p className="muted">已用 {size(info.bytes)} / {size(info.limit)} · 手机可用 {size(info.freeBytes)}</p>
      </details>:null}
    </section>
    <section className="manage-card manage-tools" aria-label="项目工具">
      <ProjectSetup key={project.namespace+':'+Boolean(project.mobileDraft)} project={project} onChanged={onChanged}/>
      <details onToggle={event=>setShowJava(event.currentTarget.open)}>
        <summary><Coffee size={19}/><span>Java 运行环境</span><ChevronDown size={16}/></summary>
        {showJava?<Suspense fallback={<p className="muted">正在检查 Java 和可用空间</p>}><JavaRoles key={project.id} projectId={project.id}/></Suspense>:null}
      </details>
      {!project.buildSystem&&(project.kind==='mod'&&mobileFabricTarget(project.loader,project.minecraftVersion)||project.kind==='server-plugin'&&project.loader!=='velocity'&&mobilePluginTarget(project.loader,project.minecraftVersion))?<details onToggle={event=>{if(event.currentTarget.open)setShowMigration(true)}}>
        <summary><GitPullRequest size={19}/><span>版本迁移</span><ChevronDown size={16}/></summary>
        {showMigration?<Suspense fallback={<p className="muted">正在打开版本迁移</p>}><FabricMigration key={project.id} project={project} onOpenCopy={onOpenMigration}/></Suspense>:null}
      </details>:null}
    </section>
    <div className="manage-utilities">
      {onForgetRecent?<button className="text-button" disabled={busy} onClick={()=>{onForgetRecent();setNotice('已从最近移除')}}><Archive size={16}/>从最近移除</button>:null}
      <button className="text-button danger" disabled={busy} onClick={()=>{void confirm.confirm({title:'将「'+project.name+'」移入回收站？',message:'可在设置里的「项目回收站」恢复，恢复后仍关联原来的对话和恢复点。下载目录的导出文件保留。',confirmLabel:'移入回收站',tone:'danger'}).then(ok=>{if(ok)void action('delete',{confirmed:true})})}}><Trash2 size={16}/>删除项目</button>
    </div>
  </div>
}
