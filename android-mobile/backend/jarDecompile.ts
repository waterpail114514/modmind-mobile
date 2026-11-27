import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { archiveRead, strictArchiveFingerprintInfo, strictArchiveRead } from '../../src/main/archiveInspection'
import { verifiedDownload } from '../../src/main/downloadService'
import { spawnManaged, terminateProcessTree } from '../../src/main/processTree'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { renderDecompileTerms, seedProjectFromDecompiledSources, DECOMPILE_TERMS_VERSION, DECOMPILE_PROVENANCE_COPY } from '../../feature-plugins/decompile/src/main/decompileModuleExport'
import { redactDiagnosticText } from '../../src/shared/redactDiagnosticText'
import { jarSourceLimits as limits, vineflowerTool as tool, type JarSourceCursor, type JarSourceLine, type JarSourceResult } from '../shared/jarSources'
import { mobileFabricTarget } from '../shared/fabricTargets'
import { maxUploadedJarEntries } from '../shared/uploadedJar'
import { loadJar } from './uploadedJar'
import type { MobileWorkspace } from './workspace'

type Attachment = { path: string; revision: string }
type SourceQuery = Attachment & JarSourceCursor & { entry?: string; query?: string }
type Jar = Awaited<ReturnType<typeof loadJar>>
type SourceEntry = { path: string; size: number }
type SourceProject = { kind?:string;name?:string;id: string; path: string; loader: string; minecraftVersion: string }
const retention = limits.cacheDays * 86_400_000
const maxSourceEntries = 2048 // ZIP can contain explicit directories and the empty manifest.
const cacheName = /^[a-f0-9-]{36}-[a-f0-9]{64}\.zip$/
const vineflowerArgs = ['--file', '--skip-extra-files=true', '--thread-count=2', '--kt-enable=false', '--log-level=ERROR']

async function adoptionTarget(project: SourceProject, jar: Jar, signal: AbortSignal) {
  const descriptors = jar.index.descriptors
  if (!mobileFabricTarget(project.loader, project.minecraftVersion) || !descriptors.includes('fabric.mod.json') ||
    descriptors.some(descriptor => descriptor !== 'fabric.mod.json' && descriptor !== 'META-INF/MANIFEST.MF')) return
  try {
    const content = await strictArchiveRead(jar.target, 'fabric.mod.json', 16 * 1024, maxUploadedJarEntries, signal)
    const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content))
    if (typeof manifest?.id === 'string' && /^[a-z][a-z0-9_-]{1,63}$/.test(manifest.id)) {
      return { minecraftVersion: project.minecraftVersion, termsVersion: DECOMPILE_TERMS_VERSION }
    }
  } catch { signal.throwIfAborted() }
}

async function verifyFile(file: string, expected: { bytes: number; sha256: string }, signal: AbortSignal, destination?: string) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size !== expected.bytes) throw Error('文件容量与已确认的来源不符')
  const digest = createHash('sha256')
  const stream = createReadStream(file, { end: expected.bytes - 1, signal })
  if (destination) {
    const hashing = new Transform({ transform(chunk, _encoding, callback) { digest.update(chunk); callback(null, chunk) } })
    await pipeline(stream, hashing, createWriteStream(destination, { flags: 'wx' }), { signal })
  } else {
    for await (const chunk of stream) digest.update(chunk)
  }
  if (digest.digest('hex') !== expected.sha256) throw Error('文件 SHA-256 校验失败')
}

const ineligible = (jar: Jar) => {
  if (!jar.index.summary.classEntries) return 'JAR 没有 Java 类文件'
  if (jar.source.bytes > limits.inputBytes || jar.index.summary.classEntries > limits.classes ||
      jar.index.entries.reduce((sum, entry) => sum + entry.size, 0) > limits.expandedInputBytes) {
    return '源码研究支持 16 MiB 以内、至多 512 个类、条目解压总量不超过 32 MiB 的 JAR'
  }
}

async function sourceEntries(zip: string, signal?: AbortSignal): Promise<SourceEntry[]> {
  const all = await strictArchiveFingerprintInfo(zip, maxSourceEntries, signal)
  const sources = all.filter(entry => entry.path.endsWith('.java'))
  if (!sources.length) throw Error('Vineflower 未生成可读的 Java 源码')
  if (sources.length > limits.sources || all.some(entry => entry.size > limits.sourceBytes) ||
      all.reduce((sum, entry) => sum + entry.size, 0) > limits.outputBytes) throw Error('反编译输出超过源码容量上限')
  return sources.map(({ path, size }) => ({ path, size })).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}

