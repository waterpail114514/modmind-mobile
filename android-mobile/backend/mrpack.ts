import {createHash} from 'node:crypto'
import {createReadStream, constants, promises as fs} from 'node:fs'
import path from 'node:path'
import {verifiedDownload} from '../../src/main/downloadService'
import {parseModrinthFiles} from '../../src/main/modpackImportService'
import type {ModrinthExportLink} from '../../src/main/modpackService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {assertManagedPath} from './filePolicy'

const manifestHosts = new Set(['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com'])
const githubRedirectHosts = new Set([...manifestHosts, 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'])
const environmentValues = new Set(['required', 'optional', 'unsupported'])
const fileLimit = 512 * 1024 * 1024
const pathKey = (value: string) => value.normalize('NFC').toLowerCase()
const sourceIndex = '.modmind/mobile-mrpack-source.json'

function validateUrl(url: URL, allowed: Set<string>) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !allowed.has(url.hostname)) {
    throw Error('整合包包含不受信任的下载地址：' + url.hostname)
  }
}

function trustedUrl(source: string) {
  if (/[\s\\\x00-\x1f\x7f]/.test(source)) throw Error('清单文件含有无效的下载地址')
  const url = new URL(source)
  validateUrl(url, manifestHosts)
  return url
}

export function isMrpackDownloadUrl(source: string) {
  try { trustedUrl(source); return true } catch { return false }
}

