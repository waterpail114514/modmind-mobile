import { createHash } from 'node:crypto'

export const linkProjectFormat = 'modmind.project-zip.v1'
export const linkMetadataLimit = 12 * 1024 * 1024
export const linkFileLimit = 20_000
// Desktop hashes a canonical manifest independently after applying the received bytes.
export function linkManifestJson(value:unknown):string{
  if(Array.isArray(value))return '['+value.map(linkManifestJson).join(',')+']'
  if(value&&typeof value==='object'){
    const fields=Object.entries(value).filter(([,item])=>item!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0)
    return '{'+fields.map(([key,item])=>JSON.stringify(key)+':'+linkManifestJson(item)).join(',')+'}'
  }
  return JSON.stringify(value)
}
export interface LinkFile { path: string; sizeBytes: number; sha256: string }
export interface LinkConversation {
  id: string
  title: string
  surface: 'workspace' | 'inspiration'
  messages: { role: 'user' | 'assistant'; text: string }[]
}
export interface LinkProjectBundle {
  format: typeof linkProjectFormat
  projectId: string
  baseRevision: string | null
  revision: string
  sizeBytes: number
  files: LinkFile[]
  conversations: LinkConversation[]
}

const sha = /^[a-f0-9]{64}$/
const revision = /^sha256-[a-f0-9]{64}$/
const id = /^[A-Za-z0-9_-]{1,128}$/
const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i
const omitted = new Set(['.git', '.gradle', '.modmind', '.modtool', '.idea', 'node_modules', 'build', 'out', 'target', 'dist', 'run', 'run-client', 'run-server', 'logs', 'crash-reports', 'headlessmc', '__pycache__'])
const invalidPath = /[<>:"\\|?*\u0000-\u001f\u007f]/

export function linkProjectPath(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value) && Buffer.byteLength(value) <= 1024 && !invalidPath.test(value) &&
    value.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !reserved.test(part))
}
export function linkExportedPath(value: string) {
  const parts = value.toLowerCase().split('/')
  const file = parts.pop()!
  return !parts.some(part => omitted.has(part) || part === 'exports') &&
    !/^(?:\.git$|\.ds_store$|mobile\.project\.json$|modmind-transfer\.json$|\.env(?:\.|$)|\.npmrc$|\.pypirc$|id_(?:rsa|ecdsa|ed25519)(?:\.|$))/.test(file) &&
    !/\.(?:log|tmp|pyc|pyo|pem|pfx|p12|jks|keystore|key)$/.test(file)
}

// Paths are sorted by their UTF-8 bytes so Android and Windows hash the same manifest.
export function linkProjectRevision(files: LinkFile[]): string {
  const digest = createHash('sha256').update('modmind-project-revision-v1\0')
  const ordered = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  for (const file of ordered) digest.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0')
  return 'sha256-' + digest.digest('hex')
}

export function validateLinkProject(value: LinkProjectBundle): LinkProjectBundle {
  if (value?.format !== linkProjectFormat || typeof value.projectId !== 'string' || !id.test(value.projectId) ||
    !(value.baseRevision === null || revision.test(value.baseRevision)) ||
    !Array.isArray(value.files) || value.files.length > linkFileLimit ||
    !Array.isArray(value.conversations) || value.conversations.length > 50) throw new Error('工程交接清单格式无效')
  const keys = new Set<string>()
  let bytes = 0
  for (const file of value.files) {
    if (!linkProjectPath(file?.path) || !linkExportedPath(file.path) ||
      !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || !sha.test(file.sha256)) throw new Error('工程交接文件清单无效')
    const key = file.path.normalize('NFC').toLowerCase()
    if (keys.has(key)) throw new Error('工程交接包存在跨平台重名')
    keys.add(key)
    bytes += file.sizeBytes
  }
  if (!value.files.some(file => file.path === 'modmind.project.json') ||
    bytes > 2 * 1024 ** 3 || bytes !== value.sizeBytes || linkProjectRevision(value.files) !== value.revision) {
    throw new Error('工程交接包的版本或体积不一致')
  }
  const conversationIds = new Set<string>()
  let messages = 0
  for (const conversation of value.conversations) {
    if (typeof conversation?.id !== 'string' || !id.test(conversation.id) || typeof conversation.title !== 'string' || conversation.title.length > 200 ||
      conversationIds.has(conversation.id) || !['workspace', 'inspiration'].includes(conversation.surface) || !Array.isArray(conversation.messages) ||
      (messages += conversation.messages.length) > 1900 ||
      conversation.messages.some(message => !['user','assistant'].includes(message?.role) || typeof message.text !== 'string' || message.text.length > 64_000)) {
      throw new Error('工程交接包的对话格式无效')
    }
    conversationIds.add(conversation.id)
  }
  value.files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  return value
}
