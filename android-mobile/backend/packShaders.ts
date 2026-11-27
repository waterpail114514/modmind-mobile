import {createHash,randomUUID} from 'node:crypto'
import {constants,createReadStream,promises as fs} from 'node:fs'
import path from 'node:path'
import {crc32} from 'node:zlib'
import {strictArchiveFingerprintInfo,strictArchiveRead} from '../../src/main/archiveInspection'
import {assertContentTarget,installContentTransaction} from '../../src/main/contentInstallTransaction'
import {contentTarget,invalidateModpackContentCache,inventoryPath,itemId,normalizeItem,readStoredInventory,writeStoredInventory} from '../../src/main/modpackContentMetadata'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import type {ShaderpackDetail,ShaderpackSource} from '../shared/packShaders'
import {assertManagedPath} from './filePolicy'
import type {RecycleEntry} from './recycleBin'
import type {MobileWorkspace} from './workspace'

const MiB=1024*1024
const maxEntries=4096
const zipName=/^[^\\/\x00-\x1f:*?"<>|]+\.zip$/i
const stagePath=/^(.*?\/)?shaders\/.+\.(?:vsh|fsh|gsh|csh|tcs|tes)$/
const relative=(project:ProjectInfo,file:string)=>path.relative(project.path,file).split(path.sep).join('/')
const missing=(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error}

function checkProject(project:ProjectInfo){
  if(project.kind!=='modpack')throw Error('只有整合包项目支持光影包')
}

function checkName(name:string){
  if(name.length>180||!zipName.test(name)||name.includes('!/')||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))throw Error('请选择有效文件名的光影包 ZIP')
}

async function checkMetadataPaths(project:ProjectInfo){
  await assertContentTarget(project.path,path.join(project.path,'modmind.pack.json'))
  await assertContentTarget(project.path,inventoryPath(project))
}

async function available(directory:string,bytes:number){
  const space=await fs.statfs(directory)
  if(space.bavail*space.bsize<bytes+128*MiB)throw Error('手机可用空间不足，请先清理空间')
}

async function archiveDetail(file:string,signal?:AbortSignal){
  if(file.includes('!/'))throw Error('请选择独立的光影包 ZIP')
  const before=await fs.lstat(file,{bigint:true})
  if(!before.isFile()||before.size<1n||before.size>BigInt(64*MiB))throw Error('请选择不超过 64 MiB 的光影包 ZIP')
  const entries=await strictArchiveFingerprintInfo(file,maxEntries,signal)
    .catch(error=>{signal?.throwIfAborted();throw Error('光影包 ZIP 无法读取或含不安全条目',{cause:error})})
  if(entries.reduce((total,entry)=>total+entry.size,0)>256*MiB)throw Error('光影包解压后超过 256 MiB')
  const candidates=entries.flatMap(entry=>{
    const matched=stagePath.exec(entry.path)
    return matched?[{...entry,root:(matched[1]??'')+'shaders'}]:[]
  })
  const root=entries.some(entry=>entry.path.startsWith('shaders/'))?'shaders':candidates[0]?.root
  if(!root)throw Error('ZIP 内没有包含光影阶段文件的 shaders 目录')
  const stages=candidates.filter(entry=>entry.root===root)
  const sample=stages.find(entry=>entry.size>0&&entry.size<=512*1024)
  if(!sample)throw Error('shaders 目录内没有可读取的光影阶段文件')
  const bytes=await strictArchiveRead(file,sample.path,512*1024,maxEntries,signal)
    .catch(error=>{signal?.throwIfAborted();throw Error('光影阶段文件无法读取',{cause:error})})
  if(bytes.length!==sample.size||crc32(bytes)!==sample.crc32)throw Error('光影阶段文件校验失败')
  const sha256=createHash('sha256'),sha1=createHash('sha1'),sha512=createHash('sha512')
  for await(const chunk of createReadStream(file,{signal})){
    sha256.update(chunk)
    sha1.update(chunk)
    sha512.update(chunk)
  }
  const after=await fs.lstat(file,{bigint:true})
  if(before.ino!==after.ino||before.dev!==after.dev||before.size!==after.size||before.mtimeNs!==after.mtimeNs||before.ctimeNs!==after.ctimeNs)throw Error('光影包已变化，请重新读取')
  return {
    size:Number(before.size),sha256:sha256.digest('hex'),sha1:sha1.digest('hex'),sha512:sha512.digest('hex'),root,
    files:entries.length,stages:stages.length,stagePaths:stages.slice(0,24).map(entry=>entry.path),
    properties:entries.some(entry=>entry.path===root+'/shaders.properties')
  }
}

function receiptPath(project:ProjectInfo,contentPath:string){
  const key=createHash('sha256').update(contentPath).digest('hex')
  return path.join(project.path,'.modmind','shaderpack-receipts',key+'.json')
}

