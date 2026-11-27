import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { GiteePreflight, MobileCiWorkflow, MobileTestMatrixState } from '../shared/testMatrix'
import { rpc } from './bridge'
import type { Project } from './types'

const names = { build: '构建', junit: 'JUnit', gametest: 'GameTest', client: '客户端', 'dedicated-server': '专用服务端' }
const statuses = { not_run: '未运行', unsupported: '暂不支持', running: '运行中', passed: '当次通过', observed: '已观察', failed: '当次失败', incomplete: '证据不全' }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

export default function TestMatrix({ project, revision }: { project: Project; revision?: string }) {
  const [state, setState] = useState<MobileTestMatrixState>()
  const [workflow, setWorkflow] = useState<MobileCiWorkflow>()
  const [gitee,setGitee]=useState<GiteePreflight>()
  const [checkingGitee,setCheckingGitee]=useState(false)
  const [refresh, setRefresh] = useState(0)
  const [reading, setReading] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const output = useRef<HTMLTextAreaElement>(null)
  const current = state?.projectId === project.id ? state : undefined
  const ci = workflow?.projectId === project.id ? workflow : undefined

  useEffect(() => {
    let active = true
    setReading(true)
    setError('')
    void rpc<MobileTestMatrixState>('query', { projectId: project.id, operation: 'test_matrix' })
      .then(value => { if (active) setState(value) })
      .catch(reason => { if (active) setError(message(reason)) })
      .finally(() => { if (active) setReading(false) })
    return () => { active = false }
  }, [project.id, refresh, revision])

  const generate = async () => {
    setGenerating(true)
    setError('')
    setCopyStatus('')
    try { setWorkflow(await rpc<MobileCiWorkflow>('query', { projectId: project.id, operation: 'ci_workflow' })) }
    catch (reason) { setError(message(reason)) }
    finally { setGenerating(false) }
  }

  const copy = async (yaml: string) => {
    try { await navigator.clipboard.writeText(yaml); setCopyStatus('已复制 YAML') }
    catch {
      output.current?.focus()
      output.current?.select()
      setCopyStatus('已选中 YAML，请使用系统菜单复制')
    }
  }

  return <section className="pack-modules" aria-label="本地测试矩阵">
    <div className="section-toolbar">
      <span>本地测试记录</span>
      <button type="button" className="icon-button" aria-label="刷新本地测试矩阵" disabled={reading}
        onClick={() => setRefresh(value => value + 1)}><RefreshCw size={17}/></button>
    </div>
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {current ? <>
      <p className="muted">以下为当次运行记录。当前更改需要重新验证。</p>
      {current.rows.map(row => <article className="pack-module" key={row.target}>
        <div className="pack-module-heading"><strong>{names[row.target]}</strong><small>{statuses[row.status]}</small></div>
        <p className="muted">{row.detail}</p>
        {row.reference ? <small>{new Date(row.reference.startedAt).toLocaleString()}{row.reference.module ? ' · ' + row.reference.module : ''}</small> : null}
      </article>)}
    </> : reading ? <p className="muted">正在读取本地测试记录</p> : null}
    <details>
      <summary>GitHub Actions 配置</summary>
      <button type="button" className="text-button" disabled={generating} onClick={() => void generate()}>
        {generating ? '正在检查项目配置' : ci ? '重新生成 CI 配置' : '生成 CI 配置'}
      </button>
      {ci?.notes.map(note => <p className="muted" key={note}>{note}</p>)}
      {ci?.yaml ? <>
        <label className="field">{ci.file}<textarea ref={output} value={ci.yaml} readOnly rows={8} aria-label="GitHub Actions YAML"/></label>
        <button type="button" className="secondary-button" onClick={() => void copy(ci.yaml!)}>复制 YAML</button>
        <span className="muted" role="status">{copyStatus}</span>
      </> : null}
    </details>
    <details><summary>Gitee Go 构建预检</summary>
      <button className="text-button" disabled={checkingGitee} onClick={async()=>{
        setCheckingGitee(true);setError('')
        try{setGitee(await rpc<GiteePreflight>('query',{projectId:project.id,operation:'gitee_preflight'}))}
        catch(e){setError(message(e))}
        finally{setCheckingGitee(false)}
      }}>{checkingGitee?'正在检查':'检查本地仓库和流水线'}</button>
      {gitee?.projectId===project.id&&<>
        {gitee.repository&&<p>{gitee.repository}</p>}{gitee.commit&&<p>{gitee.branch} · {gitee.commit.slice(0,12)}</p>}
        {gitee.files.map(f=><p key={f.file}>{f.file} · {f.stages} 个阶段 · {f.sha256.slice(0,12)}</p>)}
        {gitee.notes.map(n=><p key={n}>{n}</p>)}
      </>}
    </details>
  </section>
}
