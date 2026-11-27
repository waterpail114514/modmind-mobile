import { useState } from 'react'
import type { MobileServerObservation } from '../shared/gameServer'
import { rpc } from './bridge'

const difficulty = { peaceful: '和平', easy: '简单', normal: '普通', hard: '困难' }

export function ServerObservationDetails({ value, historical }: { value: MobileServerObservation; historical: boolean }) {
  return <>
    <p className="muted">{historical ? '已结束的会话 · 观察于' : '观察于'} {new Date(value.observedAt).toLocaleTimeString()}</p>
    <p>主世界 · {difficulty[value.world.difficulty]} · 游戏时间 {value.world.gameTimeTicks} tick</p>
    <p>在线玩家 {value.players.online}/{value.players.max}{value.players.names.length ? ' · ' + value.players.names.join('、') : ''}</p>
    <p>{value.entities.center === 'protocol-player' ? '探针' : '控制台执行点'}周围 {value.entities.radiusBlocks} 格 · 已加载{value.entities.type ?? '非玩家实体'} {value.entities.count}{value.entities.capped ? '+' : ''}</p>
    <details>
      <summary>本次观察日志</summary>
      <pre>{Object.values(value.evidence).map(line => '#' + line.seq + ' ' + line.text).join('\n')}</pre>
    </details>
  </>
}

export default function GameServerObservation({ projectId, sessionId, running, disabled, previous }: {
  projectId: string
  sessionId: string
  running: boolean
  disabled: boolean
  previous?: MobileServerObservation
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [observed, setObserved] = useState<MobileServerObservation>()
  const value = observed?.sessionId === sessionId && (!previous || observed.observedAt >= previous.observedAt) ? observed : previous
  const observe = async () => {
    setPending(true)
    setError('')
    try { setObserved(await rpc<MobileServerObservation>('query', { projectId, operation: 'server_observe', sessionId })) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setPending(false) }
  }
  return <>
    {running ? <button className="secondary-button" disabled={disabled || pending} onClick={() => void observe()}>
      {pending ? '正在读取世界' : '读取当前世界'}
    </button> : null}
    {error ? <p className="inline-error" role="alert">{error}</p> : null}
    {value ? <ServerObservationDetails value={value} historical={!running}/> : null}
  </>
}
