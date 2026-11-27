import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  filterMappingMembers, normalizeClassName, parseClassPage, parseIndexScript, rankMappingClasses
} from '../../feature-plugins/mappings/src/main/mappingService'
import { verifiedDownload } from '../../src/main/downloadService'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { MAPPING_SOURCE_ROOT, type MappingClassResult, type MappingMember } from '../../src/shared/mappings'
import { isJavaMappingProject, mobileMappingKinds, mobileMappingMaxOffset, mobileMappingPageSize, mobileMappingVersions,
  type MobileMappingMembers, type MobileMappingPage, type MobileMappingSearch } from '../shared/mappings'

const mib = 1024 * 1024
const fileBytes = 2 * mib
const cacheBytes = 12 * mib
const cacheFiles = 48
const pageSize = mobileMappingPageSize
const cacheFolder = 'mappings'
const publishedFile = (file: string) => mobileMappingVersions.some(version =>
  file === version + '-index.js' || file.startsWith(version + '-class-') && /^class-[a-f0-9]{64}\.html$/.test(file.slice(version.length + 1)))
const pendingFile = /^staging-[a-f0-9-]{36}(?:\.partial-[a-f0-9-]{36})?$/
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const valueText = (value: string, max: number) => value.length <= max && !/[\x00-\x1f]/.test(value)

type Project = { kind: string; loader: string; minecraftVersion: string }
type PageOptions = { offset?: number; revision?: string; allowNetwork?: boolean }
type MemberOptions = PageOptions & { className: string; query?: string; kind?: MappingMember['kind'] }

function supported(project: Project) {
  return isJavaMappingProject(project) && mobileMappingVersions.some(version => version === project.minecraftVersion)
}

function unsupported(version: string) {
  return { status: 'unsupported' as const, version, supportedVersions: mobileMappingVersions,
    message: '当前收录 Minecraft Java ' + mobileMappingVersions.join(' / ') + ' 的原版映射。' }
}

function cacheMissing(version: string, source: string, missing: 'index' | 'class') {
  return { status: 'cache_missing' as const, version, source, missing,
    message: missing === 'index' ? '本机还没有此版本的类索引。' : '本机还没有此类的成员映射。' }
}

function queryText(text: string, label: string) {
  const value = text.trim()
  if (!value || !valueText(value, 200)) throw Error(`${label}需为 1–200 个字符`)
  return value
}

function page<T>(version: string, source: string, loaded: { revision: string; cached: boolean }, namespaces: string[],
  items: T[], options: PageOptions): MobileMappingPage<T> {
  const offset = options.offset ?? 0
  if (!Number.isInteger(offset) || offset < 0 || offset > mobileMappingMaxOffset) throw Error('映射分页偏移无效')
  if ((offset > 0 || options.revision !== undefined) && options.revision !== loaded.revision) throw Error('映射来源已变更，请从第一页查询')
  return { status: 'ready', version, source, ...loaded, namespaces, offset, total: items.length,
    nextOffset: offset + pageSize < items.length ? offset + pageSize : null, items: items.slice(offset, offset + pageSize) }
}

function checkedIndex(version: string, text: string) {
  if (!text.startsWith('updateClassIndex(`') || !text.trimEnd().endsWith('`);')) throw Error('Mappings 类索引格式不完整')
  const index = parseIndexScript(version, text)
  if (index.classes.length < 1000 || index.classes.length > mobileMappingMaxOffset || index.namespaces.length > 12
    || !index.namespaces.includes('Mojang') || !index.namespaces.includes('Yarn')
    || index.namespaces.some(name => !/^[a-z0-9_-]{1,32}$/i.test(name))
    || index.classes.some(item => Object.values(item.names).some(name => !valueText(name, 256)))) throw Error('Mappings 类索引范围无效')
  return index
}

function checkedClass(mappingClass: MappingClassResult, text: string) {
  const title = `<title>${mappingClass.version} - ${mappingClass.pagePath.replaceAll('/', '.')}</title>`
  if (!text.includes(title) || !text.includes('<div class="A"><p>') || !text.includes('</main>') || !text.trimEnd().endsWith('</html>')) {
    throw Error('Mappings 类详情版本、名称或格式不匹配')
  }
  const detail = parseClassPage(mappingClass, text)
  if (!valueText(detail.declaration, 1024) || detail.members.length > mobileMappingMaxOffset || detail.members.some(member =>
    !valueText(member.type, 512) || Object.values(member.names).some(name => !valueText(name, 1024)))) throw Error('Mappings 成员内容超出范围')
  return detail
}

export class MobileMappings {
  constructor(private readonly root: string) {}

  async search(project: Project, input: PageOptions & { query: string }, owner?: AbortSignal): Promise<MobileMappingSearch> {
    const version = project.minecraftVersion
    if (!supported(project)) return unsupported(version)
    const query = queryText(input.query, '类查询词')
    const source = `${MAPPING_SOURCE_ROOT}/${version}/index.html`
    const index = await this.index(version, input, owner)
    if (!index) return cacheMissing(version, source, 'index')
    return page(version, source, { revision: index.revision, cached: index.cached }, index.value.namespaces, rankMappingClasses(index.value, query), input)
  }

