import {useEffect, useRef, useState} from 'react'
import {LoaderCircle, Package} from 'lucide-react'
import ArtifactResult from './ArtifactResult'
import {rpc} from './bridge'
import type {PackExportArtifact, PackExportState} from './types'
import type {ModpackExportMode} from '../../src/shared/production'

const pendingExports = new Map<string, Promise<PackExportArtifact>>()
const message = (reason:unknown) => reason instanceof Error ? reason.message : String(reason)

export default function PackExportPanel({projectId,disabled,readOnly,onBusy}:{projectId:string;disabled:boolean;readOnly:boolean;onBusy(value:boolean):void}) {
  const [state,setState]=useState<PackExportState>(),[version,setVersion]=useState(''),[summary,setSummary]=useState('')
  const [mode,setMode]=useState<ModpackExportMode>('bundled')
  const [error,setError]=useState(''),[generating,setGenerating]=useState(()=>pendingExports.has(projectId)),[loadAttempt,setLoadAttempt]=useState(0)
  const request=useRef<{version:string;summary:string;mode:ModpackExportMode;requestId:string}>()

  useEffect(()=>{
    let active=true
    setError('')
    const pending = pendingExports.get(projectId)
    if (pending) onBusy(true)
    setGenerating(Boolean(pending))
    const load = () => rpc<PackExportState>('query',{operation:'pack_exports',projectId})
    void (pending ? pending.then(load) : load()).then(result=>{
      if(active){setState(result);setVersion(result.version);setSummary(result.summary);setMode(result.mode)}
    }).catch(reason=>{if(active)setError(message(reason))}).finally(()=>{
      if (active && pending) {setGenerating(false);onBusy(false)}
    })
    return ()=>{active=false}
  },[projectId,loadAttempt])

  const generate=async()=>{
    if(disabled||generating||!state||pendingExports.has(projectId))return
    const input=request.current??{version:version.trim(),summary,mode,requestId:crypto.randomUUID()}
    request.current=input
    setGenerating(true);onBusy(true);setError('')
    const pending = rpc<PackExportArtifact>('write',{operation:'export',projectId,...input})
    pendingExports.set(projectId,pending)
    try {
      const artifact=await pending
      setState({...state,artifacts:[artifact,...state.artifacts.filter(item=>item.id!==artifact.id)].slice(0,8)})
      setVersion(artifact.release.nextVersion);setSummary(artifact.release.summary);request.current=undefined
    } catch(reason) { setError(message(reason)) }
    finally {if(pendingExports.get(projectId)===pending)pendingExports.delete(projectId);setGenerating(false);onBusy(false)}
  }

  return <section className="pack-modules" aria-label="整合包导出">
    {!state&&!error?<div className="loading-row"><LoaderCircle size={17} className="spin"/>{generating?'正在生成整合包':'正在读取导出记录'}</div>:null}
    {state&&!readOnly?<form onSubmit={event=>{event.preventDefault();void generate()}}>
      <label className="field">导出版本<input value={version} required maxLength={64} autoCapitalize="none" spellCheck={false} disabled={disabled} onChange={event=>{request.current=undefined;setVersion(event.target.value)}}/></label>
      <label className="field">整合包简介<textarea value={summary} rows={2} maxLength={500} disabled={disabled} onChange={event=>{request.current=undefined;setSummary(event.target.value)}}/></label>
      <label className="field">打包方式<select value={mode} disabled={disabled} onChange={event=>{request.current=undefined;setMode(event.target.value as ModpackExportMode)}}><option value="bundled">完整包</option><option value="download">下载链接包</option></select></label>
      <button className="primary-button" disabled={disabled||!version.trim()}>{generating?<LoaderCircle size={17} className="spin"/>:<Package size={17}/>}生成整合包</button>
    </form>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {error?<button className="text-button" disabled={disabled} onClick={()=>{request.current=undefined;setLoadAttempt(value=>value+1)}}>重新读取版本</button>:null}
    {state?.artifacts.map(artifact=>{
      const report=artifact.release.report
      return <div key={artifact.id}>
        <ArtifactResult artifact={artifact} label={artifact.release.mode==='download'?'下载链接包':'完整包'}/>
        {report?<details>
          <summary className="text-button">打包明细 · {report.linked} 个链接 · {report.embedded} 个内嵌文件</summary>
          {report.embedded?<><p className="muted">请在分发前确认以下内嵌文件的许可。下载链接包会内嵌没有可验证链接的文件。</p><ul className="muted" style={{overflowWrap:'anywhere'}}>{report.embeddedFiles.map(file=><li key={file}>{file}</li>)}</ul>{report.embedded>report.embeddedFiles.length?<p className="muted">另有 {report.embedded-report.embeddedFiles.length} 个内嵌文件</p>:null}</>:null}
          {report.missingSources?<><p className="muted">{report.missingSources} 个原来源路径未包含在此归档</p><ul className="muted" style={{overflowWrap:'anywhere'}}>{report.missingFiles.map(file=><li key={file}>{file}</li>)}</ul></>:null}
        </details>:null}
      </div>
    })}
  </section>
}
