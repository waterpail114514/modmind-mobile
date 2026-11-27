import {createHash,randomUUID} from 'node:crypto'
import {createReadStream,createWriteStream,promises as fs} from 'node:fs'
import path from 'node:path'
import type {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {crc32} from 'node:zlib'
import {ZipFile} from 'yazl'
import {recordZipExpansion} from '../../src/main/archiveImportPolicy'
import {strictArchiveFingerprintInfo,strictArchiveRead} from '../../src/main/archiveInspection'
import {assertContentTarget} from '../../src/main/contentInstallTransaction'
import {contentTarget,invalidateModpackContentCache} from '../../src/main/modpackContentMetadata'
import {withProjectMutation} from '../../src/main/projectMutation'
import safeExtractZip from '../../src/main/safeExtractZip'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import type {PackWorld,PackWorldImport} from '../shared/packWorlds'
import {readNbtFile} from './buildingNbt.mjs'
import {assertManagedPath} from './filePolicy'
import type {MobileWorkspace} from './workspace'

const MiB=1024*1024
const limits={maxEntries:4096,maxEntryBytes:64*MiB,maxExpandedBytes:256*MiB}
const missing=(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error}
const projectPath=(project:ProjectInfo,target:string)=>path.relative(project.path,target).split(path.sep).join('/')
const digest=(text:string)=>createHash('sha256').update(text).digest('hex')
const unsafeName=/[\\/:\x00-\x1f*?"<>|]|[ .]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
type Entry={path:string;size:number;crc32:number}

async function savesRoot(project:ProjectInfo){
  if(project.kind!=='modpack')throw Error('只有整合包可管理世界副本')
  await assertContentTarget(project.path,path.join(project.path,'modmind.pack.json'))
  const root=contentTarget(project,'saves')
  await assertContentTarget(project.path,root)
  return root
}

function checkName(name:string){
  if(!name||name.length>120||unsafeName.test(name))throw Error('世界文件名不适合保存为项目目录')
}

function levelData(bytes:Buffer){
  const data=readNbtFile(bytes).value.Data
  if(!data||typeof data!=='object'||Object.getPrototypeOf(data)!==null)throw Error('level.dat 缺少 Java 世界数据')
  const {LevelName,DataVersion}=data as Record<string,unknown>
  if(typeof LevelName!=='string')throw Error('level.dat 缺少世界名称')
  return {name:LevelName.slice(0,120),...(typeof DataVersion==='number'&&Number.isSafeInteger(DataVersion)?{dataVersion:DataVersion}:{})}
}

async function fileDigest(file:string,size:number,signal?:AbortSignal){
  const hash=createHash('sha256')
  let checksum=0,bytes=0
  for await(const chunk of createReadStream(file,{signal})){
    const buffer=chunk as Buffer
    bytes+=buffer.length
    if(bytes>size)throw Error('世界文件在读取时变化')
    hash.update(buffer)
    checksum=crc32(buffer,checksum)
  }
  if(bytes!==size)throw Error('世界文件在读取时变化')
  return {sha256:hash.digest('hex'),crc32:checksum}
}

async function requireSpace(root:string,bytes:number){
  const {bavail,bsize}=await fs.statfs(root)
  if(bavail*bsize<bytes)throw Error('可用空间不足，无法准备世界副本')
}

async function requireNewTarget(target:string){
  const siblings=await fs.readdir(path.dirname(target)).catch(missing)
  if(siblings?.some(name=>name.toLowerCase()===path.basename(target).toLowerCase()))throw Error('世界目录已存在，请先重命名 ZIP')
}

async function planImport(project:ProjectInfo,relative:string,signal?:AbortSignal){
  const saves=await savesRoot(project)
  const source=assertManagedPath(relative)
  if(source!==relative||!source.toLowerCase().endsWith('.zip')||source.includes('!/'))throw Error('请选择项目内的世界 ZIP')
  const folder=path.posix.basename(source).slice(0,-4)
  checkName(folder)
  const file=await scopedFilePath(project.path,source)
  const archive=await fs.lstat(file)
  if(!archive.isFile()||archive.size<1||archive.size>64*MiB)throw Error('请选择不超过 64 MiB 的世界 ZIP')
  const entries=await strictArchiveFingerprintInfo(file,limits.maxEntries,signal)
  const state={entryCount:0,expandedBytes:0}
  const names=new Map<string,string>()
  for(const entry of entries){
    recordZipExpansion(state,{fileName:entry.path,uncompressedSize:entry.size},limits)
    let subpath=entry.path
    while(subpath){
      const key=subpath.toLowerCase()
      const previous=names.get(key)
      if(previous&&previous!==subpath)throw Error('世界 ZIP 含大小写冲突的路径')
      names.set(key,subpath)
      subpath=subpath.slice(0,Math.max(0,subpath.lastIndexOf('/')))
    }
  }
  const levels=entries.filter(entry=>/^(?:[^/]+\/)?level\.dat$/.test(entry.path))
  if(levels.length!==1)throw Error('ZIP 应包含一个 Java 世界及 level.dat')
  const level=levels[0]
  const prefix=level.path.slice(0,-'level.dat'.length)
  if(entries.some(entry=>!entry.path.startsWith(prefix)))throw Error('ZIP 包含世界目录之外的文件')
  const raw=await strictArchiveRead(file,level.path,2*MiB,limits.maxEntries,signal)
  if(crc32(raw)!==level.crc32)throw Error('level.dat 校验失败')
  const target=path.join(saves,folder)
  await requireNewTarget(target)
  const {sha256}=await fileDigest(file,archive.size,signal)
  const after=await fs.lstat(file)
  if(archive.ino!==after.ino||archive.ctimeMs!==after.ctimeMs||archive.mtimeMs!==after.mtimeMs)throw Error('世界 ZIP 已变化，请重新预览')
  const preview:PackWorldImport={
    ...levelData(raw),path:projectPath(project,target),source,archiveBytes:archive.size,files:entries.length,
    bytes:state.expandedBytes,requiredBytes:state.expandedBytes+128*MiB,revision:digest(JSON.stringify([source,projectPath(project,target),sha256]))
  }
  return {preview,file,target,prefix,entries,sha256}
}

export async function previewPackWorld(project:ProjectInfo,relative:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>(await planImport(project,relative,signal)).preview)
}

export async function importPackWorld(project:ProjectInfo,relative:string,revision:string,signal:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const {preview,file,target,prefix,entries,sha256}=await planImport(project,relative,signal)
    if(preview.revision!==revision)throw Error('世界 ZIP 已变化，请重新预览')
    await requireSpace(project.path,preview.requiredBytes)
    const stage=await scopedFilePath(project.path,'.modmind/world-import-'+randomUUID())
    try{
      const state={entryCount:0,expandedBytes:0}
      await safeExtractZip(file,{dir:stage,onEntry(entry){
        signal.throwIfAborted()
        recordZipExpansion(state,entry,limits)
      }})
      for(const entry of entries){
        signal.throwIfAborted()
        const extracted=await scopedFilePath(stage,entry.path)
        const stat=await fs.lstat(extracted)
        if(!stat.isFile()||stat.size!==entry.size||(await fileDigest(extracted,entry.size,signal)).crc32!==entry.crc32){
          throw Error('世界文件校验失败：'+entry.path)
        }
      }
      if((await fileDigest(file,preview.archiveBytes,signal)).sha256!==sha256)throw Error('世界 ZIP 已变化，请重新预览')
      await requireNewTarget(target)
      await assertContentTarget(project.path,target)
      await fs.mkdir(path.dirname(target),{recursive:true})
      signal.throwIfAborted()
      await fs.rename(prefix?path.join(stage,prefix):stage,target)
      invalidateModpackContentCache(project)
      return preview
    }finally{await fs.rm(stage,{recursive:true,force:true}).catch(()=>{})}
  })
}

