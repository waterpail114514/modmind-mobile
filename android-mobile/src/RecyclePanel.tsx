import {useCallback, useEffect, useState} from 'react'
import {LoaderCircle, MoreHorizontal, RotateCcw, Trash2} from 'lucide-react'
import {useConfirmDialog, usePromptDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {rpc} from './bridge'
import {size} from './jobs'

export default function RecyclePanel({projectId, onRestored}: {projectId?: string; onRestored?(): void}) {
  const [info, setInfo] = useState<any>(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const confirm = useConfirmDialog(), prompt = usePromptDialog()
  const call = (operation: string, input: object = {}) => rpc<any>(projectId ? 'project' : 'recycle', {operation: projectId ? ({list: 'recycle', restore: 'restore_recycled', purge: 'purge_recycled'} as Record<string, string>)[operation] : operation, ...(projectId ? {projectId} : {}), ...input})
  const refresh = useCallback(async () => {
    const value = await rpc<any>(projectId ? 'project' : 'recycle', {operation: projectId ? 'recycle' : 'list', ...(projectId ? {projectId} : {})})
    setInfo(value)
  }, [projectId])
  useEffect(() => {void refresh().catch(e => setError(e.message))}, [refresh])
  const act = async (operation: 'restore' | 'purge', entry: any, elsewhere = false) => {
    let to: string | null = null
    if (elsewhere) {
      to = await prompt.prompt({title: '恢复到其他位置', inputLabel: '项目相对路径', value: entry.path, confirmLabel: '恢复内容'})
      if (!to) return
    } else if (operation === 'purge' && !await confirm.confirm({title: '永久清除「' + (entry.kind === 'project' ? entry.projectName : entry.path.split('/').pop()) + '」？', message: '此回收内容将永久删除，无法再从回收站恢复。', confirmLabel: '永久清除', tone: 'danger'})) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await call(operation, {entryId: entry.id, confirmed: true, ...(to ? {to} : {})})
      await refresh(); setNotice(operation === 'restore' ? '已恢复' : '已清除，回收占用减少约 ' + size(result.releasedBytes)); if (operation === 'restore') onRestored?.()
    } catch (e) {setError((e as Error).message)} finally {setBusy(false)}
  }
  return <div className="panel-scroll recycle-panel">
    <div className="setting-row"><span>回收占用（全应用）</span><span>{info ? size(info.bytes) + ' / ' + size(info.limit) : '正在读取'}</span></div>
    <p className="muted">最多保留 {info?.maxEntries ?? 64} 项，满后需手动整理。恢复不会覆盖同名内容。</p>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}{notice ? <p className="inline-notice" role="status">{notice}</p> : null}
    {!info ? <div className="loading-row"><LoaderCircle size={18} className="spin"/>正在读取回收内容</div> : !info.entries.length ? <p className="empty-small">{projectId ? '没有回收的文件或目录' : '没有回收的项目'}</p> : info.entries.map((entry: any) => <div className="restore-row" key={entry.id}>
      <span><strong>{entry.kind === 'project' ? entry.projectName : entry.path}</strong><small>{new Date(entry.createdAt).toLocaleString()} · {size(entry.bytes)}</small></span>
      <button className="icon-button" aria-label={'恢复 ' + (entry.kind === 'project' ? entry.projectName : entry.path)} disabled={busy || entry.state !== 'stored'} onClick={() => void act('restore', entry)}><RotateCcw size={18}/></button>
      <details className="file-actions"><summary aria-label={'回收操作 ' + entry.path}><MoreHorizontal size={20}/></summary><div>{projectId ? <button disabled={busy} onClick={event => {event.currentTarget.closest('details')?.removeAttribute('open'); void act('restore', entry, true)}}>恢复到其他位置</button> : null}<button className="danger" disabled={busy} onClick={event => {event.currentTarget.closest('details')?.removeAttribute('open'); void act('purge', entry)}}><Trash2 size={16}/>永久清除</button></div></details>
    </div>)}
    {confirm.dialog}{prompt.dialog}
  </div>
}
