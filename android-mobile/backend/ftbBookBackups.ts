import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {installContentTransaction} from '../../src/main/contentInstallTransaction'
import {parseFtbQuestChapterSource,updateFtbQuestChapterSnbt,validateFtbQuestBook} from '../../feature-plugins/ftb-quests/src/main/ftbQuestBookService'
import {modpackOverridesRoot} from '../../src/main/modpackPaths'
import {readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import type {FtbQueuedEdit} from '../shared/ftbChapters'
import {readFtbChapters} from './ftbChapters'

const storage='.modmind/ftb-book-snapshots'
const bookFolders=['chapters','reward_tables','lang']
const bookFile=/^(?:data|chapter_groups|(?:chapters|reward_tables|lang)\/[^/\\:\x00-\x1f]+)\.(?:snbt|json5)$/i
const backupId=/^[a-f0-9-]{36}$/
const maxFiles=256,maxBytes=4*1024*1024,maxStoredBytes=6*1024*1024,maxBackups=16
const sha=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex')
const missing=(error:NodeJS.ErrnoException)=>error.code==='ENOENT'
type BookFile={path:string;sha256:string;content:string}
type BackupReason='manual'|'before-restore'|'before-save'
type BookBackup={id:string;createdAt:string;root:string;files:BookFile[];revision:string;reason?:BackupReason}
type BookFiles=Omit<BookBackup,'id'|'createdAt'|'reason'>
const revision=(files:BookFile[])=>sha(JSON.stringify(files.map(file=>[file.path,file.sha256])))
const sorted=(files:BookFile[])=>files.sort((left,right)=>left.path<right.path?-1:left.path===right.path?0:1)

async function scopedRead(project:ProjectInfo,relative:string,maximum:number){
  const file=await scopedFilePath(project.path,relative)
  const handle=await fs.open(file,'r')
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||stat.nlink!==1||stat.size>maximum)throw Error('任务书或备份超出手机读取容量')
    const result=Buffer.alloc(stat.size+1)
    let offset=0
    while(offset<result.length){
      const {bytesRead}=await handle.read(result,offset,result.length-offset,offset)
      if(!bytesRead)break
      offset+=bytesRead
    }
    if(offset!==stat.size)throw Error('读取时文件已变化，请重试')
    return result.subarray(0,offset)
  }finally{await handle.close()}
}

async function readBookFiles(project:ProjectInfo,signal?:AbortSignal){
  const manifest=await readModpackManifest(project)
  const root=path.relative(project.path,path.join(modpackOverridesRoot(project,manifest),'config/ftbquests/quests')).split(path.sep).join('/')
  const files:BookFile[]=[],seen=new Set<string>()
  let bytes=0,entries=0
  for(const folder of ['',...bookFolders]){
    const directory=await fs.opendir(await scopedFilePath(project.path,folder?root+'/'+folder:root)).catch((error:NodeJS.ErrnoException)=>{if(missing(error))return null;throw error})
    if(!directory)continue
    for await(const entry of directory){
      signal?.throwIfAborted()
      if(++entries>maxFiles*3)throw Error('任务书目录内容过多')
      const relative=folder?folder+'/'+entry.name:entry.name
      if(!bookFile.test(relative))continue
      if(!entry.isFile()||seen.has(relative.toLowerCase()))throw Error('任务书含有不安全或同名文件：'+relative)
      if(files.length>=maxFiles)throw Error('任务书超出备份文件数量限制')
      const value=await scopedRead(project,root+'/'+relative,maxBytes-bytes)
      bytes+=value.length
      files.push({path:relative,sha256:sha(value),content:value.toString('base64')})
      seen.add(relative.toLowerCase())
    }
  }
  sorted(files)
  return {root,files,revision:revision(files)}
}

async function backupNames(project:ProjectInfo){
  const directory=await fs.opendir(await scopedFilePath(project.path,storage)).catch((error:NodeJS.ErrnoException)=>{if(missing(error))return null;throw error})
  if(!directory)return []
  const ids:string[]=[]
  let entries=0
  for await(const entry of directory){
    if(++entries>maxBackups*4)throw Error('任务书备份目录内容过多')
    if(entry.isFile()&&entry.name.endsWith('.json')&&backupId.test(entry.name.slice(0,-5)))ids.push(entry.name.slice(0,-5))
  }
  return ids
}

