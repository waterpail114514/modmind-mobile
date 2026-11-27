import { lazy, Suspense, useEffect, useState } from 'react'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { fabricProfileSource, fabricServerLibraries, fabricServerVersion, officialServerCore, officialProjectServerCore, serverJavaProfile, serverProtocolProfileFor,
  type MobileServerControlMode, type MobileServerPreparation, type MobileServerProfile, type MobileServerState, type OfficialServerCore } from '../shared/gameServer'
import { native, rpc } from './bridge'
import { size, waitJob } from './jobs'
import type { Project } from './types'

const eulaUrl = 'https://www.minecraft.net/en-us/eula'
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
const GameInstancePanel=lazy(()=>import('./GameInstancePanel'))
const ServerPack = lazy(() => import('./ServerPack'))
const GameServerScenario = lazy(() => import('./GameServerScenario'))
const GameServerObservation = lazy(() => import('./GameServerObservation'))
const GameServerProtocol = lazy(() => import('./GameServerProtocol'))

export default function GameServer({ project }: { project: Project }) {
  const core = officialProjectServerCore(project)
  if (!core) {
    return <div className="panel-scroll game-server"><Suspense fallback={<p className="muted">正在打开</p>}><GameInstancePanel projectId={project.id}/><ServerPack project={project}/></Suspense></div>
  }
  return <ServerConsole key={project.id + ':' + core.version} project={project} core={core}/>
}

