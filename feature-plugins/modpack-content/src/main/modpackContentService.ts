import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ModpackKeybindConflict, ModpackKeybindState, ProjectInfo } from '../../../../src/shared/types'
import { MODPACK_MANIFEST, readModpackManifest } from '../../../../src/main/modpackService'
import { modpackOverridesRoot } from '../../../../src/main/modpackPaths'
import { assertContentTarget, installContentTransaction } from '../../../../src/main/contentInstallTransaction'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { scopedFilePath } from '../../../../src/main/scopedFilePath'
import { detectKeybindConflicts, keybindActionPattern, normalizeKeybind } from '../../../../src/shared/keybindPreset'
import {patchouliLocalePattern,patchouliSourceIdPattern,type PatchouliBookInput,type PatchouliBookSource} from '../../../../src/shared/patchouli'
export type { PatchouliBookInput } from '../../../../src/shared/patchouli'

export interface FtbQuestTask {
  id: string
  title: string
  type: 'item' | 'location' | 'checkmark'
  item?: string
  x?: number
  y?: number
}

export interface FtbQuestReward {
  id: string
  type: 'item' | 'xp' | 'command'
  item?: string
  count?: number
  xp?: number
  command?: string
}

export interface FtbQuestInput {
  chapterId: string
  title: string
  filename?: string
  quests: Array<{ id: string; title: string; description?: string; tasks: FtbQuestTask[]; rewards?: FtbQuestReward[]; dependencies?: string[]; x?: number; y?: number }>
}

export interface KeybindPreset {
  id: string
  name: string
  bindings: Record<string, string>
}

export interface KeybindApplyResult {
  path: string
  changed: string[]
  conflicts: ModpackKeybindConflict[]
}

function safeId(value: string, label: string): string {
  const normalized = value.trim().toLowerCase()
  if (!/^[a-z0-9_.-]+$/.test(normalized) || normalized === '.' || normalized === '..') throw new Error(`${label} must contain only lowercase letters, numbers, dots and hyphens; relative path segments are invalid`)
  return normalized
}

function quoteSnbt(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}"`
}

function stableQuestId(namespace: string, kind: string, id: string): string {
  return createHash('sha256').update(`${namespace}:${kind}:${id}`).digest('hex').slice(0, 32).toUpperCase()
}

function snbt(value: unknown): string {
  if (typeof value === 'string') return quoteSnbt(value)
  if (typeof value === 'number' && Number.isInteger(value)) return `${value}`
  if (typeof value === 'number') return `${value}d`
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (Array.isArray(value)) return `[${value.map(snbt).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => `${key}:${snbt(child)}`).join(',')}}`
  return 'null'
}

function resourcePath(project: ProjectInfo, relative: string): string {
  const root = path.resolve(project.path)
  const target = path.resolve(project.path, ...relative.split('/'))
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error('unsafe modpack content path')
  return target
}

function packRoot(project: ProjectInfo): string {
  return project.kind === 'modpack' ? path.join(project.path, 'overrides') : path.join(project.path, 'src', 'main', 'resources')
}

async function atomicWrite(target: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const pending = `${target}.pending-${randomUUID()}`
  await fs.writeFile(pending, content, 'utf8')
  try { await fs.rename(pending, target) } finally { await fs.rm(pending, { force: true }).catch(() => undefined) }
}

function requireModpack(project: ProjectInfo): void {
  if (project.kind !== 'modpack') throw new Error('a modpack project is required')
}

function normalizedModName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '')
}

async function requirePackMods(project: ProjectInfo, ...modIds: string[]): Promise<void> {
  const manifest = await readModpackManifest(project)
  const installed = manifest.mods.map((mod) => normalizedModName(mod.fileName))
  const missing = modIds.filter((modId) => !installed.some((fileName) => fileName.includes(normalizedModName(modId))))
  if (missing.length) throw new Error(`此内容需要先安装：${missing.join('、')}`)
}

