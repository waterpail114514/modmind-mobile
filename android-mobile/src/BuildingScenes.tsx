import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useConfirmDialog, usePromptDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { buildingCaptureSize, buildingDataVersions, buildingGridLayout, buildingLayerPixels, buildingLimits, type BuildingEdit, type BuildingPosition, type BuildingScene, type BuildingSceneRow, type BuildingState } from '../shared/buildingScenes'
import type { ItemCatalogPage } from '../shared/itemCatalog'
import ArtifactResult from './ArtifactResult'
import { native, rpc } from './bridge'
import type { Artifact, Project } from './types'
import './buildingScenes.css'

const ModelCanvas=lazy(()=>import('./ModelCanvas'))
const ItemReference = lazy(() => import('./ItemReference'))
const reasonMessage = (reason: unknown) => reason instanceof Error ? reason.message : String(reason)
type Mode = 'place' | 'erase' | 'pick'
const modes: readonly [Mode, string][] = [['place','摆放'], ['erase','清空'], ['pick','拾取']]
const samePosition = (left: BuildingPosition, right: BuildingPosition) => left.every((value, axis) => value === right[axis])

export default function BuildingScenes({ project, readOnly }: { project: Project; readOnly: boolean }) {
  const [items, setItems] = useState<BuildingSceneRow[]>()
  const [scene, setScene] = useState<BuildingScene>()
  const [layer, setLayer] = useState(0)
  const [mode, setMode] = useState<Mode>('place')
  const [selected, setSelected] = useState<BuildingState>({ Name: 'minecraft:stone' })
  const [edits, setEdits] = useState<BuildingEdit[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [artifact, setArtifact] = useState<{ value: Artifact; label: string }>()
  const [sourcePath, setSourcePath] = useState('')
  const [palette, setPalette] = useState(false)
  const [reference, setReference] = useState(false)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<ItemCatalogPage>()
  const [catalogError, setCatalogError] = useState('')
  const [catalogOffset, setCatalogOffset] = useState(0)
  const [catalogReload, setCatalogReload] = useState(0)
  const [spatial,setSpatial]=useState(false),capture=useRef<(()=>string)|null>(null)
  const preview=useMemo(()=>{if(!scene)return null;const build=scene.build,palette=[...build.palette],blocks=new Map(build.blocks.map(v=>[v.pos.join(','),v]));for(const edit of edits){const key=edit.pos.join(',');if(!edit.block||edit.block.Name==='minecraft:air')blocks.delete(key);else{let state=palette.findIndex(v=>JSON.stringify(v)===JSON.stringify(edit.block));if(state<0){state=palette.length;palette.push(edit.block)}blocks.set(key,{pos:edit.pos,state})}}return {building:{...build,palette,blocks:[...blocks.values()].filter(v=>palette[v.state].Name!=='minecraft:air')}}},[scene,edits])
  const canvas = useRef<HTMLCanvasElement>(null)
  const { confirm, dialog } = useConfirmDialog()
  const { prompt, dialog: promptDialog } = usePromptDialog()
  const call = useCallback(<T,>(operation: string, input: Record<string, unknown> = {}) => rpc<T>('project', { operation, projectId: project.id, ...input }), [project.id])

  const refresh = useCallback(async () => setItems((await call<{ items: BuildingSceneRow[] }>('building_scenes')).items), [call])
  useEffect(() => { void refresh().catch(reason => setError(reasonMessage(reason))) }, [refresh])
  useEffect(() => {
    if (!palette) return
    let active = true
    setCatalogError('')
    const timer = setTimeout(() => {
      void rpc<ItemCatalogPage>('query', { operation: 'item_catalog', projectId: project.id, kind: 'block', query, offset: catalogOffset })
        .then(value => { if (active) setCatalog(value) })
        .catch(reason => { if (active) setCatalogError(reasonMessage(reason)) })
    }, 120)
    return () => { active = false; clearTimeout(timer) }
  }, [palette, project.id, query, catalogOffset, catalogReload])
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context || !scene) return
    const image = context.createImageData(buildingCaptureSize, buildingCaptureSize)
    image.data.set(buildingLayerPixels(scene.build, layer, edits))
    context.putImageData(image, 0, 0)
  }, [scene, layer, edits])

  const guard = useCallback(async () => !busy && (!edits.length || await confirm({ title: '放弃未保存的方块？', message: '建筑中已保存的方块会保留。', confirmLabel: '放弃修改', cancelLabel: '继续编辑' })), [busy, edits.length, confirm])
  const leave = useCallback(() => {
    void guard().then(allowed => {
      if (!allowed) return
      setScene(undefined); setEdits([]); setArtifact(undefined); setPalette(false); setReference(false); setError(''); setNotice('')
      void refresh().catch(reason => setError(reasonMessage(reason)))
    })
  }, [guard, refresh])
  useEffect(() => {
    window.__modmindToolGuard = guard
    window.__modmindToolBack = () => { if (!scene) return false; leave(); return true }
    return () => { delete window.__modmindToolGuard; delete window.__modmindToolBack }
  }, [guard, leave, scene])

  const run = async (operation: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError(''); setNotice('')
    try { await operation() } catch (reason) { setError(reasonMessage(reason)) }
    finally { setBusy(false) }
  }
  const open = async (operation: string, input: Record<string, unknown>) => {
    const result = await call<{ scene: BuildingScene }>(operation, input)
    setScene(result.scene); setEdits([]); setLayer(0); setArtifact(undefined); setMode('place')
    setSelected(result.scene.build.palette.find(state => state.Name !== 'minecraft:air') ?? { Name: 'minecraft:stone' })
  }
  const create = async () => {
    const name = await prompt({ title: '新建建筑', inputLabel: '建筑名称', confirmLabel: '创建' })
    if (name !== null) await run(() => open('building_create', { name }))
  }
  const importFile = async () => run(async () => {
    const result = await native<{ path?: string }>('pickAsset', { projectId: project.id, directory: '' })
    if (result.path) { setSourcePath(result.path); await open('building_import', { path: result.path }) }
  })
  const save = () => run(async () => {
    if (!scene || !edits.length) return
    const result = await call<{ scene: BuildingScene }>('building_edit', { sceneId: scene.id, revision: scene.revision, edits })
    setScene(result.scene); setEdits([]); setArtifact(undefined); setNotice('已保存')
  })
  const output = async (format: 'schem' | 'original' | 'capture') => {
    if (!scene || edits.length) return
    const fields = scene.sponge?.omittedFields ?? (scene.original ? ['原始格式附加数据'] : [])
    const confirmed = format === 'schem' && fields.length > 0
    if (confirmed && !await confirm({ title: '导出转换后的建筑？', message: `Schem 将省略 ${fields.join('、')}。原件仍可导出。`, confirmLabel: '继续导出' })) return
    await run(async () => {
      const result = await call<{ artifact: Artifact }>(format === 'capture' ? 'building_capture' : 'building_export',
        { sceneId: scene.id, revision: scene.revision, ...(format === 'capture' ? { layer,...(spatial&&capture.current?{view:'camera',dataUrl:capture.current()}:{}) } : { format, ...(confirmed ? { confirmedLoss: true } : {}) }) })
      setArtifact({ value: result.artifact, label: format === 'capture' ? spatial?'场景 PNG':'图层 PNG' : format === 'original' ? '导入原件' : 'Schem v2' })
    })
  }
  const restore = async () => {
    if (!scene || edits.length || !await confirm({ title: '恢复上一版本？', message: '当前已保存版本会成为可恢复的上一版本。', confirmLabel: '恢复', actionIcon: 'restore' })) return
    await run(async () => {
      const result = await call<{ scene: BuildingScene }>('building_restore', { sceneId: scene.id, revision: scene.revision, confirmed: true })
      setScene(result.scene); setLayer(value => Math.min(value, result.scene.build.size[1] - 1)); setArtifact(undefined); setNotice('已恢复上一版本')
    })
  }
  const chooseCell = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!scene || busy || readOnly) return
    const rect = event.currentTarget.getBoundingClientRect()
    const { cell, left, top } = buildingGridLayout(scene.build.size)
    const x = Math.floor(((event.clientX - rect.left) / rect.width * buildingCaptureSize - left) / cell)
    const z = Math.floor(((event.clientY - rect.top) / rect.height * buildingCaptureSize - top) / cell)
    if (x < 0 || z < 0 || x >= scene.build.size[0] || z >= scene.build.size[2]) return
    const pos: BuildingPosition = [x, layer, z]
    const draft = edits.find(edit => samePosition(edit.pos, pos))
    if (mode === 'pick') {
      const block = scene.build.blocks.find(value => samePosition(value.pos, pos))
      const state = draft ? draft.block : block && scene.build.palette[block.state]
      if (state) { setSelected(state); setMode('place'); setNotice(`已拾取 ${state.Name}`) }
      return
    }
    if (!draft && edits.length >= buildingLimits.edits) { setError('请先保存当前 256 格改动'); return }
    setEdits(previous => [...previous.filter(edit => !samePosition(edit.pos, pos)), { pos, block: mode === 'erase' ? null : selected }])
    setArtifact(undefined); setError(''); setNotice('')
  }

  return <div className="panel-scroll data-packs building-scenes">
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {notice ? <p className="inline-notice" role="status">{notice}</p> : null}
    {scene ? <>
      <div className="section-toolbar"><button className="text-button" disabled={busy} onClick={leave}>返回建筑</button><strong>{scene.name}</strong></div>
      <div className="section-toolbar"><button className="text-button" aria-pressed={!spatial} onClick={()=>setSpatial(false)}>图层编辑</button><button className="text-button" aria-pressed={spatial} onClick={()=>setSpatial(true)}>3D 体块示意</button></div>{spatial&&preview?<Suspense fallback={<div className="model-canvas">正在打开场景</div>}><ModelCanvas preview={preview} captureRef={capture}/></Suspense>:null}
      <canvas hidden={spatial} className="building-layer" aria-label="建筑俯视图层" width={buildingCaptureSize} height={buildingCaptureSize} ref={canvas} onClick={chooseCell}/>
      <div className="section-toolbar"><label className="field building-layer-select"><span>图层</span><select aria-label="建筑图层" value={layer} disabled={busy}
        onChange={event => { setLayer(Number(event.target.value)); setArtifact(undefined) }}>
        {Array.from({ length: scene.build.size[1] }, (_, index) => <option key={index} value={index}>Y {index}</option>)}
      </select></label><span className="muted">{scene.build.size.join(' × ')} 格 · r{scene.revision}</span></div>
      {!readOnly ? <>
        <div className="kind-filter building-modes">{modes.map(([value, label]) => <button key={value} aria-pressed={mode === value} disabled={busy} onClick={() => setMode(value)}>{label}</button>)}</div>
        <details className="task" onToggle={event => setPalette(event.currentTarget.open)}><summary>方块物品栏</summary>
          {scene.build.palette.length ? <label className="field">建筑中的状态<select aria-label="建筑中的状态" value="" onChange={event => setSelected(scene.build.palette[Number(event.target.value)])}>
            <option value="" disabled>选择现有状态</option>{scene.build.palette.map((state, index) => <option key={index} value={index}>{state.Name}{state.Properties ? ' · '+Object.values(state.Properties).join(', ') : ''}</option>)}
          </select></label> : null}
          <label className="field">搜索方块<input aria-label="搜索方块" value={query} maxLength={128} onChange={event => { setQuery(event.target.value); setCatalogOffset(0) }}/></label>
          {catalogError ? <p className="inline-error">{catalogError} <button className="text-button" onClick={() => setCatalogReload(value => value + 1)}>重试</button></p> : null}
          {catalog?.supported === false ? <p className="muted">此项目版本暂无内置方块目录，可拾取建筑已有状态。</p> : null}
          {catalog?.items.map(item => <button className="file-row" key={item.id} onClick={() => setSelected({ Name: 'minecraft:' + item.id })}>{item.name}</button>)}
          {catalogOffset > 0 || catalog?.nextOffset != null ? <div className="section-toolbar"><button className="text-button" disabled={!catalogOffset} onClick={() => setCatalogOffset(0)}>目录首页</button><button className="text-button" disabled={catalog?.nextOffset == null} onClick={() => setCatalogOffset(catalog?.nextOffset ?? 0)}>下一页</button></div> : null}
          <button className="text-button" aria-expanded={reference} onClick={() => setReference(value => !value)}>查看方块来源</button>
          {palette && reference ? <Suspense fallback={<p className="loading-row">正在打开方块参照</p>}><ItemReference projectId={project.id} itemId={selected.Name}/></Suspense> : null}
        </details>
        <p className="asset-path" aria-label="当前方块">{selected.Name}</p>
        <div className="section-toolbar"><button className="primary-button" disabled={busy || !edits.length} onClick={() => void save()}>保存建筑{edits.length ? `（${edits.length}）` : ''}</button>
          <button className="text-button" disabled={busy || !!edits.length || scene.revision === 1} onClick={() => void restore()}>恢复上一版本</button></div>
        <details className="task"><summary>导出与捕获</summary>
          <div className="building-output"><button className="text-button" disabled={busy || !!edits.length} onClick={() => void output('schem')}>生成 Schem</button>
            <button className="text-button" disabled={busy || !!edits.length} onClick={() => void output('capture')}>{spatial?'捕获当前视角':'捕获当前图层'}</button>
            {scene.original ? <button className="text-button" disabled={busy || !!edits.length} onClick={() => void output('original')}>导出原件</button> : null}
          </div>{artifact ? <ArtifactResult key={artifact.value.id} artifact={artifact.value} label={artifact.label}/> : null}
        </details>
      </> : null}
    </> : <>
      {!readOnly ? <div className="section-toolbar"><button className="primary-button" disabled={busy || !buildingDataVersions[project.minecraftVersion]} onClick={() => void create()}>新建建筑</button>
        <button className="text-button" disabled={busy} onClick={() => void importFile()}>导入 Schem v2</button></div> : null}
      {!readOnly ? <details className="task"><summary>从项目文件导入</summary><label className="field">Schem 路径<input value={sourcePath} maxLength={512} onChange={event => setSourcePath(event.target.value)}/></label>
        <button className="text-button" disabled={busy || !sourcePath.trim()} onClick={() => void run(() => open('building_import', { path: sourcePath.trim() }))}>导入项目文件</button></details> : null}
      {!items ? <button className="text-button" disabled={busy} onClick={() => void run(refresh)}>{error ? '重试' : '读取建筑列表'}</button> : items.length ?
        <div className="file-list">{items.map(item => <button className="file-row" key={item.id} disabled={busy || !!item.error} onClick={() => void run(() => open('building_scene', { sceneId: item.id }))}>
          <span>{item.name}</span><small className="muted">{item.error ?? `${item.blocks} 个方块`}</small></button>)}</div> : <p className="empty-small">当前项目还没有建筑。</p>}
    </>}
    {dialog}{promptDialog}
  </div>
}
