import { useEffect, useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { fabricServerVersion, serverDependencyLimits, type MobileServerBuildCandidates, type MobileServerPreparation, type MobileServerProfile,
  type MobileServerSavedScenario, type MobileServerScenarioInput, type MobileServerState, type MobileServerStep } from '../shared/gameServer'
import type { ServerPackDeploymentPlan } from '../shared/serverPack'
import { rpc } from './bridge'
import { size } from './jobs'
import type { Project } from './types'

const initial: MobileServerScenarioInput = { name: '服务端检查', profile: 'vanilla', dependencies: [],
  steps: [{ command: 'list', timeoutMs: 5000 }] }
const reason = (error: unknown) => error instanceof Error ? error.message : String(error)

export default function GameServerScenario({ project, packs, profiles, disabled, coreReady, onJob }: {
  project: Project
  packs: { root: string; name: string }[]
  profiles: MobileServerPreparation[]
  disabled: boolean
  coreReady: boolean
  onJob: (operation: string, input: Record<string, unknown>) => Promise<void>
}) {
  const confirmation = useConfirmDialog()
  const [draft, setDraft] = useState(initial)
  const [saved, setSaved] = useState<MobileServerSavedScenario | null>()
  const [dirty, setDirty] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [jars, setJars] = useState<{ path: string; name: string; size: number }[]>([])
  const [builds, setBuilds] = useState<MobileServerBuildCandidates>()
  const [packPlan, setPackPlan] = useState<{ plan?: ServerPackDeploymentPlan; error?: string }>()
  const [moreJars, setMoreJars] = useState(false)
  const [gameTest, setGameTest] = useState<{ enabled: boolean; bytes: number; state?: MobileServerState }>()
  const scope = { projectId: project.id }

  function update(change: Partial<MobileServerScenarioInput>) {
    setDraft(value => ({ ...value, ...change }))
    setDirty(true)
  }

  useEffect(() => {
    let current = true
    const scope = { projectId: project.id }
    void rpc<{ scenario: MobileServerSavedScenario | null }>('query', { ...scope, operation: 'server_scenario_draft' }).then(({ scenario }) => {
      if (!current) return
      setSaved(scenario)
      setDraft(scenario?.draft ?? initial)
      setDirty(false)
    }).catch(error => { if (current) setError(reason(error)) })
    return () => { current = false }
  }, [project.id])

  useEffect(() => {
    if (draft.profile !== 'fabric') return
    let current = true
    void rpc<{ entries: { path: string; name: string; size: number; directory: boolean }[]; nextOffset: number | null }>('query', {
      projectId: project.id, operation: 'files', path: 'mods'
    }).then(value => {
      if (!current) return
      setJars(value.entries.filter(entry => !entry.directory && /\.jar$/i.test(entry.name) && entry.size <= serverDependencyLimits.fileBytes))
      setMoreJars(value.nextOffset !== null)
    }).catch(() => { if (current) setJars([]) })
    if (project.kind === 'mod') {
      void rpc<MobileServerBuildCandidates>('query', { projectId: project.id, operation: 'server_build_artifacts' })
        .then(value => { if (current) setBuilds(value) })
        .catch(error => { if (current) setBuilds({ artifacts: [], message: reason(error) }) })
    }
    return () => { current = false }
  }, [project.id, project.kind, draft.profile])

  useEffect(() => {
    if (project.kind !== 'modpack' || draft.profile !== 'fabric' || disabled) return
    let current = true
    void rpc<ServerPackDeploymentPlan>('project', { projectId: project.id, operation: 'server_pack_deployment' })
      .then(plan => { if (current) setPackPlan({ plan }) })
      .catch(error => { if (current) setPackPlan({ error: reason(error) }) })
    return () => { current = false }
  }, [project.id, project.kind, draft.profile, disabled])

  const editStep = (index: number, step: Partial<MobileServerStep>) =>
    update({ steps: draft.steps.map((value, offset) => offset === index ? { ...value, ...step } : value) })

  const save = async () => {
    setError('')
    setWorking(true)
    try {
      const build = draft.buildArtifact
      const next = await rpc<MobileServerSavedScenario>('task', { ...scope, operation: 'server_save_scenario', revision: saved?.revision ?? null,
        draft: { name: draft.name, profile: draft.profile, dataPack: draft.dataPack || undefined,
          buildArtifact: build ? { taskId: build.taskId, artifactId: build.artifactId, sourceRevision: build.sourceRevision, sha256: build.sha256 } : undefined,
          packRevision: draft.packRevision,
          dependencies: draft.dependencies.map(item => ({ path: item.path })),
          steps: draft.steps.map(step => ({ ...step, expect: step.expect?.map(value => value.trim()).filter(Boolean) })) } })
      setDraft(next.draft)
      setSaved(next)
      setDirty(false)
    } catch (error) { setError(reason(error)) }
    finally { setWorking(false) }
  }

  const run = async (test = false) => {
    if (!saved) return
    const deps = saved.draft.dependencies.map(item => item.path)
    if (saved.draft.buildArtifact) deps.unshift(saved.draft.buildArtifact.fileName)
    const pack = saved.draft.packDeployment
    const trusted = deps.length > 0 || Boolean(pack)
    const allowed = await confirmation.confirm({
      title: test ? '运行 Fabric GameTest？' : '运行隔离场景？',
      message: '运行即表示接受 Minecraft 最终用户许可协议（EULA）。本次使用临时世界，结束后删除测试文件。' +
        (test ? '\n\n执行所选构建 JAR 中注册的 GameTest。' : '') +
        (pack ? '\n\n使用清单中的 ' + pack.mods.length + ' 个模组与项目配置、脚本。代码在 ModMind 的系统权限内运行。'
          : deps.length ? '\n\n仅运行你信任的 JAR。模组代码在 ModMind 的系统权限内运行。\n' + deps.join('\n') : ''),
      confirmLabel: trusted ? '接受并运行选中的模组' : '接受并运行',
      cancelLabel: '取消'
    })
    if (allowed) await onJob(test ? 'server_run_gametest' : 'server_run_isolated', { revision: saved.revision, acceptEula: true,
      ...(trusted ? { trustDependencies: true } : {}) })
  }

  const profile = profiles.find(value => value.profile === draft.profile)
  const waiting = saved === undefined || disabled || working
  const selected = new Set(draft.dependencies.map(item => item.path))
  const selectedBuild = draft.buildArtifact
  const staleBuild = selectedBuild && builds && !builds.artifacts.some(item => item.artifactId === selectedBuild.artifactId)
  const selectedPack = Boolean(draft.packRevision)
  const currentPack = packPlan?.plan
  const stalePack = selectedPack && currentPack?.revision !== draft.packRevision
  const hasGameTest = Boolean(saved?.draft.buildArtifact?.gameTestClasses?.length)
  useEffect(() => {
    if (!hasGameTest || disabled) return
    let active = true
    void rpc<{ enabled: boolean; bytes: number; state?: MobileServerState }>('query', { projectId: project.id, operation: 'server_gametest' })
      .then(value => { if (active) setGameTest(value) }).catch(error => { if (active) setError(reason(error)) })
    return () => { active = false }
  }, [project.id, hasGameTest, disabled])
  return <div className="server-scenario">
    {confirmation.dialog}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    <label className="field">场景名称<input value={draft.name} disabled={waiting} maxLength={80}
      onChange={event => update({ name: event.target.value })}/></label>
    <label className="field">场景运行配置<select value={draft.profile} disabled={waiting}
      onChange={event => update({ profile: event.target.value as MobileServerProfile, dependencies: [], buildArtifact: undefined, packRevision: undefined })}>
      <option value="vanilla">原版 {project.minecraftVersion}</option>
      <option value="fabric" disabled={!profiles.find(value => value.profile === 'fabric')?.enabled}>Fabric {fabricServerVersion}</option>
    </select></label>
    {draft.profile === 'fabric' && project.kind === 'mod' ? <>
      <label className="field">项目构建产物<select value={selectedBuild?.artifactId ?? ''} disabled={waiting || !builds}
        onChange={event => update({ buildArtifact: builds?.artifacts.find(item => item.artifactId === event.target.value) })}>
        <option value="">无</option>
        {builds?.artifacts.map(item => <option key={item.artifactId} value={item.artifactId}
          disabled={selected.size >= serverDependencyLimits.count}>{item.fileName} · {item.side === 'both' ? '双端' : '服务端'}</option>)}
        {staleBuild ? <option value={selectedBuild.artifactId}>已保存的构建产物需重新选择</option> : null}
      </select></label>
      {builds?.message ? <p className="muted">{builds.message}</p> : null}
    </> : null}
    {draft.profile === 'fabric' && project.kind === 'modpack' ? <details className="core-source">
      <summary>{selectedPack ? '已选整合包服务端清单' : '整合包服务端清单'}</summary>
      {currentPack ? <p>{currentPack.mods.length} 个模组 · {size(currentPack.jarBytes)} · {currentPack.mutableFiles} 个配置、脚本或数据包文件</p>
        : <p className="muted">{packPlan?.error ?? '正在核对整合包文件'}</p>}
      {stalePack && currentPack ? <p role="status">已保存的整合包清单需要更新。</p> : null}
      <div className="test-actions">
        {!selectedPack || stalePack ? <button type="button" className="text-button" disabled={waiting || !currentPack}
          onClick={() => update({ packRevision: currentPack?.revision, dependencies: [], dataPack: undefined })}>使用当前清单</button> : null}
        {selectedPack ? <button type="button" className="text-button" disabled={waiting}
          onClick={() => update({ packRevision: undefined })}>改用手选依赖</button> : null}
      </div>
    </details> : null}
    {!selectedPack ? <label className="field">场景数据包<select value={draft.dataPack ?? ''} disabled={waiting}
      onChange={event => update({ dataPack: event.target.value || undefined })}>
      <option value="">空白实例</option>
      {packs.map(pack => <option key={pack.root} value={pack.root}>{pack.name}</option>)}
      {draft.dataPack && !packs.some(pack => pack.root === draft.dataPack) ? <option value={draft.dataPack}>{draft.dataPack}</option> : null}
    </select></label> : null}
    {draft.profile === 'fabric' && !selectedPack ? <details className="core-source"><summary>场景模组 · {selected.size} 个</summary>
      {jars.length ? jars.map(jar => <label key={jar.path} className="server-dependency">
        <input type="checkbox" checked={selected.has(jar.path)} disabled={waiting || !selected.has(jar.path) && selected.size + Number(Boolean(selectedBuild)) >= serverDependencyLimits.count}
          onChange={event => update({ dependencies: event.target.checked ? [...draft.dependencies, { path: jar.path }]
            : draft.dependencies.filter(item => item.path !== jar.path) })}/>
        <span>{jar.name} · {size(jar.size)}</span>
      </label>) : <p className="muted">当前项目 mods 目录没有可选的 JAR。</p>}
      {draft.dependencies.filter(item => !jars.some(jar => jar.path === item.path)).map(item => <div key={item.path} className="test-actions">
        <span>{item.path}</span><button type="button" className="text-button" disabled={waiting}
          onClick={() => update({ dependencies: draft.dependencies.filter(value => value.path !== item.path) })}>移除</button>
      </div>)}
      {moreJars ? <p className="muted">已显示 mods 目录的前 100 项。</p> : null}
      {saved && (saved.draft.dependencies.length || saved.draft.buildArtifact) ? <details><summary>已保存的 SHA-256</summary>
        {saved.draft.dependencies.map(item => <p key={item.path}>{item.path}<br/><code>{item.sha256}</code></p>)}
        {saved.draft.buildArtifact ? <p>{saved.draft.buildArtifact.fileName}<br/><code>{saved.draft.buildArtifact.sha256}</code>
          <br/>构建修订 <code>{saved.draft.buildArtifact.sourceRevision}</code></p> : null}
      </details> : null}
    </details> : null}
    {draft.steps.map((step, index) => <div className="task" key={index}>
      <label className="field">命令 {index + 1}<input value={step.command} maxLength={500} disabled={waiting}
        onChange={event => editStep(index, { command: event.target.value })}/></label>
      <label className="field">预期日志，每行一条<textarea rows={2} value={(step.expect ?? []).join('\n')} maxLength={1287} disabled={waiting}
        onChange={event => editStep(index, { expect: event.target.value.split('\n') })}/></label>
      <div className="test-actions">
        <label className="field">时限（毫秒）<input type="number" min={500} max={10000} step={500} value={step.timeoutMs ?? 5000}
          disabled={waiting} onChange={event => editStep(index, { timeoutMs: Number(event.target.value) })}/></label>
        <button type="button" className="text-button" aria-label={'移除命令 ' + (index + 1)} disabled={waiting || draft.steps.length === 1}
          onClick={() => update({ steps: draft.steps.filter((_, offset) => offset !== index) })}>移除</button>
      </div>
    </div>)}
    <div className="test-actions">
      <button type="button" className="text-button" disabled={waiting || draft.steps.length >= 12}
        onClick={() => update({ steps: [...draft.steps, { command: '', timeoutMs: 5000 }] })}>添加命令</button>
      <button type="button" className="secondary-button" disabled={waiting || Boolean(staleBuild) || stalePack || !draft.name.trim() || draft.steps.some(step => !step.command.trim())}
        onClick={() => void save()}>{working ? '正在保存' : '保存场景'}</button>
    </div>
    {saved && !dirty ? <div className="test-actions">
      {coreReady && draft.profile === 'fabric' && !profile?.loaderCached
        ? <button type="button" className="secondary-button" disabled={waiting} onClick={() => void onJob('server_prepare_fabric', {})}>准备场景运行组件</button>
        : <button type="button" className="primary-button" disabled={waiting || Boolean(staleBuild) || stalePack || !coreReady || !profile?.enabled} onClick={() => void run()}>运行已保存场景</button>}
    </div> : null}
    {saved && !dirty && hasGameTest && gameTest?.enabled ? <details className="core-source">
      <summary>Fabric GameTest</summary>
      {gameTest.bytes ? <button type="button" className="secondary-button" disabled={waiting}
        onClick={() => void onJob('server_prepare_gametest', {})}>准备 GameTest 组件 · {size(gameTest.bytes)}</button>
        : <button type="button" className="secondary-button" disabled={waiting || Boolean(staleBuild) || !coreReady || !profile?.loaderCached}
          onClick={() => void run(true)}>运行 GameTest</button>}
      {gameTest.state?.endedAt ? <p role="status">{gameTest.state.message}</p> : null}
      {gameTest.state?.gameTest?.report?.cases.map(item => <p className="muted" key={item.name}>
        {item.name} · {item.passed ? '通过' : '失败'}{item.failure ? <><br/>{item.failure}</> : null}
      </p>)}
    </details> : null}
    {saved?.draft.dataPackSha256 ? <details className="core-source"><summary>已保存的数据包 SHA-256</summary><code>{saved.draft.dataPackSha256}</code></details> : null}
  </div>
}
