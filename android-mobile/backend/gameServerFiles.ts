import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { disposeResponseBody, proxiedUndiciRequest, type ProxiedResponse } from '../../src/main/networkRequest'
import { fabricServerLibraries, serverDependencyLimits, type MobileServerDependency, type OfficialServerCore } from '../shared/gameServer'

const mib = 1024 * 1024

function downloadFailure(label: string, error: unknown, signal: AbortSignal): never {
  signal.throwIfAborted()
  const outer = error as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException }
  const code = outer?.cause?.code ?? outer?.code
  const detail = [outer?.message, outer?.cause?.message].join(' ')
  const reason = /\b407\b/.test(detail) ? '代理拒绝连接（HTTP 407）'
    : ['ENOSPC', 'EDQUOT'].includes(code ?? '') ? '设备存储空间不足'
    : ['EACCES', 'EPERM', 'EEXIST', 'EROFS'].includes(code ?? '') ? '本机文件无法写入（' + code + '）'
    : ['UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'ETIMEDOUT'].includes(code ?? '') ? '连接或下载超时'
    : ['ENOTFOUND', 'EAI_AGAIN'].includes(code ?? '') ? '域名解析失败'
    : code && /CERT|TLS|SSL/.test(code) ? 'TLS 证书或握手失败'
    : code && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? '网络连接失败（' + code + '）'
    : '网络读取失败，请检查连接或下载代理'
  throw Error(label + reason, { cause: error })
}

async function pinnedDownload<T>(input: { url: string; bytes: number; headers?: Record<string, string> }, label: string, signal: AbortSignal,
  consume: (body: NodeJS.ReadableStream) => Promise<T>) {
  let response: ProxiedResponse
  try {
    response = await proxiedUndiciRequest(input.url, {
      signal, headers: input.headers, bodyTimeout: 30_000, headersTimeout: 30_000, requireHttpsRedirects: true,
      validateUrl: (url, initial) => {
        if (url.href !== initial.href || url.protocol !== 'https:') throw Error('官方地址发生重定向')
      }
    })
  } catch (error) {
    signal.throwIfAborted()
    if (/(?:官方地址发生重定向|redirected to a non-HTTPS URL)/.test((error as Error)?.message)) throw Error(label + '官方地址发生重定向')
    return downloadFailure(label, error, signal)
  }
  try {
    if (response.statusCode !== 200) throw Error(label + 'HTTP ' + response.statusCode)
    const length = response.headers.get('content-length')
    if (length !== null && Number(length) !== input.bytes) throw Error(label + '官方文件大小与固定版本不匹配')
    try { return await consume(response.body) }
    catch (error) {
      signal.throwIfAborted()
      if ((error as NodeJS.ErrnoException)?.code) return downloadFailure(label, error, signal)
      throw error
    }
  } finally { disposeResponseBody(response) }
}

export async function checkGameServerResources(root: string) {
  const space = await fs.statfs(root, { bigint: true })
  if (space.bavail * space.bsize < 4096n * 1024n * 1024n) throw Error('可用空间低于 4 GiB，已停止服务端任务')
  const meminfo = await fs.readFile('/proc/meminfo', 'utf8').catch(() => '')
  const available = meminfo.match(/^MemAvailable:\s+(\d+)/m)
  if (available && Number(available[1]) < 2048 * 1024) throw Error('系统可用内存低于 2 GiB，已停止服务端任务')
}

async function checkCoreBytes(stream: NodeJS.ReadableStream, core: OfficialServerCore, signal?: AbortSignal, destination?: string) {
  const sha256 = createHash('sha256')
  const sha1 = createHash('sha1')
  let bytes = 0
  const read = new Transform({
    transform(chunk: Buffer, _, callback) {
      bytes += chunk.length
      if (bytes > core.bytes) return callback(Error('核心大小与官方 ' + core.version + ' JAR 不匹配'))
      sha1.update(chunk)
      sha256.update(chunk)
      callback(null, destination ? chunk : undefined)
    }
  })
  if (destination) await pipeline(stream, read, createWriteStream(destination, { flags: 'wx' }), { signal })
  else await pipeline(stream, read, { signal })
  if (bytes !== core.bytes || sha1.digest('hex') !== core.sha1 || sha256.digest('hex') !== core.sha256) {
    throw Error('核心校验失败，请使用官方 Minecraft ' + core.version + ' 服务端 JAR')
  }
}

