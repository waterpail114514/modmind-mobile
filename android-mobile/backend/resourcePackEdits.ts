import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {inspectResourcePack} from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import {resizeModelCuboid,type CuboidDimensions} from '../../src/shared/modelCuboid'
import type {ResourcePackInfo} from '../../src/shared/resourcePack'
import type {ProjectInfo} from '../../src/shared/types'
import {assertManagedPath} from './filePolicy'
import {resourcePackLimits,resourcePackSummary,verifyResourcePackImage} from './resourcePacks'
import {resourceAsset,rewriteResourceReference} from './resourcePackReferences'

const MiB=1024*1024
const maximumAsset=16*MiB,maximumText=256*1024,maximumJournal=40*MiB
const editable=/\.(json|mcmeta|txt|md|lang|properties|fsh|vsh|glsl|bbmodel)$/i
const supported=/\.(png|ogg|ttf|otf|bin|json|mcmeta|txt|md|lang|properties|fsh|vsh|glsl|bbmodel)$/i
const journalName=/^[a-f0-9-]{36}$/
const hashPattern=/^[a-f0-9]{64}$/
const digest=(value:Buffer|null)=>value===null?null:createHash('sha256').update(value).digest('hex')
type Change={path:string;before:Buffer|null;after:Buffer|null}
type Journal={id:string;packId:string;operation:'save'|'move'|'remove'|'asset'|'processed_image'|'model_resize'|'undo';path:string;to?:string;at:string;reverts?:string;bytes:number;entries:{path:string;before:string|null;after:string|null}[]}
type PackEdit =
  | {operation:'save';packId:string;path:string;baseline:string|null;content:string}
  | {operation:'move';packId:string;path:string;baseline:string;to:string}
  | {operation:'remove';packId:string;path:string;baseline:string}
  | {operation:'asset';packId:string;path:string;source:string}
  | {operation:'processed_image';packId:string;path:string;source:string;sourceSha256:string;bytes:Buffer;replace?:boolean;sizeChanged?:boolean}
  | {operation:'model_resize';packId:string;path:string;baseline:string;dimensions:CuboidDimensions}

function resourcePath(value:string) {
  if(value.length>400||/[\\:*?"<>|\x00-\x1f]/.test(value)||value.split('/').some(part=>/[. ]$/.test(part)||/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw Error('资源路径无效')
  assertManagedPath(value)
  if (value==='pack.mcmeta'||value==='pack.png'||/^(?:LICENSE|COPYING|NOTICE)(?:\.(?:txt|md))?$|^(?:readme|credits)\.(?:txt|md)$/i.test(value)) return value
  if(!/^(?:[a-z0-9_.-]+\/)?assets\/[a-z0-9_.-]+\/[a-z0-9_.\/-]+$/.test(value)||!supported.test(value)) throw Error('请选择 assets/ 命名空间下受支持的资源文件')
  return value
}

async function readBytes(file:string) {
  const stat=await fs.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error})
  if(!stat)return null
  if(!stat.isFile()||stat.nlink>1||stat.size>maximumAsset)throw Error('资源文件无效或超过 16 MiB')
  return fs.readFile(file)
}

async function journalLocation(project:ProjectInfo,create=true) {
  const root=await scopedFilePath(project.path,'.modmind/resource-pack-edits')
  if(create)await fs.mkdir(root,{recursive:true})
  return root
}