async function readSource(zip: string, entry: string, signal?: AbortSignal) {
  const raw = await strictArchiveRead(zip, entry, limits.sourceBytes, maxSourceEntries, signal)
  if (raw.includes(0)) throw Error('反编译输出不是有效的 Java 文本')
  return redactDiagnosticText(new TextDecoder('utf-8', { fatal: true }).decode(raw)).replace(/\r\n?/g, '\n').split('\n')
}

function visibleLine(text: string, line: number): JarSourceLine {
  const snippet = text.slice(0, 500).replace(/[\uD800-\uDBFF]$/, '')
  return { line, text: snippet, ...(text.length > snippet.length ? { truncated: true } : {}) }
}

async function sourcePage(zip: string, files: SourceEntry[], input: SourceQuery, signal?: AbortSignal): Promise<NonNullable<JarSourceResult['page']>> {
  const offset = input.offset ?? 0, startLine = input.startLine ?? 1, query = input.query?.trim().toLowerCase()
  if (input.entry && (query || input.offset !== undefined)) throw Error('读取源码时请只提供条目及行号')
  if (!query && !input.entry && input.startLine !== undefined) throw Error('读取源码行号时请指定条目')
  let budget = limits.responseBytes as number
  const fits = (row: object) => (budget -= Buffer.byteLength(JSON.stringify(row)) + 1) >= 0
  if (input.entry) {
    if (!files.some(file => file.path === input.entry)) throw Error('条目不在当前反编译结果中')
    const text = await readSource(zip, input.entry, signal), lines: JarSourceLine[] = []
    let index = startLine - 1
    for (; index < text.length && lines.length < 48; index++) {
      const row = visibleLine(text[index], index + 1)
      if (!fits(row)) break
      lines.push(row)
    }
    return { kind: 'text', path: input.entry, lines, next: index < text.length ? { startLine: index + 1 } : null }
  }
  if (!query) {
    const listed: SourceEntry[] = []
    let index = offset
    for (; index < files.length && listed.length < 24 && fits(files[index]); index++) listed.push(files[index])
    return { kind: 'files', files: listed, next: index < files.length ? { offset: index } : null }
  }
  const matches: Array<JarSourceLine & { path: string }> = []
  const result: NonNullable<JarSourceResult['page']> = { kind: 'search', matches, next: null }
  const stop = Math.min(offset + 8, files.length)
  for (let i = offset; i < stop; i++) {
    const entry = files[i].path, lines = await readSource(zip, entry, signal)
    for (let j = i === offset ? startLine - 1 : 0; j < lines.length; j++) {
      if (!lines[j].toLowerCase().includes(query)) continue
      const row = { ...visibleLine(lines[j], j + 1), path: entry }
      if (matches.length >= 24 || !fits(row)) return { ...result, next: { offset: i, startLine: j + 1 } }
      matches.push(row)
    }
  }
  return { ...result, next: stop < files.length ? { offset: stop } : null }
}