export async function verifyGameServerCore(file: string, core: OfficialServerCore, signal?: AbortSignal) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== core.bytes) throw Error('核心文件不完整或版本不匹配')
  await checkCoreBytes(createReadStream(file), core, signal)
}

export async function verifyGameServerUpload(stream: NodeJS.ReadableStream, core: OfficialServerCore, signal: AbortSignal) {
  await checkCoreBytes(stream, core, signal)
}

export async function installGameServerCore(destination: string, source: string | NodeJS.ReadableStream | undefined, core: OfficialServerCore, signal: AbortSignal) {
  const temporary = destination + '.pending'
  await fs.rm(temporary, { force: true })
  try {
    if (typeof source === 'string') {
      const stat = await fs.lstat(source)
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== core.bytes) throw Error('请选择官方 Minecraft ' + core.version + ' 服务端 JAR')
      await checkCoreBytes(createReadStream(source), core, signal, temporary)
    } else if (source) {
      await checkCoreBytes(source, core, signal, temporary)
    } else {
      await pinnedDownload(core, '官方服务端下载：', signal, body => checkCoreBytes(body, core, signal, temporary))
    }
    signal.throwIfAborted()
    await fs.rename(temporary, destination)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

export async function verifyBytes(stream: NodeJS.ReadableStream, file: { bytes: number; sha256?: string }, signal: AbortSignal, destination?: string) {
  let bytes = 0
  const hash = createHash('sha256')
  const verify = new Transform({
    transform(chunk: Buffer, _, callback) {
      bytes += chunk.length
      if (bytes > file.bytes) return callback(Error('文件大小超过预期'))
      hash.update(chunk)
      callback(null, destination ? chunk : undefined)
    }
  })
  if (destination) await pipeline(stream, verify, createWriteStream(destination, { flags: 'wx' }), { signal })
  else await pipeline(stream, verify, { signal })
  const sha256 = hash.digest('hex')
  if (bytes !== file.bytes || file.sha256 && sha256 !== file.sha256) throw Error('文件 SHA-256 校验失败')
  return sha256
}

export async function verifyPinnedServerFile(file: string, expected: { bytes: number; sha256: string }, signal: AbortSignal, destination?: string) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== expected.bytes) throw Error('服务端组件文件大小不匹配')
  return verifyBytes(createReadStream(file), expected, signal, destination)
}

export async function installPinnedServerFile(destination: string, expected: { url: string; bytes: number; sha256: string; headers?: Record<string, string> }, label: string, signal: AbortSignal) {
  const temporary = destination + '.pending'
  await fs.rm(temporary, { force: true })
  try {
    await pinnedDownload(expected, label, signal, body => verifyBytes(body, expected, signal, temporary))
    signal.throwIfAborted()
    await fs.rename(temporary, destination)
  } finally { await fs.rm(temporary, { force: true }) }
}

export async function fabricServerFootprint(directory: string, libraries = fabricServerLibraries) {
  const directoryStat = await fs.lstat(directory).catch(() => undefined)
  if (!directoryStat?.isDirectory()) return libraries.reduce((total, library) => total + library.bytes, 0)
  const signal = AbortSignal.timeout(5000)
  const bytes = await Promise.all(libraries.map(async library => {
    const file = await scopedFilePath(directory, library.fileName)
    const stat = await fs.lstat(file).catch(() => undefined)
    if (!stat?.isFile() || stat.nlink !== 1 || stat.size !== library.bytes) return library.bytes
    return verifyBytes(createReadStream(file), library, signal).then(() => 0, () => library.bytes)
  }))
  return bytes.reduce((total, value) => total + value, 0)
}

export async function fabricServerClasspath(directory: string, signal: AbortSignal, online = false, libraries = fabricServerLibraries) {
  if (online) await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const files: string[] = []
  for (const library of libraries) {
    signal.throwIfAborted()
    const file = await scopedFilePath(directory, library.fileName)
    const stat = await fs.lstat(file).catch(() => undefined)
    const valid = stat?.isFile() && stat.nlink === 1 && stat.size === library.bytes
      && await verifyBytes(createReadStream(file), library, signal).then(() => true, () => false)
    signal.throwIfAborted()
    if (!valid) {
      if (!online) throw Error('请先准备 Fabric 运行组件，缺少或校验失败：' + library.fileName)
      const pending = file + '.pending'
      await fs.rm(pending, { force: true })
      try {
        await pinnedDownload(library, 'Fabric 组件 ' + library.fileName + '：', signal,
          body => verifyBytes(body, library, signal, pending))
        signal.throwIfAborted()
        await fs.rename(pending, file)
      } finally { await fs.rm(pending, { force: true }) }
    }
    files.push(file)
  }
  return files
}