  async members(project: Project, input: MemberOptions, owner?: AbortSignal): Promise<MobileMappingMembers> {
    const version = project.minecraftVersion
    if (!supported(project)) return unsupported(version)
    const className = normalizeClassName(queryText(input.className, '类名')).toLowerCase()
    const query = input.query === undefined ? undefined : queryText(input.query, '成员查询词')
    if (input.kind && !mobileMappingKinds.includes(input.kind)) throw Error('无效的映射成员类别')
    const index = await this.index(version, input, owner)
    const indexSource = `${MAPPING_SOURCE_ROOT}/${version}/index.html`
    if (!index) return cacheMissing(version, indexSource, 'index')
    const mappingClass = index.value.classes.find(entry => Object.values(entry.names).some(name => normalizeClassName(name).toLowerCase() === className))
    if (!mappingClass) return { status: 'not_found', version, source: indexSource, message: '在当前版本中找不到该完整类名。' }
    const source = `${MAPPING_SOURCE_ROOT}/${version}/${mappingClass.pagePath}.html`
    const detail = await this.load(`${version}-class-${hash(mappingClass.pagePath)}.html`, source, text => checkedClass(mappingClass, text), input.allowNetwork, owner)
    if (!detail) return cacheMissing(version, source, 'class')
    return { ...page(version, source, { revision: detail.revision, cached: index.cached && detail.cached }, index.value.namespaces,
      filterMappingMembers(detail.value.members, query, input.kind), input), mappingClass, declaration: detail.value.declaration }
  }

  private index(version: string, input: PageOptions, owner?: AbortSignal) {
    return this.load(`${version}-index.js`, `${MAPPING_SOURCE_ROOT}/${version}/class-index.js`, text => checkedIndex(version, text), input.allowNetwork, owner)
  }

  private async load<T>(key: string, url: string, parse: (text: string) => T, allowNetwork?: boolean, owner?: AbortSignal) {
    owner?.throwIfAborted()
    const file = await scopedFilePath(this.root, `${cacheFolder}/${key}`)
    const read = async (target: string, cached: boolean) => {
      const stat = await fs.lstat(target)
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > fileBytes) throw Error('Mappings 缓存大小或类型无效')
      const content = await fs.readFile(target, 'utf8')
      return { value: parse(content), revision: hash(content), cached, bytes: stat.size }
    }
    const existing = await read(file, true).catch(() => undefined)
    if (existing || allowNetwork !== true) return existing
    const signal = AbortSignal.any([AbortSignal.timeout(25_000), ...(owner ? [owner] : [])])
    return withProjectMutation(dirname(file), async () => {
      signal.throwIfAborted()
      const present = await read(file, true).catch(() => undefined)
      if (present) return present
      const disk = await fs.statfs(this.root, { bigint: true })
      if (disk.bavail * disk.bsize < BigInt(cacheBytes + fileBytes)) throw Error('可用空间不足，无法准备映射缓存')
      const folder = dirname(file)
      await fs.mkdir(folder, { recursive: true, mode: 0o700 })
      const files = await fs.readdir(folder)
      for (const stale of files.filter(name => pendingFile.test(name))) await fs.rm(join(folder, stale), { force: true })
      const staging = await scopedFilePath(this.root, `${cacheFolder}/staging-${randomUUID()}`)
      try {
        let candidate: Awaited<ReturnType<typeof read>> | undefined
        await verifiedDownload.download({ sources: [{ id: 'mappings-dev', label: 'mappings.dev', url }], destination: staging, signal,
          maxBytes: fileBytes, timeoutMs: 20_000, headersTimeoutMs: 12_000, stallTimeoutMs: 12_000, retriesPerSource: 1, trackActivity: false,
          validateUrl: value => { if (value.origin !== MAPPING_SOURCE_ROOT || value.href !== url) throw Error('映射来源地址无效') },
          validate: async staged => { candidate = await read(staged, false) } })
        signal.throwIfAborted()
        if (!candidate) throw Error('未取得已校验的映射内容')
        await this.makeRoom(folder, files, basename(file), candidate.bytes)
        await fs.rename(staging, file)
        return candidate
      } finally { await fs.rm(staging, { force: true }) }
    })
  }

  private async makeRoom(folder: string, files: string[], replacing: string, incomingBytes: number) {
    const retained = await Promise.all(files.filter(name => publishedFile(name) && name !== replacing).map(async name => {
      const file = join(folder, name)
      const stat = await fs.lstat(file)
      if (!stat.isFile() || stat.nlink !== 1) throw Error('映射缓存存在无效条目')
      return { file, name, bytes: stat.size, added: stat.mtimeMs }
    }))
    let bytes = incomingBytes + retained.reduce((sum, value) => sum + value.bytes, 0)
    let count = retained.length + 1
    const classes = retained.filter(value => value.name.includes('-class-')).sort((left, right) => left.added - right.added)
    for (const value of classes) {
      if (bytes <= cacheBytes && count <= cacheFiles) break
      await fs.rm(value.file, { force: true })
      bytes -= value.bytes
      count--
    }
    if (bytes > cacheBytes || count > cacheFiles) throw Error('映射缓存已超出限制')
  }
}