async function runVineflower(java: string, javaHome: string, stage: string, signal: AbortSignal) {
  const deadline = AbortSignal.timeout(limits.timeSeconds * 1000)
  const outputLimit = new AbortController()
  const combined = AbortSignal.any([signal, deadline, outputLimit.signal])
  combined.throwIfAborted()
  const env: NodeJS.ProcessEnv = { ...process.env, JAVA_HOME: javaHome }
  // Don't let inherited Java launch options add agents or classpaths.
  delete env.JAVA_TOOL_OPTIONS
  delete env._JAVA_OPTIONS
  delete env.JDK_JAVA_OPTIONS
  const child = spawnManaged(java, ['-Xmx256m', '-XX:ActiveProcessorCount=2', '-Djava.io.tmpdir=.', '-jar', 'tool.jar',
    ...vineflowerArgs, 'input.jar', 'output.zip'],
  { cwd: stage, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const result = new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  let loggedError = false
  child.stdout?.on('data', (chunk: Buffer) => { if (chunk.includes('ERROR:')) loggedError = true })
  child.stderr?.resume()
  let terminating: Promise<void> | undefined
  const stop = () => { terminating = terminateProcessTree(child); void terminating.catch(() => undefined) }
  combined.addEventListener('abort', stop, { once: true })
  if (combined.aborted) stop()
  const monitor = setInterval(() => {
    void fs.stat(path.join(stage, 'output.zip')).then(stat => {
      if (stat.size > limits.outputBytes) outputLimit.abort(Error('反编译输出超过 16 MiB'))
    }, () => undefined)
  }, 200)
  try {
    const code = await result
    signal.throwIfAborted()
    if (deadline.aborted) throw Error('反编译已达到 90 秒上限')
    outputLimit.signal.throwIfAborted()
    if (code !== 0 || loggedError) throw Error('Vineflower 未能完整还原此 JAR 的类文件')
  } finally {
    clearInterval(monitor)
    combined.removeEventListener('abort', stop)
    if (terminating) await terminating
  }
}

export class MobileJarDecompile {
  private readonly closing = new AbortController()
  private readonly root: string
  private running?: Promise<unknown>

  constructor(root: string, private readonly javaHome?: string) { this.root = path.join(root, 'jar-research-v' + tool.version) }

  private get scratch() { return path.join(this.root, 'scratch') }
  private get cache() { return path.join(this.root, 'cache') }
  private get binary() { return path.join(this.root, 'vineflower.jar') }
  private output(project: string, jar: Jar) { return path.join(this.cache, project + '-' + jar.source.sha256 + '.zip') }

  get cachePaths() { return [this.scratch, this.cache, this.binary] }

  async clearCache() {
    if (this.running) throw Error('请先结束 JAR 反编译')
    for (const entry of this.cachePaths) await fs.rm(entry, {recursive: true, force: true})
  }

  async initialize() {
    // Only this service writes to its scratch directory.
    await fs.rm(this.scratch, { recursive: true, force: true })
    await this.prune(limits.cacheEntries)
  }

  async clearProject(project: string) {
    const names = await this.cacheNames()
    await Promise.all(names.filter(name => name.startsWith(project + '-')).map(name => fs.rm(path.join(this.cache, name), { force: true })))
  }

  private async cacheNames() {
    return (await fs.readdir(this.cache).catch(error => { if (error.code === 'ENOENT') return []; throw error })).filter(name => cacheName.test(name))
  }

  private async prune(keep: number, preserve?: string) {
    const names = await this.cacheNames()
    const files = await Promise.all(names.map(async name => {
      const file = path.join(this.cache, name)
      return { file, stat: await fs.lstat(file).catch(() => undefined) }
    }))
    files.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0))
    for (const { file, stat } of files) {
      if (file === preserve) continue
      if (!stat?.isFile() || stat.size > limits.outputBytes || Date.now() - stat.mtimeMs >= retention || keep <= 0) {
        await fs.rm(file, { force: true })
      } else keep--
    }
  }

  private async cached(zip: string, signal: AbortSignal) {
    const stat = await fs.lstat(zip).catch(error => { if (error.code === 'ENOENT') return; throw error })
    if (!stat?.isFile() || stat.size > limits.outputBytes || Date.now() - stat.mtimeMs >= retention) return
    const files = await sourceEntries(zip, signal).catch(() => { signal.throwIfAborted(); return undefined })
    if (files) return { stat, files }
  }

  private async toolPrepared(signal: AbortSignal) {
    return verifyFile(this.binary, tool, signal).then(() => true, () => { signal.throwIfAborted(); return false })
  }

  async query(project: SourceProject, input: SourceQuery, owner?: AbortSignal): Promise<JarSourceResult> {
    const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(15_000), ...(owner ? [owner] : [])])
    const jar = await loadJar(project.path, input, signal)
    const zip = this.output(project.id, jar), cache = await this.cached(zip, signal)
    const result: JarSourceResult = { source: jar.source, tool, toolPrepared: await this.toolPrepared(signal), unavailable: ineligible(jar) }
    if (cache) {
      const { files, stat } = cache
      result.cache = { bytes: stat.size, files: files.length, expiresAt: new Date(stat.mtimeMs + retention).toISOString() }
      const target = await adoptionTarget(project, jar, signal)
      if (target) result.adoption = { ...target, terms: renderDecompileTerms(path.posix.basename(jar.source.path)),moduleSupported:project.kind==='modpack'&&project.loader==='fabric'&&project.minecraftVersion==='1.21.1' }
      result.page = await sourcePage(zip, files, input, signal)
    }
    await jar.confirm()
    return result
  }

  async adopt(workspace: MobileWorkspace, project: SourceProject, input: Attachment & { sha256: string; termsVersion: string;asModule?:boolean },
    owner: AbortSignal, origin: 'user-workspace' | 'ai-action', phase: (text: string) => void) {
    const signal = AbortSignal.any([this.closing.signal, owner, AbortSignal.timeout(60_000)])
    return withProjectMutation(project.path, async () => {
      const jar = await loadJar(project.path, input, signal)
      if (jar.source.sha256 !== input.sha256) throw Error('JAR 的 SHA-256 已变化，请重新检查来源')
      const target = await adoptionTarget(project, jar, signal)
      if (!target || input.termsVersion !== target.termsVersion) throw Error('请选择受支持的 Fabric 源码结果并重新确认当前条款')
      const zip = this.output(project.id, jar), cached = await this.cached(zip, signal)
      if (!cached) throw Error('源码缓存已失效，请重新反编译')
      const space = await fs.statfs(this.root, { bigint: true })
      if (space.bavail * space.bsize < BigInt(cached.files.reduce((total, entry) => total + entry.size, 0) * 2 + 1024 ** 2)) throw Error('可用空间不足，无法创建源码工程')
      await fs.mkdir(this.scratch, { recursive: true })
      const stage = await fs.mkdtemp(path.join(this.scratch, 'adopt-'))
      try {
        const sourcesDirectory = path.join(stage, 'sources')
        await fs.mkdir(sourcesDirectory)
        phase('复制已验证的 Java 源码')
        for (const entry of cached.files) {
          signal.throwIfAborted()
          const destination = await scopedFilePath(sourcesDirectory, entry.path)
          const bytes = await archiveRead(zip, entry.path, limits.sourceBytes)
          if (bytes.includes(0) || bytes.length !== entry.size) throw Error('反编译输出不是有效的 Java 文本')
          new TextDecoder('utf-8', { fatal: true }).decode(bytes)
          await fs.mkdir(path.dirname(destination), { recursive: true })
          await fs.writeFile(destination, bytes, { flag: 'wx', signal })
        }
        const sourceFileName = path.posix.basename(jar.source.path)
        const namespace = 'source_' + jar.source.sha256.slice(0, 12)
        const name = sourceFileName.replace(/[\x00-\x1f<>:"/\\|?*]/g, '_').replace(/\.jar$/i, '').slice(0, 80) + ' 源码'
        await jar.confirm()
        phase('创建独立源码工程')
        if(input.asModule){
          if(project.kind!=='modpack'||project.loader!=='fabric'||project.minecraftVersion!=='1.21.1')throw Error('源码模块支持当前 Fabric 1.21.1 整合包')
          const module=await workspace.addModule(project.id,{name,namespace,side:'both'},async(directory,pack)=>{
            const metadata={...pack,path:directory,name,namespace,kind:'mod' as const};await workspace.seedTemplate(metadata)
            for(const entry of cached.files)if(await fs.stat(path.join(directory,'src/main/java',entry.path)).catch(()=>null))throw Error('源码与受管入口重名，请先创建独立源码工程')
            await seedProjectFromDecompiledSources({ projectPath: directory, jarName: sourceFileName, sourcesDirectory,
              provenance: { schemaVersion: 1, sourceSha256: jar.source.sha256, sourceFileName, sourceSize: jar.source.bytes,
                createdAt: cached.stat.mtime.toISOString(), engine: 'vineflower', engineVersion: tool.version, engineArgs: vineflowerArgs,
                obfuscationHint: 'unknown', readOnly: true },
              acknowledgement: { acceptedAt: new Date().toISOString(), sourceJarSha256: jar.source.sha256, sourceFileName, origin } })
            return metadata
          });return {project:{id:project.id,name:project.name},module,source:jar.source,sourceProjectId:project.id,fileCount:cached.files.length,provenancePath:module.path+'/'+DECOMPILE_PROVENANCE_COPY,buildReady:false}
        }
        const created = await workspace.create({ name, namespace, kind: 'mod', loader: 'fabric', minecraftVersion: target.minecraftVersion }, {
          staging: path.join(stage, 'project'), signal, seed: async directory => {
            await seedProjectFromDecompiledSources({ projectPath: directory, jarName: sourceFileName, sourcesDirectory,
              provenance: { schemaVersion: 1, sourceSha256: jar.source.sha256, sourceFileName, sourceSize: jar.source.bytes,
                createdAt: cached.stat.mtime.toISOString(), engine: 'vineflower', engineVersion: tool.version, engineArgs: vineflowerArgs,
                obfuscationHint: 'unknown', readOnly: true },
              acknowledgement: { acceptedAt: new Date().toISOString(), sourceJarSha256: jar.source.sha256, sourceFileName, origin } })
            await fs.appendFile(path.join(directory, 'README.md'), '\n此工程可编辑 Java 源码。需要补齐构建配置、游戏映射、资源和依赖后才能构建。\n', 'utf8')
            await jar.confirm()
          }
        })
        return { project: created, source: jar.source, sourceProjectId: project.id, fileCount: cached.files.length,
          provenancePath: DECOMPILE_PROVENANCE_COPY, buildReady: false }
      } finally {
        await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined)
      }
    })
  }

  run(project: string, root: string, input: Attachment & { allowDownload?: true }, owner: AbortSignal, phase: (text: string) => void) {
    const signal = AbortSignal.any([this.closing.signal, owner, AbortSignal.timeout(120_000)])
    const running = this.prepare(project, root, input, signal, phase)
    this.running = running
    void running.finally(() => { if (this.running === running) this.running = undefined }).catch(() => undefined)
    return running
  }

  async dispose() {
    this.closing.abort(Error('ModMind 正在结束本地操作'))
    await this.running?.catch(() => undefined)
  }

  private async prepare(project: string, root: string, input: Attachment & { allowDownload?: true }, signal: AbortSignal, phase: (text: string) => void) {
    const jar = await loadJar(root, input, signal), zip = this.output(project, jar)
    const unavailable = ineligible(jar)
    if (unavailable) throw Error(unavailable)
    if (await this.cached(zip, signal)) {
      await jar.confirm()
      return { source: jar.source, tool, reused: true }
    }
    const javaHome = this.javaHome || process.env.JAVA_HOME
    if (!javaHome) throw Error('找不到 ModMind 的 Java 21 运行时')
    const java = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
    const release = await fs.readFile(path.join(javaHome, 'release'), 'utf8').catch(() => '')
    if (!/^JAVA_VERSION="21(?:[.\-+][^"]*)?"$/m.test(release.replace(/\r/g, ''))) throw Error('此操作需要 ModMind 的 Java 21 运行时')
    await fs.access(java)
    if (process.platform === 'android') {
      const space = await fs.statfs(path.dirname(this.root), { bigint: true })
      if (space.bavail * space.bsize < 4n * 1024n ** 3n) throw Error('可用空间低于 4 GiB，已停止 JAR 反编译')
    }
    await fs.mkdir(this.scratch, { recursive: true })
    await fs.mkdir(this.cache, { recursive: true })
    const stage = await fs.mkdtemp(path.join(this.scratch, 'run-'))
    try {
      const inputJar = path.join(stage, 'input.jar'), runner = path.join(stage, 'tool.jar'), output = path.join(stage, 'output.zip')
      phase('校验 JAR 和反编译组件')
      await verifyFile(jar.target, jar.source, signal, inputJar)
      await jar.confirm()
      if (!await this.toolPrepared(signal)) {
        if (!input.allowDownload) throw Error('请在源码研究中确认准备 Vineflower')
        phase('下载并校验 Vineflower')
        const downloaded = path.join(stage, 'download.jar')
        await verifiedDownload.download({ sources: [{ id: 'maven-central', label: 'Maven Central', url: tool.url }],
          destination: downloaded, expectedHash: { algorithm: 'sha256', value: tool.sha256 }, maxBytes: tool.bytes,
          validateUrl: url => { if (url.href !== tool.url) throw Error('反编译组件下载地址无效') },
          timeoutMs: 25_000, retriesPerSource: 1, trackActivity: false, signal })
        await verifyFile(downloaded, tool, signal)
        signal.throwIfAborted()
        await fs.rename(downloaded, this.binary)
      }
      await verifyFile(this.binary, tool, signal, runner)
      phase('反编译 Java 类')
      await runVineflower(java, javaHome, stage, signal)
      const stat = await fs.lstat(output).catch(() => null)
      if (!stat?.isFile() || stat.size > limits.outputBytes) throw Error('反编译输出缺失或超过 16 MiB')
      const files = await sourceEntries(output, signal)
      await this.prune(limits.cacheEntries - 1, zip)
      await jar.confirm()
      await fs.rename(output, zip)
      return { source: jar.source, tool, bytes: stat.size, files: files.length, reused: false }
    } finally {
      await fs.rm(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
  }
}
