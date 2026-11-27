import { useCallback, useEffect, useRef, useState } from 'react'
import { entity, idOf, link, LinkError, linkRequest, record, rows, string, type LinkRecord, type LinkStatus } from './linkClient'

export type LinkProjectSelection = { device: LinkRecord; project: LinkRecord }
export const jobEndpoint = (id: string) => '/workbench/jobs/' + encodeURIComponent(id)
export const jobIdOf = (value: LinkRecord) => idOf(entity(value, 'job'), 'job')
export const terminalLinkJob = (value: unknown) => ['succeeded','failed','cancelled'].includes(string(value))
export async function readLinkJob(id: string): Promise<LinkRecord> {
  const job = entity(await linkRequest(jobEndpoint(id)), 'job')
  const request = record(job.request)
  return { ...job, status: job.state ?? job.status,
    projectId: job.projectId ?? request.projectId, conversationId: job.conversationId ?? request.conversationId,
    instruction: job.instruction ?? request.instruction }
}

export async function readLinkEvents(id: string, after: number) {
  const page = await linkRequest(jobEndpoint(id) + '/events?limit=20&after=' + after)
  const events = rows(page, 'events').map(item => {
    const payload = record(item.data)
    const kind = item.type ?? item.kind
    return kind && (payload.type ?? payload.kind) === kind ? { ...payload, ...item, data: payload.data } : item
  })
  return { events, hasMore: Boolean(page.hasMore || page.nextCursor) }
}
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
type PairingPurpose = 'workbench' | 'handoff'
const waitingPairing = new Set(['pending', 'requested', 'offered'])

export async function readPairingPage(cursor = '', limit = 50) {
  const reply = await linkRequest('/pairings?limit=' + limit + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))
  const pairings = rows(reply, 'pairings').map(item => {
    const state = string(item.state ?? item.status)
    return { ...item, status: waitingPairing.has(state) ? 'pending' : state } as LinkRecord
  })
  return { pairings, nextCursor: string(reply.nextCursor) }
}

async function readPairings(signal?: AbortSignal) {
  const pairings: LinkRecord[] = [], cursors = new Set<string>()
  let cursor = ''
  for (let page = 0; page < 5; page++) {
    signal?.throwIfAborted()
    const result = await readPairingPage(cursor)
    pairings.push(...result.pairings)
    cursor = result.nextCursor
    if (!cursor) return pairings
    if (cursors.has(cursor)) break
    cursors.add(cursor)
  }
  throw new Error('暂时无法读取设备连接，请稍后重试')
}

export async function confirmIncomingDesktopPairings(pairings: LinkRecord[], devices: LinkRecord[], me: string, signal?: AbortSignal) {
  const desktops = new Set(devices.filter(item => item.platform === 'desktop' && !item.revoked && !item.revokedAt).map(item => idOf(item, 'device')))
  const confirmed = new Set<string>()
  const incoming = pairings.filter(item => item.targetDeviceId === me && item.status === 'pending' &&
    (item.purpose === 'workbench' || item.purpose === 'handoff') && desktops.has(string(item.sourceDeviceId)))
  for (const item of incoming.slice(0, 4)) {
    signal?.throwIfAborted()
    const id = idOf(item, 'pairing')
    if (!id) continue
    try { await link('confirmPair', { id }); confirmed.add(id) }
    catch { /* The next refresh can retry or remove an expired invitation. */ }
  }
  signal?.throwIfAborted()
  return confirmed.size ? pairings.map(item => confirmed.has(idOf(item, 'pairing')) ? { ...item, status: 'confirmed' } : item) : pairings
}

export async function ensureDevicePairing(me: string, target: string, purpose: PairingPurpose, waitForPeer = true) {
  const current = async () => connectionFor(await readPairings(), me, target, purpose)
  let pair = await current()
  if (!pair) {
    try { await link('pair', { id: target, purpose, key: crypto.randomUUID() }) }
    catch (error) {
      pair = await current()
      if (!pair) {
        if (error instanceof LinkError && /已有待确认或有效的配对/.test(error.message)) {
          throw new Error('暂时无法建立连接，请稍后重试')
        }
        throw error
      }
    }
    pair ??= await current()
  }
  for (let attempt = 0; attempt <= 5; attempt++) {
    if (pair?.status === 'confirmed') return
    if (pair?.status === 'pending' && pair.targetDeviceId === me) {
      await link('confirmPair', { id: idOf(pair, 'pairing') })
      return
    }
    if (!waitForPeer) return
    if (attempt < 5) { await delay(5_000); pair = await current() }
  }
  throw new Error('设备暂未连通，请确认电脑在线并已开启「允许连接」，然后重试')
}

