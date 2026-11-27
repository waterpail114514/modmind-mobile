import { useCallback, useEffect, useState } from 'react'
import { ChevronRight, FileCode2, LoaderCircle } from 'lucide-react'
import { DATA_PACK_KINDS, dataPackVersion, readDataPackForm, writeDataPackForm, type DataPackDocument, type DataPackEntry, type DataPackForm, type DataPackHistoryEntry, type DataPackInfo, type DataPackKind, type DataPackValidation } from '../../src/shared/dataPack'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import ArtifactResult from './ArtifactResult'
import { native, rpc } from './bridge'
import { waitJob } from './jobs'
import type { Artifact, Project } from './types'

type Pack = Omit<DataPackInfo, 'files'>
type Report = DataPackValidation & { checkedFiles: number; truncated: boolean }
type EntryPage = { entries: DataPackEntry[]; nextOffset: number | null }
const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)

function EntryForm({ project, root, document, initial, readOnly, back, onFile, onRemoved }: {
  project: Project; root: string; document: DataPackDocument; initial: DataPackForm
  readOnly: boolean; back(): void; onFile(path: string): void; onRemoved(): void
}) {
  const [saved, setSaved] = useState({ document, form: initial })
  const [form, setForm] = useState(initial)
  const [ingredients, setIngredients] = useState(() => initial.slots.filter(Boolean).join('\n'))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const { confirm, dialog } = useConfirmDialog()
  const shapeless = form.kind === 'recipe-shapeless'
  const dirty = form !== saved.form || (shapeless && ingredients !== saved.form.slots.filter(Boolean).join('\n'))
  const guard = useCallback(async () => {
    if (busy) return false
    return !dirty || confirm({ title: '放弃未保存的修改？', message: '已保存的内容会保留。', confirmLabel: '放弃修改', cancelLabel: '继续编辑' })
  }, [busy, dirty, confirm])
  const leave = useCallback(() => { void guard().then(ok => { if (ok) back() }) }, [guard, back])
  useEffect(() => {
    window.__modmindToolGuard = guard
    window.__modmindToolBack = () => { leave(); return true }
    return () => { delete window.__modmindToolGuard; delete window.__modmindToolBack }
  }, [guard, leave])

  const edit = (value: Partial<DataPackForm>) => { setForm(previous => ({ ...previous, ...value })); setStatus('') }
  const save = async () => {
    if (!dirty || busy || readOnly) return
    setBusy(true); setError(''); setStatus('')
    try {
      const slots = shapeless ? ingredients.split('\n').map(value => value.trim()).filter(Boolean) : form.slots
      if (shapeless && (slots.length < 1 || slots.length > 9)) throw new Error('无序配方需要 1 至 9 项材料')
      const content = writeDataPackForm(project.minecraftVersion, saved.document.content, { ...form, slots })
      const updated = await rpc<DataPackDocument>('project', {
        operation: 'data_pack_save', projectId: project.id, root, path: document.path, baseline: saved.document.baseline, content
      })
      const nextForm = readDataPackForm(updated.kind, updated.content).form ?? form
      setSaved({ document: updated, form: nextForm }); setForm(nextForm)
      if (shapeless) setIngredients(nextForm.slots.filter(Boolean).join('\n'))
      setStatus('已保存')
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const remove = async () => {
    if (busy || dirty || readOnly) return
    const confirmed = await confirm({ title: '删除此条目？', message: '当前内容会保留在数据包历史中。', confirmLabel: '删除条目', tone: 'danger' })
    if (!confirmed) return
    setBusy(true); setError('')
    try {
      await rpc('project', { operation: 'data_pack_remove', projectId: project.id, root, path: document.path, baseline: saved.document.baseline, confirmed })
      onRemoved()
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const recipe = form.kind.startsWith('recipe')
  const loot = form.kind === 'loot-block'
  const label = DATA_PACK_KINDS.find(kind => kind.id === form.kind)?.label

  return <div className="panel-scroll data-packs">
    <div className="section-toolbar">
      <button className="text-button" onClick={leave} disabled={busy}>返回条目</button>
      <button className="text-button" disabled={busy} onClick={() => void guard().then(ok => { if (ok) onFile(root + '/' + document.path) })}>源码</button>
      {!readOnly ? <button className="text-button danger" disabled={busy || dirty} onClick={() => void remove()}>删除条目</button> : null}
    </div>
    <p className="data-pack-entry-name">{document.id}</p>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset className="data-pack-fields" disabled={busy || readOnly}>
        <legend>{label}</legend>
        {shapeless ? <label className="field">材料（每行一项）<textarea rows={4} value={ingredients} autoCapitalize="none" autoCorrect="off" maxLength={2048} onChange={event => { setIngredients(event.target.value); setStatus('') }}/></label> : null}
        {recipe && !shapeless ? <div className="data-pack-slots">
          {form.slots.map((value, index) => <label className="field" key={index}>材料 {index + 1}
            <input value={value} placeholder="可留空" autoCapitalize="none" autoCorrect="off" maxLength={192} onChange={event => {
              const slots = form.slots.slice(); slots[index] = event.target.value; edit({ slots })
            }}/>
          </label>)}
        </div> : null}
        {recipe || loot ? <>
          <label className="field">{loot ? '掉落物 ID' : '产物 ID'}<input value={form.result} autoCapitalize="none" autoCorrect="off" required maxLength={192} onChange={event => edit({ result: event.target.value })}/></label>
          {recipe ? <label className="field">产物数量<input type="number" min={1} max={dataPackVersion(project.minecraftVersion, '1.21') ? 99 : 64} required value={Number.isFinite(form.count) ? form.count : ''} onChange={event => edit({ count: event.target.valueAsNumber })}/></label> : null}
          {loot ? <label className="field">抽取次数<input type="number" min={0} step="any" required value={Number.isFinite(form.rolls) ? form.rolls : ''} onChange={event => edit({ rolls: event.target.valueAsNumber })}/></label> : null}
        </> : <>
          <label className="field">标签条目（每行一条）<textarea rows={6} value={form.values} maxLength={256 * 1024} autoCapitalize="none" autoCorrect="off" onChange={event => edit({ values: event.target.value })}/></label>
          <label><input type="checkbox" checked={form.replace} onChange={event => edit({ replace: event.target.checked })}/> 覆盖同名标签</label>
        </>}
      </fieldset>
      {readOnly ? null : <button className="primary-button" disabled={!dirty || busy}>{busy ? '正在保存' : '保存'}</button>}
    </form>
    {status ? <p className="muted" role="status">{status}</p> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {saved.document.validation.warnings.slice(0, 3).map(warning => <p className="muted" key={warning}>{warning}</p>)}
    {dialog}
  </div>
}

export default function DataPacks({ project, readOnly, onFile }: {
  project: Project; readOnly: boolean; onFile(path: string): void
}) {
  const [packs, setPacks] = useState<Pack[]>()
  const [root, setRoot] = useState('')
  const [entries, setEntries] = useState<EntryPage>()
  const [offset, setOffset] = useState(0)
  const [report, setReport] = useState<Report>()
  const [artifact, setArtifact] = useState<Artifact>()
  const [error, setError] = useState('')
  const [jobId, setJobId] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [name, setName] = useState('')
  const [namespace, setNamespace] = useState(project.namespace)
  const [entry, setEntry] = useState('')
  const [kind, setKind] = useState<DataPackKind>('recipe-shapeless')
  const [editing, setEditing] = useState<{ document: DataPackDocument; form: DataPackForm }>()
  const [history, setHistory] = useState<DataPackHistoryEntry[]>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const { confirm, dialog } = useConfirmDialog()
  const pack = packs?.find(value => value.root === root)

  useEffect(() => {
    let active = true
    void rpc<{ packs: Pack[]; truncated: boolean }>('project', { operation: 'data_packs', projectId: project.id }).then(value => {
      if (!active) return
      setPacks(value.packs)
      setRoot(previous => value.packs.some(pack => pack.root === previous) ? previous : value.packs[0]?.root ?? '')
      if (value.truncated) setError('仅显示前 100 个数据包，其余可从项目文件查看')
    }).catch(reason => { if (active) { setPacks([]); setError(message(reason)) } })
    return () => { active = false }
  }, [project.id, refresh])
  useEffect(() => {
    if (!root || !pack || pack.archived) return
    let active = true
    void rpc<EntryPage>('project', { operation: 'data_pack_entries', projectId: project.id, root, offset }).then(value => {
      if (active) setEntries(value)
    }).catch(reason => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [project.id, root, pack, offset])
  useEffect(() => {
    if (!root || !historyOpen) return
    let active = true
    setHistory(undefined)
    void rpc<{ entries: DataPackHistoryEntry[] }>('project', { operation: 'data_pack_history', projectId: project.id, root }).then(result => {
      if (active) setHistory(result.entries)
    }).catch(reason => { if (active) setError(message(reason)) })
    return () => { active = false }
  }, [project.id, root, historyOpen, refresh])

  const selectNewPack = (packRoot: string) => {
    setRoot(packRoot); setOffset(0); setEntries(undefined); setArtifact(undefined); setReport(undefined)
    setRefresh(previous => previous + 1)
  }
  const importPack = async () => {
    setBusy(true); setError('')
    try {
      const result = await native<{root?: string; validation?: Report}>('pickDataPack', { projectId: project.id })
      if (result.root) { selectNewPack(result.root); setReport(result.validation) }
    } catch (reason) { setError(message(reason)) }
    finally { setBusy(false) }
  }
  const openDocument = (document: DataPackDocument, path: string) => {
    const { form } = readDataPackForm(document.kind, document.content)
    if (form) setEditing({ document, form })
    else onFile(path)
  }
  const run = async (operation: string, extra: object) => {
    setBusy(true); setError('')
    try {
      const result = await rpc('project', { operation, projectId: project.id, ...extra })
      if (operation === 'data_pack_create') {
        selectNewPack(result.root); setName('')
      } else if (operation === 'data_pack_entry') {
        selectNewPack(root); setEntry(''); openDocument(result, result.projectPath)
      } else {
        setJobId(result.id)
        const value = await waitJob(result.id, () => {})
        if (operation === 'data_pack_validate') setReport(value)
        else setArtifact(value)
      }
    } catch (reason) { setError(message(reason)) }
    finally { setJobId(''); setBusy(false) }
  }
  const openEntry = async (entry: DataPackEntry) => {
    setBusy(true); setError('')
    try {
      if (['item-tag', 'block-tag', 'loot-block'].includes(entry.kind) || /\/recipes?\//.test(entry.path)) {
        const document = await rpc<DataPackDocument>('project', { operation: 'data_pack_read', projectId: project.id, root, path: entry.path })
        openDocument(document, root + '/' + entry.path)
        return
      }
    } catch { /* Source editor handles file and size errors. */ }
    finally { setBusy(false) }
    onFile(root + '/' + entry.path)
  }
  const restore = async (record: DataPackHistoryEntry) => {
    const confirmed = await confirm({ title: '恢复此版本？', message: record.path, confirmLabel: '恢复版本' })
    if (!confirmed) return
    setBusy(true); setError('')
    try {
      const document = await rpc<DataPackDocument>('project', {
        operation: 'data_pack_restore', projectId: project.id, root, historyId: record.id, baseline: record.baseline, confirmed
      })
      selectNewPack(root)
      openDocument(document, root + '/' + document.path)
    } catch (reason) { setError(message(reason)); setRefresh(value => value + 1) }
    finally { setBusy(false) }
  }

  if (editing) return <EntryForm project={project} root={root} document={editing.document} initial={editing.form} readOnly={readOnly} back={() => { setEditing(undefined); setRefresh(value => value + 1) }} onFile={onFile} onRemoved={() => { setEditing(undefined); selectNewPack(root) }}/>

  return <div className="panel-scroll data-packs">
    <label className="field">切换数据包<select value={root} disabled={busy || !packs?.length} onChange={event => {
      setRoot(event.target.value); setOffset(0); setEntries(undefined); setArtifact(undefined); setReport(undefined); setError('')
    }}>
      {!packs?.length ? <option value="">{packs ? '还没有数据包' : '正在读取'}</option> : null}
      {packs?.map(value => <option value={value.root} key={value.root}>{value.name}{packs.some(other => other !== value && other.name === value.name) ? ' · ' + value.root : ''}</option>)}
    </select></label>
    {project.kind === 'modpack' && !readOnly ? <>
      <button className="text-button" disabled={busy} onClick={()=>void importPack()}>导入数据包 ZIP</button>
      <details>
      <summary>新建数据包</summary>
      <form onSubmit={event => { event.preventDefault(); void run('data_pack_create', { name }) }}>
        <label className="field">数据包名称<input value={name} onChange={event => setName(event.target.value)} disabled={busy} autoCapitalize="none" autoCorrect="off" maxLength={64} required /></label>
        <button className="secondary-button" disabled={busy || !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(name) || name.includes('..')}>创建数据包</button>
      </form>
      </details>
    </> : null}
    {pack?.archived ? <p className="muted">ZIP 数据包需解包后才能查看或编辑。</p> : null}
    {pack && !pack.archived ? <>
      <div className="test-actions">
        <button className="text-button" disabled={busy} onClick={() => void run('data_pack_validate', { root })}>校验</button>
        {!readOnly ? <button className="text-button" disabled={busy} onClick={() => void run('data_pack_export', { root })}>生成 ZIP</button> : null}
      </div>
      {report ? <details open className="data-pack-report">
        <summary>{!report.valid ? '发现错误' : report.warnings.length ? '有待游戏验证的内容' : '已通过静态校验'} · {report.checkedFiles} 个条目</summary>
        {report.errors.map((value, index) => <p className="inline-error" key={'error'+index}>{value}</p>)}
        {report.warnings.map((value, index) => <p className="muted" key={'warning'+index}>{value}</p>)}
        {report.truncated ? <p className="muted">其余结果已折叠，可分文件检查。</p> : null}
      </details> : null}
      {artifact ? <ArtifactResult artifact={artifact} label="数据包 ZIP"/> : null}
      <details open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
        <summary>数据包历史</summary>
        {history?.length === 0 ? <p className="muted">暂无修改或删除记录</p> : null}
        {historyOpen && !history && !error ? <p role="status" className="muted">正在读取历史</p> : null}
        {history?.map(record => <div key={record.id} className="restore-row">
          <span><strong>{record.path}</strong><small>{record.operation === 'delete' ? '删除前' : '编辑前'} · {new Date(record.at).toLocaleString()}</small></span>
          {!readOnly ? <button className="text-button" disabled={busy} onClick={() => void restore(record)}>恢复此版本</button> : null}
        </div>)}
      </details>
      {!readOnly ? <details>
        <summary>添加条目</summary>
        <form onSubmit={event => { event.preventDefault(); void run('data_pack_entry', { root, namespace, entry, kind }) }}>
          <label className="field">类型<select value={kind} disabled={busy} onChange={event => setKind(event.target.value as DataPackKind)}>{DATA_PACK_KINDS.map(value => <option value={value.id} key={value.id}>{value.label}</option>)}</select></label>
          <label className="field">命名空间<input value={namespace} maxLength={64} disabled={busy} autoCapitalize="none" autoCorrect="off" onChange={event => setNamespace(event.target.value)} required/></label>
          <label className="field">条目标识<input value={entry} maxLength={128} disabled={busy} autoCapitalize="none" autoCorrect="off" onChange={event => setEntry(event.target.value)} required/></label>
          <button className="secondary-button" disabled={busy || !namespace.trim() || !entry.trim()}>创建条目</button>
        </form>
      </details> : null}
      <div className="file-list" aria-busy={!entries}>
        {entries?.entries.map(value => <button key={value.path} className="file-row search-result" disabled={busy} onClick={() => void openEntry(value)}><FileCode2 size={18}/><span>{value.id}</span><ChevronRight size={16}/></button>)}
        {entries && !entries.entries.length ? <p className="muted">暂无数据条目</p> : null}
        {offset || entries?.nextOffset != null ? <div className="section-toolbar">
          <button className="text-button" disabled={!offset} onClick={() => { setEntries(undefined); setOffset(value => Math.max(0, value - 50)) }}>上一页</button>
          <button className="text-button" disabled={entries?.nextOffset == null} onClick={() => { if (entries?.nextOffset != null) { setOffset(entries.nextOffset); setEntries(undefined) } }}>下一页</button>
        </div> : null}
      </div>
    </> : null}
    {busy ? <div className="job-progress" role="status"><LoaderCircle size={17} className="spin"/><span>正在处理</span>{jobId ? <button className="text-button" onClick={() => void rpc('job', { operation: 'cancel', jobId }).catch(reason => setError(message(reason)))}>取消</button> : null}</div> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {dialog}
  </div>
}
