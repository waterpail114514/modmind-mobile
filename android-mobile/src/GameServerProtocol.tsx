import { useEffect, useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { MobileProtocolProfile, MobileProtocolState } from '../shared/gameServer'
import { rpc } from './bridge'
import { ServerObservationDetails } from './GameServerObservation'

export default function GameServerProtocol({ projectId, version, coreReady, disabled, onRun }: {
  projectId: string; version: MobileProtocolProfile['version']; coreReady: boolean; disabled: boolean; onRun: () => Promise<void>
}) {
  const confirmation = useConfirmDialog()
  const [result, setResult] = useState<MobileProtocolState>()
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (running) return
    let current = true
    void rpc<MobileProtocolState>('query', { projectId, operation: 'server_protocol' })
      .then(value => { if (current) setResult(value) })
      .catch(error => { if (current) setError(error instanceof Error ? error.message : String(error)) })
    return () => { current = false }
  }, [projectId, running, disabled])

  const run = async () => {
    const allowed = await confirmation.confirm({
      title: '运行本地协议测试？',
      message: '运行即表示接受 Minecraft EULA。原版 ' + version + ' 探针只连接本机，临时世界会在测试结束后删除。',
      confirmLabel: '接受并运行', cancelLabel: '取消'
    })
    if (!allowed) return
    setError('')
    setRunning(true)
    try { await onRun() }
    finally { setRunning(false) }
  }

  const report = !running ? result?.state?.report : undefined
  return <>
    {confirmation.dialog}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    <p className="muted">免账户核对握手、区块和移动。使用临时原版世界，仅测试协议。</p>
    <button className="secondary-button" type="button" disabled={running || disabled || !coreReady || !result?.enabled} onClick={() => void run()}>运行本地协议测试</button>
    {running ? <p role="status">正在运行协议测试</p> : result?.state ? <p role="status">{result.state.message}</p> : null}
    {report ? <div className="command-step">
      <p>{report.version} · {report.configuration === true ? '登录、配置与游戏状态' : '登录与游戏状态'} · 通过 · {report.readyMs} ms</p>
      <p>收到区块 ({report.chunk.x}, {report.chunk.z}) · {report.chunk.bytes} B</p>
      <p>移动 x {report.before[0].toFixed(2)} → {report.after[0].toFixed(2)}</p>
      <p>服务端在线人数 {report.roster.join(' → ')}</p>
      {report.observation ? <details>
        <summary>本轮在场观察</summary>
        <ServerObservationDetails value={report.observation} historical/>
      </details> : null}
    </div> : null}
  </>
}
