import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { rpc } from './bridge'
import type { UploadedLogPage } from '../shared/uploadedLog'

export default function UploadedLog({ projectId, path }: { projectId: string; path: string }) {
  const [search, setSearch] = useState('')
  const [request, setRequest] = useState({ query: '', issuesOnly: false, history: [1], revision: undefined as string | undefined })
  const [result, setResult] = useState<UploadedLogPage>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    void rpc<UploadedLogPage>('query', { operation: 'uploaded_log', projectId, path, query: request.query,
      startLine: request.history.at(-1), issuesOnly: request.issuesOnly, revision: request.revision }).then(value => {
      if (active) setResult(value)
    }, reason => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [projectId, path, request])
  const reload = (query: string, issuesOnly = request.issuesOnly) => setRequest({ query, issuesOnly, history: [1], revision: undefined })
  const go = (direction: 'previous' | 'next') => {
    if (!result || busy || error) return
    if (direction === 'next' && result.nextLine === null) return
    setRequest({ ...request, revision: result.source.revision, history: direction === 'previous' ? request.history.slice(0, -1) : [...request.history, result.nextLine!] })
  }

  return <section className="task-list" aria-label="上传日志">
    <form className="file-search" onSubmit={event => { event.preventDefault(); reload(search.trim()) }}>
      <input aria-label="搜索日志" placeholder="搜索日志" maxLength={160} value={search} onChange={event => setSearch(event.target.value)}/>
      <button className="icon-button" aria-label="查找日志" type="submit"><Search size={18}/></button>
    </form>
    <div className="section-toolbar"><label className="check-field"><input type="checkbox" checked={request.issuesOnly} onChange={event => reload(search.trim(), event.target.checked)}/>仅错误和警告</label><small>脱敏预览</small></div>
    <article className="task" aria-busy={busy}>
      {error ? <p className="task-error" role="alert">{error}<button className="text-button" onClick={() => reload(request.query)}>重新读取</button></p> :
        <pre style={{ minHeight: 100 }}>{busy ? '正在读取日志…' : result?.rows.length ? result.rows.map(row => `${row.line}  ${row.text}`).join('\n') : request.query || request.issuesOnly ? '此段没有匹配内容' : '此段没有日志'}</pre>}
      {!busy && !error && result ? <div className="section-toolbar">
        <button className="text-button" disabled={request.history.length <= 1} onClick={() => go('previous')}>上一段</button>
        <small>{result.scannedTo >= result.startLine ? `${result.startLine}–${result.scannedTo} 行` : '无可读行'}</small>
        <button className="text-button" disabled={result.nextLine === null} onClick={() => go('next')}>下一段</button>
      </div> : null}
    </article>
  </section>
}