export async function submitLinkJob(deviceId: string, operation: string, fields: LinkRecord = {}) {
  const response = await linkRequest('/workbench/jobs', 'POST', { targetDeviceId: deviceId, operation, ...fields })
  const id = jobIdOf(response)
  if (!id) throw new Error('电脑没有返回任务编号')
  return id
}

export async function readLinkResult(id: string, signal?: AbortSignal, timeout = 45_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    const detail = await readLinkJob(id)
    signal?.throwIfAborted()
    if (detail.status === 'failed' || detail.status === 'cancelled') {
      const { events } = await readLinkEvents(id, Math.max(0, (Number(detail.sequence) || 1) - 1)).catch(() => ({ events: [] }))
      const failure = events.find(event => (event.type ?? event.kind) === detail.status)
      throw new LinkError(string(failure?.message ?? detail.message) || '电脑没有完成操作',
        string(record(failure?.data).failureCode ?? failure?.failureCode ?? detail.failureCode), 0)
    }
    if (detail.status === 'succeeded') {
      const data = record(detail.result)
      let after = 0
      for (let page = 0; page < 16; page++) {
        signal?.throwIfAborted()
        const { events, hasMore } = await readLinkEvents(id, after)
        const result = events.find(item => (item.type ?? item.kind) === 'succeeded')
        if (result) return entity(result.data, 'result')
        const next = Math.max(after, ...events.map(item => Number(item.sequence ?? item.seq) || 0))
        if (next === after || events.length < 20 && !hasMore) break
        after = next
      }
      if (Object.keys(data).length) return entity(data, 'result')
    }
    await delay(1800)
  }
  throw new Error('电脑暂未返回结果，请稍后重试')
}

export async function readLinkPage(deviceId: string, operation: string, fields: LinkRecord, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return readLinkResult(await submitLinkJob(deviceId, operation, fields), signal)
}

export async function readLinkList(deviceId: string, operation: string, field: string, extra: LinkRecord, signal: AbortSignal,
  onBatch?: (entries: LinkRecord[]) => void) {
  const entries = new Map<string, LinkRecord>(), cursors = new Set<string>()
  let cursor = ''
  do {
    const page = await readLinkPage(deviceId, operation, { ...extra, limit: 10, ...(cursor ? { cursor } : {}) }, signal)
    for (const item of rows(page, field)) {
      const id = idOf(item, field === 'projects' ? 'project' : 'conversation')
      if (id) entries.set(id, item)
    }
    onBatch?.([...entries.values()].slice(0, 512))
    cursor = string(page.nextCursor)
    if (entries.size >= 512 || !cursor || cursors.has(cursor)) break
    cursors.add(cursor)
  } while (cursors.size < 52)
  return [...entries.values()].slice(0, 512)
}

