import {useEffect,useState} from 'react'
import type {Artifact,Document} from './types'
import {native,rpc} from './bridge'

type Result = {ready:boolean; sha256:string; detectedVersion?:string; suggestedNotes?:string; checks:{id:string;passed:boolean;detail:string}[]}
type Account={saved:boolean;account?:string;invalid?:boolean}
export default function ReleasePreflight({artifact}:{artifact:Artifact}) {
  const [target,setTarget] = useState('modrinth'), [destination,setDestination] = useState('')
  const [version,setVersion] = useState(''), [changelog,setChangelog] = useState('')
  const [result,setResult] = useState<Result>(), [error,setError] = useState(''), [busy,setBusy] = useState(false)
  const [opened,setOpened]=useState(false),[ready,setReady]=useState(false),[notice,setNotice]=useState('')
  const [account,setAccount]=useState<Account>(),[revision,setRevision]=useState<string|null>(null)
  const projectId=artifact.projectId,path='release/'+target+'.json'
  useEffect(()=>{
    if(!opened)return
    let current=true
    setReady(false);setResult(undefined);setNotice('');setAccount(undefined)
    void Promise.all([rpc<Document>('query',{operation:'read',projectId,path}),native<Account>('publishingAccount',{projectId,target}).catch(()=>undefined)]).then(([doc,entry])=>{
      if(!current)return
      const metadata=doc.exists?JSON.parse(doc.content):{}
      for(const key of ['destination','version','changelog'])if(metadata[key]!==undefined&&typeof metadata[key]!=='string')throw Error('发布设置格式无效')
      setDestination(metadata.destination??'');setVersion(metadata.version??'');setChangelog(metadata.changelog??'')
      setRevision(doc.revision);setAccount(entry);setReady(true)
    }).catch(e=>{if(current){setError(e.message);setReady(true);setRevision(null);setDestination('');setVersion('');setChangelog('')}})
    return()=>{current=false}
  },[opened,projectId,path,target])
  async function save(){
    setBusy(true);setError('');setNotice('')
    try{
      const doc=await rpc<Document>('write',{operation:'save',projectId,path,revision,content:JSON.stringify({target,destination,version,changelog},null,2)})
      setRevision(doc.revision);setNotice('此平台的发布设置已保存')
    }catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  async function run() {
    setBusy(true); setError(''); setResult(undefined)
    try {setResult(await rpc<Result>('project',{operation:'release_preflight',projectId:artifact.projectId,artifactId:artifact.id,target,destination:destination.trim(),version:version.trim(),changelog}))}
    catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally {setBusy(false)}
  }
  return <details className="release-preflight" onToggle={e=>{if(e.target===e.currentTarget&&e.currentTarget.open)setOpened(true)}}><summary>发布预检</summary>
    <fieldset disabled={busy||!ready} onChange={()=>{setResult(undefined);setError('');setNotice('')}}>
      <label className="field">发布平台<select value={target} onChange={e=>{setTarget(e.target.value);setDestination('')}}><option value="modrinth">Modrinth</option><option value="curseforge">CurseForge</option><option value="github">GitHub Releases</option></select></label>
      <label className="field">{target==='github'?'GitHub 仓库':'目标项目 ID'}<input value={destination} maxLength={160} onChange={e=>setDestination(e.target.value)}/></label>
      <label className="field">作品版本<input value={version} maxLength={64} onChange={e=>setVersion(e.target.value)}/></label>
      <label className="field">版本说明<textarea value={changelog} maxLength={4000} onChange={e=>setChangelog(e.target.value)}/></label>
      <div className="test-actions"><button type="button" className="secondary-button" onClick={()=>void run()}>{busy?'正在处理':'核对发布产物'}</button>
        <button type="button" onClick={()=>void save()}>保存发布设置</button></div>
      <details><summary>本机发布账号{account?.saved?' · '+account.account:''}</summary>
        <p>{account?.invalid?'此设备上的凭据已失效，请重新录入。':'凭据由 Android Keystore 加密，只保存在本机。'}</p>
        <button type="button" onClick={async()=>{setBusy(true);setError('');try{setAccount(await native<Account>('publishingAccount',{projectId,target,edit:true}))}catch(e){setError(String(e))}finally{setBusy(false)}}}>管理此平台凭据</button></details>
    </fieldset>
    {notice&&<p role="status">{notice}</p>}{error && <p role="alert" className="inline-error">{error}</p>}
    {result && <div role="status"><strong>{result.ready?'本地预检通过':'需要处理'}</strong>
      {result.checks.filter(c=>!c.passed).map(c=><p key={c.id}>{c.detail}</p>)}
      {result.suggestedNotes&&<details><summary>产物版本说明建议</summary><pre className="asset-path">{result.suggestedNotes}</pre>
        <button disabled={busy} onClick={()=>{setChangelog(result.suggestedNotes!);setResult(undefined);setNotice('说明已填入，可编辑后保存')}}>使用这份说明</button></details>}
      <details><summary>核对详情</summary><p>产物版本 {result.detectedVersion || '未知'}</p><p className="asset-path">SHA-256 {result.sha256}</p>
        {result.checks.filter(c=>c.passed && ['relationships','source'].includes(c.id)).map(c=><p key={c.id}>{c.detail}</p>)}</details></div>}
  </details>
}
