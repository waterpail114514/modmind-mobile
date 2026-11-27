import { lazy, Suspense, useEffect, useState } from 'react'
import { FolderOpen, Hammer, LoaderCircle, Plus } from 'lucide-react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { rpc } from './bridge'
import { waitJob } from './jobs'
import { chooseBuildMode } from './buildPreparation'
import type { Project, Task } from './types'
const PackModuleAssociation=lazy(()=>import('./PackModuleAssociation'))

const sides = { both: '双端', client: '客户端', server: '服务端' }
type Side = keyof typeof sides
type Module = { name: string; namespace: string; side: Side | 'unknown'; path: string; state: 'source' | 'built' | 'unavailable'; detail?: string }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const options = Object.entries(sides).map(([value, label]) => <option value={value} key={value}>{label}</option>)

export default function PackModules({ project, offline, disabled, readOnly=false, revision, onBuild, onFiles }: {
  project: Project; offline: boolean; disabled: boolean; readOnly?:boolean; revision: string;
  onBuild(task: Task): void; onFiles(path: string): void
}) {
  const [modules, setModules] = useState<Module[]>([])
  const [limit, setLimit] = useState(16)
  const [mode, setMode] = useState<'create' | 'import' | null>(null)
  const [repair, setRepair] = useState<Module>()
  const [name, setName] = useState('')
  const [namespace, setNamespace] = useState('')
  const [side, setSide] = useState<Side>('both')
  const [source, setSource] = useState('')
  const [projects, setProjects] = useState<Project[]>()
  const [busy, setBusy] = useState(false)
  const [jobId, setJobId] = useState('')
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [association,setAssociation]=useState<{operation:'remove'|'restore';namespace:string}>()
  const [lastRemoval,setLastRemoval]=useState<{name:string;namespace:string}>()
  const [notice,setNotice]=useState('')
  const confirm = useConfirmDialog()
  const locked = disabled || busy || readOnly

  useEffect(() => {
    let active = true
    void rpc<{modules: Module[];limit: number;lastRemoval?:{name:string;namespace:string}}>('query', { operation: 'modules', projectId: project.id }).then(value => {
      if (active) { setModules(value.modules); setLimit(value.limit);setLastRemoval(value.lastRemoval) }
    }).catch(reason => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [project.id, refresh, revision])

  useEffect(() => {
    if (mode !== 'import') return
    let active = true
    setProjects(undefined)
    void rpc<{projects: Project[]}>('query', { operation: 'projects' }).then(value => {
      if (active) setProjects(value.projects.filter(candidate =>
        candidate.kind === 'mod' && candidate.loader === project.loader && candidate.minecraftVersion === project.minecraftVersion
        && (!repair || candidate.namespace === repair.namespace)))
    }).catch(reason => { if (active) { setProjects([]); setError(message(reason)) } })
    return () => { active = false }
  }, [mode, project.loader, project.minecraftVersion, repair])

  const run = async (action: 'project' | 'task', operation: string, input: object, close = false) => {
    setBusy(true)
    setError('')
    try {
      const result = await rpc(action, { operation, projectId: project.id, ...input })
      if (action === 'task') onBuild(result)
      if (operation === 'module_import') {
        setJobId(result.id)
        await waitJob(result.id, () => {})
      }
      if (close) { setMode(null); setRepair(undefined); setName(''); setNamespace(''); setSource(''); setSide('both') }
      setRefresh(value => value + 1)
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false); setJobId('') }
  }
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (mode === 'create') void run('project', 'module_create', { name, namespace, side }, true)
    if (mode === 'import') void run('project', 'module_import', { sourceProjectId: source, side }, true)
  }
  const buildModule = async (module: string) => {
    setBusy(true)
    setError('')
    try {
      const selected = await chooseBuildMode(project.id, offline, confirm.confirm, module)
      if (selected !== undefined) await run('task', 'build', { module, offline: selected })
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }

  const showAssociation=()=>association?<Suspense fallback={<div className="loading-row">正在打开模块引用</div>}>
    <PackModuleAssociation key={project.id+':'+association.operation+':'+association.namespace} projectId={project.id}
      {...association} disabled={locked} onWorking={setBusy} onClose={()=>setAssociation(undefined)} onApplied={()=>{
        setNotice(association.operation==='remove'?'已移除模块关联':'已恢复模块关联')
        setAssociation(undefined);setRefresh(value=>value+1)
      }}/>
  </Suspense>:null

  return <section className="pack-modules" aria-label="自制模组">
    <div className="section-toolbar"><span>自制模组 · {modules.length} / {limit}</span></div>
    {modules.map(module => <article className="pack-module" key={module.namespace}>
      <div className="pack-module-heading"><div><strong>{module.name}</strong><small>{module.state === 'built' ? '已有同步产物' : module.state === 'source' ? '等待构建' : '源码或产物不可用'}</small></div>
        <select aria-label={module.name + '的运行侧别'} disabled={locked} value={module.side}
          onChange={event => void run('project', 'module_side', { namespace: module.namespace, side: event.target.value })}>
          {module.side === 'unknown' ? <option value="unknown" disabled>待选择</option> : null}{options}
        </select>
      </div>
      {module.detail ? <p className="muted">{module.detail}</p> : null}
      <div className="test-actions">
        {module.state !== 'unavailable' ? <>
          <button className="text-button" disabled={disabled||busy} onClick={() => onFiles(module.path)}><FolderOpen size={16}/>源码</button>
          {project.loader === 'fabric' && project.minecraftVersion === '1.21.1' ? <button className="text-button" disabled={locked} onClick={() => void run('task', 'preflight', { module: module.namespace })}>检查依赖</button> : null}
          <button className="text-button" disabled={locked || module.side === 'unknown'} onClick={() => void buildModule(module.namespace)}><Hammer size={16}/>构建</button>
        </> : <>
          <button className="text-button" disabled={locked} onClick={() => {
            setRepair(module); setSource(''); setSide(module.side === 'unknown' ? 'both' : module.side); setMode('import')
          }}>补入源码</button>
        </>}
        {!readOnly?<button className="text-button" aria-label={'预览移除 '+module.name} disabled={locked}
          onClick={()=>{setAssociation({operation:'remove',namespace:module.namespace});setNotice('')}}>预览移除</button>:null}
      </div>
      {association?.operation==='remove'&&association.namespace===module.namespace?showAssociation():null}
    </article>)}
    {mode ? <form className="pack-module-form" onSubmit={submit}>
      {mode === 'create' ? <>
        <label className="field">模组名称<input value={name} maxLength={100} disabled={locked} onChange={event => setName(event.target.value)} required/></label>
        <label className="field">模组标识<input value={namespace} maxLength={48} disabled={locked} onChange={event => setNamespace(event.target.value)} autoCapitalize="none" autoCorrect="off" pattern="[a-z][a-z0-9_]{1,47}" required/></label>
      </> : <label className="field">本机模组项目<select aria-label="本机模组项目" value={source} disabled={locked || !projects?.length} onChange={event => setSource(event.target.value)} required>
        <option value="">{projects ? projects.length ? '选择项目' : repair ? `请先导入标识为 ${repair.namespace} 的模组项目` : '没有匹配的模组项目' : '正在读取项目'}</option>
        {projects?.map(candidate => <option key={candidate.id} value={candidate.id}>{candidate.name} · {candidate.namespace}</option>)}
      </select></label>}
      <label className="setting-row"><span>运行侧别</span><select aria-label="运行侧别" value={side} disabled={locked} onChange={event => setSide(event.target.value as Side)}>{options}</select></label>
      <div className="test-actions">
        <button type="button" className="text-button" disabled={locked && !jobId} onClick={() => {
          if (jobId) void rpc('job', { operation: 'cancel', jobId }).catch(reason => setError(message(reason)))
          else { setMode(null); setRepair(undefined); setSource(''); setSide('both'); setError('') }
        }}>取消</button>
        <button className="secondary-button" disabled={locked || (mode === 'create' ? !name.trim() || !/^[a-z][a-z0-9_]{1,47}$/.test(namespace) : !source)}>
          {busy ? <LoaderCircle size={16} className="spin"/> : null}{mode === 'create' ? '创建模块' : '复制源码'}
        </button>
      </div>
    </form> : <div className="test-actions">
      <button className="text-button" disabled={locked || modules.length >= limit} onClick={() => setMode('create')}><Plus size={16}/>新建模块</button>
      <button className="text-button" disabled={locked} onClick={() => setMode('import')}>导入本机项目</button>
    </div>}
    {!readOnly&&lastRemoval?<div className="test-actions"><button className="text-button" disabled={locked}
      onClick={()=>{setAssociation({operation:'restore',namespace:lastRemoval.namespace});setNotice('')}}>撤销上次移除 · {lastRemoval.name}</button></div>:null}
    {association?.operation==='restore'?showAssociation():null}
    {notice?<p role="status">{notice}</p>:null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {confirm.dialog}
  </section>
}