export function buildFtbQuestSnbt(project: ProjectInfo, input: FtbQuestInput, prefix = 'overrides/', target?:'1.21.1'): { relativePath: string; content: string } {
  requireModpack(project)
  const chapterId = safeId(input.chapterId, 'chapter ID')
  const objectId = (kind:string,id:string,parent='') => {
    if (!target) return stableQuestId(project.namespace,kind,id)
    const hash=stableQuestId(project.namespace,kind,`${chapterId}/${parent}/${id}`)
    // The 1.21.1 loader parses sixteen hexadecimal digits as a signed Java long.
    return (1+parseInt(hash[0],16)%7).toString(16)+hash.slice(1,16)
  }
  const itemValue=(item:string)=>target?{id:item,count:1}:item
  if (!input.title.trim() || !Array.isArray(input.quests) || !input.quests.length) throw new Error('FTB chapter requires a title and at least one quest')
  const quests = input.quests.map((quest, index) => {
    const id = safeId(quest.id, `quest ${index + 1} ID`)
    if (!quest.title.trim() || !Array.isArray(quest.tasks) || !quest.tasks.length) throw new Error(`quest ${id} requires a title and task`)
    return {
      id: objectId('quest',id),
      title: quest.title.trim(),
      ...(target?{description:quest.description?.trim().split(/\r?\n/)??[],dependencies:quest.dependencies?.map(value=>objectId('quest',safeId(value,'dependency ID')))??[]}:{subtitle:quest.description?.trim()??''}),
      x: Number.isFinite(quest.x) ? Math.trunc(quest.x!) : index * 2,
      y: Number.isFinite(quest.y) ? Math.trunc(quest.y!) : 0,
      tasks: quest.tasks.map((task) => {
        const taskId = safeId(task.id, 'task ID')
        if (task.type === 'item' && (!task.item || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(task.item))) throw new Error(`item task ${taskId} requires a namespaced item`)
        return { id: objectId('task',taskId,id), type: task.type, ...(target&&task.title.trim()?{title:task.title.trim()}:{}), ...(task.item ? { item: itemValue(task.item) } : {}), ...(task.x !== undefined ? { x: task.x } : {}), ...(task.y !== undefined ? { y: task.y } : {}) }
      }),
      rewards: (quest.rewards ?? []).map((reward) => {
        const rewardId = safeId(reward.id, 'reward ID')
        if (reward.type === 'item' && (!reward.item || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(reward.item))) throw new Error(`item reward ${rewardId} requires a namespaced item`)
        if (reward.type === 'command' && !reward.command?.trim()) throw new Error(`command reward ${rewardId} requires a command`)
        return { id: objectId('reward',rewardId,id), type: reward.type, ...(reward.item ? { item: itemValue(reward.item), count: Math.max(1, Math.min(64, Math.trunc(reward.count ?? 1))) } : {}), ...(reward.xp !== undefined ? { xp: Math.max(0, Math.trunc(reward.xp)) } : {}), ...(reward.command ? { command: reward.command.trim() } : {}) }
      })
    }
  })
  const filename = safeId(input.filename?.trim() || chapterId, 'chapter filename')
  const relativePath = `${prefix}config/ftbquests/quests/chapters/${filename}.snbt`
  return { relativePath, content: snbt({ id: objectId('chapter',chapterId), filename: input.filename?.trim() || chapterId, title: input.title.trim(), default_quest_shape: 'square', quests }) }
}

export async function writeFtbQuestChapter(project: ProjectInfo, input: FtbQuestInput): Promise<string> {
  await requirePackMods(project, 'ftbquests')
  const built = buildFtbQuestSnbt(project, input, await contentPrefix(project))
  await assertContentTarget(project.path, resourcePath(project, built.relativePath))
  await atomicWrite(resourcePath(project, built.relativePath), `${built.content}\n`)
  return built.relativePath
}

