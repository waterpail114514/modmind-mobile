import { native, rpc } from './bridge'

export type LinkRecord = Record<string, unknown>
export type LinkStatus = {
  accountId?: string
  deviceId?: string
  pendingJob?: boolean
  pendingOrder?: boolean
  lastJob?: string
  lastOrder?: string
  enrollment?: { userCode: string; verificationUri: string; expiresAt: string; intervalSeconds: number }
  loginPending?: boolean
  authorizationUri?: string
  loginError?: string
}

export async function connectCloudAccount(reauthorize = false): Promise<LinkStatus> {
  const account = await rpc<{ connected: boolean; custom: boolean; username: string }>('account', { operation: 'status' })
  const status = await link<LinkStatus>('login', { name: 'ModMind 安卓', username: account.connected && !account.custom ? account.username : '', reauthorize })
  if (status.authorizationUri) await native('openUrl', { url: status.authorizationUri })
  return status
}

export function watchCloudAccount(refresh: () => void): () => void {
  const returned = () => { if (!document.hidden) refresh() }
  window.addEventListener('focus', returned)
  window.addEventListener('modmind-link-change', returned)
  document.addEventListener('visibilitychange', returned)
  return () => {
    window.removeEventListener('focus', returned); window.removeEventListener('modmind-link-change', returned)
    document.removeEventListener('visibilitychange', returned)
  }
}

type LinkReply<T> = {
  success: boolean
  data?: T
  retryAfter?: number
  error?: { code: string; message: string; retryable: boolean }
}

export class LinkError extends Error {
  constructor(message: string, readonly code: string, readonly retryAfter: number, readonly retryable = false) { super(message) }
}

export async function link<T = LinkRecord>(operation: string, input: LinkRecord = {}): Promise<T> {
  const reply = await native<LinkReply<T>>('link', { operation, ...input })
  if (reply?.success && reply.data !== undefined) {
    if (operation === 'forget') window.dispatchEvent(new Event('modmind-link-change'))
    return reply.data
  }
  throw new LinkError(reply?.error?.message || '联动服务未返回有效结果', reply?.error?.code || '', reply?.retryAfter || 0, reply?.error?.retryable === true)
}

export function linkRequest<T = LinkRecord>(path: string, method = 'GET', body?: LinkRecord, key?: string) {
  return link<T>('request', { path, method, body, ...(method !== 'GET' ? { key: key ?? crypto.randomUUID() } : {}) })
}

export const record = (value: unknown): LinkRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as LinkRecord : {}
export const string = (value: unknown): string => typeof value === 'string' ? value : ''
export const entity = (value: unknown, key: string) => {
  const outer = record(value)
  return outer[key] ? record(outer[key]) : outer
}
export const idOf = (value: LinkRecord, kind: string) => string(value.id) || string(value[kind + 'Id'])
export const linkState = (value?: LinkRecord) => string(value?.state) || string(value?.status)
export const rows = (value: unknown, key: string): LinkRecord[] => {
  const source = record(value), list = Array.isArray(value) ? value : source[key] ?? source.items
  return Array.isArray(list) ? list.slice(0, 50).map(record) : []
}
export const errorMessage = (value: unknown) => value instanceof Error ? value.message : '联动操作未完成'
