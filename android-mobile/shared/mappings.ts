import { MAPPING_SOURCE_ROOT, type MappingClassResult, type MappingMember } from '../../src/shared/mappings'

export const mobileMappingVersions = ['1.20.1', '1.20.4', '1.21.1', '1.21.4', '1.21.11'] as const
export const mobileMappingKinds = ['field', 'method', 'constructor'] as const
export const mobileMappingMaxOffset = 25_000
export const mobileMappingPageSize = 20

const loaderDocs = new Map<string, { name: string; general: string; versions?: Readonly<Record<string, string>> }>([
  ['fabric', { name: 'Fabric 文档', general: 'https://docs.fabricmc.net/', versions: {
    '1.20.4': 'https://docs.fabricmc.net/1.20.4/',
    '1.21.1': 'https://docs.fabricmc.net/1.21.1/',
    '1.21.11': 'https://docs.fabricmc.net/1.21.11/'
  } }],
  ['quilt', { name: 'Quilt 文档', general: 'https://wiki.quiltmc.org/' }],
  ['forge', { name: 'Forge 文档', general: 'https://docs.minecraftforge.net/en/latest/', versions: { '1.20.1': 'https://docs.minecraftforge.net/en/1.20.1/' } }],
  ['neoforge', { name: 'NeoForge 文档', general: 'https://docs.neoforged.net/docs/gettingstarted/', versions: { '1.21.1': 'https://docs.neoforged.net/docs/1.21.1/gettingstarted/' } }],
  ['paper', { name: 'Paper API', general: 'https://docs.papermc.io/paper/dev/', versions: {
    '1.20.1': 'https://jd.papermc.io/paper/1.20.1/overview-summary.html',
    '1.21.1': 'https://jd.papermc.io/paper/1.21.1/overview-summary.html'
  } }],
  ['spigot', { name: 'Spigot API', general: 'https://hub.spigotmc.org/javadocs/spigot/' }],
  ['folia', { name: 'Folia 文档', general: 'https://docs.papermc.io/folia/' }]
])

export function mappingIndexSource(version: string) {
  if (mobileMappingVersions.some(value => value === version)) return `${MAPPING_SOURCE_ROOT}/${version}/index.html`
}

export function mappingLoaderDocs(loader: string, version: string) {
  const docs = loaderDocs.get(loader)
  if (!docs) return
  const versioned = docs.versions && Object.hasOwn(docs.versions, version) ? docs.versions[version] : undefined
  return { label: `${docs.name} · ${versioned ? version : '通用入口'}`, url: versioned ?? docs.general,
    version: versioned ? version : null, verifiedForTarget: Boolean(versioned) }
}

export function isJavaMappingProject(project: { kind: string; loader: string }) {
  return ['mod', 'modpack', 'server-plugin'].includes(project.kind)
    && ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge', 'paper', 'spigot', 'folia'].includes(project.loader)
}

export interface MobileMappingPage<T> {
  status: 'ready'
  version: string
  source: string
  cached: boolean
  revision: string
  namespaces: string[]
  offset: number
  total: number
  nextOffset: number | null
  items: T[]
}

type MappingUnavailable = { version: string; message: string } & (
  { status: 'unsupported'; supportedVersions: readonly string[] } |
  { status: 'cache_missing'; missing: 'index' | 'class'; source: string } |
  { status: 'not_found'; source: string }
)

export type MobileMappingSearch = MobileMappingPage<MappingClassResult> | MappingUnavailable
export type MobileMappingMembers = (MobileMappingPage<MappingMember> & { mappingClass: MappingClassResult; declaration: string }) | MappingUnavailable
