import {useEffect,useState} from 'react'
import {mobileVisible,native,onMobileVisibility,rpc} from './bridge'
import {size,waitJob} from './jobs'
import type {Artifact} from './types'

type Installed={id:string;name:string;version:string;sha256:string;bytes:number;enabled:boolean;official:boolean;dependencies:string[];permissions:string[];hostCapabilities:string[];pages:{id:string;label:string}[]}
type Entry={id:string;name:string;version:string;sha256:string;description:string;bytes:number;groups:string[];dependencies:string[];reason:string}
type Catalog={installed:Installed[];entries:Entry[];generatedAt:string|null}
type Source={artifactId:string}|{source:string}
type Preview={record:Installed;previous:string|null;missing:string[]}
const eventNames={install:'安装',enable:'启用',disable:'停用',restart:'重启',tool:'工具执行'}
const outcomeNames={ok:'成功',error:'失败',cancelled:'已取消'}
type Diagnostics={extension:string;sha256:string;running:number;history:{at:string;event:keyof typeof eventNames;status:keyof typeof outcomeNames;name?:string;elapsedMs?:number}[]}
const permissionNames:Record<string,string>={read:'读取',write:'写入',network:'网络',process:'进程'}

type Draft={id:string;extension:string;text:string}
export default function ExtensionStorePanel({projectId,onDraft}:{projectId:string;onDraft:(text:string)=>boolean}){
  const [catalog,setCatalog]=useState<Catalog>(),[query,setQuery]=useState(''),[file,setFile]=useState('')
  const [preview,setPreview]=useState<(Preview&{source:Source})>(),[removing,setRemoving]=useState('')
  const [busy,setBusy]=useState(false),[job,setJob]=useState(''),[message,setMessage]=useState(''),[error,setError]=useState('')
  const [draft,setDraft]=useState<Draft>()
  const [diagnostics,setDiagnostics]=useState<Diagnostics>()
  const call=<T,>(operation:string,fields={})=>rpc<T>('project',{projectId,operation,...fields})
  const refresh=async()=>setCatalog(await call<Catalog>('extension_catalog'))
  useEffect(()=>{void refresh().catch(e=>setError(e.message))},[projectId])
  useEffect(()=>{
    let active=true
    const read=()=>{if(mobileVisible())void native<Partial<Draft>>('extensionDraft',{projectId,operation:'read'}).then(value=>{
      if(active)setDraft(value.id?value as Draft:undefined)
    }).catch(e=>{if(active)setError(e.message)})}
    read();const unsubscribe=onMobileVisibility(read)
    return()=>{active=false;unsubscribe()}
  },[projectId])
  useEffect(()=>{window.__modmindToolGuard=async()=>!busy;return()=>{delete window.__modmindToolGuard}},[busy])
  async function run(fn:()=>Promise<void>){
    setBusy(true);setError('');setMessage('')
    try{await fn()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false);setJob('')}
  }
  async function inspect(source:Source){
    setPreview(undefined)
    const result=await call<Preview>('extension_inspect',source)
    setPreview({...result,source})
  }
  async function download(entry:Entry){
    setPreview(undefined)
    const task=await call<{id:string}>('extension_download',{extension:entry.id})
    setJob(task.id)
    const result=await waitJob(task.id,j=>setMessage(j.phase))
    setMessage('');await inspect({artifactId:result.artifact.id})
  }
  return <div className="developer-studio extension-store">
    {error&&<p role="alert" className="inline-error">{error}</p>}{message&&<p role="status">{message}</p>}
    {draft&&<section aria-label="扩展草稿"><h3>工作台草稿</h3><p>{draft.extension}</p><p style={{whiteSpace:'pre-wrap'}}>{draft.text}</p>
      <button disabled={busy} onClick={()=>void run(async()=>{
        if(!onDraft(draft.text))throw Error('工作台正在处理任务或草稿已满')
        await native('extensionDraft',{projectId,operation:'remove',id:draft.id})
      })}>追加到工作台草稿</button>
      <button disabled={busy} onClick={()=>void run(async()=>{await native('extensionDraft',{projectId,operation:'remove',id:draft.id});setDraft(undefined)})}>丢弃这份草稿</button>
    </section>}
    <h3>本机扩展{catalog?' · '+catalog.installed.length:''}</h3>
    {catalog?.installed.map(r=>{
      const target={extension:r.id,sha256:r.sha256}
      return <details key={r.id}><summary>{r.name} · {r.version} · {r.enabled?'已启用':'已停用'}</summary>
        <p>{r.official?'安装时与官方目录摘要一致':'本地来源'} · {size(r.bytes)}</p>
        {r.enabled&&r.pages.map(p=><button disabled={busy} key={p.id} onClick={()=>void run(async()=>{
          const {artifact}=await call<{artifact:Artifact}>('extension_open',target)
          await native('extensionPreview',{projectId,extension:r.id,artifactId:artifact.id,page:p.id,dark:document.documentElement.dataset.themeMode==='dark',narrow:false})
        })}>预览{p.label}</button>)}
        <div className="test-actions"><button disabled={busy} onClick={()=>void run(async()=>{await call('extension_enable',{...target,enabled:!r.enabled,confirmed:true});setDiagnostics(undefined);await refresh()})}>{r.enabled?'停用':'启用'}</button>
        {r.enabled&&<button disabled={busy} onClick={()=>void run(async()=>{await call('extension_restart',{...target,confirmed:true});setDiagnostics(await call<Diagnostics>('extension_diagnostics',target));setMessage('已重启 '+r.name)})}>重启</button>}
        <button disabled={busy} onClick={()=>void run(async()=>setDiagnostics(await call<Diagnostics>('extension_diagnostics',target)))}>运行记录</button>
        {removing===r.sha256?<><button disabled={busy} onClick={()=>void run(async()=>{await call('extension_remove',{...target,confirmed:true});setRemoving('');await refresh()})}>确认卸载</button><button onClick={()=>setRemoving('')}>保留</button></>:<button disabled={busy} onClick={()=>setRemoving(r.sha256)}>卸载</button>}</div>
        {diagnostics?.extension===r.id&&diagnostics.sha256===r.sha256&&<section aria-label="扩展运行记录">
          <p>当前工程 · 正在执行 {diagnostics.running} 项</p>
          {diagnostics.history.length?<ul>{diagnostics.history.slice().reverse().map((item,index)=><li key={index}>
            {new Date(item.at).toLocaleTimeString()} · {eventNames[item.event]} · {outcomeNames[item.status]}{item.elapsedMs!==undefined?' · '+item.elapsedMs+' ms':''}
            {item.name&&<div style={{overflowWrap:'anywhere'}}>{item.name}</div>}
          </li>)}</ul>:<p>此工程暂无运行记录</p>}
        </section>}
      </details>
    })}
    <button disabled={busy} onClick={()=>void run(async()=>{const picked=await native<{path?:string}>('pickAsset',{projectId,directory:''});if(picked.path)await inspect({source:picked.path})})}>从手机选择扩展包</button>
    <details><summary>使用项目内扩展包</summary><label className="field">包路径<input value={file} placeholder=".mmfeature / .mmstudio" onChange={e=>{setFile(e.target.value);setPreview(undefined)}}/></label>
      <button disabled={busy||!file.trim()} onClick={()=>void run(()=>inspect({source:file.trim()}))}>检查扩展包</button></details>
    {preview&&<section aria-label="安装预检"><h3>{preview.record.name} · {preview.record.version}</h3>
      <p>{preview.record.official?'与官方目录摘要一致':'本地包，发布者身份未验证'} · {size(preview.record.bytes)}</p>
      <p>声明权限 · {preview.record.permissions.map(id=>permissionNames[id]??id).join('、')||'无'}</p>
      {preview.record.hostCapabilities.length>0&&<p>宿主能力 · {preview.record.hostCapabilities.join('、')}</p>}
      {preview.record.dependencies.length>0&&<p>依赖 · {preview.record.dependencies.join('、')}</p>}
      {preview.missing.length>0&&<p>请先安装并启用 {preview.missing.join('、')}</p>}
      <details><summary>查看 SHA-256</summary><code style={{overflowWrap:'anywhere'}}>{preview.record.sha256}</code></details>
      <p>安装到本机所有项目。扩展页面以隔离预览打开。</p>
      <div className="test-actions"><button disabled={busy||Boolean(preview.missing.length)} onClick={()=>void run(async()=>{
        await call('extension_install',{...preview.source,sha256:preview.record.sha256,previous:preview.previous,confirmed:true})
        setPreview(undefined);await refresh();setMessage('已安装 '+preview.record.name)
      })}>{preview.previous?'确认替换安装':'确认安装'}</button><button disabled={busy} onClick={()=>setPreview(undefined)}>取消安装</button></div>
    </section>}
    <h3>官方目录{catalog?.generatedAt?' · '+catalog.entries.length:''}</h3>
    <button disabled={busy} onClick={()=>void run(async()=>{await call('extension_refresh');await refresh()})}>刷新官方目录</button>
    {job&&<button onClick={()=>void rpc('job',{operation:'cancel',jobId:job}).catch(e=>setError(e.message))}>取消下载</button>}
    {Boolean(catalog?.entries.length)&&<label className="field">查找扩展<input value={query} onChange={e=>setQuery(e.target.value)}/></label>}
    {catalog?.entries.filter(r=>[r.name,r.id,...r.groups].join(' ').toLowerCase().includes(query.trim().toLowerCase())).map(r=>{
      const local=catalog.installed.find(item=>item.id===r.id)
      return <details key={r.id}><summary>{r.name} · {r.version}{local?(local.sha256===r.sha256?' · 已安装':' · 可替换'):''}</summary>
        <p>{r.description}</p><p>{[...r.groups,size(r.bytes)].join(' · ')}</p>
        {r.dependencies.length>0&&<p>依赖 · {r.dependencies.join('、')}</p>}
        {r.reason?<p>{r.reason}</p>:<button disabled={busy} onClick={()=>void run(()=>download(r))}>获取并预检</button>}
      </details>
    })}
  </div>
}
