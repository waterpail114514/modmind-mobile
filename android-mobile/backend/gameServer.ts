import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { IncomingMessage } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { withProjectMutation } from '../../src/main/projectMutation'
import { spawnManaged, terminateProcessTree } from '../../src/main/processTree'
import { assertManagedPath } from './filePolicy'
import { gameServerBuildCandidates, resolveGameServerBuild } from './gameServerBuild'
import { readGameTestReport } from './gameServerGameTest'
import { checkGameServerResources, fabricServerClasspath, fabricServerFootprint, installGameServerCore, installPinnedServerFile, stageGameServerDataPack, stageGameServerDependencies, verifyGameServerCore, verifyGameServerUpload, verifyPinnedServerFile } from './gameServerFiles'
import { observationCommands, observationFacts } from './gameServerObservation'
import { stageGameServerPack } from './gameServerPack'
import { paperBuildCandidates, requirePaperProject, stagePaperPlugin } from './gameServerPaper'
import { isLocalProtocolAuth, prepareProtocolIdentity, protocolAuthArguments, readProtocolEvidence } from './gameServerProtocol'
import type { MobileServerPack } from './serverPack'
import { androidServerJavaProfile, fabricGameTestLibraries, fabricProfileSource, fabricServerLibraries, fabricServerVersion, officialServerCore, officialServerCoreFor, officialProjectServerCore, supportedServerCores, serverControlModes, serverDependencyLimits, serverJavaProfile, serverProfiles, type OfficialServerCore, type MobileProtocolState, type MobileServerBuildArtifact, type MobileServerControl, type MobileServerControlMode, type MobileServerCore,
  type MobileServerDependency, type MobileServerIsolatedResult, type MobileServerJavaProfile, type MobileServerLog, type MobileServerObservation, type MobileServerPreparation, type MobileServerProfile,
  serverProtocolProfileFor, type MobileServerSavedScenario, type MobileServerScenarioInput, type MobileServerScenarioResult, type MobileServerStartOptions,
  type MobileServerState, type MobileServerStep, type MobileServerStepResult } from '../shared/gameServer'
import type { MobileWorkspace } from './workspace'
import { androidJavaThermalArguments } from '../shared/androidJavaThermal'
import { officialPaperCore, paperCommandPattern, type MobilePaperArtifact, type MobilePaperReport, type MobilePaperRunInput, type MobilePaperState } from '../shared/serverPlugin'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const startupMs = 120_000
const paperBase = supportedServerCores[0]
const maximumLogs = 128
const readyLine = /Done \([\d.]+s\)! For help, type "help"/
const commandError = /(?:Unknown or incomplete command|Incorrect argument for command)/
const tickReply = /^\[[^\]]+\] \[Server thread\/INFO\]: (The game is frozen|The game is running normally|The game is running, but can't keep up with the target tick rate)$/
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 512)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const sessionMarker = (id: string) => '-Dmodmind.mobile.serverSession=' + id
const isProcHost = process.platform === 'android' || process.platform === 'linux'

type Workspace = Pick<MobileWorkspace, 'options' | 'project' | 'artifactFile' | 'taskList'>
type Project = Awaited<ReturnType<Workspace['project']>>
type CoreSource = { relative: string; sha256?: string } | { name: string; stream: NodeJS.ReadableStream }
type Active = {
  state: MobileServerState
  controller: AbortController
  directory: string
  finished: Promise<void>
  child?: ChildProcessWithoutNullStreams
  closed?: Promise<void>
  shutdown?: Promise<void>
  requestedStop: boolean
  sequence: number
  commandBusy: boolean
  consoleWork?: Promise<unknown>
  controlPending?: boolean
  automation?: AbortController
  isolatedRevision?: string
  dataPackSha256?: string
  buildArtifact?: MobileServerBuildArtifact
  packRevision?: string
  protocolIdentity?: Awaited<ReturnType<typeof prepareProtocolIdentity>>
  paperInput?: MobilePaperRunInput
  statePath?: string
  stateWrite?: Promise<void>
}

const versionedFile = (name: string, version: OfficialServerCore['version']) =>
  version === officialServerCore.version ? name + '.json' : name + '-' + version + '.json'
const stateFileName = (mode: { gameTest?: unknown; protocol?: unknown; paper?: unknown }, version: OfficialServerCore['version']) =>
  mode.paper ? 'paper-133.json' : mode.protocol ? versionedFile('protocol', version) : mode.gameTest ? 'gametest.json' : versionedFile('state', version)
const interruptScenario = (result: MobileServerScenarioResult | undefined, status: 'stopped' | 'interrupted', reason: string) =>
  result?.status === 'running' ? { ...result, status, message: reason } : result

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T }
  catch (error) { if (missing(error)) return undefined; throw error }
}

async function writeJson(file: string, data: unknown) {
  const temporary = file + '.pending'
  try {
    await fs.writeFile(temporary, JSON.stringify(data), { flag: 'w', mode: 0o600 })
    await fs.rename(temporary, file)
  } finally { await fs.rm(temporary, { force: true }) }
}

async function unusedPort() {
  const listener = net.createServer()
  return new Promise<number>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', () => {
      const port = (listener.address() as net.AddressInfo).port
      listener.close(error => error ? reject(error) : resolve(port))
    })
  })
}

function validateStep(input: MobileServerStep): Required<MobileServerStep> {
  if (!input || typeof input.command !== 'string' || !input.command.trim() || input.command.length > 1000 || /[\x00-\x1f]/.test(input.command)) {
    throw Error('请填写单行服务端命令')
  }
  const command = input.command.trim().replace(/^\//, '')
  if (!command || /^(?:minecraft:)?stop(?:\s|$)/i.test(command)) throw Error('停止服务端请使用会话的停止操作')
  const expect = input.expect ?? []
  if (!Array.isArray(expect) || expect.length > 8 || expect.some(value => typeof value !== 'string' || !value.trim() || value.length > 160 || /[\r\n]/.test(value))) {
    throw Error('日志断言最多 8 条，每条最多 160 字')
  }
  const timeoutMs = input.timeoutMs ?? 5000
  if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 10000) throw Error('命令超时需要在 500–10000 毫秒之间')
  return { command, expect: [...expect], timeoutMs }
}

function validateSteps(input: MobileServerStep[]) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 12) throw Error('场景需要 1–12 个命令步骤')
  const steps = input.map(validateStep)
  if (steps.reduce((total, step) => total + step.timeoutMs, 0) > 90_000) throw Error('场景命令总时限不能超过 90 秒')
  return steps
}

function validateDependencies(selected: { path: string; sha256?: string }[], profile: MobileServerProfile) {
  if (!Array.isArray(selected) || selected.length > serverDependencyLimits.count) throw Error('一个场景最多可选 8 个依赖 JAR')
  if (selected.length && profile !== 'fabric') throw Error('只有 Fabric 场景支持添加模组 JAR')
  const seen = new Set<string>()
  return selected.map(item => {
    const relative = assertManagedPath(item.path)
    const name = path.posix.basename(relative).toLowerCase()
    if (!/^mods\/[^/]+\.jar$/i.test(relative) || seen.has(name)) throw Error('依赖必须是 mods 目录中名称各不相同的项目 JAR')
    seen.add(name)
    if (item.sha256 !== undefined && !/^[a-f0-9]{64}$/.test(item.sha256)) throw Error('依赖 SHA-256 格式无效')
    return { path: relative, sha256: item.sha256 }
  })
}

export class MobileGameServer {
  resource?:<T>(projectId:string,signal:AbortSignal,work:()=>Promise<T>)=>Promise<T>
  private root: string
  private active?: Active
  private preparation?: { projectId: string; controller: AbortController; finished: Promise<unknown> }
  private disposed = false
  private recoveryError?: string
  private readonly checkResources: (root: string) => Promise<void>
  private readonly javaProfile: MobileServerJavaProfile

  constructor(private readonly workspace: Workspace, private readonly options: {
    canStart?: () => boolean
    checkResources?: (root: string) => Promise<void>
    androidRuntime?: boolean
    serverPack?: MobileServerPack
    protocolModule?: string
  } = {}) {
    this.root = path.join(workspace.options.root, 'game-server')
    this.checkResources = options.checkResources ?? checkGameServerResources
    const android = options.androidRuntime ?? (process.platform === 'android' || process.env.MODMIND_MOBILE_BOOT === '1')
    this.javaProfile = android ? androidServerJavaProfile : serverJavaProfile
  }

