import {promises as fs} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {PNG} from 'pngjs'
import {createResourcePack, deployResourcePack, inspectResourcePack, listResourcePacks, readResourcePackFile, resourcePackArchive, validateResourcePack} from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import {suggestedResourcePackFormat, type ResourcePackInfo} from '../../src/shared/resourcePack'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import type {MobileWorkspace} from './workspace'

const MiB = 1024 * 1024
export const resourcePackLimits = {maxFiles:2048,maxBytes:64*MiB}
export const verifyResourcePackImage = (bytes:Buffer) => {
  if (bytes.length < 24 || bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a') throw Error('资源图片必须使用 PNG 格式')
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
  if (!width || !height || width * height > 16777216) throw Error('PNG 尺寸超出手机校验范围')
  PNG.sync.read(bytes,{checkCRC:true})
}
export const resourcePackSummary = ({files,...pack}:ResourcePackInfo) => ({...pack,files:files.length})

export async function mobileResourcePacks(project:ProjectInfo) {
  const packs = await listResourcePacks(project,{...resourcePackLimits,limit:51})
  return {packs:packs.slice(0,50).map(resourcePackSummary),truncated:packs.length>50,suggestedFormat:suggestedResourcePackFormat(project.minecraftVersion)}
}

export async function mobileResourcePackEntries(project:ProjectInfo,packId:string,offset:number) {
  const pack = await inspectResourcePack(project,packId,resourcePackLimits)
  return {pack:resourcePackSummary(pack),entries:pack.files.slice(offset,offset+50),nextOffset:offset+50<pack.files.length?offset+50:null}
}

export async function mobileCreateResourcePack(project:ProjectInfo,input:{name:string;description?:string;packFormat?:number}) {
  const packFormat = input.packFormat ?? suggestedResourcePackFormat(project.minecraftVersion)
  if (!packFormat) throw Error('当前游戏版本需要手工指定资源包格式')
  return resourcePackSummary(await createResourcePack(project,{name:input.name,description:input.description??'',packFormat}))
}

export async function mobileReadResourcePack(project:ProjectInfo,packId:string,file:string) {
  const pack = await inspectResourcePack(project,packId,resourcePackLimits)
  const entry = pack.files.find(item=>item.path===file)
  if (!entry) throw Error('当前资源包没有这个文件')
  const projectPath = pack.readOnly ? undefined : pack.path+'/'+file
  if (entry.kind !== 'text' || entry.size > 256*1024) {
    const baseline = projectPath ? createHash('sha256').update(await fs.readFile(await scopedFilePath(project.path,projectPath))).digest('hex') : undefined
    return {kind:entry.kind,size:entry.size,projectPath,readOnly:pack.readOnly,baseline}
  }
  const value = await readResourcePackFile(project,packId,file)
  return {...value,kind:entry.kind,size:entry.size,projectPath}
}

export async function mobileValidateResourcePack(project:ProjectInfo,packId:string,signal:AbortSignal) {
  const report = await validateResourcePack(project,packId,{...resourcePackLimits,signal,verifyImage:verifyResourcePackImage})
  return {...report,issues:report.issues.slice(0,60),truncated:report.issues.length>60}
}

export async function mobileDeployResourcePack(project:ProjectInfo,packId:string,signal:AbortSignal) {
  if(project.kind!=='modpack')throw Error('部署到整合包需要打开整合包项目')
  const space=await fs.statfs(project.path)
  if(space.bavail*space.bsize<2*resourcePackLimits.maxBytes+128*MiB)throw Error('手机可用空间不足，请清理空间后重试')
  return deployResourcePack(project,packId,{...resourcePackLimits,signal,verifyImage:verifyResourcePackImage})
}

export async function mobileExportResourcePack(workspace:MobileWorkspace,project:ProjectInfo & {id:string},packId:string,signal:AbortSignal) {
  const space = await fs.statfs(project.path)
  if (space.bavail * space.bsize < resourcePackLimits.maxBytes + 128*MiB) throw Error('手机可用空间不足，请清理空间后重试')
  const bytes = await resourcePackArchive(project,packId,{...resourcePackLimits,signal,verifyImage:verifyResourcePackImage})
  const exports = await scopedFilePath(project.path,'exports')
  await fs.mkdir(exports,{recursive:true})
  for (const entry of await fs.readdir(exports,{withFileTypes:true})) {
    if (entry.isDirectory() && /^\.resource-pack-export-[A-Za-z0-9]{6}$/.test(entry.name)) await fs.rm(path.join(exports,entry.name),{recursive:true,force:true})
  }
  const staging = await fs.mkdtemp(path.join(exports,'.resource-pack-export-'))
  const name = packId.replace(/^installed:/,'').replace(/\.zip$/i,'').replace(/[^a-zA-Z0-9_.-]/g,'-') || 'resource-pack'
  try {
    const file = path.join(staging,name+'.zip')
    await fs.writeFile(file,bytes,{signal})
    signal.throwIfAborted()
    return await workspace.artifact(project.id,file,true)
  } finally { await fs.rm(staging,{recursive:true,force:true}) }
}
