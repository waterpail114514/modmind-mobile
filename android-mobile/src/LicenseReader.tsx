import {useEffect,useState} from 'react'
import {native} from './bridge'

type LicenseIndex={files:{path:string;bytes:number}[];notices:string;runtimeSource:string}
const PAGE_SIZE=5000

function licensePages(text:string){
  const pages:string[]=[]
  let start=0
  while(start<text.length){
    let end=Math.min(text.length,start+PAGE_SIZE)
    if(end<text.length){
      const newline=text.lastIndexOf('\n',end-1)
      if(newline>start+PAGE_SIZE/2)end=newline+1
      else if(text.charCodeAt(end-1)>=0xd800&&text.charCodeAt(end-1)<=0xdbff)end--
    }
    pages.push(text.slice(start,end))
    start=end
  }
  return pages
}

export default function LicenseReader(){
  const [index,setIndex]=useState<LicenseIndex>()
  const [path,setPath]=useState('')
  const [filter,setFilter]=useState('')
  const [document,setDocument]=useState<{path:string;pages:string[]}>()
  const [page,setPage]=useState(0)
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)

  useEffect(()=>{
    if(index)return
    let current=true
    setError('')
    void native<LicenseIndex>('bundledLicenses').then(value=>{
      if(!current)return
      setPath(value.notices)
      setIndex(value)
    }).catch(cause=>{if(current)setError(cause.message)})
    return()=>{current=false}
  },[index,retry])

  useEffect(()=>{
    if(!path)return
    let current=true
    setError('')
    setPage(0)
    void native<{text:string}>('bundledLicenses',{path}).then(({text})=>{
      if(current)setDocument({path,pages:licensePages(text)})
    }).catch(cause=>{if(current)setError(cause.message)})
    return()=>{current=false}
  },[path,retry])

  const query=filter.trim().toLowerCase()
  const pages=document?.path===path?document.pages:undefined
  const matches=index?.files.filter(file=>file.path===path||file.path.toLowerCase().includes(query))??[]
  return <>
    {index?<><label className="field">查找运行环境许可<input type="search" maxLength={100} value={filter} onChange={event=>setFilter(event.target.value)}/></label>
      <label className="field">文档<select value={path} onChange={event=>setPath(event.target.value)}>
        <option value={index.notices}>ModMind 与内置依赖</option>
        {matches.map(file=><option key={file.path} value={file.path}>{file.path.replace(/^lib\/jvm\/([^/]+)\/legal\//,'$1/').replace(/^share\/doc\//,'')}</option>)}
      </select></label>
      {path!==index.notices?<details><summary>查看运行环境来源</summary><code className="settings-source">{path}{'\n'}SHA-256 {index.runtimeSource}</code></details>:null}
    </>:null}
    {error?<><p className="inline-error" role="alert">{error}</p><button className="text-button" onClick={()=>setRetry(value=>value+1)}>重试</button></>:
      !pages?<p className="muted" role="status">正在读取许可</p>:
      pages.length===0?<p className="muted">此文档为空</p>:<>
        <div className="license-paging">
          <button className="text-button" disabled={page===0} onClick={()=>setPage(value=>value-1)}>上一页</button>
          <span className="muted" aria-live="polite">{page+1} / {pages.length}</span>
          <button className="text-button" disabled={page===pages.length-1} onClick={()=>setPage(value=>value+1)}>下一页</button>
        </div>
        <pre className="settings-source license-page" aria-label="许可正文">{pages[page]}</pre>
      </>}
  </>
}
