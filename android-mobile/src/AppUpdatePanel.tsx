import { useEffect, useState } from 'react'
import { native, rpc } from './bridge'
import type { MobileUpdateState } from '../shared/appUpdate'

export default function AppUpdatePanel({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<MobileUpdateState>({ phase: 'idle', currentVersion: '' })
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    let live = true
    const refresh = () => rpc<MobileUpdateState>('appUpdate', { operation: 'status' }).then(async value => {
      if (compact && value.phase === 'idle') value = await rpc<MobileUpdateState>('appUpdate', { operation: 'check' })
      if (live) setState(value)
    }).catch(error => {if (live && !compact) setMessage(error instanceof Error ? error.message : String(error))})
    void (compact ? rpc<MobileUpdateState>('appUpdate', { operation: 'check' }).then(value => { if (live) setState(value) }).catch(() => {}) : refresh())
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 1500)
    return () => { live = false; clearInterval(timer) }
  }, [])
  const run = async () => {
    setPending(true); setMessage('')
    try {
      if (state.phase === 'downloaded') {
        const result = await native<{permissionRequired?: boolean}>('installAppUpdate')
        if (result.permissionRequired) setMessage('允许安装应用后，返回这里点击安装更新')
      } else setState(await rpc('appUpdate', { operation: state.phase === 'available' ? 'download' : 'check' }))
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)) }
    finally { setPending(false) }
  }
  if (compact && !['available', 'downloading', 'downloaded'].includes(state.phase)) return null
  const percent = state.totalBytes ? Math.min(100, Math.floor((state.downloadedBytes ?? 0) / state.totalBytes * 100)) : 0
  return <div className={compact ? 'app-update-notice' : 'app-update-panel'}>
    <div className="actions"><span role="status">{state.phase === 'downloading' ? `正在下载更新 ${percent}%` : state.phase === 'error' ? '检查或下载更新失败' : state.phase === 'current' ? (state.currentCode && state.latestCode && state.currentCode > state.latestCode ? '已安装版本高于更新渠道' : '当前已是最新版') : state.latestVersion ? `ModMind ${state.latestVersion}` : '版本与更新'}</span>
      <button type="button" className="secondary-button" disabled={pending || state.phase === 'checking' || state.phase === 'downloading'} onClick={() => void run()}>{state.phase === 'downloaded' ? '安装更新' : state.phase === 'available' ? '下载更新' : state.phase === 'checking' ? '正在检查' : '检查更新'}</button>
      {state.phase === 'downloading' && <button type="button" onClick={() => void rpc<MobileUpdateState>('appUpdate', { operation: 'cancel' }).then(setState).catch(error => setMessage(error.message))}>取消</button>}
    </div>
    {state.phase === 'downloading' && <progress aria-label="应用更新下载进度" max={100} value={percent} />}
    {(message || state.message) && <p role="status">{message || state.message}</p>}
    {!compact && state.currentVersion && <p>已安装 {state.currentVersion} · 构建 {state.currentCode}</p>}
    {!compact && state.history && <details><summary>版本记录</summary>
      {state.history.map(row=><p key={row.code}><strong>{row.version}</strong> · {row.code}<br/>{row.notes}</p>)}
    </details>}
  </div>
}
