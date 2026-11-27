import { createHash, randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { listModpackContent } from '../../feature-plugins/modpack-content/src/main/modpackContentInventoryService'
import { assertContentTarget } from '../../src/main/contentInstallTransaction'
import { compareMinecraftVersions } from '../../src/main/loaderCompatibility'
import { MODPACK_CONTENT_INVENTORY_FILE } from '../../src/main/modpackContentMetadata'
import { modpackOverridesRoot } from '../../src/main/modpackPaths'
import { addModpackFiles, createModpackManifest, readModpackManifest, writeModpackManifest } from '../../src/main/modpackService'
import { assessModpackMigrationContent } from '../../src/shared/modpackMigrationPolicy'
import type { ModpackContentItem, ModpackContentKind, ProjectInfo } from '../../src/shared/types'
import { mobileModTarget } from '../shared/modTargets'
import { packMigrationTargetId, packMigrationTargets, type PackMigrationPreview, type PackMigrationChoice, type PackMigrationRecord, type PackMigrationVersion } from '../shared/packMigration'
import { inspectPackCompatibility } from './packCompatibility'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { snapshotFileHash } from '../../src/main/snapshotStore'
import { MODPACK_LOCK_FILE, readModpackLock, lockedModIdentities } from '../../src/main/modpackLockService'
import { ModProviderRegistry } from '../../src/main/modProviderService'
import { planModpack, applyModpackPlan } from '../../feature-plugins/modpack-mods/src/main/modpackPlanner'
import { validateRuntimeModArtifact } from '../../src/main/modpackArtifactValidation'
import { isSafeModJarFileName } from '../../src/main/modpackFilename'
import { strictArchiveFingerprintInfo } from '../../src/main/archiveInspection'
import { modpackModsRoot } from '../../src/main/modpackPaths'
import { assertManagedPath } from './filePolicy'
import type { MobileProjectFiles } from './projectFiles'
import type { MobileWorkspace } from './workspace'

const MiB = 1024 * 1024
const recordPath = '.modmind/mobile-pack-migration.json'
const maxSelections = 32
const registryFor = () => new ModProviderRegistry()
type Scan = { path: string; bytes: number; sha256: string }[]
type CopyPlan = { revision: string; files: Scan; content: Scan; jars: NonNullable<PackMigrationPreview['replacements']>; lockWarning?: string }

async function copyPlan(project: ProjectInfo & { id: string }, target: string, projectFiles: MobileProjectFiles, signal: AbortSignal): Promise<CopyPlan> {
  const manifest = await readModpackManifest(project)
  if (manifest.source && manifest.source.layout !== 'workspace') throw Error('请先将整合包导入为本机项目')
  await scopedFilePath(project.path, MODPACK_LOCK_FILE)
  let lockWarning: string | undefined
  const lock = await readModpackLock(project).catch(() => {
    lockWarning = '模组锁记录需要修复。仍可选择本地 JAR，平台候选暂不可用。'
    return undefined
  })
  const scan = await projectFiles.scan(project.id, false, { files: 4096, bytes: 256 * MiB, signal })
  const files: Scan = []
  for (const item of scan.files.sort((a, b) => a.path.localeCompare(b.path))) {
    signal.throwIfAborted()
    const data = await snapshotFileHash(await scopedFilePath(project.path, item.path))
    if (data.size !== item.bytes) throw Error('项目文件已变化，请重新预览')
    files.push({ ...item, sha256: data.sha256 })
  }
  const pathPrefix = path.relative(project.path, modpackModsRoot(project, manifest)).split(path.sep).join('/')
  const jars = files.filter(file => file.path.startsWith(pathPrefix + '/') || /^(client|server)-overrides\/mods\//.test(file.path))
    .filter(file => /\.jar$/i.test(file.path)).map(file => {
      const name = path.posix.basename(file.path)
      const locked = file.path === pathPrefix + '/' + name && lock?.mods.find(item => item.fileName === name && item.sha256 === file.sha256)
      const identity = locked ? lockedModIdentities(locked).find(item => item.provider === 'modrinth') : undefined
      return { path: file.path, name, modrinthProjectId: identity?.projectId }
    })
  const content = files.filter(file => /^(overrides|client-overrides|server-overrides)\//.test(file.path)
    && !/^[^/]+\/(mods|saves|world|world_nether|world_the_end)(?:\/|$)/i.test(file.path))
  const revision = createHash('sha256').update(JSON.stringify([project.id, project.name, target, files])).digest('hex')
  return { revision, files, content, jars, lockWarning }
}


export async function previewPackMigration(project: ProjectInfo & { id: string }, targetId: string, signal: AbortSignal, projectFiles?: MobileProjectFiles): Promise<PackMigrationPreview> {
  const target = packMigrationTargets.find(item => packMigrationTargetId(item) === targetId)
  const platform = target && mobileModTarget(target.loader, target.minecraftVersion)
  if (project.kind !== 'modpack' || !target || !platform) throw Error('请选择整合包的受支持迁移目标')
  signal.throwIfAborted()
  await assertContentTarget(project.path, path.join(project.path, 'modmind.pack.json'))
  const manifest = await readModpackManifest(project)
  const source = {loader:manifest.loader,minecraftVersion:manifest.minecraftVersion}
  if (packMigrationTargetId(source) === targetId) throw Error('请选择与当前整合包不同的目标')
  const downgrade = compareMinecraftVersions(target.minecraftVersion, source.minecraftVersion) < 0
  const resolved = {...target,loaderVersion:platform.loaderVersion,javaVersion:platform.javaVersion}
  await assertContentTarget(project.path, path.join(project.path, MODPACK_CONTENT_INVENTORY_FILE))
  const contentRoot = modpackOverridesRoot(project, manifest)
  await assertContentTarget(project.path, path.join(contentRoot, '.content-probe'))
  const inventory = await listModpackContent(project, true, signal)
  const groups = new Map<ModpackContentKind, ModpackContentItem[]>()
  for (const item of inventory.items) {
    const group = groups.get(item.kind)
    if (group) group.push(item)
    else groups.set(item.kind, [item])
  }
  const findings = await inspectPackCompatibility({...project,...resolved}, manifest, signal)
  const contentPrefix = path.relative(project.path, contentRoot).split(path.sep).join('/')
  let plan: CopyPlan | undefined, blocked: string | undefined
  if (projectFiles) {
    try { plan = await copyPlan(project, targetId, projectFiles, signal) }
    catch (error) { signal.throwIfAborted(); blocked = (error as Error).message }
  }
  return {
    revision: plan?.revision, replacements: plan?.jars, lockWarning: plan?.lockWarning, blocked,
    source, target:resolved, downgrade, loaderChanged:source.loader!==target.loader,
    mods:manifest.mods.length,
    modules:{total:manifest.modules.length,names:manifest.modules.slice(0,24).map(module=>module.name)},
    content:[...groups].map(([kind,items])=>{
      const assessment = assessModpackMigrationContent(kind,items,downgrade)
      return contentPrefix ? {...assessment,paths:assessment.paths.map(file=>`${contentPrefix}/${file}`)} : assessment
    }),
    findings:findings.flatMap(finding=>finding.status==='warning'||finding.status==='failed'
      ? [{...finding,status:finding.status}] : [])
  }
}

export async function packMigrationJar(project: ProjectInfo, targetId: string, relative: string, signal: AbortSignal) {
  const target = packMigrationTargets.find(item => packMigrationTargetId(item) === targetId)
  if (project.kind !== 'modpack' || !target || !isSafeModJarFileName(path.posix.basename(relative))) throw Error('请选择项目内的目标模组 JAR')
  const file = await scopedFilePath(project.path, assertManagedPath(relative))
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.size > 64 * MiB) throw Error('请选择 64 MiB 内的模组 JAR')
  await strictArchiveFingerprintInfo(file, 25_000, signal)
  await validateRuntimeModArtifact(file, target.loader, relative)
  const { sha256 } = await snapshotFileHash(file)
  return { path: relative, sha256 }
}

export async function packMigrationVersions(project: ProjectInfo & { id: string }, targetId: string, source: string,
  projectFiles: MobileProjectFiles, signal: AbortSignal): Promise<PackMigrationVersion[]> {
  const target = packMigrationTargets.find(item => packMigrationTargetId(item) === targetId)
  if (project.kind !== 'modpack' || !target) throw Error('请选择整合包的目标版本')
  const projectId = (await copyPlan(project, targetId, projectFiles, signal)).jars.find(item => item.path === source)?.modrinthProjectId
  if (!projectId) throw Error('此文件没有与当前 SHA-256 匹配的 Modrinth 来源，可选择项目内的 JAR')
  const versions = await registryFor().versions('modrinth', projectId, target)
  signal.throwIfAborted()
  return versions.filter(file => file.primary && (file.sha512 || file.sha1) && isSafeModJarFileName(file.filename))
    .slice(0, 30).map(file => ({ id: file.versionId, name: file.versionName, fileName: file.filename, bytes: file.size }))
}

export async function applyPackMigration(workspace: MobileWorkspace, projectFiles: MobileProjectFiles, id: string,
  input: { migrationTarget: string; revision: string; replacements: PackMigrationChoice[]; copyContent?: boolean },
  signal: AbortSignal, phase: (value: string) => void) {
  const project = await workspace.project(id)
  const target = packMigrationTargets.find(item => packMigrationTargetId(item) === input.migrationTarget)
  if (project.kind !== 'modpack' || !target || packMigrationTargetId(project as Parameters<typeof packMigrationTargetId>[0]) === input.migrationTarget) throw Error('请选择不同的整合包目标')
  return withProjectMutation(project.path, async () => {
    phase('正在核对来源和目标版本')
    const plan = await copyPlan(project, input.migrationTarget, projectFiles, signal)
    if (plan.revision !== input.revision) throw Error('项目文件已变化，请重新预览')
    const choices = new Map(input.replacements.map(choice => [choice.source, choice]))
    if (choices.size !== input.replacements.length || choices.size > maxSelections) throw Error('替代项重复或数量超过 32')
    const registry = registryFor()
    const requiredProjects: { provider: 'modrinth'; projectId: string; versionId: string; name: string }[] = []
    const manual: { file: Scan[number]; layer: string; name: string }[] = []
    for (const [source, choice] of choices) {
      const jar = plan.jars.find(item => item.path === source)
      if (!jar) throw Error('原模组已不在当前项目，刷新迁移预览')
      if ('path' in choice) {
        const file = plan.files.find(item => item.path === choice.path && item.sha256 === choice.sha256)
        if (!file) throw Error('手工替代 JAR 已变化，请重新选取')
        await packMigrationJar(project, input.migrationTarget, file.path, signal)
        const layer = source.startsWith('client-overrides/') || source.startsWith('server-overrides/') ? source.split('/')[0] + '/mods' : 'mods'
        manual.push({ file, layer, name: path.posix.basename(file.path) })
      } else {
        if (!jar.modrinthProjectId) throw Error('此原模组没有可验证的 Modrinth 来源')
        requiredProjects.push({ provider: 'modrinth', projectId: jar.modrinthProjectId, versionId: choice.versionId, name: jar.name })
      }
    }
    const content = input.copyContent ? plan.content : []
    const localBytes = [...content, ...manual.map(entry => entry.file)].reduce((sum, item) => sum + item.bytes, 0)
    if (await projectFiles.freeBytes() < localBytes + 128 * MiB) throw Error('可用空间不足，无法准备整合包副本')
    const label = ' · ' + target.minecraftVersion + ' ' + target.loader
    const stage = path.join(workspace.options.root, 'transfers', randomUUID())
    return workspace.create({ name: project.name.slice(0, 100 - label.length).trimEnd() + label, namespace: project.namespace, kind: 'modpack', ...target }, {
      staging: stage, signal, seed: async (directory, destination) => {
        const copied: string[] = []
        const copy = async (entry: Scan[number], relative: string) => {
          signal.throwIfAborted()
          const source = await scopedFilePath(project.path, entry.path)
          const output = await scopedFilePath(directory, relative)
          await fs.mkdir(path.dirname(output), { recursive: true })
          await fs.copyFile(source, output, constants.COPYFILE_EXCL)
          if ((await snapshotFileHash(output)).sha256 !== entry.sha256) throw Error(entry.path + ' 已变化，请重新预览')
          copied.push(relative)
          return output
        }
        await writeModpackManifest(destination, createModpackManifest(destination))
        phase('正在写入目标模组与内容')
        if (requiredProjects.length) {
          const resolved = await planModpack(registry, destination, { required: [], requiredProjects, maxMods: maxSelections }, undefined, signal)
          signal.throwIfAborted()
          if (!resolved.success) throw Error('目标依赖无法解析：' + [...resolved.conflicts, ...resolved.warnings].slice(0, 8).join('、'))
          const selected = [...resolved.required, ...(resolved.dependencies ?? [])].flatMap(item => item.selected ? [item.selected] : [])
          const size = selected.reduce((sum, file) => sum + (file.size ?? 64 * MiB), 0)
          if (size > 256 * MiB || await projectFiles.freeBytes() < localBytes + 2 * size + 128 * MiB) throw Error('目标依赖超出本次迁移容量')
          const applied = await applyModpackPlan(registry, destination, resolved, signal)
          copied.push(...applied.installed.map(name => 'mods/' + name))
        }
        for (const entry of content) {
          if (!manual.some(item => item.file.path === entry.path)) await copy(entry, entry.path)
        }
        const common = []
        const names = new Set(copied.map(file => file.toLowerCase()))
        for (const entry of manual) {
          const relative = entry.layer + '/' + entry.name
          if (names.has(relative.toLowerCase())) throw Error('目标模组文件重名：' + entry.name)
          names.add(relative.toLowerCase())
          const file = await copy(entry.file, relative)
          if (entry.layer === 'mods') common.push(file)
        }
        if (common.length) await addModpackFiles(destination, common)
        const manifest = await readModpackManifest(destination)
        const findings = await inspectPackCompatibility(destination, manifest, signal)
        const failures = findings.filter(item => item.status === 'failed')
        if (failures.length) throw Error(failures.slice(0, 5).map(item => item.detail).join('；'))
        const record: PackMigrationRecord = {
          sourceProjectId: id, targetProjectId: destination.id, target: input.migrationTarget,
          revision: plan.revision, createdAt: new Date().toISOString(), files: copied,
          omitted: [...plan.jars.filter(item => !choices.has(item.path)).map(item => item.path),
            ...plan.files.filter(item => /^(modules\/|(?:overrides|client-overrides|server-overrides)\/(?:saves|world|world_nether|world_the_end)\/)/i.test(item.path)).map(item => item.path),
            ...(!input.copyContent ? plan.content.map(item => item.path) : [])], state: 'created'
        }
        await fs.mkdir(path.join(directory, '.modmind'), { recursive: true })
        await fs.writeFile(path.join(directory, recordPath), JSON.stringify(record))
      }
    })
  })
}

async function readRecord(root: string, targetId: string, sourceId: string): Promise<PackMigrationRecord | undefined> {
  const file = await scopedFilePath(root, recordPath)
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error })
  if (!stat?.isFile() || stat.size > 2 * MiB) return
  const record: PackMigrationRecord = JSON.parse(await fs.readFile(file, 'utf8'))
  if (record.sourceProjectId === sourceId && record.targetProjectId === targetId && record.state === 'created') return record
}

