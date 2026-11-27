import { useEffect, useRef, useState } from 'react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { errorMessage, idOf, link, linkRequest, linkState, rows, string, type LinkRecord } from './linkClient'
import type { Artifact } from './types'

type Props = {
  artifact?: Artifact
  onReceive(preview: LinkRecord): void
}
const makeRecoveryKey = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const completeVersion = (value: unknown) => ['ready', 'complete', 'available', 'uploaded', 'verified'].includes(string(value))

export default function LinkExchangePanel({ artifact, onReceive }: Props) {
  const confirm = useConfirmDialog()
  const [versions, setVersions] = useState<LinkRecord[]>([])
  const [cursors, setCursors] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<'backup' | 'private'>('private')
  const [recoveryKey, setRecoveryKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [label, setLabel] = useState('')
  const [retentionDays, setRetentionDays] = useState(14)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const busyRef = useRef(false)
  const fetchPage = (kind: string, cursor = '') => linkRequest('/storage/versions?kind=' + kind +
    '&limit=20' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))
  const applyPage = (kind: string, value: LinkRecord) => {
    setVersions(rows(value, 'versions'))
    setCursors(previous => ({ ...previous, [kind]: string(value.nextCursor) }))
  }
  const refresh = async (cursor = '') => applyPage(tab, await fetchPage(tab, cursor))
  useEffect(() => {
    let current = true
    setVersions([])
    setError('')
    void fetchPage(tab).then(value => { if (current) applyPage(tab, value) })
      .catch(reason => { if (current) setError(errorMessage(reason)) })
    return () => { current = false }
  }, [tab])
  const run = async (phase: string, action: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(phase); setError(''); setMessage('')
    try { await action() } catch (reason) { setError(errorMessage(reason)) }
    finally { busyRef.current = false; setBusy('') }
  }
  const version = (id: string) => '/storage/versions/' + encodeURIComponent(id)
  const canSave = recoveryKey.length === 43 && Boolean(label.trim()) && (tab !== 'backup' || retentionDays >= 1 && retentionDays <= 30)

  return <section className="link-job">
    <div className="link-actions">
      <button type="button" className="text-button" aria-pressed={tab === 'private'} disabled={Boolean(busy)} onClick={() => setTab('private')}>私有工程</button>
      <button type="button" className="text-button" aria-pressed={tab === 'backup'} disabled={Boolean(busy)} onClick={() => setTab('backup')}>工程备份</button>
      <button className="text-button" disabled={Boolean(busy)} onClick={() => void run('正在查询', () => refresh())}>刷新版本</button>
      {cursors[tab] ? <button className="text-button" disabled={Boolean(busy)} onClick={() => void run('正在查询', () => refresh(cursors[tab]))}>下一页</button> : null}
    </div>
      <label className="field">恢复密钥<input type={showKey ? 'text' : 'password'} autoComplete="off" value={recoveryKey} maxLength={43} disabled={Boolean(busy)} onChange={event => setRecoveryKey(event.target.value.trim())}/></label>
      <div className="link-actions">
        <button className="text-button" disabled={Boolean(busy)} onClick={() => setShowKey(value => !value)}>{showKey ? '隐藏密钥' : '显示密钥'}</button>
        {artifact ? <button className="text-button" disabled={Boolean(busy)} onClick={() => { setRecoveryKey(makeRecoveryKey()); setShowKey(true) }}>生成恢复密钥</button> : null}
      </div>
      {artifact ? <form onSubmit={event => {
        event.preventDefault()
        if (!canSave) return
        void run('正在加密并保存版本', async () => {
          if (!await confirm.confirm({ title: '保存加密工程版本？', message: '请先保存恢复密钥。换设备取回工程时需要输入同一密钥。', confirmLabel: '已保存密钥' })) return
          await link('saveBundle', { artifactId: artifact.id, kind: tab, recoveryKey, label: label.trim(), retentionDays })
          setMessage('已保存加密工程版本'); await refresh()
        })
      }}>
        <label className="field">版本名称<input value={label} maxLength={100} required disabled={Boolean(busy)} onChange={event => setLabel(event.target.value)}/></label>
        {tab === 'backup' ? <label className="field">保留天数<input type="number" min={1} max={30} value={retentionDays} required disabled={Boolean(busy)} onChange={event => setRetentionDays(Number(event.target.value))}/></label> : null}
        <button type="submit" className="primary-button" disabled={Boolean(busy) || !canSave}>保存加密版本</button>
      </form> : null}
      {versions.map(item => {
        const id = idOf(item, 'version'), expiry = Date.parse(string(item.expiresAt))
        return <div className="link-job" key={id}>
          <p>{string(item.label) || '工程版本'}</p>
          {Number.isFinite(expiry) ? <p className="muted">到期 {new Date(expiry).toLocaleDateString()}</p> : null}
          <div className="link-actions">
            <button className="text-button" disabled={Boolean(busy) || !completeVersion(linkState(item)) || recoveryKey.length !== 43} onClick={() => void run('正在下载并校验版本', async () => onReceive(await link('restoreBundle', { id, recoveryKey })))}>恢复为本机副本</button>
            <button className="text-button" disabled={Boolean(busy)} onClick={() => void run('正在删除版本', async () => {
              if (!await confirm.confirm({ title: '删除这个云端版本？', message: '删除后无法再从此版本恢复。', confirmLabel: '删除版本', tone: 'danger' })) return
              await linkRequest(version(id), 'DELETE'); await refresh()
            })}>删除</button>
          </div>
        </div>
      })}
    {busy || message ? <p role="status" className="muted">{busy || message}</p> : null}
    {error ? <p role="alert" className="inline-error">{error}</p> : null}
    {confirm.dialog}
  </section>
}
