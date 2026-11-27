import {createHash} from 'node:crypto'
import {createWriteStream,promises as fs} from 'node:fs'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import {fromBuffer,type Entry,type ZipFile} from 'yauzl'
import type {UserSkillStore} from '../../src/main/userSkillStore'

export const skillImportBytes=16*1024*1024
export const skillImportTransportBytes=skillImportBytes+512*1024
const maxEntries=256

function inspectEntry(entry:Entry) {
  const name=entry.fileName.replace(/\/$/,'')
  const segments=name.split('/')
  const mode=(entry.externalFileAttributes>>>16)&0o170000
  if(name.length>512||segments.length>8||segments.some(segment=>!segment||segment.startsWith('.')||/[:\x00-\x1f]/.test(segment)))
    throw Error('Skill ZIP 含不支持的相对路径')
  if(entry.isEncrypted()||mode&&mode!==0o100000&&mode!==0o040000)throw Error('Skill ZIP 不支持加密条目、符号链接或特殊文件')
  return name
}

async function extract(buffer:Buffer,root:string,signal:AbortSignal) {
  const archive=await new Promise<ZipFile>((resolve,reject)=>fromBuffer(buffer,{lazyEntries:true,validateEntrySizes:true,strictFileNames:true},(error,zip)=>error?reject(error):resolve(zip)))
  const names=new Set<string>()
  const directories=new Set<string>()
  const skillPaths:string[]=[]
  let bytes=0,files=0
  await new Promise<void>((resolve,reject)=>{
    const fail=(error:unknown)=>{archive.close();reject(error)}
    archive.once('error',fail)
    archive.once('end',resolve)
    archive.on('entry',(entry:Entry)=>{void (async()=>{
      signal.throwIfAborted()
      const name=inspectEntry(entry),key=name.toLowerCase()
      if(names.has(key)||names.size>=maxEntries)throw Error('Skill ZIP 存在重名路径或超过 256 项')
      names.add(key)
      bytes+=entry.uncompressedSize
      if(bytes>skillImportBytes)throw Error('Skill ZIP 展开后超过 16 MiB')
      if(entry.fileName.endsWith('/'))directories.add(key)
      else{
        const target=path.join(root,name)
        await fs.mkdir(path.dirname(target),{recursive:true})
        const stream=await new Promise<NodeJS.ReadableStream>((done,failed)=>archive.openReadStream(entry,(error,stream)=>error?failed(error):done(stream)))
        await pipeline(stream,createWriteStream(target,{flags:'wx',mode:0o600}),{signal})
        files++
        if(path.posix.basename(name)==='SKILL.md')skillPaths.push(name)
      }
      archive.readEntry()
    })().catch(fail)})
    archive.readEntry()
  })
  if(skillPaths.length!==1)throw Error('请选择只含一个 SKILL.md 的 Skill')
  const relative=path.posix.dirname(skillPaths[0])
  const selected=relative.toLowerCase()
  if(relative!=='.'&&[...names].some(name=>name!==selected&&!name.startsWith(selected+'/')&&!(directories.has(name)&&selected.startsWith(name+'/'))))
    throw Error('Skill ZIP 的参考资源须放在 SKILL.md 所在目录下')
  return {directory:path.join(root,relative),files,bytes}
}

export async function importMobileSkill(store:UserSkillStore,root:string,buffer:Buffer,source:string,kind:string,signal:AbortSignal) {
  if(!source||source.length>180||/[\\/\x00-\x1f]/.test(source))throw Error('Skill 来源名称无效')
  const limit=kind==='folder'?skillImportTransportBytes:skillImportBytes
  if(!buffer.length||buffer.length>limit)throw Error('Skill 文件超过导入容量限制')
  const directory=await fs.mkdtemp(path.join(root,'.skill-import-'))
  try {
    let imported
    if(kind==='file'&&source==='SKILL.md'){
      if(buffer.length>256*1024)throw Error('SKILL.md 不能超过 256 KiB')
      await fs.writeFile(path.join(directory,'SKILL.md'),buffer,{mode:0o600})
      imported={directory,files:1,bytes:buffer.length}
    }else{
      if(kind!=='folder'&&(kind!=='file'||!/\.zip$/i.test(source)))throw Error('请选择 Skill 文件夹、ZIP 或 SKILL.md')
      imported=await extract(buffer,directory,signal)
    }
    signal.throwIfAborted()
    const {content:_content,...skill}=await store.import(imported.directory,{enabled:false,limit:64})
    return {skill,source:{kind,name:source,sha256:createHash('sha256').update(buffer).digest('hex')},files:imported.files,bytes:imported.bytes}
  }finally{await fs.rm(directory,{recursive:true,force:true})}
}
