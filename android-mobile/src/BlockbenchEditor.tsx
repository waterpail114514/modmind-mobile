import {useCallback, useEffect, useRef, useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {mobileVisible,onMobileVisibility,rpc} from './bridge'
import type {Document} from './types'

const origin = 'https://studio.modmind.invalid'
type Checkpoint = {projectId: string; path: string; revision: string | null; content: string}
const checkpointKey = 'modmind.mobile.modelCheckpoints'
function checkpoints(): Checkpoint[] {
  try {
    const rows = JSON.parse(localStorage.getItem(checkpointKey) || '[]')
    return Array.isArray(rows) ? rows.filter(row => typeof row?.content === 'string').slice(0, 4) : []
  } catch { return [] }
}
export function modelCheckpoint(projectId: string, path: string) {
  return checkpoints().find(row => row.projectId === projectId && row.path === path)
}

type Snapshot = {content: string; changed: boolean}
type Request = {id: string; resolve(value: Snapshot): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>}
export default function BlockbenchEditor({projectId, document, restored, close}: {
  projectId: string; document: Document; restored?: Checkpoint; close(): void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const pending = useRef<Request | undefined>(undefined)
  const revision = useRef(restored ? restored.revision : document.revision)
  const [ready, setReady] = useState(false), [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(Boolean(restored)), [error, setError] = useState(''), [status, setStatus] = useState('')
  const [conflict, setConflict] = useState(Boolean(restored && restored.revision !== document.revision))
  const confirm = useConfirmDialog()
  const send = useCallback((type: string, fields = {}) => {
    frame.current?.contentWindow?.postMessage({studio:'blockbench', type, ...fields}, origin)
  }, [])
  useEffect(()=>onMobileVisibility(()=>{if(!mobileVisible())send('pause-animation')}),[send])
  useEffect(() => {
    const startup = setTimeout(() => setError('编辑器未就绪，请返回后重新打开'), 25000)
    function receive(event: MessageEvent) {
      const data = event.data
      if (event.source !== frame.current?.contentWindow || event.origin !== origin || data?.studio !== 'blockbench') return
      if (data.type === 'ready') send('open', {content: restored?.content ?? document.content, name: document.path.split('/').pop()})
      if (data.type === 'opened') { clearTimeout(startup); setReady(true); setError('') }
      if (data.type === 'edited') { setDirty(true); setStatus('') }
      const request = pending.current
      if (request && request.id === data.id && (data.type === 'snapshot' || data.type === 'error')) {
        clearTimeout(request.timer); pending.current = undefined
        if (data.type === 'error' || typeof data.content !== 'string') request.reject(Error(data.message || '读取模型失败'))
        else request.resolve({content: data.content, changed: data.changed === true})
      } else if (data.type === 'error') { clearTimeout(startup); setError(data.message) }
    }
    window.addEventListener('message', receive)
    return () => {
      clearTimeout(startup); window.removeEventListener('message', receive)
      const request = pending.current
      if (request) { clearTimeout(request.timer); request.reject(Error('编辑器已关闭')); pending.current = undefined }
    }
  }, [document, restored, send])
  function snapshot() {
    return new Promise<Snapshot>((resolve, reject) => {
      if (pending.current) { reject(Error('模型正在读取，请稍后重试')); return }
      const id = crypto.randomUUID()
      const timer = setTimeout(() => {pending.current = undefined; reject(Error('编辑器未响应，请重试'))}, 8000)
      pending.current = {id, resolve, reject, timer}
      send('snapshot', {id})
    })
  }
  function checkpoint(content: string) {
    const others = checkpoints().filter(row => row.projectId !== projectId || row.path !== document.path)
    localStorage.setItem(checkpointKey, JSON.stringify([{projectId, path:document.path, revision:revision.current, content}, ...others].slice(0, 4)))
  }
  async function save(mode: 'file' | 'checkpoint' | 'copy') {
    if (busy || !ready) return
    setBusy(true); setError(''); setStatus('')
    try {
      const {content} = await snapshot()
      if (mode === 'checkpoint') { checkpoint(content); setStatus('已保留检查点'); return }
      const copy = mode === 'copy'
      const path = copy ? document.path.replace(/\.bbmodel$/i, '-copy-' + Date.now() + '.bbmodel') : document.path
      const saved = await rpc<Document>('write', {operation:'save', projectId, path, revision:copy ? null : revision.current, content})
      if (copy) { setStatus('副本已保存到 ' + path); return }
      revision.current = saved.revision; send('saved', {content}); setDirty(false); setConflict(false); setStatus('模型已保存')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
      if (reason instanceof Error && /其他操作修改|CONFLICT/.test(reason.message)) setConflict(true)
    } finally { setBusy(false) }
  }
  async function guard() {
    if (busy) return false
    if (!ready) return true
    try {
      const value = await snapshot()
      if (!dirty && !value.changed) return true
      if (!await confirm.confirm({title:'保留模型草稿并离开？',message:'下次打开此模型时可从检查点继续。',confirmLabel:'保留并离开',cancelLabel:'继续编辑'})) return false
      checkpoint(value.content)
      return true
    } catch (reason) {
      return confirm.confirm({title:'放弃未保存的模型修改？',message:String(reason),confirmLabel:'放弃修改',cancelLabel:'继续编辑',tone:'danger'})
    }
  }
  useEffect(() => {
    window.__modmindToolGuard = guard
    window.__modmindToolBack = () => { void guard().then(ok => {if(ok) close()}); return true }
    return () => {delete window.__modmindToolGuard; delete window.__modmindToolBack}
  })
  return <div className="blockbench-editor">
    <div className="test-actions"><button className="text-button" disabled={busy} onClick={()=>void guard().then(ok=>{if(ok)close()})}>返回预览</button>
      <button className="text-button" disabled={!ready || busy} onClick={()=>void save('checkpoint')}>保存检查点</button>
      <button className="primary-button" disabled={!ready || busy} onClick={()=>void save(conflict?'copy':'file')}>{conflict?'另存副本':'保存模型'}</button></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {status && <span className="inline-notice" role="status">{status}</span>}
    <iframe ref={frame} title="Blockbench 建模工作区" sandbox="allow-scripts allow-same-origin" src={origin+'/blockbench/index.html'} />
    {confirm.dialog}
  </div>
}