async function contentPrefix(project: ProjectInfo): Promise<string> {
  const root = modpackOverridesRoot(project, await readModpackManifest(project))
  const relative = path.relative(project.path, root).replaceAll('\\', '/')
  return relative ? `${relative}/` : ''
}

export function buildPatchouliBook(project: ProjectInfo, input: PatchouliBookInput, prefix = 'overrides/'): Array<{ relativePath: string; content: string }> {
  requireModpack(project)
  const bookId = safeId(input.bookId, 'book ID')
  const locale = safeId(input.locale ?? 'zh_cn', 'book locale')
  if (!input.name.trim() || !input.landingText.trim() || !Array.isArray(input.categories)) throw new Error('Patchouli book requires a name, landing text and category list')
  const dataRoot = `${prefix}kubejs/data/${project.namespace}/patchouli_books/${bookId}`
  const assetsRoot = `${prefix}kubejs/assets/${project.namespace}/patchouli_books/${bookId}/${locale}`
  const output = [{ relativePath: `${dataRoot}/book.json`, content: `${JSON.stringify({ version: '1', show_progress: true, use_resource_pack: true, pause_game: true, ...input.raw, name: input.name.trim(), landing_text: input.landingText.trim() }, null, 2)}\n` }]
  for (const category of input.categories) {
    const categoryId = safeId(category.id, 'category ID')
    if (!category.name.trim() || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(category.icon)) throw new Error(`Patchouli category ${categoryId} is incomplete`)
    output.push({ relativePath: `${assetsRoot}/categories/${categoryId}.json`, content: `${JSON.stringify({ sortnum: output.length, ...category.raw, name: category.name.trim(), description: category.description?.trim() ?? '', icon: category.icon }, null, 2)}\n` })
    for (const entry of category.entries) {
      const entryId = safeId(entry.id, 'entry ID')
      if (!entry.name.trim() || (!entry.text.trim() && !entry.pages?.length) || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(entry.icon)) throw new Error(`Patchouli entry ${entryId} is incomplete`)
      const pages = entry.pages?.length ? entry.pages : [{ type: 'patchouli:text', text: entry.text.trim() }]
      output.push({ relativePath: `${assetsRoot}/entries/${categoryId}/${entryId}.json`, content: `${JSON.stringify({ ...entry.raw, name: entry.name.trim(), icon: entry.icon, category: `${project.namespace}:${categoryId}`, pages }, null, 2)}\n` })
    }
  }
  return output
}

type PatchouliReadLimits = {maxFileBytes:number;maxBytes:number;maxFiles:number;maxDepth:number;signal?:AbortSignal}

function preservePatchouliSource(input:PatchouliBookInput,current?:PatchouliBookInput|null):PatchouliBookInput {
  return {...input,raw:{...current?.raw,...input.raw,use_resource_pack:true},categories:input.categories.map(category=>{
    const previous=current?.categories.find(value=>value.id===category.id)
    return {...category,raw:{...previous?.raw,...category.raw},entries:category.entries.map(entry=>{
      const old=previous?.entries.find(value=>value.id===entry.id)
      let pages=entry.pages
      if(pages===undefined&&old?.pages){
        pages=old.pages
        if(entry.text!==old.text){
          const index=pages.findIndex(page=>page.type==='patchouli:text')
          pages=index<0?[...pages,{type:'patchouli:text',text:entry.text}]:pages.map((page,i)=>i===index?{...page,text:entry.text}:page)
        }
      }
      return {...entry,pages,raw:{...old?.raw,...entry.raw}}
    })}
  })}
}

