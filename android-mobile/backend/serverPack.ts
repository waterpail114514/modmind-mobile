import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { archiveRead } from '../../src/main/archiveInspection'
import { hashModpackFile, MODPACK_LOCK_FILE, readModpackLock } from '../../src/main/modpackLockService'
import { MODPACK_MANIFEST, readModpackManifest } from '../../src/main/modpackService'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import type { ModpackModuleSide } from '../../src/shared/types'
import { fabricServerLibraries, fabricServerVersion, officialServerCore } from '../shared/gameServer'
import type { ServerPackChange, ServerPackDeploymentPlan, ServerPackExportEstimate, ServerPackMod, ServerPackPreview, ServerPackState } from '../shared/serverPack'
import type {ModuleServerChoice} from '../shared/moduleAssociations'
import { verifyBytes } from './gameServerFiles'
import { moduleProject, publishedModule } from './packModules'
import { serverPackConfigs, serverPackMaxBytes, writeServerPackArchive, type ServerPackFile } from './serverPackArchive'
import type { MobileWorkspace } from './workspace'

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const sha = /^[a-f0-9]{64}$/
const maxMods = 512
const maxJar = 256 * 1024 * 1024
const maxTotal = 2 * 1024 * 1024 * 1024
const maxMetadata = 256 * 1024
const maxDeploymentMods = 64
const maxDeploymentVerificationBytes = 256 * 1024 * 1024
const eligible = (side: ModpackModuleSide) => side === 'both' || side === 'server'
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
type Workspace = Pick<MobileWorkspace, 'options' | 'project'>
type Project = Awaited<ReturnType<Workspace['project']>>
type Selection = { version: 1; generation: number; excluded: string[]; lastChange?: { key: string; sha256: string; included: boolean } }
type CheckedJar = { size: number; sha256: string; side?: ModpackModuleSide }

function normalizeFabricEnvironment(environment: unknown): ModpackModuleSide {
  if (environment === undefined || environment === '*') return 'both'
  return environment === 'client' || environment === 'server' ? environment : 'unknown'
}

function revision(projectId: string, rows: ServerPackMod[], selection: Selection) {
  return createHash('sha256').update(JSON.stringify([projectId, rows, selection])).digest('hex')
}

function projectKey(projectId: string) {
  if (!uuid.test(projectId)) throw Error('项目标识无效')
  return 'server-packs/' + projectId + '.json'
}

function sameArtifact(left: CheckedJar, right: Pick<CheckedJar, 'size' | 'sha256'>) {
  return left.size === right.size && left.sha256 === right.sha256.toLowerCase()
}

export class MobileServerPack {
  private readonly cache = new Map<string, { stamp: string; result: CheckedJar }>()

  constructor(private readonly workspace: Workspace) {}

  private async project(projectId: string) {
    projectKey(projectId)
    const project = await this.workspace.project(projectId)
    if (project.kind !== 'modpack' || !['fabric', 'quilt', 'forge', 'neoforge'].includes(project.loader)) {
      throw Error('仅支持 Java 整合包的服务端模组清单')
    }
    return project
  }

  private async selection(projectId: string): Promise<Selection> {
    const file = await scopedFilePath(this.workspace.options.root, projectKey(projectId))
    const stat = await fs.lstat(file).catch(error => { if (missing(error)) return undefined; throw error })
    if (!stat) return { version: 1, generation: 0, excluded: [] }
    if (!stat.isFile() || stat.size > maxMetadata) throw Error('服务端清单的恢复记录无效')
    const value = JSON.parse(await fs.readFile(file, 'utf8')) as Selection
    if (value?.version !== 1 || !Number.isSafeInteger(value.generation) || value.generation < 0 ||
        !Array.isArray(value.excluded) || value.excluded.length > maxMods ||
        value.excluded.some(key => typeof key !== 'string' || key.length > 247) ||
        value.lastChange && (typeof value.lastChange.key !== 'string' || value.lastChange.key.length > 247 ||
          !sha.test(value.lastChange.sha256) || typeof value.lastChange.included !== 'boolean')) {
      throw Error('服务端清单的恢复记录无效')
    }
    return value
  }

