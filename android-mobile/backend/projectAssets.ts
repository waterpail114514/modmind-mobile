import { promises as fs } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import type { IncomingMessage } from 'node:http'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { withProjectMutation } from '../../src/main/projectMutation'
import { importDataPack } from '../../feature-plugins/data-packs/src/main/dataPackService'
import { importResourcePack } from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import { assertManagedPath } from './filePolicy'
import { WorkspaceError, type MobileWorkspace } from './workspace'
import { resourcePackLimits, resourcePackSummary } from './resourcePacks'
import { editMobileResourcePack } from './resourcePackEdits'

const MiB = 1024 * 1024
const IMPORT_LIMIT = 64 * MiB
const PREVIEW_LIMIT = 8 * MiB
const TTL = 60_000
const DATA_PACK_LIMIT = 16 * MiB
type Ticket = { id: string; projectId: string; relative: string; staged: string; bytes: number; expires: NodeJS.Timeout; pack?: 'data'|'resource'|'shader'; resourceAsset?: string }

export class MobileProjectAssets {
  private readonly staging: string
  private receiving = false
  private unpacking = false
  private pending?: Ticket

  constructor(private readonly workspace: MobileWorkspace) {
    this.staging = path.join(workspace.options.root, 'asset-import')
  }

  async initialize() {
    await fs.mkdir(this.staging, { recursive: true })
    for (const name of await fs.readdir(this.staging)) {
      if (/^[a-f0-9-]{36}$/.test(name)) await fs.unlink(path.join(this.staging, name))
      if (/^data-pack-import-[a-f0-9-]{36}$/.test(name)) await fs.rm(path.join(this.staging, name), { recursive: true, force: true })
      if (/^\.resource-pack-[a-f0-9-]{36}$/.test(name)) await fs.rm(path.join(this.staging, name), { recursive: true, force: true })
    }
  }

  private async target(projectId: string, relative: string, change = false) {
    const project = await this.workspace.project(projectId)
    if (relative.length > 512) throw Error('文件路径超过限制')
    const managed = assertManagedPath(relative)
    if (change && project.kind === 'modpack' && /^mods\/[^/]+\.jar$/i.test(managed)) {
      throw Error('请使用整合包的模组 JAR 导入或移除入口')
    }
    return { project, file: await scopedFilePath(project.path, managed) }
  }

  async inspect(projectId: string, relative: string) {
    const { file } = await this.target(projectId, relative)
    const stat = await fs.stat(file, { bigint: true })
    if (!stat.isFile()) throw Error('请选择项目内的普通文件')
    const size = Number(stat.size)
    const image = /\.(?:png|jpe?g|webp|gif|bmp)$/i.test(relative)
    const revision = createHash('sha256').update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')).digest('hex')
    return { file, path: relative, size, revision, image, previewable: image && size > 0 && size <= PREVIEW_LIMIT }
  }

