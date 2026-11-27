import { useState } from 'react'
import { LoaderCircle, Package } from 'lucide-react'
import ArtifactResult from './ArtifactResult'
import { rpc } from './bridge'
import { waitJob } from './jobs'
import type { Artifact, Project } from './types'

type Result = { success: boolean; logs: string[]; artifact?: Artifact }
type ActiveJob = { id: string; phase: string }

export default function AddonPackagePanel({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const [busy, setBusy] = useState(false)
  const [job, setJob] = useState<ActiveJob>()
  const [result, setResult] = useState<Result>()
  const [error, setError] = useState('')
  const bedrock = project.loader === 'bedrock'
  async function run(operation: 'addon_check' | 'addon_package') {
    setBusy(true)
    setError('')
    setResult(undefined)
    try {
      const started = await rpc<ActiveJob>('project', { operation, projectId: project.id })
      setJob(started)
      setResult(await waitJob(started.id, setJob))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
      setJob(undefined)
    }
  }
  return <section className="task-list">
    <div className="test-actions">
      <button className="text-button" disabled={busy} onClick={() => void run('addon_check')}>校验清单和入口</button>
      {!readOnly ? <button className="primary-button" disabled={busy} onClick={() => void run('addon_package')}>
        <Package size={17}/>{bedrock ? '生成 .mcaddon' : '生成工作台 ZIP'}
      </button> : null}
    </div>
    {job ? <div className="job-progress"><LoaderCircle size={17} className="spin"/><span>{job.phase}</span>
      <button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId: job.id })
        .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)))}>取消</button>
    </div> : null}
    {result ? <div className="task">
      <strong>{result.success ? '结构检查通过' : '请修正以下问题'}</strong>
      {result.artifact ? <ArtifactResult artifact={result.artifact} label={bedrock ? '基岩 Add-On' : '网易工作台 ZIP'}/> : null}
      <details open={result.success ? undefined : true}>
        <summary>检查详情</summary>
        <pre>{result.logs.filter(line => /^(?:PASS|FAIL)\s/.test(line)).join('\n')}</pre>
      </details>
    </div> : null}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    <p className="muted">{bedrock ? '使用 Minecraft 基岩版导入并测试游戏行为。' : '使用网易开发者工作台导入并测试对应端。'}</p>
  </section>
}
