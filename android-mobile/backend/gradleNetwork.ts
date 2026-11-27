import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { isGradleDistributionFailure } from '../../src/main/gradleFailure'
import type { BuildNetworkFailure } from '../src/types'

// Same canonical Maven Central and Plugin Portal sources as the desktop policy.
// Keep each repository object so the project's filters and metadata rules survive.
const MIRRORS = {
  'https://repo.maven.apache.org/maven2': 'https://repo.huaweicloud.com/repository/maven/',
  'https://repo1.maven.org/maven2': 'https://repo.huaweicloud.com/repository/maven/',
  'https://plugins.gradle.org/m2': 'https://maven.aliyun.com/repository/gradle-plugin/'
}
const MIRROR_HOSTS = new Set(Object.values(MIRRORS).map(value => new URL(value).hostname))
export const gradleCanonicalRepository = (host?: string) => Object.keys(MIRRORS).some(value => new URL(value).hostname === host)

export const gradleRepositoryInit = `
import org.gradle.api.artifacts.repositories.MavenArtifactRepository
def mirrors = [${Object.entries(MIRRORS).map(([from, to]) => `'${from}': '${to}'`).join(', ')}]
def configureRepositories = { repositories ->
    repositories.withType(MavenArtifactRepository).all { repository ->
        def uri = repository.url
        if (uri == null || uri.userInfo || uri.query || uri.fragment) return
        def mirror = mirrors[uri.toString().replaceAll('/+$', '')]
        if (mirror == null || !repository.metaClass.respondsTo(repository, 'getConfiguredCredentials')) return
        try {
            if (repository.getConfiguredCredentials()?.isPresent()) return
        } catch (Exception ignored) { return }
        repository.setUrl(mirror)
    }
}
beforeSettings { settings ->
    def repositories = settings.pluginManagement.repositories
    configureRepositories(repositories)
    if (repositories.isEmpty()) {
        def implicitPortal = repositories.gradlePluginPortal()
        repositories.whenObjectAdded { added ->
            if (added != implicitPortal) repositories.remove(implicitPortal)
        }
    }
    configureRepositories(settings.dependencyResolutionManagement.repositories)
}
beforeProject { project ->
    configureRepositories(project.buildscript.repositories)
    configureRepositories(project.repositories)
}
`

export async function gradleMirrorScript(root: string) {
  const digest = createHash('sha256').update(gradleRepositoryInit).digest('hex').slice(0, 16)
  const file = await scopedFilePath(root, `build-repositories-${digest}.init.gradle`)
  await fs.writeFile(file, gradleRepositoryInit, { mode: 0o600 })
  return file
}

export function gradleProxyArguments(value: string): string[] {
  if (!value) return []
  const proxy = new URL(value)
  if (proxy.protocol !== 'http:' || proxy.username || proxy.password) throw Error('Gradle 需要不含账号密码的 HTTP 代理。可在「开发与构建」更改代理，再重试联网构建')
  const host = proxy.hostname.replace(/^\[|\]$/g, '')
  return ['-Dhttp.proxyHost=' + host, '-Dhttp.proxyPort=' + (proxy.port || '80'),
    '-Dhttps.proxyHost=' + host, '-Dhttps.proxyPort=' + (proxy.port || '80')]
}

const OFFLINE_MISS = /no cached|not available (?:in|for) offline|offline mode.*not.*cache|offline mode.*has not been downloaded/i
const REQUEST_FAILURE = /Could not (?:GET|HEAD|get resource)|timed? out|UnknownHostException|Connection reset|status code\s*[:=]?\s*(?:404|408|429|5\d\d)/i
const MISSING_LOCATIONS = /^[ \t]*(?:>[ \t]*)?Could not find [^\r\n]{1,512}\r?\n[ \t]*Searched in the following locations:\r?\n((?:[ \t]*-[ \t]+[^\r\n]{1,768}(?:\r?\n|$)){1,16})/gim

export function gradleNetworkFailure(log: string, offline: boolean): BuildNetworkFailure | undefined {
  if (offline) return OFFLINE_MISS.test(log) ? { code: 'cache-missing' as const } : undefined
  const distribution = isGradleDistributionFailure(log)
  const request = log.split(/\r?\n/).filter(line => REQUEST_FAILURE.test(line) || distribution && /Downloading https?:\/\//i.test(line))
  // Gradle may render a Maven 404 as a missing artifact with a list of searched locations.
  const missing = [...log.matchAll(MISSING_LOCATIONS)].map(match => match[1])
  const hosts = [...request, ...missing].flatMap(line => [...line.matchAll(/https?:\/\/[^\s'"<>]+/gi)].flatMap(match => {
    try { return [new URL(match[0]).hostname] } catch { return [] }
  }))
  const mirror = hosts.find(host => MIRROR_HOSTS.has(host))
  const host = mirror ?? hosts[0]
  const source = host ? { host } : {}
  if (/status code\s*[:=]?\s*407|Proxy Authentication Required|Unable to tunnel through proxy/i.test(log)) return { code: 'proxy' as const, ...source }
  if (/SSLHandshakeException|PKIX path building failed|unable to find valid certification path/i.test(log)) return { code: 'certificate' as const, ...source }
  if (distribution) return { code: 'distribution' as const, ...source }
  if (host && (REQUEST_FAILURE.test(log) || missing.length)) return { code: mirror ? 'mirror' as const : 'repository' as const, ...source }
  return undefined
}

export const gradleNetworkTimeouts = ' -Dsun.net.client.defaultConnectTimeout=30000 -Dsun.net.client.defaultReadTimeout=60000'
  + ' -Dorg.gradle.internal.http.connectionTimeout=30000 -Dorg.gradle.internal.http.socketTimeout=60000'
