import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CalendarDays, Cloud, CloudDownload, Clock3, Minus, Plus, ReceiptText, RefreshCw, Shield, Wallet } from 'lucide-react'
import { native } from './bridge'
import Sheet from './Sheet'
import { connectCloudAccount, watchCloudAccount, entity, idOf, link, LinkError, linkRequest, linkState, record, rows, string, type LinkRecord, type LinkStatus } from './linkClient'
import './linkStorage.css'

const site = 'https://ether-studio.top'
const units = (value: unknown): number | undefined => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return undefined
  const n = Number(value)
  return Number.isSafeInteger(n) && n >= 0 ? n : undefined
}
const credits = (cents: number) => '◈' + (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const bytes = (value: unknown) => {
  const n = units(value)
  if (n === undefined) return '—'
  const [scale, unit] = n >= 1024 ** 3 ? [1024 ** 3, 'GiB'] : n >= 1024 ** 2 ? [1024 ** 2, 'MiB'] : n >= 1024 ? [1024, 'KiB'] : [1, 'B']
  return (n / Number(scale)).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ' + unit
}
const date = (value: unknown) => {
  const time = Date.parse(string(value))
  return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN', { hour12: false }) : ''
}
const shortDate = (value: unknown) => {
  const time = Date.parse(string(value))
  return Number.isFinite(time) ? new Date(time).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) : ''
}
const spaceName = (kind: unknown) => kind === 'backup' ? '托管备份' : '私有空间'
const orderLabels: Record<string, string> = { pending: '待确认', quoted: '待确认', paid: '已支付', confirmed: '已支付', expired: '已到期', cancelled: '已取消' }
const priceFields = [
  { key: 'basePeriods', label: '基础期', unit: '14 天', max: 2 },
  { key: 'storageSteps', label: '扩容', unit: '200 MiB', max: 5 },
  { key: 'downloadSteps', label: '补充下载额度', unit: '1 GiB', max: 10 },
] as const
const defaultSteps = { basePeriods: 1, storageSteps: 0, downloadSteps: 0 }
const orderState = (order: LinkRecord) => {
  const state = linkState(order)
  return ['pending', 'quoted'].includes(state) && Date.parse(string(order.quoteExpiresAt)) <= Date.now() ? 'expired' : state
}
const orderCost = (order: LinkRecord) => units(order.totalCents ?? order.priceCents)
const fromResult = <T,>(result: PromiseSettledResult<T>) => result.status === 'fulfilled' ? result.value : undefined

async function readPrices() {
  // The server returns wallet amounts in hundredths of a displayed credit.
  const price = entity(await linkRequest('/storage/prices'), 'prices')
  const basePeriods = units(price.baseCents ?? price.basePriceCents ?? price.basePeriodCents)
  const storageSteps = units(price.storageCents ?? price.storageStepCents)
  const downloadSteps = units(price.trafficCents ?? price.downloadStepCents)
  if (basePeriods === undefined || storageSteps === undefined || downloadSteps === undefined) throw new Error('云空间报价暂不可用，请重试')
  return { basePeriods, storageSteps, downloadSteps }
}

type PriceLoad = { state: 'loading' | 'error' } | { state: 'ready'; prices: Awaited<ReturnType<typeof readPrices>> }

function orderUrl(order: LinkRecord) {
  const path = string(order.confirmPath)
  if (!path) throw new Error('报价缺少确认链接，请重新获取')
  const target = new URL(path, site)
  if (target.origin !== site || target.username || target.password ||
    !(target.pathname === '/auth/storage' || target.pathname.startsWith('/auth/storage/'))) throw new Error('官网确认链接无效')
  return target.href
}

