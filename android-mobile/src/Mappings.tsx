import { useState } from 'react'
import type { MappingClassResult, MappingMember } from '../../src/shared/mappings'
import { mappingIndexSource, mappingLoaderDocs, mobileMappingVersions, mobileMappingPageSize, type MobileMappingMembers, type MobileMappingPage, type MobileMappingSearch } from '../shared/mappings'
import { native, rpc } from './bridge'
import './mappings.css'

type Filter = { query: string; kind: MappingMember['kind'] | '' }
const emptyFilter: Filter = { query: '', kind: '' }
const labels = { field: '字段', method: '方法', constructor: '构造' }
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

function Aliases({ names }: { names: Record<string, string> }) {
  return <dl className="mapping-aliases">{Object.entries(names).map(([namespace, name]) =>
    <div key={namespace}><dt>{namespace}</dt><dd>{name}</dd></div>)}</dl>
}

function Pages({ page, busy, load }: { page: MobileMappingPage<unknown>; busy: boolean; load(offset: number): void }) {
  return <div className="mapping-pages">
    <button className="text-button" disabled={busy || page.offset === 0} onClick={() => load(Math.max(0, page.offset - mobileMappingPageSize))}>上一页</button>
    <span>{page.items.length ? `${page.offset + 1}–${page.offset + page.items.length} / ${page.total}` : `0 / ${page.total}`}</span>
    <button className="text-button" disabled={busy || page.nextOffset === null} onClick={() => load(page.nextOffset!)}>下一页</button>
  </div>
}

export default function Mappings({ projectId, version, loader }: { projectId: string; version: string; loader: string }) {
  const [query, setQuery] = useState('')
  const [classQuery, setClassQuery] = useState('')
  const [classes, setClasses] = useState<MobileMappingSearch>()
  const [selected, setSelected] = useState<MappingClassResult>()
  const [filter, setFilter] = useState(emptyFilter)
  const [appliedFilter, setAppliedFilter] = useState(emptyFilter)
  const [members, setMembers] = useState<MobileMappingMembers>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')

  const search = async (term: string, offset = 0, revision?: string, allowNetwork = false) => {
    if (!term || busy) return
    setBusy(true); setError(''); setClassQuery(term)
    try { setClasses(await rpc<MobileMappingSearch>('query', { operation: 'mapping_search', projectId, query: term, offset, revision, allowNetwork })) }
    catch (error) { if (term !== classQuery) setClasses(undefined); setError(message(error)) }
    finally { setBusy(false) }
  }
  const inspect = async (item: MappingClassResult, current: Filter, offset = 0, revision?: string, allowNetwork = false) => {
    if (busy) return
    setBusy(true); setError(''); setAppliedFilter(current)
    try { setMembers(await rpc<MobileMappingMembers>('query', { operation: 'mapping_members', projectId, className: item.pagePath,
      ...(current.query ? { query: current.query } : {}), ...(current.kind ? { kind: current.kind } : {}), offset, revision, allowNetwork })) }
    catch (error) { if (current.query !== appliedFilter.query || current.kind !== appliedFilter.kind) setMembers(undefined); setError(message(error)) }
    finally { setBusy(false) }
  }
  const openClass = (item: MappingClassResult) => {
    setSelected(item); setFilter(emptyFilter); setMembers(undefined); setLinkError('')
    void inspect(item, emptyFilter)
  }
  const openLink = async (url: string) => {
    setLinkError('')
    try { await native('openUrl', { url }) }
    catch (error) { setLinkError(message(error)) }
  }
  const result = selected ? members : classes
  const indexSource = mappingIndexSource(version)
  const source = selected ? members && 'source' in members ? members.source : undefined : indexSource
  const loaderDocs = mappingLoaderDocs(loader, version)
  return <section className="mapping-panel" aria-busy={busy}>
    <p className="muted">{indexSource ? `Minecraft Java ${version} · 原版映射` : `当前项目为 ${version}。映射查询支持 Minecraft Java ${mobileMappingVersions.join(' / ')}。`}</p>
    {source || loaderDocs ? <div className="mapping-links">
      {source ? <button className="text-button" onClick={() => void openLink(source)}>查看 mappings.dev 来源</button> : null}
      {loaderDocs ? <button className="text-button" onClick={() => void openLink(loaderDocs.url)}>{loaderDocs.label}</button> : null}
    </div> : null}
    {linkError ? <p className="inline-error" role="alert">{linkError}</p> : null}
    {!indexSource ? null : selected ? <>
      <button className="text-button" disabled={busy} onClick={() => { setSelected(undefined); setError(''); setLinkError('') }}>返回类搜索</button>
      <p className="mapping-class-name">{selected.pagePath.replaceAll('/', '.')}</p>
      {members?.status === 'ready' ? <><p>{members.declaration}</p><Aliases names={members.mappingClass.names} /></> : null}
      <form className="mapping-form" onSubmit={event => { event.preventDefault(); void inspect(selected, { ...filter, query: filter.query.trim() }) }}>
        <label className="field">成员名或签名<input maxLength={200} value={filter.query} onChange={event => setFilter({ ...filter, query: event.target.value })} /></label>
        <div className="mapping-actions"><label className="field">成员类型<select value={filter.kind}
          onChange={event => setFilter({ ...filter, kind: event.target.value as Filter['kind'] })}>
          <option value="">全部</option>{Object.entries(labels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
        </select></label><button className="secondary-button" disabled={busy}>查找成员</button></div>
      </form>
    </> : <form className="mapping-form" onSubmit={event => { event.preventDefault(); void search(query.trim()) }}>
      <label className="field">类名<input maxLength={200} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button className="secondary-button" disabled={busy || !query.trim()}>查找类</button>
    </form>}
    {indexSource ? <div className="mapping-status" aria-live="polite">
      {busy ? <p className="muted">正在查询</p> : error ? <p className="inline-error" role="alert">{error}</p> : result?.status === 'ready'
        ? <p className="muted">{result.cached ? '本机缓存' : '刚从 mappings.dev 读取'} · {result.total} 条结果</p>
        : result ? <p className="muted">{result.message}</p> : null}
    </div> : null}
    {result?.status === 'cache_missing' ? <button className="secondary-button" disabled={busy} onClick={() => {
      if (selected) void inspect(selected, appliedFilter, 0, undefined, true)
      else void search(classQuery, 0, undefined, true)
    }}>{result.missing === 'index' ? '联网下载类索引' : '联网下载此类映射'}</button> : null}
    {selected && members?.status === 'ready' ? <>
      <ul className="mapping-list">{members.items.map((member, index) => <li key={members.offset + index}>
        <small>{labels[member.kind]} {member.type}</small><Aliases names={member.names} />
      </li>)}</ul>
      <Pages page={members} busy={busy} load={offset => void inspect(selected, appliedFilter, offset, members.revision)} />
    </> : !selected && classes?.status === 'ready' ? <>
      <ul className="mapping-list">{classes.items.map(item => <li key={item.pagePath}>
        <button className="text-button mapping-class-name" disabled={busy} onClick={() => openClass(item)}>{item.pagePath.replaceAll('/', '.')}</button>
        <Aliases names={item.names} />
      </li>)}</ul>
      <Pages page={classes} busy={busy} load={offset => void search(classQuery, offset, classes.revision)} />
    </> : null}
  </section>
}
