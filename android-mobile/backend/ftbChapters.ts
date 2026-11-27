import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {parseFtbQuestChapterSource,parseFtbQuestRewardTableSource,updateFtbQuestChapterSnbt,validateFtbQuestBook,type FtbQuestChanges} from '../../feature-plugins/ftb-quests/src/main/ftbQuestBookService'
import {buildFtbQuestSnbt,type FtbQuestInput} from '../../feature-plugins/modpack-content/src/main/modpackContentService'
import {installContentTransaction} from '../../src/main/contentInstallTransaction'
import {modpackOverridesRoot} from '../../src/main/modpackPaths'
import {readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {ftbIconDescriptor} from '../../src/shared/ftbIcon'
import type {FtbQuestBook,FtbQuestDocumentChapter,ProjectInfo} from '../../src/shared/types'
import type {FtbChapterDetail,FtbChapterDiagnostic} from '../shared/ftbChapters'

const maxFileBytes=64*1024,maxBookBytes=256*1024,maxFiles=96
const missing=(error:NodeJS.ErrnoException)=>error.code==='ENOENT'
const digest=(content:string)=>createHash('sha256').update(content).digest('hex')
const sourceFormat=(source:string)=>source.toLowerCase().endsWith('.json5')?'json5' as const:'snbt' as const
const sourceId=(value:unknown)=>typeof value==='string'||typeof value==='bigint'||typeof value==='number'?String(value).trim():''

async function readChapterFile(file:string,maximum:number) {
  const handle=await fs.open(file,'r')
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||stat.nlink>1||stat.size>maximum)throw Error('任务书文件超过手机读取容量')
    const content=Buffer.alloc(stat.size+1)
    let total=0
    while(total<content.length){
      const {bytesRead}=await handle.read(content,total,content.length-total,total)
      if(!bytesRead)break
      total+=bytesRead
    }
    if(total!==stat.size)throw Error('任务书文件已变化，请重新读取')
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(content.subarray(0,total))
  }finally{await handle.close()}
}

function itemId(value:unknown){
  if(typeof value==='string')return value
  const id=(value as {id?:unknown}|null)?.id
  return typeof id==='string'?id:undefined
}

function chapterView(chapter:FtbQuestDocumentChapter,root:string,sha256:string):FtbChapterDetail {
  return {source:chapter.source,path:`${root}/${chapter.source}`,sha256,id:sourceId(chapter.raw.id),title:chapter.title,quests:chapter.quests.map((quest,index)=>({
    id:sourceId(quest.raw.id),title:quest.titleIsFallback&&!sourceId(quest.raw.id)?`任务 ${index+1}`:quest.title,description:quest.description,x:quest.x,y:quest.y,dependencies:quest.dependencies,
    icon:ftbIconDescriptor(quest.raw.icon)?.id??ftbIconDescriptor(quest.tasks.find(task=>task.type==='item')?.raw.item)?.id,
    tasks:quest.tasks.map(task=>({id:sourceId(task.raw.id),type:task.type,title:task.title,item:itemId(task.raw.item)})),
    rewards:quest.rewards.map(reward=>({id:sourceId(reward.raw.id),type:reward.type,item:itemId(reward.raw.item),count:typeof reward.raw.count==='number'?reward.raw.count:undefined,xp:typeof reward.raw.xp==='number'?reward.raw.xp:undefined}))
  }))}
}