const rosterFreshMs = 15_000
const listFreshMs = 45_000
const initialRoster = { devices: [] as LinkRecord[], pairings: [] as LinkRecord[], me: '', checked: 0 }
export function useLinkCatalog(active: boolean, loadProjects: boolean, refreshKey: number) {
  const [roster, setRoster] = useState(initialRoster)
  const [catalog, setCatalog] = useState<Record<string, { entries: LinkRecord[]; at: number }>>({})
  const [syncing, setSyncing] = useState(false)
  const rosterRef = useRef(initialRoster)
  const catalogRef = useRef(catalog)
  const putCatalog = (next: typeof catalog) => { catalogRef.current = next; setCatalog(next) }
  const refreshRoster = useCallback(async (signal?: AbortSignal) => {
    const status = await link<LinkStatus>('status')
    signal?.throwIfAborted()
    const me = status.deviceId ?? ''
    if (me !== rosterRef.current.me) putCatalog({})
    let devices: LinkRecord[] = [], pairings: LinkRecord[] = []
    if (me) {
      const policy = await linkRequest('/policy')
      const nativeLogin = record(policy.nativeLogin).enabled === true
      const [deviceList, pairList] = await Promise.all([linkRequest(nativeLogin ? '/workbench/computers' : '/devices'), readPairings(signal)])
      signal?.throwIfAborted()
      devices = rows(deviceList, nativeLogin ? 'computers' : 'devices').filter(item => ['desktop','cli'].includes(string(item.platform)) && !item.revoked && !item.revokedAt && idOf(item, 'device') !== me)
      pairings = (await confirmIncomingDesktopPairings(pairList, devices, me, signal)).filter(item => item.purpose === 'workbench')
      const allowed = new Set(devices.filter(device => connectionFor(pairings, me, idOf(device, 'device'))?.status === 'confirmed').map(device => idOf(device, 'device')))
      const kept = Object.fromEntries(Object.entries(catalogRef.current).filter(([id]) => allowed.has(id)))
      if (Object.keys(kept).length !== Object.keys(catalogRef.current).length) putCatalog(kept)
    }
    const next = { devices, pairings, me, checked: Date.now() }
    rosterRef.current = next
    setRoster(next)
    return next
  }, [])
  useEffect(() => { rosterRef.current.checked = 0 }, [refreshKey])
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let running = false
    const refresh = async () => {
      if (controller.signal.aborted || document.hidden || running) return
      running = true
      try {
        const data = Date.now() - rosterRef.current.checked < rosterFreshMs ? rosterRef.current : await refreshRoster(controller.signal)
        if (loadProjects) {
          const devices = data.devices.filter(device => device.online === true && connectionFor(data.pairings, data.me, idOf(device, 'device'))?.status === 'confirmed')
          const stale = devices.filter(device => Date.now() - (catalogRef.current[idOf(device, 'device')]?.at || 0) >= listFreshMs)
          if (stale.length) setSyncing(true)
          for (const device of stale) {
            const id = idOf(device, 'device')
            try {
              const entries = await readLinkList(id, 'list_projects', 'projects', {}, controller.signal, incoming => {
                if (controller.signal.aborted) return
                const current = catalogRef.current[id]
                const received = new Set(incoming.map(item => idOf(item, 'project')))
                const entries = [...incoming, ...(current?.entries ?? []).filter(item => !received.has(idOf(item, 'project')))]
                putCatalog({ ...catalogRef.current, [id]: { entries, at: current?.at ?? 0 } })
              })
              if (!controller.signal.aborted) putCatalog({ ...catalogRef.current, [id]: { entries, at: Date.now() } })
            } catch {
              if (!controller.signal.aborted) {
                const previous = catalogRef.current[id]
                if (previous) putCatalog({ ...catalogRef.current, [id]: { ...previous, at: Date.now() } })
              }
            }
          }
        }
      } catch {
        if (!controller.signal.aborted) setRoster(previous => ({ ...previous, devices: previous.devices.map(device => ({ ...device, online: false })) }))
      } finally {
        running = false
        if (!controller.signal.aborted) {
          setSyncing(false)
          if (!document.hidden) timer = setTimeout(() => void refresh(), rosterFreshMs)
        }
      }
    }
    const visible = () => {
      if (timer) clearTimeout(timer)
      if (!document.hidden) void refresh()
    }
    const changed = () => { rosterRef.current.checked = 0; visible() }
    window.addEventListener('modmind-link-change', changed)
    document.addEventListener('visibilitychange', visible)
    void refresh()
    return () => { controller.abort(); if (timer) clearTimeout(timer); window.removeEventListener('modmind-link-change', changed); document.removeEventListener('visibilitychange', visible); setSyncing(false) }
  }, [active, loadProjects, refreshKey, refreshRoster])
  const storeProject = (deviceId: string, project: LinkRecord) => {
    const current = catalogRef.current[deviceId]
    putCatalog({ ...catalogRef.current, [deviceId]: { at: current?.at ?? 0,
      entries: [project, ...(current?.entries ?? []).filter(item => idOf(item, 'project') !== idOf(project, 'project'))] } })
  }
  return { ...roster, catalog, syncing, refreshRoster, storeProject }
}

export function connectionFor(pairings: LinkRecord[], me: string, other: string, purpose: PairingPurpose = 'workbench') {
  const pair = pairings.filter(item => item.purpose === purpose &&
    (item.sourceDeviceId === me && item.targetDeviceId === other || item.targetDeviceId === me && item.sourceDeviceId === other))
  return pair.find(item => item.status === 'confirmed') ?? pair.find(item => item.status === 'pending')
}
