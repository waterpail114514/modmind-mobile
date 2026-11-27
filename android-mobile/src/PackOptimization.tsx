import {useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {optimizationProfiles,type OptimizationPreview,type OptimizationProfileId,type OptimizationReceipt} from '../shared/packOptimization'
import {playerPresetFields} from '../shared/playerPreset'
import {rpc} from './bridge'

export default function PackOptimization({projectId,readOnly}:{projectId:string;readOnly:boolean}){
  const [profileId,setProfileId]=useState<OptimizationProfileId>('safe-client')
  const [preview,setPreview]=useState<OptimizationPreview>()
  const [receipt,setReceipt]=useState<OptimizationReceipt>()
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const confirm=useConfirmDialog()
  const profile=optimizationProfiles.find(item=>item.id===profileId)!

  async function run(operation:'preview'|'apply'|'restore'){
    if(busy||operation!=='preview'&&readOnly)return
    setBusy(true);setNotice('');setError('')
    try{
      if(operation==='preview'){
        const result=await rpc<{preview:OptimizationPreview}>('project',{operation:'modpack_optimization_preview',projectId,profileId})
        setPreview(result.preview)
      }else if(operation==='apply'&&preview?.revision&&preview.changes.length){
        if(!await confirm.confirm({title:'应用优化档？',message:'将修改预览中的 '+preview.changes.length+' 项设置，原值可从本次回执恢复。',confirmLabel:'应用优化'}))return
        const result=await rpc<OptimizationReceipt>('project',{operation:'modpack_optimization_apply',projectId,profileId,
          path:preview.path,version:preview.version,revision:preview.revision,confirmed:true})
        setPreview(undefined);setReceipt(result);setNotice('已保存优化设置')
      }else if(operation==='restore'&&receipt){
        if(!await confirm.confirm({title:'撤销本次优化？',message:'恢复应用优化前的 options.txt。',confirmLabel:'恢复设置'}))return
        await rpc('project',{operation:'modpack_optimization_restore',projectId,...receipt,confirmed:true})
        setPreview(undefined);setReceipt(undefined);setNotice('已恢复优化前设置')
      }
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  return <details className="task"><summary>整合包优化档</summary>
    <label className="field"><span>优化档</span><select aria-label="优化档" value={profileId} disabled={busy} onChange={event=>{
      setProfileId(event.target.value as OptimizationProfileId);setPreview(undefined);setError('');setNotice('')
    }}>{optimizationProfiles.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    <p className="muted">待联网核对的候选模组 {profile.optional.join('、')}</p>
    {profile.excluded.length?<p className="muted">排除 {profile.excluded.join('、')}</p>:null}
    <button className="text-button" disabled={busy} onClick={()=>void run('preview')}>预览优化</button>
    {preview?<div aria-label="优化改动">
      <p>{preview.version} · {preview.loader}{preview.path?' · '+preview.path:''}</p>
      {preview.blocked?<p>{preview.blocked}</p>:null}
      {!preview.blocked&&preview.skipped.length?<p className="muted">文件中未设置 {preview.skipped.map(key=>playerPresetFields[key].label).join('、')}</p>:null}
      {preview.changes.length?<ul>{preview.changes.map(change=><li key={change.key}>{playerPresetFields[change.key].label} {change.before} → {change.after}</li>)}</ul>
        :!preview.blocked?<p>现有设置已达到此档的本地上限。</p>:null}
      {!readOnly&&preview.changes.length?<button className="primary-button" disabled={busy} onClick={()=>void run('apply')}>应用所列设置</button>:null}
    </div>:null}
    {!readOnly&&receipt?<button className="text-button" disabled={busy} onClick={()=>void run('restore')}>撤销本次优化</button>:null}
    {busy?<p role="status">正在处理优化档</p>:null}
    {notice?<p role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {confirm.dialog}
  </details>
}