async function readBackup(project:ProjectInfo,id:string):Promise<BookBackup>{
  if(!backupId.test(id))throw Error('无效的任务书备份')
  const stored=await scopedRead(project,`${storage}/${id}.json`,maxStoredBytes).catch((error:NodeJS.ErrnoException)=>{if(missing(error))throw Error('未找到当前项目的任务书备份');throw error})
  const backup=JSON.parse(stored.toString('utf8')) as BookBackup
  if(backup?.id!==id||typeof backup.root!=='string'||!Number.isFinite(Date.parse(backup.createdAt))||!Array.isArray(backup.files)||backup.files.length>maxFiles)throw Error('任务书备份损坏')
  const seen=new Set<string>()
  let bytes=0
  for(const file of backup.files){
    if(!file||typeof file.path!=='string'||!bookFile.test(file.path)||seen.has(file.path.toLowerCase())||typeof file.content!=='string')throw Error('任务书备份包含无效路径')
    const content=Buffer.from(file.content,'base64')
    bytes+=content.length
    if(content.toString('base64')!==file.content||sha(content)!==file.sha256||bytes>maxBytes)throw Error('任务书备份文件校验失败')
    seen.add(file.path.toLowerCase())
  }
  if(revision(sorted(backup.files))!==backup.revision)throw Error('任务书备份整体校验失败')
  return backup
}

async function saveBackup(project:ProjectInfo,book:BookFiles,signal?:AbortSignal,reason:BackupReason='manual'){
  if((await backupNames(project)).length>=maxBackups)throw Error('任务书备份已达容量上限')
  const id=randomUUID(),createdAt=new Date().toISOString()
  const destination=await scopedFilePath(project.path,`${storage}/${id}.json`)
  const stage=await scopedFilePath(project.path,`${storage}/${id}.pending`)
  await fs.mkdir(path.dirname(destination),{recursive:true})
  let published=false
  try{
    await fs.writeFile(stage,JSON.stringify({id,createdAt,reason,...book}),{flag:'wx'})
    signal?.throwIfAborted()
    await fs.rename(stage,destination)
    published=true
    await readBackup(project,id)
    return {id,createdAt,reason,files:book.files.length,revision:book.revision}
  }catch(error){
    if(published)await fs.rm(destination,{force:true})
    throw error
  }finally{await fs.rm(stage,{force:true})}
}

export function inspectFtbBookBackups(project:ProjectInfo,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const book=await readBookFiles(project,signal)
    const backups=[]
    for(const id of await backupNames(project)){
      signal?.throwIfAborted()
      try{
        const backup=await readBackup(project,id)
        backups.push({id,createdAt:backup.createdAt,reason:backup.reason,files:backup.files.length,revision:backup.revision,compatible:backup.root===book.root})
      }catch{backups.push({id,damaged:true})}
    }
    return {revision:book.revision,root:book.root,files:book.files.map(({path,sha256})=>({path,sha256})),backups:backups.sort((a,b)=>(b.createdAt??'').localeCompare(a.createdAt??''))}
  })
}

export function backupFtbBook(project:ProjectInfo,expected:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const book=await readBookFiles(project,signal)
    if(expected!==book.revision)throw Error('任务书已在磁盘变化，请刷新')
    if(!book.files.length)throw Error('当前没有可备份的任务书文件')
    return saveBackup(project,book,signal)
  })
}

export function removeFtbBookBackup(project:ProjectInfo,id:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    if(!backupId.test(id)||!(await backupNames(project)).includes(id))throw Error('未找到当前项目的任务书备份')
    signal?.throwIfAborted()
    await fs.rm(await scopedFilePath(project.path,`${storage}/${id}.json`))
    return {id}
  })
}

export function restoreFtbBook(project:ProjectInfo,id:string,expected:string,signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const book=await readBookFiles(project,signal),backup=await readBackup(project,id)
    if(expected!==book.revision)throw Error('任务书已在磁盘变化，请刷新')
    if(backup.root!==book.root)throw Error('任务书目录已变化，无法恢复此备份')
    const result=await commitBook(project,book,backup.files,'before-restore',signal)
    return {revision:result.revision,restored:result.written,removed:result.removed,recovery:result.recovery}
  })
}