export async function stageGameServerDependencies(projectRoot: string, selected: { path: string; sha256?: string }[],
  destination: string | undefined, signal: AbortSignal, byteBudget = serverDependencyLimits.totalBytes): Promise<MobileServerDependency[]> {
  if (!selected.length) return []
  if (destination) await fs.mkdir(destination, { recursive: true, mode: 0o700 })
  const checked: MobileServerDependency[] = []
  let total = 0
  for (const dependency of selected) {
    signal.throwIfAborted()
    const source = await scopedFilePath(projectRoot, dependency.path)
    const stat = await fs.lstat(source)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > serverDependencyLimits.fileBytes
      || (total += stat.size) > byteBudget) throw Error('依赖 JAR 文件类型或容量不符合场景上限')
    try {
      const sha256 = await verifyBytes(createReadStream(source), { bytes: stat.size, sha256: dependency.sha256 }, signal,
        destination ? path.join(destination, path.posix.basename(dependency.path)) : undefined)
      checked.push({ path: dependency.path, sha256 })
    } catch (error) {
      signal.throwIfAborted()
      throw Error('依赖 JAR 校验失败：' + dependency.path, { cause: error })
    }
  }
  return checked
}

export async function stageGameServerBuildJar(file: string, artifact: { bytes: number; sha256: string }, signal: AbortSignal, destination?: string) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== artifact.bytes || stat.size < 1 || stat.size > serverDependencyLimits.fileBytes) {
    throw Error('项目构建 JAR 文件缺失、已变化或超过容量限制')
  }
  try { await verifyBytes(createReadStream(file), artifact, signal, destination) }
  catch (error) {
    signal.throwIfAborted()
    throw Error('项目构建 JAR SHA-256 校验失败', { cause: error })
  }
}

export async function stageGameServerDataPack(projectRoot: string, relative: string, destination: string | undefined, signal: AbortSignal) {
  const source = await scopedFilePath(projectRoot, relative)
  const meta = await scopedFilePath(source, 'pack.mcmeta')
  const metaStat = await fs.lstat(meta)
  if (!metaStat.isFile() || metaStat.size > 256 * 1024) throw Error('数据包缺少有效的 pack.mcmeta')
  const pack = JSON.parse(await fs.readFile(meta, 'utf8')).pack
  if (!pack || !Object.hasOwn(pack, 'description') || !Number.isInteger(pack.pack_format) || pack.pack_format < 1) {
    throw Error('数据包的 pack.mcmeta 格式无效')
  }
  let bytes = 0
  let entries = 0
  const manifest: [string, string][] = []
  async function copy(directory: string, target: string, depth: number) {
    if (depth > 32) throw Error('数据包目录层数超过上限')
    signal.throwIfAborted()
    if (destination) await fs.mkdir(target, { recursive: true })
    const sourceDirectory = await fs.opendir(directory)
    for await (const entry of sourceDirectory) {
      signal.throwIfAborted()
      if (++entries > 1500) throw Error('数据包文件和目录超过 1500 项')
      const file = path.join(directory, entry.name)
      const output = path.join(target, entry.name)
      const stat = await fs.lstat(file)
      if (stat.isDirectory()) {
        await copy(file, output, depth + 1)
      } else {
        if (!stat.isFile() || stat.nlink !== 1) throw Error('数据包只能包含普通文件与目录')
        bytes += stat.size
        if (bytes > 32 * mib) throw Error('数据包超过 32 MiB')
        const sha256 = await verifyBytes(createReadStream(file), { bytes: stat.size }, signal, destination ? output : undefined)
        manifest.push([path.relative(source, file).split(path.sep).join('/'), sha256])
      }
    }
  }
  await copy(source, destination ?? '', 0)
  manifest.sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1)
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex')
}