export async function writePatchouliBook(project: ProjectInfo, input: PatchouliBookInput, sourceOnly?: PatchouliReadLimits): Promise<string[]> {
  return withProjectMutation(project.path, async () => {
    if (!sourceOnly) await requirePackMods(project, 'patchouli', 'kubejs')
    sourceOnly?.signal?.throwIfAborted()
    const prefix = await contentPrefix(project)
    const bookId = safeId(input.bookId, 'book ID'), locale = safeId(input.locale ?? 'zh_cn', 'book locale')
    const current = await readPatchouliBook(project, prefix, bookId, locale, sourceOnly)
    if (current && input.baseline === undefined) throw new Error('指南书已存在，请重新加载后保存，避免覆盖已有内容')
    if (input.baseline !== undefined && input.baseline !== current?.baseline) throw new Error('指南书已在磁盘上变化，请重新加载后保存')
    if (sourceOnly&&current?.raw?.use_resource_pack===false)throw Error('此书使用外部书籍格式，请在项目文件中查看原内容')
    const files = buildPatchouliBook(project, sourceOnly ? preservePatchouliSource(input,current) : input, prefix)
    if (sourceOnly) {
      if (new Set(files.map(file=>file.relativePath.toLowerCase())).size!==files.length) throw Error('同一指南书包含重复分类或条目')
      const sizes=files.map(file=>Buffer.byteLength(file.content))
      if (files.length>sourceOnly.maxFiles||sizes.some(size=>size>sourceOnly.maxFileBytes)||sizes.reduce((sum,size)=>sum+size,0)>sourceOnly.maxBytes) throw Error('指南书超出手机编辑容量')
    }
    const stagingRoot = resourcePath(project, '.modmind/patchouli-staging')
    await assertContentTarget(project.path, stagingRoot)
    await fs.mkdir(stagingRoot, { recursive: true })
    const staging = await fs.mkdtemp(path.join(stagingRoot, 'save-'))
    try {
      const roots = [`${prefix}kubejs/data/${project.namespace}/patchouli_books/${bookId}/book.json`, ...['categories', 'entries'].map(kind => `${prefix}kubejs/assets/${project.namespace}/patchouli_books/${bookId}/${locale}/${kind}`)]
      const entries: Array<{ source: string; destination: string }> = []
      for (const [index, relative] of roots.entries()) {
        const source = path.join(staging, String(index))
        if (index > 0) await fs.mkdir(source, { recursive: true })
        for (const file of files.filter(file => file.relativePath === relative || file.relativePath.startsWith(`${relative}/`))) {
          sourceOnly?.signal?.throwIfAborted()
          const destination = file.relativePath === relative ? source : path.join(source, file.relativePath.slice(relative.length + 1))
          await fs.mkdir(path.dirname(destination), { recursive: true })
          await fs.writeFile(destination, file.content)
        }
        entries.push({ source, destination: resourcePath(project, relative) })
      }
      sourceOnly?.signal?.throwIfAborted()
      await installContentTransaction(project.path, entries, async () => {
        if (!sourceOnly) return
        const budget=patchouliReadBudget(sourceOnly)
        for (const file of files) {
          sourceOnly.signal?.throwIfAborted()
          const target = resourcePath(project, file.relativePath)
          await assertContentTarget(project.path, target)
          if (await readPatchouliText(target, budget) !== file.content) throw Error('指南书文件回读校验失败')
        }
        if (!await readPatchouliBook(project, prefix, bookId, locale, sourceOnly)) throw Error('指南书结构回读校验失败')
      })
      return files.map(file => file.relativePath)
    } finally { await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined) }
  })
}

function patchouliReadBudget(limits?:PatchouliReadLimits) {
  return limits ? {limits,bytes:0,files:0,visited:0} : undefined
}

