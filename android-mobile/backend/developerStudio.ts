import {promises as fs} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {compileFunction,Script} from 'node:vm'
import Ajv,{type ValidateFunction} from 'ajv'
import {DeveloperService} from '../../src/main/developer/service'
import {isFeaturePluginFile,validateFeaturePluginFiles} from '../../src/main/featurePluginPackage'
import {strictArchiveFingerprintInfo} from '../../src/main/archiveInspection'
import {createStoredZip} from '../../src/main/bedrockAddon'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import type {DeveloperState} from '../../src/shared/developerWorkbench'
import type {MobileWorkspace} from './workspace'
import {assertManagedPath} from './filePolicy'

const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
export const developerKeyPattern='^[a-z][a-z0-9-]{0,79}$'
type Input={operation:string;extension:string;kind:'feature'|'studio';name:string;path:string;content:string;revision:string|null;source:string;mode:string;previous:string|null}&import('./extensionDebug').DebugInput
const budget=6*1024*1024
let manifestCheck:ValidateFunction|undefined
function summary(state:DeveloperState){
  const p=state.project
  return {extension:path.basename(p.root),name:p.name,id:p.id,kind:p.kind,sourceMode:p.sourceMode??'source',files:state.files}
}
export async function developerOperation(workspace:MobileWorkspace,id:string,input:Input,signal?:AbortSignal,surface:'workbench'|'inspiration'='workbench'){
  const host=await workspace.project(id),root=await scopedFilePath(workspace.options.root,'developer/'+host.id)
  const sources=path.join(root,'sources'),service=new DeveloperService(path.join(workspace.options.runtime,'developer-kit'),root)
  if(input.operation==='developer_list'){
    const recent=await service.recent()
    const existing=new Set(await fs.readdir(sources).catch(e=>{if(e.code!=='ENOENT')throw e;return [] as string[]}))
    return {projects:recent.filter(p=>path.dirname(p.root)===sources&&existing.has(path.basename(p.root))).map(p=>({extension:path.basename(p.root),name:p.name,kind:p.kind}))}
  }
  return withProjectMutation(root,async()=>{
    if(input.operation==='developer_create'||input.operation==='developer_import'){
      await fs.mkdir(sources,{recursive:true})
      if((await fs.readdir(sources)).length>=20)throw Error('每个工作台最多保存 20 个扩展开发工程')
      if(input.operation==='developer_import'){
        const file=await scopedFilePath(host.path,assertManagedPath(input.source))
        const stat=await fs.lstat(file)
        if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024||!(/\.mm(?:feature|studio)$/i).test(file))throw Error('请选择项目中 4 MiB 以内的扩展包')
        const entries=await strictArchiveFingerprintInfo(file,256,signal)
        if(entries.reduce((bytes,e)=>bytes+e.size,0)>budget)throw Error('扩展资源超过 6 MiB')
        const bytes=await fs.readFile(file),staging=await fs.mkdtemp(path.join(root,'source-')),copy=path.join(staging,path.basename(file))
        try{
          await fs.writeFile(copy,bytes)
          const checked=await strictArchiveFingerprintInfo(copy,256,signal)
          if(checked.reduce((size,e)=>size+e.size,0)>budget)throw Error('所选扩展在导入时已变化')
          const state=await service.importPackage(copy,sources),origin={path:input.source,sha256:sha(bytes)}
          try{
            if(path.extname(file).toLowerCase()!=='.mm'+state.project.kind)throw Error('扩展包后缀与清单类型不一致')
            await fs.writeFile(path.join(state.project.root,'.modmind-dev','origin.json'),JSON.stringify(origin))
            return {...summary(state),origin}
          }catch(error){
            await fs.rm(state.project.root,{recursive:true,force:true});throw error
          }
        }finally{await fs.rm(staging,{recursive:true,force:true})}
      }
      if(!new RegExp(developerKeyPattern).test(input.extension))throw Error('扩展标识无效')
      const folder=path.join(sources,input.extension)
      if(await fs.lstat(folder).then(()=>true,e=>{if(e.code!=='ENOENT')throw e;return false}))throw Error('同名扩展工程已存在')
      try{return summary(await service.create(sources,{id:input.extension,name:input.name,kind:input.kind}))}
      catch(error){await fs.rm(folder,{recursive:true,force:true});throw error}
    }
    if(!new RegExp(developerKeyPattern).test(input.extension))throw Error('扩展标识无效')
    const folder=await scopedFilePath(sources,input.extension)
    const state=await service.open(folder,false),session=state.project.session
    if(input.operation==='developer_debug_read'||input.operation==='developer_debug_write'){
      return (await import('./extensionDebug')).debugExtension(workspace,id,state.project.id,folder,input,surface,signal)
    }
    if(input.operation==='developer_open')return summary(state)
    if(input.operation==='developer_checkpoint_read'||input.operation==='developer_checkpoint_write'){
      const target=await scopedFilePath(root,'checkpoints/'+input.extension+'.json')
      const stat=await fs.lstat(target).catch(e=>{if(e.code!=='ENOENT')throw e;return null})
      if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024))throw Error('扩展恢复点文件无效')
      const saved=stat?JSON.parse(await fs.readFile(target,'utf8')):null
      if(saved&&(typeof saved.content!=='string'||typeof saved.path!=='string'||sha(Buffer.from(saved.content))!==saved.revision))throw Error('扩展恢复点校验失败')
      const checkpoint=saved?{path:saved.path,revision:saved.revision,id:sha(Buffer.from(JSON.stringify([saved.path,saved.revision])))}:null
      if(input.operation==='developer_checkpoint_read')return {checkpoint}
      if(surface!=='workbench'||!input.confirmed||input.previous!==(checkpoint?.id??null))throw Error('恢复点已变化，请重新核对')
      const info=state.files.find(f=>f.path===input.path)
      if(!info||info.readOnly||info.bytes>256*1024||!/\.(json|tsx?|jsx?|cjs|css|md|txt|svg|html)$/i.test(info.path))throw Error('请选择可编辑的开发文本')
      const current=await service.read(session,input.path)
      if(current.revision!==input.revision)throw Error('开发文件已变化，请重新读取')
      if(input.mode==='restore'){
        if(!saved||saved.path!==current.path)throw Error('恢复点属于另一个文件')
        return service.write(session,current.path,saved.content,current.revision)
      }
      if(input.mode!=='save'||sha(Buffer.from(current.content))!==current.revision)throw Error('此文件不支持文本恢复点')
      await fs.mkdir(path.dirname(target),{recursive:true})
      const pending=await scopedFilePath(root,'checkpoints/'+input.extension+'.pending')
      await fs.writeFile(pending,JSON.stringify(current),{mode:0o600})
      await fs.rename(pending,target)
      return {path:current.path,revision:current.revision}
    }
    if(input.operation==='developer_asset_info'||input.operation==='developer_asset_replace'){
      if(!input.path.startsWith('assets/')||!isFeaturePluginFile(input.path))throw Error('请选择有效的扩展 assets 路径')
      const file=await scopedFilePath(folder,input.path)
      const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;return null})
      if(stat&&(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024))throw Error('请选择 2 MiB 以内的普通资源文件')
      const revision=stat?sha(await fs.readFile(file)):null
      if(input.operation==='developer_asset_info')return {path:input.path,revision,bytes:stat?.size??0}
      if(revision!==input.revision)throw Error('扩展资源已变化，请重新核对')
      const from=await scopedFilePath(host.path,assertManagedPath(input.source)),sourceStat=await fs.lstat(from)
      if(!sourceStat.isFile()||sourceStat.nlink!==1||sourceStat.size>2*1024*1024)throw Error('来源需要是 2 MiB 以内的项目文件')
      if(path.extname(from).toLowerCase()!==path.extname(file).toLowerCase())throw Error('来源和目标资源扩展名需要一致')
      if(!stat&&state.files.length>=256||state.files.reduce((sum,f)=>sum+f.bytes,0)-(stat?.size??0)+sourceStat.size>budget+512*1024)throw Error('扩展开发工程超过手机容量')
      const data=await fs.readFile(from)
      const saved=await service.writeAsset(session,input.path,data,input.revision)
      return {path:input.path,revision:saved,bytes:data.length}
    }
    if(input.operation==='developer_read'){
      const info=state.files.find(f=>f.path===input.path)
      if(!info||info.bytes>256*1024)throw Error('请选择 256 KiB 以内的工程文本')
      return service.read(session,input.path)
    }
    if(input.operation==='developer_write'){
      if(Buffer.byteLength(input.content)>256*1024)throw Error('开发文件超过 256 KiB')
      if(!/\.(json|tsx?|jsx?|cjs|css|md|txt|svg|html)$/i.test(input.path))throw Error('请选择扩展工程文本文件')
      const old=state.files.find(f=>f.path===input.path)
      if(!old&&state.files.length>=256||state.files.reduce((sum,f)=>sum+f.bytes,0)-(old?.bytes??0)+Buffer.byteLength(input.content)>budget+512*1024)throw Error('扩展开发工程超过手机容量')
      if(input.path==='manifest.json'){
        const manifest=JSON.parse(input.content)
        if(state.project.sourceMode!=='package'){
          const ajv=new Ajv({strictTypes:false,strictTuples:false,allowUnionTypes:true,validateFormats:false,ownProperties:true})
          manifestCheck??=ajv.compile(JSON.parse(await fs.readFile(path.join(service.kit,'manifest.schema.json'),'utf8')))
          if(!manifestCheck(manifest))throw Error('清单字段无效：'+ajv.errorsText(manifestCheck.errors))
        }
        if(manifest.id!==state.project.id||typeof manifest.name!=='string'||!manifest.name.trim()||(state.project.kind==='studio')!==Boolean(manifest.studios?.length))throw Error('请检查扩展名称、包标识和领域声明')
      }
      return service.write(session,input.path,input.content,input.revision)
    }
    if(input.operation!=='developer_export')throw Error('不支持的扩展开发操作')
    if(!input.revision)throw Error('请先读取当前清单修订')
    if(state.project.sourceMode!=='package')return (await import('./extensionCompiler')).buildSourceExtension(workspace,id,root,folder,input.revision,signal)
    const files=new Map<string,Buffer>(),digests:Record<string,string>={}
    let total=0
    for(const info of state.files.filter(f=>isFeaturePluginFile(f.path)&&f.path!=='manifest.json')){
      if((total+=info.bytes)>budget)throw Error('扩展资源超过 6 MiB')
      const file=await scopedFilePath(folder,info.path)
      if((await fs.lstat(file)).nlink!==1)throw Error('工程文件引用无效')
      const bytes=await fs.readFile(file)
      try{
        if(info.path==='main.cjs')compileFunction(bytes.toString('utf8'),['exports','require','module','__filename','__dirname'],{filename:info.path})
        if(info.path==='renderer.js')new Script(bytes.toString('utf8'),{filename:info.path})
      }catch(error){throw Error(info.path+' 语法错误：'+(error instanceof Error?error.message:String(error)))}
      files.set(info.path,bytes);digests[info.path]=sha(bytes)
    }
    const doc=await service.read(session,'manifest.json')
    if(doc.revision!==input.revision)throw Error('清单已变化，请重新读取')
    files.set('manifest.json',Buffer.from(JSON.stringify({...JSON.parse(doc.content),files:digests})))
    const manifest=validateFeaturePluginFiles(files)
    if((state.project.kind==='studio')!==Boolean(manifest.studios?.length)||manifest.id!==state.project.id)throw Error('清单类型或包标识与工程不一致')
    const exports=await scopedFilePath(host.path,'exports')
    await fs.mkdir(exports,{recursive:true})
    const temp=await fs.mkdtemp(path.join(exports,'extension-')),out=path.join(temp,manifest.id+'.mm'+state.project.kind)
    try{
      await fs.writeFile(out,createStoredZip([...files].map(([name,data])=>({name,data})),true))
      const origin=JSON.parse(await fs.readFile(path.join(folder,'.modmind-dev','origin.json'),'utf8'))
      return {artifact:await workspace.artifact(id,out,true),origin}
    }finally{await fs.rm(temp,{recursive:true,force:true})}
  })
}
