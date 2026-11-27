import { promises as fs, createWriteStream } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { finished, pipeline } from 'node:stream/promises'
import { Transform, type Readable } from 'node:stream'
import { crc32 } from 'node:zlib'
import yauzl from 'yauzl'
import yazl from 'yazl'
import Ajv from 'ajv'
import type { ProjectInfo } from '../../../../src/shared/types'
import { dataPackKind, dataPackObject, dataPackPath, dataPackVersion, newDataPackContent, type DataPackDocument, type DataPackEntry, type DataPackHistoryEntry, type DataPackInfo, type DataPackKind, type DataPackValidation } from '../../../../src/shared/dataPack'
import { dataPackStarterMetadata } from '../../../../src/shared/dataPackStarter'
import { packFormatRangeIncludes } from '../../../../src/shared/resourcePack'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { archiveEntries, archiveRead } from '../../../../src/main/archiveInspection'
import { bundledVanillaItems } from '../../../item-editor/src/main/itemCatalogBundled'

const FILE_LIMIT = 1024 * 1024, PACK_LIMIT = 64 * 1024 * 1024, ENTRY_LIMIT = 10000
const hash = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex')
const metadataVersions = new Set(['1.20.1', '1.20.4', '1.20.6', '1.21', '1.21.1', '1.21.4', '1.21.11', '26.3'])
function newMetadata(project: ProjectInfo, name: string): string {
  if (!metadataVersions.has(project.minecraftVersion)) throw new Error('当前版本的数据包元数据尚未适配，可导入已有数据包后编辑与导出')
  return dataPackStarterMetadata(project.minecraftVersion, name)
}
const parents = ['datapacks', 'openloader/data', 'config/openloader/data', 'paxi/datapacks', 'config/paxi/datapacks', 'overrides/datapacks', 'overrides/config/openloader/data', 'overrides/config/paxi/datapacks']
const ajv = new Ajv({ allErrors: true, strict: false })
const reference = { type: 'string', pattern: '^#?(?:[a-z0-9_.-]+:)?[a-z0-9_.-]+(?:/[a-z0-9_.-]+)*$' }
const resultSchema = { type: 'object', required: ['count'], properties: { count: { type: 'integer', minimum: 1, maximum: 99 } } }
const tagValidator = ajv.compile({ type: 'object', required: ['values'], properties: { replace: { type: 'boolean' }, values: { type: 'array', items: { anyOf: [reference, { type: 'object', required: ['id'], properties: { id: reference, required: { type: 'boolean' } } }] } } } })
const recipeValidators = new Map<string, ReturnType<typeof ajv.compile>>()
const itemRegistries = new Map(['1.20.1', '1.21.1'].map(version => [version, new Set(bundledVanillaItems(version)?.map(item => item.id))]))
function referenceWarnings(version: string, kind: DataPackKind, value: Record<string, any>): string[] {
  const refs: unknown[] = []
  if (kind === 'item-tag' || kind === 'block-tag') {
    for (const entry of Array.isArray(value.values) ? value.values : []) {
      if (typeof entry === 'string' || entry?.required !== false) refs.push(entry?.id ?? entry)
    }
  } else if (kind.startsWith('recipe')) {
    const slots = kind === 'recipe-shaped' ? Object.values(dataPackObject(value.key)) : value.ingredients
    for (const slot of Array.isArray(slots) ? slots.flat() : []) {
      refs.push(typeof slot?.tag === 'string' ? '#' + slot.tag : slot?.item ?? slot)
    }
    refs.push(value.result?.id ?? value.result?.item)
  } else if (kind === 'loot-block') {
    for (const pool of Array.isArray(value.pools) ? value.pools : []) {
      for (const entry of Array.isArray(pool?.entries) ? pool.entries : []) if (entry?.type === 'minecraft:item') refs.push(entry.name)
    }
  }
  const known = kind === 'block-tag' ? undefined : itemRegistries.get(version)
  const unresolved = new Set<string>()
  for (const ref of refs) {
    if (typeof ref !== 'string' || !ref) continue
    const id = ref.includes(':') ? ref : 'minecraft:' + ref
    if (id.startsWith('minecraft:') && known?.has(id.slice('minecraft:'.length))) continue
    unresolved.add(ref)
  }
  const preview = [...unresolved].slice(0, 6).map(ref => ref.slice(0, 96)).join('、')
  return unresolved.size ? [`目标游戏仍需核对 ${unresolved.size} 个引用：${preview}`] : []
}
function recipeValidator(version: string, shaped: boolean) {
  const modern = dataPackVersion(version, '1.21.2'), resultId = dataPackVersion(version, '1.20.5') ? 'id' : 'item', key = `${modern}:${resultId}:${shaped}`
  if (!recipeValidators.has(key)) {
    const ingredient = modern ? { anyOf: [reference, { type: 'array', minItems: 1, items: reference }] } : { anyOf: [
      { type: 'object', required: ['item'], properties: { item: reference } }, { type: 'object', required: ['tag'], properties: { tag: reference } }, { type: 'array', minItems: 1, items: { type: 'object' } }
    ] }
    recipeValidators.set(key, ajv.compile({ type: 'object', required: ['type', 'result', ...(shaped ? ['pattern', 'key'] : ['ingredients'])], properties: {
      result: { ...resultSchema, required: [resultId], properties: { count: { type: 'integer', minimum: 1, maximum: dataPackVersion(version, '1.21') ? 99 : 64 }, [resultId]: { ...reference, pattern: reference.pattern.replace('^#?', '^') } } },
      pattern: { type: 'array', minItems: 1, maxItems: 3, items: { type: 'string', minLength: 1, maxLength: 3 } },
      key: { type: 'object', minProperties: 1, propertyNames: { pattern: '^[^ ]$' }, additionalProperties: ingredient },
      ingredients: { type: 'array', minItems: 1, maxItems: 9, items: ingredient }
    } }))
  }
  return recipeValidators.get(key)!
}
export function validateDataPackContent(version: string, file: string, content: string): DataPackValidation {
  const errors: string[] = [], warnings: string[] = []
  if (Buffer.byteLength(content) > FILE_LIMIT) return { valid: false, errors: ['文件超过 1 MiB，请使用文件工作台处理'], warnings }
  const directory = file.match(/^data\/[^/]+\/(tags\/(?:blocks?|items?)|recipes?|loot_tables?|advancements?|functions?|predicates?)\//)?.[1]
  if (directory && metadataVersions.has(version) && directory.endsWith('s') === dataPackVersion(version, '1.21')) {
    errors.push(`Minecraft ${version} 使用 ${directory.endsWith('s') ? directory.slice(0, -1) : directory + 's'}/ 目录`)
  }
  if (!metadataVersions.has(version)) warnings.push('当前版本尚未核对数据包目录及规则，需在目标游戏验证。')
  if (file.endsWith('.mcfunction')) {
    warnings.push('命令文件尚未进行命令语义校验，需要在目标游戏版本中验证。')
    return { valid: !errors.length, errors, warnings }
  }
  try {
    const value: unknown = JSON.parse(content.replace(/^\uFEFF/, ''))
    if (!value || typeof value !== 'object' || Array.isArray(value) && !/\/predicates?\//.test(file)) throw new Error('此类数据文件必须是 JSON 对象')
    const obj = dataPackObject(value), kind = dataPackKind(file, value)
    const validator = kind.endsWith('-tag') ? tagValidator : kind.startsWith('recipe') ? recipeValidator(version, kind === 'recipe-shaped') : null
    if (validator && !validator(value)) errors.push(...(validator.errors ?? []).map(error => `${error.instancePath || '/'}：${error.message}`))
    if (kind === 'recipe-shaped' && Array.isArray(obj.pattern) && obj.pattern.every((s: unknown) => typeof s === 'string')) {
      if (new Set(obj.pattern.map((s: string) => s.length)).size !== 1) errors.push('配方每一行的宽度必须相同')
      const used = new Set<string>(obj.pattern.join('').replaceAll(' ', '').split(''))
      if (!used.size) errors.push('配方不能为空')
      for (const symbol of used) if (!(symbol in dataPackObject(obj.key))) errors.push(`配方符号 ${symbol} 没有对应材料`)
      for (const symbol of Object.keys(dataPackObject(obj.key))) if (!used.has(symbol)) errors.push(`配方材料 ${symbol} 没有用于图案`)
    }
    if (/\/recipes?\//.test(file) && !kind.startsWith('recipe')) warnings.push('此配方类型仅检查 JSON 结构，需要目标游戏或加载器进一步校验。')
    if (kind === 'loot-block') {
      if (!Array.isArray(obj.pools)) errors.push('掉落表缺少 pools 数组')
      else for (const pool of obj.pools) {
        if (!Array.isArray(pool?.entries)) errors.push('掉落池缺少 entries 数组')
        if (typeof pool?.rolls === 'number' && (!Number.isFinite(pool.rolls) || pool.rolls < 0)) errors.push('抽取次数必须是非负数')
        for (const entry of Array.isArray(pool?.entries) ? pool.entries : []) if (entry.type === 'minecraft:item' && (typeof entry.name !== 'string' || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(entry.name))) errors.push('掉落物 ID 无效')
      }
      warnings.push('掉落条件、函数及运行时内容仍需游戏验证。')
    }
    if (kind === 'advancement') {
      const criteria = Object.entries(dataPackObject(obj.criteria))
      if (!criteria.length) errors.push('进度至少需要一项 criteria 条件')
      for (const [name, condition] of criteria) {
        const trigger = dataPackObject(condition).trigger
        if (typeof trigger !== 'string' || !/^(?:[a-z0-9_.-]+:)?[a-z0-9_./-]+$/.test(trigger)) {
          errors.push(`进度条件 ${name} 的 trigger 无效`)
        }
      }
      if (obj.requirements !== undefined) {
        const names = new Set(criteria.map(([name]) => name))
        const groups: unknown = obj.requirements
        if (!Array.isArray(groups) || !groups.length || groups.some(group =>
          !Array.isArray(group) || !group.length || group.some(name => typeof name !== 'string' || !names.has(name))
        )) errors.push('requirements 必须由非空条件组组成，并引用已定义的条件')
        else if (new Set(groups.flat()).size !== names.size) errors.push('requirements 需要覆盖所有已定义的条件')
      }
    }
    if (['json', 'advancement', 'predicate'].includes(kind)) warnings.push('此类型仅检查 JSON 结构，尚未进行完整游戏语义校验。')
    if (!errors.length) warnings.push(...referenceWarnings(version, kind, obj))
  } catch (error) { errors.push(error instanceof Error ? error.message : String(error)) }
  return { valid: !errors.length, errors, warnings }
}
function relative(value: string): string {
  if (!value || value.includes('\\') || value.includes(':') || value.includes('\0') || path.posix.isAbsolute(value) || value.split('/').some(s => !s || s === '.' || s === '..')) throw new Error('数据包路径无效')
  return value
}
function editable(file: string): string {
  relative(file)
  if (!/^data\/[a-z0-9_.-]+\/[a-z0-9_./-]+\.(?:json|mcfunction)$/.test(file)) throw new Error('只能编辑数据包 data/ 下的 JSON 或函数文件')
  return file
}
async function exists(file: string): Promise<boolean> { return fs.access(file).then(() => true).catch(() => false) }
async function saveHistory(project: ProjectInfo, root: string, file: string, content: string, operation: DataPackHistoryEntry['operation'] = 'edit'): Promise<string> {
  const directory = path.join(project.path, '.modmind/data-pack-history'); await assertContentTarget(project.path, directory); await fs.mkdir(directory, { recursive: true })
  const extension = operation === 'delete' ? 'deleted' : 'json'
  const target = path.join(directory, `${Date.now()}-${randomUUID()}.${extension}`); await fs.writeFile(target, JSON.stringify({ root, path: file, content }))
  const names = (await fs.readdir(directory)).filter(name => /^\d+-[a-f0-9-]+\.(?:json|deleted)$/.test(name)).sort().reverse()
  let bytes = 0
  for (let i = 0; i < names.length; i++) { const candidate = path.join(directory, names[i]); await assertContentTarget(project.path, candidate); bytes += (await fs.stat(candidate)).size; if (i >= 50 || bytes > 32 * 1024 * 1024) await fs.unlink(candidate) }
  return path.relative(project.path, target)
}
export async function dataPackHistory(project: ProjectInfo, root: string, maxBytes = FILE_LIMIT) {
  const info = await pack(project, root)
  if (info.archived) throw new Error('请先解包编辑')
  const directory = path.join(project.path, '.modmind/data-pack-history'); await assertContentTarget(project.path, directory)
  const result: Array<DataPackHistoryEntry & { root: string }> = []
  const baselines = new Map<string, string | null>()
  for (const name of (await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })).filter(name => /^\d+-[a-f0-9-]+\.(?:json|deleted)$/.test(name)).sort().reverse().slice(0, 50)) {
    const file = path.join(directory, name); await assertContentTarget(project.path, file)
    if ((await fs.stat(file)).size > 2 * FILE_LIMIT) continue
    const value = JSON.parse(await fs.readFile(file, 'utf8')); if (value.root !== root) continue
    editable(value.path)
    if (typeof value.content !== 'string' || Buffer.byteLength(value.content) > maxBytes) continue
    const current = path.join(project.path, root, value.path); await assertContentTarget(project.path, current)
    const stat = await fs.stat(current).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
    if (stat && (!stat.isFile() || stat.size > maxBytes)) continue
    if (!baselines.has(value.path)) baselines.set(value.path, await readBytes(project, info, value.path, maxBytes).then(hash).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error }))
    result.push({ id: name, root, path: value.path, at: Number(name.split('-')[0]), baseline: baselines.get(value.path) ?? null, operation: name.endsWith('.deleted') ? 'delete' : 'edit' })
  }
  return { entries: result }
}
export async function restoreDataPackHistory(project: ProjectInfo, root: string, id: string, baseline: string | null, maxBytes = FILE_LIMIT): Promise<DataPackDocument> {
  if (!/^\d+-[a-f0-9-]+\.(?:json|deleted)$/.test(id)) throw new Error('恢复记录无效')
  const file = path.join(project.path, '.modmind/data-pack-history', id); await assertContentTarget(project.path, file)
  if ((await fs.stat(file)).size > 2 * FILE_LIMIT) throw new Error('恢复记录过大')
  const value = JSON.parse(await fs.readFile(file, 'utf8')); if (value.root !== root) throw new Error('恢复记录不属于当前数据包')
  if (typeof value.content !== 'string') throw new Error('恢复记录内容无效')
  return commitDataPackDocument(project, { root, path: editable(value.path), content: value.content, baseline }, maxBytes, true)
}
async function localFiles(project: ProjectInfo, root: string): Promise<string[]> {
  const files: string[] = []
  const walk = async (dir: string, prefix: string): Promise<void> => {
    await assertContentTarget(project.path, dir)
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })) {
      if (files.length >= ENTRY_LIMIT) throw new Error('数据包超过 10000 个文件，请使用文件工作台处理')
      const rel = `${prefix}${entry.name}`, target = path.join(dir, entry.name)
      await assertContentTarget(project.path, target)
      if (entry.isDirectory()) await walk(target, rel + '/')
      else if (entry.isFile()) files.push(rel)
    }
  }
  await walk(path.join(project.path, root, 'data'), 'data/')
  return files
}
export async function listDataPacks(project: ProjectInfo, options?: { limit: number; countFiles: boolean }): Promise<DataPackInfo[]> {
  const result: DataPackInfo[] = []
  const count = async (root: string) => options?.countFiles === false ? 0 : (await localFiles(project, root)).length
  if (project.kind !== 'modpack') {
    result.push({ root: 'src/main/resources', name: project.name, source: 'mod', files: await count('src/main/resources') })
    return result
  }
  for (const parent of parents) {
    const dir = path.join(project.path, parent); await assertContentTarget(project.path, dir)
    if (await exists(path.join(dir, 'pack.mcmeta')) || await exists(path.join(dir, 'data'))) result.push({ root: parent, name: path.posix.basename(parent), source: 'pack', files: await count(parent) })
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })) {
      if (options && result.length >= options.limit) return result
      const root = `${parent}/${entry.name}`; await assertContentTarget(project.path, path.join(project.path, root))
      if (entry.isDirectory() && (await exists(path.join(project.path, root, 'pack.mcmeta')) || await exists(path.join(project.path, root, 'data')))) result.push({ root, name: entry.name, source: 'pack', files: await count(root) })
      else if (entry.isFile() && entry.name.endsWith('.zip')) result.push({ root, name: entry.name, source: 'pack', archived: true, files: 0 })
    }
  }
  if (await exists(path.join(project.path, 'kubejs/data'))) result.push({ root: 'kubejs', name: 'KubeJS 数据', source: 'pack', files: await count('kubejs') })
  return result
}
async function pack(project: ProjectInfo, root: string): Promise<DataPackInfo> {
  relative(root)
  if (project.kind !== 'modpack') {
    if (root !== 'src/main/resources') throw new Error('数据包不属于当前模组项目')
    await assertContentTarget(project.path, path.join(project.path, root))
    return { root, name: project.name, source: 'mod', files: 0 }
  }
  if (root !== 'kubejs' && !parents.some(parent => root === parent || root.startsWith(parent + '/') && !root.slice(parent.length + 1).includes('/'))) throw new Error('数据包不属于当前项目')
  const target = path.join(project.path, root); await assertContentTarget(project.path, target)
  const stat = await fs.stat(target).catch(() => null)
  if (!stat || stat.isFile() && !root.endsWith('.zip') || stat.isDirectory() && !await exists(path.join(target, 'data')) && !await exists(path.join(target, 'pack.mcmeta'))) throw new Error('数据包不存在，请刷新列表')
  return { root, name: path.posix.basename(root), source: 'pack', archived: stat.isFile(), files: 0 }
}
async function readBytes(project: ProjectInfo, info: DataPackInfo, file: string, maxBytes = FILE_LIMIT): Promise<Buffer> {
  if (info.archived) return archiveRead(path.join(project.path, info.root), file)
  const target = path.join(project.path, info.root, relative(file)); await assertContentTarget(project.path, target)
  if ((await fs.stat(target)).size > maxBytes) throw new Error(maxBytes === FILE_LIMIT ? '文件超过 1 MiB，请使用文件工作台处理' : '文件过大，请使用文件工作台处理')
  return fs.readFile(target)
}
export async function listDataPackEntries(project: ProjectInfo, root: string): Promise<DataPackEntry[]> {
  const info = await pack(project, root)
  const files = info.archived ? await archiveEntries(path.join(project.path, root)) : await localFiles(project, root)
  if (files.length > ENTRY_LIMIT) throw new Error('数据包超过 10000 个文件')
  return files.filter(file => /^data\/[^/]+\/.+\.(?:json|mcfunction)$/.test(file)).sort().map(file => ({ path: file, kind: dataPackKind(file), id: file.replace(/^data\/([^/]+)\//, '$1:').replace(/\.(?:json|mcfunction)$/, '') }))
}
export async function readDataPackDocument(project: ProjectInfo, root: string, file: string, maxBytes = FILE_LIMIT): Promise<DataPackDocument> {
  editable(file)
  const info = await pack(project, root), bytes = await readBytes(project, info, file, maxBytes)
  if (bytes.length > maxBytes) throw new Error(maxBytes === FILE_LIMIT ? '文件超过 1 MiB' : '文件过大，请使用文件工作台处理')
  const content = bytes.toString('utf8').replace(/^\uFEFF/, '')
  let value: unknown; try { value = JSON.parse(content) } catch { /* A broken file remains editable in source mode. */ }
  return { path: file, id: file.replace(/^data\/([^/]+)\//, '$1:').replace(/\.(?:json|mcfunction)$/, ''), kind: dataPackKind(file, value), content, baseline: hash(bytes), validation: validateDataPackContent(project.minecraftVersion, file, content) }
}
type DataPackEdit = { root: string; path: string; content: string; baseline: string | null }
export function writeDataPackDocument(project: ProjectInfo, input: DataPackEdit, maxBytes = FILE_LIMIT): Promise<DataPackDocument> {
  return commitDataPackDocument(project, input, maxBytes, false)
}
async function commitDataPackDocument(project: ProjectInfo, input: DataPackEdit, maxBytes: number, restoring: boolean): Promise<DataPackDocument> {
  return withProjectMutation(project.path, async () => {
    const info = await pack(project, input.root); if (info.archived) throw new Error('ZIP 数据包请先解包编辑，原 ZIP 会保留')
    editable(input.path)
    if (Buffer.byteLength(input.content) > maxBytes) throw new Error('文件过大，请使用文件工作台处理')
    if (!restoring) {
      const validation = validateDataPackContent(project.minecraftVersion, input.path, input.content)
      if (!validation.valid) throw new Error(validation.errors.join('\n'))
    }
    const target = path.join(project.path, input.root, input.path); await assertContentTarget(project.path, target)
    const previous = await readBytes(project, info, input.path, maxBytes).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
    if ((previous ? hash(previous) : null) !== input.baseline) throw new Error('文件已被其他操作修改。草稿已保留，请重新打开或另存为新文件')
    await fs.mkdir(path.dirname(target), { recursive: true })
    if (previous) await saveHistory(project, input.root, input.path, previous.toString('utf8'))
    const pending = `${target}.pending-${randomUUID()}`
    try { await fs.writeFile(pending, input.content, { flag: 'wx' }); await fs.rename(pending, target) } finally { await fs.rm(pending, { force: true }).catch(() => undefined) }
    return readDataPackDocument(project, input.root, input.path)
  })
}
export async function removeDataPackDocument(project: ProjectInfo, root: string, file: string, baseline: string, maxBytes = FILE_LIMIT): Promise<{ removed: string; recoveryPath: string }> {
  return withProjectMutation(project.path, async () => {
    const info = await pack(project, root); if (info.archived) throw new Error('请先解包编辑')
    const bytes = await readBytes(project, info, editable(file), maxBytes)
    if (hash(bytes) !== baseline) throw new Error('文件已改变，请刷新后重试')
    const recoveryPath = await saveHistory(project, root, file, bytes.toString('utf8'), 'delete')
    await fs.unlink(path.join(project.path, root, file))
    return { removed: file, recoveryPath }
  })
}
export async function createDataPack(project: ProjectInfo, name: string, parent: 'datapacks' | 'overrides/datapacks' = 'datapacks'): Promise<DataPackInfo> {
  if (!/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(name) || name.includes('..')) throw new Error('数据包名称请使用小写字母、数字、下划线或短横线')
  return withProjectMutation(project.path, async () => {
    if (project.kind !== 'modpack') return (await listDataPacks(project))[0]
    const root = `${parent}/${name}`, target = path.join(project.path, root)
    await assertContentTarget(project.path, target)
    if (await exists(target)) throw new Error('同名数据包已存在')
    const metadata = newMetadata(project, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    const pending = path.join(project.path, '.modmind', 'data-pack-stage-' + randomUUID())
    await assertContentTarget(project.path, pending)
    try {
      await fs.mkdir(path.join(pending, 'data'), { recursive: true })
      await fs.writeFile(path.join(pending, 'pack.mcmeta'), metadata)
      await fs.rename(pending, target)
    } finally { await fs.rm(pending, { recursive: true, force: true }) }
    return { root, name, source: 'pack', files: 0 }
  })
}
export async function createDataPackEntry(project: ProjectInfo, root: string, kind: DataPackKind, namespace: string, id: string): Promise<DataPackDocument> {
  return writeDataPackDocument(project, { root, path: dataPackPath(project.minecraftVersion, namespace, id, kind), content: newDataPackContent(project.minecraftVersion, kind), baseline: null })
}
type DataPackWorkLimits = { signal: AbortSignal; maxFiles: number; maxBytes: number }
type DataPackImportOptions = DataPackWorkLimits & { name: string; stagingDirectory: string }
type DataPackReport = DataPackValidation & { checkedFiles: number; truncated?: boolean }

export async function importDataPack(project: ProjectInfo, source: string, options?: DataPackImportOptions): Promise<DataPackInfo & { validation?: DataPackReport }> {
  return withProjectMutation(project.path, async () => {
    if (project.kind !== 'modpack') throw new Error('模组项目请导入 data 内容到项目资源目录；整包导入用于整合包项目')
    options?.signal.throwIfAborted()
    const maxFiles = options?.maxFiles ?? ENTRY_LIMIT, maxBytes = options?.maxBytes ?? PACK_LIMIT
    const sourceName = options?.name ?? source
    const name = path.basename(sourceName, path.extname(sourceName)).toLowerCase().replace(/[^a-z0-9_.-]/g, '-').replace(/\.{2,}/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 50) || 'imported'
    const parent = options ? 'overrides/datapacks' : 'datapacks'
    const preferredRoot = `${parent}/${name}`
    await assertContentTarget(project.path, path.join(project.path, preferredRoot))
    const root = options && !await exists(path.join(project.path, preferredRoot)) ? preferredRoot : `${preferredRoot}-${randomUUID().slice(0, 8)}`
    const target = path.join(project.path, root)
    const staging = path.join(options?.stagingDirectory ?? path.join(project.path, '.modmind'), `data-pack-import-${randomUUID()}`)
    await assertContentTarget(project.path, target)
    if (!options) await assertContentTarget(project.path, staging)
    const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
      yauzl.open(source, { lazyEntries: true, autoClose: false, strictFileNames: true }, (error, result) =>
        error || !result ? reject(error ?? Error('无法打开数据包 ZIP')) : resolve(result)))
    try {
      const entries: yauzl.Entry[] = [], paths = new Set<string>()
      let total = 0
      await new Promise<void>((resolve, reject) => {
        zip.on('error', reject)
        zip.once('end', resolve)
        zip.on('entry', (entry: yauzl.Entry) => {
          try {
            options?.signal.throwIfAborted()
            const directory = entry.fileName.endsWith('/')
            const file = relative(directory ? entry.fileName.slice(0, -1) : entry.fileName)
            const mode = (entry.externalFileAttributes >>> 16) & 0o170000
            if (file.length > 400 || /[\x00-\x1f*?"<>|]/.test(file) || file.split('/').some(part =>
              /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error('数据包路径无效')
            if (entry.isEncrypted() || mode && mode !== (directory ? 0o040000 : 0o100000)) throw Error('数据包包含加密条目、链接或特殊文件')
            const key = file.toLowerCase()
            if (paths.has(key)) throw Error('数据包存在重名路径')
            paths.add(key)
            if (paths.size > maxFiles) throw Error(`数据包条目超过 ${maxFiles} 个`)
            if (!directory) {
              total += entry.uncompressedSize
              if (total > maxBytes) throw Error(`数据包解压后超过 ${maxBytes / 1048576} MiB`)
              entries.push(entry)
            }
            zip.readEntry()
          } catch (error) { reject(error) }
        })
        zip.readEntry()
      })
      const metadata = entries.find(entry => entry.fileName === 'pack.mcmeta')
      if (!metadata || metadata.uncompressedSize > FILE_LIMIT || !entries.some(entry => /^data\/[^/]+\//.test(entry.fileName))) {
        throw Error('请选择根目录含有效 pack.mcmeta 和 data/ 的数据包 ZIP')
      }
      if (options) {
        const space = await fs.statfs(path.dirname(staging))
        if (space.bavail * space.bsize < total + 128 * 1048576) throw Error('手机可用空间不足，请先清理空间')
      }
      await fs.mkdir(staging, { recursive: true })
      for (const entry of entries) {
        options?.signal.throwIfAborted()
        const output = path.join(staging, entry.fileName)
        await fs.mkdir(path.dirname(output), { recursive: true })
        const stream = await new Promise<Readable>((resolve, reject) =>
          zip.openReadStream(entry, (error, input) => error || !input ? reject(error ?? Error('无法读取数据包条目')) : resolve(input)))
        let checksum = 0
        const check = new Transform({
          transform(chunk: Buffer, _encoding, callback) { checksum = crc32(chunk, checksum); callback(null, chunk) },
          flush(callback) { callback(checksum === entry.crc32 ? null : Error(`数据包文件校验失败：${entry.fileName}`)) }
        })
        await pipeline(stream, check, createWriteStream(output, { flags: 'wx' }), { signal: options?.signal })
      }
      const packMetadata = dataPackObject(JSON.parse((await fs.readFile(path.join(staging, 'pack.mcmeta'), 'utf8')).replace(/^\uFEFF/, ''))?.pack)
      if (!Object.hasOwn(packMetadata, 'description') || !(Number.isInteger(packMetadata.pack_format) && Number(packMetadata.pack_format) > 0
        || Array.isArray(packMetadata.min_format) && packMetadata.min_format.length >= 1 && packMetadata.min_format.length <= 2 && packMetadata.min_format.every(value => Number.isInteger(value) && value >= 0))) throw Error('数据包元数据无效')
      let validation: DataPackReport | undefined
      if (options) {
        const documents = entries.filter(entry => /^data\/[^/]+\/.+\.(?:json|mcfunction)$/.test(entry.fileName))
        const errors: string[] = [], warnings: string[] = []
        for (const entry of documents) {
          options.signal.throwIfAborted()
          const file = editable(entry.fileName)
          const result = entry.uncompressedSize > FILE_LIMIT
            ? { errors: ['文件超过 1 MiB，请使用文件工作台处理'], warnings: [] }
            : validateDataPackContent(project.minecraftVersion, file, await fs.readFile(path.join(staging, file), 'utf8'))
          errors.push(...result.errors.map(error => file + '：' + error))
          warnings.push(...result.warnings.map(warning => file + '：' + warning))
        }
        validation = {
          valid: !errors.length, checkedFiles: documents.length, errors: errors.slice(0, 30), warnings: warnings.slice(0, 30),
          truncated: errors.length > 30 || warnings.length > 30
        }
      }
      options?.signal.throwIfAborted()
      await fs.mkdir(path.dirname(target), { recursive: true })
      if (await exists(target)) throw Error('同名数据包已存在')
      await fs.rename(staging, target)
      return { root, name: path.posix.basename(root), source: 'pack', files: entries.filter(entry => entry.fileName.startsWith('data/')).length, ...(validation ? { validation } : {}) }
    } finally {
      zip.close()
      await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  })
}
export async function validateDataPack(project: ProjectInfo, root: string, limits?: DataPackWorkLimits): Promise<DataPackValidation & { checkedFiles: number }> {
  const info = await pack(project, root)
  if (limits && info.archived) throw Error('请先解包，再校验或导出独立数据包')
  const errors: string[] = [], warnings: string[] = [], files = await listDataPackEntries(project, root)
  if (limits && files.length > limits.maxFiles) throw Error('数据包文件数超过手机本轮校验上限')
  if (info.source === 'pack' && root !== 'kubejs') {
    try {
      const metadata = JSON.parse((await readBytes(project, info, 'pack.mcmeta')).toString('utf8')).pack
      if (!metadata || !Object.hasOwn(metadata, 'description') || !(Number.isInteger(metadata.pack_format) && metadata.pack_format > 0 || Array.isArray(metadata.min_format) && metadata.min_format.length >= 1 && metadata.min_format.length <= 2 && metadata.min_format.every((n: unknown) => Number.isInteger(n) && Number(n) >= 0))) errors.push('pack.mcmeta 中的数据包格式无效')
      else if (metadataVersions.has(project.minecraftVersion)) {
        const expected = JSON.parse(newMetadata(project, info.name)).pack
        const compatible = expected.min_format ? packFormatRangeIncludes(metadata, expected.min_format)
          : !metadata.pack_format || metadata.pack_format === expected.pack_format
        if (!compatible) warnings.push('数据包声明的格式与当前游戏版本不同，请确认兼容范围。')
      }
    } catch (error) { errors.push(`pack.mcmeta：${String(error)}`) }
  }
  let bytes = 0
  for (const file of files) {
    limits?.signal.throwIfAborted()
    if (limits && !info.archived) {
      const target = path.join(project.path, root, editable(file.path))
      await assertContentTarget(project.path, target)
      bytes += (await fs.stat(target)).size
      if (bytes > limits.maxBytes) throw Error('数据包文本超过手机本轮校验上限')
    }
    try { const doc = await readDataPackDocument(project, root, file.path); errors.push(...doc.validation.errors.map(e => `${file.path}：${e}`)); warnings.push(...doc.validation.warnings.map(w => `${file.path}：${w}`)) }
    catch (error) { errors.push(`${file.path}：${String(error)}`) }
  }
  return { valid: !errors.length, errors, warnings, checkedFiles: files.length }
}
export async function exportDataPack(project: ProjectInfo, root: string, limits?: DataPackWorkLimits): Promise<{ path: string; bytes: number; validation: DataPackValidation }> {
  return withProjectMutation(project.path, async () => {
    const validation = await validateDataPack(project, root, limits); if (!validation.valid) throw new Error((limits ? validation.errors.slice(0, 8) : validation.errors).join('\n'))
    const info = await pack(project, root), output = path.join(project.path, 'build/data-packs', `${path.posix.basename(root)}-${randomUUID().slice(0, 8)}.zip`)
    await assertContentTarget(project.path, output); await fs.mkdir(path.dirname(output), { recursive: true })
    const zip = new yazl.ZipFile(), stream = createWriteStream(output, { signal: limits?.signal }), done = finished(stream)
    void done.catch(() => {})
    zip.outputStream.on('error', error => stream.destroy(error)); zip.outputStream.pipe(stream)
    try {
      let total = 0
      const files = info.archived ? await archiveEntries(path.join(project.path, root)) : await localFiles(project, root)
      const metadataPath = path.join(project.path, root, 'pack.mcmeta')
      const metadata = info.archived ? await archiveRead(path.join(project.path, root), 'pack.mcmeta') : info.source !== 'mod' && await exists(metadataPath) ? (await assertContentTarget(project.path, metadataPath), await fs.readFile(metadataPath)) : Buffer.from(newMetadata(project, info.name))
      zip.addBuffer(metadata, 'pack.mcmeta')
      for (const file of files.filter(file => file.startsWith('data/'))) {
        limits?.signal.throwIfAborted()
        relative(file)
        const target = path.join(project.path, root, file)
        const bytes = info.archived ? await archiveRead(path.join(project.path, root), file) : null
        total += bytes?.length ?? (await fs.stat(target)).size
        if (total > PACK_LIMIT || limits && total > limits.maxBytes) throw new Error('数据包超过本次导出的容量上限')
        if (bytes) zip.addBuffer(bytes, file)
        else zip.addFile(target, file)
      }
      zip.end(); await done
      return { path: output, bytes: (await fs.stat(output)).size, validation }
    } catch (error) { stream.destroy(); (zip.outputStream as Readable).destroy(); await done.catch(() => undefined); await fs.rm(output, { force: true }).catch(() => undefined); throw error }
  })
}
