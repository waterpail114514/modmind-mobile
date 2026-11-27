import { XMLParser } from 'fast-xml-parser'
import type { MobileWorkspace } from './workspace'
import { parseMavenPom } from './mavenBuild'

export const mavenDependencyScopes = ['compile', 'provided', 'runtime', 'test'] as const
type Scope = typeof mavenDependencyScopes[number]
type Input = { coordinate: string; scope?: Scope }
const coordinatePattern = /^([A-Za-z0-9][A-Za-z0-9_.-]{0,99}):([A-Za-z0-9][A-Za-z0-9_.-]{0,99}):([A-Za-z0-9][A-Za-z0-9_.+-]{0,99})$/
const central = 'https://repo.maven.apache.org/maven2/'
const list = <T>(value: T | T[] | undefined): T[] => Array.isArray(value) ? value : value === undefined ? [] : [value]
const metadata = XMLParser.getMetaDataSymbol() as symbol
type XmlNode = { [name: string]: XmlNode[]; [key: symbol]: { startIndex?: number } }

function repositoryUrl(value: unknown) {
  if (typeof value !== 'string' || value.includes('${')) return undefined
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url.href
  } catch { /* An expression or unsupported URL is still part of the user's POM. */ }
}

function addDeclaration(source: string, group: string, artifact: string, version: string, scope: Scope) {
  // The existing parser supplies opening tag positions on normalized XML. Write
  // to the original source so comments, formatting and the UTF-8 BOM survive.
  const normalized = source.replace(/\r\n?/g, '\n')
  const parser = new XMLParser({ preserveOrder: true, captureMetaData: true, processEntities: false })
  const nodes: XmlNode[] = parser.parse(normalized)
  const root = nodes.find(node => Object.keys(node).some(name => /(?:^|:)project$/.test(name)))
  const rootName = root && Object.keys(root).find(name => /(?:^|:)project$/.test(name))
  if (!root || !rootName) throw Error('无法识别 Maven 项目根元素')
  const containers = root[rootName].filter(node => Object.keys(node).some(name => /(?:^|:)dependencies$/.test(name)))
  if (containers.length > 1) throw Error('pom.xml 包含重复的直接依赖块，请先整理')
  const container = containers[0]
  const dependencyName = container && Object.keys(container).find(name => /(?:^|:)dependencies$/.test(name))
  const prefix = (dependencyName ?? rootName).replace(/[^:]+$/, '')
  const start = (container ?? root)[metadata]?.startIndex
  const opening = start === undefined ? undefined : /^<([\w.:-]+)(?:[^'"<>]|"[^"]*"|'[^']*')*>/.exec(normalized.slice(start))
  if (start === undefined || !opening || opening[1] !== (dependencyName ?? rootName)) throw Error('无法安全定位 pom.xml 的依赖声明')
  const [tag] = opening
  let offset = 0
  for (let index = 0; index < start; index++, offset++) if (source.startsWith('\r\n', offset)) offset++
  const newline = source.includes('\r\n') ? '\r\n' : source.includes('\r') && !source.includes('\n') ? '\r' : '\n'
  const element = (name: string, value: string) => `      <${prefix}${name}>${value}</${prefix}${name}>`
  const lines = [`    <${prefix}dependency>`, element('groupId', group), element('artifactId', artifact), element('version', version),
    ...(scope === 'compile' ? [] : [element('scope', scope)]), `    </${prefix}dependency>`]
  const tagEnd = offset + tag.length
  const remainder = source.slice(tagEnd)
  if (!dependencyName) {
    lines.unshift(`  <${prefix}dependencies>`)
    lines.push(`  </${prefix}dependencies>`)
  } else if (tag.endsWith('/>')) {
    return source.slice(0, tagEnd - 2) + '>' + newline + lines.join(newline) + newline + `  </${dependencyName}>` + remainder
  }
  return source.slice(0, tagEnd) + newline + lines.join(newline) + (/^[\r\n]/.test(remainder) ? '' : newline) + remainder
}

export function planMavenDependency(source: string, input: Input) {
  const coordinate = input.coordinate.trim()
  const parts = coordinatePattern.exec(coordinate)
  if (!parts || /^(LATEST|RELEASE)$/i.test(parts[3])) throw Error('请输入固定版本的 Maven 坐标（group:artifact:version）')
  const [, group, artifact, version] = parts
  const scope = input.scope ?? 'compile'
  if (!mavenDependencyScopes.includes(scope)) throw Error('Maven 依赖范围无效')
  const pom = parseMavenPom(source)
  const dependency = list<{ groupId?: string; artifactId?: string; type?: string; classifier?: string; scope?: string; version?: string }>(
    pom.dependencies?.dependency).find(item => item?.groupId === group && item.artifactId === artifact && (item.type ?? 'jar') === 'jar' && !item.classifier)
  if (dependency && (dependency.version !== version || (dependency.scope ?? 'compile') !== scope)) {
    throw Error(`pom.xml 已声明 ${group}:${artifact}（${dependency.version ?? '由项目管理'} / ${dependency.scope ?? 'compile'}），请在原声明修改`)
  }
  const declared = list<{ id?: string; url?: string }>(pom.repositories?.repository)
  const repositories = declared.flatMap(item => {
    const url = repositoryUrl(item?.url)
    return url ? [{ id: typeof item?.id === 'string' ? item.id.slice(0, 120) : '', url, source: 'pom' as const }] : []
  })
  const known = declared.some(item => item?.id === 'central') ? repositories : [...repositories, { id: 'central', url: central, source: 'default' as const }]
  const content = dependency ? source : addDeclaration(source, group, artifact, version, scope)
  parseMavenPom(content)
  return { content, preview: { path: 'pom.xml' as const, coordinate, scope, repositories: known.slice(0, 24),
    repositoriesIncomplete: repositories.length !== declared.length || known.length > 24 || Boolean(pom.parent || pom.profiles),
    status: dependency ? 'declared' as const : 'add' as const, resolution: 'pending_build' as const } }
}

async function projectPlan(workspace: MobileWorkspace, projectId: string, input: Input) {
  const project = await workspace.project(projectId)
  if (project.kind === 'modpack' || project.buildSystem !== 'maven') throw Error('此操作需要 Maven 项目的根 pom.xml')
  const doc = await workspace.read(projectId, 'pom.xml', undefined, true)
  if (!doc.exists || !doc.revision) throw Error('项目缺少可读的 pom.xml')
  const { content, preview } = planMavenDependency(doc.content, input)
  return { content, preview: { ...preview, revision: doc.revision } }
}

export async function previewMavenDependency(workspace: MobileWorkspace, projectId: string, input: Input) {
  return (await projectPlan(workspace, projectId, input)).preview
}

export async function addMavenDependency(workspace: MobileWorkspace, projectId: string, input: Input & { revision: string }) {
  const { content, preview } = await projectPlan(workspace, projectId, input)
  if (preview.revision !== input.revision) throw Error('pom.xml 已变化，请重新预览依赖')
  if (preview.status === 'declared') return { ...preview, changed: false }
  const doc = await workspace.save(projectId, { path: preview.path, content, revision: input.revision })
  return { ...preview, status: 'declared' as const, revision: doc.revision, changed: true }
}
