import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {installContentTransaction} from '../../src/main/contentInstallTransaction'
import {MODPACK_MANIFEST,readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ModpackLocalModule,ProjectInfo} from '../../src/shared/types'
import type {ModuleAssociationPreview,ModuleServerChoice} from '../shared/moduleAssociations'
import {MODULE_LIMIT,moduleAssociationEvidence} from './packModules'
import type {MobileServerPack} from './serverPack'
import type {MobileWorkspace} from './workspace'

const undoPath='.modmind/mobile-module-removal.json'
const sha=/^[a-f0-9]{64}$/
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex')
type Project=ProjectInfo&{id:string}
type Removal={version:1;projectId:string;module:ModpackLocalModule;rawModule?:ModpackLocalModule;index:number;choice:ModuleServerChoice}
type Input={operation:'remove_preview'|'remove'|'forget';namespace:string;revision?:string}
  |{operation:'restore_preview'}
  |{operation:'restore';namespace:string;revision:string}

async function readRemoval(project:Project):Promise<Removal|null>{
  const file=await scopedFilePath(project.path,undoPath)
  const stat=await fs.lstat(file).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error})
  if(!stat)return null
  if(!stat.isFile()||stat.size>8192)throw Error('模块移除记录无效')
  const value=JSON.parse(await fs.readFile(file,'utf8')) as Removal
  const module=value?.module,choice=value?.choice
  if(value?.version!==1||value.projectId!==project.id||!module||!/^[a-z0-9_]{1,64}$/.test(module.namespace)||
    typeof module.name!=='string'||typeof module.path!=='string'||typeof module.createdAt!=='string'||
    value.rawModule!==undefined&&(!value.rawModule||typeof value.rawModule!=='object'||value.rawModule.namespace!==module.namespace)||
    !Number.isSafeInteger(value.index)||value.index<0||value.index>=MODULE_LIMIT||
    !choice||typeof choice.excluded!=='boolean'||choice.lastChange&&(!sha.test(choice.lastChange.sha256)||typeof choice.lastChange.included!=='boolean')){
    throw Error('模块移除记录无效')
  }
  return value
}

export async function lastModuleRemoval(project:Project){
  const removal=await readRemoval(project).catch(()=>null)
  return removal?{name:removal.module.name,namespace:removal.module.namespace}:undefined
}

async function commit(workspace:MobileWorkspace,project:Project,changes:Array<{file:string;value:string|null}>,check:()=>Promise<void>,signal?:AbortSignal){
  const root=await fs.realpath(workspace.options.root)
  const directory=await scopedFilePath(project.path,'.modmind/mobile-module-association-'+randomUUID())
  await fs.mkdir(directory,{recursive:true})
  try{
    const replacements=await Promise.all(changes.map(async({file,value},index)=>{
      if(value===null)return {destination:file,source:null}
      const source=path.join(directory,index+'.json')
      await fs.writeFile(source,value,{flag:'wx'})
      return {destination:file,source}
    }))
    signal?.throwIfAborted()
    await installContentTransaction(root,replacements,async()=>{
      signal?.throwIfAborted()
      await check()
    })
  }finally{await fs.rm(directory,{recursive:true,force:true}).catch(()=>{})}
}