async function journalAt(directory:string,project:ProjectInfo,id:string):Promise<Journal|null> {
  const raw=await fs.readFile(await scopedFilePath(project.path,path.relative(project.path,path.join(directory,'journal.json')).split(path.sep).join('/')),'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error})
  if(raw===null)return null
  if(raw.length>128*1024)throw Error('资源包历史记录超出限制')
  const record=JSON.parse(raw) as Journal
  if(record.id!==id||!journalName.test(id)||typeof record.packId!=='string'||!Number.isSafeInteger(record.bytes)||record.bytes<0||record.bytes>maximumJournal||!Array.isArray(record.entries)||!record.entries.length||record.entries.length>128)throw Error('资源包历史记录无效')
  for(const item of record.entries)if(typeof item.path!=='string'||[item.before,item.after].some(value=>value!==null&&(typeof value!=='string'||!hashPattern.test(value))))throw Error('资源包历史记录无效')
  return record
}

async function journalBytes(directory:string,index:number,side:'before'|'after',hash:string|null) {
  if(hash===null)return null
  const bytes=await readBytes(await scopedFilePath(directory,`${side}-${index}`))
  if(digest(bytes)!==hash)throw Error('资源包历史文件哈希不匹配')
  return bytes
}

async function applyJournal(project:ProjectInfo,pack:ResourcePackInfo,record:Journal,directory:string,side:'before'|'after') {
  const targets=await Promise.all(record.entries.map(entry=>scopedFilePath(project.path,pack.path+'/'+resourcePath(entry.path))))
  const hashes=[]
  for(const [index,entry] of record.entries.entries()){
    const hash=digest(await readBytes(targets[index]))
    if(hash!==entry.before&&hash!==entry.after)throw Error(`资源已被其他操作修改，历史已保留：${entry.path}`)
    hashes.push(hash)
  }
  for(const [index,entry] of record.entries.entries()){
    const target=targets[index]
    if(hashes[index]===entry[side])continue
    const bytes=await journalBytes(directory,index,side,entry[side])
    if(bytes===null)await fs.rm(target,{force:true})
    else {
      const temporary=path.join(directory,`apply-${index}`)
      await fs.mkdir(path.dirname(target),{recursive:true})
      await fs.writeFile(temporary,bytes)
      await fs.rename(temporary,target)
    }
    if(digest(await readBytes(target))!==entry[side])throw Error(`资源回读校验失败：${entry.path}`)
  }
}

async function recover(project:ProjectInfo,root:string) {
  for(const entry of await fs.readdir(root,{withFileTypes:true})){
    if(!entry.isDirectory()||!entry.name.endsWith('.pending'))continue
    const id=entry.name.slice(0,-'.pending'.length)
    if(!journalName.test(id))continue
    const directory=path.join(root,entry.name)
    const record=await journalAt(directory,project,id)
    if(record){
      const pack=await inspectResourcePack(project,record.packId,resourcePackLimits)
      if(pack.readOnly)throw Error('资源包历史需要可编辑目录')
      await applyJournal(project,pack,record,directory,'before')
    }
    await fs.rm(directory,{recursive:true,force:true})
  }
}

async function history(project:ProjectInfo,root:string) {
  const records:Journal[]=[]
  const entries=await fs.readdir(root,{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error})
  for(const entry of entries)if(entry.isDirectory()&&journalName.test(entry.name)){
    const record=await journalAt(path.join(root,entry.name),project,entry.name)
    if(record)records.push(record)
  }
  return records.sort((a,b)=>b.at.localeCompare(a.at)||b.id.localeCompare(a.id))
}

async function commit(project:ProjectInfo,pack:ResourcePackInfo,root:string,change:Omit<Journal,'id'|'packId'|'at'|'entries'|'bytes'>,changes:Change[],signal?:AbortSignal) {
  signal?.throwIfAborted()
  const bytes=changes.reduce((sum,item)=>sum+(item.before?.length??0)+(item.after?.length??0),0)
  if(!changes.length||changes.length>128||bytes>maximumJournal)throw Error('本次变更或引用过多，请分批处理')
  const files=pack.files.length+changes.reduce((sum,item)=>sum+Number(item.after!==null)-Number(item.before!==null),0)
  const updatedBytes=pack.files.reduce((sum,item)=>sum+item.size,0)+changes.reduce((sum,item)=>sum+(item.after?.length??0)-(item.before?.length??0),0)
  if(files>resourcePackLimits.maxFiles||updatedBytes>resourcePackLimits.maxBytes||changes.some(item=>(item.after?.length??0)>maximumAsset))throw Error('修改后的资源包超过文件大小或数量限制')
  const space=await fs.statfs(root)
  if(space.bavail*space.bsize<bytes+maximumAsset+128*MiB)throw Error('可用空间不足以保存资源历史')
  const id=randomUUID()
  const record:Journal={...change,id,packId:pack.id,at:new Date().toISOString(),bytes,entries:changes.map(item=>({path:item.path,before:digest(item.before),after:digest(item.after)}))}
  const directory=path.join(root,id+'.pending')
  await fs.mkdir(directory)
  let applying=false
  try{
    for(const [index,item] of changes.entries()){
      signal?.throwIfAborted()
      if(item.before!==null)await fs.writeFile(path.join(directory,'before-'+index),item.before)
      if(item.after!==null)await fs.writeFile(path.join(directory,'after-'+index),item.after)
      if(digest(await readBytes(await scopedFilePath(project.path,pack.path+'/'+item.path)))!==record.entries[index].before)throw Error(`资源文件已变化，请重新读取：${item.path}`)
    }
    await fs.writeFile(path.join(directory,'journal.tmp'),JSON.stringify(record))
    await fs.rename(path.join(directory,'journal.tmp'),path.join(directory,'journal.json'))
    signal?.throwIfAborted()
    applying=true
    await applyJournal(project,pack,record,directory,'after')
    await fs.rename(directory,path.join(root,id))
  }catch(error){
    if(applying)await applyJournal(project,pack,record,directory,'before')
    await fs.rm(directory,{recursive:true,force:true})
    throw error
  }
  const records=await history(project,root).catch(()=>[])
  let retained=0
  for(const [index,item] of records.entries()){
    retained+=item.bytes
    if(index>=8||retained>64*MiB)await fs.rm(path.join(root,item.id),{recursive:true,force:true}).catch(()=>{})
  }
  return {historyId:record.id}
}

function verifyAsset(bytes:Buffer,file:string) {
  if(file.endsWith('.png'))verifyResourcePackImage(bytes)
  else if(file.endsWith('.ogg')&&bytes.subarray(0,4).toString()!=='OggS')throw Error('音频不是 OGG 容器')
}

export function editMobileResourcePack(project:ProjectInfo,input:PackEdit,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    signal?.throwIfAborted()
    const root=await journalLocation(project)
    await recover(project,root)
    const pack=await inspectResourcePack(project,input.packId,resourcePackLimits)
    if(pack.readOnly)throw Error('请先把 ZIP 导入为可编辑资源包')
    const file=resourcePath(input.path)
    const target=await scopedFilePath(project.path,pack.path+'/'+file)
    const before=await readBytes(target)
    const baseline=input.operation==='asset'?null:input.operation==='processed_image'?(input.replace?input.sourceSha256:null):input.baseline
    if(digest(before)!==baseline)throw Error(baseline===null?'目标位置已有同名资源':'资源文件已变化，请重新读取')
    if(before===null&&pack.files.some(item=>item.path.toLowerCase()===file.toLowerCase()))throw Error('目标位置已有同名资源')
    const changes:Change[]=[]
    let references=0
    let to:string|undefined
    if(input.operation==='save'||input.operation==='model_resize'){
      if(input.operation==='model_resize'&&(!before||before.length>maximumText||resourceAsset(file)?.kind!=='models'||!file.endsWith('.json'))){
        throw Error('请选择不超过 256 KiB 的 Java 方块或物品模型 JSON')
      }
      const content=input.operation==='save'?input.content:resizeModelCuboid(before!.toString('utf8'),input.dimensions,[-16,32])+'\n'
      const bytes=Buffer.from(content)
      if(!editable.test(file)||bytes.length>maximumText)throw Error('此入口仅保存不超过 256 KiB 的资源文本')
      changes.push({path:file,before,after:bytes})
    }else if(input.operation==='asset'||input.operation==='processed_image'){
      if(input.operation==='processed_image'){
        if(!file.endsWith('.png')) throw Error('处理结果须保存为 PNG 文件')
        const source=resourcePath(input.source)
        if(input.replace){
          if(file!==source)throw Error('只能替换预览对应的原图')
          if(input.sizeChanged&&pack.files.some(item=>item.path.toLowerCase()===(file+'.mcmeta').toLowerCase()))throw Error('图片附有 .mcmeta，尺寸变化时请另存 PNG')
        }else if(digest(await readBytes(await scopedFilePath(project.path,pack.path+'/'+source)))!==input.sourceSha256){
          throw Error('原图已变化，请重新处理')
        }
      }
      const bytes=input.operation==='asset'?await readBytes(input.source):input.bytes
      if(!bytes?.length)throw Error('素材文件为空或已失效')
      verifyAsset(bytes,file)
      changes.push({path:file,before,after:bytes})
    }else{
      if(!before||file==='pack.mcmeta')throw Error('不能移除或重命名资源包描述')
      changes.push({path:file,before,after:null})
    }
    if(input.operation==='move'){
      to=resourcePath(input.to)
      if(path.extname(to)!==path.extname(file)||to.toLowerCase()===file.toLowerCase())throw Error('请选择同一文件类型的新路径')
      if(pack.files.some(item=>item.path.toLowerCase()===to!.toLowerCase()))throw Error('目标位置已有同名资源')
      changes.push({path:to,before:null,after:before})
      const source=resourceAsset(file),destination=resourceAsset(to)
      if(source&&(!destination||source.kind!==destination.kind||source.layer!==destination.layer))throw Error('请在同一种资源目录和覆盖层内移动')
      if(source&&destination){
        const matching=pack.files.filter(item=>item.path!==file&&resourceAsset(item.path)?.id===source.id&&resourceAsset(item.path)?.kind===source.kind)
        if(matching.length)throw Error('其他覆盖层包含同一标识，请先协调重复资源再重命名')
        for(const item of pack.files){
          signal?.throwIfAborted()
          if(item.path===file||!item.path.endsWith('.json')||item.size>maximumText||source.layer&&!item.path.startsWith(source.layer+'/'))continue
          const value=await readBytes(await scopedFilePath(project.path,pack.path+'/'+item.path))
          if(!value)continue
          let document:unknown
          try{document=JSON.parse(value.toString('utf8'))}catch{continue}
          const count=rewriteResourceReference(item.path,document,source,destination)
          if(count){
            if(changes.length>=124)throw Error('引用超过单次重命名上限，请分批处理')
            changes.push({path:item.path,before:value,after:Buffer.from(JSON.stringify(document,null,2)+'\n')})
            references+=count
          }
        }
        const sidecar=source.kind==='textures'?await readBytes(await scopedFilePath(project.path,pack.path+'/'+file+'.mcmeta')):null
        if(sidecar){
          if(pack.files.some(item=>item.path.toLowerCase()===(to+'.mcmeta').toLowerCase()))throw Error('新纹理位置已有动画描述')
          changes.push({path:file+'.mcmeta',before:sidecar,after:null},{path:to+'.mcmeta',before:null,after:sidecar})
        }
      }
    }
    const result=await commit(project,pack,root,{operation:input.operation,path:file,to},changes,signal)
    return {...result,path:to??file,references,pack:resourcePackSummary(await inspectResourcePack(project,pack.id,resourcePackLimits))}
  })
}

