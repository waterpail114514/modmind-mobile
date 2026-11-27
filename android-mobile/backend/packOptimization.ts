import {withProjectMutation} from '../../src/main/projectMutation'
import type {ProjectInfo} from '../../src/shared/types'
import type {OptimizationPreview,OptimizationProfileId,OptimizationReceipt} from '../shared/packOptimization'
import {mobilePlayerPreset} from './playerPreset'
import {WorkspaceError,type MobileWorkspace} from './workspace'

type Project=ProjectInfo&{id:string}
const caps={renderDistance:8,simulationDistance:8,maxFps:60} as const
const keys=Object.keys(caps) as (keyof typeof caps)[]

export async function previewPackOptimization(workspace:MobileWorkspace,project:Project,profileId:OptimizationProfileId,signal?:AbortSignal):Promise<OptimizationPreview>{
  if(profileId==='server-balanced')return {path:'',version:project.minecraftVersion,loader:project.loader,revision:null,changes:[],skipped:[],blocked:'服务端档需要联网核对候选模组，当前没有本地设置可应用'}
  const preset=await mobilePlayerPreset(workspace,project,undefined,signal)
  const {path,version,revision}=preset
  const blocked=!preset.supported?'本地优化档支持 Minecraft 1.20.1 和 1.21.1':!preset.exists?'项目缺少 options.txt':preset.issues.length?'options.txt 有重复或无效设置，请先检查玩家预设':undefined
  return {path,version,loader:project.loader,revision,blocked,skipped:keys.filter(key=>preset.values[key]===undefined),changes:blocked?[]:keys.flatMap(key=>{
    const before=preset.values[key],after=caps[key]
    return before!==undefined&&before>after?[{key,before,after}]:[]
  })}
}

export function applyPackOptimization(workspace:MobileWorkspace,project:Project,input:{profileId:OptimizationProfileId;path:string;version:string;revision:string},signal?:AbortSignal){
  return withProjectMutation(project.path,async():Promise<OptimizationReceipt>=>{
    const preview=await previewPackOptimization(workspace,project,input.profileId,signal)
    if(preview.blocked)throw new WorkspaceError('OPTIMIZATION_BLOCKED',preview.blocked)
    if(preview.revision!==input.revision||preview.path!==input.path||preview.version!==input.version)throw new WorkspaceError('CONFLICT','玩家设置已变化，请重新预览')
    if(!preview.changes.length)throw new WorkspaceError('OPTIMIZATION_EMPTY','此优化档没有需要应用的本地改动')
    const changes=Object.fromEntries(preview.changes.map(({key,after})=>[key,after]))
    const {path,version,revision}=input
    const result=await mobilePlayerPreset(workspace,project,{path,version,revision,changes},signal)
    if(!result.revision)throw Error('无法读取已保存的优化设置')
    return {path:result.path,version:result.version,revision:result.revision,previousRevision:input.revision}
  })
}

export function restorePackOptimization(workspace:MobileWorkspace,project:Project,input:OptimizationReceipt,signal?:AbortSignal){
  return mobilePlayerPreset(workspace,project,{path:input.path,version:input.version,revision:input.revision,
    confirmed:true,expectedPreviousRevision:input.previousRevision},signal)
}
