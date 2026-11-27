import { useEffect, useState } from 'react'
import ArtifactResult from './ArtifactResult'
import { rpc } from './bridge'
import { waitJob } from './jobs'
import { errorMessage, type LinkRecord } from './linkClient'
import LinkExchangePanel from './LinkExchangePanel'
import type { Artifact, Project } from './types'

interface PortableChat { id: string; title: string; surface: 'workspace' | 'inspiration' }

export default function LinkBundlePanel({ project, onImport, deviceId, storage, onReceive }: {
  project: Project | null; onImport(): void; deviceId?: string; storage: boolean; onReceive(preview: LinkRecord): void
}) {
  const [chats, setChats] = useState<PortableChat[]>()
  const [selected, setSelected] = useState<string[]>([])
  const [artifact, setArtifact] = useState<Artifact>()
  const [job, setJob] = useState('')
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const projectId = project?.id

  useEffect(() => {
    if (!projectId) return
    let active = true
    void Promise.all((['workspace','inspiration'] as const).map(surface =>
      rpc<{ conversations: PortableChat[] }>('ai', { operation: 'list', projectId, surface, includeArchived: true })
    )).then(results => {
      if (active) setChats(results.flatMap(result => result.conversations))
    }).catch(reason => { if (active) { setError(errorMessage(reason)); setChats([]) } })
    return () => { active = false }
  }, [projectId])

  const create = async () => {
    if (busy || !projectId) return
    setBusy(true); setError(''); setProgress('准备工程')
    try {
      const result = await rpc<{ id: string }>('project', { operation: 'link_archive', projectId, conversationIds: selected })
      setJob(result.id)
      setArtifact(await waitJob(result.id, update => setProgress(update.phase)))
    } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false); setJob(''); setProgress('') }
  }
  return <div className="link-view">
    <button className="secondary-button" disabled={busy} onClick={onImport}>导入交接包</button>
    {project ? <section className="link-job">
      <p>{project.name}</p>
      {chats?.length ? <details>
        <summary>选择对话 · 已选 {selected.length} 条</summary>
        {chats.map(chat => <label className="file-row link-check" key={chat.id}>
          <input type="checkbox" disabled={busy || selected.length >= 50 && !selected.includes(chat.id)} checked={selected.includes(chat.id)}
            onChange={event => setSelected(previous => event.target.checked ? [...previous, chat.id] : previous.filter(id => id !== chat.id))}/>
          <span>{chat.title}<small>{chat.surface === 'workspace' ? '工作台' : '灵感台'}</small></span>
        </label>)}
      </details> : null}
      <button className="primary-button" disabled={busy || !chats} onClick={() => void create()}>生成交接包</button>
      {progress ? <div className="job-progress" role="status">{progress}{job ? <button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId: job }).catch(reason => setError(errorMessage(reason)))}>取消</button> : null}</div> : null}
    </section> : null}
    {artifact ? <ArtifactResult artifact={artifact} label="工程交接包"/> : null}
    {deviceId && storage ? <LinkExchangePanel key={deviceId}
      artifact={artifact} onReceive={onReceive}/> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
  </div>
}
