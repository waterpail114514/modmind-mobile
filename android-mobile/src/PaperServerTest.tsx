import { useEffect, useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { MobilePaperState } from '../shared/serverPlugin'
import { rpc } from './bridge'
import { size, waitJob } from './jobs'

type Job = { id: string; title: string; status: string; phase: string }
const jobTitles = new Set(['准备 Paper 组件', '运行隔离 Paper 插件测试'])
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export default function PaperServerTest({ projectId, buildRevision, readOnly, disabled }: {
  projectId: string; buildRevision: string; readOnly: boolean; disabled: boolean
}) {
  const confirmation = useConfirmDialog()
  const [value, setValue] = useState<MobilePaperState>()
  const [artifactId, setArtifactId] = useState('')
  const [command, setCommand] = useState('')
  const [expect, setExpect] = useState('')
  const [job, setJob] = useState<Job>()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const query = () => rpc<MobilePaperState>('query', { projectId, operation: 'server_paper' })
  const refresh = () => query().then(setValue)

  useEffect(() => {
    let alive = true
    void query().then(result => { if (alive) setValue(result) }, error => { if (alive) setError(message(error)) })
    return () => { alive = false }
  }, [projectId, buildRevision])
  useEffect(() => {
    let alive = true
    void rpc<{ jobs: Job[] }>('job', { operation: 'list', projectId }).then(async ({ jobs }) => {
      const existing = jobs.find(candidate => candidate.status === 'running' && jobTitles.has(candidate.title))
      if (!existing || !alive) return
      setJob(existing)
      try { await waitJob(existing.id, current => { if (alive) setJob(current) }) }
      catch (error) { if (alive) setError(message(error)) }
      if (alive) await refresh()
    }).catch(error => { if (alive) setError(message(error)) })
    return () => { alive = false }
  }, [projectId])

  const artifact = value?.artifacts.find(candidate => candidate.artifactId === artifactId)
  const busy = starting || job?.status === 'running'
  const run = async (operation: 'server_prepare_paper' | 'server_run_paper') => {
    setError('')
    setStarting(true)
    try {
      let input = {}
      if (operation === 'server_run_paper') {
        if (!artifact || !artifact.commands.includes(command) || !expect.trim()) return
        const accepted = await confirmation.confirm({ title: '运行隔离 Paper 测试？',
          message: `将在临时主世界运行 ${artifact.fileName} 的 ${command}。插件与 ModMind 共享系统权限。临时实例结束后会删除。继续即表示接受 Minecraft EULA。`,
          confirmLabel: '接受并运行', cancelLabel: '取消' })
        if (!accepted) return
        const { taskId, artifactId, sourceRevision, sha256 } = artifact
        input = { artifact: { taskId, artifactId, sourceRevision, sha256 }, command, expect: expect.trim(), acceptEula: true, trustPlugin: true }
      }
      const queued = await rpc<Job>('task', { operation, projectId, ...input })
      setJob(queued)
      await waitJob(queued.id, setJob)
    } catch (error) { setError(message(error)) }
    finally {
      setStarting(false)
      await refresh().catch(error => setError(message(error)))
    }
  }

  const result = !busy ? value?.state?.report : undefined
  return <div className="server-plugin-profile">
    {confirmation.dialog}
    <p>Paper 1.21.1 · build 133 · 临时主世界</p>
    {value ? <p className="muted">{value.ready ? '组件已就位' : `需要下载 ${size(value.missingBytes)}`}</p> : <p className="muted">正在检查组件</p>}
    {!readOnly && value ? <button className="text-button" disabled={busy || disabled} onClick={() => void run('server_prepare_paper')}>{value.ready ? '核对组件' : '准备组件'}</button> : null}
    {!readOnly && value ? <>
      <label className="field">当前构建<select value={artifactId} disabled={busy || disabled} onChange={event => { setArtifactId(event.target.value); setCommand(''); setExpect('') }}>
        <option value="">{value.artifacts.length ? '选择构建 JAR' : '先构建带控制台命令的插件'}</option>
        {value.artifacts.map(candidate => <option key={candidate.artifactId} value={candidate.artifactId}>{candidate.fileName} · {candidate.sha256.slice(0, 8)}</option>)}
      </select></label>
      {artifact ? <>
        <label className="field">插件命令<select value={command} disabled={busy || disabled} onChange={event => setCommand(event.target.value)}>
          <option value="">选择一条命令</option>{artifact.commands.map(name => <option key={name}>{name}</option>)}
        </select></label>
        <label className="field">预期回执<input value={expect} disabled={busy || disabled} maxLength={160} onChange={event => setExpect(event.target.value)} /></label>
      </> : null}
      <button className="secondary-button" disabled={busy || disabled || !value.ready || !artifact || !command || !expect.trim()} onClick={() => void run('server_run_paper')}>运行隔离测试</button>
    </> : null}
    {busy ? <p role="status">{job?.phase || '正在准备测试'}</p> : value?.state ? <p role="status">{value.state.message}</p> : null}
    {!readOnly && job?.status === 'running' ? <button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId: job.id }).catch(error => setError(message(error)))}>停止测试</button> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {result ? <div className="command-step"><p>{result.artifact.plugin} {result.artifact.version} · 上次命令通过</p>
      <p className="muted">{result.artifact.sha256.slice(0, 12)} · 实例已清理</p>
      <details><summary>运行回执</summary><pre>{[result.coreLog, result.enableLog, ...result.command.logs].map(log => log.text).join('\n')}</pre></details>
    </div> : !busy && value?.state?.logs.length ? <details><summary>本次日志</summary><pre>{(value.state.attempt?.logs.length ? value.state.attempt.logs : value.state.logs).map(log => log.text).join('\n')}</pre></details> : null}
  </div>
}
