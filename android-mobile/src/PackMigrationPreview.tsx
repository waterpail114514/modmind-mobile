import { useEffect, useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { packContentKinds } from '../shared/packContent'
import { packMigrationTargetId, packMigrationTargets, type PackMigrationChoice, type PackMigrationPreview as Preview, type PackMigrationRecord, type PackMigrationVersion } from '../shared/packMigration'
import { native, rpc } from './bridge'
import { waitJob } from './jobs'
import type { Project } from './types'

export default function PackMigrationPreview({projectId,sourceId,readOnly}:{projectId:string;sourceId:string;readOnly:boolean}) {
  const [target,setTarget]=useState('')
  const [preview,setPreview]=useState<Preview>()
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [visible,setVisible]=useState(12)
  const [choices,setChoices]=useState<PackMigrationChoice[]>([])
  const [versions,setVersions]=useState<PackMigrationVersion[]>()
  const [selected,setSelected]=useState('')
  const [copyContent,setCopyContent]=useState(true)
  const [history,setHistory]=useState<PackMigrationRecord[]>([])
  const [job,setJob]=useState<{id:string;phase:string}>()
  const [notice,setNotice]=useState('')
  const confirm=useConfirmDialog()
  const choice=choices.find(item=>item.source===selected)
  const refresh=async()=>setHistory((await rpc<{records:PackMigrationRecord[]}>('project',{operation:'modpack_migration_history',projectId})).records)
  useEffect(()=>{void refresh().catch(reason=>setError(reason.message))},[projectId])
  const run=async()=>{
    setBusy(true)
    setError('')
    setPreview(undefined)
    setVisible(12)
    setChoices([])
    setSelected('')
    setVersions(undefined)
    try { setPreview(await rpc<Preview>('project',{operation:'modpack_migration_preview',projectId,migrationTarget:target})) }
    catch(reason) { setError(reason instanceof Error?reason.message:String(reason)) }
    finally { setBusy(false) }
  }
  const edit=async (action:'file'|'versions')=>{
    if(!selected||busy)return
    setError('');setBusy(true)
    try {
      if(action==='versions'){
        setVersions(await rpc<PackMigrationVersion[]>('project',{operation:'modpack_migration_versions',projectId,migrationTarget:target,path:selected,allowNetwork:true}))
      }else{
        const picked=await native<{path?:string}>('pickAsset',{projectId,directory:''})
        if(!picked.path)return
        const verified=await rpc<{path:string;sha256:string}>('project',{operation:'modpack_migration_jar',projectId,migrationTarget:target,path:picked.path})
        const next=await rpc<Preview>('project',{operation:'modpack_migration_preview',projectId,migrationTarget:target})
        setPreview(next)
        setChoices(old=>[...old.filter(choice=>choice.source!==selected),{source:selected,...verified}])
      }
    }catch(reason){setError((reason as Error).message)}
    finally{setBusy(false)}
  }
  const mutate=async(record?:PackMigrationRecord)=>{
    if(busy||!record&&!preview?.revision)return
    setError('');setBusy(true)
    try{
      const accepted=await confirm.confirm(record
        ? {title:'撤销这次整合包迁移？',message:'将 '+record.target+' 副本移入项目回收站，可从设置恢复。',confirmLabel:'撤销迁移'}
        : {title:'创建整合包迁移副本？',message:'已选 '+choices.length+' 个替代项。其余模组、世界和自制模块留在原项目。'+(choices.some(item=>'versionId' in item)?'将下载 Modrinth 模组及其必需依赖。':''),confirmLabel:'创建迁移副本'})
      if(!accepted)return
      const pending=await rpc<{id:string;phase:string}>('project',{projectId,confirmed:true,...(record
        ? {operation:'modpack_migration_undo',targetProjectId:record.targetProjectId}
        : {operation:'modpack_migration_apply',migrationTarget:target,revision:preview?.revision,replacements:choices,copyContent})})
      setJob(pending)
      const result=await waitJob(pending.id,setJob) as Project
      setNotice(record?'迁移副本已移入项目回收站':`已创建「${result.name}」，可从项目列表打开。`)
      await refresh()
    }catch(reason){setError((reason as Error).message)}
    finally{setBusy(false);setJob(undefined)}
  }
  return <section className="pack-modules" aria-label="整合包迁移预览" style={{overflowWrap:'anywhere'}}>
    <div className="test-actions">
      <select aria-label="迁移目标" value={target} disabled={busy} onChange={event=>{
        setTarget(event.target.value);setPreview(undefined);setError('')
      }}>
        <option value="">选择迁移目标</option>
        {packMigrationTargets.filter(value=>packMigrationTargetId(value)!==sourceId).map(value=>
          <option key={packMigrationTargetId(value)} value={packMigrationTargetId(value)}>{value.loader} · {value.minecraftVersion}</option>)}
      </select>
      <button className="primary-button" disabled={!target||busy} onClick={()=>void run()}>预览影响</button>
    </div>
    {busy?<div role="status" className="loading-row">{job?.phase??'正在处理'}{job?<button className="text-button" onClick={()=>void rpc('job',{operation:'cancel',jobId:job.id}).catch(reason=>setError(reason.message))}>取消</button>:null}</div>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {notice?<p role="status">{notice}</p>:null}
    {preview?<div aria-live="polite">
      <p>{preview.source.loader} {preview.source.minecraftVersion} → {preview.target.loader} {preview.target.minecraftVersion} · Java {preview.target.javaVersion}</p>
      <p className="muted">本地预览检查 {preview.mods} 个清单模组及独立侧别目录。兼容性仍需目标加载器验证。</p>
      {preview.loaderChanged?<p className="muted">更换加载器时请核对模组替代版本及模块 API。</p>:null}
      {preview.downgrade?<p className="inline-error">世界降级有损，世界存档默认排除。</p>:null}
      {preview.modules.total?<details className="task"><summary>待移植模块 {preview.modules.total}</summary>
        <p className="muted">保留源码，按目标版本重新构建。</p>
        {preview.modules.names.map((name,index)=><div key={index}>{name}</div>)}
        {preview.modules.total>preview.modules.names.length?<p>另有 {preview.modules.total-preview.modules.names.length} 个模块</p>:null}
      </details>:null}
      {preview.content.map(item=><details key={item.kind} className="task"><summary>{packContentKinds[item.kind]} · {item.count} · {item.copyByDefault?'待核对':'默认排除'}</summary>
        <p>{item.reason}</p>
        {item.paths.map(file=><div key={file}>{file}</div>)}
        {item.count>item.paths.length?<p>另有 {item.count-item.paths.length} 条</p>:null}
      </details>)}
      {preview.findings.slice(0,visible).map(item=><div key={item.id} className="task">
        <strong>{item.status==='failed'?'需处理':'待核对'} · {item.label}</strong><div>{item.detail}</div>
        {item.path?<small className="muted">{item.path}</small>:null}
      </div>)}
      {preview.findings.length>visible?<button className="load-more" onClick={()=>setVisible(value=>value+12)}>载入更多影响</button>:null}
      {preview.blocked?<p className="inline-error">{preview.blocked}</p>:null}
      {preview.lockWarning?<p className="muted">{preview.lockWarning}</p>:null}
      {!readOnly&&preview.revision?<div className="task">
        {preview.replacements?.length?<><label className="field">原模组<select value={selected} disabled={busy} onChange={event=>{setSelected(event.target.value);setVersions(undefined)}}>
          <option value="">选择要替换的模组</option>
          {preview.replacements.map(item=><option key={item.path} value={item.path}>{item.path}</option>)}
        </select></label>
        {selected?<div className="test-actions">
          <button className="secondary-button" disabled={busy} onClick={()=>void edit('file')}>选择替代 JAR</button>
          {preview.replacements.find(item=>item.path===selected)?.modrinthProjectId
            ?<button className="secondary-button" disabled={busy} onClick={()=>void edit('versions')}>查询 Modrinth 版本</button>:null}
        </div>:null}
        {versions?<label className="field">Modrinth 版本<select disabled={busy||!versions.length}
          value={choice&&'versionId' in choice?choice.versionId:''}
          onChange={event=>{
            const versionId=event.target.value
            setChoices(old=>[...old.filter(item=>item.source!==selected),...(versionId?[{source:selected,versionId}]:[])])
          }}>
          <option value="">{versions.length?'选择目标版本':'没有匹配版本'}</option>
          {versions.map(item=><option key={item.id} value={item.id}>{item.name} · {item.fileName}</option>)}
        </select></label>:null}
        {choices.map(item=><div className="task" key={item.source}>{item.source} → {'path' in item?item.path:item.versionId}
          <button className="text-button" disabled={busy} onClick={()=>setChoices(old=>old.filter(choice=>choice!==item))}>取消替换</button></div>)}
        </>:null}
        <label className="manage-option"><span>复制配置、资源等覆盖文件</span><input type="checkbox" checked={copyContent} disabled={busy}
          onChange={event=>setCopyContent(event.target.checked)}/></label>
        <button className="primary-button" disabled={busy||choices.length>32} onClick={()=>void mutate()}>创建迁移副本</button>
      </div>:null}
    </div>:null}
    {history.length?<details className="task"><summary>迁移记录 · {history.length}</summary>{history.map(record=>
      <div className="task" key={record.targetProjectId}><strong>{record.target} · {new Date(record.createdAt).toLocaleString()}</strong>
        <details><summary>迁移 {record.files.length} 项 · 留在原项目 {record.omitted.length} 项</summary>
          {record.files.slice(0,24).map(file=><div key={file}>{file}</div>)}
          {record.omitted.slice(0,24).map(file=><div key={file}>留在原项目 · {file}</div>)}
        </details>
        {record.state==='undone'?<p className="muted">已撤销 · 副本在项目回收站</p>:null}
        {!readOnly&&record.state==='created'?<button className="text-button" disabled={busy} onClick={()=>void mutate(record)}>撤销迁移</button>:null}
      </div>)}</details>:null}
    {confirm.dialog}
  </section>
}