async function localSource(project:ProjectInfo,contentPath:string,sha256:string):Promise<ShaderpackSource|undefined>{
  const receipt=receiptPath(project,contentPath)
  await assertContentTarget(project.path,receipt)
  const stat=await fs.lstat(receipt).catch(missing)
  if(!stat?.isFile()||stat.size>4096)return
  const saved=await fs.readFile(receipt,'utf8').then(value=>{
    try{return JSON.parse(value) as {sha256?:string;source?:ShaderpackSource}|null}catch{return null}
  })
  const source=saved?.source
  if(saved?.sha256===sha256&&(source?.kind==='project'||source?.kind==='device')&&typeof source.path==='string'&&source.path.length<=512)return source
}

function describe(project:ProjectInfo,file:string,archive:Awaited<ReturnType<typeof archiveDetail>>,source?:ShaderpackSource):ShaderpackDetail{
  const {size,sha256,root,files,stages,stagePaths,properties}=archive
  return {path:relative(project,file),size,sha256,root,files,stages,stagePaths,properties,...(source?{source}:{})}
}

async function shaderTarget(project:ProjectInfo,projectPath:string){
  checkProject(project)
  await checkMetadataPaths(project)
  const name=path.posix.basename(projectPath)
  checkName(name)
  const contentPath='shaderpacks/'+name
  const target=contentTarget(project,contentPath)
  if(projectPath!==relative(project,target))throw Error('请选择当前整合包 shaderpacks 中的 ZIP')
  const file=await scopedFilePath(project.path,projectPath)
  return {file,contentPath,target}
}

async function inspect(project:ProjectInfo,projectPath:string,signal?:AbortSignal){
  const {file,contentPath,target}=await shaderTarget(project,projectPath)
  const archive=await archiveDetail(file,signal)
  const inventory=await readStoredInventory(project)
  const recorded=inventory.items.find(item=>item.path.toLowerCase()===contentPath.toLowerCase())
  if(recorded&&recorded.path!==contentPath)throw Error('请选择清单中记录的光影包路径')
  const source=recorded?.sourceUrl&&URL.canParse(recorded.sourceUrl)
    ? {kind:'remote' as const,host:new URL(recorded.sourceUrl).hostname}
    : await localSource(project,contentPath,archive.sha256)
  return {file,contentPath,inventory,recorded,detail:describe(project,target,archive,source)}
}

export async function inspectMobileShaderpack(project:ProjectInfo,projectPath:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>(await inspect(project,projectPath,signal)).detail)
}

export function removeMobileShaderpack(workspace:MobileWorkspace,project:ProjectInfo&{id:string},projectPath:string,sha256:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const {detail,inventory,recorded:item}=await inspect(project,projectPath,signal)
    if(item&&(item.delivery!=='embedded'||item.sourceUrl))throw Error('此入口仅移除本地光影 ZIP')
    if(detail.sha256!==sha256)throw Object.assign(Error('光影包已变化，请重新读取后移除'),{code:'CONFLICT'})
    const result=await workspace.recycle.take(project.id,projectPath,'file',project.name,undefined,signal,{sha256,item})
    try{
      if(item)await writeStoredInventory(project,{...inventory,items:inventory.items.filter(entry=>entry!==item)})
    }catch(error){
      await workspace.recycle.restore(result.entry.id,project.id)
      throw error
    }
    invalidateModpackContentCache(project)
    return {removed:true,recoverable:true,entry:{id:result.entry.id,path:projectPath},sha256}
  })
}

export function restoreMobileShaderpack(workspace:MobileWorkspace,project:ProjectInfo&{id:string},entryId:string,to?:string){
  return withProjectMutation(project.path,async()=>{
    const entry:RecycleEntry=await workspace.recycle.read(entryId,project.id)
    if(entry.kind!=='file'||entry.state!=='stored'||!entry.shaderpack)throw Error('请选择可恢复的光影回收记录')
    if(to&&to!==entry.path)throw Error('光影包需恢复到原位置，请先处理同名文件')
    const {file,contentPath}=await shaderTarget(project,entry.path)
    const siblings=await fs.readdir(path.dirname(file)).catch(missing)??[]
    if(siblings.some(name=>name.toLowerCase()===path.basename(file).toLowerCase()))throw Error('原位置已有同名光影包，已保留回收内容')
    const inventory=await readStoredInventory(project)
    const saved=entry.shaderpack.item
    const item=saved?normalizeItem(saved):null
    if(saved&&(!item||item.path!==contentPath||item.delivery!=='embedded'||item.sourceUrl))throw Error('光影包回收记录无效')
    const existing=inventory.items.find(candidate=>candidate.path.toLowerCase()===contentPath.toLowerCase())
    if(existing&&JSON.stringify(existing)!==JSON.stringify(item))throw Error('原位置已有同名光影记录，已保留回收内容')
    const changed=item&&!existing
    if(changed)await writeStoredInventory(project,{...inventory,items:[...inventory.items,item]})
    try{
      const result=await workspace.recycle.restore(entryId,project.id)
      invalidateModpackContentCache(project)
      return result
    }catch(error){
      // A committed rename can precede deletion of the recovery journal.
      if(changed&&!await fs.lstat(file).catch(missing))await writeStoredInventory(project,inventory)
      throw error
    }
  })
}

