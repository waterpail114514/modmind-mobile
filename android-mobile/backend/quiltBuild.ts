import { strictArchiveRead } from '../../src/main/archiveInspection'
import type { ProjectInfo } from '../../src/shared/types'
import { mobileQuiltTarget } from '../shared/modTargets'

const quiltDescriptorError = 'Quilt 描述中的模组 ID、入口、Minecraft、Java 或加载器依赖与受管构建不一致'

export function quiltDescriptor(project: ProjectInfo, text: string, loaderVersion: string): { version: string; init: string[] } {
  const value = JSON.parse(text)?.quilt_loader
  if (value?.id !== project.namespace || typeof value.version !== 'string' || !value.version.trim() || !Array.isArray(value.depends)) throw Error(quiltDescriptorError)
  const dependency = (id: string) => value.depends.find((entry: { id?: string }) => entry?.id === id)?.versions
  const init = value.entrypoints?.init
  if (dependency('minecraft') !== project.minecraftVersion || dependency('java') !== '>=17'
    || dependency('quilt_loader') !== '>=' + loaderVersion || dependency('quilted_fabric_api') !== '*'
    || !Array.isArray(init) || init.length < 1 || init.length > 8
    || init.some(entry => typeof entry !== 'string' || entry.length > 160 || !/^(?:[A-Za-z_$][\w$]*\.)+[A-Za-z_$][\w$]*$/.test(entry))) throw Error(quiltDescriptorError)
  return { version: value.version, init }
}

export async function verifyMobileQuiltArtifact(project: ProjectInfo, jar: string) {
  const target = mobileQuiltTarget(project.loader, project.minecraftVersion)
  if (!target) throw Error('Quilt 构建目标已失效')
  const signal = AbortSignal.timeout(3000)
  const maxEntries = 4096
  const descriptor = await strictArchiveRead(jar, 'quilt.mod.json', 128 * 1024, maxEntries, signal)
  const { version, init } = quiltDescriptor(project, new TextDecoder('utf-8', { fatal: true }).decode(descriptor), target.loaderVersion)
  if (version.includes('${')) throw Error('Quilt 构建产物仍含未展开的模组版本')
  for (const entry of init) {
    const bytecode = await strictArchiveRead(jar, entry.replaceAll('.', '/') + '.class', 1024 * 1024, maxEntries, signal)
    if (bytecode.length < 8 || bytecode.readUInt32BE(0) !== 0xcafebabe || bytecode.readUInt16BE(6) !== 61) {
      throw Error('Quilt 入口类未按 Java 17 目标编译')
    }
  }
}
