import { promises as fs } from 'node:fs'
import path from 'node:path'
import { satisfies } from 'semver'
import { strictArchiveRead } from '../../src/main/archiveInspection'
import { fabricServerVersion, officialServerCore, serverDependencyLimits, type MobileServerBuildArtifact,
  type MobileServerBuildCandidates, type MobileServerBuildRef } from '../shared/gameServer'
import { buildSourceScope, captureBuildSource } from './buildSourceRevision'
import { stageGameServerBuildJar } from './gameServerFiles'
import type { MobileWorkspace } from './workspace'

type Workspace = Pick<MobileWorkspace, 'artifactFile' | 'taskList'>
type Project = Awaited<ReturnType<MobileWorkspace['project']>>
const digest = /^[a-f0-9]{64}$/
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const compatibleProject = (project: Project) => project.kind === 'mod' && project.loader === 'fabric' && project.minecraftVersion === officialServerCore.version
const compatibleVersion = (version: string, constraint: unknown) => (Array.isArray(constraint) ? constraint : [constraint])
  .some(item => typeof item === 'string' && item.length <= 128 && satisfies(version, item))

function provenTasks(workspace: Workspace, project: Project) {
  return workspace.taskList(project.id).tasks.filter(task => task.projectId === project.id && task.kind === 'build' && !task.module
    && task.status === 'completed' && task.exitCode === 0 && task.buildSource?.scope === buildSourceScope)
}

async function inspectBuildJar(file: string, project: Project, signal: AbortSignal) {
  let metadata
  try { metadata = JSON.parse((await strictArchiveRead(file, 'fabric.mod.json', 64 * 1024, 8192, signal)).toString('utf8')) }
  catch (error) {
    signal.throwIfAborted()
    throw Error('构建 JAR 缺少有效的 fabric.mod.json', { cause: error })
  }
  if (metadata?.schemaVersion !== 1 || metadata.id !== project.namespace || typeof metadata.version !== 'string'
    || !metadata.version || metadata.version.length > 128 || /[\x00-\x1f]/.test(metadata.version) || metadata.version.includes('${')) {
    throw Error('构建 JAR 的模组 ID 或版本与项目不符')
  }
  const environment = metadata.environment ?? '*'
  if (environment !== '*' && environment !== 'server') throw Error('仅支持服务端或双端构建 JAR')
  const depends = metadata.depends
  if (!compatibleVersion(officialServerCore.version, depends?.minecraft)
    || depends?.fabricloader !== undefined && !compatibleVersion(fabricServerVersion, depends.fabricloader)
    || depends?.java !== undefined && !compatibleVersion('21.0.0', depends.java)) {
    throw Error('构建 JAR 未声明兼容 Minecraft 1.21.1 或当前 Fabric / Java')
  }
  const declared = metadata.entrypoints?.['fabric-gametest']
  const gameTestClasses = Array.isArray(declared) && declared.length <= 32 && declared.every(value =>
    typeof value === 'string' && /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(value) && value.length <= 192)
    ? [...new Set<string>(declared)] : undefined
  return { modId: project.namespace, modVersion: metadata.version as string, side: (environment === 'server' ? 'server' : 'both') as 'server' | 'both',
    ...(gameTestClasses?.length ? { gameTestClasses } : {}) }
}

export async function resolveGameServerBuild(workspace: Workspace, project: Project, reference: MobileServerBuildRef,
  signal: AbortSignal, destination?: string, currentRevision?: string): Promise<MobileServerBuildArtifact> {
  if (!compatibleProject(project)) throw Error('项目构建 JAR 仅支持 Fabric 1.21.1 模组')
  const { file, metadata } = await stageProvenServerBuild(workspace, project, reference, signal, destination, currentRevision)
  const mod = await inspectBuildJar(file, project, signal)
  return { ...metadata, ...mod }
}

