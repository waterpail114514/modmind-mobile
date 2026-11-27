import { promises as fs } from 'node:fs'
import { pluginTemplateFiles } from '../../feature-plugins/studio-server-plugin/src/main/pluginTemplates'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { compareMinecraftVersions, gradleChecksumForVersion } from '../../src/main/loaderCompatibility'
import { strictArchiveFingerprintInfo, strictArchiveRead } from '../../src/main/archiveInspection'
import { parsePluginDescriptor } from '../../src/main/serverPluginService'
import { parse } from 'yaml'
import type { ProjectInfo } from '../../src/shared/types'
import { mobilePluginTarget } from '../shared/serverPlugin'

const wrapperVersion = '8.12.1'
const descriptorNames = ['paper-plugin.yml', 'plugin.yml'] as const
const descriptorBytes = 64 * 1024
const jarEntries = 25_000

export function mobilePluginTemplate(project: ProjectInfo) {
  const files = pluginTemplateFiles(project)
  const target = mobilePluginTarget(project.loader, project.minecraftVersion)
  if (!target) throw Error('请选择受支持的插件目标')
  files['build.gradle'] = files['build.gradle'].replace(/^java \{ toolchain[^\n]+\n/m,
    `tasks.withType(JavaCompile).configureEach { options.release = ${target.javaVersion} }\n`)
  files['gradle.properties'] = files['gradle.properties'].replace(/^org\.gradle\.jvmargs=.*\n/m, '')
  const wrapper = 'gradle/wrapper/gradle-wrapper.properties'
  files[wrapper] = files[wrapper].replace(/gradle-[\d.]+-bin\.zip/, 'gradle-' + wrapperVersion + '-bin.zip')
    .replace(/distributionSha256Sum=[a-f0-9]+/, 'distributionSha256Sum=' + gradleChecksumForVersion(wrapperVersion))
  return files
}

export async function readMobilePluginDescriptor(project: { path: string; loader: string; minecraftVersion: string }) {
  const target = mobilePluginTarget(project.loader, project.minecraftVersion)
  if (!target) throw Error('当前项目的插件平台和版本尚未适配')
  const names=target.loader==='velocity'?['velocity-plugin.json']:descriptorNames
  for (const name of names) {
    const relative = 'src/main/resources/' + name
    const file = await scopedFilePath(project.path, relative)
    const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (!stat) continue
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > descriptorBytes) throw Error(relative + ' 必须为不超过 64 KiB 的文本文件')
    const descriptor = parsePluginDescriptor(await fs.readFile(file, 'utf8'), name)
    if (target.loader === 'spigot' && descriptor.platform === 'paper') throw Error('paper-plugin.yml 需要 Paper，不能作为 Spigot 插件')
    const api = descriptor.apiVersion
    // Bukkit accepts patch-qualified api-version starting in 1.20.5.
    if (api && (!/^1\.(?:1[3-9]|2[01])(?:\.\d+)?$/.test(api) || compareMinecraftVersions(api, project.minecraftVersion) > 0
      || compareMinecraftVersions(project.minecraftVersion, '1.20.5') < 0 && api.split('.').length > 2)) {
      throw Error(relative + ' 的 api-version 不在目标 ' + project.minecraftVersion + ' 支持范围内')
    }
    if (target.loader === 'folia' && !descriptor.foliaSupported) throw Error(relative + ' 需要声明 folia-supported: true，并按区域调度规则编写')
    return { target, path: relative, descriptor }
  }
  if(target.loader==='velocity')return {target,path:null,descriptor:null}
  throw Error('缺少 src/main/resources/plugin.yml 或 paper-plugin.yml')
}

export async function verifyMobilePluginArtifact(project: ProjectInfo, jar: string, signal?: AbortSignal, isolated = false) {
  const { target, descriptor } = await readMobilePluginDescriptor(project)
  const stat = await fs.lstat(jar)
  if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 256 * 1024 * 1024) throw Error('插件产物须为 256 MiB 内的普通 JAR')
  const entries = await strictArchiveFingerprintInfo(jar, jarEntries, signal)
  const names=target.loader==='velocity'?['velocity-plugin.json']:descriptorNames
  const description = names.find(name => entries.some(entry => entry.path === name))
  if (!description) throw Error('JAR 缺少当前目标的插件描述 '+names.join(' / '))
  const raw = (await strictArchiveRead(jar, description, descriptorBytes, jarEntries, signal)).toString('utf8')
  const built = parsePluginDescriptor(raw, description)
  if (descriptor && (built.name !== descriptor.name || built.main !== descriptor.main || built.apiVersion !== descriptor.apiVersion
    || built.platform !== descriptor.platform || built.foliaSupported !== descriptor.foliaSupported)
    || /\$\{/.test(built.version) || target.loader === 'spigot' && built.platform === 'paper') {
    throw Error('构建 JAR 的插件入口或目标 API 与当前工程描述不一致')
  }
  if (isolated && (description !== 'plugin.yml' || built.dependencies.some(dependency => !dependency.optional)
    || parse(raw, { maxAliasCount: 50 })?.libraries?.length)) throw Error('隔离测试仅支持使用 plugin.yml 且没有必需外部依赖的插件')
  const entry = `${built.main.replaceAll('.', '/')}.class`
  if (!entries.some(candidate => candidate.path === entry)) throw Error(`插件入口类不存在：${built.main}`)
  const header = await strictArchiveRead(jar, entry, 4 * 1024 * 1024, jarEntries, signal)
  if (header.length < 8 || header.readUInt32BE(0) !== 0xcafebabe || header.readUInt16BE(4) === 0xffff
    || header.readUInt16BE(6) < 45 || header.readUInt16BE(6) > target.javaVersion + 44) {
    throw Error(`插件入口类无法在 Java ${target.javaVersion} 中加载：${built.main}`)
  }
  return built
}
