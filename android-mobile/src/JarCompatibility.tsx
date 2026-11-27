import {useState} from 'react'
import type {JarCompatibilityPage} from '../shared/jarCompatibility'
import type {JarComparisonSource} from '../shared/uploadedJar'
import {rpc} from './bridge'

const labels={missing:'目标 JAR 缺少类',changed:'类条目已变更',versioned:'目标只有版本化类条目'}

export default function JarCompatibility({projectId,before,after,onBack}:{
  projectId:string;before:JarComparisonSource;after:JarComparisonSource;onBack():void
}){
  const [path,setPath]=useState('')
  const [query,setQuery]=useState('')
  const [checkedQuery,setCheckedQuery]=useState('')
  const [result,setResult]=useState<JarCompatibilityPage>()
  const [offsets,setOffsets]=useState<number[]>([])
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)

  async function check(source:string,filter:string,positions:number[],revision?:string){
    setBusy(true);setError('')
    try{
      const value=await rpc<JarCompatibilityPage>('query',{
        operation:'jar_compatibility',projectId,path:source,beforePath:before.path,afterPath:after.path,
        beforeRevision:before.revision,afterRevision:after.revision,query:filter,offset:positions.at(-1),revision
      })
      setResult(value);setCheckedQuery(filter);setOffsets(positions)
    }catch(reason){setResult(undefined);setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  return <section className="task-list" aria-label="依赖类引用">
    <div className="section-toolbar"><span>依赖类引用</span><button className="text-button" onClick={onBack}>返回版本比较</button></div>
    <form className="task" onSubmit={event=>{event.preventDefault();void check(path.trim(),query.trim(),[0])}}>
      <label className="field">使用方 JAR<input aria-label="使用方 JAR" placeholder="项目内的 JAR 路径" value={path}
        maxLength={512} onChange={event=>setPath(event.target.value)}/></label>
      <label className="field">类名筛选<input aria-label="类名筛选" placeholder="可选" value={query} maxLength={160} onChange={event=>setQuery(event.target.value)}/></label>
      <button className="secondary-button" disabled={busy||!/\.jar$/i.test(path.trim())}>检查类引用</button>
    </form>
    <article className="task" aria-busy={busy}>
      {busy?<p role="status">正在核对类引用</p>:null}
      {error?<p className="task-error" role="alert">{error}</p>:null}
      {result?<>
        <p>本页读取 {result.coverage.scanned} 类 · 跳过 {result.coverage.skipped} · 共 {result.coverage.total} 类</p>
        {result.coverage.versioned?<p className="muted">使用方另有 {result.coverage.versioned} 个版本化条目，未扫描。</p>:null}
        <details><summary>JAR 来源和版本</summary>
          {[result.source,result.before,result.after].map((jar,index)=><p key={jar.path} style={{overflowWrap:'anywhere'}}>
            {['使用方','基准','目标'][index]} · {jar.path} · {jar.declaredVersion?.value??'未声明版本'}<br/><small>{jar.sha256}</small>
          </p>)}
        </details>
        {result.findings.map(finding=><div key={finding.sourceClass+':'+finding.symbol} className="task" style={{overflowWrap:'anywhere'}}>
          <strong>{labels[finding.status]}</strong>
          <div>{finding.symbol}</div><small>引用位置 {finding.sourceClass}</small>
          {finding.status==='versioned'?<div><small>目标位置 {finding.targetEntry}</small></div>:null}
        </div>)}
        {!result.totalFindings?<p>本页未发现相关差异</p>:null}
        {result.totalFindings>result.findings.length?<p className="muted">已显示 {result.findings.length} / {result.totalFindings} 项，缩小类名筛选可定位其余结果。</p>:null}
        <p className="muted">仅核对所选 JAR 的类条目。方法、字段和游戏运行兼容性待验证。</p>
        <div className="section-toolbar">
          <button className="text-button" disabled={busy||offsets.length<2}
            onClick={()=>void check(result.source.path,checkedQuery,offsets.slice(0,-1),result.revision)}>上一页</button>
          <button className="text-button" disabled={busy||result.nextOffset===null}
            onClick={()=>{if(result.nextOffset!==null)void check(result.source.path,checkedQuery,[...offsets,result.nextOffset],result.revision)}}>下一页</button>
        </div>
      </>:null}
    </article>
  </section>
}