function ServerConsole({ project, core }: { project: Project; core: OfficialServerCore }) {
  const protocolProfile = serverProtocolProfileFor(core.version)
  const confirmation = useConfirmDialog()
  const [state, setState] = useState<MobileServerState>()
  const [busy, setBusy] = useState(false)
  const [jobId, setJobId] = useState<string>()
  const [phase, setPhase] = useState('')
  const [error, setError] = useState('')
  const [command, setCommand] = useState('')
  const [expect, setExpect] = useState('')
  const [dataPack, setDataPack] = useState('')
  const [packs, setPacks] = useState<{ root: string; name: string }[]>([])
  const [showManifest, setShowManifest] = useState(false)
  const [showScenario, setShowScenario] = useState(false)
  const [showObservation, setShowObservation] = useState(false)
  const [showProtocol, setShowProtocol] = useState(false)
  const [profile, setProfile] = useState<MobileServerProfile>('vanilla')
  const [profiles, setProfiles] = useState<MobileServerPreparation[]>([])
  const scope = { projectId: project.id }
  const read = () => rpc<MobileServerState>('query', { ...scope, operation: 'game_server' })
  const readProfiles = () => rpc<{ profiles: MobileServerPreparation[] }>('query', { ...scope, operation: 'server_profiles' })
  const task = <T,>(operation: string, input: Record<string, unknown> = {}) => rpc<T>('task', { ...scope, operation, ...input })

  useEffect(() => {
    if (busy) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      let delay = 4500
      try {
        const next = await rpc<MobileServerState>('query', { projectId: project.id, operation: 'game_server' })
        if (active) setState(next)
        if (['preparing', 'starting', 'running', 'stopping'].includes(next.stage)) delay = 1250
      } catch (reason) {
        if (active) setError(message(reason))
      } finally {
        if (active) timer = setTimeout(poll, delay)
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timer) }
  }, [project.id, busy])

  useEffect(() => {
    let active = true
    void rpc<{ packs: { root: string; name: string }[] }>('project', { projectId: project.id, operation: 'data_packs' })
      .then(value => { if (active) setPacks(value.packs) })
      .catch(() => {})
    void rpc<{ profiles: MobileServerPreparation[] }>('query', { projectId: project.id, operation: 'server_profiles' })
      .then(value => { if (active) setProfiles(value.profiles) })
      .catch(() => {})
    return () => { active = false }
  }, [project.id])

  const run = async (operation: () => Promise<unknown>, status = '') => {
    setBusy(true)
    setError('')
    setPhase(status)
    try {
      await operation()
      setState(await read())
      const nextProfiles = await readProfiles().catch(() => undefined)
      if (nextProfiles) setProfiles(nextProfiles.profiles)
    }
    catch (reason) { setError(message(reason)) }
    finally { setJobId(undefined); setBusy(false) }
  }

  const runJob = async (operation: string, input: Record<string, unknown> = {}) => {
    const job = await task<{ id: string }>(operation, input)
    setJobId(job.id)
    await waitJob(job.id, value => setPhase(value.phase))
  }

  const launch = async (restart = false) => {
    const selected = restart ? state?.profile ?? 'vanilla' : profile
    if (restart && !await confirmation.confirm({
      title: '重新启动本地服务端？', message: '当前会话将结束，并使用独立测试世界重新启动。', confirmLabel: '重启', cancelLabel: '取消'
    })) return
    const pack = restart ? state?.dataPack : dataPack
    await run(() => task(restart ? 'server_restart' : 'server_start', {
      acceptEula: true, profile: selected, ...(pack ? { dataPack: pack } : {}), ...(restart ? { sessionId: state?.sessionId } : {})
    }), restart ? '正在重启服务端' : '正在准备服务端')
  }

  const active = state && ['preparing', 'starting', 'running', 'stopping'].includes(state.stage)
  const running = state?.stage === 'running' && Boolean(state.sessionId)
  const control = running && state.control?.sessionId === state.sessionId ? state.control : undefined
  const controlMode = control?.mode ?? 'shared'
  const changeControl = (mode: MobileServerControlMode) => run(() => task('server_control', { sessionId: state?.sessionId, mode }), '正在核对服务端控制')
  const canStop = Boolean(state?.sessionId && ['preparing', 'starting', 'running'].includes(state.stage))
  const preparation = profiles.find(option => option.profile === profile)
  const java = preparation?.java ?? serverJavaProfile
  const modern = core.version === officialServerCore.version
  return <div className="panel-scroll game-server">
    {confirmation.dialog}
    <Suspense fallback={null}><GameInstancePanel projectId={project.id}/></Suspense>
    <div className="task-title">
      <strong role="status">{busy && phase ? phase : state?.message || '正在读取本地服务端'}</strong>
      <button className="icon-button" aria-label="刷新测试状态" disabled={busy} onClick={() => void read().then(setState).catch(reason => setError(message(reason)))}><RefreshCw size={18}/></button>
    </div>
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    {state ? <>
      <p className="muted">{(active ? state.profile : profile) === 'fabric' ? 'Fabric ' + fabricServerVersion : '原版'} {core.version} · 最低 Java {core.javaMajor}</p>
      {!active && profiles.some(option => option.profile === 'fabric' && option.enabled) ? <label className="field">运行配置<select value={profile} disabled={busy}
        onChange={event => setProfile(event.target.value as MobileServerProfile)}>
        <option value="vanilla">原版 {core.version}</option>
        <option value="fabric">Fabric {fabricServerVersion}</option>
      </select></label> : null}
      {preparation && !active ? <p className="muted">
        {preparation.coreBytes + preparation.loaderBytes ? '待下载 ' + size(preparation.coreBytes + preparation.loaderBytes) : '运行组件已缓存'}
        {' · 首次展开约 ' + preparation.estimatedUnpackedMiB + ' MiB · JVM 上限 ' + java.maxHeapMiB + ' MiB'}
      </p> : null}
      {state.core ? <details className="core-source"><summary>核心来源与校验</summary>
        <p>{state.core.source === 'official' ? 'Minecraft 官方核心' : state.core.fileName}</p>
        <p>SHA-256 <code>{state.core.sha256}</code></p>
        <p>SHA-1 <code>{core.sha1}</code></p>
        <button className="text-button" onClick={() => void native('openUrl', { url: core.metadataUrl }).catch(reason => setError(message(reason)))}>Mojang 版本清单</button>
        <button className="text-button" onClick={() => void native('openUrl', { url: core.url }).catch(reason => setError(message(reason)))}>官方核心下载</button>
      </details> : null}
      <details className="core-source"><summary>Java 配置和支持范围</summary>
        <p>内置 Java {java.major} · {java.minHeapMiB}–{java.maxHeapMiB} MiB 堆 · {java.processors} 个处理器</p>
        <p>{modern ? '支持原版和匹配的 Fabric ' + fabricServerVersion + ' 配置。' : '此版本支持原版专用服务端。'}</p>
        {profile === 'fabric' ? <>
          <button className="text-button" onClick={() => void native('openUrl', { url: fabricProfileSource }).catch(reason => setError(message(reason)))}>Fabric 官方组件清单</button>
          {fabricServerLibraries.map(library => <p key={library.fileName}>{library.fileName} · {size(library.bytes)}<br/><code>{library.sha256}</code></p>)}
        </> : null}
      </details>
      {state.address ? <p className="muted">{state.address}</p> : null}
      {jobId ? <div className="job-progress"><LoaderCircle size={17} className="spin"/><span>{phase || '正在开始操作'}</span><button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId }).catch(reason => setError(message(reason)))}>取消</button></div> : null}
      {!active && (!state.core || !state.officialCached || state.stage === 'error') ? <div className="test-actions">
        <button className="primary-button" disabled={busy} onClick={() => void run(() => runJob('server_prepare_official'))}>{state.officialCached ? '使用已缓存核心' : '下载服务端核心'}</button>
        <button className="text-button" disabled={busy} onClick={() => void run(() => native('pickServerCore', scope), '正在导入原版核心')}>导入原版核心</button>
      </div> : null}
      {!active && state.core && state.officialCached ? <>
        {packs.length ? <label className="field">测试数据包<select value={dataPack} onChange={event => setDataPack(event.target.value)}>
          <option value="">空白实例</option>
          {packs.map(pack => <option key={pack.root} value={pack.root}>{pack.name}</option>)}
        </select></label> : null}
        <div className="test-actions">
          {profile === 'fabric' && !preparation?.loaderCached
            ? <button className="primary-button" disabled={busy} onClick={() => void run(() => runJob('server_prepare_fabric'))}>准备 Fabric 运行组件</button>
            : <button className="primary-button" disabled={busy} onClick={() => void launch()}>启动本地服务端</button>}
          <button className="text-button" onClick={() => void native('openUrl', { url: eulaUrl }).catch(reason => setError(message(reason)))}>启动即接受 Minecraft EULA</button>
        </div>
      </> : null}
      {canStop ? <div className="test-actions">
        <button className="secondary-button" disabled={busy} onClick={() => void run(() => task('server_stop', { sessionId: state.sessionId }), '正在停止服务端')}>停止</button>
        {running ? <button className="text-button" disabled={busy} onClick={() => void launch(true)}>重启</button> : null}
      </div> : null}
      {modern && running && !state.isolated ? <details className="core-source">
        <summary>{controlMode === 'human' ? '你已接管命令' : controlMode === 'paused' ? (control?.ticks === 'frozen' ? '世界已暂停' : '工作台命令已暂停') : '会话控制'}</summary>
        <p>会话 <code>{state.sessionId}</code></p>
        <div className="test-actions">
          {controlMode === 'paused'
            ? <button className="secondary-button" disabled={busy} onClick={() => void changeControl('shared')}>恢复世界与工作台</button>
            : <button className="text-button" disabled={busy} onClick={() => void changeControl('paused')}>暂停世界</button>}
          {controlMode === 'human'
            ? <button className="text-button" disabled={busy} onClick={() => void changeControl('shared')}>交回工作台</button>
            : <button className="text-button" disabled={busy} onClick={() => void changeControl('human')}>{controlMode === 'paused' ? '接管并恢复世界' : '接管命令'}</button>}
        </div>
        {control?.ticks === 'unknown' ? <p role="status">世界时钟待核验</p> : null}
        {controlMode === 'paused' && control?.ticks === 'frozen' ? <p className="muted">玩家及其坐骑仍可活动。</p> : null}
      </details> : null}
      {running ? <form onSubmit={event => {
        event.preventDefault()
        if (!command.trim()) return
        const step = { command: command.trim(), timeoutMs: 10000, ...(expect.trim() ? { expect: [expect.trim()] } : {}) }
        void run(async () => {
          await runJob('server_scenario', { sessionId: state.sessionId, steps: [step] })
          setCommand(''); setExpect('')
        })
      }}>
        <label className="field">服务端命令<input value={command} onChange={event => setCommand(event.target.value)} maxLength={500} placeholder="list" /></label>
        <label className="field">预期日志（可选）<input value={expect} onChange={event => setExpect(event.target.value)} maxLength={160} /></label>
        <button className="secondary-button" disabled={busy || !command.trim()}>执行命令</button>
      </form> : null}
      {state.sessionId && (running || state.lastObservation) ? <details className="task" onToggle={event => setShowObservation(event.currentTarget.open)}>
        <summary>观察服务端世界</summary>
        {showObservation ? <Suspense fallback={<p className="muted">正在打开</p>}>
          <GameServerObservation key={state.sessionId} projectId={project.id} sessionId={state.sessionId}
            running={running} disabled={busy} previous={state.lastObservation}/>
        </Suspense> : null}
      </details> : null}
      {state.lastScenario ? <details className="task"><summary>{state.lastScenario.status === 'running' ? '正在运行服务端场景'
        : state.lastScenario.status === 'stopped' ? '本次服务端场景已停止' : state.lastScenario.status === 'interrupted' ? '本次服务端场景已中断'
        : state.lastScenario.passed ? '本次服务端场景通过' : '本次服务端场景未通过'}</summary>
        {state.lastScenario.totalSteps !== undefined ? <p className="muted">已回读 {state.lastScenario.steps.length}/{state.lastScenario.totalSteps} 步
          {state.lastScenario.attemptedSteps !== undefined && state.lastScenario.attemptedSteps > state.lastScenario.steps.length
            ? state.lastScenario.status === 'running' ? ' · 正在等待回执' : ' · 有步骤已发出，等待回执时结束' : ''}</p> : null}
        {state.lastScenario.message ? <p className="muted">{state.lastScenario.message}</p> : null}
        <p className="muted">覆盖本轮专用服务端命令与日志断言。</p>
        {state.lastScenario.steps.map((step, index) => <div key={index}>
          <p><code>{step.command}</code> · {step.passed ? '通过' : '未通过'}</p>
          {step.message ? <p className="muted">{step.message}</p> : null}
          {step.missing.length ? <p className="muted">缺少日志内容 {step.missing.join('、')}</p> : null}
        </div>)}
      </details> : null}
      {state.deployedPack ? <details className="core-source"><summary>本次整合包部署</summary>
        <p>{state.deployedPack.mods} 个模组 · 复用 {state.deployedPack.reusedJars} 个（{size(state.deployedPack.reusedJarBytes)}） · 写入 {state.deployedPack.copiedJars} 个（{size(state.deployedPack.copiedJarBytes)}）</p>
        <p>临时实例文件 {state.deployedPack.mutableFiles} 个 · {size(state.deployedPack.mutableBytes)}</p>
        <p>清单修订 <code>{state.deployedPack.revision}</code></p>
      </details> : null}
      <div className="task"><details><summary>本次服务端日志</summary><pre>{state.logs.length ? state.logs.map(line => line.text).join('\n') : '暂无日志'}</pre></details></div>
      {protocolProfile ? <details className="task" onToggle={event => setShowProtocol(event.currentTarget.open)}>
        <summary>本地协议测试</summary>
        {showProtocol ? <Suspense fallback={<p className="muted">正在打开</p>}>
          <GameServerProtocol key={project.id} projectId={project.id} version={protocolProfile.version} disabled={Boolean(active || busy)}
            coreReady={Boolean(state.core && state.officialCached)} onRun={() => run(() => runJob('server_run_protocol', { acceptEula: true }))}/>
        </Suspense> : null}
      </details> : null}
      <details className="task" onToggle={event => setShowScenario(event.currentTarget.open)}>
        <summary>隔离命令场景</summary>
        {showScenario ? <Suspense fallback={<p className="muted">正在打开</p>}>
          <GameServerScenario project={project} packs={packs} profiles={profiles} disabled={Boolean(active || busy)}
            coreReady={Boolean(state.core && state.officialCached)} onJob={(operation, input) => run(() => runJob(operation, input))}/>
        </Suspense> : null}
      </details>
    </> : null}
    {project.kind === 'modpack' && project.loader !== 'vanilla' ? <details className="task" onToggle={event => setShowManifest(event.currentTarget.open)}>
      <summary>服务端模组清单</summary>
      {showManifest ? active || busy
        ? <p className="muted">服务端任务结束后可核验模组清单。</p>
        : <Suspense fallback={<p className="muted">正在打开</p>}><ServerPack project={project}/></Suspense> : null}
    </details> : null}
  </div>
}
