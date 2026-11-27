import { useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { jarAdoptionTitle, jarDecompileTitle, type JarSourceCursor, type JarSourceResult } from '../shared/jarSources'
import type { UploadedJarSource } from '../shared/uploadedJar'
import { rpc } from './bridge'

interface Job { id: string; title: string; status: string; phase: string; error?: string; result?: { project?: { name: string } } }
interface Request { entry?: string; query?: string; pages: JarSourceCursor[] }
const listRequest = (): Request => ({ pages: [{}] })
const message = (error: unknown) => error instanceof Error ? error.message : String(error)
const bytes = (value: number) => value.toLocaleString() + ' B'

export default function JarSources({ projectId, source, initialEntry, initialLine, readOnly, onClose }: {
  projectId: string; source: UploadedJarSource; initialEntry?:string;initialLine?:number;readOnly: boolean; onClose(): void
}) {
  const confirm = useConfirmDialog()
  const [request, setRequest] = useState<Request>(()=>initialEntry?{entry:initialEntry,pages:[{startLine:initialLine}]}:listRequest())
  const [result, setResult] = useState<JarSourceResult>()
  const [loading, setLoading] = useState(true)
  const [readError, setReadError] = useState('')
  const [jobError, setJobError] = useState('')
  const [starting, setStarting] = useState(false)
  const [job, setJob] = useState<Job>()
  const [query, setQuery] = useState('')
  const running = job?.status === 'running'

  useEffect(() => {
    let active = true
    setLoading(true)
    setReadError('')
    void rpc<JarSourceResult>('query', { operation: 'jar_sources', projectId, path: source.path, revision: source.revision,
      entry: request.entry, query: request.query, ...request.pages.at(-1) }).then(value => {
      if (active) setResult(value)
    }, error => { if (active) setReadError(message(error)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [projectId, source.path, source.revision, request])

  useEffect(() => {
    let active = true
    void rpc<{ jobs: Job[] }>('job', { operation: 'list', projectId }).then(({ jobs }) => {
      const current = jobs.find(job => job.status === 'running' && [jarDecompileTitle(source.path), jarAdoptionTitle(source.path)].includes(job.title))
      if (active && current) setJob(previous => previous ?? current)
    }).catch(() => undefined)
    return () => { active = false }
  }, [projectId, source.path])

  useEffect(() => {
    if (!job || !running) return
    let active = true, timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const current = await rpc<Job>('job', { operation: 'status', projectId, jobId: job.id })
        if (!active) return
        setJob(current)
        if (current.status === 'running') timer = setTimeout(poll, 800)
        else {
          if (current.status !== 'completed') setJobError(current.error || current.phase)
          setRequest(listRequest())
        }
      } catch (error) { if (active) { setJobError(message(error)); setJob(undefined); setRequest(listRequest()) } }
    }
    timer = setTimeout(poll, 800)
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, job?.id, running])

  async function start() {
    if (!result) return
    const prepare = !result.toolPrepared
    if (!await confirm.confirm({ title: '生成 JAR 源码预览？',
      message: '确认你有权研究此 JAR。' + (prepare ? `将从 Maven Central 下载 Vineflower ${result.tool.version}（${bytes(result.tool.bytes)}），并校验 SHA-256。` : '将使用已校验的本地 Vineflower。'),
      confirmLabel: prepare ? '准备并反编译' : '开始反编译', cancelLabel: '取消', actionIcon: 'continue' })) return
    setJobError('')
    setStarting(true)
    try {
      setJob(await rpc<Job>('task', { operation: 'decompile_jar', projectId, path: source.path, revision: source.revision,
        ...(prepare ? { allowDownload: true } : {}) }))
    } catch (error) { setJobError(message(error)); setRequest(listRequest()) }
    finally { setStarting(false) }
  }

  async function adopt(asModule=false) {
    if (!result?.adoption || readOnly || starting || running) return
    if (!await confirm.confirm({ title: asModule?'创建整合包源码模块？':'创建独立源码工程？',
      message: '确认你有权复制并已阅读反编译源码条款。将保留原 JAR，并在工程中记录来源和条款接受信息。',
      detail: `目标 Fabric ${result.adoption.minecraftVersion}，条款 ${result.adoption.termsVersion}。可编辑 Java 源码，构建需补齐配置、映射和依赖。`,
      confirmLabel: '同意并创建', cancelLabel: '取消', actionIcon: 'continue' })) return
    setStarting(true)
    setJobError('')
    try {
      setJob(await rpc<Job>('task', { operation: 'jar_adopt_sources', projectId, path: source.path, revision: source.revision,
        sha256: source.sha256, termsVersion: result.adoption.termsVersion,asModule, confirmed: true }))
    } catch (error) { setJobError(message(error)) }
    finally { setStarting(false) }
  }

  const page = result?.page
  const open = (entry: string, startLine?: number) => setRequest({ entry, pages: [{ startLine }] })
  const cancel = () => { if (job) void rpc('job', { operation: 'cancel', projectId, jobId: job.id }).catch(error => setJobError(message(error))) }

  return <section className="task-list" aria-label="JAR 源码研究">
    <article className="task" aria-busy={loading || starting || running}>
      <div className="task-title"><strong>JAR 源码</strong><button className="text-button" onClick={onClose}>返回条目</button></div>
      {result ? <details style={{ overflowWrap: 'anywhere' }}>
        <summary>来源与容量</summary>
        <p>{result.source.path} · {bytes(result.source.bytes)}<br/><small>SHA-256 {result.source.sha256}</small></p>
        <p>Vineflower {result.tool.version} · {result.tool.license} · {bytes(result.tool.bytes)}<br/>
          <small>{result.tool.url}<br/>SHA-256 {result.tool.sha256}</small></p>
        {result.cache ? <p>源码缓存 {bytes(result.cache.bytes)} · {result.cache.files} 个文件</p> : null}
      </details> : null}
      {readError ? <p className="task-error" role="alert">{readError}<button className="text-button" onClick={() => setRequest(listRequest())}>重新读取</button></p> : null}
      {jobError ? <p className="task-error" role="alert">{jobError}</p> : null}
      {running ? <div className="job-progress" role="status"><span>{job.phase}</span>{!readOnly ? <button className="text-button" onClick={cancel}>取消任务</button> : null}</div> : null}
      {job?.status === 'completed' && job.result?.project ? <p role="status" style={{ overflowWrap: 'anywhere' }}>已创建「{job.result.project.name}」。可从项目列表打开。</p> : null}
      {!readOnly && result?.adoption && page && !readError ? <details style={{ overflowWrap: 'anywhere' }}>
        <summary>创建源码工程</summary>
        <p style={{ whiteSpace: 'pre-wrap' }}>{result.adoption.terms}</p>
        <button className="secondary-button" disabled={loading || starting || running} onClick={() => void adopt()}>创建独立工程</button>{result.adoption.moduleSupported?<button className="secondary-button" disabled={loading||starting||running} onClick={()=>void adopt(true)}>创建整合包模块</button>:null}
      </details> : null}
      {!loading && !readError && result && !page && !running ? result.unavailable ? <p className="muted">{result.unavailable}</p> : readOnly ? <p className="muted">尚无源码缓存</p> :
        <button className="text-button" disabled={starting} onClick={() => void start()}>{result.toolPrepared ? '反编译源码' : '准备组件并反编译'}</button> : null}
      {page && !readError ? <>
        <form className="file-search" onSubmit={event => { event.preventDefault(); setRequest({ pages: [{}], query: query.trim() || undefined }) }}>
          <input aria-label="搜索 JAR 源码" placeholder="搜索源码" maxLength={160} value={query} onChange={event => setQuery(event.target.value)}/>
          <button className="icon-button" type="submit" aria-label="查找源码"><Search size={18}/></button>
        </form>
        {page.kind !== 'files' ? <button className="text-button" onClick={() => { setQuery(''); setRequest(listRequest()) }}>返回源码文件</button> : null}
        {loading ? <p className="muted">正在读取源码…</p> : page.kind === 'text' ? <>
          <p style={{ overflowWrap: 'anywhere' }}>{page.path}</p><pre style={{ minHeight: 100 }}>{page.lines.map(line => `${line.line}  ${line.text}${line.truncated ? '…' : ''}`).join('\n') || '这一页没有源码'}</pre>
        </> : page.kind === 'files' ? page.files.map(file => <button className="text-button" key={file.path} style={{ overflowWrap: 'anywhere', textAlign: 'left' }} onClick={() => open(file.path)}>{file.path}</button>)
          : page.matches.length ? page.matches.map(line => <button className="text-button" key={line.path + ':' + line.line} style={{ overflowWrap: 'anywhere', textAlign: 'left' }} onClick={() => open(line.path, line.line)}>{line.path} · {line.line}<br/><small>{line.text}{line.truncated ? '…' : ''}</small></button>)
          : <p className="muted">{page.next ? '这部分源码没有匹配' : '没有匹配源码'}</p>}
        <div className="section-toolbar">
          <button className="text-button" disabled={loading || request.pages.length <= 1} onClick={() => setRequest({ ...request, pages: request.pages.slice(0, -1) })}>上一页</button>
          <button className="text-button" disabled={loading || !page.next} onClick={() => { if (page.next) setRequest({ ...request, pages: [...request.pages, page.next] }) }}>下一页</button>
        </div>
      </> : loading && !readError ? <p className="muted">正在检查源码缓存…</p> : null}
    </article>
    {confirm.dialog}
  </section>
}