export async function readFtbChapters(project:ProjectInfo,signal?:AbortSignal) {
  const manifest=await readModpackManifest(project)
  const override=path.relative(project.path,modpackOverridesRoot(project,manifest)).split(path.sep).join('/')
  const prefix=override?override+'/':''
  const root=prefix+'config/ftbquests/quests'
  const diagnostics:FtbChapterDiagnostic[]=[]
  const book:FtbQuestBook={root,format:'snbt',chapters:[],rewardTables:[],diagnostics}
  const fileRevisions=new Map<string,string>(),formats=new Set<string>()
  let bytes=0,files=0,entries=0
  for(const kind of ['chapters','reward_tables'] as const){
    const directory=await fs.opendir(await scopedFilePath(project.path,root+'/'+kind)).catch((error:NodeJS.ErrnoException)=>{if(missing(error))return null;throw error})
    if(!directory)continue
    for await(const entry of directory){
      signal?.throwIfAborted()
      if(++entries>maxFiles*3)throw Error('任务书目录内容过多')
      if(!/\.(snbt|json5)$/i.test(entry.name)||entry.isDirectory())continue
      if(++files>maxFiles)throw Error('任务书文件数量超出手机读取限制')
      const source=kind+'/'+entry.name,relative=root+'/'+source
      try{
        const file=await scopedFilePath(project.path,relative)
        if(!entry.isFile())throw Error('仅可读取普通任务书文件')
        const content=await readChapterFile(file,Math.min(maxFileBytes,maxBookBytes-bytes))
        bytes+=Buffer.byteLength(content)
        formats.add(sourceFormat(source))
        fileRevisions.set(source,digest(content))
        const document=content.replace(/^\uFEFF/,'')
        if(kind==='chapters'){
          const chapter=parseFtbQuestChapterSource(source,document)
          const objects=[chapter,...chapter.quests,...chapter.quests.flatMap(quest=>[...quest.tasks,...quest.rewards])]
          const missingIds=objects.filter(object=>!sourceId(object.raw.id)).length
          if(missingIds)diagnostics.push({severity:'error',code:'missing-source-id',source,path:relative,message:`${relative} 有 ${missingIds} 个对象缺少原始 ID`})
          book.chapters.push(chapter)
        }else book.rewardTables.push(parseFtbQuestRewardTableSource(source,document))
      }catch(error){
        diagnostics.push({severity:'error',code:'parse-failed',source,path:relative,message:`${relative} 无法读取或解析：${error instanceof Error?error.message:String(error)}`})
      }
    }
  }
  book.chapters.sort((a,b)=>a.source.localeCompare(b.source))
  if(formats.has('json5'))book.format='json5'
  if(formats.size>1)book.diagnostics.push({severity:'error',code:'mixed-format',message:'任务书混用了 SNBT 和 JSON5'})
  const runtime={state:'untested',missing:manifest.mods.some(mod=>mod.fileName.toLowerCase().replace(/[^a-z0-9]/g,'').includes('ftbquests'))?[]:['ftbquests']}
  return {book,prefix,fileRevisions,runtime,bytes,diagnostics}
}

export function inspectMobileFtbChapters(project:ProjectInfo,chapterId?:string,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const {book,fileRevisions,runtime,diagnostics:sourceDiagnostics}=await readFtbChapters(project,signal)
    const sourcesById=new Map(book.chapters.map(chapter=>[chapter.id,chapter.source]))
    const diagnostics=[...sourceDiagnostics,...validateFtbQuestBook(book).map(value=>{
      const source=value.chapterId?sourcesById.get(value.chapterId):undefined
      return source?{...value,source,path:`${book.root}/${source}`}:value
    })]
    if(chapterId){
      const exact=chapterId.startsWith('chapters/')
      const matches=book.chapters.filter(value=>exact?value.source===chapterId:value.source.toLowerCase().replace(/\.(snbt|json5)$/,'')===`chapters/${chapterId}`)
      if(matches.length!==1){
        if(matches.length)throw Error('存在同名任务章节，请从列表选择文件')
        throw Error(sourceDiagnostics.find(value=>value.source===chapterId)?.message??'当前项目未找到可读取的任务章节')
      }
      const [chapter]=matches
      return {root:book.root,format:sourceFormat(chapter.source),chapter:chapterView(chapter,book.root,fileRevisions.get(chapter.source)!),diagnostics:diagnostics.filter(value=>'source' in value&&value.source===chapter.source).slice(0,32),runtime}
    }
    return {root:book.root,format:book.format,chapters:book.chapters.map(chapter=>({source:chapter.source,path:`${book.root}/${chapter.source}`,id:sourceId(chapter.raw.id),title:chapter.title,quests:chapter.quests.length,sha256:fileRevisions.get(chapter.source)})),diagnostics:diagnostics.slice(0,32),runtime}
  })
}

