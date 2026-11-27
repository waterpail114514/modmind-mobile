import {useState} from 'react'
import {LoaderCircle} from 'lucide-react'
import type {PackScriptCheckResult} from '../shared/packContent'
import {rpc} from './bridge'

export default function PackScriptCheck({projectId,path,revision,disabled,onLine}:{
  projectId:string;path:string;revision:string;disabled:boolean;onLine(line:number):void
}){
  const [running,setRunning]=useState(false)
  const [result,setResult]=useState<PackScriptCheckResult>()
  const [error,setError]=useState('')
  const check=async()=>{
    setRunning(true);setError('');setResult(undefined)
    try{setResult(await rpc<PackScriptCheckResult>('project',{operation:'modpack_script_check',projectId,path,revision}))}
    catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setRunning(false)}
  }
  return <div className="pack-modules" aria-label="脚本语法">
    <div className="test-actions"><button className="text-button" disabled={disabled||running} onClick={()=>void check()}>
      {running?<LoaderCircle size={16} className="spin"/>:null}{path.toLowerCase().endsWith('.zs')?'检查 ZenCode 语法':'检查 JavaScript 语法'}
    </button></div>
    {disabled?null:error?<p className="inline-error" role="alert">{error}</p>:result?.syntax==='valid'?
      <p className="muted" role="status">语法检查通过 · 游戏运行待验证</p>:result?.diagnostic?
        <div role="alert"><p className="inline-error">{result.diagnostic.message}</p>
          {result.diagnostic.line?<button className="text-button" onClick={()=>onLine(result.diagnostic!.line!)}>定位到第 {result.diagnostic.line} 行</button>:null}
        </div>:null}
  </div>
}