async function readPatchouliText(file:string,budget?:ReturnType<typeof patchouliReadBudget>) {
  if (!budget) return fs.readFile(file,'utf8')
  const {limits}=budget
  limits.signal?.throwIfAborted()
  const handle=await fs.open(file,'r')
  try {
    const stat=await handle.stat()
    if (!stat.isFile()||stat.nlink>1||stat.size>limits.maxFileBytes||++budget.files>limits.maxFiles||budget.bytes+stat.size>limits.maxBytes) throw Error('指南书超出手机编辑容量')
    const bytes=Buffer.alloc(stat.size+1)
    let total=0
    while(total<bytes.length) {
      const {bytesRead}=await handle.read(bytes,total,bytes.length-total,total)
      if (!bytesRead) break
      total+=bytesRead
    }
    if (total!==stat.size) throw Error('指南书文件已变化，请重新打开')
    budget.bytes+=total
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,total))
  } finally { await handle.close() }
}

async function jsonFiles(project: ProjectInfo, root: string,budget?:ReturnType<typeof patchouliReadBudget>): Promise<Array<{ id: string; raw: Record<string, unknown>; content: string }>> {
  await assertContentTarget(project.path, root)
  const result: Array<{ id: string; raw: Record<string, unknown>; content: string }> = []
  const visit = async (directory: string, depth:number): Promise<void> => {
    if (budget && depth > budget.limits.maxDepth) throw Error('指南书目录层级超出限制')
    const entries = await fs.opendir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
    if (!entries) return
    for await (const entry of entries) {
      budget?.limits.signal?.throwIfAborted()
      if (budget && ++budget.visited > budget.limits.maxFiles * 3) throw Error('指南书目录内容过多')
      const file = path.join(directory, entry.name)
      await assertContentTarget(project.path, file)
      if (entry.isDirectory()) await visit(file,depth+1)
      else if (entry.isFile()) {
        if (!entry.name.endsWith('.json')) throw new Error(`指南书包含暂不支持编辑的文件：${file}`)
        const content = await readPatchouliText(file,budget), raw = JSON.parse(content.replace(/^\uFEFF/, '')) as Record<string, unknown>
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`指南书 JSON 无效：${file}`)
        result.push({ id: path.relative(root, file).replaceAll('\\', '/').slice(0, -5), raw, content })
      }
    }
  }
  await visit(root,0)
  return result.sort((a, b) => a.id.localeCompare(b.id))
}

async function readPatchouliBook(project: ProjectInfo, prefix: string, bookId: string, locale: string, limits?:PatchouliReadLimits): Promise<PatchouliBookInput | null> {
  const bookPath = resourcePath(project, `${prefix}kubejs/data/${project.namespace}/patchouli_books/${bookId}/book.json`)
  await assertContentTarget(project.path, bookPath)
  const budget=patchouliReadBudget(limits)
  const content = await readPatchouliText(bookPath,budget).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
  if (content === null) return null
  const raw = JSON.parse(content.replace(/^\uFEFF/, '')) as Record<string, unknown>
  if (!raw || typeof raw.name !== 'string' || typeof raw.landing_text !== 'string') throw new Error('指南书主文件格式暂不支持编辑')
  const assets = resourcePath(project, `${prefix}kubejs/assets/${project.namespace}/patchouli_books/${bookId}/${locale}`)
  const categories = await jsonFiles(project, path.join(assets, 'categories'),budget), entries = await jsonFiles(project, path.join(assets, 'entries'),budget)
  const books: PatchouliBookInput['categories'] = categories.map(category => {
    if (safeId(category.id, 'category ID') !== category.id || typeof category.raw.name !== 'string' || typeof category.raw.icon !== 'string') throw new Error('指南书分类格式暂不支持编辑')
    return { id: category.id, name: category.raw.name, description: String(category.raw.description ?? ''), icon: category.raw.icon, raw: category.raw, entries: [] }
  })
  for (const entry of entries) {
    const category = books.find(category => entry.raw.category === `${project.namespace}:${category.id}` || entry.raw.category === category.id)
    const id = entry.id.split('/').at(-1)!
    if (!category || entry.id !== `${category.id}/${id}` || safeId(id, 'entry ID') !== id || typeof entry.raw.name !== 'string' || typeof entry.raw.icon !== 'string' || !Array.isArray(entry.raw.pages)) throw new Error('指南书条目格式暂不支持编辑，原文件已保留')
    const pages = entry.raw.pages as Array<Record<string, unknown>>
    category.entries.push({ id, name: entry.raw.name, icon: entry.raw.icon, text: String(pages.find(page => page.type === 'patchouli:text')?.text ?? ''), pages, raw: entry.raw })
  }
  const baseline = createHash('sha256').update(JSON.stringify([content, categories, entries])).digest('hex')
  return { bookId, locale, name: raw.name, landingText: raw.landing_text, raw, baseline, categories: books }
}