export function updateMobileFtbChapter(project:ProjectInfo,source:string,revision:string,questId:string,changes:FtbQuestChanges,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    signal?.throwIfAborted()
    if(!source.startsWith('chapters/')||sourceFormat(source)!=='snbt')throw Error('请从列表选择现有 SNBT 章节')
    const {book,fileRevisions,runtime,bytes}=await readFtbChapters(project,signal)
    if(book.diagnostics.length)throw Error(book.diagnostics[0].message)
    if(fileRevisions.get(source)!==revision)throw Error('章节已在磁盘变化，请重新打开')
    const target=await scopedFilePath(project.path,`${book.root}/${source}`)
    const original=await readChapterFile(target,maxFileBytes)
    if(digest(original)!==revision)throw Error('章节已在磁盘变化，请重新打开')
    const content=updateFtbQuestChapterSnbt(original.replace(/^\uFEFF/,''),questId,changes)
    const size=Buffer.byteLength(content)
    if(size>maxFileBytes||bytes-Buffer.byteLength(original)+size>maxBookBytes)throw Error('任务书超出手机编辑容量')
    const candidate=parseFtbQuestChapterSource(source,content)
    const diagnostics=validateFtbQuestBook({...book,chapters:book.chapters.map(chapter=>chapter.source===source?candidate:chapter)})
    const errors=diagnostics.filter(value=>value.severity==='error')
    if(errors.length)throw Error(errors.slice(0,8).map(value=>value.message).join('；'))
    const stage=await scopedFilePath(project.path,`.modmind/ftb-chapter-${randomUUID()}.pending`)
    await fs.mkdir(path.dirname(stage),{recursive:true})
    const sha256=digest(content)
    try{
      await fs.writeFile(stage,content,{flag:'wx'})
      signal?.throwIfAborted()
      if(digest(await readChapterFile(await scopedFilePath(project.path,`${book.root}/${source}`),maxFileBytes))!==revision)throw Error('章节已在磁盘变化，请重新打开')
      return await installContentTransaction(project.path,[{source:stage,destination:target}],async()=>{
        signal?.throwIfAborted()
        const saved=await readChapterFile(target,maxFileBytes)
        if(digest(saved)!==sha256)throw Error('任务章节保存回读不符')
        return {chapter:chapterView(parseFtbQuestChapterSource(source,saved),book.root,sha256),diagnostics:diagnostics.slice(0,32),runtime}
      })
    }finally{await fs.rm(stage,{force:true})}
  })
}

export function generateMobileFtbChapter(project:ProjectInfo,input:FtbQuestInput,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    signal?.throwIfAborted()
    if(project.minecraftVersion!=='1.21.1')throw Error('手机目前生成 Minecraft 1.21.1 的 FTB Quests SNBT 章节')
    const {book,prefix,fileRevisions,runtime,bytes}=await readFtbChapters(project,signal)
    if(book.diagnostics.length||book.format!=='snbt')throw Error(book.diagnostics[0]?.message??'请先在 SNBT 任务书中生成章节')
    const {relativePath,content}=buildFtbQuestSnbt(project,input,prefix,'1.21.1')
    const size=Buffer.byteLength(content)
    if(fileRevisions.size>=maxFiles||size>maxFileBytes||bytes+size>maxBookBytes)throw Error('任务书超出手机编辑容量')
    const source=relativePath.slice(book.root.length+1)
    if([...fileRevisions.keys()].some(file=>file.toLowerCase()===source.toLowerCase()))throw Error('同名章节已存在，请使用新的章节标识')
    const chapter=parseFtbQuestChapterSource(source,content)
    const diagnostics=validateFtbQuestBook({...book,chapters:[...book.chapters,chapter]})
    const errors=diagnostics.filter(value=>value.severity==='error')
    if(errors.length)throw Error(errors.slice(0,8).map(value=>value.message).join('；'))

    const target=await scopedFilePath(project.path,relativePath)
    const stage=await scopedFilePath(project.path,`.modmind/ftb-chapter-${randomUUID()}.pending`)
    await fs.mkdir(path.dirname(stage),{recursive:true})
    await fs.mkdir(path.dirname(target),{recursive:true})
    const sha256=digest(content)
    let installed=false
    try{
      await fs.writeFile(stage,content,{flag:'wx'})
      if(digest(await readChapterFile(stage,maxFileBytes))!==sha256)throw Error('任务章节暂存回读不符')
      signal?.throwIfAborted()
      if(await fs.lstat(target).catch((error:NodeJS.ErrnoException)=>{if(missing(error))return null;throw error}))throw Error('同名章节已存在，请使用新的章节标识')
      await fs.rename(stage,target)
      installed=true
      const saved=await readChapterFile(await scopedFilePath(project.path,relativePath),maxFileBytes)
      if(digest(saved)!==sha256)throw Error('任务章节保存回读不符')
      return {chapter:chapterView(parseFtbQuestChapterSource(source,saved),book.root,sha256),diagnostics:diagnostics.slice(0,32),runtime}
    }catch(error){
      if(installed&&await readChapterFile(target,maxFileBytes).then(value=>digest(value)===sha256,()=>false))await fs.rm(target,{force:true})
      throw error
    }finally{await fs.rm(stage,{force:true})}
  })
}