export async function packMigrationHistory(workspace: MobileWorkspace, id: string, signal?: AbortSignal) {
  const source = await workspace.project(id)
  if (source.kind !== 'modpack') throw Error('只有整合包支持迁移记录')
  const { projects } = await workspace.list('modpack')
  const records = []
  for (const project of projects) {
    signal?.throwIfAborted()
    const current = await workspace.project(project.id).catch(() => undefined)
    if (!current) continue
    const record = await readRecord(current.path, current.id, id)
    if (record) records.push(record)
  }
  for (const entry of (await workspace.recycle.info(undefined, true)).entries) {
    signal?.throwIfAborted()
    if (entry.state !== 'stored') continue
    const root = await scopedFilePath(workspace.recycle.root, entry.id + '/content')
    const record = await readRecord(root, entry.projectId, id)
    if (record) records.push({ ...record, state: 'undone' as const })
  }
  return { records: records.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 24) }
}

export async function undoPackMigration(workspace: MobileWorkspace, id: string, targetId: string, signal?: AbortSignal) {
  const source = await workspace.project(id)
  const target = await workspace.project(targetId)
  if (source.kind !== 'modpack' || target.kind !== 'modpack' || id === targetId) throw Error('请选择当前整合包的迁移副本')
  return withProjectMutation(target.path, async () => {
    const record = await readRecord(target.path, target.id, id)
    if (!record) throw Error('此副本不属于当前整合包的迁移记录')
    if (workspace.busy) throw Error('请先停止构建')
    const removed = await workspace.recycle.take(target.id, target.id, 'project', target.name, undefined, signal)
    return { ...record, state: 'undone' as const, recycleId: removed.entry.id }
  })
}
