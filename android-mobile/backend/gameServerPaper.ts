import { captureBuildSource } from './buildSourceRevision'
import { provenServerBuildRefs, stageProvenServerBuild } from './gameServerBuild'
import { verifyMobilePluginArtifact } from './serverPlugin'
import { officialPaperCore, paperCommandPattern } from '../shared/serverPlugin'
import type { MobileServerBuildRef } from '../shared/gameServer'
import type { MobileWorkspace } from './workspace'

type Workspace = Pick<MobileWorkspace, 'artifactFile' | 'taskList'>
type Project = Awaited<ReturnType<MobileWorkspace['project']>>
const commandPattern = new RegExp(paperCommandPattern)

export function requirePaperProject(project: Project) {
  if (project.kind !== 'server-plugin' || project.loader !== 'paper' || project.minecraftVersion !== officialPaperCore.version) {
    throw Error('隔离插件场景仅支持 Paper 1.21.1 插件项目')
  }
}

export async function stagePaperPlugin(workspace: Workspace, project: Project, reference: MobileServerBuildRef,
  signal: AbortSignal, destination?: string, revision?: string) {
  requirePaperProject(project)
  const { file, metadata } = await stageProvenServerBuild(workspace, project, reference, signal, destination, revision)
  const descriptor = await verifyMobilePluginArtifact(project, file, signal, true)
  if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/i.test(descriptor.name) || /^(?:minecraft|paper|bukkit|spigot)$/i.test(descriptor.name)
    || !descriptor.version || descriptor.version.length > 80 || /[\x00-\x1f]/.test(descriptor.version)) throw Error('插件名称或版本不适用于隔离测试')
  const commands = [...new Set(descriptor.commands.map(name => name.toLowerCase()))].filter(name => commandPattern.test(name)).slice(0, 16)
  if (!commands.length) throw Error('plugin.yml 需要声明可用于隔离测试的控制台命令')
  return { ...metadata, plugin: descriptor.name, version: descriptor.version, commands }
}

export async function paperBuildCandidates(workspace: Workspace, project: Project, signal: AbortSignal) {
  const revision = await captureBuildSource(project.path, signal).then(value => value.revision, () => undefined)
  signal.throwIfAborted()
  if (!revision) return []
  const candidates = []
  for (const reference of provenServerBuildRefs(workspace, project, revision).slice(0, 4)) {
    try { candidates.push(await stagePaperPlugin(workspace, project, reference, signal, undefined, revision)) }
    catch { signal.throwIfAborted() }
  }
  return candidates
}