async function scanWorld(project:ProjectInfo,relative:string,signal?:AbortSignal){
  const root=await savesRoot(project)
  const folder=path.posix.basename(relative)
  checkName(folder)
  const world=path.join(root,folder)
  if(relative!==projectPath(project,world))throw Error('请选择当前整合包中的世界目录')
  await assertContentTarget(project.path,world)
  const level=await scopedFilePath(world,'level.dat')
  const levelStat=await fs.lstat(level)
  if(!levelStat.isFile()||levelStat.size>2*MiB)throw Error('世界缺少可读取的 level.dat')
  const raw=await fs.readFile(level)
  const state={entryCount:0,expandedBytes:0}
  const files:Array<Entry&{file:string;sha256:string}>=[]
  async function walk(directory:string,prefix:string){
    const names=new Set<string>()
    for(const entry of await fs.readdir(directory,{withFileTypes:true})){
      signal?.throwIfAborted()
      const name=prefix+entry.name
      const key=entry.name.toLowerCase()
      if(folder.length+1+name.length>400||unsafeName.test(entry.name)||names.has(key))throw Error('世界包含无法安全归档或重名的路径')
      names.add(key)
      const file=path.join(directory,entry.name)
      if(entry.isDirectory()){
        recordZipExpansion(state,{fileName:name,uncompressedSize:0},limits)
        await walk(file,name+'/')
      }else{
        const stat=await fs.lstat(file)
        if(!stat.isFile()||stat.nlink!==1)throw Error('世界目录包含链接或特殊文件')
        recordZipExpansion(state,{fileName:name,uncompressedSize:stat.size},limits)
        files.push({path:name,file,size:stat.size,...await fileDigest(file,stat.size,signal)})
      }
    }
  }
  await walk(world,'')
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
  if(files.find(file=>file.path==='level.dat')?.sha256!==createHash('sha256').update(raw).digest('hex'))throw Error('level.dat 在读取时变化')
  const detail:PackWorld={...levelData(raw),path:relative,files:files.length,bytes:state.expandedBytes,
    revision:digest(JSON.stringify([relative,files.map(file=>[file.path,file.size,file.sha256])]))}
  return {detail,folder,files}
}

