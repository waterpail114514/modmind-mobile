import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, Laptop, LoaderCircle, Smartphone } from 'lucide-react'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { native } from './bridge'
import Sheet from './Sheet'
import LinkBundlePanel from './LinkBundlePanel'
import { connectCloudAccount, watchCloudAccount, entity, errorMessage, idOf, link, LinkError, linkRequest, record, rows, string, type LinkRecord, type LinkStatus } from './linkClient'
import { confirmIncomingDesktopPairings, connectionFor, ensureDevicePairing, readPairingPage } from './linkCatalog'
import type { Project } from './types'

const purposeName: Record<string, string> = { workbench: '远程工作台', handoff: '工程交接' }
const pairState: Record<string, string> = { pending: '待确认', confirmed: '已配对', expired: '已到期', revoked: '已解除' }

export default function LinkPanel({ close, project, onImport, onReceive }: {
  close(): void; project: Project | null; onImport(): void; onReceive(preview: LinkRecord): void
}) {
  const confirm = useConfirmDialog()
  const [status, setStatus] = useState<LinkStatus>()
  const [policy, setPolicy] = useState<LinkRecord>()
  const [account, setAccount] = useState<LinkRecord>()
  const [devices, setDevices] = useState<LinkRecord[]>([])
  const [pairs, setPairs] = useState<LinkRecord[]>([])
  const [pairCursor, setPairCursor] = useState('')
  const [screen, setScreen] = useState<'devices' | 'bundle'>('devices')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copiedCode, setCopiedCode] = useState('')
  const deviceId = status?.deviceId
  const enrollment = status?.enrollment

  const refreshStatus = useCallback(async () => {
    const next = await link<LinkStatus>('status'); setStatus(next)
    if (next.loginError) setError(next.loginError)
  }, [])
  useEffect(() => watchCloudAccount(() => { void refreshStatus() }), [refreshStatus])

  const loadPairs = useCallback(async (cursor = '', peers: LinkRecord[] = [], me = '') => {
    const result = await readPairingPage(cursor, 20)
    setPairs(me ? await confirmIncomingDesktopPairings(result.pairings, peers, me) : result.pairings)
    setPairCursor(result.nextCursor)
  }, [])

  const readDevices = useCallback(async () => {
    const [profile, listed] = await Promise.all([linkRequest('/account'), linkRequest('/devices')])
    setAccount(entity(profile, 'account'))
    const peers = rows(listed, 'devices')
    setDevices(peers)
    await loadPairs('', peers, deviceId)
  }, [loadPairs, deviceId])

  useEffect(() => {
    let current = true
    void Promise.all([link<LinkStatus>('status'), linkRequest('/policy')]).then(([connection, options]) => {
      if (current) { setStatus(connection); setPolicy(options) }
    }).catch(reason => { if (current) setError(errorMessage(reason)) })
    return () => { current = false }
  }, [])

  useEffect(() => {
    setAccount(undefined); setDevices([]); setPairs([]); setPairCursor(''); setScreen('devices')
    if (deviceId) void readDevices().catch(async reason => {
      setError(errorMessage(reason)); await refreshStatus()
    })
  }, [deviceId, readDevices, refreshStatus])

  useEffect(() => {
    if (!enrollment) return
    let alive = true, running = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const update = async () => {
      if (!alive || running || document.hidden) return
      running = true
      let delay = Math.max(5, enrollment.intervalSeconds) * 1000
      let again = true
      try {
        const next = await link<LinkStatus>('exchange')
        if (!alive) return
        if (!next.enrollment) { setStatus(next); setError(''); again = false }
      } catch (reason) {
        if (!alive) return
        setError(errorMessage(reason))
        if (reason instanceof LinkError) delay = Math.max(delay, reason.retryAfter * 1000)
      } finally {
        running = false
        if (alive && again && !document.hidden) timer = setTimeout(() => void update(), delay)
      }
    }
    const visibility = () => {
      if (timer) clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(() => void update(), Math.max(5, enrollment.intervalSeconds) * 1000)
    }
    document.addEventListener('visibilitychange', visibility)
    visibility()
    return () => { alive = false; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [enrollment])

  const run = async (task: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError('')
    try { await task() }
    catch (reason) {
      setError(errorMessage(reason))
      if (reason instanceof LinkError && ['DEVICE_REVOKED','TOKEN_INVALID'].includes(reason.code)) await refreshStatus()
    } finally { setBusy(false) }
  }
  const refresh = () => run(async () => {
    setPolicy(await linkRequest('/policy'))
    if (deviceId) await readDevices()
    else await refreshStatus()
  })
  const openVerification = async (uri: string) => {
    const target = new URL(uri)
    if (target.origin !== 'https://ether-studio.top' || target.username || target.password || target.pathname !== '/auth/link') throw new Error('设备确认地址无效')
    await native('openUrl', { url: target.href })
  }
  const begin = () => run(async () => {
    setStatus(await connectCloudAccount())
  })
  const pairWith = (target: string, purpose: 'workbench' | 'handoff') => run(async () => {
    if (!deviceId) return
    await ensureDevicePairing(deviceId, target, purpose, purpose === 'workbench')
    await loadPairs('', devices, deviceId)
  })
  const forget = () => run(async () => {
    if (!await confirm.confirm({ title: '解除本机的联动登录？', message: '需要在官网重新授权后才能继续使用联动。', confirmLabel: '解除连接', tone: 'danger' })) return
    await link('forget'); await refreshStatus()
  })
  const nameOf = (id: unknown) => devices.find(item => idOf(item, 'device') === id)?.name
  const paired = (peer: string, purpose: 'workbench' | 'handoff') => connectionFor(pairs, deviceId ?? '', peer, purpose)?.status === 'confirmed'
  const back = () => {
    if (screen === 'devices') return false
    setScreen('devices')
    return true
  }
  const available = policy?.enabled === true
  const workbench = record(policy?.workbench).enabled === true
  const storage = record(policy?.storage)
  const title = screen === 'bundle' ? '工程交接包' : '设备联动'

  return <Sheet title={title} close={close} back={back} className="context-sheet">
    <div className="panel-scroll link-panel">
      {screen !== 'devices' ? <button className="text-button" onClick={back}>返回设备</button> : null}
      {screen === 'bundle' ? <LinkBundlePanel project={project} onImport={onImport} onReceive={onReceive} deviceId={deviceId}
        storage={available && storage.enabled === true}/> : null}
      {screen === 'devices' ? <>
        <div className="link-actions">
          <button className="text-button" disabled={busy} onClick={() => void refresh()}>刷新</button>
          <button className="text-button" onClick={() => setScreen('bundle')}>工程交接包</button>
          {deviceId ? <button className="text-button" disabled={busy} onClick={() => void run(() => native('openUrl', { url: 'https://ether-studio.top/auth/link' }))}>官网管理设备</button> : null}
          {deviceId ? <button className="text-button" disabled={busy} onClick={() => void run(async () => setStatus(await connectCloudAccount(true)))}>{status.loginPending ? '继续授权' : '重新授权云服务'}</button> : null}
        </div>
        {deviceId && status?.loginPending ? <div className="link-actions"><span role="status">等待浏览器授权</span><button className="text-button" disabled={busy} onClick={() => void run(async () => { await link('cancelLogin'); await refreshStatus() })}>取消</button></div> : null}
        {!status && !error ? <p className="loading-row"><LoaderCircle className="spin" size={16}/>正在读取</p> : null}
        {policy && !available ? <p className="muted">联动服务当前暂停</p> : null}
        {status && available && !deviceId && !enrollment ? <div className="link-actions">
          <button className="primary-button" disabled={busy} onClick={() => void begin()}>{status.loginPending ? '继续授权' : '开启云服务'}</button>
          {status.loginPending ? <><span role="status">等待浏览器授权</span><button className="text-button" disabled={busy} onClick={() => void run(async () => { await link('cancelLogin'); await refreshStatus() })}>取消</button></> : null}
        </div> : null}
        {enrollment && !deviceId ? <section className="link-enrollment-card" aria-label="连接这台手机">
          <div className="link-enrollment-code">
            <span>手机授权码</span>
            <strong className="link-code">{enrollment.userCode}</strong>
            <button className="text-button" aria-label="复制授权码" disabled={busy} onClick={() => void run(async () => {
              await link('copyEnrollmentCode'); setCopiedCode(enrollment.userCode)
            })}>复制</button>
          </div>
          <ol className="link-enrollment-steps">
            <li>复制手机授权码，打开官网。</li>
            <li>用和电脑相同的账号登录，粘贴授权码并确认。</li>
            <li>返回 ModMind，等待自动完成登记。</li>
          </ol>
          <p className="muted" role="status">{copiedCode === enrollment.userCode ? '已复制，等待官网确认' : '等待官网确认'}</p>
          <div className="link-actions">
            <button className="primary-button" disabled={busy} onClick={() => void run(() => openVerification(enrollment.verificationUri))}>打开官网</button>
            <button className="text-button" disabled={busy} onClick={() => void run(async () => setStatus(await link<LinkStatus>('discardEnrollment')))}>取消登记</button>
          </div>
        </section> : null}
        <details className="link-desktop-guide">
          <summary><span className="link-guide-icon"><Laptop size={19}/></span><span className="link-guide-copy">
            <strong>电脑怎么连接？</strong><small>同一账号 · 允许远程连接</small>
          </span><ChevronDown size={17}/></summary>
          <ol className="link-enrollment-steps">
            <li>在电脑上点 ModMind 右上角的账号入口，开启「允许同账号设备远程连接」。</li>
            <li>若出现「连接云服务」，打开浏览器，用和手机相同的账号确认授权。</li>
            <li>保持电脑在线。回到手机，从项目侧栏点「＋」，在「创建位置」选电脑名称。</li>
          </ol>
        </details>
        {deviceId ? <>
          {string(account?.username) ? <p className="muted">已连接 {string(account?.username)}</p> : null}
          {devices.filter(item => !item.revoked && !item.revokedAt && idOf(item, 'device') !== deviceId).map(item => {
            const id = idOf(item, 'device'), desktop = item.platform === 'desktop' || item.platform === 'cli'
            if (!id) return null
            return <section className="link-device" key={id}>
              <div className="file-row"><span className="link-device-name">{desktop ? <Laptop size={18}/> : <Smartphone size={18}/>} {string(item.name) || '设备'}</span><small>{item.online ? '在线' : '离线'}</small></div>
              <div className="link-actions">
                {desktop && workbench && !paired(id, 'workbench') ?
                  <button className="text-button" disabled={busy} onClick={() => void pairWith(id, 'workbench')}>连接电脑</button> : null}
                {!desktop && !paired(id, 'handoff') ? <button className="text-button" disabled={busy || !available} onClick={() => void pairWith(id, 'handoff')}>连接工程传输</button> : null}
              </div>
            </section>
          })}
          {!devices.some(item => idOf(item, 'device') !== deviceId && !item.revoked && !item.revokedAt) ? <p className="muted">同一账号还没有其他设备</p> : null}
          <details><summary>管理设备连接</summary>{pairs.filter(item => item.status === 'pending' || item.status === 'confirmed').map(item => {
            const id = idOf(item, 'pairing'), incoming = item.targetDeviceId === deviceId
            const desktop = devices.some(device => idOf(device, 'device') === item.sourceDeviceId && device.platform === 'desktop')
            if (!id) return null
            return <section className="link-job" key={id}>
              <p>{purposeName[string(item.purpose)] || '配对'} · {string(nameOf(incoming ? item.sourceDeviceId : item.targetDeviceId)) || '对端设备'} · {pairState[string(item.status)]}</p>
              <div className="link-actions">
                {item.status === 'pending' && incoming && !desktop ? <button className="secondary-button" disabled={busy || !available} onClick={() => void run(async () => { await link('confirmPair', { id }); await loadPairs() })}>确认连接</button> : null}
                <button className="text-button" disabled={busy} onClick={() => void run(async () => {
                  if (!await confirm.confirm({ title: '解除这项配对？', message: '相关联动会话会失去授权。', confirmLabel: '解除配对', tone: 'danger' })) return
                  await linkRequest('/pairings/' + encodeURIComponent(id), 'DELETE'); await loadPairs()
                })}>解除配对</button>
              </div>
            </section>
          })}
          {pairCursor ? <button className="text-button" onClick={() => void run(() => loadPairs(pairCursor, devices, deviceId))}>下一页连接</button> : null}</details>
          <button className="text-button" disabled={busy} onClick={() => void forget()}>解除本机连接</button>
        </> : null}
      </> : null}
      {error ? <p className="inline-error" role="alert">{error}</p> : null}
    </div>
    {confirm.dialog}
  </Sheet>
}