export function saveFtbBookEdits(project:ProjectInfo,expected:string,edits:FtbQueuedEdit[],signal?:AbortSignal){
  return withProjectMutation(project.path,async()=>{
    const current=await readBookFiles(project,signal)
    if(current.revision!==expected)throw Error('任务书已在磁盘变化，暂存修改未写入')
    const {book,bytes}=await readFtbChapters(project,signal)
    if(book.diagnostics.length)throw Error(book.diagnostics[0].message)
    const files=new Map(current.files.map(file=>[file.path,file]))
    const changed=new Map<string,string>(),seen=new Set<string>()
    for(const edit of edits){
      signal?.throwIfAborted()
      const original=files.get(edit.chapterId)
      if(!original||original.sha256!==edit.revision)throw Error('任务章节已在磁盘变化：'+edit.chapterId)
      const key=edit.chapterId+'/'+edit.questId
      if(seen.has(key))throw Error('同一任务只能暂存一次：'+edit.questId)
      seen.add(key)
      const initial=changed.get(edit.chapterId)??new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(original.content,'base64'))
      const result=updateFtbQuestChapterSnbt(initial,edit.questId,edit.questChanges)
      if(Buffer.byteLength(result)>64*1024)throw Error('修改后的章节超出手机编辑容量：'+edit.chapterId)
      changed.set(edit.chapterId,result)
    }
    const chapters=book.chapters.map(chapter=>{
      const replacement=changed.get(chapter.source)
      return replacement===undefined?chapter:parseFtbQuestChapterSource(chapter.source,replacement)
    })
    const diagnostics=validateFtbQuestBook({...book,chapters}).filter(value=>value.severity==='error')
    if(diagnostics.length)throw Error(diagnostics.slice(0,8).map(value=>value.message).join('；'))
    let delta=0
    const next=current.files.map(file=>{
      const replacement=changed.get(file.path)
      if(replacement===undefined)return file
      const content=Buffer.from(replacement)
      delta+=content.length-Buffer.from(file.content,'base64').length
      return {path:file.path,sha256:sha(content),content:content.toString('base64')}
    })
    if(bytes+delta>256*1024||next.reduce((sum,file)=>sum+Buffer.from(file.content,'base64').length,0)>maxBytes)throw Error('修改后的任务书超出手机容量')
    return commitBook(project,current,next,'before-save',signal)
  })
}

async function commitBook(project:ProjectInfo,book:BookFiles,next:BookFile[],reason:Exclude<BackupReason,'manual'>,signal?:AbortSignal){
  const expected=revision(next)
  if(expected===book.revision)return {revision:book.revision,written:0,removed:0,recovery:undefined}
  const before=new Map(book.files.map(file=>[file.path,file]))
  const after=new Map(next.map(file=>[file.path,file]))
  const writes=next.filter(file=>before.get(file.path)?.sha256!==file.sha256)
  const removals=book.files.filter(file=>!after.has(file.path))
  if(removals.some(file=>writes.some(value=>value.path.toLowerCase()===file.path.toLowerCase())))throw Error('任务书备份包含大小写重命名，请先在项目文件修正名称')
  const stage=await scopedFilePath(project.path,`${storage}/${randomUUID()}.pending-files`)
  await fs.mkdir(stage,{recursive:true})
  try{
    const entries=[]
    for(const [index,file] of writes.entries()){
      signal?.throwIfAborted()
      const source=path.join(stage,String(index))
      await fs.writeFile(source,Buffer.from(file.content,'base64'),{flag:'wx'})
      entries.push({source,destination:await scopedFilePath(project.path,book.root+'/'+file.path)})
    }
    for(const file of removals)entries.push({source:null,destination:await scopedFilePath(project.path,book.root+'/'+file.path)})
    const recovery=await saveBackup(project,book,signal,reason)
    const current=await readBookFiles(project,signal)
    if(current.root!==book.root||current.revision!==book.revision)throw Error('任务书已在磁盘变化，请刷新')
    return await installContentTransaction(project.path,entries,async()=>{
      const saved=await readBookFiles(project,signal)
      if(saved.root!==book.root||saved.revision!==expected)throw Error('任务书保存回读失败')
      return {revision:saved.revision,written:writes.length,removed:removals.length,recovery}
    })
  }finally{
    await fs.rm(stage,{recursive:true,force:true})
  }
}