function mrpackDownloadFailure(error: unknown): string {
  // The shared downloader includes attempt messages. Display only allowlisted
  // categories because raw diagnostics can include proxy addresses and URLs.
  const message = error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? ''} ${error.message}` : ''
  if (/手机可用空间不足|\b(?:ENOSPC|EDQUOT)\b/.test(message)) return '手机可用空间不足'
  if (/SHA-1 校验失败|sha512 mismatch/i.test(message)) return '文件哈希与整合包清单不符'
  if (/文件大小与清单不符|content length|download exceeds \d+ bytes/i.test(message)) return '文件大小与整合包清单不符'
  if (/不受信任的下载地址|non-HTTPS URL|redirect limit/i.test(message)) return '下载地址或重定向超出允许范围'
  const proxyStatus = /Proxy response \(([1-5]\d{2})\)/i.exec(message)?.[1]
  if (proxyStatus) return '代理拒绝连接（HTTP ' + proxyStatus + '）'
  const httpStatus = /\bHTTP ([1-5]\d{2})\b/.exec(message)?.[1]
  if (httpStatus) return '下载源返回 HTTP ' + httpStatus
  if (/getaddrinfo|\b(?:ENOTFOUND|EAI_AGAIN|EAI_FAIL)\b/i.test(message)) return '域名解析失败（DNS）'
  if (/\b(?:ERR_(?:SSL|TLS)_\w+|UND_ERR_PRX_TLS|UNABLE_TO_VERIFY_LEAF_SIGNATURE)\b|TLS handshake|secure TLS connection|SSL routines|certificate/i.test(message)) return 'TLS 握手或证书校验失败'
  if (/timed?\s*out|timeout|\bETIMEDOUT\b/i.test(message)) return '连接或下载超时'
  if (/\b(?:ECONNRESET|ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|UND_ERR_SOCKET)\b|socket hang up|other side closed/i.test(message)) return '连接中断或目标不可达'
  return '下载未完成'
}

export function planMrpackDownloads(index: any, archiveFiles: string[], archiveBytes: number, unpackedLimit: number) {
  if (index?.formatVersion !== 1 || index.game !== 'minecraft' || !Array.isArray(index.files)) throw Error('缺少有效的 Modrinth 整合包清单')
  if (index.files.length + archiveFiles.length > 50000) throw Error('整合包文件数超过 50000')
  const embedded = new Map(archiveFiles.map(file => [pathKey(file), file]))
  const targets = new Set<string>()
  let bytes = 0
  const files = parseModrinthFiles(index.files, false).flatMap((file, position) => {
    const raw = index.files[position]
    const relative = file.path
    assertManagedPath(relative)
    if (raw.path !== relative || relative.length > 1024 || relative.split('/').some(part => /[<>"|?*]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
      throw Error('整合包包含不安全的清单路径：' + relative)
    }
    if (!file.hashes.sha1 || !file.hashes.sha512) throw Error('清单文件缺少 SHA-1 或 SHA-512：' + relative)
    if (!Number.isSafeInteger(raw.fileSize) || raw.fileSize < 0 || raw.fileSize > fileLimit) throw Error('清单文件大小无效或超过 512 MiB：' + relative)
    if (raw.env !== undefined && (!raw.env || !environmentValues.has(raw.env.client) || !environmentValues.has(raw.env.server) || raw.env.client === 'unsupported' && raw.env.server === 'unsupported')) {
      throw Error('清单文件的客户端或服务端侧别无效：' + relative)
    }
    const key = pathKey(relative)
    if (targets.has(key)) throw Error('清单包含重名路径：' + relative)
    targets.add(key)
    const sources = file.downloads.map((source, i) => {
      const url = trustedUrl(source)
      return { id: String(i), label: url.hostname, url: url.href }
    })
    // Modrinth applies common overrides after downloads, then side overrides.
    const common = 'overrides/' + relative
    const client = 'client-overrides/' + relative
    const server = 'server-overrides/' + relative
    const overrides = [common, client, server].map(target => {
      const existing = embedded.get(pathKey(target))
      if (existing && existing !== target) throw Error('清单与内嵌文件的路径大小写或字符形式不一致：' + relative)
      return Boolean(existing)
    })
    if (overrides[0] || (file.side === 'both' ? overrides[1] && overrides[2] : file.side === 'client' ? overrides[1] : overrides[2])) return []
    const target = file.side === 'both' ? common : file.side === 'client' ? client : server
    bytes += raw.fileSize
    if (archiveBytes + bytes > unpackedLimit) throw Error('整合包展开和下载后超过 2 GiB')
    const env:ModrinthExportLink['env'] = raw.env ?? {client:'required',server:'required'}
    return [{ ...file, target, size: raw.fileSize as number, sources, env }]
  })
  return { files, bytes }
}

export async function recordMrpackSources(stage: string, index: unknown) {
  const target = await scopedFilePath(stage, sourceIndex)
  await fs.mkdir(path.dirname(target), {recursive:true})
  await fs.writeFile(target,JSON.stringify(index),{flag:'wx'})
}

export async function readMrpackLinks(project: string): Promise<ReadonlyMap<string, ModrinthExportLink>> {
  for (const relative of [sourceIndex,'modrinth.index.json']) {
    const target = await scopedFilePath(project, relative)
    const stat = await fs.stat(target).catch(error=>{if(error.code!=='ENOENT')throw error})
    if (!stat) continue
    if (!stat.isFile() || stat.size > (relative===sourceIndex?4:1) * 1024 * 1024) throw Error('原整合包来源清单超过核验上限')
    try {
      const index = JSON.parse(await fs.readFile(target,'utf8'))
      const plan = planMrpackDownloads(index,[],0,2 * 1024 * 1024 * 1024)
      return new Map(plan.files.map(file=>[file.target,{
        path:file.path, fileSize:file.size, env:file.env, hashes:{sha1:file.hashes.sha1,sha512:file.hashes.sha512}, downloads:file.sources.map(source=>source.url)
      }]))
    } catch (error) {
      if (relative===sourceIndex) throw error
      // Older projects retain the original index in an editable path.
      return new Map()
    }
  }
  return new Map()
}

export async function fetchMrpackFiles(
  plan: ReturnType<typeof planMrpackDownloads>, cache: string, stage: string, signal: AbortSignal,
  checkSpace: (bytes: number) => Promise<void>, phase: (text: string) => void
) {
  await fs.mkdir(cache, {recursive: true})
  for (const [i, file] of plan.files.entries()) {
    signal.throwIfAborted()
    phase(`正在校验整合包文件 ${i + 1} / ${plan.files.length}`)
    signal.throwIfAborted()
    const target = await scopedFilePath(stage, file.target)
    await fs.mkdir(path.dirname(target), {recursive: true})
    if (file.size === 0) {
      if (createHash('sha1').digest('hex') !== file.hashes.sha1 || createHash('sha512').digest('hex') !== file.hashes.sha512) {
        throw Error('空文件的校验值与清单不符：' + file.path)
      }
      await fs.writeFile(target, '', {flag:'wx'})
      continue
    }
    const destination = path.join(cache, file.hashes.sha512)
    const cached = await fs.stat(destination).catch(error => { if (error.code !== 'ENOENT') throw error })
    await checkSpace(cached?.size === file.size ? file.size : file.size * 2)
    try {
      await verifiedDownload.download({
        sources: file.sources, destination, maxBytes: file.size, signal, resume: true,
        stallTimeoutMs: 30_000, headersTimeoutMs: 30_000, retriesPerSource: 2, trackActivity: false,
        expectedHash: {algorithm: 'sha512', value: file.hashes.sha512},
        async validateUrl(url, initialUrl) {
          // Only a GitHub origin may redirect to GitHub's release asset hosts.
          validateUrl(url, initialUrl.hostname === 'github.com' ? githubRedirectHosts : manifestHosts)
          await checkSpace(file.size * 2)
        },
        onAttempt() { phase(`正在下载整合包文件 ${i + 1} / ${plan.files.length}`) },
        async validate(downloaded) {
          if ((await fs.stat(downloaded)).size !== file.size) throw Error('文件大小与清单不符')
          const sha1 = createHash('sha1')
          for await (const chunk of createReadStream(downloaded, {signal})) sha1.update(chunk)
          if (sha1.digest('hex') !== file.hashes.sha1) throw Error('SHA-1 校验失败')
        }
      })
    } catch (error) {
      signal.throwIfAborted()
      throw Error('无法获取整合包文件 ' + file.path + '（' + mrpackDownloadFailure(error) + '）。可重试或改用本地导入', {cause: error})
    }
    signal.throwIfAborted()
    await fs.copyFile(destination, target, constants.COPYFILE_EXCL)
  }
}
