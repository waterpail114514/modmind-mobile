import { parse as parseToml } from 'smol-toml'
import { strictArchiveRead } from '../../src/main/archiveInspection'
import type { ProjectInfo } from '../../src/shared/types'
import { mobileManagedModTarget } from '../shared/modTargets'

export const forgeEntry = (project: ProjectInfo) => `dev/modmind/${project.namespace}/ModMindEntry`

export function forgeStyleDescriptor(project: ProjectInfo, text: string, loaderVersion: string): string {
  const parsed = parseToml(text)
  const neoForge = project.loader === 'neoforge'
  const loader = neoForge ? 'neoforge' : 'forge'
  const loaderRange = neoForge ? `[${loaderVersion},)` : '[47,)'
  const mods = Array.isArray(parsed.mods) ? parsed.mods : []
  const groups = parsed.dependencies
  const dependencies = groups && typeof groups === 'object' && !Array.isArray(groups)
    ? (groups as Record<string, unknown>)[project.namespace] : undefined
  const required = (id: string, range: string) => Array.isArray(dependencies) && dependencies.some(dep => dep && typeof dep === 'object' && !Array.isArray(dep)
    && 'modId' in dep && dep.modId === id && 'versionRange' in dep && dep.versionRange === range
    && (neoForge ? 'type' in dep && dep.type === 'required' : 'mandatory' in dep && dep.mandatory === true))
  const mod = mods[0]
  if (!neoForge && (parsed.modLoader !== 'javafml' || parsed.loaderVersion !== loaderRange) || mods.length !== 1
    || !mod || typeof mod !== 'object' || Array.isArray(mod) || !('modId' in mod) || mod.modId !== project.namespace
    || !('version' in mod) || typeof mod.version !== 'string' || !mod.version.trim()
    || !required(loader, loaderRange) || !required('minecraft', `[${project.minecraftVersion}]`)) {
    throw Error(`${neoForge ? 'NeoForge' : 'Forge'} 模组描述与受管构建不一致`)
  }
  return mod.version
}

export async function verifyMobileForgeStyleArtifact(project: ProjectInfo, jar: string) {
  const neoForge = project.loader === 'neoforge'
  const label = neoForge ? 'NeoForge' : 'Forge'
  const target = mobileManagedModTarget(project.loader, project.minecraftVersion)
  if (!target) throw Error(`${label} 构建目标已失效`)
  const signal = AbortSignal.timeout(3000)
  const descriptor = await strictArchiveRead(jar, neoForge ? 'META-INF/neoforge.mods.toml' : 'META-INF/mods.toml', 128 * 1024, 4096, signal)
  const version = forgeStyleDescriptor(project, new TextDecoder('utf-8', { fatal: true }).decode(descriptor), target.loaderVersion)
  if (version.includes('${')) throw Error(`${label} 构建产物仍含未展开的模组版本`)
  const entry = await strictArchiveRead(jar, forgeEntry(project) + '.class', 1024 * 1024, 4096, signal)
  if (entry.length < 8 || entry.readUInt32BE(0) !== 0xcafebabe || entry.readUInt16BE(6) !== target.javaVersion + 44) throw Error(`${label} 入口类未按 Java ${target.javaVersion} 目标编译`)
}
