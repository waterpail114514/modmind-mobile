import { rpc } from './bridge'
import { size, waitJob } from './jobs'
import { ensureDevicePairing, readLinkPage } from './linkCatalog'
import { entity, idOf, LinkError, link, linkRequest, linkState, record, rows, string, type LinkRecord } from './linkClient'
import type { Project } from './types'

const format = 'modmind.project-zip.v1'
const batchFormat = 'modmind.project-batches.v1'
const mib = 1024 ** 2
const blockBytes = 8 * mib - 40
const batchBytes = 4 * blockBytes - 20
async function replyFormat(id: string) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)))
  return 'r.' + Array.from(hash.slice(0, 10), byte => byte.toString(16).padStart(2, '0')).join('')
}
const capabilities = { version: 1, formats: [format], transports: ['ros'], maxFileBytes: 32 * 1024 ** 2, maxTotalBytes: 32 * 1024 ** 2 }
const active = new Set(['offered', 'pending', 'requested', 'ready'])
const uploaded = new Set(['uploaded', 'verified', 'complete', 'available', 'ready'])
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const sessionPath = (id: string) => '/sessions/' + encodeURIComponent(id)
const transferPath = (id: string) => '/transfers/' + encodeURIComponent(id)
const hasFormat = (value: unknown, format: string) => {
  const formats = record(value).formats
  return Array.isArray(formats) && formats.includes(format)
}

async function checkDownloadBudget(bytes: number) {
  const policy = entity(await linkRequest('/policy'), 'policy')
  const limits = record(record(policy.ros).limits)
  const daily = Number(limits.accountDownloadBytesPerDay)
  const site = Number(limits.siteDownloadBytesPerDay)
  if (!Number.isSafeInteger(daily)) return
  const usage = await linkRequest('/transfers/usage')
  const copies = Math.max(1, Number(limits.downloadsPerObjectBudget ?? 1))
  const full = Math.floor(bytes / batchBytes)
  const tail = bytes % batchBytes
  const last = tail ? tail + 20 + Math.ceil((tail + 20) / blockBytes) * 40 : 0
  const required = Math.max(full ? (full - 1 + copies) * 32 * mib : 0, full * 32 * mib + copies * last)
  if (required > Math.min(daily - Number(usage.downloadGrantedBytes ?? 0), Number.isSafeInteger(site) ? site : Infinity)) {
    throw new LinkError('今日云端传输额度不足，无法传输这个项目', 'DOWNLOAD_QUOTA_EXCEEDED', 0)
  }
}

export type ProjectTransferRequest = {
  name: string
  device: LinkRecord
  me: string
} & ({ direction: 'send'; project: Project } | { direction: 'receive'; project: LinkRecord })

export class ProjectTransferCancelled extends Error {}
export type ProjectTransferUpdate = { phase: string; done?: number; total?: number }

