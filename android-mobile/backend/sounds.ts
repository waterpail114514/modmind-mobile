import {promises as fs} from 'node:fs'
import path from 'node:path'
import {Worker} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import {crc32} from 'node:zlib'
import {strictArchiveFingerprintInfo,strictArchiveRead} from '../../src/main/archiveInspection'
import {SoundLibraryService} from '../../feature-plugins/sound-studio/src/main/soundLibraryService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import {hasLegacyMusic,parseStudioDraft} from '../../src/shared/soundStudio'
import {draftToMidi} from '../../src/shared/soundStudioMidi'
import type {SoundEventSave} from '../../src/shared/soundLibrary'
import {modpackContentProjectPath} from '../../feature-plugins/modpack-content/src/main/modpackContentInventoryService'
import {suggestedResourcePackFormat,resourcePackMetadata} from '../../src/shared/resourcePack'
import {assertManagedPath} from './filePolicy'
import type {MobileWorkspace} from './workspace'

const registration='audio/sources.json'
type Folder={path:string;minecraft:boolean}
type Input={operation:string;query?:string;offset?:number;sourceType?:string;kind?:string;refresh?:boolean;path:string;game?:boolean;revision:string|null;
  soundId:string;artifactId:string;event:SoundEventSave;draft:string;format:'ogg'|'wav';reverse?:boolean}