export async function readPatchouliBookSource(project: ProjectInfo, bookId:string, locale:string, limits:PatchouliReadLimits) {
  requireModpack(project)
  const book=await readPatchouliBook(project,await contentPrefix(project),safeId(bookId,'book ID'),safeId(locale,'book locale'),limits)
  if (!book) throw Error('当前项目没有这本指南书')
  return {...book,namespace:project.namespace}
}

export async function listPatchouliBookSources(project:ProjectInfo,signal?:AbortSignal) {
  requireModpack(project)
  const prefix=await contentPrefix(project)
  const scoped=async(relative:string)=>{
    const target=resourcePath(project,relative)
    await assertContentTarget(project.path,target)
    return target
  }
  const directories=async(relative:string,limit:number,pattern:RegExp)=>{
    const directory=await fs.opendir(await scoped(relative)).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error})
    const names:string[]=[]
    let visited=0,truncated=false
    if(directory)for await(const entry of directory){
      signal?.throwIfAborted()
      if(++visited>limit*4||names.length>=limit){truncated=true;break}
      if(entry.isDirectory()&&pattern.test(entry.name)) names.push(entry.name)
    }
    return {names:names.sort(),truncated}
  }
  const ids=new RegExp(patchouliSourceIdPattern)
  const sources=await directories(`${prefix}kubejs/data`,16,ids)
  const books:PatchouliBookSource[]=[]
  let truncated=sources.truncated
  for(const namespace of sources.names){
    const dataRoot=`${prefix}kubejs/data/${namespace}/patchouli_books`
    const assetsRoot=`${prefix}kubejs/assets/${namespace}/patchouli_books`
    const sourceBooks=await directories(dataRoot,32,ids)
    truncated ||= sourceBooks.truncated
    for(const bookId of sourceBooks.names){
      signal?.throwIfAborted()
      const book=await scoped(`${dataRoot}/${bookId}/book.json`)
      if(!await fs.lstat(book).then(value=>value.isFile()).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return false;throw error})) continue
      const locales=await directories(`${assetsRoot}/${bookId}`,8,new RegExp(patchouliLocalePattern))
      truncated ||= locales.truncated
      for(const locale of locales.names.length?locales.names:['en_us']){
        if(books.length>=64)return {books,truncated:true}
        books.push({namespace,bookId,locale})
      }
    }
  }
  return {books,truncated}
}

export async function readPatchouliBooks(project: ProjectInfo): Promise<PatchouliBookInput[]> {
  requireModpack(project)
  const prefix = await contentPrefix(project)
  const root = resourcePath(project, `${prefix}kubejs/data/${project.namespace}/patchouli_books`)
  await assertContentTarget(project.path, root)
  const result: PatchouliBookInput[] = []
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })) {
    if (!entry.isDirectory()) continue
    const id = safeId(entry.name, 'book ID')
    const assets = resourcePath(project, `${prefix}kubejs/assets/${project.namespace}/patchouli_books/${id}`)
    await assertContentTarget(project.path, assets)
    const locales = await fs.readdir(assets, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
    for (const locale of locales.filter(item => item.isDirectory()).map(item => safeId(item.name, 'locale')).concat(locales.length ? [] : ['zh_cn'])) {
      const book = await readPatchouliBook(project, prefix, id, locale)
      if (book) result.push(book)
    }
  }
  return result
}

