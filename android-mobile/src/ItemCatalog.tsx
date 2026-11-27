import { lazy, Suspense, useEffect, useState } from 'react'
import { Search } from 'lucide-react'
import { catalogKinds, catalogPageSize, catalogVersions, type ItemCatalogPage } from '../shared/itemCatalog'
import type { VanillaItemKind } from '../../src/shared/itemEditor'
import type { MobileItemAssets } from '../shared/itemAssets'
import { rpc } from './bridge'
import type { Project } from './types'
const ItemReference=lazy(()=>import('./ItemReference'))

function CompareProjectItem({project}:{project:Project}) {
  const [assets,setAssets]=useState<MobileItemAssets>()
  const [selected,setSelected]=useState('')
  const [pending,setPending]=useState(false)
  const [error,setError]=useState('')
  const load=async()=>{
    setPending(true);setError('')
    try{setAssets(await rpc<MobileItemAssets>('project',{operation:'item_assets',projectId:project.id}))}
    catch(reason){setError(reason instanceof Error?reason.message:String(reason))}
    finally{setPending(false)}
  }
  const item=assets?.items.find(value=>value.id===selected)
  if(!assets)return <>
    <button className="text-button" disabled={pending} onClick={()=>void load()}>{pending?'正在读取项目物品':'对照项目物品'}</button>
    {error?<p className="inline-error" role="alert">{error}</p>:null}
  </>
  if(!assets.items.length)return <p className="muted">{assets.supported?'项目还没有可对照的物品':assets.reason}</p>
  return <>
    <label className="field">对照项目物品<select value={selected} onChange={event=>setSelected(event.target.value)}>
      <option value="">选择物品</option>
      {assets.items.map(item=><option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}
    </select></label>
    {item?<ItemReference key={item.id} projectId={project.id} itemId={project.namespace+':'+item.id} projectItem={item}/>:null}
  </>
}

export default function ItemCatalog({ project }: { project: Project }) {
  const [version, setVersion] = useState(project.minecraftVersion)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<VanillaItemKind | ''>('')
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<ItemCatalogPage>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [selected,setSelected]=useState('')
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    const timer = setTimeout(async () => {
      try {
        const result = await rpc<ItemCatalogPage>('query', {
          operation: 'item_catalog', projectId: project.id, version, query, kind: kind || undefined, offset
        })
        if (active) setPage(result)
      } catch (reason) {
        if (active) {
          setPage(undefined)
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      } finally { if (active) setLoading(false) }
    }, 120)
    return () => { active = false; clearTimeout(timer) }
  }, [project.id, version, query, kind, offset, reload])

  if(selected)return <div className="panel-scroll data-packs">
    <button className="text-button" onClick={()=>setSelected('')}>返回原版目录</button>
    <Suspense fallback={<div className="loading-row">正在打开物品参照</div>}>
      <ItemReference projectId={project.id} itemId={selected} version={version}/>
      {project.kind==='mod'?<CompareProjectItem project={project}/>:null}
    </Suspense>
  </div>
  return <div className="panel-scroll data-packs">
    <label className="file-search"><Search size={17}/>
      <input aria-label="搜索原版物品" placeholder="搜索名称或 ID" value={query} maxLength={128}
        onChange={event => { setQuery(event.target.value); setOffset(0) }}/>
    </label>
    <div className="section-toolbar">
      <select aria-label="原版目录版本" value={version} onChange={event => { setVersion(event.target.value); setOffset(0) }}>
        {!catalogVersions.some(value => value === version) ? <option value={version}>{version}（无目录）</option> : null}
        {catalogVersions.map(value => <option value={value} key={value}>{value}</option>)}
      </select>
      <select aria-label="物品类型" value={kind} onChange={event => { setKind(event.target.value as VanillaItemKind | ''); setOffset(0) }}>
        <option value="">全部类型</option>
        {Object.entries(catalogKinds).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
      </select>
    </div>
    <section className="file-list" aria-busy={loading}>
      {error ? <p className="inline-error" role="alert">{error} <button className="text-button" onClick={() => setReload(value => value + 1)}>重试</button></p> : null}
      {!page && loading ? <p className="loading-row">正在读取目录</p> : null}
      {page && !page.supported ? <p className="empty-small">此版本暂无内置目录，可切换版本查看参照。</p> : null}
      {page?.supported && page.total === 0 ? <p className="empty-small">没有匹配的物品</p> : null}
      {page?.items.map(item => <button key={page.version + '/' + item.id} className="file-row" onClick={()=>setSelected('minecraft:'+item.id)}>
        <span>{item.name}<small className="item-catalog-id">minecraft:{item.id}</small></span>
        <small>{catalogKinds[item.kind]} · 堆叠 {item.stackSize}{item.maxDurability ? ' · 耐久 ' + item.maxDurability : ''}</small>
      </button>)}
    </section>
    {offset > 0 || page?.nextOffset != null ? <div className="section-toolbar">
      <button className="text-button" disabled={loading || offset === 0} onClick={() => setOffset(value => Math.max(0, value - catalogPageSize))}>上一页</button>
      <span>{page?.total ?? 0} 项</span>
      <button className="text-button" disabled={loading || page?.nextOffset == null} onClick={() => setOffset(page?.nextOffset ?? 0)}>下一页</button>
    </div> : null}
  </div>
}
