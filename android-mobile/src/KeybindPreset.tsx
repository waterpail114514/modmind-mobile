import {useCallback,useEffect,useMemo,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {detectKeybindConflicts,keybindActionPattern,keybindEditLimit} from '../../src/shared/keybindPreset'
import type {ModpackKeybindState} from '../../src/shared/types'
import {rpc} from './bridge'

type Preset=ModpackKeybindState&{version:string;revision:string;exists:boolean;unsupported:{action:string;line:number}[]}
const unbound='key.keyboard.unknown'
const keys=['space','enter','tab','escape','backspace','up','down','left','right','left.shift','left.control','left.alt',...'abcdefghijklmnopqrstuvwxyz0123456789',...Array.from({length:12},(_,index)=>'f'+(index+1))]
const options=[unbound,...keys.map(key=>'key.keyboard.'+key),...['left','right','middle','4','5'].map(key=>'key.mouse.'+key)]
const label=(key:string)=>key===unbound?'未绑定':key.startsWith('key.mouse.')?'鼠标 '+key.slice(10):key.replace(/^key\.keyboard\./,'').toUpperCase()
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)

export default function KeybindPreset({projectId,readOnly,onFile}:{projectId:string;readOnly:boolean;onFile(path:string):void}){
  const [preset,setPreset]=useState<Preset>()
  const [edits,setEdits]=useState<Record<string,string>>({})
  const [filter,setFilter]=useState('')
  const [action,setAction]=useState('')
  const [add,setAdd]=useState(false)
  const [newAction,setNewAction]=useState('')
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()
  const read=useCallback(()=>rpc<Preset>('project',{operation:'keybinds',projectId}),[projectId])
  const dirty=Object.keys(edits).length>0
  const guard=useCallback(async()=>!busy&&(!dirty||await confirm({
    title:'放弃键位修改？',message:'已保存的玩家预设会保留。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'
  })),[busy,confirm,dirty])
  useEffect(()=>{
    let active=true
    void read().then(value=>{if(active)setPreset(value)}).catch(reason=>{if(active)setError(errorText(reason))})
    return()=>{active=false}
  },[read])
  useEffect(()=>{
    window.__modmindToolGuard=guard
    return()=>{delete window.__modmindToolGuard}
  },[guard])
  const bindings=useMemo(()=>({...preset?.bindings,...edits}),[preset,edits])
  const conflicts=useMemo(()=>detectKeybindConflicts(bindings),[bindings])
  const entries=Object.entries(bindings).filter(([key,value])=>key===action||`${key} ${value} ${label(value)}`.toLowerCase().includes(filter.toLowerCase()))
  const change=(key:string,value:string)=>{
    if(!Object.hasOwn(edits,key)&&Object.keys(edits).length>=keybindEditLimit){setError(`每次最多可保存 ${keybindEditLimit} 个动作`);return}
    setEdits(current=>{
      const next={...current,[key]:value}
      if(preset?.bindings[key]===value)delete next[key]
      return next
    })
    setError('');setNotice('')
  }
  const addBinding=()=>{
    const key=newAction.trim()
    if(!new RegExp(keybindActionPattern).test(key)||key.length>120){setError('动作标识需以 key_ 开头，使用字母、数字、点、下划线或连字符');return}
    if(Object.hasOwn(bindings,key)||preset?.unsupported.some(item=>item.action===key)){setError('此动作已在 options.txt 中');return}
    change(key,unbound)
    setAction(key);setAdd(false);setNewAction('')
  }
  const save=async()=>{
    if(!preset||!dirty||busy||readOnly)return
    const affected=conflicts.filter(item=>item.bindings.some(key=>Object.hasOwn(edits,key)))
    if(affected.length&&!await confirm({
      title:'保存存在冲突的键位？',message:affected.map(item=>item.key+' · '+item.bindings.join('、')).join('\n'),confirmLabel:'仍然保存',cancelLabel:'继续编辑'
    }))return
    setBusy(true);setError('');setNotice('')
    try{
      const value=await rpc<Preset&{changed:string[]}>('project',{operation:'keybind_apply',projectId,version:preset.version,revision:preset.revision,bindings:edits,allowConflicts:affected.length>0})
      setPreset(value);setEdits({});setNotice(`已保存并回读 ${value.changed.length} 个动作`)
    }catch(reason){setError(errorText(reason))}
    finally{setBusy(false)}
  }
  const reload=async()=>{
    if(!await guard())return
    setBusy(true);setError('');setNotice('')
    try{setPreset(await read());setEdits({});setAction('')}
    catch(reason){setError(errorText(reason))}
    finally{setBusy(false)}
  }
  const value=bindings[action]
  return <div className="panel-scroll data-packs">
    {preset?<>
      <p className="muted" style={{overflowWrap:'anywhere'}}>{preset.version} · {preset.path}</p>
      <label className="field">搜索动作或按键<input value={filter} onChange={event=>setFilter(event.target.value)} maxLength={120}/></label>
      <label className="field">动作<select aria-label="动作" disabled={busy} value={action} onChange={event=>setAction(event.target.value)}>
        <option value="">{entries.length?'选择动作':'没有匹配动作'}</option>
        {entries.map(([key])=><option value={key} key={key}>{key}</option>)}
      </select></label>
      {value?<label className="field">按键<select aria-label="按键" value={value} onChange={event=>change(action,event.target.value)} disabled={busy||readOnly}>
        {!options.includes(value)?<option value={value}>{label(value)}</option>:null}
        {options.map(key=><option value={key} key={key}>{label(key)}</option>)}
      </select></label>:null}
      {!readOnly?<div className="section-toolbar">
        <button className="text-button" disabled={busy} onClick={()=>setAdd(value=>!value)}>添加动作</button>
        <button className="primary-button" disabled={busy||!dirty} onClick={()=>void save()}>保存键位</button>
      </div>:null}
      {add?<form onSubmit={event=>{event.preventDefault();addBinding()}}>
        <label className="field">新动作<input required placeholder="key_example.open" maxLength={120} disabled={busy} value={newAction} onChange={event=>setNewAction(event.target.value)}/></label>
        <button className="text-button" disabled={busy}>添加到预设</button>
      </form>:null}
      {conflicts.length?<details open>
        <summary>{conflicts.length} 组键位冲突</summary>
        {conflicts.slice(0,32).map(item=><div key={item.key}>
          <p className="muted">{label(item.key)}</p>
          {item.bindings.map(key=><button className="file-row" key={key} onClick={()=>setAction(key)}><span>{key}</span></button>)}
        </div>)}
      </details>:null}
      {preset.unsupported.length?<details>
        <summary>{preset.unsupported.length} 个原格式动作保留</summary>
        {preset.unsupported.slice(0,32).map(item=><p className="muted" key={item.action} style={{overflowWrap:'anywhere'}}>第 {item.line} 行 · {item.action}</p>)}
      </details>:null}
      {preset.exists?<button className="text-button" disabled={busy} onClick={()=>void guard().then(ok=>{if(ok)onFile(preset.path)})}>打开原文件</button>:null}
      <button className="text-button" disabled={busy} onClick={()=>void reload()}>刷新键位</button>
    </>:error?<button className="text-button" disabled={busy} onClick={()=>void reload()}>重试</button>:<div className="loading-row" role="status">正在读取玩家预设</div>}
    {notice?<p role="status" className="muted">{notice}</p>:null}
    {error?<p role="alert" className="inline-error">{error}</p>:null}
    {dialog}
  </div>
}