async function keybindPath(project: ProjectInfo, strict = false): Promise<{ relative: string; target: string }> {
  if (strict) {
    requireModpack(project)
    await scopedFilePath(project.path,MODPACK_MANIFEST)
  }
  const manifest = project.kind === 'modpack'
    ? await readModpackManifest(project).catch(error=>{if(strict)throw error;return null})
    : null
  if (strict&&manifest?.minecraftVersion!==project.minecraftVersion) throw Error('整合包清单的 Minecraft 版本与项目不同')
  const relative = project.kind === 'modpack'
    ? manifest?.source?.layout === 'instance' ? 'options.txt' : 'overrides/options.txt'
    : 'run/options.txt'
  return { relative, target: resourcePath(project, relative) }
}

export { detectKeybindConflicts }

const keybindAction = new RegExp(keybindActionPattern)
function parseKeybinds(content: string) {
  const bindings: Record<string, string> = {}
  const unsupported = new Map<string, number>()
  const occurrences = new Set<string>()
  const lines = content.split(/\r?\n/)
  for (const [index, line] of lines.entries()) {
    const match = (index===0?line.replace(/^\uFEFF/,''):line).match(/^([^:]+):(.*)$/)
    if (!match || !keybindAction.test(match[1])) continue
    if (occurrences.has(match[1])) unsupported.set(match[1], index+1)
    occurrences.add(match[1])
    try { bindings[match[1]] = normalizeKeybind(match[2]) } catch { unsupported.set(match[1], index+1) }
  }
  return {bindings,unsupported}
}

export async function readKeybindState(project: ProjectInfo): Promise<ModpackKeybindState> {
  const { relative, target } = await keybindPath(project)
  const {bindings} = parseKeybinds(await fs.readFile(target, 'utf8').catch(() => ''))
  return { path: relative, bindings, conflicts: detectKeybindConflicts(bindings) }
}

function planKeybinds(existing: string, values: KeybindPreset['bindings'], allowConflicts: boolean, protectUnsupported: boolean) {
  const normalized = Object.fromEntries(Object.entries(values).map(([key, value]) => [key.trim(), normalizeKeybind(value)]))
  for (const key of Object.keys(normalized)) if (!keybindAction.test(key)) throw new Error(`invalid keybind action: ${key}`)
  const {bindings,unsupported} = parseKeybinds(existing)
  if (protectUnsupported) for (const key of Object.keys(normalized)) {
    if (unsupported.has(key)) throw new Error(`第 ${unsupported.get(key)} 行 ${key} 的格式或重复键需在原文件处理`)
  }
  if (protectUnsupported) for (const key of unsupported.keys()) delete bindings[key]
  const effectiveBindings = { ...bindings, ...normalized }
  const conflicts = detectKeybindConflicts(effectiveBindings)
    .filter((conflict) => conflict.bindings.some((binding) => Object.hasOwn(normalized,binding)))
  if (conflicts.length && !allowConflicts) throw new Error(`${protectUnsupported?'options.txt 键位冲突':'keybind conflicts detected'}: ${conflicts.map(conflict=>`${conflict.key}=${conflict.bindings.join(',')}`).join(' / ')}`)
  const changed: string[] = []
  const seen = new Set<string>()
  const lines = existing.split(/(\r?\n)/)
  const next = lines.map((line,index) => {
    const bom = index===0 && line.startsWith('\uFEFF') ? '\uFEFF' : ''
    const match = line.slice(bom.length).match(/^([^:]+):(.*)$/)
    if (!match || !Object.hasOwn(normalized,match[1])) return line
    const value = normalized[match[1]]
    seen.add(match[1])
    if (match[2] === value) return line
    changed.push(match[1])
    return `${bom}${match[1]}:${value}`
  })
  const separator = existing.includes('\r\n') ? '\r\n' : '\n'
  let text = next.join('')
  for (const [key, value] of Object.entries(normalized)) if (!seen.has(key)) {
    if (text && !text.endsWith('\n')) text += separator
    text += `${key}:${value}${separator}`
    changed.push(key)
  }
  return {text,changed,conflicts}
}

