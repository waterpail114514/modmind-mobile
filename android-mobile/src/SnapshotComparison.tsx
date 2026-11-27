import {useEffect,useState} from 'react'
import {ChevronRight,LoaderCircle} from 'lucide-react'
import {snapshotComparisonPageSize,type SnapshotChange,type SnapshotComparisonFile,type SnapshotComparisonPage,type SnapshotFileVersion} from '../shared/snapshotComparison'
import {rpc} from './bridge'
import {size} from './jobs'
import './snapshotComparison.css'

const labels:Record<SnapshotChange,string>={conflict:'冲突',replace:'将替换',add:'将补回',retain:'保留',same:'相同'}
const message=(error:unknown)=>error instanceof Error?error.message:String(error)

function FileVersion({label,version,text,unavailable,segmented}:{label:string;version?:SnapshotFileVersion;text?:string;unavailable?:boolean;segmented:boolean}) {
  return <section className="snapshot-version">
    <strong>{label}</strong>
    {!version?<p className="muted">没有此文件</p>:text!==undefined?<pre>{text||'空文件'}</pre>:<>
      {unavailable?<p className="muted">此段无法按 UTF-8 预览</p>:segmented?<p className="muted">此版本没有这一段</p>:null}
      <p className="muted">{size(version.size)}</p>
    </>}
  </section>
}

export default function SnapshotComparison({projectId,point,busy,back,restore}:{projectId:string;point:{id:string;label:string;createdAt:string};busy:boolean;back():void;restore(report:SnapshotComparisonPage):void}){
  const [page,setPage]=useState<SnapshotComparisonPage>()
  const [change,setChange]=useState<SnapshotChange>()
  const [offset,setOffset]=useState(0)
  const [file,setFile]=useState<SnapshotComparisonFile>()
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState('')
  const base={projectId,snapshotId:point.id}

  useEffect(()=>{
    let active=true
    void rpc<SnapshotComparisonPage>('project',{...base,operation:'snapshot_compare'}).then(value=>{
      if(active)setPage(value)
    }).catch(reason=>{if(active)setError(message(reason))}).finally(()=>{if(active)setLoading(false)})
    return()=>{active=false}
  },[projectId,point.id])

  const run=async(work:()=>Promise<void>)=>{
    setLoading(true);setError('')
    try{await work()}catch(reason){setError(message(reason))}finally{setLoading(false)}
  }
  const list=(next:number,filter:SnapshotChange|undefined,refresh=false)=>void run(async()=>{
    const report=await rpc<SnapshotComparisonPage>('project',{...base,operation:'snapshot_compare',offset:next,...(filter?{change:filter}:{}),...(!refresh&&page?{revision:page.revision}:{})})
    setFile(undefined);setPage(report);setOffset(next);setChange(filter)
  })
  const openFile=(path:string,index=0)=>void run(async()=>{
    setFile(await rpc<SnapshotComparisonFile>('project',{...base,operation:'snapshot_compare_file',revision:page!.revision,path,segment:index}))
  })
  const disabled=loading||busy
  const affected=page?(page.counts.add+page.counts.replace):0

  return <div className="snapshot-comparison">
    <div className="section-toolbar snapshot-toolbar">
      <button className="text-button" disabled={disabled} onClick={()=>{if(file){setFile(undefined);setError('')}else back()}}>{file?'返回文件列表':'返回恢复点'}</button>
      <button className="text-button" disabled={disabled} onClick={()=>list(0,change,true)}>重新比较</button>
    </div>
    <p className="snapshot-point"><strong>{point.label}</strong><small>{new Date(point.createdAt).toLocaleString()}</small></p>
    {page&&!file?<>
      <p className="snapshot-counts">补回 {page.counts.add} · 替换 {page.counts.replace} · 相同 {page.counts.same} · 保留 {page.counts.retain}{page.counts.conflict?' · 冲突 '+page.counts.conflict:''}</p>
      <p className="muted">仅恢复点收录的文件可补回或替换。其他文件，包括 JAR 和缓存，继续保留。</p>
      <label className="field">比较文件<select disabled={disabled} value={change??''} onChange={event=>list(0,event.target.value as SnapshotChange||undefined)}>
        <option value="">全部</option>{Object.entries(labels).map(([value,label])=><option value={value} key={value}>{label} · {page.counts[value as SnapshotChange]}</option>)}
      </select></label>
      <div className="snapshot-file-list" aria-busy={loading}>
        {!page.entries.length?<p className="muted">这一类没有文件</p>:page.entries.map(entry=>
          entry.change==='conflict'||entry.change==='retain'?<div className="snapshot-file-row" key={entry.path}><span>{entry.path}</span><small>{labels[entry.change]}</small></div>:
            <button className="file-row snapshot-file-row" key={entry.path} disabled={disabled} onClick={()=>openFile(entry.path)}><span>{entry.path}</span><small>{labels[entry.change]}</small><ChevronRight size={16}/></button>)}
      </div>
      {offset||page.nextOffset!==null?<div className="section-toolbar snapshot-toolbar">
        <button className="text-button" disabled={disabled||!offset} onClick={()=>list(Math.max(0,offset-snapshotComparisonPageSize),change)}>上一页</button>
        <button className="text-button" disabled={disabled||page.nextOffset===null} onClick={()=>list(page.nextOffset!,change)}>下一页</button>
      </div>:null}
      <button className="primary-button" disabled={disabled||!affected||Boolean(page.counts.conflict)} onClick={()=>restore(page)}>恢复文件</button>
    </>:null}
    {file?<>
      <p className="snapshot-path">{file.path} · {labels[file.change]}</p>
      <FileVersion label="当前内容" version={file.current} text={file.currentText} unavailable={file.currentTextUnavailable} segmented={file.count>1}/>
      <FileVersion label="恢复点内容" version={file.snapshot} text={file.snapshotText} unavailable={file.snapshotTextUnavailable} segmented={file.count>1}/>
      {file.count>1?<div className="section-toolbar snapshot-toolbar">
        <button className="text-button" disabled={disabled||file.index===0} onClick={()=>openFile(file.path,file.index-1)}>上一段</button>
        <span>第 {file.index+1} / {file.count} 段</span>
        <button className="text-button" disabled={disabled||file.index===file.count-1} onClick={()=>openFile(file.path,file.index+1)}>下一段</button>
      </div>:null}
      <details className="snapshot-fingerprints"><summary>SHA-256</summary><dl>
        {file.current?<><dt>当前文件</dt><dd>{file.current.sha256}</dd></>:null}
        {file.snapshot?<><dt>恢复点</dt><dd>{file.snapshot.sha256}</dd></>:null}
      </dl></details>
    </>:null}
    {loading?<div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><span>正在比较</span></div>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
  </div>
}
