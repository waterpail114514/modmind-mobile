import {ArrowDown,ArrowUp} from 'lucide-react'
import {defaultToolLayout,isPrimaryTool,projectToolEntries,type ToolLayoutEntry} from './toolLayout'

export default function ToolLayoutSettings({layout,onChange}:{layout:ToolLayoutEntry[];onChange(value:ToolLayoutEntry[]):void}) {
  const update=(entry:ToolLayoutEntry,patch:Partial<ToolLayoutEntry>)=>onChange(layout.map(value=>value.id===entry.id?{...value,...patch}:value))
  const move=(entry:ToolLayoutEntry,neighbor:ToolLayoutEntry)=>{
    const next=[...layout],from=next.indexOf(entry),to=next.indexOf(neighbor)
    next[from]=neighbor
    next[to]=entry
    onChange(next)
  }
  return <>
    {(['main','more'] as const).map(group=>{
      const entries=layout.filter(entry=>entry.group===group)
      return <div className="settings-home-group" key={group}>
        <h3>{group==='main'?'常用':'更多'}</h3>
        {!entries.length?<p className="muted">暂无工具</p>:entries.map((entry,index)=>{
          const name=projectToolEntries.find(([id])=>id===entry.id)![1]
          return <div className="tool-layout-row" key={entry.id}>
            <strong>{name}</strong>
            <button className="icon-button" aria-label={'上移 '+name} disabled={!index} onClick={()=>move(entry,entries[index-1])}><ArrowUp size={17}/></button>
            <button className="icon-button" aria-label={'下移 '+name} disabled={index===entries.length-1} onClick={()=>move(entry,entries[index+1])}><ArrowDown size={17}/></button>
            <label className="field"><select aria-label={name+' 分组'} value={entry.group} onChange={event=>update(entry,{group:event.target.value==='more'?'more':'main'})}><option value="main">常用</option><option value="more">更多</option></select></label>
            {!isPrimaryTool(entry.id)?<label className="setting-row">{entry.hidden?'已隐藏':'显示'}<input aria-label={'显示 '+name} type="checkbox" checked={!entry.hidden} onChange={event=>update(entry,{hidden:!event.target.checked})}/></label>:null}
          </div>
        })}
      </div>
    })}
    <button className="secondary-button" onClick={()=>onChange(defaultToolLayout)}>恢复默认布局</button>
  </>
}