export async function runProjectTransfer(request: ProjectTransferRequest, controller: AbortController,
  update: (value: ProjectTransferUpdate) => void, imported: (project: Project) => void): Promise<void> {
  const { direction, project, me } = request
  const peer = idOf(request.device, 'device')
  const id = crypto.randomUUID()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(28 * 60_000)])
  let sessionId = '', replyId = '', transferId = '', localJob = '', ticket = ''
  let artifactId = ''
  let finished = false
  let remoteCancelled = false
  let monitor: ReturnType<typeof setTimeout> | undefined
  let monitoring = false
  const cancelLocal = () => {
    void link('stopProjectTransfer', { flowId: id }).catch(() => undefined)
    if (localJob) void rpc('job', { operation: 'cancel', jobId: localJob }).catch(() => undefined)
  }
  const cancelRecord = (path: string, key: string) => linkRequest(path + '/cancel', 'POST', {}, key).catch(() => undefined)
  const cancelCloud = () => {
    if (sessionId && !remoteCancelled) void cancelRecord(sessionPath(sessionId), 'cancel-session-' + sessionId)
    if (replyId) void cancelRecord(sessionPath(replyId), 'cancel-session-' + replyId)
    if (transferId) void cancelRecord(transferPath(transferId), 'cancel-transfer-' + transferId)
  }
  const stop = () => { cancelLocal(); cancelCloud() }
  signal.addEventListener('abort', stop, { once: true })
  const getSession = async (id: string) => entity(await linkRequest(sessionPath(id)), 'session')
  const waitUntil = async <T>(read: () => Promise<T | undefined>): Promise<T> => {
    for (;;) {
      signal.throwIfAborted()
      const value = await retryRequest(read, signal)
      signal.throwIfAborted()
      if (value !== undefined) return value
      await pause(1000)
    }
  }
  const track = (phase: string) => {
    update({ phase })
    let running = false
    const timer = setInterval(() => {
      if (running || signal.aborted) return
      running = true
      void link('projectTransferProgress', { flowId: id }).then(value => {
        if (!signal.aborted && Number(value.total) > 0) update({
          phase: value.waiting ? '正在等待下一批传输' : phase,
          done: Number(value.done), total: Number(value.total)
        })
      }).catch(() => undefined).finally(() => { running = false })
    }, 300)
    return () => clearInterval(timer)
  }
  const watch = async () => {
    if (finished || signal.aborted || monitoring) return
    monitoring = true
    try {
      const current = await getSession(sessionId)
      if (!finished && !active.has(linkState(current))) {
        remoteCancelled = true
        controller.abort(new ProjectTransferCancelled('电脑已取消传输'))
      }
    } catch { /* The next request can recover from a brief connection interruption. */ }
    finally {
      monitoring = false
      if (!finished && !signal.aborted) monitor = setTimeout(() => void watch(), 1200)
    }
  }
  try {
    update({ phase: '正在连接电脑' })
    await ensureDevicePairing(me, peer, 'handoff')
    signal.throwIfAborted()
    let logicalId = idOf(project as unknown as LinkRecord, 'project')
    let revision = string(record(project).revision)
    if (direction === 'receive' && record(project).summaryOnly && !revision) {
      const detail = await readLinkPage(peer, 'list_projects', { projectId: logicalId, title: 'project-detail-v2' }, signal)
      if (idOf(record(detail.project), 'project') !== logicalId) throw new Error('电脑未返回对应项目')
      revision = string(record(detail.project).revision)
      if (!revision) throw new Error('电脑暂时无法读取工程版本')
    }
    if (direction === 'send') {
      const identity = await rpc<{ projectId: string }>('project', { operation: 'link_identity', projectId: project.id })
      logicalId = identity.projectId
      revision = ''
    }
    signal.throwIfAborted()
    const offer = entity(await linkRequest('/sessions', 'POST', {
      sourceDeviceId: me, targetDeviceId: peer, projectId: logicalId,
      baseRevision: /^sha256-[a-f0-9]{64}$/.test(revision) ? revision : 'sha256-' + '0'.repeat(64),
      purpose: 'handoff', protocolVersion: 1, capabilities: { ...capabilities, formats: [format, batchFormat,
        direction === 'send' ? 'modmind.project-push.v1' : 'modmind.project-pull.v1'] }
    }, id), 'session')
    sessionId = idOf(offer, 'session')
    if (!sessionId) throw new Error('联动服务没有返回传输记录')
    signal.throwIfAborted()
    void watch()
    if (direction === 'send') {
      update({ phase: '正在打包项目' })
      const job = await rpc<{ id: string }>('project', { operation: 'link_archive', projectId: project.id, conversationIds: [] })
      localJob = job.id
      signal.throwIfAborted()
      const artifact = await waitJob(job.id, status => {
        if (status.status === 'running') signal.throwIfAborted()
        if (status.phase) update({ phase: String(status.phase) })
      })
      localJob = ''
      artifactId = artifact.id
      signal.throwIfAborted()
      update({ phase: '正在等待电脑接收' })
      const ready = await waitUntil(async () => {
        const session = await getSession(sessionId)
        return linkState(session) === 'ready' ? session : undefined
      })
      if (hasFormat(ready.negotiated, batchFormat)) await checkDownloadBudget(Number(artifact.size))
      const untrack = track('正在向电脑发送')
      try {
        const result = await link('uploadBundle', { id: sessionId, flowId: id, artifactId })
        transferId = idOf(result, 'transfer')
      } finally { untrack() }
      update({ phase: '电脑正在校验并保存' })
      if (!transferId) throw new Error('联动服务没有返回传输记录')
      await waitUntil(async () => {
        const value = entity(await linkRequest(transferPath(transferId)), 'transfer')
        const state = linkState(value)
        if (value.appliedAt || ['applied', 'completed'].includes(state)) return true
        if (['cancelled', 'expired', 'failed'].includes(state)) throw new ProjectTransferCancelled('传输已取消')
        return undefined
      })
    } else {
      update({ phase: '电脑正在准备项目' })
      const marker = await replyFormat(sessionId)
      const reply = await waitUntil(async () => rows(await linkRequest('/sessions?limit=25'), 'sessions').find(value =>
        value.sourceDeviceId === peer && value.targetDeviceId === me && value.projectId === logicalId &&
        Array.isArray(record(value.sourceCapabilities).formats) &&
        (record(value.sourceCapabilities).formats as unknown[]).includes(marker) && active.has(linkState(value))))
      replyId = idOf(reply, 'session')
      const formats = record(reply.sourceCapabilities).formats as unknown[]
      const sizeMarker = formats.find(value => typeof value === 'string' && /^bytes\.\d{1,10}$/.test(value))
      const archiveBytes = Number(string(sizeMarker).slice(6))
      if (formats.includes(batchFormat)) {
        if (archiveBytes <= 0 || archiveBytes > 1024 * mib) throw new Error('工程压缩包大小超出接收范围')
        await checkDownloadBudget(archiveBytes)
      }
      const ready = await link('acceptBundle', { id: replyId, batches: true })
      if (!hasFormat(ready.negotiated, batchFormat)) {
        const incoming = await waitUntil(async () => rows(await linkRequest('/transfers?limit=30'), 'transfers').find(value =>
          value.sessionId === replyId && value.sourceDeviceId === peer && value.targetDeviceId === me &&
          value.projectId === logicalId && uploaded.has(linkState(value))))
        transferId = idOf(incoming, 'transfer')
      }
      const untrack = track('正在下载到手机')
      let preview: LinkRecord
      try { preview = await link('downloadBundle', { id: replyId, transferId, flowId: id, archiveBytes }) }
      finally { untrack() }
      transferId = string(preview.linkTransferId) || transferId
      ticket = string(preview.id)
      signal.throwIfAborted()
      update({ phase: '正在保存到手机' })
      localJob = (await rpc<{ id: string }>('project', { operation: 'import_start', ticket, online: false })).id
      signal.throwIfAborted()
      const result = await waitJob(localJob, status => {
        if (status.status === 'running') signal.throwIfAborted()
      })
      localJob = ''
      ticket = ''
      imported(result.project)
      await retryRequest(() => linkRequest(transferPath(transferId) + '/receipts', 'POST', { status: 'applied' }, 'applied-' + transferId), signal)
    }
    finished = true
  } catch (error) {
    stop()
    if (controller.signal.aborted) throw controller.signal.reason
    throw error
  } finally {
    finished = true
    clearTimeout(monitor)
    signal.removeEventListener('abort', stop)
    if (ticket) void rpc('project', { operation: 'import_discard', ticket }).catch(() => undefined)
    if (artifactId && direction === 'send') {
      void rpc('project', { operation: 'link_archive_discard', projectId: project.id, artifactId }).catch(() => undefined)
    }
  }
}

async function retryRequest<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try { return await run() }
    catch (error) {
      if (attempt >= 3 || error instanceof LinkError && !error.retryable) throw error
      await pause(1200)
    }
  }
}

export const transferAmount = (progress: ProjectTransferUpdate) => progress.total
  ? size(progress.done ?? 0) + ' / ' + size(progress.total) : ''