  /** Prepare a change for the module transaction without publishing it separately. */
  async moduleSelection(projectId:string,namespace:string,desired?:ModuleServerChoice) {
    if(!/^[a-z0-9_]{1,64}$/.test(namespace))throw Error('自制模组标识无效')
    const selection=await this.selection(projectId)
    const key='module:'+namespace
    const last=selection.lastChange
    const current:ModuleServerChoice={
      excluded:selection.excluded.includes(key),
      ...(last?.key===key?{lastChange:{sha256:last.sha256,included:last.included}}:{})
    }
    if(!desired)return {current}
    const nextLast=last&&last.key!==key?last:desired.lastChange?{key,...desired.lastChange}:undefined
    if(current.excluded===desired.excluded&&JSON.stringify(last)===JSON.stringify(nextLast))return {current}
    const excluded=selection.excluded.filter(value=>value!==key)
    if(desired.excluded)excluded.push(key)
    const next:Selection={
      version:1,generation:selection.generation+1,excluded:excluded.sort(),
      ...(nextLast?{lastChange:nextLast}:{})
    }
    return {current,update:{path:projectKey(projectId),value:JSON.stringify(next)}}
  }

  private async save(projectId: string, value: Selection) {
    const file = await scopedFilePath(this.workspace.options.root, projectKey(projectId))
    const pending = await scopedFilePath(this.workspace.options.root, projectKey(projectId) + '.pending')
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
      await fs.writeFile(pending, JSON.stringify(value), { mode: 0o600 })
      await fs.rename(pending, file)
    } finally { await fs.rm(pending, { force: true }) }
  }

  async clearProject(projectId: string) {
    const key = projectKey(projectId)
    await fs.rm(await scopedFilePath(this.workspace.options.root, key), { force: true })
    await fs.rm(await scopedFilePath(this.workspace.options.root, key + '.pending'), { force: true })
  }

  private async verify(project: Project, file: string, size: number, readFabric: boolean, signal?: AbortSignal): Promise<CheckedJar> {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== size) throw Error('JAR 文件或大小已变化')
    const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, readFabric].join(':')
    const cached = this.cache.get(file)
    if (cached?.stamp === stamp) return cached.result
    const result: CheckedJar = signal
      ? { size, sha256: await verifyBytes(createReadStream(file), { bytes: size }, signal) }
      : await hashModpackFile(project, file)
    if (readFabric) {
      try {
        const descriptor = JSON.parse((await archiveRead(file, 'fabric.mod.json', 64 * 1024)).toString('utf8'))
        if (typeof descriptor?.id === 'string' && typeof descriptor?.version === 'string') {
          result.side = normalizeFabricEnvironment(descriptor.environment)
        }
      } catch { /* Manual or non-Fabric JARs need explicit lock metadata. */ }
    }
    this.cache.set(file, { stamp, result })
    if (this.cache.size > maxMods) this.cache.delete(this.cache.keys().next().value!)
    return result
  }

  private async inventory(project: Project, signal?: AbortSignal, sources?: Map<string, string>, verificationBytes = maxTotal): Promise<ServerPackMod[]> {
    signal?.throwIfAborted()
    await Promise.all([MODPACK_MANIFEST, MODPACK_LOCK_FILE].map(async name => {
      const file = await scopedFilePath(project.path, name)
      const stat = await fs.lstat(file).catch(error => { if (missing(error)) return undefined; throw error })
      if (stat && (!stat.isFile() || stat.size > 4 * 1024 * 1024)) throw Error('整合包清单或锁超过 4 MiB 核验上限')
    }))
    const [manifest, lock] = await Promise.all([readModpackManifest(project), readModpackLock(project)])
    if (manifest.source && manifest.source.layout !== 'workspace') throw Error('仅支持当前工作区布局中的整合包模组')
    if (manifest.mods.length + manifest.modules.length > maxMods) throw Error('服务端清单最多核验 512 个模组')
    const locks = new Map(lock.mods.map(row => [row.fileName.toLowerCase(), row]))
    const files = new Map<string, ServerPackMod[]>()
    const rows: ServerPackMod[] = []
    let total = 0
    const allow = (size: number) => {
      if (size > maxJar || total + size > verificationBytes) throw Error('超出手机清单的 JAR 核验上限')
      total += size
    }
    for (const mod of manifest.mods) {
      signal?.throwIfAborted()
      const locked = locks.get(mod.fileName.toLowerCase())
      const row: ServerPackMod = { key: 'mod:' + mod.fileName, fileName: mod.fileName, side: locked?.side ?? 'unknown', source: locked ? 'lock' : 'jar' }
      try {
        allow(mod.size)
        const file = await scopedFilePath(project.path, 'mods/' + mod.fileName)
        const bytes = await this.verify(project, file, mod.size, project.loader === 'fabric', signal)
        if (!sameArtifact(bytes, mod) || locked && !sameArtifact(bytes, locked)) throw Error('JAR 与当前整合包清单或锁不匹配')
        row.sha256 = bytes.sha256
        row.size = bytes.size
        sources?.set(row.key, file)
        // A declaration of client-only use from either source excludes the artifact.
        if (bytes.side === 'client' || bytes.side === 'server' && row.side !== 'client') { row.side = bytes.side; row.source = 'jar' }
        else if (row.side === 'unknown' && bytes.side !== undefined) { row.side = bytes.side; row.source = 'jar' }
      } catch (error) { row.detail = missing(error) ? '项目内的 JAR 已缺失' : (error as Error).message.slice(0, 200) }
      rows.push(row)
    }
    for (const module of manifest.modules) {
      signal?.throwIfAborted()
      const row: ServerPackMod = { key: 'module:' + module.namespace, fileName: 'modmind-local-' + module.namespace + '.jar', side: module.side ?? 'both', source: 'module' }
      try {
        const output = await publishedModule(await moduleProject(project, module), module)
        if (!output) throw Error('自制模组还没有构建产物')
        if (output.environment !== '*' && output.environment !== row.side) throw Error('自制模组产物侧别已变化，请重新构建')
        allow(output.size)
        const bytes = await this.verify(project, output.file, output.size, false, signal)
        if (!sameArtifact(bytes, output)) throw Error('自制模组产物已变化，请重新构建')
        row.sha256 = bytes.sha256
        row.size = bytes.size
        sources?.set(row.key, output.file)
      } catch { row.detail = '自制模组产物未就绪，请检查源码、侧别并重新构建' }
      rows.push(row)
    }
    signal?.throwIfAborted()
    for (const row of rows) {
      if (!row.detail && !eligible(row.side)) row.detail = row.side === 'client' ? '仅客户端' : '服务端兼容性未知'
      if (row.detail) continue
      const key = row.fileName.toLowerCase()
      const matches = files.get(key) ?? []
      matches.push(row)
      files.set(key, matches)
    }
    for (const matches of files.values()) {
      if (matches.length > 1) for (const row of matches) row.detail = '服务端 JAR 文件名冲突'
    }
    return rows.sort((left, right) => left.key.localeCompare(right.key))
  }

  private describe(project: Project, rows: ServerPackMod[], selection: Selection): ServerPackState {
    const excluded = new Set(selection.excluded)
    const state: ServerPackState = { projectId: project.id, minecraftVersion: project.minecraftVersion, loader: project.loader,
      revision: revision(project.id, rows, selection), mods: [], available: [], skipped: [] }
    for (const row of rows) {
      if (row.detail) state.skipped.push(row)
      else if (excluded.has(row.key)) state.available.push(row)
      else state.mods.push(row)
    }
    const last = selection.lastChange
    if (last) {
      const row = rows.find(entry => entry.key === last.key && !entry.detail && entry.sha256 === last.sha256)
      if (row) state.lastChange = { key: last.key, fileName: row.fileName, included: last.included }
    }
    return state
  }

  private async inspect(project: Project, signal?: AbortSignal) {
    const [rows, selection] = await Promise.all([this.inventory(project, signal), this.selection(project.id)])
    signal?.throwIfAborted()
    return { rows, selection, state: this.describe(project, rows, selection) }
  }

  async state(projectId: string, signal?: AbortSignal) {
    const project = await this.project(projectId)
    return withProjectMutation(project.path, async () => (await this.inspect(project, signal)).state)
  }

  private async verifiedConfig(project: Project, signal: AbortSignal) {
    const config = await serverPackConfigs(project, signal)
    const paths = new Set<string>()
    const files = []
    for (const input of config.files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0)) {
      const key = input.relative.toLowerCase()
      if (paths.has(key)) throw Error('配置或脚本路径冲突：' + input.relative)
      paths.add(key)
      const sha256 = await verifyBytes(createReadStream(input.file), { bytes: input.bytes }, signal)
      files.push({ ...input, sha256 })
    }
    return { bytes: config.bytes, files }
  }

  private configRevision(manifestRevision: string, files: ServerPackFile[]) {
    return createHash('sha256').update(JSON.stringify([manifestRevision,
      files.map(({ relative, bytes, sha256 }) => [relative, bytes, sha256])])).digest('hex')
  }

  private async planArchive(project: Project, signal: AbortSignal, sources?: Map<string, string>) {
    const [rows, selection, config] = await Promise.all([this.inventory(project, signal, sources), this.selection(project.id),
      this.verifiedConfig(project, signal)])
    const state = this.describe(project, rows, selection)
    const modBytes = state.mods.reduce((total, mod) => total + mod.size!, 0)
    const runtimeBytes = fabricServerLibraries.reduce((total, library) => total + library.bytes, 0)
    const contentBytes = modBytes + runtimeBytes + config.bytes
    const estimate: ServerPackExportEstimate = {
      revision: this.configRevision(state.revision, config.files), modBytes, configBytes: config.bytes, runtimeBytes,
      archivePeakBytes: (contentBytes + 4 * 1024 * 1024) * 2, externalCoreBytes: officialServerCore.bytes
    }
    if (contentBytes > serverPackMaxBytes) estimate.unavailable = '服务端包原始内容超过 128 MiB'
    return { state, config, estimate }
  }

  private exportSupported(project: Project) {
    return project.minecraftVersion === officialServerCore.version && project.loader === 'fabric' && project.loaderVersion === fabricServerVersion
  }

  async deploymentPlan(projectId: string, signal: AbortSignal) {
    return (await this.deploymentFiles(projectId, signal)).plan
  }

  async deploymentFiles(projectId: string, signal: AbortSignal) {
    const project = await this.project(projectId)
    if (!this.exportSupported(project)) throw Error('整合包测试仅支持 Minecraft 1.21.1 / Fabric ' + fabricServerVersion)
    return withProjectMutation(project.path, async () => {
      const sources = new Map<string, string>()
      const [rows, selection, config] = await Promise.all([this.inventory(project, signal, sources, maxDeploymentVerificationBytes), this.selection(project.id),
        this.verifiedConfig(project, signal)])
      const state = this.describe(project, rows, selection)
      const unresolved = state.skipped.find(row => row.side !== 'client' && !selection.excluded.includes(row.key))
      if (unresolved) throw Error('无法部署未校验的服务端模组：' + unresolved.fileName + '（' + unresolved.detail + '）')
      if (state.mods.length > maxDeploymentMods) throw Error('隔离部署最多支持 64 个服务端模组')
      const mods = state.mods.map(mod => ({ fileName: mod.fileName, sha256: mod.sha256!, bytes: mod.size! }))
      const jarBytes = mods.reduce((total, mod) => total + mod.bytes, 0)
      if (jarBytes + config.bytes > serverPackMaxBytes) throw Error('整合包隔离部署上限为 128 MiB')
      if (new Set(mods.map(mod => mod.sha256)).size !== mods.length) throw Error('服务端清单有重复内容的 JAR，请保留一份')
      const mutable = config.files
      const revision = this.configRevision(state.revision, mutable)
      const plan: ServerPackDeploymentPlan = { revision, manifestRevision: state.revision, minecraftVersion: officialServerCore.version,
        loaderVersion: fabricServerVersion, mods, jarBytes, mutableFiles: mutable.length, mutableBytes: config.bytes }
      return { plan, jars: state.mods.map((mod, index) => ({ ...mods[index], file: sources.get(mod.key)! })), mutable }
    })
  }

  async exportEstimate(projectId: string, signal: AbortSignal): Promise<ServerPackExportEstimate> {
    const project = await this.project(projectId)
    if (!this.exportSupported(project)) return { revision: '', modBytes: 0, configBytes: 0, runtimeBytes: 0, archivePeakBytes: 0,
      externalCoreBytes: officialServerCore.bytes, unavailable: '服务端导出仅支持 Minecraft 1.21.1 / Fabric ' + fabricServerVersion }
    return withProjectMutation(project.path, async () => (await this.planArchive(project, signal)).estimate)
  }

  async exportArchive<T>(projectId: string, revision: string, signal: AbortSignal,
    runtime: () => Promise<string[]>, register: (file: string) => Promise<T>) {
    const project = await this.project(projectId)
    if (!this.exportSupported(project)) throw Error('当前整合包没有兼容的手机服务端运行组件')
    return withProjectMutation(project.path, async () => {
      const sources = new Map<string, string>()
      const { state, config, estimate } = await this.planArchive(project, signal, sources)
      if (revision !== estimate.revision) throw Object.assign(Error('服务端清单已变化，请重新预览'), { code: 'CONFLICT' })
      if (estimate.unavailable) throw Error(estimate.unavailable)
      const space = await fs.statfs(project.path, { bigint: true })
      if (space.bavail * space.bsize < 4096n * 1024n * 1024n + BigInt(estimate.archivePeakBytes)) {
        throw Error('可用空间不足，服务端导出需保留 4 GiB 加预计峰值')
      }
      const runtimeFiles = await runtime()
      const directory = await scopedFilePath(project.path, 'exports/.server-pack-' + randomUUID())
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      const destination = path.join(directory, 'ModMind-Fabric-1.21.1-server.zip')
      try {
        const mods = state.mods.map(mod => ({ relative: 'mods/' + mod.fileName, file: sources.get(mod.key)!, bytes: mod.size!, sha256: mod.sha256 }))
        const verified = await writeServerPackArchive(destination, [...mods, ...config.files], runtimeFiles,
          { revision, projectName: project.name }, signal)
        signal.throwIfAborted()
        return { ...verified, artifact: await register(destination) }
      } finally {
        await fs.rm(destination, { force: true })
        await fs.rmdir(directory)
      }
    })
  }

  private change(state: ServerPackState, input: ServerPackChange): ServerPackPreview {
    const selected = state.mods.find(row => row.key === input.key)
    const available = state.available.find(row => row.key === input.key)
    const mod = selected ?? available
    if (!mod) throw Error('当前项目没有该可用服务端 JAR')
    const before = Boolean(selected)
    const after = !before
    if (!(input.operation === 'add' && !before || input.operation === 'remove' && before ||
      input.operation === 'restore' && state.lastChange?.key === input.key && state.lastChange.included === before)) {
      throw Error('该清单变更已失效，请刷新后重试')
    }
    return { ...input, projectId: state.projectId, revision: state.revision, mod,
      before: { included: before, count: state.mods.length }, after: { included: after, count: state.mods.length + (after ? 1 : -1) } }
  }

  async preview(projectId: string, input: ServerPackChange, signal?: AbortSignal) {
    return this.change(await this.state(projectId, signal), input)
  }

  async apply(projectId: string, input: ServerPackChange & { revision: string }, signal?: AbortSignal) {
    const project = await this.project(projectId)
    return withProjectMutation(project.path, async () => {
      const { rows, selection, state } = await this.inspect(project, signal)
      if (input.revision !== state.revision) throw Object.assign(Error('服务端清单已变化，请重新预览'), { code: 'CONFLICT' })
      const preview = this.change(state, input)
      const keys = new Set(rows.map(row => row.key))
      const excluded = new Set(selection.excluded.filter(key => keys.has(key)))
      if (preview.after.included) excluded.delete(input.key)
      else excluded.add(input.key)
      const next: Selection = { version: 1, generation: selection.generation + 1, excluded: [...excluded].sort(), ...(input.operation === 'restore' ? {} : {
        lastChange: { key: input.key, sha256: preview.mod.sha256!, included: preview.after.included }
      }) }
      signal?.throwIfAborted()
      await this.save(projectId, next)
      return this.describe(project, rows, next)
    })
  }
}
