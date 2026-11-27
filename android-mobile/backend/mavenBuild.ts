import { promises as fs } from 'node:fs'
import path from 'node:path'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { verifiedDownload } from '../../src/main/downloadService'
import { installToolDirectory, withToolInstallLock } from '../../src/main/managedToolInstall'
import safeExtractZip from '../../src/main/safeExtractZip'
import { scopedFilePath } from '../../src/main/scopedFilePath'

const version = '3.9.16'
const distribution = `apache-maven-${version}`
const archiveBytes = 9_395_475
const archiveHost = 'repo.maven.apache.org'
const archiveHash = 'ed41650d42485cfc243fad22158caf9cbb5dc408ce7a09ddb94dd42a019de929ca43065bfa450612cf12bf78b5cafa3884b96c090de326ff590448c933454af3'
const archiveUrl = `https://${archiveHost}/maven2/org/apache/maven/apache-maven/${version}/${distribution}-bin.zip`
const required = ['bin/m2.conf', 'conf/settings.xml', `lib/maven-core-${version}.jar`]
const bootName = /^plexus-classworlds-[0-9.]+\.jar$/

export function buildSystem(files: Iterable<string>) {
  const names = new Set(files)
  if (names.has('build.gradle') || names.has('build.gradle.kts')) return 'gradle'
  if (names.has('pom.xml')) return 'maven'
  if (names.has('build.xml')) return 'ant'
  if (names.has('BUILD.bazel') || names.has('WORKSPACE.bazel') || names.has('MODULE.bazel')) return 'bazel'
  if (names.has('build.sbt')) return 'sbt'
}

export async function projectBuildSystem(project: string) {
  return buildSystem((await fs.readdir(project, { withFileTypes: true })).filter(entry => entry.isFile() || entry.isSymbolicLink()).map(entry => entry.name))
}

export function parseMavenPom(source: string) {
  if (Buffer.byteLength(source) > 256 * 1024) throw Error('pom.xml 必须为不超过 256 KiB 的文本文件')
  if (/<!DOCTYPE\b/i.test(source)) throw Error('pom.xml 不支持 DOCTYPE')
  const validation = XMLValidator.validate(source)
  if (validation !== true) throw Error(`pom.xml 第 ${validation.err.line} 行 XML 格式错误`)
  const pom = new XMLParser({ processEntities: false, removeNSPrefix: true, parseTagValue: false }).parse(source).project
  if (!pom || typeof pom !== 'object' || Array.isArray(pom) || pom.modelVersion !== '4.0.0' || typeof pom.artifactId !== 'string' || !pom.artifactId) {
    throw Error('pom.xml 必须包含 Maven 4.0.0 模型和 artifactId')
  }
  if ((pom.packaging ?? 'jar') !== 'jar' || pom.modules?.module || pom.profiles && /<\s*(?:\w+:)?modules\b/.test(source)) {
    throw Error('手机 Maven 构建支持单项目 JAR')
  }
  if (pom.build?.directory && !['target', '${project.basedir}/target', '${basedir}/target'].includes(pom.build.directory)) {
    throw Error('手机 Maven 构建从工程的 target 目录回读 JAR，请核对 build.directory')
  }
  return pom
}

export async function mavenPom(project: string) {
  const file = await scopedFilePath(project, 'pom.xml')
  const stat = await fs.stat(file)
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error('pom.xml 必须为不超过 256 KiB 的文本文件')
  parseMavenPom(new TextDecoder('utf-8', { fatal: true }).decode(await fs.readFile(file)))
  for (const config of ['.mvn/maven.config', '.mvn/extensions.xml', '.mvn/jvm.config']) {
    const location = await scopedFilePath(project, config)
    if (await fs.lstat(location).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false })) {
      throw Error(`手机受管 Maven 暂未支持工程的 ${config}`)
    }
  }
}

export async function mavenJarOutputs(project: string) {
  const directory = await scopedFilePath(project, 'target')
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const result = new Map<string, string>()
  for (const entry of entries.filter(entry => entry.isFile() && /^[^/\\:\x00-\x1f]{1,200}\.jar$/i.test(entry.name) && !/^(?:original-)|-(?:sources|javadoc|tests)\.jar$/i.test(entry.name)).slice(0, 32)) {
    const stat = await fs.stat(await scopedFilePath(project, 'target/' + entry.name), { bigint: true })
    if (stat.size > 0n) result.set(entry.name, `${stat.ino}:${stat.mtimeNs}:${stat.size}`)
  }
  return result
}