async function mixWorker(runtime:string,payload:object,signal?:AbortSignal):Promise<Uint8Array> {
  signal?.throwIfAborted()
  const worker=new Worker(path.join(runtime,'sound-worker.mjs'),{workerData:payload,resourceLimits:{maxOldGenerationSizeMb:80}})
  try {
    return await new Promise<Uint8Array>((resolve,reject)=>{
      const finish=(err?:Error,data?:Uint8Array)=>{clearTimeout(timeout);signal?.removeEventListener('abort',cancel);if(err)reject(err);else resolve(data!)}
      const cancel=()=>finish(Error('声音处理已取消')), timeout=setTimeout(()=>finish(Error('声音处理超时，请缩短素材')),25000)
      signal?.addEventListener('abort',cancel,{once:true})
      worker.once('error',err=>finish(err))
      worker.once('exit',()=>finish(Error('音频工作线程已退出')))
      worker.once('message',value=>value.bytes instanceof Uint8Array?finish(undefined,value.bytes):finish(Error(value.error||'声音处理失败')))
    })
  } finally {await worker.terminate()}
}
export class MobileSounds {
  private cache=new Map<string,SoundLibraryService>()
  constructor(private workspace:MobileWorkspace){}
  async importFolder(id:string,name:string,bytes:Buffer,signal?:AbortSignal){
    if(!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(name)||/[. ]$/.test(name))throw Error('所选声音文件夹名称不适用')
    const project=await this.workspace.project(id),directory='audio/imports/'+name
    const temp=await fs.mkdtemp(path.join(this.workspace.options.root,'sound-import-')),archive=path.join(temp,'selection.zip'),tree=path.join(temp,'tree')
    try{
      await fs.writeFile(archive,bytes)
      const rows=await strictArchiveFingerprintInfo(archive,128,signal)
      if(!rows.length)throw Error('所选目录没有 WAV、OGG、MP3、FLAC 或 M4A')
      if(rows.some(r=>r.size===0||r.size>3*1024*1024)||rows.reduce((n,r)=>n+r.size,0)>16*1024*1024)throw Error('声音目录超过容量或包含空文件')
      await fs.mkdir(tree)
      for(const row of rows){
        const file=await scopedFilePath(tree,assertManagedPath(row.path)),ext=path.extname(row.path).toLowerCase()
        const data=await strictArchiveRead(archive,row.path,3*1024*1024,128,signal)
        if(data.length!==row.size||crc32(data)!==row.crc32)throw Error('声音文件校验失败：'+row.path)
        const head=data.toString('ascii',0,4)
        const supported=ext==='.wav'&&head==='RIFF'&&data.toString('ascii',8,12)==='WAVE'
          ||ext==='.ogg'&&head==='OggS'||ext==='.flac'&&head==='fLaC'
          ||ext==='.mp3'&&(head.startsWith('ID3')||data[0]===0xff&&(data[1]&0xe0)===0xe0)
          ||ext==='.m4a'&&data.toString('ascii',4,8)==='ftyp'
        if(!supported)throw Error('声音格式或文件头无效：'+row.path)
        await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,data,{flag:'wx'})
      }
      await withProjectMutation(project.path,async()=>{
        signal?.throwIfAborted()
        const target=await scopedFilePath(project.path,directory)
        if(await fs.lstat(target).then(()=>true,e=>{if(e.code!=='ENOENT')throw e;return false}))throw Error('同名声音目录已存在，请先更名')
        await fs.mkdir(path.dirname(target),{recursive:true});await fs.rename(tree,target)
      })
      this.cache.delete(id)
      return {directory,files:rows.length}
    }finally{await fs.rm(temp,{recursive:true,force:true})}
  }
  private async folders(id:string) {
    const doc=await this.workspace.read(id,registration,undefined,true)
    const folders:Folder[]=doc.exists?JSON.parse(doc.content):[]
    if(!Array.isArray(folders)||folders.length>12||folders.some(f=>typeof f?.path!=='string'||typeof f.minecraft!=='boolean'))throw Error('项目声音来源格式无效')
    return {folders,revision:doc.revision}
  }
  private async service(id:string){
    const project=await this.workspace.project(id)
    const old=this.cache.get(id)
    if(old)return old
    const format=suggestedResourcePackFormat(project.minecraftVersion)
    const mobilePack=project.kind==='modpack' && format ? {
      root:modpackContentProjectPath(project,'resourcepacks/modmind-audio'),
      metadata:JSON.stringify(resourcePackMetadata(project.minecraftVersion,format,'ModMind 声音事件'),null,2),
      installed:[path.posix.dirname(modpackContentProjectPath(project,'resourcepacks/modmind-audio'))]
    } : undefined
    const service=new SoundLibraryService(project,await scopedFilePath(project.path,'audio/game'),path.join(this.workspace.options.root,'sound-cache',id),async()=>{
      const {folders}=await this.folders(id),valid:Folder[]=[]
      for(const row of [{path:'audio/imports',minecraft:false},...folders]){
        const file=await scopedFilePath(project.path,assertManagedPath(row.path))
        if((await fs.stat(file).catch(e=>{if(e.code!=='ENOENT')throw e}))?.isDirectory())valid.push({path:file,minecraft:row.minecraft})
      }
      return {folders:valid}
    },mobilePack)
    if(this.cache.size>=3)this.cache.delete(this.cache.keys().next().value!)
    this.cache.set(id,service)
    return service
  }
  async perform(id:string,input:Input,signal?:AbortSignal){
    const service=await this.service(id),project=await this.workspace.project(id)
    if(input.operation==='sound_legacy_midi'){
      const doc=await this.workspace.read(id,'music/studio.json',undefined,true)
      if(!doc.exists||doc.revision!==input.revision)throw Error('乐谱已变化，请重开后再导出')
      const draft=parseStudioDraft(doc.content)
      if(!hasLegacyMusic(draft))throw Error('此草稿没有旧版音轨或鼓点')
      return this.saveArtifact(id,project.path,'legacy-music.mid',draftToMidi(draft),signal)
    }
    if(input.operation==='sound_sources')return this.folders(id)
    if(input.operation==='sound_import_directory'){
      const directory='audio/imports'
      await fs.mkdir(await scopedFilePath(project.path,directory),{recursive:true})
      return {directory}
    }
    if(input.operation==='sound_folder'){
      const source=assertManagedPath(input.path),root=await scopedFilePath(project.path,source)
      if(!(await fs.stat(root)).isDirectory())throw Error('请选择项目内的目录')
      if(input.game&&!(await fs.stat(await scopedFilePath(root,'assets')).catch(()=>null))?.isDirectory())throw Error('游戏来源需要 assets 目录')
      const current=await this.folders(id)
      if(input.revision!==current.revision)throw Error('来源列表已变化，请重读')
      const folders=current.folders.filter(f=>f.path!==source)
      if(folders.length>=12)throw Error('最多关联 12 个目录')
      folders.push({path:source,minecraft:input.game===true})
      await this.workspace.save(id,{path:registration,revision:current.revision,content:JSON.stringify(folders)})
      this.cache.delete(id);return this.folders(id)
    }
    if(input.operation==='sound_catalog'){
      const catalog=await service.list(input.refresh),query=(input.query??'').toLowerCase(),offset=input.offset??0
      const matches=(text:string)=>text.toLowerCase().includes(query)
      const rows=catalog.items.filter(row=>(!input.sourceType||row.source===input.sourceType)&&(!input.kind||row.kind===input.kind)&&matches([row.name,row.path,row.eventId,row.sourceLabel].join(' ')))
      const events=catalog.events.filter(row=>(!input.sourceType||row.source===input.sourceType)&&matches(row.namespace+':'+row.id+' '+row.subtitle))
      return {items:rows.slice(offset,offset+40),events:events.slice(offset,offset+40),sources:catalog.sources,warnings:catalog.warnings.slice(0,8),total:rows.length,eventTotal:events.length,nextOffset:offset+40<Math.max(events.length,rows.length)?offset+40:null}
    }
    if(input.operation==='sound_audio')return service.readAudio(input.soundId)
    if(input.operation==='sound_result'){
      const {artifact,file}=await this.workspace.artifactFile(input.artifactId,id)
      if(!/^sound\.(ogg|wav)$/.test(artifact.name)||artifact.size>3*1024*1024)throw Error('请选择当前工程生成的声音产物')
      const bytes=await fs.readFile(file)
      if(createHash('sha256').update(bytes).digest('hex')!==artifact.sha256)throw Error('声音产物已变化，请重新生成')
      return {name:artifact.name,dataUrl:'data:audio/'+path.extname(file).slice(1)+';base64,'+bytes.toString('base64')}
    }
    if(input.operation==='sound_event_save')return withProjectMutation(project.path,async()=>{
      if(!['fabric','quilt','forge','neoforge'].includes(project.loader)||project.kind==='modpack'&&!suggestedResourcePackFormat(project.minecraftVersion))throw Error('此项目类型或版本暂未配置 Java 版声音事件目标')
      await service.saveEvent(input.event)
      return {saved:true}
    })
    if(input.operation==='sound_event_undo')return withProjectMutation(project.path,async()=>{await service.undo();return {restored:true}})
    if(input.operation!=='sound_render')throw Error('未知声音操作')
    const draft=parseStudioDraft(input.draft)
    if(draft.mode!=='effect' || draft.effect.layers.length>4)throw Error('请使用最多四个素材层的音效工程')
    const inputs=[]
    for(const layer of draft.effect.layers){
      signal?.throwIfAborted()
      const audio=await service.readAudio(layer.sourceId)
      if(!/\.wav$/i.test(audio.name))throw Error('混音素材当前支持 PCM WAV')
      inputs.push({...layer,bytes:Buffer.from(audio.dataUrl.split(',')[1],'base64')})
    }
    if(input.soundId){
      const audio=await service.readAudio(input.soundId)
      inputs.push({offset:0,rate:1,gain:1,bytes:Buffer.from(audio.dataUrl.split(',')[1],'base64')})
    }
    const bytes=await mixWorker(this.workspace.options.runtime,{settings:input.soundId?null:draft.effect.settings,inputs,gain:draft.gain,format:input.format,reverse:input.reverse===true},signal)
    return this.saveArtifact(id,project.path,'sound.'+input.format,bytes,signal)
  }
  private async saveArtifact(id:string,root:string,name:string,bytes:Uint8Array,signal?:AbortSignal){
    const exports=await scopedFilePath(root,'exports')
    await fs.mkdir(exports,{recursive:true})
    const folder=await fs.mkdtemp(path.join(exports,'audio-')),file=path.join(folder,name)
    try{
      signal?.throwIfAborted()
      await fs.writeFile(file,bytes)
      return await this.workspace.artifact(id,file,true)
    }finally{await fs.rm(file,{force:true});await fs.rmdir(folder)}
  }
}
