import {useState} from 'react'
import {rpc} from './bridge'
import type {Artifact} from './types'
import type {FeaturePluginManifest} from '../../src/shared/featurePlugins'

type Receipt={exists:boolean;output?:unknown;files:{path:string;text:string;bytes:number}[];logs?:string[];permission?:string;project?:{name:string}}
export default function ExtensionDebugger({extension,artifact,manifest}:{extension:string;artifact:Artifact;manifest:FeaturePluginManifest}){
  const [mode,setMode]=useState<'action'|'tool'>('action'),[entry,setEntry]=useState(''),[content,setContent]=useState('{}')
  const [receipt,setReceipt]=useState<Receipt>(),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const options=mode==='action'?(manifest.actions??[]).map(a=>a.id):(manifest.tools??[]).map(t=>t.name)
  const name=options.includes(entry)?entry:options[0]
  const id=mode==='tool'?manifest.tools?.find(t=>t.name===name)?.action:name
  const action=manifest.actions?.find(a=>a.id===id)
  async function run(debugMode:'inspect'|'create'|'action'|'tool'){
    setError('');setBusy(true);setReceipt(previous=>previous&&{...previous,output:undefined,logs:[]})
    try{
      const invokes=debugMode==='action'||debugMode==='tool'
      const write=debugMode==='create'||invokes&&action?.permission==='write'
      const result=await rpc<Receipt>('project',{projectId:artifact.projectId,operation:write?'developer_debug_write':'developer_debug_read',extension,artifactId:artifact.id,sha256:artifact.sha256,debugMode,
        ...(invokes?{entry:name,arguments:JSON.parse(content)}:{}),...(write?{confirmed:true}:{})})
      setReceipt(result)
    }catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  return <details onToggle={e=>{if(e.target===e.currentTarget&&e.currentTarget.open&&!receipt&&!busy)void run('inspect')}}><summary>动作与 MCP 调试</summary>
    <fieldset disabled={busy}>
      {receipt&&!receipt.exists&&<button onClick={()=>void run('create')}>创建独立测试项目</button>}
      {receipt?.exists&&<>
        <label className="field">调用方式<select value={mode} onChange={e=>{setMode(e.target.value as typeof mode);setEntry('')}}><option value="action">扩展动作</option><option value="tool">MCP 工具</option></select></label>
        <label className="field">调试入口<select value={name??''} onChange={e=>setEntry(e.target.value)}>{options.map(item=><option key={item}>{item}</option>)}</select></label>
        <label className="field">调用参数 JSON<textarea value={content} maxLength={32768} onChange={e=>setContent(e.target.value)}/></label>
        <button disabled={!action||!['read','write'].includes(action.permission)} onClick={()=>void run(mode)}>{action?.permission==='write'?'确认写入测试项目':'运行只读调试'}</button>
        <details><summary>测试项目文件 · {receipt.files.length}</summary>{receipt.files.map(file=><details key={file.path}><summary>{file.path} · {file.bytes} B</summary><pre>{file.text}</pre></details>)}</details>
      </>}
    </fieldset>
    {error&&<p role="alert">{error}</p>}
    {receipt?.output!==undefined&&<pre aria-label="调试输出" role="status">{JSON.stringify(receipt.output,null,2)}</pre>}
    {Boolean(receipt?.logs?.length)&&<details><summary>调试日志</summary><pre>{receipt!.logs!.join('\n')}</pre></details>}
  </details>
}
