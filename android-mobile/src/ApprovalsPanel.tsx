import {useEffect,useState} from 'react'
import {rpc} from './bridge'
import Sheet from './Sheet'
export default function ApprovalsPanel({ready,projects}:{ready:boolean;projects:Array<{id:string;name:string}>}){
  const [pending,setPending]=useState<any[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('')
  useEffect(()=>{if(!ready)return;let active=true;const poll=()=>void rpc('settings',{operation:'approvals'}).then(value=>{if(active)setPending(value.pending)}).catch(()=>{});poll();const timer=setInterval(poll,800);return()=>{active=false;clearInterval(timer)}},[ready])
  const decide=async(allow:boolean)=>{if(!pending[0]||busy)return;setBusy(true);setError('');try{await rpc('settings',{operation:'decide',id:pending[0].id,allow});setPending(old=>old.slice(1))}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  const value=pending[0]
  return value?<Sheet title="待确认操作" close={()=>void decide(false)} className="context-sheet"><div className="panel-scroll"><strong>{value.title}</strong><p>{projects.find(project=>project.id===value.projectId)?.name??value.projectId}</p>{value.path?<code className="settings-source">{value.path}</code>:null}{value.detail?<pre className="settings-source" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{value.detail}</pre>:null}<div className="action-row"><button className="secondary-button" disabled={busy} onClick={()=>void decide(false)}>拒绝</button><button className="primary-button" disabled={busy} onClick={()=>void decide(true)}>允许本次</button></div>{pending.length>1?<p>还有 {pending.length-1} 件操作等待确认</p>:null}{error?<p role="alert" className="inline-error">{error}</p>:null}</div></Sheet>:null
}
