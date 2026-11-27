import { useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { FabricMigrationPreview } from '../shared/fabricMigration'
import { mobileFabricVersions, type MobileFabricVersion } from '../shared/fabricTargets'
import { mobilePluginTarget, mobilePluginVersions } from '../shared/serverPlugin'
import { rpc } from './bridge'
import { size, waitJob } from './jobs'
import type { Project } from './types'

export default function FabricMigration({ project, onOpenCopy }: { project: Project; onOpenCopy(project: Project): void }) {
  const targets = (project.kind === 'server-plugin' ? mobilePluginVersions.filter(version => mobilePluginTarget(project.loader, version))
    : mobileFabricVersions).filter(version => version !== project.minecraftVersion)
  const [target, setTarget] = useState<MobileFabricVersion>(targets[0])
  const [preview, setPreview] = useState<FabricMigrationPreview>()
  const [copy, setCopy] = useState<Project>()
  const [busy, setBusy] = useState(false)
  const [job, setJob] = useState<{ id: string; phase: string }>()
  const [error, setError] = useState('')
  const confirm = useConfirmDialog()
  const inspect = async () => {
    setError(''); setPreview(undefined); setCopy(undefined); setBusy(true)
    try { setPreview(await rpc<FabricMigrationPreview>('project', { operation: 'fabric_migration_preview', projectId: project.id, target })) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setBusy(false) }
  }
  const apply = async () => {
    const revision = preview?.revision
    if (!revision || busy || !await confirm.confirm({
      title: '创建版本迁移副本？', message: '原项目仍可在项目列表打开。请在副本中构建，并检查游戏 API、资源格式和第三方依赖。', confirmLabel: '创建迁移副本'
    })) return
    setError(''); setBusy(true)
    try {
      const pending = await rpc<{ id: string; phase: string }>('project', { operation: 'fabric_migration_apply', projectId: project.id, target, revision, confirmed: true })
      setJob(pending)
      const result = await waitJob(pending.id, setJob) as { project: Project }
      setCopy(result.project)
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setPreview(undefined) }
    finally { setBusy(false); setJob(undefined) }
  }
  return <section className="task-list" aria-label={project.kind === 'mod' ? 'Fabric 版本迁移' : '插件版本迁移'}>
    <label className="field">目标 Minecraft 版本<select value={target} disabled={busy} onChange={event => {
      setTarget(event.target.value as MobileFabricVersion); setPreview(undefined); setCopy(undefined)
    }}>{targets.map(version => <option key={version}>{version}</option>)}</select></label>
    <div className="section-toolbar"><button className="secondary-button" disabled={busy} onClick={() => void inspect()}>预览迁移</button></div>
    {preview?.blockers.length ? <ul aria-label="迁移受限原因">{preview.blockers.map(message => <li key={message}>{message}</li>)}</ul> : null}
    {preview?.revision ? <>
      <p className="muted">复制 {preview.files} 个文件 · {size(preview.bytes)}。保留 {preview.javaFiles} 个 Java 文件，游戏 API 兼容性待验证。</p>
      <ul aria-label="版本迁移变更">{preview.changes.map(change => <li key={change.path + change.setting}>
        <small className="muted">{change.path}</small><br/>{change.setting} · {change.before} → {change.after}
      </li>)}</ul>
      {copy ? <><p role="status" className="inline-notice">迁移副本已创建，等待构建。</p><button className="primary-button" onClick={() => onOpenCopy(copy)}>打开副本并构建</button></>
        : <button className="primary-button" disabled={busy} onClick={() => void apply()}>创建迁移副本</button>}
    </> : null}
    {busy ? <div className="job-progress" role="status"><span>{job?.phase || '正在检查'}</span>{job ? <button className="text-button" onClick={() => {
      void rpc('job', { operation: 'cancel', jobId: job.id }).catch(reason => setError(reason.message))
    }}>取消</button> : null}</div> : null}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    {confirm.dialog}
  </section>
}
