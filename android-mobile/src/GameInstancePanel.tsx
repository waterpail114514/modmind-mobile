import {useState} from 'react'
import {native,rpc} from './bridge'

type Binding={
  bound:boolean;compatible?:boolean;target:string;version?:string;assetIndex?:string;assetCount?:number
  sample?:string;clientBytes?:number;checkedAt?:number
}
export default function GameInstancePanel({projectId}:{projectId:string}){
  const [state,setState]=useState<Binding>(),[busy,setBusy]=useState(false),[error,setError]=useState('')
  async function act(method?:'pickGameInstance'|'refreshGameInstance'|'forgetGameInstance'){
    if(busy)return
    setBusy(true);setError('')
    try{
      if(method)await native(method,{projectId})
      const next=await rpc<Binding>('project',{projectId,operation:'game_instance_status'})
      setState(next)
    }catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  return <details className="panel-card" onToggle={e=>{if(e.currentTarget.open&&!state&&!busy)void act()}}>
    <summary>本地游戏实例</summary>
    {state?.bound?<p>已绑定 Minecraft {state.version} · 客户端 {Math.round((state.clientBytes??0)/1048576)} MiB
      <br/>资源索引 {state.assetIndex} · {state.assetCount} 项<br/>已核对资源 {state.sample}
      <br/>上次核对 {new Date(state.checkedAt!).toLocaleString()}{!state.compatible?' · 当前项目目标为 '+state.target:''}</p>:
      <p>选择包含 versions 和 assets 的 Minecraft 实例目录。核对过程直接读取原文件。</p>}
    <div className="test-actions">
      <button disabled={busy} onClick={()=>void act('pickGameInstance')}>{state?.bound?'更换实例目录':'绑定实例目录'}</button>
      {state?.bound&&<><button disabled={busy} onClick={()=>void act('refreshGameInstance')}>重新核对实例</button>
        <button disabled={busy} onClick={()=>void act('forgetGameInstance')}>解除实例绑定</button></>}
    </div>
    {busy&&<p role="status">正在读取实例</p>}{error&&<p role="alert" className="inline-error">{error}</p>}
  </details>
}
