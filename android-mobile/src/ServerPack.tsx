import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { ServerPackChange, ServerPackExportEstimate, ServerPackMod, ServerPackPreview, ServerPackState } from '../shared/serverPack'
import ArtifactResult from './ArtifactResult'
import { rpc } from './bridge'
import { size, waitJob } from './jobs'
import type { Artifact, Project } from './types'

const sides = { both: '双端', client: '客户端', server: '服务端', unknown: '侧别未知' }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const labels = { add: '添加', remove: '移出', restore: '撤销上次变更' }

export default function ServerPack({ project, disabled = false }: { project: Project; disabled?: boolean }) {
  const confirmation = useConfirmDialog()
  const [state, setState] = useState<ServerPackState>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [artifact, setArtifact] = useState<Artifact>()
  const [jobId, setJobId] = useState<string>()
  const [phase, setPhase] = useState('')
  const current = state?.projectId === project.id ? state : undefined

  useEffect(() => {
    let active = true
    setBusy(true)
    void rpc<ServerPackState>('project', { projectId: project.id, operation: 'server_pack' }).then(result => {
      if (active) { setState(result); setError('') }
    }).catch(reason => { if (active) setError(message(reason)) }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [project.id, refresh])

  const build = async () => {
    setBusy(true)
    setError('')
    const scope = { projectId: project.id }
    try {
      const estimate = await rpc<ServerPackExportEstimate>('project', { ...scope, operation: 'server_pack_export_estimate' })
      if (estimate.unavailable) throw Error(estimate.unavailable)
      const allowed = await confirmation.confirm({ title: '构建服务端包？',
        message: '构建峰值预计 ' + size(estimate.archivePeakBytes) + '。包内包括当前选中的模组、服务端配置和已校验的 Fabric 组件。目标机器需要 Java 21，首次运行会单独取得 ' +
          size(estimate.externalCoreBytes) + ' 的官方 Minecraft 核心。仅分享你有权分发的模组和配置。',
        confirmLabel: '构建 ZIP', cancelLabel: '取消' })
      if (!allowed) return
      setArtifact(undefined)
      const job = await rpc<{ id: string }>('project', { ...scope, operation: 'server_pack_export', revision: estimate.revision })
      setJobId(job.id)
      const result = await waitJob(job.id, value => setPhase(value.phase))
      setArtifact(result.artifact)
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false); setJobId(undefined) }
  }

  const change = async (input: ServerPackChange) => {
    setBusy(true)
    setError('')
    try {
      const scope = { projectId: project.id, change: input }
      const preview = await rpc<ServerPackPreview>('project', { ...scope, operation: 'server_pack_preview' })
      const action = preview.after.included ? '加入服务端清单' : '移出服务端清单'
      const allowed = await confirmation.confirm({ title: labels[input.operation],
        message: `${preview.mod.fileName} 将${action}。清单将从 ${preview.before.count} 项变为 ${preview.after.count} 项。`,
        confirmLabel: input.operation === 'restore' ? '撤销' : labels[input.operation], cancelLabel: '取消' })
      if (allowed) setState(await rpc<ServerPackState>('project', { ...scope, operation: 'server_pack_apply', revision: preview.revision }))
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }

  const row = (mod: ServerPackMod, operation?: 'add' | 'remove') => <article className="pack-module" key={mod.key}>
    <div className="pack-module-heading">
      <div><strong title={mod.fileName}>{mod.fileName}</strong><small>{sides[mod.side]}{mod.size ? ' · ' + size(mod.size) : ''}</small></div>
      {operation ? <button className="text-button" disabled={busy || disabled} aria-label={labels[operation] + ' ' + mod.fileName}
        onClick={() => void change({ operation, key: mod.key })}>{labels[operation]}</button> : null}
    </div>
    {mod.detail ? <p className="muted">{mod.detail}</p> : null}
  </article>

  return <section className="pack-modules" aria-label="服务端模组清单">
    {confirmation.dialog}
    <div className="section-toolbar">
      <span role="status">{current ? `服务端模组 · ${current.mods.length}` : '服务端模组'}</span>
      <button className="icon-button" aria-label="刷新服务端模组清单" disabled={busy}
        onClick={() => setRefresh(value => value + 1)}><RefreshCw size={17}/></button>
    </div>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {current ? <>
      {current.mods.length ? current.mods.map(mod => row(mod, 'remove')) : <p className="muted">清单中没有可用的服务端模组</p>}
      {current.available.length ? <details><summary>可添加 · {current.available.length}</summary>{current.available.map(mod => row(mod, 'add'))}</details> : null}
      {current.skipped.length ? <details><summary>未纳入 · {current.skipped.length}</summary>{current.skipped.map(mod => row(mod))}</details> : null}
      {current.lastChange ? <button className="text-button" disabled={busy || disabled}
        onClick={() => void change({ operation: 'restore', key: current.lastChange!.key })}>撤销上次变更</button> : null}
      {project.loader === 'fabric' && project.minecraftVersion === '1.21.1' ? <>
        <div className="test-actions">
          <button className="secondary-button" disabled={busy || disabled} onClick={() => void build()}>构建服务端包</button>
          {jobId ? <><span role="status">{phase || '正在构建'}</span>
            <button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId }).catch(reason => setError(message(reason)))}>取消</button></> : null}
        </div>
        {artifact?.projectId === project.id ? <ArtifactResult artifact={artifact} label="已回读校验的服务端 ZIP"/> : null}
      </> : null}
    </> : busy ? <p className="muted">正在核验项目内的 JAR</p> : null}
  </section>
}
