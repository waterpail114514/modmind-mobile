import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseGradleProperties } from '../../src/main/existingProjectMetadata'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import type { BuildPreparation } from '../shared/buildPreparation'

export const gradlePreflightTask = 'modmindVerifyDependencies'
export const gradlePreflightMarker = 'MODMIND_RESOLVED_CONFIGURATIONS='
const unresolvedMarker = 'MODMIND_UNRESOLVED_COORDINATE='
const coordinatePattern = '[\\w.-]{1,80}:[\\w.-]{1,80}:[\\w.+-]{1,80}'
const coordinateLimit = 40

async function gradleDistribution(project: string) {
  const wrapper = await scopedFilePath(project, 'gradle/wrapper/gradle-wrapper.properties')
  try {
    const stat = await fs.stat(wrapper)
    if (!stat.isFile() || stat.size > 64 * 1024) return null
    const properties = parseGradleProperties(await fs.readFile(wrapper, 'utf8'))
    const url = properties.distributionUrl?.replaceAll('\\:', ':')
    const match = /^https?:\/\/[^/\s@]+\/(?:[^?#\s]*\/)?(gradle-([0-9][A-Za-z0-9.+_-]{0,39})-(bin|all))\.zip$/.exec(url ?? '')
    if (!url || !match || (properties.distributionBase ?? 'GRADLE_USER_HOME') !== 'GRADLE_USER_HOME'
      || (properties.distributionPath ?? 'wrapper/dists') !== 'wrapper/dists') return null
    const host = new URL(url).hostname
    return { url, stem: match[1], version: match[2], variant: match[3] as 'bin' | 'all', host,
      sha256Pinned: /^[a-f0-9]{64}$/i.test(properties.distributionSha256Sum ?? '') }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof TypeError) return null
    throw error
  }
}

async function distributionLauncher(distribution: NonNullable<Awaited<ReturnType<typeof gradleDistribution>>>, cache: string) {
  try {
    const { url, stem, version } = distribution
    const key = BigInt('0x' + createHash('md5').update(url).digest('hex')).toString(36)
    const directory = `wrapper/dists/${stem}/${key}`
    const marker = await scopedFilePath(cache, `${directory}/${stem}.zip.ok`)
    const launcher = await scopedFilePath(cache, `${directory}/gradle-${version}/lib/gradle-launcher-${version}.jar`)
    const [installed, jar] = await Promise.all([fs.stat(marker), fs.stat(launcher)])
    return installed.isFile() && jar.isFile() && jar.size > 0 ? launcher : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// Launch the cached distribution directly so missing Wrapper data cannot initiate an offline download.
export async function cachedGradleLauncher(project: string, cache: string) {
  const distribution = await gradleDistribution(project)
  return distribution && distributionLauncher(distribution, cache)
}

export async function gradleBuildPreparation(project: string, cache: string): Promise<BuildPreparation> {
  const distribution = await gradleDistribution(project)
  if (!distribution) return { distribution: null, dependencyDownloadBytes: null }
  const { version, variant, host, sha256Pinned } = distribution
  return { distribution: { version, variant, host, sha256Pinned, ready: Boolean(await distributionLauncher(distribution, cache)) }, dependencyDownloadBytes: null }
}

export async function writeGradlePreflightScript(root: string) {
  const file = await scopedFilePath(root, 'build-preflight.init.gradle')
  await fs.writeFile(file, `
gradle.projectsEvaluated {
    gradle.rootProject.tasks.register('${gradlePreflightTask}') {
        doLast {
            def checked = 0
            def projects = gradle.rootProject.allprojects
            if (projects.size() > 16) throw new GradleException('ModMind preflight supports up to 16 Gradle subprojects')
            projects.each { project ->
                // Loom adds IDE launch libraries to runtimeClasspath even when an
                // ordinary build never resolves them. Check compilation and JAR inputs.
                def names = ['compileClasspath', 'annotationProcessor', 'clientCompileClasspath', 'clientAnnotationProcessor', 'includeInternal']
                def testSources = project.extensions.findByName('sourceSets')?.findByName('test')
                if (testSources && !testSources.allJava.isEmpty()) names += ['testCompileClasspath', 'testRuntimeClasspath', 'testAnnotationProcessor']
                names.each { name ->
                    def configuration = project.configurations.findByName(name)
                    if (configuration?.canBeResolved) {
                        if (checked >= 96) throw new GradleException('ModMind preflight supports up to 96 dependency configurations')
                        logger.lifecycle("ModMind: resolving \${project.path} \${name}")
                        def dependencies
                        try {
                            dependencies = configuration.incoming.artifactView {
                                componentFilter { id -> !(id instanceof org.gradle.api.artifacts.component.ProjectComponentIdentifier) }
                            }.files.files
                        } catch (Exception resolutionFailure) {
                            // Keep artifact resolution strict. Inspect its graph only
                            // for diagnostics, before Gradle formats the exception.
                            try {
                                def graph = configuration.incoming.resolutionResult
                                def root = graph.rootComponent.get()
                                def collect = { edges, kind, limit ->
                                    def seen = new LinkedHashSet()
                                    for (edge in edges) {
                                        if (!(edge instanceof org.gradle.api.artifacts.result.UnresolvedDependencyResult)) continue
                                        def selector = kind == 'direct' ? edge.requested : edge.attempted
                                        if (!(selector instanceof org.gradle.api.artifacts.component.ModuleComponentSelector)) continue
                                        def coordinate = "\${selector.group}:\${selector.module}:\${selector.version}"
                                        if (coordinate ==~ /${coordinatePattern}/ && seen.add(coordinate)) {
                                            logger.lifecycle('${unresolvedMarker}' + kind + '=' + coordinate)
                                            if (seen.size() == limit) break
                                        }
                                    }
                                }
                                collect(root.dependencies, 'direct', 20)
                                collect(graph.allDependencies, 'graph', 20)
                            } catch (Exception ignored) {
                                // Preserve the original error when graph details are unavailable.
                            }
                            throw resolutionFailure
                        }
                        if (dependencies.any { !it.exists() }) throw new GradleException("A local file dependency is missing in \${project.path} \${name}")
                        checked++
                    }
                }
            }
            if (!checked) throw new GradleException('No standard Java dependency configurations were found')
            logger.lifecycle('${gradlePreflightMarker}' + checked)
        }
    }
}
`, { mode: 0o600 })
  return file
}

const markerLine = new RegExp('^' + unresolvedMarker + '(direct|graph)=(' + coordinatePattern + ')$')
const missingInGradleError = new RegExp('(?:No cached version of |Could not (?:find|resolve) |Could not download [^\\r\\n(]{1,180}\\()(' + coordinatePattern + ')(?=\\s|$|[),:])', 'gi')

export function gradleResolutionCoordinates() {
  const direct = new Set<string>(), graph = new Set<string>()
  return {
    record(line: string) {
      const match = markerLine.exec(line)
      if (!match) return
      const entries = match[1] === 'direct' ? direct : graph
      if (entries.size < 20) entries.add(match[2])
    },
    ordered(log: string) {
      const coordinates = new Set([...direct, ...graph])
      for (const match of log.matchAll(missingInGradleError)) {
        if (coordinates.size >= coordinateLimit) break
        coordinates.add(match[1].replace(/\.$/, ''))
      }
      return [...coordinates]
    }
  }
}

export async function dependencyDeclarations(root: string, coordinates: string[]) {
  const declarations = new Map<string, { file: string; line: number }>()
  if (!coordinates.length) return declarations
  for (const relative of ['build.gradle', 'build.gradle.kts']) {
    const file = await scopedFilePath(root, relative)
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > 256 * 1024) continue
    const rows = (await fs.readFile(file, 'utf8')).split(/\r?\n/).map(line => /^\s*(?:\/\/|\/\*|\*)/.test(line) ? '' : line)
    for (const coordinate of coordinates) {
      if (declarations.has(coordinate)) continue
      const notation = coordinate.split(':', 2).join(':') + ':'
      const exact = rows.findIndex(line => line.includes('"' + coordinate + '"') || line.includes("'" + coordinate + "'"))
      const index = exact >= 0 ? exact : rows.findIndex(line => line.includes('"' + notation + '$'))
      if (index >= 0) declarations.set(coordinate, { file, line: index + 1 })
    }
  }
  return declarations
}
