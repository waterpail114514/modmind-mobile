import {useState} from 'react'
import {native} from './bridge'

export type ManualModSource={url:string;sha256:string;filename?:string}
export default function ManualModImport({projectId,source,readOnly,onInstalled}:{projectId:string;source?:ManualModSource;readOnly:boolean;onInstalled:()=>Promise<void>}){
  const [url,setUrl]=useState(source?.url??''),[hash,setHash]=useState(source?.sha256??'')
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('')
  async function pick(){
    setBusy(true);setError('');setNotice('')
    try{
      const result=await native<{mods?:{fileName:string;sha256:string}[]}>('pickVerifiedMod',{projectId,sha256:hash.trim()})
      if(!result.mods)return
      const item=result.mods.find(m=>m.sha256===hash.trim().toLowerCase())
      if(!item)throw Error('文件已返回，请刷新工程核对导入结果')
      setNotice('已核对并导入 '+item.fileName);await onInstalled()
    }catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  return <details open={source?true:undefined}><summary>手动获取模组</summary>
    {source?.filename&&<p>{source.filename}</p>}
    <label className="field">发布者文件页<input value={url} type="url" maxLength={2048} placeholder="https://" onChange={e=>setUrl(e.target.value)}/></label>
    <button disabled={busy||!url} onClick={async()=>{setError('');try{await native('openUrl',{url:url.trim()})}catch(e){setError(e instanceof Error?e.message:String(e))}}}>在浏览器打开来源</button>
    <label className="field">发布者的 SHA-256<input autoCapitalize="none" spellCheck={false} value={hash} maxLength={64} onChange={e=>{setHash(e.target.value.trim());setNotice('');setError('')}}/></label>
    <button disabled={busy||readOnly||!/^[a-f\d]{64}$/i.test(hash)} onClick={()=>void pick()}>选择已下载的 JAR 并校验</button>
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  </details>
}
