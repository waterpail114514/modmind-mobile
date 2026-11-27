import { promises as fs } from 'node:fs'
import { descriptorPath, modTemplateFiles } from '../../feature-plugins/studio-mod/src/main/modTemplates'
import { parseGradleProperties } from '../../src/main/existingProjectMetadata'
import { gradleDistributionSources } from '../../src/main/gradleDownload'
import { gradleWrapperProperties, loaderBuildCompatibility } from '../../src/main/loaderCompatibility'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { snapshotFileHash } from '../../src/main/snapshotStore'
import type { ProjectInfo } from '../../src/shared/types'
import { mobileJava17ModVersion, mobileManagedModTarget, mobileNeoForgeVersion } from '../shared/modTargets'
import { forgeStyleDescriptor, forgeEntry } from './forgeBuild'
import { quiltDescriptor } from './quiltBuild'

const wrapperPath = 'gradle/wrapper/gradle-wrapper.properties'
const wrapperSha256 = '423cb469ccc0ecc31f0e4e1c309976198ccb734cdcbb7029d4bda0f18f57e8d9'
const normalized = (text: string) => text.replaceAll('\r\n', '\n').trim()

export function mobileManagedModTemplate(project: ProjectInfo) {
  const files = modTemplateFiles(project)
  if (project.loader !== 'neoforge') files['build.gradle'] = files['build.gradle'].replace('    toolchain.languageVersion = JavaLanguageVersion.of(17)\n', '')
  return files
}

export async function managedModBuildBlocker(project: ProjectInfo): Promise<string | undefined> {
  const loader = project.loader === 'quilt' ? 'quilt' : project.loader === 'forge' ? 'forge' : project.loader === 'neoforge' ? 'neoforge' : undefined
  if (!loader) return '该加载器没有受管构建配置'
  const neoForge = loader === 'neoforge'
  const target = mobileManagedModTarget(loader, project.minecraftVersion)
  const label = loader === 'quilt' ? 'Quilt' : neoForge ? 'NeoForge' : 'Forge'
  const version = neoForge ? mobileNeoForgeVersion : mobileJava17ModVersion
  if (!target) return `当前手机 ${label} 构建支持 Minecraft ${version}`
  const read = async (relative: string) => {
    const file = await scopedFilePath(project.path, relative)
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > 128 * 1024) throw Error('文件超出核验范围')
    return fs.readFile(file, 'utf8')
  }
  const expected = mobileManagedModTemplate({ ...project, ...target })
  let script, settings, properties, wrapper, descriptorText
  try {
    [script, settings, properties, wrapper, descriptorText] = await Promise.all([
      read('build.gradle'), read('settings.gradle'), read('gradle.properties'), read(wrapperPath), read(descriptorPath(project.loader, project.minecraftVersion))
    ])
  } catch { return `需要完整的受管 ${label} Gradle 配置、Wrapper 和模组描述` }
  if (!neoForge && /\btoolchain\b[^\n]*\b(?:of\s*\(\s*17\s*\)|[=:]\s*17\b)/.test(script)) {
    return `工程固定使用 JDK 17。手机当前使用 JDK 21 构建，受管 ${label} 模板保留 Java 17 编译目标。`
  }
  const props = parseGradleProperties(properties)
  const versions = { minecraft_version: project.minecraftVersion, loader_version: target.loaderVersion, java_version: String(target.javaVersion),
    ...('qslVersion' in target ? { qfapi_version: target.apiVersion, qsl_version: target.qslVersion } : neoForge ? { neo_version: target.loaderVersion } : {}) }
  if (normalized(script) !== normalized(expected['build.gradle']) || normalized(settings) !== normalized(expected['settings.gradle'])
    || props['org.gradle.java.home'] || Object.entries(versions).some(([key, value]) => props[key] !== value)) {
    return `此工程使用自定义 ${label} 构建声明。手机当前支持受管 ${label} ${version} 的 JDK 21 / Java ${target.javaVersion} 配置。`
  }
  const locked = parseGradleProperties(gradleWrapperProperties(project))
  const actual = parseGradleProperties(wrapper)
  const distribution = actual.distributionUrl?.replaceAll('\\:', ':')
  const { gradleVersion } = loaderBuildCompatibility(loader, project.minecraftVersion)
  const sources = [...gradleDistributionSources(gradleVersion, 'auto', 'bin').map(source => source.url), `https://downloads.gradle.org/distributions/gradle-${gradleVersion}-bin.zip`]
  if (actual.distributionSha256Sum !== locked.distributionSha256Sum || !sources.includes(distribution ?? '')
    || actual.distributionBase !== 'GRADLE_USER_HOME' || actual.distributionPath !== 'wrapper/dists'
    || actual.zipStoreBase !== 'GRADLE_USER_HOME' || actual.zipStorePath !== 'wrapper/dists') {
    return '需要使用带官方校验值的 Gradle ' + gradleVersion + ' 分发'
  }
  try {
    const wrapperJar = await scopedFilePath(project.path, 'gradle/wrapper/gradle-wrapper.jar')
    const stat = await fs.stat(wrapperJar)
    if (!stat.isFile() || stat.size > 1024 * 1024 || (await snapshotFileHash(wrapperJar)).sha256 !== wrapperSha256) throw Error('Wrapper 无效')
  } catch { return `${label} 工程需使用 ModMind 校验过的 Gradle Wrapper` }
  try {
    if (loader === 'quilt') quiltDescriptor(project, descriptorText, target.loaderVersion)
    else forgeStyleDescriptor(project, descriptorText, target.loaderVersion)
  } catch { return `${label} 描述中的模组 ID、加载器或 Minecraft 依赖与受管构建不一致` }
  if (loader !== 'quilt') {
    try { await read('src/main/java/' + forgeEntry(project) + '.java') }
    catch { return `受管 ${label} 工程需要保留模板的 ModMindEntry.java 入口文件` }
  }
}