  get busy() { return Boolean(this.active || this.preparation) }
  private coreFile(core: OfficialServerCore) { return path.join(this.root, 'server-' + core.version + '.jar') }
  private libraryDirectory(core: OfficialServerCore) { return path.join(this.root, 'bundler-' + core.version) }
  private get fabricDirectory() { return path.join(this.root, 'fabric-' + fabricServerVersion) }
  private get gameTestDirectory() { return path.join(this.root, 'gametest-1.21.1') }
  private get paperFile() { return path.join(this.root, officialPaperCore.fileName) }
  private get activeFile() { return path.join(this.root, 'active.json') }
  private get packDirectory() { return path.join(this.root, 'pack-deploy') }
  get cachePaths() { return [...supportedServerCores.flatMap(core => [this.coreFile(core), this.coreFile(core) + '.pending', this.libraryDirectory(core)]),
    this.fabricDirectory, this.packDirectory, this.gameTestDirectory, this.paperFile, this.paperFile + '.pending'] }

  async clearCache() {
    this.requireAvailable()
    for (const file of this.cachePaths) {
      const scoped = await scopedFilePath(this.root, path.basename(file))
      await fs.rm(scoped, { recursive: true, force: true })
    }
  }

  async initialize() {
    this.root = await scopedFilePath(this.workspace.options.root, 'game-server')
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    try {
      const marker = await readJson<{ sessionId: string; projectId: string; gameTest?: boolean; protocol?: boolean; paper?: boolean; version?: string }>(this.activeFile)
      if (!marker) return
      if (!uuid.test(marker.sessionId) || !uuid.test(marker.projectId)) throw Error('上次服务端会话标识无效')
      const core = officialServerCoreFor(marker.version ?? officialServerCore.version)
      if (!core) throw Error('上次服务端会话版本无效')
      await this.reapOrphan(marker.sessionId, core, marker.paper === true)
      const projectDirectory = await this.projectDirectory(marker.projectId)
      const statePath = path.join(projectDirectory, stateFileName(marker, core.version))
      const previous = await readJson<MobileServerState>(statePath)
      if (previous?.sessionId === marker.sessionId && !previous.endedAt) {
        await writeJson(statePath, { ...previous, stage: 'interrupted', running: false, endedAt: new Date().toISOString(),
          lastScenario: interruptScenario(previous.lastScenario, 'interrupted', '上次场景已中断'),
          message: marker.paper ? '上次 Paper 测试已中断' : marker.protocol ? '上次协议测试已中断' : marker.gameTest ? '上次 GameTest 已中断' : '上次服务端已中断，重新启动会使用独立世界' })
      }
      await fs.rm(await scopedFilePath(this.root, 'session-' + marker.sessionId), { recursive: true, force: true })
      await fs.rm(this.activeFile, { force: true })
    } catch (error) { this.recoveryError = '无法确认上次服务端已结束：' + message(error) }
  }