  async stage(request: IncomingMessage, projectId: string, directory: string, name: string, signal: AbortSignal, dataPack = false, resourcePack = false, resourceAsset?: string, shaderPack = false) {
    if (!name || name.length > 180 || /[\\/\x00-\x1f:*?"<>|]/.test(name) || /[ .]$/.test(name)) throw Error('文件名无效，请在原位置改名后重试')
    if (this.receiving || this.pending || this.unpacking) throw Error('已有文件正在导入，请稍候')
    if (Number(dataPack)+Number(resourcePack)+Number(Boolean(resourceAsset))+Number(shaderPack)>1) throw Error('请选择一种资源类型')
    const pack = dataPack ? 'data' : resourcePack ? 'resource' : shaderPack ? 'shader' : undefined
    this.receiving = true
    const id = randomUUID()
    const relative = directory ? directory + '/' + name : name
    let staged: string | undefined
    let keep = false
    try {
      const project = await this.workspace.project(projectId)
      if (dataPack) {
        if (project.kind !== 'modpack' || !/\.zip$/i.test(name)) throw Error('请在整合包项目中选择数据包 ZIP')
      } else if (resourcePack) {
        if (!['fabric','quilt','forge','neoforge'].includes(project.loader) || !/\.zip$/i.test(name)) throw Error('请在 Java 版项目中选择资源包 ZIP')
      } else if (shaderPack) {
        if (project.kind !== 'modpack' || !/\.zip$/i.test(name)) throw Error('请在整合包项目中选择光影包 ZIP')
      } else if (resourceAsset) {
        if (!['fabric','quilt','forge','neoforge'].includes(project.loader) || resourceAsset.length>250 || !/^(?:[a-z0-9_.-]+\/)?assets\/[a-z0-9_.-]+\/[a-z0-9_./-]+$/.test(directory)) throw Error('请选择资源包内的素材目录')
        assertManagedPath(relative)
      } else {
        const { file } = await this.target(projectId, relative, true)
        if (!(await fs.stat(path.dirname(file))).isDirectory()) throw Error('目标目录不存在')
        await this.checkAvailable(file)
      }
      // Keep both ends of rename on the same Android mount alias. The project
      // path may use /data/data even if the application root uses /data/user/0.
      const stagingDirectory = this.stagingFor(project.path)
      const stagedFile = path.join(stagingDirectory, id)
      staged = stagedFile
      const disk = await fs.statfs(stagingDirectory)
      const importLimit = dataPack || resourceAsset ? DATA_PACK_LIMIT : IMPORT_LIMIT
      const limit = Math.min(importLimit, disk.bavail * disk.bsize - 128 * MiB)
      if (limit < 0) throw Error('手机可用空间不足，请先清理空间')

      // Keep the request readable so a limit error can still return structured JSON.
      // The caller must separately confirm it read the selected URI to EOF.
      let bytes = 0
      const output = await fs.open(stagedFile, 'wx')
      try {
        for await (const chunk of request.iterator({ destroyOnReturn: false })) {
          signal.throwIfAborted()
          bytes += chunk.length
          if (bytes > importLimit) throw new WorkspaceError('BODY_LIMIT', `单个文件最多可导入 ${importLimit / MiB} MiB`)
          if (bytes > limit) throw Error('手机可用空间不足，请先清理空间')
          await output.writeFile(chunk)
        }
        signal.throwIfAborted()
      } finally {
        await output.close()
      }
      const expires = setTimeout(() => {
        if (this.pending?.id !== id) return
        this.pending = undefined
        void fs.unlink(stagedFile).catch(() => {})
      }, TTL)
      expires.unref()
      this.pending = { id, projectId, relative, staged: stagedFile, bytes, expires, pack, resourceAsset }
      keep = true
      return { ticket: id }
    } finally {
      if (!keep && staged) await fs.rm(staged, { force: true }).catch(() => {})
      this.receiving = false
    }
  }

  async finish(id: string, bytes: number, signal: AbortSignal) {
    const ticket = this.pending
    if (!ticket || ticket.id !== id || this.receiving) throw Error('导入已过期，请重新选择文件')
    this.receiving = true
    clearTimeout(ticket.expires)
    const { staged } = ticket
    try {
      if (bytes !== ticket.bytes) throw Error('文件读取不完整，请重新选择')
      if (ticket.pack === 'data') return await this.unpackDataPack(ticket.projectId, staged, path.posix.basename(ticket.relative), signal)
      if (ticket.pack === 'resource') return await this.unpackResourcePack(ticket.projectId, staged, path.posix.basename(ticket.relative), signal)
      if (ticket.pack === 'shader') {
        const project=await this.workspace.project(ticket.projectId)
        const {installMobileShaderpack}=await import('./packShaders')
        return await withProjectMutation(project.path,()=>{
          if (this.workspace.busy) throw new WorkspaceError('TASK_BUSY','请在构建结束后重新导入光影包')
          return installMobileShaderpack(this.workspace,project,staged,{kind:'device',path:path.posix.basename(ticket.relative)},signal)
        })
      }
      if (ticket.resourceAsset) {
        const project=await this.workspace.project(ticket.projectId)
        return await withProjectMutation(project.path,()=>{
          if (this.workspace.busy) throw new WorkspaceError('TASK_BUSY','请在构建结束后重新导入资源素材')
          return editMobileResourcePack(project,{operation:'asset',packId:ticket.resourceAsset!,path:ticket.relative,source:staged},signal)
        })
      }
      const { project } = await this.target(ticket.projectId, ticket.relative, true)
      return await withProjectMutation(project.path, async () => {
        const { file } = await this.target(ticket.projectId, ticket.relative, true)
        await this.checkAvailable(file)
        signal.throwIfAborted()
        if (this.workspace.busy) throw new WorkspaceError('TASK_BUSY', '请在构建结束后重新导入文件')
        // Android disallows hard links here. Hold the same project lock as other
        // writers across the collision check and same-volume rename.
        await fs.rename(staged, file)
        return { path: ticket.relative, size: bytes }
      })
    } finally {
      await fs.rm(staged, { force: true }).catch(() => {})
      this.pending = undefined
      this.receiving = false
    }
  }

  async importDataPackFile(projectId: string, relative: string, signal: AbortSignal) {
    if (!/\.zip$/i.test(relative)) throw Error('请选择项目内的数据包 ZIP')
    const { file } = await this.target(projectId, relative)
    if (this.receiving || this.pending || this.unpacking) throw Error('已有文件正在导入，请稍候')
    return this.unpackDataPack(projectId, file, path.posix.basename(relative), signal)
  }

  async importResourcePackFile(projectId: string, relative: string, signal: AbortSignal) {
    if (!/\.zip$/i.test(relative) || relative.includes('!/')) throw Error('请选择项目内的资源包 ZIP')
    if (this.receiving || this.pending || this.unpacking) throw Error('已有文件正在导入，请稍候')
    const {file} = await this.target(projectId,relative)
    return this.unpackResourcePack(projectId,file,path.posix.basename(relative),signal)
  }

  private async unpackResourcePack(projectId: string, source: string, name: string, signal: AbortSignal) {
    if (this.unpacking) throw Error('已有文件正在导入，请稍候')
    this.unpacking = true
    try {
      const project = await this.workspace.project(projectId)
      return await withProjectMutation(project.path, async () => {
        if (this.workspace.busy) throw new WorkspaceError('TASK_BUSY','请在构建结束后重新导入资源包')
        const stat = await fs.lstat(source)
        if (!stat.isFile() || stat.size > IMPORT_LIMIT) throw Error('请选择不超过 64 MiB 的资源包 ZIP')
        const stagingDirectory = this.stagingFor(project.path)
        return resourcePackSummary(await importResourcePack(project,source,{...resourcePackLimits,name,signal,stagingDirectory,requireFreeBytes:async bytes=>{
          const space = await fs.statfs(stagingDirectory)
          if (space.bavail * space.bsize < bytes + 128 * MiB) throw Error('手机可用空间不足，请先清理空间')
        }}))
      })
    } finally { this.unpacking = false }
  }

  private stagingFor(projectPath: string) {
    return path.resolve(projectPath, '..', '..', path.basename(this.staging))
  }

  private async unpackDataPack(projectId: string, source: string, name: string, signal: AbortSignal) {
    if (this.unpacking) throw Error('已有数据包正在导入，请稍候')
    this.unpacking = true
    try {
      const project = await this.workspace.project(projectId)
      return await withProjectMutation(project.path, async () => {
        if (this.workspace.busy) throw new WorkspaceError('TASK_BUSY', '请在构建结束后重新导入数据包')
        const stat = await fs.lstat(source)
        if (!stat.isFile() || stat.size > DATA_PACK_LIMIT) throw Error('请选择不超过 16 MiB 的数据包 ZIP')
        return importDataPack(project, source, { name, stagingDirectory: this.stagingFor(project.path), maxBytes: DATA_PACK_LIMIT, maxFiles: 512, signal })
      })
    } finally { this.unpacking = false }
  }

  async movable(projectId: string, relative: string) {
    return (await this.target(projectId, relative, true)).file
  }

  private conflict() {
    return new WorkspaceError('CONFLICT', '当前目录已有同名文件，请改名或选择其他目录')
  }

  private async checkAvailable(file: string) {
    try { await fs.lstat(file) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    throw this.conflict()
  }
}