async function installedMaven(root: string) {
  try {
    const home = await scopedFilePath(root, `maven/${distribution}`)
    const boot = await scopedFilePath(home, 'boot')
    const jars = (await fs.readdir(boot, { withFileTypes: true })).filter(entry => entry.isFile() && bootName.test(entry.name))
    if (jars.length !== 1) return undefined
    for (const file of [...required, '.modmind-complete']) {
      if (!(await fs.stat(await scopedFilePath(home, file))).isFile()) return undefined
    }
    return { home, bootJar: await scopedFilePath(home, `boot/${jars[0].name}`) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

export async function mavenBuildPreparation(root: string) {
  return { distribution: null, dependencyDownloadBytes: null, maven: { version, bytes: archiveBytes, host: archiveHost, sha512: archiveHash, ready: !!await installedMaven(root) } } as const
}

export async function mavenLauncher(root: string, project: string, offline: boolean, goal: 'package' | 'test' | 'validate' | 'compile', signal: AbortSignal, log: (value: string) => void, proxyUrl = '') {
  let proxy: { host: string; port: string } | undefined
  if (!offline && proxyUrl) {
    const url = new URL(proxyUrl)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    if (url.protocol !== 'http:' || url.username || url.password || !/^[a-z0-9_.:-]+$/i.test(host)) {
      throw Error('Maven 构建需要不含账号密码的 HTTP 代理。请在「开发与构建」检查代理设置')
    }
    proxy = { host, port: url.port || '80' }
  }
  let tool = await installedMaven(root)
  const toolRoot = await scopedFilePath(root, 'maven')
  if (!tool) {
    if (offline) throw Error('Maven 分发尚未缓存，请先联网准备后重试')
    const directory = await scopedFilePath(root, `maven/${distribution}`)
    await withToolInstallLock(directory, signal, async () => {
      if (await installedMaven(root)) return
      const { bavail, bsize } = await fs.statfs(root)
      if (bavail * bsize < 48 * 1024 * 1024) throw Error('可用空间不足，无法准备 Maven')
      const archive = path.join(toolRoot, `${distribution}-bin.zip`)
      log(`正在从 ${archiveHost} 准备 Apache Maven ${version}（${archiveBytes} B）\n`)
      await verifiedDownload.download({ sources: [{ id: 'apache', label: 'Apache Maven', url: archiveUrl }],
        destination: archive, expectedHash: { algorithm: 'sha512', value: archiveHash }, maxBytes: archiveBytes,
        retriesPerSource: 2, resume: true, signal })
      await installToolDirectory(directory, signal, async stage => {
        await safeExtractZip(archive, { dir: stage })
        return path.join(stage, distribution)
      }, required)
      await fs.unlink(archive).catch(() => undefined)
      log(`Apache Maven ${version} 已通过 SHA-512 校验\n`)
    })
    tool = await installedMaven(root)
  }
  if (!tool) throw Error('已准备的 Maven 分发无法读取')
  signal.throwIfAborted()
  let settings = path.join(tool.home, 'conf/settings.xml')
  if (proxy) {
    // The default Maven Resolver transport uses Maven settings for repository proxy selection.
    settings = await scopedFilePath(toolRoot, 'modmind-proxy-settings.xml')
    await fs.writeFile(settings, `<settings xmlns="http://maven.apache.org/SETTINGS/1.2.0">
  <proxies><proxy><id>modmind</id><active>true</active><protocol>http</protocol><host>${proxy.host}</host><port>${proxy.port}</port><nonProxyHosts>localhost|127.*|[::1]</nonProxyHosts></proxy></proxies>
</settings>`, { mode: 0o600 })
  }
  return [`-Dmaven.home=${tool.home}`, `-Dclassworlds.conf=${path.join(tool.home, 'bin/m2.conf')}`,
    `-Dmaven.multiModuleProjectDirectory=${project}`, '-classpath', tool.bootJar, 'org.codehaus.plexus.classworlds.launcher.Launcher',
    '--batch-mode', '--no-transfer-progress', '--non-recursive', ...(offline ? ['--offline'] : []),
    '--settings', settings,
    `-Dmaven.repo.local=${path.join(toolRoot, 'repository')}`, '-Dstyle.color=never', '-Dmaven.jar.forceCreation=true', goal]
}
