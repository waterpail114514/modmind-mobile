import {useEffect,useState} from 'react'
import {FilePenLine,LoaderCircle} from 'lucide-react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {isPlayerPresetValue,playerPresetFields,playerPresetKeys,type PlayerPreset,type PlayerPresetChanges,type PlayerPresetKey} from '../shared/playerPreset'
import {rpc} from './bridge'

const issueLabels={duplicate:'重复设置',format:'格式无效',range:'超出范围'}
type Draft=Partial<Record<PlayerPresetKey,string>>

export default function PackPlayerPreset({projectId,path,readOnly,onOpen}:{projectId:string;path:string;readOnly:boolean;onOpen():void}){
  const [preset,setPreset]=useState<PlayerPreset>()
  const [draft,setDraft]=useState<Draft>({})
  const [scan,setScan]=useState(0)
  const [loading,setLoading]=useState(true)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const confirm=useConfirmDialog()

  useEffect(()=>{
    let active=true
    setLoading(true);setError('');setNotice('')
    void rpc<PlayerPreset>('project',{operation:'player_preset_inspect',projectId}).then(value=>{
      if(!active)return
      if(value.path!==path)throw Error('项目布局已变化，请重新扫描文件')
      setPreset(value);setDraft({})
    }).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[projectId,path,scan])

  const entries=Object.entries(draft).map(([name,text])=>{
    const key=name as PlayerPresetKey,field=playerPresetFields[key]
    return [key,'min' in field?(text.trim()?Number(text):NaN):text==='true'] as const
  })
  const changes=Object.fromEntries(entries.filter(([key,value])=>preset?.values[key]!==value)) as PlayerPresetChanges
  const canSave=Boolean(preset?.revision&&preset.supported&&!preset.issues.length&&Object.keys(changes).length&&entries.every(([key,value])=>isPlayerPresetValue(key,value)))

  async function run(restore=false){
    if(!preset?.revision||!preset.supported||readOnly||busy||loading||(!restore&&!canSave))return
    setBusy(true)
    try{
      if(restore&&!await confirm.confirm({title:'恢复上次玩家设置？',message:'将此 options.txt 恢复为上次保存前的内容。',confirmLabel:'恢复设置'}))return
      setError('');setNotice('')
      const args=restore?{operation:'player_preset_restore',confirmed:true}:{operation:'player_preset_save',changes}
      const next=await rpc<PlayerPreset>('project',{projectId,path:preset.path,version:preset.version,revision:preset.revision,...args})
      setPreset(next);setDraft({});setNotice(restore?'已恢复玩家设置':'已保存玩家设置')
    }catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setBusy(false)}
  }

  return <div className="task" aria-label="玩家设置">
    <div className="task-title"><strong>玩家设置</strong>{preset?<span className="muted">{preset.version}</span>:null}</div>
    {loading?<div className="loading-row" role="status"><LoaderCircle size={16} className="spin"/>正在读取设置</div>:null}
    {preset&&!preset.supported?<p className="muted">此版本请使用原始文件。设置表单支持 Minecraft 1.20.1 和 1.21.1。</p>:null}
    {preset&&!preset.exists?<p className="muted">当前项目没有 options.txt。</p>:null}
    {preset?.exists&&preset.supported?<form onSubmit={event=>{event.preventDefault();void run()}}>
      <fieldset className="data-pack-fields" disabled={readOnly||busy||loading||Boolean(preset.issues.length)}>
        {playerPresetKeys.map(key=>{
          const field=playerPresetFields[key],value=preset.values[key]
          const edit=(text:string)=>setDraft(current=>({...current,[key]:text}))
          return <label key={key} className="field"><span>{field.label}{key==='guiScale'?'（0 为自动）':''}</span>
            {value===undefined?<small className="muted">{preset.issues.some(issue=>issue.key===key)?'查看下方文件诊断':'文件中未设置'}</small>
              :'min' in field?<input type="number" inputMode="numeric" step={1} min={field.min} max={field.max} required value={draft[key]??String(value)} onChange={event=>edit(event.target.value)}/>
              :<select aria-label={field.label} value={draft[key]??String(value)} onChange={event=>edit(event.target.value)}><option value="true">开启</option><option value="false">关闭</option></select>}
          </label>
        })}
      </fieldset>
      {preset.issues.length?<ul className="inline-error">{preset.issues.map(issue=><li key={issue.key+issue.type}>
        {playerPresetFields[issue.key].label} · 第 {issue.lines.join('、')} 行{issue.count>issue.lines.length?`等 ${issue.count} 行`:''} · {issueLabels[issue.type]}
      </li>)}</ul>:null}
      {!readOnly?<div className="test-actions">
        <button className="primary-button" disabled={!canSave||busy||loading}>保存玩家设置</button>
        <button type="button" className="text-button" disabled={busy||loading} onClick={()=>void run(true)}>恢复上次保存</button>
      </div>:null}
    </form>:null}
    <div className="test-actions">
      <button className="text-button" disabled={busy} onClick={onOpen}><FilePenLine size={16}/>打开原始文件</button>
      {error?<button className="text-button" disabled={busy||loading} onClick={()=>{setPreset(undefined);setScan(value=>value+1)}}>重新读取设置</button>:null}
    </div>
    {notice?<p role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {confirm.dialog}
  </div>
}