export async function applyKeybindPreset(project: ProjectInfo, preset: KeybindPreset, allowConflicts = false): Promise<KeybindApplyResult> {
  const {relative,target} = await keybindPath(project)
  const existing = await fs.readFile(target,'utf8').catch(()=> '')
  const {text,changed,conflicts} = planKeybinds(existing,preset.bindings,allowConflicts,false)
  if (changed.length) await atomicWrite(target,text)
  return { path: relative, changed, conflicts }
}

const keybindBytesLimit = 128*1024
async function readScopedKeybindFile(target:string) {
  const handle = await fs.open(target,'r').catch((error:NodeJS.ErrnoException) => {if (error.code==='ENOENT') return null; throw error})
  if (!handle) return null
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink!==1 || stat.size>keybindBytesLimit) throw Error('options.txt 超出手机读取范围')
    const bytes = Buffer.alloc(stat.size+1)
    let offset = 0
    while (offset<bytes.length) {
      const {bytesRead} = await handle.read(bytes,offset,bytes.length-offset,offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset!==stat.size) throw Error('options.txt 在读取时变化')
    return new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,offset))
  } finally {await handle.close()}
}

async function scopedKeybindState(project:ProjectInfo) {
  const {relative} = await keybindPath(project,true)
  const target = await scopedFilePath(project.path,relative)
  const existing = await readScopedKeybindFile(target)
  const {bindings,unsupported} = parseKeybinds(existing??'')
  for (const action of unsupported.keys()) delete bindings[action]
  if (Object.keys(bindings).length+unsupported.size>512) throw Error('键位数量超出手机编辑范围')
  const version = project.minecraftVersion
  const revision = createHash('sha256').update(JSON.stringify([version,relative,existing])).digest('hex')
  const state = {path:relative,version,revision,exists:existing!==null,bindings,conflicts:detectKeybindConflicts(bindings),unsupported:[...unsupported].map(([action,line])=>({action,line}))}
  return {target,existing,state}
}

export function readScopedKeybindState(project:ProjectInfo) {
  return withProjectMutation(project.path,async()=> (await scopedKeybindState(project)).state)
}

export function saveScopedKeybindPreset(project:ProjectInfo, input:{version:string;revision:string;bindings:KeybindPreset['bindings'];allowConflicts?:boolean},signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    signal?.throwIfAborted()
    if (input.version!==project.minecraftVersion) throw Error('按键预设的目标 Minecraft 版本与当前项目不同')
    const {target,existing,state} = await scopedKeybindState(project)
    if (input.revision!==state.revision) throw Error('options.txt 已变化，请刷新键位后重试')
    const {text,changed} = planKeybinds(existing??'',input.bindings,input.allowConflicts===true,true)
    if (!changed.length) return {...state,changed}
    if (Buffer.byteLength(text)>keybindBytesLimit) throw Error('更新后的 options.txt 超出手机容量')
    const pending = `${target}.keybind-${randomUUID()}`
    await fs.mkdir(path.dirname(target),{recursive:true})
    try {
      await fs.writeFile(pending,text,{flag:'wx'})
      const current = await scopedKeybindState(project)
      if (current.state.revision!==state.revision) throw Error('options.txt 已变化，请刷新键位后重试')
      signal?.throwIfAborted()
      return await installContentTransaction(project.path,[{source:pending,destination:target}],async()=>{
        const saved = await scopedKeybindState(project)
        if (saved.existing!==text) throw Error('options.txt 回读与保存内容不同')
        signal?.throwIfAborted()
        return {...saved.state,changed}
      })
    } finally {await fs.rm(pending,{force:true}).catch(()=>undefined)}
  })
}
