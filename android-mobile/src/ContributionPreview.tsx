import {useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {ContributionMetric} from '../../src/shared/contributions'
import {rpc} from './bridge'

type State={enabled:boolean;days:{day:string;metrics:ContributionMetric[]}[]}
const labels:Record<string,string>={'project.create':'创建项目','file.save':'保存文件','build.project':'启动构建'}

export default function ContributionPreview(){
  const confirm=useConfirmDialog()
  const [state,setState]=useState<State>(),[busy,setBusy]=useState(false),[error,setError]=useState('')
  async function read(){
    setError('');setBusy(true)
    try{setState(await rpc<State>('settings',{operation:'contribution_preview'}))}
    catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  async function toggle(){
    if(!state||busy)return
    const enabled=!state.enabled
    if(!await confirm.confirm({title:enabled?'开启本机统计预览？':'停止并清空本机统计？',
      message:enabled?'在这台手机保留最近七天的操作名称、返回状态、耗时区间和次数。统计仅保存在本机。':'手机将删除已记录的统计，并停止记录新操作。',
      confirmLabel:enabled?'开启预览':'停止并清空'}))return
    setError('');setBusy(true)
    try{setState(await rpc<State>('settings',{operation:'contribution_toggle',enabled,confirmed:true}))}
    catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!state&&!busy)void read()}}>
    <summary>贡献统计预览</summary>
    <p>在本机查看创建项目、保存文件和启动构建的调用统计。</p>
    {state&&<div className="test-actions"><button disabled={busy} onClick={()=>void toggle()}>{state.enabled?'停止统计并清空':'开启本机统计'}</button>
      {state.enabled&&<button disabled={busy} onClick={()=>void read()}>刷新统计</button>}</div>}
    {state?.enabled&&!state.days.length&&<p>还没有已记录的操作</p>}
    {state?.days.map(d=><div key={d.day}><strong>{d.day}</strong><ul>{d.metrics.map(m=><li key={[m.feature,m.outcome,m.duration].join('/')}>{labels[m.feature]} · {m.outcome==='returned'?'已返回':'失败'} · {m.duration} · {m.count} 次</li>)}</ul></div>)}
    {error&&<p role="alert">{error} <button disabled={busy} onClick={()=>void read()}>重试</button></p>}{confirm.dialog}
  </details>
}