  private async reapOrphan(id: string, core: OfficialServerCore, paper: boolean) {
    if (!isProcHost) return
    const uid = process.getuid?.()
    const processes = await fs.readdir('/proc')
    const owns = async (pid: string) => {
      try {
        const root = '/proc/' + pid
        if (uid === undefined || (await fs.stat(root)).uid !== uid) return false
        const argv = (await fs.readFile(root + '/cmdline', 'utf8')).split('\0')
        const file = paper ? this.paperFile : this.coreFile(core)
        return argv.includes(sessionMarker(id)) && (argv.includes(file) || argv.includes('-Dfabric.gameJarPath=' + file))
      } catch (error) {
        if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
        throw error
      }
    }
    const victims: string[] = []
    for (const pid of processes) {
      if (/^\d+$/.test(pid) && await owns(pid)) {
        victims.push(pid)
        try { process.kill(Number(pid), 'SIGKILL') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
      }
    }
    const deadline = Date.now() + 2000
    for (const pid of victims) {
      while (await owns(pid)) {
        if (Date.now() >= deadline) throw Error('上次 Java 进程尚未退出')
        await delay(50)
      }
    }
  }

  private async projectDirectory(projectId: string) {
    if (!uuid.test(projectId)) throw Error('项目标识无效')
    const directory = await scopedFilePath(this.root, projectId)
    await fs.mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error })
    return directory
  }

  private async readCore(projectId: string, core: OfficialServerCore) {
    const metadata = await readJson<MobileServerCore>(path.join(await this.projectDirectory(projectId), versionedFile('core', core.version)))
    if (metadata?.version === core.version && metadata.sha256 === core.sha256 && metadata.bytes === core.bytes && metadata.javaMajor === core.javaMajor) {
      return metadata
    }
  }

  async clearProject(projectId: string) {
    if (!uuid.test(projectId)) throw Error('项目标识无效')
    if (this.active?.state.projectId === projectId || this.preparation?.projectId === projectId) {
      throw Error('请先结束该项目的服务端任务')
    }
    const directory = await scopedFilePath(this.root, projectId)
    await fs.rm(directory, { recursive: true, force: true })
    const cached = await scopedFilePath(this.root, 'pack-deploy/' + projectId)
    await fs.rm(cached, { recursive: true, force: true })
  }

  private cached(core: OfficialServerCore) {
    return fs.lstat(this.coreFile(core)).then(stat => stat.isFile() && stat.nlink === 1 && stat.size === core.bytes, () => false)
  }

  async state(projectId: string): Promise<MobileServerState> {
    const project = await this.workspace.project(projectId)
    const live = () => this.active?.state.projectId === projectId && !this.active.state.gameTest && !this.active.state.protocol && !this.active.state.paper ? this.active.state : undefined
    const active = live()
    if (active) return structuredClone(active)
    const selected = officialProjectServerCore(project)
    if (!selected) return { projectId, officialCached: false, stage: 'idle', running: false, logs: [], message: '当前项目的 Java 服务端版本暂未适配' }
    const [previous, core, officialCached] = await Promise.all([
      this.projectDirectory(projectId).then(directory => readJson<MobileServerState>(path.join(directory, versionedFile('state', selected.version)))),
      this.readCore(projectId, selected),
      this.cached(selected)
    ])
    const updated = live()
    if (updated) return structuredClone(updated)
    if (this.recoveryError) return { projectId, core, officialCached, stage: 'error', running: false, message: this.recoveryError, logs: [] }
    if (previous && previous.projectId === projectId) {
      const recover = ['preparing', 'starting', 'running', 'stopping'].includes(previous.stage)
      return { ...previous, core, officialCached, ...(recover ? { stage: 'interrupted', running: false, message: '上次服务端已中断，可重新启动',
        lastScenario: interruptScenario(previous.lastScenario, 'interrupted', '上次场景已中断') } : {}) }
    }
    return { projectId, core, officialCached, stage: 'idle', running: false, logs: [], message: core ? '服务端已准备' : '请先准备服务端核心' }
  }

  async gameTestState(projectId: string) {
    const project = await this.workspace.project(projectId)
    if (project.kind !== 'mod' || this.profileUnavailable(project, 'fabric')) return undefined
    const live = () => this.active?.state.projectId === projectId && this.active.state.gameTest ? this.active.state : undefined
    const active = live()
    if (active) return structuredClone(active)
    const previous = await readJson<MobileServerState>(path.join(await this.projectDirectory(projectId), 'gametest.json'))
    const updated = live()
    if (updated) return structuredClone(updated)
    if (previous?.projectId === projectId && previous.gameTest) return previous.endedAt ? previous
      : { ...previous, stage: 'interrupted' as const, running: false, message: '上次 GameTest 已中断' }
  }

  async gameTestPreparation(projectId: string) {
    const project = await this.workspace.project(projectId)
    const enabled = project.kind === 'mod' && !this.profileUnavailable(project, 'fabric')
    return { enabled, bytes: enabled ? await fabricServerFootprint(this.gameTestDirectory, fabricGameTestLibraries) : 0 }
  }

  async protocolState(projectId: string): Promise<MobileProtocolState> {
    const project = await this.workspace.project(projectId)
    const core = officialProjectServerCore(project)
    if (!core || !serverProtocolProfileFor(core.version) || this.profileUnavailable(project, 'vanilla') || !this.options.protocolModule) return { enabled: false }
    const live = () => this.active?.state.projectId === projectId && this.active.state.core?.version === core.version
      && this.active.state.protocol ? this.active.state : undefined
    const previous = live() ?? await readJson<MobileServerState>(path.join(await this.projectDirectory(projectId), versionedFile('protocol', core.version)))
    const current = live() ?? previous
    if (current?.projectId !== projectId || !current.protocol) return { enabled: true }
    const interrupted = current !== live() && !current.endedAt
    return { enabled: true, state: { sessionId: current.sessionId, stage: interrupted ? 'interrupted' as const : current.stage,
      message: interrupted ? '上次协议测试已中断' : current.message, startedAt: current.startedAt, endedAt: current.endedAt,
      report: current.endedAt && current.protocol.report?.version === core.version ? current.protocol.report : undefined } }
  }

  private async paperMissingBytes() {
    const paper = await fs.lstat(this.paperFile).then(stat => stat.isFile() && stat.nlink === 1 && stat.size === officialPaperCore.bytes, () => false)
    return (paper ? 0 : officialPaperCore.bytes) + (await this.cached(paperBase) ? 0 : paperBase.bytes)
  }

  async paperState(projectId: string, owner?: AbortSignal): Promise<MobilePaperState> {
    const project = await this.workspace.project(projectId)
    requirePaperProject(project)
    const signal = AbortSignal.any([AbortSignal.timeout(12_000), ...(owner ? [owner] : [])])
    const artifacts = this.busy ? [] : await withProjectMutation(project.path, () => paperBuildCandidates(this.workspace, project, signal))
    const missingBytes = await this.paperMissingBytes()
    return { core: officialPaperCore, missingBytes, ready: !missingBytes, artifacts, state: await this.paperRunState(projectId) }
  }

  async paperRunState(projectId: string): Promise<MobilePaperState['state']> {
    const live = () => this.active?.state.projectId === projectId && this.active.state.paper ? this.active.state : undefined
    const previous = live() ?? await readJson<MobileServerState>(path.join(await this.projectDirectory(projectId), 'paper-133.json'))
    const current = live() ?? previous
    if (current?.projectId !== projectId || !current.paper) return undefined
    const interrupted = current !== live() && !current.endedAt
    return { sessionId: current.sessionId, stage: interrupted ? 'interrupted' : current.stage,
      message: interrupted ? '上次 Paper 测试已中断' : current.message, startedAt: current.startedAt, endedAt: current.endedAt,
      logs: current.logs.slice(-24), attempt: current.paper.attempt, report: current.endedAt ? current.paper.report : undefined }
  }

  async preparePaper(projectId: string, owner?: AbortSignal) {
    requirePaperProject(await this.workspace.project(projectId))
    this.requireAvailable()
    owner?.throwIfAborted()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240_000), ...(owner ? [owner] : [])])
    const finished = (async () => {
      await this.checkResources(this.root)
      const core = await scopedFilePath(this.root, path.basename(this.coreFile(paperBase)))
      const paper = await scopedFilePath(this.root, officialPaperCore.fileName)
      if (!await verifyPinnedServerFile(paper, officialPaperCore, signal).then(() => true, () => false)) {
        signal.throwIfAborted()
        await installPinnedServerFile(paper, { ...officialPaperCore,
          headers: { 'user-agent': 'ModMind/1.0 (https://github.com/waterpail114514/modmind-mobile)' } }, 'Paper 组件下载：', signal)
      }
      if (!await verifyGameServerCore(core, paperBase, signal).then(() => true, () => false)) {
        signal.throwIfAborted()
        await installGameServerCore(core, undefined, paperBase, signal)
      }
      signal.throwIfAborted()
      return { ready: true, core: officialPaperCore }
    })()
    this.preparation = { projectId, controller, finished }
    try { return await finished }
    finally { this.preparation = undefined }
  }

  private requireVersion(project: Project) {
    const core = officialProjectServerCore(project)
    if (!core) throw Error('本地原版服务端支持 Minecraft Java ' + supportedServerCores.map(core => core.version).join(' / '))
    return core
  }

  private profileUnavailable(project: Project, profile: MobileServerProfile) {
    if (!officialProjectServerCore(project)) return '本地原版服务端支持 Minecraft Java ' + supportedServerCores.map(core => core.version).join(' / ')
    if (profile === 'fabric' && (project.minecraftVersion !== officialServerCore.version || project.loader !== 'fabric' || project.loaderVersion && project.loaderVersion !== fabricServerVersion)) {
      return '需要 Minecraft 1.21.1 / Fabric ' + fabricServerVersion + ' 项目'
    }
  }

  private requireProfile(project: Project, profile: MobileServerProfile) {
    if (!serverProfiles.includes(profile)) throw Error('未知的服务端运行配置')
    const unavailable = this.profileUnavailable(project, profile)
    if (unavailable) throw Error(unavailable)
  }

  async profiles(projectId: string): Promise<MobileServerPreparation[]> {
    const project = await this.workspace.project(projectId)
    const selected = officialProjectServerCore(project)
    const core = selected ?? supportedServerCores[0]
    const fabricSupported = !this.profileUnavailable(project, 'fabric')
    const [coreCached, missingFabric] = await Promise.all([selected ? this.cached(selected) : false, fabricSupported ? fabricServerFootprint(this.fabricDirectory) : 0])
    return serverProfiles.map(profile => {
      const unavailable = this.profileUnavailable(project, profile)
      const loaderBytes = profile === 'fabric' ? missingFabric : 0
      const loader: MobileServerPreparation['loader'] = profile === 'fabric' && !unavailable
        ? { version: fabricServerVersion, source: fabricProfileSource, libraries: fabricServerLibraries } : undefined
      return { profile, core, java: this.javaProfile, loader,
        enabled: !unavailable, unavailable, coreCached, loaderCached: !unavailable && loaderBytes === 0,
        coreBytes: coreCached ? 0 : core.bytes, loaderBytes, estimatedUnpackedMiB: profile === 'fabric' && !unavailable ? 82 : core.unpackedMiB }
    })
  }

  async buildCandidates(projectId: string, signal?: AbortSignal) {
    const project = await this.workspace.project(projectId)
    return withProjectMutation(project.path, () => gameServerBuildCandidates(this.workspace, project, signal))
  }

  private requireAvailable() {
    if (this.disposed) throw Error('应用正在关闭')
    if (this.recoveryError) throw Error(this.recoveryError)
    if (this.busy) throw Error('已有服务端任务，请先结束')
  }

  prepare(projectId: string, input: { file: string; sha256?: string }, signal?: AbortSignal) {
    const relative = assertManagedPath(input.file)
    if (!/\.jar$/i.test(relative)) throw Error('请选择项目内的服务端 JAR')
    return this.prepareCore(projectId, { relative, sha256: input.sha256 }, signal)
  }

  prepareOfficial(projectId: string, signal?: AbortSignal) {
    return this.prepareCore(projectId, undefined, signal)
  }

  async prepareFabric(projectId: string, owner?: AbortSignal, gameTest = false) {
    const project = await this.workspace.project(projectId)
    this.requireProfile(project, 'fabric')
    if (gameTest && project.kind !== 'mod') throw Error('GameTest 仅支持当前 Fabric 模组项目')
    this.requireAvailable()
    owner?.throwIfAborted()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000), ...(owner ? [owner] : [])])
    const finished = (async () => {
      await this.checkResources(this.root)
      const directory = await scopedFilePath(this.root, path.basename(gameTest ? this.gameTestDirectory : this.fabricDirectory))
      await fabricServerClasspath(directory, signal, true, gameTest ? fabricGameTestLibraries : fabricServerLibraries)
      return this.state(projectId)
    })()
    this.preparation = { projectId, controller, finished }
    try { return await finished }
    finally { this.preparation = undefined }
  }

  async exportFabricFiles(signal: AbortSignal) {
    const directory = await scopedFilePath(this.root, path.basename(this.fabricDirectory))
    return fabricServerClasspath(directory, signal)
  }

  importCore(projectId: string, input: { name: string; stream: NodeJS.ReadableStream }, signal?: AbortSignal) {
    if (typeof input.name !== 'string' || input.name.length > 180 || !/\.jar$/i.test(input.name) || /[\\/\x00-\x1f:]/.test(input.name)) {
      throw Error('请选择与项目版本匹配的官方 Minecraft 服务端 JAR')
    }
    const stream = input.stream instanceof IncomingMessage ? Readable.from(input.stream.iterator({ destroyOnReturn: false })) : input.stream
    return this.prepareCore(projectId, { name: input.name, stream }, signal)
  }

  private async prepareCore(projectId: string, source?: CoreSource, owner?: AbortSignal) {
    const project = await this.workspace.project(projectId)
    const expected = this.requireVersion(project)
    if (source && 'relative' in source && source.sha256 !== undefined && source.sha256.toLowerCase() !== expected.sha256) {
      throw Error('SHA-256 与官方 ' + expected.version + ' 核心不匹配')
    }
    this.requireAvailable()
    owner?.throwIfAborted()
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180_000), ...(owner ? [owner] : [])])
    const finished = (async () => {
      await this.checkResources(this.root)
      const cache = await scopedFilePath(this.root, path.basename(this.coreFile(expected)))
      const cached = await verifyGameServerCore(cache, expected, signal).then(() => true, () => false)
      signal.throwIfAborted()
      if (source && 'relative' in source) {
        await withProjectMutation(project.path, async () => {
          signal.throwIfAborted()
          const file = await scopedFilePath(project.path, source.relative)
          if (cached) await verifyGameServerCore(file, expected, signal)
          else await installGameServerCore(cache, file, expected, signal)
        })
      } else if (source) {
        if (cached) await verifyGameServerUpload(source.stream, expected, signal)
        else await installGameServerCore(cache, source.stream, expected, signal)
      } else if (!cached) await installGameServerCore(cache, undefined, expected, signal)
      signal.throwIfAborted()
      if (officialProjectServerCore(await this.workspace.project(projectId)) !== expected) throw Error('项目版本已变化，请重新准备核心')
      const fileName = source && 'relative' in source ? path.posix.basename(source.relative) : source?.name
      const core: MobileServerCore = {
        version: expected.version, javaMajor: expected.javaMajor,
        source: source ? 'file' : 'official', fileName: fileName ?? path.basename(cache),
        bytes: expected.bytes, sha256: expected.sha256
      }
      await writeJson(path.join(await this.projectDirectory(projectId), versionedFile('core', expected.version)), core)
      return this.state(projectId)
    })()
    this.preparation = { projectId, controller, finished }
    try { return await finished }
    finally { this.preparation = undefined }
  }

  async start(projectId: string, input: MobileServerStartOptions, signal?: AbortSignal): Promise<MobileServerState> {
    return this.startSession(projectId, input, signal)
  }

  private async startSession(projectId: string, input: MobileServerStartOptions, signal?: AbortSignal, saved?: MobileServerSavedScenario,
    mode?: 'gametest' | 'protocol' | MobilePaperRunInput): Promise<MobileServerState> {
    if (input.acceptEula !== true) throw Error('启动前请接受 Minecraft EULA')
    if (input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1024 || input.port > 65535)) {
      throw Error('端口需要在 1024–65535 之间')
    }
    const dataPack = input.dataPack === undefined ? undefined : assertManagedPath(input.dataPack)
    const project = await this.workspace.project(projectId)
    const paperInput = typeof mode === 'object' ? mode : undefined
    const expected = paperInput ? paperBase : this.requireVersion(project)
    const profile = input.profile ?? 'vanilla'
    if (paperInput) requirePaperProject(project)
    else this.requireProfile(project, profile)
    const gameTest = mode === 'gametest'
    const protocol = mode === 'protocol'
    if (saved && (saved.draft.minecraftVersion ?? officialServerCore.version) !== expected.version) throw Error('场景对应的项目版本已变化')
    const dependencies = validateDependencies(input.dependencies ?? [], profile).map(item => {
      if (!item.sha256) throw Error('启动前请保存并校验依赖 JAR')
      return { path: item.path, sha256: item.sha256 }
    })
    const buildArtifact = saved?.draft.buildArtifact
    const packRevision = saved?.draft.packRevision
    if (gameTest && (project.kind !== 'mod' || profile !== 'fabric' || !buildArtifact?.gameTestClasses?.length)) {
      throw Error('请在 Fabric 场景中保存声明了 fabric-gametest 的当前项目构建 JAR')
    }
    if ((dependencies.length || buildArtifact || packRevision) && input.trustDependencies !== true) throw Error('启动前请确认信任选中的模组及脚本')
    const core = paperInput ? undefined : await this.readCore(projectId, expected)
    if (paperInput ? await this.paperMissingBytes() : !core) throw Error(paperInput ? '请先准备官方 Paper 及原版组件' : '请先准备官方 ' + expected.version + ' 核心')
    const protocolProfile = protocol ? serverProtocolProfileFor(expected.version) : undefined
    if (protocol && !protocolProfile) throw Error('当前 Minecraft 版本暂未适配本地协议测试')
    const protocolIdentity = protocolProfile ? await prepareProtocolIdentity(protocolProfile, this.options.protocolModule) : undefined
    signal?.throwIfAborted()
    this.requireAvailable()
    if (this.options.canStart && !this.options.canStart()) throw Error('请先结束当前构建或文件任务')
    const sessionId = randomUUID()
    const task: Active = {
      controller: new AbortController(), directory: path.join(this.root, 'session-' + sessionId),
      requestedStop: false, sequence: 0, commandBusy: false, finished: Promise.resolve(), isolatedRevision: saved?.revision,
      dataPackSha256: saved?.draft.dataPackSha256, buildArtifact, packRevision, protocolIdentity, paperInput,
      state: { projectId, core, officialCached: true, sessionId, dataPack, profile: paperInput ? undefined : profile, dependencies, stage: 'preparing', running: false, logs: [], isolated: Boolean(saved) || protocol || Boolean(paperInput),
        ...(gameTest ? { gameTest: {} } : {}), ...(protocol ? { protocol: {} } : {}), ...(paperInput ? { paper: {} } : {}),
        ...(saved && !gameTest ? { lastScenario: { sessionId, revision: saved.revision, status: 'running', passed: false,
          totalSteps: saved.draft.steps.length, attemptedSteps: 0, steps: [] } } : {}),
        message: paperInput ? '正在准备 Paper 插件测试' : protocol ? '正在准备本地协议测试' : gameTest ? '正在准备 Fabric GameTest' : '正在准备隔离服务端', startedAt: new Date().toISOString() }
    }
    this.active = task
    const execute=()=>this.run(task, project, expected, input.port, dataPack)
    task.finished = (this.resource?this.resource(projectId,task.controller.signal,execute):execute()).catch(async error=>{Object.assign(task.state,{stage:'failed',running:false,message:error instanceof Error?error.message:String(error)});await this.checkpointState(task).catch(()=>{});if(this.active===task)this.active=undefined})
    return structuredClone(task.state)
  }

  async stop(projectId: string, sessionId?: string): Promise<MobileServerState> {
    await this.workspace.project(projectId)
    const task = this.active
    if (!task) {
      const state = await this.state(projectId)
      if (sessionId && state.sessionId !== sessionId) throw Error('服务端会话已变更')
      return state
    }
    if (task.state.gameTest || task.state.protocol || task.state.paper || task.state.projectId !== projectId || sessionId && task.state.sessionId !== sessionId) throw Error('服务端会话不属于当前项目或已变更')
    this.requestStop(task)
    await task.finished
    return this.state(projectId)
  }

  async restart(projectId: string, input: MobileServerStartOptions & {sessionId?: string}, signal?: AbortSignal) {
    if (input.acceptEula !== true) throw Error('启动前请接受 Minecraft EULA')
    await this.stop(projectId, input.sessionId)
    signal?.throwIfAborted()
    return this.start(projectId, input, signal)
  }

  async scenarioDraft(projectId: string): Promise<MobileServerSavedScenario | null> {
    const core = officialProjectServerCore(await this.workspace.project(projectId))
    return core ? await readJson<MobileServerSavedScenario>(path.join(await this.projectDirectory(projectId), versionedFile('scenario', core.version))) ?? null : null
  }

  async saveScenario(projectId: string, input: { revision: string | null; draft: MobileServerScenarioInput }, owner?: AbortSignal) {
    const project = await this.workspace.project(projectId)
    const core = this.requireVersion(project)
    const name = input.draft.name.trim()
    if (!name || name.length > 80 || /[\x00-\x1f]/.test(name)) throw Error('场景名称需要 1–80 个字')
    const { profile } = input.draft
    this.requireProfile(project, profile)
    const steps = validateSteps(input.draft.steps)
    const selected = validateDependencies(input.draft.dependencies, profile)
    if (input.draft.buildArtifact && (profile !== 'fabric' || selected.length >= serverDependencyLimits.count)) {
      throw Error('构建 JAR 需要 Fabric 配置，且计入场景模组数量上限')
    }
    const dataPack = input.draft.dataPack === undefined ? undefined : assertManagedPath(input.draft.dataPack)
    const { packRevision } = input.draft
    if (packRevision !== undefined && (!/^[a-f0-9]{64}$/.test(packRevision) || profile !== 'fabric'
      || project.kind !== 'modpack' || selected.length || dataPack || input.draft.buildArtifact)) {
      throw Error('整合包清单需要 Fabric 配置，并独立于手选模组和数据包')
    }
    const signal = AbortSignal.any([AbortSignal.timeout(30_000), ...(owner ? [owner] : [])])
    const file = path.join(await this.projectDirectory(projectId), versionedFile('scenario', core.version))
    return withProjectMutation(project.path, async () => {
      const current = await readJson<MobileServerSavedScenario>(file)
      if ((current?.revision ?? null) !== input.revision) throw Error('场景草稿已改变，请刷新后重试')
      const packDeployment = packRevision ? await this.options.serverPack?.deploymentPlan(projectId, signal) : undefined
      if (packRevision && packDeployment?.revision !== packRevision) throw Error('整合包部署清单已变化，请重新选择')
      const buildArtifact = input.draft.buildArtifact
        ? await resolveGameServerBuild(this.workspace, project, input.draft.buildArtifact, signal) : undefined
      const dependencies = await stageGameServerDependencies(project.path, selected, undefined, signal, serverDependencyLimits.totalBytes - (buildArtifact?.bytes ?? 0))
      const dataPackSha256 = dataPack ? await stageGameServerDataPack(project.path, dataPack, undefined, signal) : undefined
      const draft = { name, profile, minecraftVersion: core.version, dataPack, dataPackSha256, dependencies, buildArtifact, packRevision, packDeployment, steps }
      const revision = createHash('sha256').update(JSON.stringify(draft)).digest('hex')
      signal.throwIfAborted()
      const saved = { revision, draft }
      await writeJson(file, saved)
      return saved
    })
  }

  async reserveIsolated(projectId: string, input: { revision: string; acceptEula: boolean; trustDependencies?: boolean }, owner?: AbortSignal) {
    const saved = await this.scenarioDraft(projectId)
    if (!saved || saved.revision !== input.revision) throw Error('场景草稿已改变，请刷新后重试')
    const state = await this.startSession(projectId, { ...saved.draft, acceptEula: input.acceptEula,
      trustDependencies: input.trustDependencies }, owner, saved)
    const task = this.active!
    const sessionId = state.sessionId!
    return {
      sessionId,
      complete: async (signal: AbortSignal, phase: (text: string) => void): Promise<MobileServerIsolatedResult> => {
        let result: MobileServerScenarioResult
        try {
          phase('等待隔离服务端就绪')
          while (task.state.stage === 'preparing' || task.state.stage === 'starting') await delay(100, undefined, { signal })
          signal.throwIfAborted()
          if (task.state.stage !== 'running') throw Error(task.state.message)
          phase('正在执行已保存的命令场景')
          result = await this.executeScenario(task, validateSteps(saved.draft.steps), signal)
        } finally {
          phase('正在清理本次服务端')
          this.requestStop(task)
          await task.finished
          if (!task.state.endedAt || this.recoveryError || await fs.stat(task.directory).then(() => true, error => {
            if (missing(error)) return false
            throw error
          })) throw Error(task.state.message)
        }
        return { ...result, revision: saved.revision, profile: saved.draft.profile, cleaned: true, deployedBuild: task.state.deployedBuild,
          deployedPack: task.state.deployedPack }
      }
    }
  }

  async reserveGameTest(projectId: string, input: { revision: string; acceptEula: boolean; trustDependencies: boolean }, owner?: AbortSignal) {
    const saved = await this.scenarioDraft(projectId)
    if (!saved || saved.revision !== input.revision) throw Error('场景草稿已改变，请刷新后重试')
    await this.startSession(projectId, { ...saved.draft, dataPack: undefined, acceptEula: input.acceptEula,
      trustDependencies: input.trustDependencies }, owner, saved, 'gametest')
    const task = this.active!
    const cancel = async () => { this.requestStop(task); await task.finished }
    return { cancel, complete: async (signal: AbortSignal, phase: (text: string) => void) => {
      const abort = () => this.requestStop(task)
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      try {
        phase('正在执行 Fabric GameTest')
        await task.finished
        signal.throwIfAborted()
        const report = task.state.gameTest?.report
        if (!report || this.recoveryError || await fs.stat(task.directory).then(() => true, error => {
          if (missing(error)) return false
          throw error
        })) throw Error(task.state.message)
        return { sessionId: task.state.sessionId!, report, deployedBuild: task.state.deployedBuild }
      } finally { signal.removeEventListener('abort', abort) }
    } }
  }

  async reserveProtocol(projectId: string, acceptEula: boolean, owner?: AbortSignal) {
    await this.startSession(projectId, { profile: 'vanilla', acceptEula }, owner, undefined, 'protocol')
    const task = this.active!
    const cancel = async () => { this.requestStop(task); await task.finished }
    return { cancel, complete: async (signal: AbortSignal, phase: (text: string) => void) => {
      const abort = () => this.requestStop(task)
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      try {
        phase('正在运行原版协议测试')
        await task.finished
        signal.throwIfAborted()
        if (!task.state.protocol?.report) throw Error(task.state.message)
        return { sessionId: task.state.sessionId!, report: task.state.protocol.report }
      } finally { signal.removeEventListener('abort', abort) }
    } }
  }

  async reservePaper(projectId: string, input: MobilePaperRunInput, owner?: AbortSignal) {
    if (input.acceptEula !== true || input.trustPlugin !== true) throw Error('运行前须接受 Minecraft EULA 并确认信任该插件')
    if (!new RegExp(paperCommandPattern).test(input.command) || typeof input.expect !== 'string' || !input.expect.trim()
      || input.expect.length > 160 || /[\x00-\x1f]/.test(input.expect)) throw Error('请选择一条已声明命令并输入预期回执')
    await this.startSession(projectId, { acceptEula: input.acceptEula }, owner, undefined, input)
    const task = this.active!
    const cancel = async () => { this.requestStop(task); await task.finished }
    return { cancel, complete: async (signal: AbortSignal, phase: (text: string) => void) => {
      const abort = () => this.requestStop(task)
      if (signal.aborted) abort()
      else signal.addEventListener('abort', abort, { once: true })
      try {
        phase('正在运行隔离 Paper 插件场景')
        await task.finished
        signal.throwIfAborted()
        if (!task.state.paper?.report) throw Error(task.state.message)
        return { sessionId: task.state.sessionId!, report: task.state.paper.report }
      } finally { signal.removeEventListener('abort', abort) }
    } }
  }

  async dispose() {
    this.disposed = true
    const prep = this.preparation
    prep?.controller.abort(Error('应用正在关闭'))
    const task = this.active
    if (task) this.requestStop(task)
    await Promise.allSettled([prep?.finished, task?.finished])
  }

  private requestStop(task: Active) {
    if (task.controller.signal.aborted || task.state.stage === 'error' || task.state.stage === 'stopped') return
    task.requestedStop = true
    Object.assign(task.state, { stage: 'stopping', running: false, message: '正在停止服务端' })
    task.controller.abort(Error('服务端已停止'))
  }

  private checkpointState(task: Active) {
    const file = task.statePath!
    const snapshot = structuredClone(task.state)
    task.stateWrite = (task.stateWrite ?? Promise.resolve()).catch(() => {}).then(() => writeJson(file, snapshot))
    return task.stateWrite
  }

  private async run(task: Active, project: Project, expected: OfficialServerCore, requestedPort?: number, dataPack?: string) {
    const signal = task.controller.signal
    const state = task.state
    let resourceCheck: NodeJS.Timeout | undefined
    let wroteActive = false
    let protocolEvidence: Awaited<ReturnType<typeof readProtocolEvidence>> | undefined
    let paperEvidence: Omit<MobilePaperReport, 'cleaned'> | undefined
    let deployedPlugin: MobilePaperArtifact | undefined
    let resourceError: unknown
    let processError: Error | undefined
    try {
      task.statePath = path.join(await this.projectDirectory(project.id), stateFileName(state, expected.version))
      await this.checkpointState(task)
      await this.checkResources(this.root)
      signal.throwIfAborted()
      const vanillaFile = await scopedFilePath(this.root, path.basename(this.coreFile(expected)))
      await verifyGameServerCore(vanillaFile, expected, signal)
      const coreFile = task.paperInput ? await scopedFilePath(this.root, officialPaperCore.fileName) : vanillaFile
      if (task.paperInput) await verifyPinnedServerFile(coreFile, officialPaperCore, signal)
      const classpath = state.profile === 'fabric' ? await fabricServerClasspath(
        await scopedFilePath(this.root, path.basename(this.fabricDirectory)), signal) : undefined
      const gameTestFiles = state.gameTest ? await fabricServerClasspath(
        await scopedFilePath(this.root, path.basename(this.gameTestDirectory)), signal, false, fabricGameTestLibraries) : undefined
      const javaHome = this.workspace.options.javaHome || process.env.JAVA_HOME
      if (!javaHome) throw Error('找不到 ModMind 的 Java 运行时')
      const java = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
      const port = requestedPort ?? await unusedPort()
      state.port = port
      state.address = '127.0.0.1:' + port
      await writeJson(this.activeFile, { projectId: project.id, sessionId: state.sessionId, version: expected.version,
        ...(state.gameTest ? { gameTest: true } : {}), ...(state.protocol ? { protocol: true } : {}), ...(state.paper ? { paper: true } : {}) })
      wroteActive = true
      await fs.mkdir(task.directory, { mode: 0o700 })
      const packArgument = await withProjectMutation(project.path, async () => {
        if (task.paperInput) {
          deployedPlugin = await stagePaperPlugin(this.workspace, project, task.paperInput.artifact, signal, path.join(task.directory, 'plugins'))
          if (!deployedPlugin.commands.includes(task.paperInput.command)) throw Error('当前插件未声明所选命令')
          const cache = path.join(task.directory, 'cache')
          await fs.mkdir(cache, { mode: 0o700 })
          await verifyPinnedServerFile(vanillaFile, expected, signal, path.join(cache, 'mojang_1.21.1.jar'))
          return
        }
        if (task.packRevision) {
          const files = await this.options.serverPack?.deploymentFiles(project.id, signal)
          if (files?.plan.revision !== task.packRevision) throw Error('整合包部署清单已变化，请重新选择并保存场景')
          const cached = await scopedFilePath(this.root, 'pack-deploy')
          const { receipt, argument } = await stageGameServerPack(project.id, files, cached, task.directory, signal)
          state.deployedPack = receipt
          return argument
        }
        if (dataPack) {
          const sha256 = await stageGameServerDataPack(project.path, dataPack, path.join(task.directory, 'world', 'datapacks', 'modmind-test'), signal)
          if (task.dataPackSha256 && sha256 !== task.dataPackSha256) throw Error('数据包已改变，请重新保存场景')
        }
        const mods = path.join(task.directory, 'mods')
        const built = task.buildArtifact
          ? await resolveGameServerBuild(this.workspace, project, task.buildArtifact, signal, mods) : undefined
        await stageGameServerDependencies(project.path, state.dependencies ?? [], mods, signal, serverDependencyLimits.totalBytes - (built?.bytes ?? 0))
        if (state.gameTest && !built?.gameTestClasses?.length) throw Error('当前构建 JAR 未声明 Fabric GameTest')
        if (built) state.deployedBuild = built
      })
      if (gameTestFiles) {
        const mods = await scopedFilePath(task.directory, 'mods')
        for (const file of gameTestFiles) await fs.copyFile(file, path.join(mods, path.basename(file)), fs.constants.COPYFILE_EXCL)
      }
      // Paperclip resolves both its Mojang input and patched libraries under
      // bundlerRepoDir. Keep those in the session with the verified input JAR.
      const libraries = task.paperInput ? task.directory : await scopedFilePath(this.root, path.basename(this.libraryDirectory(expected)))
      if (!task.paperInput) await fs.mkdir(libraries, { recursive: true, mode: 0o700 })
      await fs.writeFile(path.join(task.directory, 'eula.txt'), 'eula=true\n', { flag: 'wx' })
      const configuration = [
        'server-ip=127.0.0.1', 'server-port=' + port, 'online-mode=' + !state.protocol, 'enable-rcon=false',
        'enable-query=false', 'enable-status=' + !(state.protocol || task.paperInput), 'enable-jmx-monitoring=false', 'broadcast-console-to-ops=false', 'max-players=1', 'view-distance=2',
        'simulation-distance=' + (task.paperInput ? 3 : 2), 'level-type=minecraft:flat', 'generate-structures=false', 'level-seed=1',
        'spawn-protection=0', 'spawn-animals=false', 'spawn-monsters=false', 'spawn-npcs=false', 'sync-chunk-writes=false'
      ]
      if (task.paperInput) {
        configuration.push('white-list=true', 'enforce-whitelist=true', 'allow-nether=false', 'generator-settings=' + JSON.stringify({ biome: 'minecraft:plains',
          layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:dirt', height: 2 }, { block: 'minecraft:grass_block', height: 1 }] }))
        await fs.writeFile(path.join(task.directory, 'bukkit.yml'), 'settings:\n  allow-end: false\n', { flag: 'wx' })
      }
      if (task.protocolIdentity) {
        configuration.push('enforce-secure-profile=false', 'white-list=true', 'enforce-whitelist=true', 'gamemode=creative')
        const { name, uuid } = task.protocolIdentity
        await writeJson(path.join(task.directory, 'whitelist.json'), [{ name, uuid }])
      }
      await fs.writeFile(path.join(task.directory, 'server.properties'), configuration.join('\n') + '\n', { flag: 'wx' })
      if (task.packRevision || state.gameTest || task.paperInput) await this.checkResources(this.root)
      signal.throwIfAborted()
      Object.assign(state, { stage: 'starting', message: state.gameTest ? '正在执行 Fabric GameTest' : '正在启动 Minecraft 服务端' })
      await this.checkpointState(task)
      signal.throwIfAborted()
      const profile = this.javaProfile
      const testReportPath = path.join(task.directory, 'gametest-report.xml')
      const child = spawnManaged(java, [
        '-Xms' + profile.minHeapMiB + 'm', '-Xmx' + profile.maxHeapMiB + 'm',
        ...('compilerThreads' in profile ? androidJavaThermalArguments : ['-XX:ActiveProcessorCount=' + profile.processors]),
        '-Dfile.encoding=UTF-8', '-Djava.awt.headless=true',
        '-DbundlerRepoDir=' + libraries, sessionMarker(state.sessionId!),
        ...(state.gameTest ? ['-Dfabric-api.gametest', '-Dfabric-api.gametest.report-file=' + testReportPath] : []),
        ...(task.protocolIdentity ? protocolAuthArguments(task.protocolIdentity.profile) : []),
        ...(classpath ? ['-Dfabric.gameJarPath=' + coreFile, ...(packArgument ? [packArgument] : []), '-cp', classpath.join(path.delimiter),
          'net.fabricmc.loader.impl.launch.server.FabricServerLauncher'] : ['-jar', coreFile]), 'nogui'
      ], { cwd: task.directory, env: { ...process.env, JAVA_HOME: javaHome }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      task.child = child
      child.on('error', error => { processError = error })
      child.stdin.on('error', error => { processError ??= error })
      task.closed = new Promise<void>(resolve => child.once('close', () => resolve()))
      this.observe(task, 'stdout')
      this.observe(task, 'stderr')
      let checking = false
      resourceCheck = setInterval(() => {
        if (checking || signal.aborted) return
        checking = true
        void this.checkResources(this.root).catch(error => {
          resourceError = error
          task.controller.abort(error)
        }).finally(() => { checking = false })
      }, 8000)
      resourceCheck.unref()
      if (state.gameTest) {
        const deadline = Date.now() + 180_000
        while (child.exitCode === null && child.signalCode === null) {
          if (processError) throw processError
          if (Date.now() >= deadline) throw Error('GameTest 执行超时')
          await delay(100, undefined, { signal })
        }
        await task.closed
        signal.throwIfAborted()
        const report = await readGameTestReport(testReportPath, child.exitCode, state.deployedBuild!.gameTestClasses!, state.logs.map(line => line.text))
        signal.throwIfAborted()
        state.gameTest.report = report
        Object.assign(state, { stage: report.status === 'passed' ? 'stopped' : 'error', running: false,
          message: report.status === 'passed' ? 'Fabric GameTest 已通过' : report.status === 'failed' ? 'Fabric GameTest 有失败断言' : '未取得本次有效 GameTest 报告' })
        return
      }
      const deadline = Date.now() + startupMs
      while (!state.logs.some(log => readyLine.test(log.text))) {
        if (processError) throw processError
        if (child.exitCode !== null || child.signalCode !== null) throw Error('服务端在就绪前退出')
        if (Date.now() >= deadline) throw Error('服务端启动超时')
        await delay(100, undefined, { signal })
      }
      signal.throwIfAborted()
      const remaining = deadline - Date.now()
      if (remaining <= 0) throw Error('服务端启动超时')
      const ready = await this.runStep(task, { command: task.paperInput ? 'minecraft:list' : 'list', expect: [], timeoutMs: Math.min(15_000, remaining) },
        signal, task.paperInput ? 'paper' : state.protocol ? 'private' : 'public')
      if (!ready.passed) throw Error('服务端控制台未就绪')
      signal.throwIfAborted()
      Object.assign(state, { stage: 'running', running: true, readyAt: new Date().toISOString(), message: '服务端已就绪' })
      if (task.paperInput && deployedPlugin) {
        const coreLog = state.logs.find(log => log.stream === 'stdout' && log.text.includes('Paper version 1.21.1-133-'))
        const enabled = `[${deployedPlugin.plugin}] Enabling ${deployedPlugin.plugin} v${deployedPlugin.version}`
        const enableLog = state.logs.find(log => log.stream === 'stdout' && log.text.endsWith(enabled))
        if (!coreLog || !enableLog) throw Error('未确认固定 Paper 核心或本次插件启用记录')
        state.message = '正在执行插件命令'
        const command = await this.runStep(task, { command: `${deployedPlugin.plugin.toLowerCase()}:${task.paperInput.command}`,
          expect: [task.paperInput.expect.trim()], timeoutMs: 8000 }, signal, 'paper')
        if (!command.passed || command.logs.some(log => /plugin is disabled|Unhandled exception executing command|\bCommandException\b/i.test(log.text))) {
          state.paper!.attempt = { ...command, passed: false }
          throw Error(command.message ?? '未取得已启用插件的本次命令回执')
        }
        Object.assign(state, { stage: 'stopping', running: false, message: '正在清理 Paper 测试实例' })
        await this.shutdown(task)
        signal.throwIfAborted()
        if (child.exitCode !== 0) throw Error('Paper 进程未正常退出')
        paperEvidence = { artifact: deployedPlugin, command, coreLog, enableLog, exitCode: 0 }
        return
      }
      if (task.protocolIdentity) {
        const { profile } = task.protocolIdentity
        if (!state.logs.some(log => log.stream === 'stdout' && isLocalProtocolAuth(log.text, profile))) {
          throw Error('未确认本轮协议测试的认证端点已限制在本机')
        }
        state.message = '正在核对握手、区块与移动'
        protocolEvidence = await readProtocolEvidence(task.protocolIdentity, port, (command, readSignal) =>
          this.runStep(task, { command, expect: [], timeoutMs: 4_000 }, readSignal, 'private'), (player, readSignal) => {
          const type = 'minecraft:armor_stand'
          state.message = '正在观察在场玩家与世界'
          return this.observeConsole(task, observationCommands(type, player), readSignal, type, 'protocol-player')
        }, signal)
        Object.assign(state, { stage: 'stopping', running: false, message: '正在清理协议测试世界' })
        await this.shutdown(task)
        signal.throwIfAborted()
        return
      }
      const completed = await Promise.race([task.closed.then(() => true), new Promise<false>(resolve => {
        if (signal.aborted) resolve(false)
        else signal.addEventListener('abort', () => resolve(false), { once: true })
      })])
      if (!completed || task.requestedStop) await this.shutdown(task)
      if (resourceError) throw resourceError
      if (!task.requestedStop) throw processError ?? Error('服务端进程已退出（' + String(child.exitCode ?? child.signalCode) + '）')
      Object.assign(state, { stage: 'stopped', running: false, message: '服务端已停止' })
    } catch (error) {
      const failure = resourceError ?? error
      Object.assign(state, { stage: task.requestedStop ? 'stopped' : 'error', running: false,
        message: task.requestedStop ? state.paper ? 'Paper 测试已停止' : state.protocol ? '协议测试已停止' : state.gameTest ? 'GameTest 已停止' : '服务端已停止'
          : failure instanceof DOMException && failure.name === 'TimeoutError' && state.protocol ? '协议测试等待回执超时' : message(failure) })
    } finally {
      clearInterval(resourceCheck)
      if (task.consoleWork) {
        task.controller.abort(Error(state.message))
        await task.consoleWork.catch(() => {})
      }
      let stopped = true
      try { await this.shutdown(task) }
      catch (error) {
        stopped = false
        this.recoveryError = '服务端进程未确认停止：' + message(error)
        Object.assign(state, { stage: 'error', running: false, message: this.recoveryError })
      }
      let cleaned = false
      if (stopped) {
        try {
          if (wroteActive) await fs.rm(await scopedFilePath(this.root, 'session-' + state.sessionId), { recursive: true, force: true })
          cleaned = true
        } catch (error) {
          state.message += '，清理未完成：' + message(error)
          if (state.paper) this.recoveryError = state.message
        }
      }
      if (state.protocol && protocolEvidence && cleaned && !signal.aborted) {
        state.protocol.report = { ...protocolEvidence, cleaned: true }
        Object.assign(state, { stage: 'stopped', message: '本地协议测试已通过' })
      } else if (state.protocol && state.stage === 'stopping') {
        state.stage = cleaned ? 'stopped' : 'error'
      }
      if (state.paper && paperEvidence && cleaned && !signal.aborted) {
        state.paper.report = { ...paperEvidence, cleaned: true }
        Object.assign(state, { stage: 'stopped', message: 'Paper 插件命令已验证' })
      } else if (state.paper && (state.stage === 'stopping' || !cleaned)) state.stage = cleaned ? 'stopped' : 'error'
      state.endedAt = new Date().toISOString()
      state.lastScenario = interruptScenario(state.lastScenario, task.requestedStop ? 'stopped' : 'interrupted', state.message)
      if (task.statePath) await this.checkpointState(task).catch(() => { state.message += '，记录写入失败' })
      if (stopped && wroteActive && (!state.paper || cleaned)) await fs.rm(this.activeFile, { force: true }).catch(error => { state.message += '，清理记录失败：' + message(error) })
      this.active = undefined
    }
  }

  private observe(task: Active, stream: 'stdout' | 'stderr') {
    const source = task.child![stream]
    const decoder = new StringDecoder('utf8')
    let buffered = ''
    const append = (text: string) => {
      const lines = (buffered + text).split(/\r?\n/)
      buffered = lines.pop()!.slice(-2048)
      for (const line of lines) {
        if (!line) continue
        task.state.logs.push({ seq: ++task.sequence, at: new Date().toISOString(), stream, text: line.slice(0, 2048) })
      }
      if (task.state.logs.length > maximumLogs) task.state.logs.splice(0, task.state.logs.length - maximumLogs)
    }
    source.on('data', (chunk: Buffer) => append(decoder.write(chunk)))
    source.on('end', () => append(decoder.end() + '\n'))
  }

  private shutdown(task: Active) {
    return task.shutdown ??= (async () => {
      const child = task.child
      if (!child) return
      if (child.exitCode === null && child.signalCode === null && child.stdin.writable) {
        child.stdin.end(task.paperInput ? 'minecraft:stop\n' : 'stop\n')
        const timeout = new AbortController()
        try { await Promise.race([task.closed, delay(10_000, undefined, { signal: timeout.signal, ref: false })]) }
        finally { timeout.abort() }
      }
      await terminateProcessTree(child)
    })()
  }

  private async session(projectId: string, sessionId?: string) {
    await this.workspace.project(projectId)
    const task = this.active
    if (!task || task.state.protocol || task.state.paper || task.state.projectId !== projectId || sessionId && task.state.sessionId !== sessionId
      || task.state.stage !== 'running' || !task.child?.stdin.writable) throw Error('当前项目的服务端尚未就绪或会话已变更')
    return task
  }

  private assertAutomation(task: Active) {
    if (task.controlPending || task.state.control && task.state.control.mode !== 'shared') {
      throw Error('此会话的工作台命令已暂停，请由用户交回控制')
    }
  }

  async requireAutomationControl(projectId: string, sessionId: string) {
    const task = await this.session(projectId, sessionId)
    if (task.isolatedRevision) throw Error('隔离场景运行期间不能插入其他命令')
    this.assertAutomation(task)
  }

  async control(projectId: string, input: { sessionId: string; mode: MobileServerControlMode }, owner?: AbortSignal): Promise<MobileServerControl> {
    if (!uuid.test(input.sessionId) || !serverControlModes.includes(input.mode)) throw Error('服务端控制参数无效')
    const task = await this.session(projectId, input.sessionId)
    if (task.isolatedRevision) throw Error('隔离场景只能停止，请先结束场景')
    if (task.state.core?.version !== officialServerCore.version) throw Error('此服务端版本暂不支持暂停及接管')
    const signal = AbortSignal.any([AbortSignal.timeout(12_000), task.controller.signal, ...(owner ? [owner] : [])])
    signal.throwIfAborted()
    if (task.controlPending || task.commandBusy && !task.automation) throw Error('正在执行其他服务端操作')
    task.controlPending = true
    try {
      task.automation?.abort(Error('用户切换服务端控制，工作台场景已停止'))
      const marker = await readJson<{ projectId: string; sessionId: string }>(this.activeFile)
      const directory = await fs.lstat(task.directory)
      if (marker?.projectId !== projectId || marker.sessionId !== input.sessionId || !directory.isDirectory()
        || task.state.core?.version !== officialServerCore.version) throw Error('会话的实例或版本无法确认')
      signal.throwIfAborted()
      while (task.commandBusy) await delay(50, undefined, { signal })
      return await this.withConsole(task, signal, async combined => {
        const ticks = input.mode === 'paused' ? 'frozen' : 'running'
        const transition = await this.runStep(task, { command: input.mode === 'paused' ? 'tick freeze' : 'tick unfreeze',
          expect: [], timeoutMs: 4000 }, combined, 'private')
        if (!transition.passed) throw Error(transition.message ?? '未取得服务端控制回执')
        const status = await this.runStep(task, { command: 'tick query', expect: [], timeoutMs: 4000 }, combined, 'private')
        if (!status.passed) throw Error(status.message ?? '未取得服务端时钟回执')
        const replies = status.logs.flatMap(log => {
          const response = log.stream === 'stdout' ? tickReply.exec(log.text) : null
          return response ? [{ log, ticks: response[1] === 'The game is frozen' ? 'frozen' : 'running' }] : []
        })
        if (replies.length !== 1 || replies[0].ticks !== ticks) throw Error('无法确认本次世界时钟状态')
        const control: MobileServerControl = { mode: input.mode, sessionId: input.sessionId, checkedAt: new Date().toISOString(),
          ticks, evidence: replies[0].log }
        task.state.control = control
        return structuredClone(control)
      })
    } catch (error) {
      if (task.state.stage === 'running') task.state.control = {
        mode: 'paused', sessionId: input.sessionId, checkedAt: new Date().toISOString(), ticks: 'unknown'
      }
      throw error
    } finally { task.controlPending = false }
  }

  async command(projectId: string, input: MobileServerStep & {sessionId?: string}, signal?: AbortSignal, automation = false) {
    return (await this.scenario(projectId, { steps: [input], sessionId: input.sessionId }, signal, automation)).steps[0]
  }

  async scenario(projectId: string, input: {steps: MobileServerStep[]; sessionId?: string}, signal?: AbortSignal, automation = false): Promise<MobileServerScenarioResult> {
    const steps = validateSteps(input.steps)
    const task = await this.session(projectId, input.sessionId)
    if (task.isolatedRevision) throw Error('隔离场景运行期间不能插入其他命令')
    if (task.controlPending || task.commandBusy) throw Error('正在执行其他服务端操作')
    if (!automation) return this.executeScenario(task, steps, signal)
    this.assertAutomation(task)
    const controller = new AbortController()
    task.automation = controller
    try { return await this.executeScenario(task, steps, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal) }
    catch (error) { controller.signal.throwIfAborted(); throw error }
    finally { if (task.automation === controller) task.automation = undefined }
  }

  async observeWorld(projectId: string, input: { sessionId: string; entityType?: string }, signal?: AbortSignal): Promise<MobileServerObservation> {
    if (!uuid.test(input.sessionId)) throw Error('服务端会话标识无效')
    const commands = observationCommands(input.entityType)
    const task = await this.session(projectId, input.sessionId)
    if (task.isolatedRevision) throw Error('请在普通服务端会话观察世界')
    if (task.controlPending) throw Error('正在核对服务端控制状态')
    const deadline = AbortSignal.timeout(16_000)
    return this.withConsole(task, signal ? AbortSignal.any([signal, deadline]) : deadline, async combined => {
      const observation = await this.observeConsole(task, commands, combined, input.entityType)
      task.state.lastObservation = observation
      return structuredClone(observation)
    })
  }

  private async observeConsole(task: Active, commands: string[], signal: AbortSignal, entityType?: string,
    center: MobileServerObservation['entities']['center'] = 'server-console'): Promise<MobileServerObservation> {
    const receipts: MobileServerStepResult[] = []
    for (const command of commands) {
      const step = await this.runStep(task, { command, expect: [], timeoutMs: 4_000 }, signal, 'private')
      if (!step.passed) throw Error(step.message ?? '未取得本次服务端观察回执')
      receipts.push(step)
    }
    return { source: 'dedicated-server-console', projectId: task.state.projectId, sessionId: task.state.sessionId!, version: task.state.core!.version,
      profile: task.state.profile ?? 'vanilla', observedAt: new Date().toISOString(),
      firstSeq: receipts[0].firstSeq, lastSeq: receipts.at(-1)!.lastSeq,
      ...observationFacts(receipts.map(step => step.logs), entityType, center) }
  }

  private async withConsole<T>(task: Active, signal: AbortSignal | undefined, work: (signal: AbortSignal) => Promise<T>) {
    const combined = signal ? AbortSignal.any([signal, task.controller.signal]) : task.controller.signal
    combined.throwIfAborted()
    if (task.commandBusy) throw Error('正在执行其他服务端命令或场景')
    task.commandBusy = true
    try {
      const pending = work(combined)
      task.consoleWork = pending
      return await pending
    } finally {
      task.consoleWork = undefined
      task.commandBusy = false
    }
  }

  private async executeScenario(task: Active, steps: Required<MobileServerStep>[], signal?: AbortSignal) {
    return this.withConsole(task, signal, async combined => {
      const result: MobileServerScenarioResult = task.isolatedRevision && task.state.lastScenario ? task.state.lastScenario
        : { sessionId: task.state.sessionId!, status: 'running', totalSteps: steps.length, attemptedSteps: 0, passed: false, steps: [] }
      task.state.lastScenario = result
      try {
        for (const [index, step] of steps.entries()) {
          combined.throwIfAborted()
          result.attemptedSteps = index + 1
          const evidence = await this.runStep(task, step, combined)
          result.steps.push(evidence)
          if (!evidence.passed) { result.status = 'failed'; break }
          await this.checkpointState(task).catch(() => {})
        }
        combined.throwIfAborted()
        if (result.status === 'running') Object.assign(result, { status: 'passed', passed: true })
        return structuredClone(result)
      } catch (error) {
        if (result.status === 'running') Object.assign(result, { status: task.requestedStop || signal?.aborted ? 'stopped' : 'interrupted',
          message: message(combined.aborted ? combined.reason : error) })
        combined.throwIfAborted()
        throw error
      } finally {
        await this.checkpointState(task).catch(() => {})
      }
    })
  }

  private async runStep(task: Active, step: Required<MobileServerStep>, signal: AbortSignal, fence: 'public' | 'private' | 'paper' = 'public'): Promise<MobileServerStepResult> {
    signal.throwIfAborted()
    const before = task.sequence
    const marker = 'MODMIND_' + randomUUID()
    const deadline = Date.now() + step.timeoutMs
    let stdinError: Error | undefined
    // Read-only commands get paired console acknowledgments to exclude
    // late replies from a prior cancelled request without sending player chat.
    const openMarker = marker + '_BEGIN'
    const closeMarker = marker + '_END'
    const storage = 'data get storage modmind:observation '
    const privateReply = (log: MobileServerLog, token: string) => log.stream === 'stdout'
      && log.text.endsWith('Found no elements matching ' + token)
    // Paper can defer chat output until after the next Bukkit command. Its
    // one-shot instance uses only a closing marker and has no allowed players.
    const input = fence === 'private'
      ? [storage + openMarker, step.command, storage + closeMarker]
      : [step.command, (fence === 'paper' ? 'minecraft:say ' : 'say ') + marker]
    task.child!.stdin.write(input.join('\n') + '\n', error => { stdinError = error ?? undefined })
    while (true) {
      signal.throwIfAborted()
      if (stdinError) throw stdinError
      const lines = task.state.logs.filter(log => log.seq > before)
      const openIndex = fence === 'private' ? lines.findIndex(log => privateReply(log, openMarker)) : -1
      const barrierIndex = lines.findIndex(log => fence === 'private' ? privateReply(log, closeMarker)
        : fence === 'paper' ? log.stream === 'stdout' && log.text.endsWith(marker) : log.text.includes(marker))
      const barrier = barrierIndex > openIndex && (fence !== 'private' || openIndex >= 0)
      const evidence = fence === 'private' && openIndex < 0 ? [] : lines.slice(openIndex + 1, barrier ? barrierIndex : undefined)
      const missing = step.expect.filter(expected => !evidence.some(log => log.text.includes(expected)))
      const rejected = barrier && evidence.some(log => commandError.test(log.text))
      const passed = barrier && !rejected && missing.length === 0
      const lost = task.sequence > before && lines[0]?.seq !== before + 1
      const missingPaperReceipt = fence === 'paper' && barrier && missing.length > 0
      const timedOut = Date.now() >= deadline
      if (passed || rejected || lost || missingPaperReceipt || timedOut) {
        const reason = lost ? '本步日志超出保留范围，无法确认完整证据' : rejected ? '服务端拒绝了该命令'
          : missingPaperReceipt ? '命令已回执，但输出未包含预期内容' : timedOut && !passed ? '未在时限内取得命令回执与断言证据' : undefined
        return { command: step.command, passed: passed && !lost, missing, logs: evidence.slice(-24),
          firstSeq: openIndex >= 0 ? lines[openIndex].seq + 1 : before + 1,
          lastSeq: barrier ? lines[barrierIndex].seq : task.sequence, ...(reason ? { message: reason } : {}) }
      }
      if (!task.child?.stdin.writable || task.child.exitCode !== null) throw Error('服务端已退出')
      await delay(50, undefined, { signal })
    }
  }
}
