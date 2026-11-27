import {createReadStream, promises as fs} from 'node:fs'
import {createHash, randomUUID} from 'node:crypto'
import path from 'node:path'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import type {ModpackContentItem} from '../../src/shared/types'
import {assertManagedPath} from './filePolicy'

const MiB = 1024 * 1024
type Kind = 'file' | 'directory' | 'project'
export interface RecycleEntry {
  id: string; projectId: string; projectName: string; path: string; kind: Kind
  createdAt: string; bytes: number; revision: string; state: 'prepared' | 'stored' | 'restoring' | 'purging'
  restorePath?: string
  shaderpack?: {item?: ModpackContentItem}
}
const validId = (id: string) => { if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) throw Error('回收记录标识无效'); return id }
const exists = async (file: string) => fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })

/** App-private, bounded recycle store. Moving within the same filesystem avoids a second asset copy. */
export class MobileRecycleBin {
  readonly root: string
  readonly limit: number
  readonly maxEntries = 64
  constructor(private projectsRoot: string, root: string, limit = 128 * MiB) {
    this.root = path.join(root, 'recycle'); this.limit = limit
  }
  private folder(id: string) { return scopedFilePath(this.root, validId(id)) }
  private async clearProjectPrivateData(entry: RecycleEntry) {
    if(entry.kind!=='project')return
    for(const parent of ['publishing-accounts','developer','instance-bindings']){
      const directory=await scopedFilePath(path.dirname(this.root),parent+'/'+validId(entry.projectId))
      await fs.rm(directory,{recursive:true,force:true,maxRetries:3})
    }
  }
  private async persist(entry: RecycleEntry) {
    const folder = await this.folder(entry.id), pending = path.join(folder, 'entry.pending')
    await fs.writeFile(pending, JSON.stringify(entry), {mode: 0o600})
    await fs.rename(pending, path.join(folder, 'entry.json'))
  }
  private async records(): Promise<RecycleEntry[]> {
    const result: RecycleEntry[] = []
    for (const name of await fs.readdir(this.root)) {
      if (!/^[a-f0-9-]{36}$/.test(name)) continue
      const folder = await this.folder(name)
      const raw = await fs.readFile(path.join(folder, 'entry.json'), 'utf8').catch(async(error: NodeJS.ErrnoException) => {
        if(error.code!=='ENOENT')throw error
        // The source is renamed only after entry.json has been committed. An
        // interrupted first journal write with no payload owns no user content.
        if(!await exists(path.join(folder,'content')))return ''
        return fs.readFile(path.join(folder,'entry.pending'),'utf8').catch(async(pendingError: NodeJS.ErrnoException)=>{
          if(pendingError.code!=='ENOENT'||await exists(path.join(folder,'content')))throw Error('回收记录需要检查，内容已保留')
          return ''
        })
      })
      if(!raw)continue
      const entry: RecycleEntry = JSON.parse(raw)
      if (entry.id !== name || !['file', 'directory', 'project'].includes(entry.kind)) throw Error('回收记录损坏，请导出诊断')
      validId(entry.projectId)
      result.push(entry)
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }
  private async target(entry: RecycleEntry, relative = entry.path) {
    const project = await scopedFilePath(this.projectsRoot, validId(entry.projectId))
    return entry.kind === 'project' ? project : scopedFilePath(project, assertManagedPath(relative))
  }
  async initialize() {
    await fs.mkdir(this.root, {recursive: true})
    for(const name of await fs.readdir(this.root)){
      if(!/^[a-f0-9-]{36}$/.test(name))continue
      const folder=await this.folder(name)
      if(!await exists(path.join(folder,'entry.json'))&&!await exists(path.join(folder,'content')))await fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:50})
    }
    for (const entry of await this.records()) {
      const folder = await this.folder(entry.id), payload = path.join(folder, 'content')
      if (entry.state === 'purging') { await this.clearProjectPrivateData(entry); await fs.rm(folder, {recursive: true, force: true, maxRetries: 3, retryDelay: 50}); continue }
      if (entry.state === 'prepared') {
        if (await exists(payload)) { entry.state = 'stored'; await this.persist(entry) }
        else { await fs.rm(folder, {recursive: true, force: true, maxRetries: 3, retryDelay: 50}) }
      } else if (entry.state === 'restoring') {
        if (await exists(payload)) { entry.state = 'stored'; delete entry.restorePath; await this.persist(entry) }
        else {
          const target = await this.target(entry, entry.restorePath)
          if ((await this.inspect(target)).revision !== entry.revision) throw Error('上次恢复结果需要检查；回收记录已保留')
          await fs.rm(folder, {recursive: true, force: true, maxRetries: 3, retryDelay: 50})
        }
      }
    }
  }
  async inspect(source: string, signal?: AbortSignal, checkPath?: (relative: string) => void) {
    const hash = createHash('sha256'); let bytes = 0, files = 0
    let fileSha256:string|undefined
    const walk = async (file: string, relative: string) => {
      signal?.throwIfAborted()
      checkPath?.(relative)
      const stat = await fs.lstat(file)
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink > 1) throw Error('目录包含链接，不能进行此操作')
      if (++files > 50000) throw Error('文件数量超过 50000，请分批处理')
      bytes += Math.max(stat.size, (stat.blocks || 0) * 512)
      if (bytes > this.limit) throw Error('内容超过回收站容量，请先导出并整理项目')
      hash.update((stat.isDirectory() ? 'd:' : 'f:') + relative + '\0')
      if (stat.isDirectory()) for (const name of (await fs.readdir(file)).sort()) await walk(path.join(file, name), relative + '/' + name)
      else if (stat.isFile()) {
        const content = createHash('sha256')
        for await (const chunk of createReadStream(file, {signal})) content.update(chunk)
        const digest=content.digest()
        hash.update(digest)
        if(!relative)fileSha256=digest.toString('hex')
      }
      else throw Error('不支持特殊文件')
    }
    await walk(source, '')
    return {bytes, revision: hash.digest('hex'), files, ...(fileSha256?{fileSha256}:{})}
  }
  async info(projectId?: string, projectsOnly = false) {
    return withProjectMutation(this.root, async()=>{
    const all = await this.records()
    return {entries: all.filter(entry => (!projectId || entry.projectId === projectId) && (projectsOnly ? entry.kind === 'project' : entry.kind !== 'project')), bytes: all.reduce((n, entry) => n + entry.bytes + 4096, 0), limit: this.limit, maxEntries: this.maxEntries, totalEntries: all.length}
    })
  }
  async take(projectId: string, relative: string, kind: Kind, projectName: string, expectedRevision?: string, signal?: AbortSignal,
    shaderpack?: {sha256:string;item?:ModpackContentItem}) {
    const entry: RecycleEntry = {id: randomUUID(), projectId, projectName, path: relative, kind, createdAt: new Date().toISOString(), bytes: 0, revision: '', state: 'prepared'}
    return withProjectMutation(this.root, async () => {
      const source = await this.target(entry), {fileSha256,...measured} = await this.inspect(source, signal), current = await this.info()
      if (expectedRevision !== undefined && measured.revision !== expectedRevision) throw Error('文件或目录已变化，请刷新后重试')
      if(shaderpack){
        if(kind!=='file'||fileSha256!==shaderpack.sha256)throw Object.assign(Error('光影包已变化，请重新读取后移除'),{code:'CONFLICT'})
        entry.shaderpack=shaderpack.item?{item:shaderpack.item}:{}
      }
      if (current.totalEntries >= this.maxEntries || current.bytes + measured.bytes + 4096 > this.limit) throw Error('回收站已满，请先恢复或永久清除不需要的内容；原内容保留')
      const space = await fs.statfs(this.root)
      if (space.bavail * space.bsize < 8 * MiB) throw Error('可用空间不足以保存恢复记录；原内容保留')
      Object.assign(entry, measured)
      const folder = await this.folder(entry.id); await fs.mkdir(folder)
      try {
        await this.persist(entry); signal?.throwIfAborted()
        await fs.rename(source, path.join(folder, 'content'))
      } catch (error) { await fs.rm(folder, {recursive: true, force: true, maxRetries: 3, retryDelay: 50}); throw error }
      entry.state = 'stored'; await this.persist(entry)
      return {removed: true, recoverable: true, entry}
    })
  }
  async restore(id: string, projectId?: string, to?: string) {
    return withProjectMutation(this.root, async () => {
      const entry = await this.read(id, projectId), folder = await this.folder(id), payload = path.join(folder, 'content')
      if (entry.state !== 'stored') throw Error('此记录需要先重启恢复，内容仍保留')
      const destination = await this.target(entry, to), measured = await this.inspect(payload)
      if (measured.revision !== entry.revision) throw Error('回收内容校验失败，未修改项目')
      if (await exists(destination)) throw Error('原位置已有同名内容，请选择其他恢复路径')
      await fs.mkdir(path.dirname(destination), {recursive: true})
      // Recheck after mkdir, including linked ancestors, before the commit.
      await this.target(entry, to)
      entry.state = 'restoring'; entry.restorePath = to || entry.path; await this.persist(entry)
      try { await fs.rename(payload, destination) }
      catch (error) { entry.state = 'stored'; delete entry.restorePath; await this.persist(entry); throw error }
      await fs.rm(folder, {recursive: true, force: true, maxRetries: 3, retryDelay: 50})
      return {restored: true, projectId: entry.projectId, path: to || entry.path, kind: entry.kind}
    })
  }
  async read(id: string, projectId?: string) {
    validId(id)
    const entry = (await this.records()).find(value => value.id === id && (!projectId || value.projectId === projectId))
    if (!entry) throw Error('回收记录不属于当前项目')
    return entry
  }
  async purge(id: string, projectId?: string) {
    return withProjectMutation(this.root, async () => {
      const entry = await this.read(id, projectId)
      entry.state = 'purging'; await this.persist(entry)
      await this.clearProjectPrivateData(entry)
      await fs.rm(await this.folder(id), {recursive: true, force: true, maxRetries: 3, retryDelay: 50})
      return {removed: true, recoverable: false, releasedBytes: entry.bytes, ...(await this.info(projectId, entry.kind === 'project'))}
    })
  }
}
