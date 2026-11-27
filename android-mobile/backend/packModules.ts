import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { satisfies } from 'semver'
import { archiveRead } from '../../src/main/archiveInspection'
import { readModpackModuleProject } from '../../src/main/modpackService'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import type { ModpackLocalModule, ProjectInfo } from '../../src/shared/types'
import type {ModuleAssociationPreview} from '../shared/moduleAssociations'

export const MODULE_LIMIT = 16
export const MODULE_SOURCE_LIMIT = 64 * 1024 * 1024
const MODULE_JAR_LIMIT = 32 * 1024 * 1024
const WORKING_OUTPUT = '.modmind/mobile-module-output'
const missing = (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error }
export const modulePath = (namespace: string) => 'modules/' + namespace

/** Imported paths may point to the old computer. Resolve only the canonical in-pack copy. */
export function portableModules(value: unknown): ModpackLocalModule[] {
  if (!Array.isArray(value)) return []
  const modules = new Map<string, ModpackLocalModule>()
  for (const row of value) {
    if (!row || typeof row.namespace !== 'string' || !/^[a-z0-9_]{1,64}$/.test(row.namespace)) continue
    if (modules.size >= MODULE_LIMIT || modules.has(row.namespace)) throw Error('导入清单中的自制模组超过上限或存在重复标识')
    modules.set(row.namespace, {
      namespace: row.namespace, path: modulePath(row.namespace),
      name: typeof row.name === 'string' && row.name.trim() ? row.name.slice(0, 120) : row.namespace,
      createdAt: typeof row.createdAt === 'string' ? row.createdAt.slice(0, 40) : new Date().toISOString(),
      side: row.side === undefined ? 'both' : ['client', 'server', 'both'].includes(row.side) ? row.side : 'unknown'
    })
  }
  return [...modules.values()]
}

export async function moduleProject(pack: ProjectInfo, module: ModpackLocalModule) {
  if (module.linked || module.path !== modulePath(module.namespace)) throw Error('此模块需要导入项目内源码：' + module.name)
  const root = await scopedFilePath(pack.path, module.path)
  const gradle = await Promise.all(['build.gradle', 'build.gradle.kts'].map(async file =>
    fs.stat(await scopedFilePath(pack.path, module.path + '/' + file)).catch(missing)))
  if (!gradle.some(stat => stat?.isFile())) throw Error('缺少模块源码或 Gradle 构建文件：' + module.path)
  const metadata = await scopedFilePath(pack.path, module.path + '/modmind.project.json')
  const stat = await fs.stat(metadata).catch(missing)
  if (stat && (!stat.isFile() || stat.size > 64 * 1024)) throw Error('模块项目描述无效：' + module.name)
  return { ...await readModpackModuleProject(pack, module), path: root }
}

async function fileHash(file: string, signal?: AbortSignal) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(file, { signal })) hash.update(bytes)
  return hash.digest('hex')
}

function checkSide(module: ModpackLocalModule, environment: string) {
  const side = module.side ?? 'both'
  if (side === 'unknown') throw Error('请先设置模块运行侧别：' + module.name)
  if (environment !== '*' && environment !== side) throw Error('模块运行侧别与 Fabric 描述不一致：' + module.name)
}

export async function publishedModule(project: ProjectInfo, module: ModpackLocalModule) {
  const pointer = await scopedFilePath(project.path, WORKING_OUTPUT + '/current.json')
  const stat = await fs.stat(pointer).catch(missing)
  if (!stat) return null
  if (!stat.isFile() || stat.size > 1024) throw Error('模块构建记录无效：' + module.name)
  const { sha256, size, environment } = JSON.parse(await fs.readFile(pointer, 'utf8'))
  if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(size) || size <= 0 || size > MODULE_JAR_LIMIT || !['*','client','server'].includes(environment)) {
    throw Error('模块构建记录无效：' + module.name)
  }
  const file = await scopedFilePath(project.path, WORKING_OUTPUT + '/' + sha256 + '.jar')
  const jar = await fs.stat(file).catch(missing)
  if (!jar?.isFile() || jar.size !== size) throw Error('模块构建产物缺失或大小已变化，请重新构建：' + module.name)
  return { file, sha256: sha256 as string, size: size as number, environment: environment as string }
}

export async function resolvePublishedModule(pack: ProjectInfo, module: ModpackLocalModule) {
  const output = await publishedModule(await moduleProject(pack, module), module)
  if (!output) return null
  checkSide(module, output.environment)
  if (await fileHash(output.file) !== output.sha256) {
    throw Error('模块构建产物已变化，请重新构建：' + module.name)
  }
  return { path: output.file, name: 'modmind-local-' + module.namespace + '.jar' }
}