export function mobileResourcePackHistory(project:ProjectInfo,packId:string) {
  return withProjectMutation(project.path,async()=>{
    const root=await journalLocation(project,false)
    const records=await history(project,root)
    const undone=new Set(records.flatMap(item=>item.reverts?[item.reverts]:[]))
    return {entries:records.filter(item=>item.packId===packId&&item.operation!=='undo'&&!undone.has(item.id)).map(({id,operation,path,to,at})=>({id,operation,path,to,at}))}
  })
}

export function recoverMobileResourcePackEdits(project:ProjectInfo) {
  return withProjectMutation(project.path,async()=>{
    const root=await journalLocation(project,false)
    if(await fs.lstat(root).then(stat=>stat.isDirectory()).catch(error=>{if(error.code==='ENOENT')return false;throw error}))await recover(project,root)
  })
}

export function undoMobileResourcePack(project:ProjectInfo,packId:string,historyId:string,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const root=await journalLocation(project)
    await recover(project,root)
    const current=(await mobileResourcePackHistory(project,packId)).entries[0]
    if(current?.id!==historyId)throw Error('历史记录已变化，请重新打开')
    const pack=await inspectResourcePack(project,packId,resourcePackLimits)
    if(pack.readOnly)throw Error('请先把 ZIP 导入为可编辑资源包')
    const directory=path.join(root,historyId)
    const record=await journalAt(directory,project,historyId)
    if(!record)throw Error('未找到资源历史')
    const changes:Change[]=[]
    for(const [index,item] of record.entries.entries()){
      signal?.throwIfAborted()
      changes.push({path:item.path,before:await journalBytes(directory,index,'after',item.after),after:await journalBytes(directory,index,'before',item.before)})
    }
    await commit(project,pack,root,{operation:'undo',path:record.path,reverts:record.id},changes,signal)
    return {restored:changes.length,path:record.path,pack:resourcePackSummary(await inspectResourcePack(project,packId,resourcePackLimits))}
  })
}