export async function mobileModuleAssociation(workspace:MobileWorkspace,serverPack:MobileServerPack,project:Project,input:Input,signal?:AbortSignal){
  if(project.kind!=='modpack')throw Error('只有整合包支持模块关联')
  return withProjectMutation(project.path,async()=>{
    const restoring=input.operation==='restore'||input.operation==='restore_preview'
    const mutating=!input.operation.endsWith('_preview')
    if(mutating&&workspace.busy)throw Error('请等待当前构建结束')
    const file=await scopedFilePath(project.path,MODPACK_MANIFEST)
    const stat=await fs.lstat(file)
    if(!stat.isFile()||stat.size>4*1024*1024)throw Error('整合包清单超过 4 MiB 或无效')
    const manifest=await workspace.pack(project.id)
    if(manifest.modules.length>MODULE_LIMIT)throw Error('整合包模块数量超过当前上限')
    const raw=await fs.readFile(file,'utf8')
    const state=JSON.parse(raw) as {modules:ModpackLocalModule[]}
    const removal=restoring?await readRemoval(project):null
    if(restoring&&!removal)throw Error('没有可撤销的模块移除')
    const namespace='namespace' in input?input.namespace:removal!.module.namespace
    if(restoring&&removal?.module.namespace!==namespace)throw Error('可撤销的模块已变化，请重新预览')
    const index=manifest.modules.findIndex(row=>row.namespace===namespace)
    if(restoring&&(index>=0||manifest.modules.length>=MODULE_LIMIT))throw Error('模块已重新关联或模块数量已达上限')
    const module=removal?.module??manifest.modules[index]
    if(!module)throw Error('找不到自制模组，请刷新')
    if(!Array.isArray(state.modules)||!restoring&&state.modules[index]?.namespace!==namespace)throw Object.assign(Error('模块清单已变化，请重新预览'),{code:'CONFLICT'})
    const [{source,artifact,fingerprint},{current}]=await Promise.all([
      moduleAssociationEvidence(project,module,signal),serverPack.moduleSelection(project.id,namespace)
    ])
    if(input.operation==='forget'&&source.state!=='missing')throw Error('请先预览模块影响并使用确认移除')
    const side=module.side??'both'
    const choice=removal?.choice??current
    const sameName=manifest.mods.some(mod=>mod.fileName.toLowerCase()===artifact.name.toLowerCase())
    const serverState=!artifact.entry||side==='client'?'skipped':sameName?'conflict':choice.excluded?'excluded':'selected'
    const revision=digest(JSON.stringify([project.id,restoring?'restore':'remove',digest(raw),namespace,source,artifact,fingerprint,current,removal]))
    const preview:ModuleAssociationPreview={
      operation:restoring?'restore':'remove',namespace,name:module.name,side,revision,source,artifact,
      references:{
        manifest:MODPACK_MANIFEST,serverKey:'module:'+namespace,serverChoice:choice,serverState,
        bundled:artifact.entry?sameName?'conflict':'include':'requires_build',deploymentRequiresRefresh:true
      }
    }
    if(!mutating)return preview
    if((input.operation==='remove'||input.operation==='restore')&&input.revision!==revision)throw Object.assign(Error('模块引用或产物已变化，请重新预览'),{code:'CONFLICT'})
    if(restoring&&current.excluded)throw Error('模块已有新的服务端选项，请重新检查')
    const restoreChoice:ModuleServerChoice=restoring?{
      excluded:choice.excluded,
      ...(choice.lastChange?.sha256===artifact.sha256&&choice.lastChange?{lastChange:choice.lastChange}:{})
    }:{excluded:false}
    const selection=await serverPack.moduleSelection(project.id,namespace,restoreChoice)
    const modules=[...state.modules]
    if(restoring)modules.splice(removal!.index,0,removal!.rawModule??module)
    else modules.splice(index,1)
    const removalRecord=restoring?null:JSON.stringify({version:1,projectId:project.id,module,rawModule:state.modules[index],index,choice:current} satisfies Removal)
    if(removalRecord&&Buffer.byteLength(removalRecord)>8192)throw Error('模块移除记录超过 8 KiB')
    const changes=[
      {file,value:JSON.stringify({...state,modules},null,2)+'\n'},
      {file:await scopedFilePath(project.path,undoPath),value:removalRecord}
    ]
    if(selection.update)changes.push({file:await scopedFilePath(workspace.options.root,selection.update.path),value:selection.update.value})
    await commit(workspace,project,changes,async()=>{
      const actual=await readModpackManifest(project)
      const actualModule=actual.modules.find(row=>row.namespace===namespace)
      if(restoring?(!actualModule||removal?.rawModule&&!isDeepStrictEqual(actualModule,module)):actualModule)throw Error('模块关联回读不一致')
      const server=await serverPack.moduleSelection(project.id,namespace)
      if(server.current.excluded!==restoreChoice.excluded||!restoring&&server.current.lastChange)throw Error('服务端模块选项回读不一致')
    },signal)
    return {namespace,...(restoring?{restored:true}:{removed:true}),preview}
  })
}