export async function moduleAssociationEvidence(pack:ProjectInfo,module:ModpackLocalModule,signal?:AbortSignal):Promise<{
  source:ModuleAssociationPreview['source'];artifact:ModuleAssociationPreview['artifact'];fingerprint:string[]
}> {
  const name='modmind-local-'+module.namespace+'.jar'
  const sourcePath=modulePath(module.namespace)
  const empty={state:'missing' as const,name}
  if(module.linked)return {source:{state:'external' as const},artifact:empty,fingerprint:[]}
  if(module.path!==sourcePath)return {source:{state:'unavailable' as const},artifact:empty,fingerprint:[]}
  const sourceDirectory=await scopedFilePath(pack.path,sourcePath).catch(()=>null)
  if(!sourceDirectory)return {source:{state:'unavailable' as const,path:sourcePath},artifact:empty,fingerprint:[]}
  const stat=await fs.lstat(sourceDirectory,{bigint:true}).catch(missing)
  if(!stat)return {source:{state:'missing' as const,path:sourcePath},artifact:empty,fingerprint:[]}
  if(!stat.isDirectory())return {source:{state:'unavailable' as const,path:sourcePath},artifact:empty,fingerprint:[String(stat.ino),String(stat.ctimeNs)]}
  const buildable=await moduleProject(pack,module).then(()=>true,()=>false)
  const source={state:'present' as const,path:sourcePath,buildable}
  const fingerprint=[String(stat.dev),String(stat.ino),String(stat.mtimeNs),String(stat.ctimeNs)]
  let artifact:ModuleAssociationPreview['artifact']=empty
  try{
    const pointer=await scopedFilePath(sourceDirectory,WORKING_OUTPUT+'/current.json')
    const metadata=await fs.lstat(pointer,{bigint:true}).catch(missing)
    if(metadata)fingerprint.push(String(metadata.ino),String(metadata.size),String(metadata.mtimeNs),String(metadata.ctimeNs))
    const output=await publishedModule({...pack,path:sourceDirectory},module)
    if(output){
      const actual=await fileHash(output.file,signal)
      fingerprint.push(actual)
      if(actual!==output.sha256)throw Error('模块构建产物已变化')
      const side=module.side??'both'
      const folder=side==='client'?'client-overrides':side==='server'?'server-overrides':'overrides'
      artifact={state:'verified',name,size:output.size,sha256:actual,...(buildable&&side!=='unknown'&&(output.environment==='*'||output.environment===side)?{entry:folder+'/mods/'+name}:{})}
    }
  }catch{
    signal?.throwIfAborted()
    artifact={state:'invalid',name}
  }
  return {source,artifact,fingerprint}
}

export async function publishModule(pack: ProjectInfo, module: ModpackLocalModule, jar: string, signal?: AbortSignal, beginCommit?: () => void) {
  signal?.throwIfAborted()
  const project = await moduleProject(pack, module)
  const output = await scopedFilePath(project.path, WORKING_OUTPUT)
  const stat = await fs.stat(jar)
  if (!stat.isFile() || !stat.size || stat.size > MODULE_JAR_LIMIT) throw Error('模块 JAR 必须为有效文件且不超过 32 MiB')
  const space = await fs.statfs(project.path)
  if (space.bavail * space.bsize < stat.size + 128 * 1024 * 1024) throw Error('空间不足，旧构建产物仍可用')
  await fs.mkdir(output, { recursive: true })
  const pending = path.join(output, '.pending-' + randomUUID() + '.jar')
  const pointer = path.join(output, 'current.json')
  const pointerPending = pending + '.json'
  try {
    await fs.copyFile(jar, pending)
    signal?.throwIfAborted()
    const descriptor = JSON.parse((await archiveRead(pending, 'fabric.mod.json', 64 * 1024)).toString('utf8'))
    if (descriptor.id !== module.namespace || typeof descriptor.version !== 'string' || !descriptor.version || descriptor.version.includes('${')) {
      throw Error('模块 JAR 的标识或版本与项目不符：' + module.name)
    }
    const target = descriptor.depends?.minecraft
    const ranges = Array.isArray(target) ? target : [target]
    if (!ranges.some(range => typeof range === 'string' && satisfies(pack.minecraftVersion, range))) {
      throw Error('模块 JAR 未声明兼容 Minecraft ' + pack.minecraftVersion + '：' + module.name)
    }
    const environment = descriptor.environment ?? '*'
    if (!['*','client','server'].includes(environment)) throw Error('模块 JAR 的运行侧别无效')
    checkSide(module, environment)
    const sha256 = await fileHash(pending, signal)
    const size = (await fs.stat(pending)).size
    await fs.writeFile(pointerPending, JSON.stringify({ sha256, size, environment }))
    signal?.throwIfAborted()
    beginCommit?.()
    await fs.rename(pending, path.join(output, sha256 + '.jar'))
    await fs.rename(pointerPending, pointer)
    for (const name of await fs.readdir(output).catch(() => [])) {
      if (/^(?:[a-f0-9]{64}\.jar|\.pending-[a-f0-9-]{36}\.jar(?:\.json)?)$/.test(name) && name !== sha256 + '.jar') {
        await fs.rm(path.join(output, name), { force: true }).catch(() => {})
      }
    }
  } finally {
    await fs.rm(pending, { force: true })
    await fs.rm(pointerPending, { force: true })
  }
}