export default function LinkStorage({ onConnect }: { onConnect(): void }) {
  const [status, setStatus] = useState<LinkStatus>()
  const [policy, setPolicy] = useState<LinkRecord>()
  const [balance, setBalance] = useState<number>()
  const [spaces, setSpaces] = useState<LinkRecord[]>()
  const [priceLoad, setPriceLoad] = useState<PriceLoad>({ state: 'loading' })
  const [priceRequest, setPriceRequest] = useState(0)
  const [order, setOrder] = useState<LinkRecord>()
  const [history, setHistory] = useState<LinkRecord[]>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [kind, setKind] = useState('private')
  const [steps, setSteps] = useState(defaultSteps)
  const [stage, setStage] = useState<'overview' | 'specs' | 'checkout'>('overview')
  const [refreshing, setRefreshing] = useState(true)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [actionError, setActionError] = useState('')
  const [quoteExpired, setQuoteExpired] = useState(false)
  const refreshingRef = useRef(false)
  const actionRef = useRef(false)
  const accountRef = useRef<string>()
  const purchase = useRef(0)
  const storage = record(policy?.storage)
  const available = policy?.enabled === true && storage.enabled === true
  const canOrder = available && storage.ordersEnabled === true
  const selectingSpecs = stage === 'specs' && canOrder && !!status?.deviceId && !status.pendingOrder
  const prices = priceLoad.state === 'ready' ? priceLoad.prices : undefined
  const chosenSpace = spaces?.find(space => space.kind === kind)
  const now = Date.now()
  const basePeriodRequired = spaces !== undefined && (!chosenSpace ||
    Date.parse(string(chosenSpace.retrieveUntil)) <= now ||
    (Number(steps.storageSteps) > 0 && Date.parse(string(chosenSpace.expiresAt)) <= now))
  const minimum = { basePeriods: basePeriodRequired ? 1 : 0, storageSteps: 0, downloadSteps: 0 }
  const needsBasePeriod = Number(steps.basePeriods) < minimum.basePeriods
  const state = order ? orderState(order) : ''
  const pending = ['pending', 'quoted'].includes(state) && !quoteExpired
  const cost = order && orderCost(order)
  const insufficient = pending && cost !== undefined && balance !== undefined && balance < cost

  const readHistory = async () => {
    setHistoryError(false)
    try { setHistory(rows(await linkRequest('/storage/orders?limit=12'), 'orders').slice(0, 12)) }
    catch { setHistoryError(true) }
  }

  const refresh = async () => {
    if (refreshingRef.current || actionRef.current) return
    refreshingRef.current = true
    setRefreshing(true)
    setLoadError('')
    try {
      const [connection, options] = await Promise.all([link<LinkStatus>('status'), linkRequest('/policy')])
      setStatus(connection)
      setPolicy(options)
      const account = connection.deviceId ? connection.accountId || connection.deviceId : undefined
      if (accountRef.current !== account) {
        accountRef.current = account
        purchase.current++
        setStage('overview'); setBalance(undefined); setSpaces(undefined); setOrder(undefined); setHistory(undefined)
      }
      const capabilities = record(options.storage)
      if (!account || options.enabled !== true || capabilities.enabled !== true) return
      const [profile, usage, latest] = await Promise.allSettled([
        linkRequest('/account'),
        linkRequest('/storage/spaces'),
        stage === 'checkout' && order ? linkRequest('/storage/orders/' + encodeURIComponent(idOf(order, 'order'))) : undefined,
      ])
      const accountData = fromResult(profile), spaceData = fromResult(usage), last = fromResult(latest)
      setBalance(units(entity(accountData, 'account').balanceCents))
      if (spaceData) setSpaces(rows(spaceData, 'spaces'))
      if (last) {
        const updated = entity(last, 'order')
        setOrder(updated)
        if (['paid', 'confirmed'].includes(linkState(updated))) setStage(current => current === 'checkout' ? 'overview' : current)
      }
      const failure = [profile, usage, latest].find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
    } catch (reason) {
      setLoadError('部分云空间信息未能刷新，请重试。')
      if (reason instanceof LinkError && ['DEVICE_REVOKED', 'TOKEN_INVALID', 'WEB_LOGIN_REQUIRED', 'DEVICE_UNLINKED'].includes(reason.code)) {
        setStatus(await link<LinkStatus>('status').catch(() => undefined))
      }
    } finally {
      refreshingRef.current = false
      setRefreshing(false)
    }
  }

  useEffect(() => { void refresh() }, [])
  useEffect(() => {
    if (!selectingSpecs) return
    let active = true
    void readPrices().then(
      prices => { if (active) setPriceLoad({ state: 'ready', prices }) },
      () => { if (active) setPriceLoad({ state: 'error' }) },
    )
    return () => { active = false }
  }, [selectingSpecs, status?.deviceId, priceRequest])
  useEffect(() => {
    const onReturn = () => {
      if (document.hidden || actionRef.current) return
      if (selectingSpecs) {
        setPriceLoad({ state: 'loading' })
        setPriceRequest(current => current + 1)
      }
      void refresh()
      if (historyOpen) void readHistory()
    }
    return watchCloudAccount(onReturn)
  }, [historyOpen, stage, order, selectingSpecs])
  useEffect(() => {
    setQuoteExpired(false)
    if (!order || !['pending', 'quoted'].includes(linkState(order))) return
    const end = Date.parse(string(order.quoteExpiresAt))
    if (Number.isFinite(end)) {
      const timer = setTimeout(() => setQuoteExpired(true), Math.min(2_147_483_647, Math.max(0, end - Date.now())))
      return () => clearTimeout(timer)
    }
  }, [order])

  const run = async (task: () => Promise<void>) => {
    if (actionRef.current) return
    actionRef.current = true
    setBusy(true)
    setActionError('')
    try { await task() }
    catch (reason) { setActionError(reason instanceof Error ? reason.message : '操作未完成，请重试') }
    finally { actionRef.current = false; setBusy(false) }
  }
  const openSite = (path: string) => run(async () => { await native('openUrl', { url: site + path }) })
  const quote = (retry: boolean) => run(async () => {
    const attempt = purchase.current
    try {
      const result = retry ? await link('retryOrder') : await linkRequest('/storage/orders', 'POST', { kind, ...steps })
      const next = entity(result, 'order')
      if (orderCost(next) === undefined || !idOf(next, 'order') || !date(next.quoteExpiresAt)) throw new Error('报价信息不完整，请刷新后重试')
      setOrder(next)
      if (purchase.current === attempt) setStage('checkout')
      if (historyOpen) void readHistory()
    } finally { await link<LinkStatus>('status').then(setStatus).catch(() => undefined) }
  })
  const openOrder = () => run(async () => {
    if (!order || !['pending', 'quoted'].includes(orderState(order))) throw new Error('报价已到期，请重新获取')
    await native('openUrl', { url: orderUrl(order) })
  })
  const edit = (type: string) => {
    setKind(type)
    setSteps(defaultSteps)
    revise()
  }
  const closePurchase = () => {
    purchase.current++
    setStage('overview')
    setActionError('')
  }
  const revise = () => {
    setActionError('')
    setPriceLoad({ state: 'loading' })
    setStage('specs')
  }
  const resumeOrder = (item: LinkRecord) => run(async () => {
    const result = await linkRequest('/storage/orders/' + encodeURIComponent(idOf(item, 'order')))
    const latest = entity(result, 'order')
    setOrder(latest)
    if (!['pending', 'quoted'].includes(orderState(latest))) {
      void readHistory()
      return
    }
    setKind(string(latest.kind) || 'private')
    setSteps(defaultSteps)
    setStage('checkout')
  })
  const historyRows = order ? [order, ...(history ?? []).filter(item => idOf(item, 'order') !== idOf(order, 'order'))].slice(0, 12) : history ?? []
  const activeSpace = spaces?.some(item => !['expired', 'deleted'].includes(linkState(item)))
  const showPurchase = canOrder && spaces

  return <div className="cloud-storage">
    <div className="cloud-load" aria-live="polite">{refreshing && !status ? '正在读取云空间' : loadError}</div>
    {status && !status.deviceId ? <section className="cloud-empty">
      <Cloud size={23} aria-hidden="true"/><p>连接 ModMind 账号后即可管理云空间。</p>
      <button className="primary-button" disabled={busy} onClick={()=>void run(async()=>{setStatus(await connectCloudAccount())})}>{status?.loginPending?'继续授权':'开启云服务'}</button>
    </section> : null}
    {status?.deviceId && policy && !available ? <p className="muted">云空间服务当前暂停。</p> : null}
    {status?.deviceId && available ? <>
      {spaces?.map((space, index) => {
        const usage = record(space.usage)
        const capacity = units(space.storageLimitBytes ?? usage.storageLimitBytes)
        const remaining = units(space.storageRemainingBytes ?? usage.storageRemainingBytes)
        const used = units(space.storageUsedBytes ?? space.usedBytes ?? space.confirmedBytes ?? usage.usedBytes) ??
          (capacity !== undefined && remaining !== undefined ? Math.max(0, capacity - remaining - (units(space.reservedBytes ?? usage.reservedBytes) ?? 0)) : undefined)
        const downloads = space.downloadRemainingBytes ?? space.remainingDownloadBytes ?? usage.remainingDownloadBytes
        const expires = date(space.expiresAt), retrieve = date(space.retrieveUntil)
        const SpaceIcon = space.kind === 'backup' ? Shield : Cloud
        return <section className="cloud-space" key={idOf(space, 'space') || index}>
          <h3><span className="cloud-space-icon"><SpaceIcon size={19} aria-hidden="true"/></span>{spaceName(space.kind)}</h3>
          <div className="cloud-capacity"><strong>{bytes(used)}</strong>{capacity !== undefined ? <span> / {bytes(capacity)}</span> : null}</div>
          {used !== undefined && capacity ? <progress aria-label="已用容量" value={Math.min(used, capacity)} max={capacity}/> : <span className="cloud-capacity-label">已用容量</span>}
          <dl className="cloud-metrics">
            <div><dt><CloudDownload size={15} aria-hidden="true"/>剩余下载额度</dt><dd>{bytes(downloads)}</dd></div>
            {expires ? <div><dt><CalendarDays size={15} aria-hidden="true"/>写入截止</dt><dd><time dateTime={string(space.expiresAt)} title={expires}>{shortDate(space.expiresAt)}</time></dd></div> : null}
          </dl>
          {retrieve ? <div className="cloud-space-footer"><span>到期后可取回至 <time dateTime={string(space.retrieveUntil)} title={retrieve}>{shortDate(space.retrieveUntil)}</time></span></div> : null}
        </section>
      })}
      {spaces?.length === 0 ? <div className="cloud-empty cloud-space"><span className="cloud-space-icon"><Cloud size={23} aria-hidden="true"/></span><h3>还没有开通云空间</h3></div> : null}
      {showPurchase ? <button className="primary-button cloud-main-action" disabled={busy} onClick={() => edit(string(spaces[0]?.kind) || 'private')}>{activeSpace ? '续期与扩容' : '开通空间'}</button> : null}
      {canOrder && stage === 'specs' ? <Sheet key="specs" title="选择空间规格" close={closePurchase} className="cloud-purchase-sheet">
        <div className="panel-scroll cloud-purchase-content">
          {status.pendingOrder ? <div className="cloud-actions"><button className="primary-button" disabled={busy || refreshing} onClick={() => void quote(true)}>{busy ? '正在找回报价' : '找回上次报价'}</button></div> :
            <form aria-label="云空间规格" onSubmit={event => { event.preventDefault(); if (prices && !needsBasePeriod) void quote(false) }}>
            <fieldset className="cloud-kind" aria-label="空间类型"><div>{(['private', 'backup'] as const).map(type => <button key={type} type="button" aria-pressed={kind === type} disabled={busy} onClick={() => setKind(type)}>{spaceName(type)}</button>)}</div></fieldset>
            {priceFields.map(({ key, label, unit, max }) => <div className="cloud-price-row" key={key}>
              <label htmlFor={'cloud-' + key}><strong>{label}</strong><span>{unit}{prices ? ' / ' + credits(prices[key]) : ''}{key === 'basePeriods' && needsBasePeriod ? ' · 至少 1 份' : ''}</span></label>
              <div className="cloud-stepper">
                <button type="button" aria-label={'减少' + label} disabled={busy || Number(steps[key]) <= minimum[key]} onClick={() => setSteps(current => ({ ...current, [key]: Math.min(max, Math.max(minimum[key], Math.ceil(Number(current[key])) - 1)) }))}><Minus size={16}/></button>
                <input id={'cloud-' + key} type="number" inputMode="numeric" min={minimum[key]} max={max} step={1} required value={steps[key]}
                  disabled={busy} onChange={event => setSteps({ ...steps, [key]: event.target.value === '' ? '' : Number(event.target.value) })}/>
                <button type="button" aria-label={'增加' + label} disabled={busy || Number(steps[key]) >= max} onClick={() => setSteps(current => ({ ...current, [key]: Math.min(max, Math.max(minimum[key], Math.floor(Number(current[key])) + 1)) }))}><Plus size={16}/></button>
              </div>
            </div>)}
            <div className="cloud-actions">
              {priceLoad.state === 'error' ? <button className="primary-button" type="button" onClick={() => {
                setPriceLoad({ state: 'loading' })
                setPriceRequest(current => current + 1)
              }}>重新读取单价</button> : <button className="primary-button" disabled={busy || refreshing || !prices || needsBasePeriod || !Object.values(steps).some(step => Number(step) > 0)}>
                {busy ? '正在获取报价' : prices ? '确认规格' : '正在读取单价'}
              </button>}
            </div>
          </form>}
        {actionError ? <p className="inline-error" role="alert">{actionError}</p> : null}
      </div></Sheet> : null}
      {canOrder && stage === 'checkout' && order ? <Sheet key="checkout" title="确认扣费" close={closePurchase} back={() => { revise(); return true }} className="cloud-purchase-sheet">
        <section className="panel-scroll cloud-purchase-content cloud-quote" aria-label="当前报价">
          <div className="cloud-quote-heading"><ReceiptText size={18} aria-hidden="true"/><h3>{spaceName(order.kind)}报价</h3></div>
          <div className="cloud-quote-total" aria-live="polite">{cost !== undefined ? <><strong>扣除 {credits(cost)}</strong><span>站内额度</span></> : <strong>报价金额暂不可用</strong>}</div>
          <dl className="cloud-metrics">
            <div><dt>空间容量</dt><dd>{bytes(order.storageLimitBytes)}</dd></div>
            <div><dt>下载额度</dt><dd>{bytes(order.downloadLimitBytes)}</dd></div>
          </dl>
          <div className="cloud-quote-expiry"><Clock3 size={14} aria-hidden="true"/><span>报价有效至</span><time dateTime={string(order.quoteExpiresAt)}>{date(order.quoteExpiresAt)}</time></div>
          <p className="cloud-checkout-balance">站内余额 <strong>{balance === undefined ? '—' : credits(balance)}</strong></p>
          {insufficient ? <p className="inline-error" role="status">站内额度不足，充值后再确认。</p> : null}
          {!pending ? <p className="cloud-status" role="status">{state === 'cancelled' ? '报价已取消，请重新选择规格。' : '报价已到期，请重新选择规格。'}</p> : null}
          <div className="cloud-actions">
            {pending ? (insufficient ? <button className="primary-button" disabled={busy} onClick={() => void openSite('/redeem')}>充值额度 <ArrowUpRight size={15} aria-hidden="true"/></button> :
              <button className="primary-button" disabled={busy || cost === undefined || !order.confirmPath} onClick={() => void openOrder()}>到官网确认</button>) : null}
            <button className={pending ? 'text-button' : 'primary-button'} disabled={busy} onClick={revise}>{pending ? '修改规格' : '重新选择规格'}</button>
          </div>
          {actionError ? <p className="inline-error" role="alert">{actionError}</p> : null}
      </section></Sheet> : null}
      {stage === 'overview' && actionError ? <p className="inline-error" role="alert">{actionError}</p> : null}
      <section className="cloud-wallet" aria-label="站内余额" aria-busy={refreshing}>
        <span className="cloud-wallet-icon"><Wallet size={17} aria-hidden="true"/></span>
        <div className="cloud-wallet-balance"><span>站内余额</span><strong>{balance === undefined ? '—' : credits(balance)}</strong></div>
        <button className="text-button cloud-recharge" disabled={busy} onClick={() => void openSite('/redeem')}>充值额度 <ArrowUpRight size={14} aria-hidden="true"/></button>
      </section>
      <details className="cloud-history" onToggle={event => {
        const open = event.currentTarget.open
        setHistoryOpen(open)
        if (open && !history) void readHistory()
      }}>
        <summary><ReceiptText size={18} aria-hidden="true"/>购买记录</summary>
        {historyRows.map(item => {
          const itemCost = orderCost(item), itemState = orderState(item)
          const id = idOf(item, 'order')
          if (!id) return null
          return <div className="cloud-history-row" key={id}>
            <div><strong>{spaceName(item.kind)}</strong><span>{date(item.paidAt ?? item.createdAt) || bytes(item.storageLimitBytes)}</span></div>
            <div><strong>{itemCost === undefined ? '—' : credits(itemCost)}</strong>{['pending', 'quoted'].includes(itemState) && canOrder ? <button className="text-button cloud-history-order" disabled={busy || refreshing} onClick={() => void resumeOrder(item)}>查看报价</button> : <span>{orderLabels[itemState] ?? '待查询'}</span>}</div>
          </div>
        })}
        {historyError ? <button className="text-button" onClick={() => void readHistory()}>重新读取记录</button> :
          !history ? <p className="muted" role="status">正在读取记录</p> : historyRows.length === 0 ? <p className="muted">暂无购买记录</p> : null}
      </details>
    </> : null}
    <div className="cloud-utilities">
      <button className="text-button" aria-label="刷新云空间" disabled={refreshing || busy} onClick={() => {
        void refresh()
        if (historyOpen) void readHistory()
      }}><RefreshCw size={14} aria-hidden="true"/>刷新</button>
      {available && status?.deviceId && spaces?.length ? <button className="text-button" disabled={busy} onClick={() => void openSite('/auth/storage')}>官网管理 <ArrowUpRight size={14} aria-hidden="true"/></button> : null}
    </div>
  </div>
}
