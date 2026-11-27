import ModelPlanPanel from './ModelPlanPanel'
import { lazy, Suspense, useEffect, useState, useRef } from 'react'
import { modelCuboidSize, resizeModelCuboid, type CuboidDimensions } from '../../src/shared/modelCuboid'
import { rpc } from './bridge'
import BlockbenchEditor, {modelCheckpoint} from './BlockbenchEditor'
import type {Document} from './types'
import ModelDimensions from './ModelDimensions'
const ModelCanvas = lazy(() => import('./ModelCanvas'))
export default function ModelInspector({ projectId, path, readOnly, onSource }: { projectId: string; path: string; readOnly: boolean; onSource():void }) {
  const [doc, setDoc] = useState<any>(), [preview, setPreview] = useState<any>(), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [editor, setEditor] = useState<{restored?:ReturnType<typeof modelCheckpoint>}>()
  const request = useRef(0)
  const dimensions = doc ? modelCuboidSize(doc.content) : undefined
  const load = async () => {
    const id = ++request.current
    const document = await rpc<Document>('models', { operation: 'read', projectId, path })
    if (id !== request.current) return
    setDoc(document); setError('')
    try {
      const value = await rpc('models', {operation:'preview', projectId, path})
      if (id === request.current) setPreview(value)
    } catch (reason) {
      if (id === request.current) { setPreview(undefined); setError(reason instanceof Error ? reason.message : String(reason)) }
    }
  }
  useEffect(() => { let active = true; void load().catch(e => { if (active) setError(e.message) }); return () => { active = false; request.current++ } }, [projectId, path])
  const save = (value:CuboidDimensions) => {
    setBusy(true); setError('')
    void (async () => {
      const content=resizeModelCuboid(doc.content,value)
      await rpc('write',{operation:'save',projectId,path,revision:doc.revision,content})
      await load()
      setNotice('已保存')
    })().catch(e=>setError(e.message)).finally(()=>setBusy(false))
  }
  if (editor && doc) return <BlockbenchEditor projectId={projectId} document={doc} restored={editor.restored} close={()=>{setEditor(undefined);void load().catch(e=>setError(e.message))}}/>
  const canOpen = doc?.exists && !readOnly && /\.bbmodel$/i.test(path)
  const checkpoint = canOpen ? modelCheckpoint(projectId,path) : undefined
  return <div className="panel-scroll model-inspector">
    {doc?.exists&&/\.bbmodel$/i.test(path)&&window.ModMindTransport&&<ModelPlanPanel projectId={projectId} doc={doc} readOnly={readOnly} reload={load}/>}
    {canOpen && <div className="test-actions">{window.ModMindTransport ? <><button className="secondary-button" onClick={()=>setEditor({})}>打开 Blockbench</button>
      {checkpoint && <button className="text-button" onClick={()=>setEditor({restored:checkpoint})}>从检查点继续</button>}</> : <span className="muted">更新系统 WebView 后可使用完整建模器</span>}</div>}{error ? <p className="inline-error" role="alert">{error}</p> : null}{preview ? <><Suspense fallback={<div className="model-canvas" />}><ModelCanvas preview={preview} /></Suspense>{preview.warnings.map((warning: string, i: number) => <p className="muted" key={i}>{warning}</p>)}{!readOnly&&dimensions ? <><ModelDimensions key={path+':'+doc.revision} initial={dimensions} busy={busy} onSave={save}/>{notice ? <span className="inline-notice" role="status">{notice}</span> : null}</> : null}<button className="text-button" onClick={onSource}>{readOnly?'查看源码':'编辑源码'}</button><p className="asset-path">{path}</p></> : !error ? <div className="loading-row">正在打开模型</div> : <button className="text-button" onClick={() => { setError(''); void load().catch(e => setError(e.message)) }}>重试</button>}</div>
}