/** Replay the inventory half of a completed file move after an interrupted removal or restore. */
export async function reconcileShaderpackRecycles(workspace:MobileWorkspace,entries:readonly RecycleEntry[]){
  for(const entry of entries){
    const item=entry.shaderpack?.item&&normalizeItem(entry.shaderpack.item)
    if(entry.kind!=='file'||entry.state!=='stored'||!item||item.delivery!=='embedded'||item.sourceUrl)continue
    try{
      const project=await workspace.project(entry.projectId)
      await withProjectMutation(project.path,async()=>{
        const {file,contentPath}=await shaderTarget(project,entry.path)
        if(item.path!==contentPath||await fs.lstat(file).catch(missing))return
        const siblings=await fs.readdir(path.dirname(file)).catch(missing)??[]
        if(siblings.some(name=>name.toLowerCase()===path.basename(file).toLowerCase()))return
        const inventory=await readStoredInventory(project)
        const current=inventory.items.find(candidate=>candidate.path===contentPath)
        if(JSON.stringify(current)!==JSON.stringify(item))return
        await writeStoredInventory(project,{...inventory,items:inventory.items.filter(candidate=>candidate!==current)})
      })
    }catch{
      // Leave a bad/unavailable project's journal in the recycle bin for explicit recovery.
    }
  }
}

export async function installMobileShaderpack(workspace:MobileWorkspace,project:ProjectInfo&{id:string},sourceFile:string,source:Extract<ShaderpackSource,{kind:'device'|'project'}>,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    checkProject(project)
    await checkMetadataPaths(project)
    const name=path.posix.basename(source.path)
    checkName(name)
    const contentPath='shaderpacks/'+name
    const target=contentTarget(project,contentPath)
    await assertContentTarget(project.path,target)
    const before=await fs.readdir(path.dirname(target)).catch(missing)??[]
    const inventory=await readStoredInventory(project)
    const recycled=(await workspace.recycle.info(project.id)).entries
    if(recycled.some(entry=>entry.shaderpack&&entry.path.toLowerCase()===relative(project,target).toLowerCase()))throw Error('项目回收站有同名光影包，请先恢复或清理该记录')
    const existing=inventory.items.some(item=>item.path.toLowerCase()===contentPath.toLowerCase())
    if(existing||before.some(file=>file.toLowerCase()===name.toLowerCase())){
      if(source.kind==='project'&&source.path===relative(project,target))return (await inspect(project,source.path,signal)).detail
      throw Error('光影包已有同名文件或来源记录，请先改名')
    }
    const archive=await archiveDetail(sourceFile,signal)
    await available(project.path,archive.size)
    const receipt=receiptPath(project,contentPath)
    await assertContentTarget(project.path,receipt)
    await fs.mkdir(path.dirname(receipt),{recursive:true})
    const pending=receipt+'.source-'+randomUUID()
    try{
      await fs.writeFile(pending,JSON.stringify({sha256:archive.sha256,source}),{flag:'wx'})
      signal?.throwIfAborted()
      await installContentTransaction(project.path,[{source:sourceFile,destination:target},{source:pending,destination:receipt}],async()=>{
        signal?.throwIfAborted()
        await writeStoredInventory(project,{version:1,items:[...inventory.items,{
          id:itemId(contentPath),path:contentPath,kind:'shaderpacks',scope:'client',delivery:'embedded',
          sha1:archive.sha1,sha512:archive.sha512,size:archive.size,addedAt:new Date().toISOString()
        }]})
      })
    }finally{await fs.rm(pending,{force:true}).catch(()=>{})}
    return describe(project,target,archive,source)
  })
}

export async function importMobileShaderpack(workspace:MobileWorkspace,project:ProjectInfo&{id:string},projectPath:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const source=assertManagedPath(projectPath)
    return installMobileShaderpack(workspace,project,await scopedFilePath(project.path,source),{kind:'project',path:source},signal)
  })
}

export async function exportMobileShaderpack(workspace:MobileWorkspace,project:ProjectInfo&{id:string},projectPath:string,sha256:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const {file,detail}=await inspect(project,projectPath,signal)
    if(sha256!==detail.sha256)throw Error('光影包已变化，请重新读取后导出')
    await available(workspace.options.root,detail.size)
    signal?.throwIfAborted()
    const original=path.basename(file)
    if(/^[A-Za-z0-9_.-]+\.zip$/.test(original))return workspace.artifact(project.id,file)
    // Android Downloads and FileProvider accept portable ASCII artifact names.
    const temporary=path.join(project.path,'.modmind','shaderpack-export-'+randomUUID())
    await assertContentTarget(project.path,temporary)
    await fs.mkdir(temporary,{recursive:true})
    try{
      const staged=path.join(temporary,'shaderpack-'+sha256.slice(0,12)+'.zip')
      await fs.copyFile(file,staged,constants.COPYFILE_EXCL)
      signal?.throwIfAborted()
      return await workspace.artifact(project.id,staged,true)
    }finally{await fs.rm(temporary,{recursive:true,force:true}).catch(()=>{})}
  })
}