export async function stageProvenServerBuild(workspace: Workspace, project: Project, reference: MobileServerBuildRef,
  signal: AbortSignal, destination?: string, currentRevision?: string) {
  if (!reference || !uuid.test(reference.taskId) || !uuid.test(reference.artifactId)
    || !digest.test(reference.sourceRevision) || !digest.test(reference.sha256)) throw Error('构建产物引用无效')
  const task = provenTasks(workspace, project).find(row => row.id === reference.taskId
    && row.buildSource?.revision === reference.sourceRevision && row.buildSource.artifactIds.includes(reference.artifactId))
  const candidate = task?.artifacts.find(row => row.id === reference.artifactId && row.projectId === project.id && row.sha256 === reference.sha256)
  if (!candidate) throw Error('当前项目没有匹配的成功构建产物')
  if (!currentRevision) currentRevision = (await captureBuildSource(project.path, signal)).revision
  if (currentRevision !== reference.sourceRevision) throw Error('项目构建输入已改变，请重新构建并选择产物')
  const { artifact, file } = await workspace.artifactFile(reference.artifactId, project.id)
  if (!/\.jar$/i.test(artifact.name) || artifact.name !== candidate.name || artifact.sha256 !== reference.sha256
    || artifact.size !== candidate.size || !Number.isSafeInteger(artifact.size) || artifact.size < 1 || artifact.size > serverDependencyLimits.fileBytes) {
    throw Error('构建产物记录已改变或超过场景容量限制')
  }
  if (destination) await fs.mkdir(destination, { mode: 0o700, recursive: true })
  const output = destination ? path.join(destination, 'modmind-built-' + artifact.id + '.jar') : undefined
  const validated = { bytes: artifact.size, sha256: reference.sha256 }
  await stageGameServerBuildJar(file, validated, signal, output)
  return { file: output ?? file, metadata: { taskId: reference.taskId, artifactId: reference.artifactId,
    sourceRevision: reference.sourceRevision, fileName: artifact.name, ...validated } }
}

export function provenServerBuildRefs(workspace: Workspace, project: Project, revision: string) {
  return provenTasks(workspace, project).filter(task => task.buildSource?.revision === revision).flatMap(task => task.artifacts
    .filter(artifact => task.buildSource?.artifactIds.includes(artifact.id))
    .map(artifact => ({ taskId: task.id, artifactId: artifact.id, sourceRevision: revision, sha256: artifact.sha256 })))
}

export async function gameServerBuildCandidates(workspace: Workspace, project: Project, owner?: AbortSignal): Promise<MobileServerBuildCandidates> {
  if (!compatibleProject(project)) return { artifacts: [], message: '仅 Fabric 1.21.1 模组项目支持选择自身的构建产物' }
  const tasks = provenTasks(workspace, project)
  if (!tasks.length) return { artifacts: [], message: '完成一次可校验的新构建后，可直接测试该 JAR' }
  const deadline = AbortSignal.timeout(12_000)
  const signal = owner ? AbortSignal.any([owner, deadline]) : deadline
  let revision
  try { revision = (await captureBuildSource(project.path, signal)).revision }
  catch {
    signal.throwIfAborted()
    return { artifacts: [], message: '当前构建输入超出校验范围，仍可手动选择项目内 JAR' }
  }
  const options = provenServerBuildRefs(workspace, project, revision)
  if (!options.length) return { artifacts: [], message: '当前修订没有可用的构建产物，请重新构建' }
  const artifacts: MobileServerBuildArtifact[] = []
  const seen = new Set<string>()
  let message: string | undefined
  for (const option of options) {
    if (seen.has(option.sha256)) continue
    if (seen.size >= 4) break
    seen.add(option.sha256)
    try { artifacts.push(await resolveGameServerBuild(workspace, project, option, signal, undefined, revision)) }
    catch (error) {
      signal.throwIfAborted()
      message ??= (error instanceof Error ? error.message : '构建产物暂不可用').slice(0, 160)
    }
  }
  return artifacts.length ? { artifacts } : { artifacts, message }
}