export async function inspectPackWorld(project:ProjectInfo,relative:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>(await scanWorld(project,relative,signal)).detail)
}

export async function exportPackWorld(workspace:MobileWorkspace,project:ProjectInfo&{id:string},relative:string,revision:string,signal:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const {detail,folder,files}=await scanWorld(project,relative,signal)
    if(detail.revision!==revision)throw Error('世界已变化，请重新检查后导出')
    await requireSpace(project.path,detail.bytes+132*MiB)
    const stage=await scopedFilePath(project.path,'.modmind/world-export-'+randomUUID())
    await fs.mkdir(stage,{recursive:true})
    const destination=path.join(stage,'world-'+revision.slice(0,12)+'.zip')
    const zip=new ZipFile()
    const output=zip.outputStream as Readable
    zip.on('error',error=>output.destroy(error))
    const writing=pipeline(output,createWriteStream(destination,{flags:'wx'}),{signal})
    try{
      for(const entry of files){
        signal.throwIfAborted()
        zip.addFile(entry.file,folder+'/'+entry.path,{compress:false})
      }
      zip.end()
      await writing
      const entries=await strictArchiveFingerprintInfo(destination,limits.maxEntries,signal)
      const expected=new Map(files.map(entry=>[folder+'/'+entry.path,entry]))
      if(entries.length!==expected.size||entries.some(entry=>{
        const original=expected.get(entry.path)
        return !original||original.size!==entry.size||original.crc32!==entry.crc32
      }))throw Error('世界 ZIP 回读校验失败，请确认世界已停止写入')
      signal.throwIfAborted()
      return await workspace.artifact(project.id,destination,true)
    }finally{
      output.destroy()
      await writing.catch(()=>{})
      await fs.rm(stage,{recursive:true,force:true}).catch(()=>{})
    }
  })
}
