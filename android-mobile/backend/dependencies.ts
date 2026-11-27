import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {DependencyService} from '../../feature-plugins/relationships/src/main/dependencyService'
import {AddonRelationshipService} from '../../feature-plugins/relationships/src/main/addonRelationshipService'
import {ModProviderRegistry} from '../../src/main/modProviderService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {MobileWorkspace} from './workspace'
import type {MobileTransactions} from './transactions'
type Plan={id:string;projectId:string;revision:string;at:number;kind:'install'|'remove'|'import';input:any;preview:any;sources?:Array<{path:string;sha256:string}>}
export class MobileDependencies {
  private services=new Map<string,{dependencies:DependencyService;relationships:AddonRelationshipService}>()
  clearProviderCache(){this.services.clear();this.plans.clear()}
  private plans=new Map<string,Plan>()
  constructor(private workspace:MobileWorkspace,private transactions:MobileTransactions,private registry:()=>Promise<ModProviderRegistry>){}
  private async service(projectId:string){const project=await this.workspace.project(projectId);let value=this.services.get(projectId);if(!value){const registry=await this.registry();value={dependencies:new DependencyService(()=>project,async()=>{},async()=>{},'mobile'),relationships:new AddonRelationshipService({getProject:()=>project,registry:()=>registry,cacheRoot:path.join(this.workspace.options.root,'relationship-cache'),importRuntime:async()=>{},removeRuntime:async()=>{},readProject:async()=>null})};this.services.set(projectId,value);while(this.services.size>4)this.services.delete(this.services.keys().next().value!)}return value}
  private async remember(projectId:string,kind:Plan['kind'],input:any,preview:any,sources?:Plan['sources']){for(const [id,plan]of this.plans)if(plan.at<Date.now()-300000)this.plans.delete(id);if(this.plans.size>=8)this.plans.delete(this.plans.keys().next().value!);const snapshot=await this.transactions.scan(projectId),value:Plan={id:randomUUID(),projectId,revision:snapshot.revision,at:Date.now(),kind,input,preview,sources};this.plans.set(value.id,value);return {planId:value.id,revision:value.revision,kind,preview,expiresAt:value.at+300000}}
  async read(projectId:string,operation:string,input:any){const service=await this.service(projectId)
    if(operation==='list'){const snapshot=await this.transactions.scan(projectId);return {dependencies:await service.dependencies.list(),audit:await service.dependencies.audit(),revision:snapshot.revision}}
    if(operation==='search')return service.dependencies.search(input.query,input.offset)
    if(operation==='versions')return {versions:await service.dependencies.versions(input.providerProjectId),provider:'modrinth'}
    if(operation==='install_preview'){const snapshot=await this.transactions.scan(projectId);if(snapshot.bytes>96*1024*1024)throw Error('工程超出依赖事务预算，请先整理工程');const versions=await service.dependencies.versions(input.providerProjectId),selected=versions.find(version=>version.id===input.versionId);if(!selected)throw Error('所选版本与当前 Minecraft/加载器不匹配');return this.remember(projectId,'install',{projectId:input.providerProjectId,versionId:input.versionId,environment:input.environment??'both'},{selected,current:(await service.dependencies.list()).find(value=>value.projectId===input.providerProjectId)??null,provider:'modrinth'})}
    if(operation==='remove_preview'){const current=(await service.dependencies.list()).find(value=>value.projectId===input.providerProjectId);if(!current)throw Error('此依赖尚未安装');return this.remember(projectId,'remove',{projectId:input.providerProjectId},{current,affected:['受管依赖清单','构建文件中的受管声明',current.relativePath].filter(Boolean)})}
    if(operation==='relationships'){return {manifest:await service.relationships.list(),audit:await service.relationships.audit(),revision:(await this.transactions.scan(projectId)).revision}}
    if(operation==='relationship_import_preview'){const project=await this.workspace.project(projectId),sources:NonNullable<Plan['sources']>=[];for(const relative of input.paths as string[]){if(!/\.jar$/i.test(relative))throw Error('请选择 JAR 来源');const file=await scopedFilePath(project.path,relative),stat=await fs.stat(file);if(!stat.isFile()||stat.size>32*1024*1024)throw Error('每件关系来源 JAR 需不超过 32 MiB');sources.push({path:relative,sha256:createHash('sha256').update(await fs.readFile(file)).digest('hex')})}const review=await service.relationships.beginImport(await Promise.all(sources.map(source=>scopedFilePath(project.path,source.path))));return this.remember(projectId,'import',{batchId:review!.batchId},review,sources)}
    throw Error('未知依赖读取操作')
  }
  approval(projectId:string,planId:string){const plan=this.plans.get(planId);if(!plan||plan.projectId!==projectId||plan.at<Date.now()-300000)throw Error('计划已过期，请重新预览');return JSON.stringify(plan,null,2)}
  async apply(projectId:string,input:any,signal:AbortSignal){const service=await this.service(projectId)
    if(['relationship_role','relationship_remove'].includes(input.operation))return this.transactions.apply(projectId,input.operation==='relationship_role'?'修改前置与联动角色':'移除前置与联动',input.revision,signal,()=>input.operation==='relationship_role'?service.relationships.setRole(input.relationshipId,input.role):service.relationships.remove(input.relationshipId))
    const plan=this.plans.get(input.planId);if(!plan||plan.projectId!==projectId||plan.at<Date.now()-300000)throw Error('依赖计划已过期，请重新预览');if(plan.revision!==input.revision)throw Error('请提交同一预览的修订')
    const project=await this.workspace.project(projectId);for(const source of plan.sources??[]){signal.throwIfAborted();const bytes=await fs.readFile(await scopedFilePath(project.path,source.path));if(createHash('sha256').update(bytes).digest('hex')!==source.sha256)throw Error('关系来源已变化，请重新预览')}
    const result=await this.transactions.apply(projectId,plan.kind==='import'?'审核并导入关系来源':plan.kind==='remove'?'移除开发依赖':'安装开发依赖',plan.revision,signal,async()=>{signal.throwIfAborted();if(plan.kind==='install')return service.dependencies.install(plan.input,signal,32*1024*1024);if(plan.kind==='remove')return service.dependencies.remove(plan.input.projectId);return service.relationships.confirmImport(plan.input.batchId,input.selections)})
    this.plans.delete(plan.id);return result
  }
}
