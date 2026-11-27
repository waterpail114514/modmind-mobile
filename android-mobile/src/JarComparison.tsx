import { lazy, Suspense, useEffect, useState } from 'react'
import { rpc } from './bridge'
import type { JarComparisonSource, UploadedJarComparison, UploadedJarSource } from '../shared/uploadedJar'

const labels = { added: '新增', removed: '移除', changed: '变更' } as const
const JarCompatibility = lazy(() => import('./JarCompatibility'))
const bytes = (value: number | undefined) => value === undefined ? '—' : value.toLocaleString() + ' B'

function Source({ label, source }: { label: string; source: JarComparisonSource }) {
  return <p style={{ overflowWrap: 'anywhere' }}>
    <strong>{label}</strong> {source.path}<br/>
    {source.declaredVersion ? '声明版本 ' + source.declaredVersion.value + ' · ' + source.declaredVersion.descriptor : '未提取到版本声明'}<br/>
    <small>SHA-256 {source.sha256}</small>
  </p>
}

export default function JarComparison({ projectId, baseline, path, onCancel }: {
  projectId: string; baseline: UploadedJarSource; path: string; onCancel(): void
}) {
  const [request, setRequest] = useState<{ offsets: number[]; revision?: string; otherRevision?: string }>({ offsets: [0], revision: baseline.revision })
  const [result, setResult] = useState<UploadedJarComparison>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [references, setReferences] = useState(false)
  useEffect(() => {
    let active = true
    setBusy(true)
    setError('')
    void rpc<UploadedJarComparison>('query', { operation: 'compare_jars', projectId, path: baseline.path, otherPath: path,
      revision: request.revision, otherRevision: request.otherRevision, offset: request.offsets.at(-1) }).then(value => {
      if (active) setResult(value)
    }, reason => {
      if (!active) return
      setResult(undefined)
      setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [projectId, baseline.path, path, request])
  const changePage = (offsets: number[]) => {
    if (result) setRequest({ offsets, revision: result.before.revision, otherRevision: result.after.revision })
  }
  if(references&&result)return <Suspense fallback={<p className="muted">正在打开</p>}>
    <JarCompatibility projectId={projectId} before={result.before} after={result.after} onBack={()=>setReferences(false)}/>
  </Suspense>
  return <section className="task-list" aria-label="JAR 版本比较">
    <article className="task" aria-busy={busy}>
      <div className="task-title"><strong>版本差异</strong><button className="text-button" onClick={onCancel}>结束比较</button></div>
      {result ? <>
        <p>新增 {result.summary.added} · 移除 {result.summary.removed} · 变更 {result.summary.changed}</p>
        <small>受影响条目解压大小 {bytes(result.summary.affectedBytesBefore)} → {bytes(result.summary.affectedBytesAfter)}</small>
        <details><summary>版本来源</summary><Source label="基准" source={result.before}/><Source label="比较" source={result.after}/></details>
        <small>按条目大小和 CRC32 比较。运行兼容性未验证。</small>
        <div className="test-actions"><button className="text-button" disabled={busy} onClick={()=>setReferences(true)}>检查依赖类引用</button></div>
      </> : null}
      {error ? <p className="task-error" role="alert">{error}<button className="text-button" onClick={() => setRequest({ offsets: [0] })}>重新比较</button></p> :
        <pre style={{ minHeight: 100 }}>{busy ? '正在比较 JAR…' : result?.entries.length ? result.entries.map(entry =>
          labels[entry.change] + ' ' + entry.path + '\n' + bytes(entry.before?.size) + ' → ' + bytes(entry.after?.size)).join('\n\n')
          : result?.before.sha256 === result?.after.sha256 ? '两份 JAR 的 SHA-256 相同' : '未发现条目差异，归档 SHA-256 不同'}</pre>}
      {result && !error ? <div className="section-toolbar">
        <button className="text-button" disabled={busy || request.offsets.length <= 1} onClick={() => changePage(request.offsets.slice(0, -1))}>上一页</button>
        <button className="text-button" disabled={busy || result.nextOffset === null} onClick={() => {
          if (result.nextOffset !== null) changePage([...request.offsets, result.nextOffset])
        }}>下一页</button>
      </div> : null}
    </article>
  </section>
}
