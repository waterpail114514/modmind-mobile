import { lazy, Suspense, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { rpc } from './bridge'
import type { JarDescriptor, UploadedJarPage, UploadedJarSource } from '../shared/uploadedJar'
const JarSources = lazy(() => import('./JarSources'))

interface Request {
  query: string
  history: number[]
  revision?: string
  entry?: JarDescriptor
}

export default function UploadedJar({ projectId, path, initialSource, initialLine, readOnly, onCompare }: { projectId: string; path: string; initialSource?:{entry?:string;revision?:string};initialLine?:number;readOnly: boolean; onCompare(source: UploadedJarSource): void }) {
  const [query, setQuery] = useState('')
  const [request, setRequest] = useState<Request>({ query: '', history: [0],revision:initialSource?.revision })
  const [result, setResult] = useState<UploadedJarPage>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [research, setResearch] = useState(Boolean(initialSource?.entry))
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    void rpc<UploadedJarPage>('query', { operation: 'uploaded_jar', projectId, path, query: request.query, offset: request.history.at(-1), revision: request.revision, entry: request.entry }).then(value => {
      if (active) setResult(value)
    }, reason => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [projectId, path, request])

  if (research && result) return <Suspense fallback={<p className="muted">正在打开源码研究</p>}>
    <JarSources projectId={projectId} source={result.source} initialEntry={initialSource?.entry} initialLine={initialLine} readOnly={readOnly} onClose={() => setResearch(false)}/>
  </Suspense>
  return <section className="task-list" aria-label="JAR 预览">
    <form className="file-search" onSubmit={event => { event.preventDefault(); setRequest({ query: query.trim(), history: [0] }) }}>
      <input aria-label="搜索 JAR 条目" placeholder="搜索 JAR 条目" maxLength={160} value={query} onChange={event => setQuery(event.target.value)}/>
      <button className="icon-button" aria-label="查找 JAR 条目" type="submit"><Search size={18}/></button>
    </form>
    <article className="task" aria-busy={busy}>
      <div className="section-toolbar">
        <button className="text-button" disabled={busy || !!error || !result} onClick={() => { if (result) onCompare(result.source) }}>比较版本</button>
        <button className="text-button" disabled={busy || !!error || !result?.summary.classEntries} onClick={() => setResearch(true)}>查看源码</button>
      </div>
      {result ? <><p className="muted">{result.summary.entries} 个条目 · {result.summary.classEntries} 个类文件 · {result.summary.nestedJars} 个内嵌 JAR</p>
        {result.descriptors.length ? <label className="field">声明文件<select aria-label="声明文件" value={request.entry ?? ''} disabled={busy} onChange={event => setRequest({ ...request, entry: (event.target.value || undefined) as JarDescriptor | undefined, revision: result.source.revision })}>
          <option value="">查看条目</option>{result.descriptors.map(name => <option key={name} value={name}>{name}</option>)}
        </select></label> : null}</> : null}
      {error ? <p className="task-error" role="alert">{error}<button className="text-button" onClick={() => setRequest({ query: query.trim(), history: [0] })}>重新读取</button></p> :
        <pre style={{ minHeight: 100 }}>{busy ? '正在读取 JAR…' : result?.descriptor ? result.descriptor.text || '空声明文件' : result?.entries.map(entry => entry.path).join('\n') || '没有匹配条目'}</pre>}
      {!busy && !error && result && !request.entry ? <div className="section-toolbar">
        <button className="text-button" disabled={request.history.length <= 1} onClick={() => setRequest({ ...request, history: request.history.slice(0, -1), revision: result.source.revision })}>上一页</button>
        <button className="text-button" disabled={result.nextOffset === null} onClick={() => { if (result.nextOffset !== null) setRequest({ ...request, history: [...request.history, result.nextOffset], revision: result.source.revision }) }}>下一页</button>
      </div> : null}
    </article>
  </section>
}
