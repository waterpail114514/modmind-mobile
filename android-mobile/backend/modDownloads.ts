import {registerImportedPackContent} from '../../src/main/modpackContentMetadata'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {ModProviderRegistry,type ModFile,type AutomaticModPlatform} from '../../src/main/modProviderService'
import {planModpack,applyModpackPlan,type ModpackPlan} from '../../feature-plugins/modpack-mods/src/main/modpackPlanner'
import {readModpackManifest} from '../../src/main/modpackService'
import {readModpackLock,auditModpackLock} from '../../src/main/modpackLockService'
import {McmodService} from '../../src/main/mcmodService'
import {importModpackContent,removeModpackContent,listModpackContent} from '../../feature-plugins/modpack-content/src/main/modpackContentInventoryService'
import {modpackModsRoot} from '../../src/main/modpackPaths'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {curseForgePackResolver,installCurseForgePack,type CurseForgePackReference} from '../../feature-plugins/modpack-mods/src/main/curseForgePackService'
import type {MobileWorkspace} from './workspace'
import type {MobileDownloads} from './downloads'
import type {MobileTransactions} from './transactions'
export type NativeProvider={key:string;invalid?:boolean}
type Plan={id:string;projectId:string;at:number;revision:string;kind:'mods'|'content'|'remove';plan?:ModpackPlan;input?:any}
export class MobileModDownloads {
  private cachedRegistry?:ModProviderRegistry
  private calls=0
  private plans=new Map<string,Plan>()
  private mcmod=new McmodService()
  constructor(private workspace:MobileWorkspace,private downloads:MobileDownloads,private transactions:MobileTransactions,private nativeProvider?:NativeProvider){}
  private get configFile(){return path.join(this.workspace.options.root,'mod-providers.private.json')}
  private async readConfig():Promise<{curseForgeApiKey?:string}>{
    return this.nativeProvider?{curseForgeApiKey:this.nativeProvider.key}:fs.readFile(this.configFile,'utf8').then(JSON.parse).catch(()=>({}))
  }
  syncNativeProvider(value:NativeProvider){
    if(!this.nativeProvider)throw Error('当前运行环境未使用安卓凭据')
    this.nativeProvider=value;this.cachedRegistry=undefined;this.plans.clear()
  }
  async providerStatus(){const value=await this.readConfig();return {providers:[{id:'modrinth',label:'Modrinth',configured:true},{id:'curseforge',label:'CurseForge',configured:Boolean(value.curseForgeApiKey),invalid:this.nativeProvider?.invalid===true}],source:'平台官方 API，按项目版本与加载器查询'}}
  async configure(key:string){if(this.nativeProvider)throw Error('请在安卓来源设置中管理凭据');await fs.writeFile(this.configFile+'.pending',JSON.stringify({curseForgeApiKey:key.trim()}),{mode:0o600});await fs.rename(this.configFile+'.pending',this.configFile);this.cachedRegistry=undefined;this.plans.clear();return this.providerStatus()}
  async importCurseForge(stage:string,references:CurseForgePackReference[],cache:string,signal:AbortSignal,phase:(text:string)=>void){
    if(references.length>512)throw Error('手机 CurseForge 导入最多处理 512 个文件')
    const config=await this.readConfig();if(!config.curseForgeApiKey)throw Error('请先在模组与下载中配置 CurseForge API，或选择只导入本地文件')
    const resolve=curseForgePackResolver(config.curseForgeApiKey);let total=0
    return installCurseForgePack(stage,path.join(stage,'overrides'),references,{signal,cacheDirectory:cache,resolve:async(reference,owner)=>{const file=await resolve(reference,owner);total+=file.size;if(file.size>64*1024*1024||total>256*1024*1024)throw Error('清单下载超过手机容量：单件 64 MiB，总计 256 MiB');return file},onProgress:event=>phase('CurseForge '+event.fileIndex+'/'+event.fileCount+' · '+event.path)})
  }
  async registry(){if(++this.calls%32===0)this.cachedRegistry?.clearCache();if(!this.cachedRegistry){const value=await this.readConfig();const registry=new ModProviderRegistry(value);registry.install=async(file:ModFile,destination:string,signal?:AbortSignal)=>{const activeProject=this.installProject;if(!activeProject)throw Error('安装需要绑定项目');const source=await this.downloads.fetch(activeProject,{label:file.filename,...file},signal);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.copyFile(source,destination);const stat=await fs.stat(destination);return {path:destination,size:stat.size,sha256:(this.downloads.list(activeProject).requests.find(request=>request.expectedHash===(file.sha512??file.sha1)))!.sha256!}};this.cachedRegistry=registry}return this.cachedRegistry}
  private installProject?:string
  async read(projectId:string,input:any,signal?:AbortSignal){const project=await this.workspace.project(projectId),registry=await this.registry();signal?.throwIfAborted()
    if(input.operation==='providers')return this.providerStatus()
    if(input.operation==='search'||input.operation==='recommendations')return {results:await registry.search({query:input.query??'',minecraftVersion:project.minecraftVersion,loader:project.loader as any,offset:input.offset??0,limit:20,index:input.operation==='recommendations'?'downloads':'updated'},input.provider?[input.provider]:undefined),target:{minecraftVersion:project.minecraftVersion,loader:project.loader},source:'官方平台索引，兼容性仍需按选定文件核对'}
    if(input.operation==='versions')return {versions:await registry.versions(input.provider,input.providerProjectId,{minecraftVersion:project.minecraftVersion,loader:project.loader as any}),target:{minecraftVersion:project.minecraftVersion,loader:project.loader}}
    if(input.operation==='details')return registry.details(input.provider,input.providerProjectId)
    if(input.operation==='mcmod_search')return {results:await this.mcmod.search(input.query,10,signal),target:{minecraftVersion:project.minecraftVersion,loader:project.loader},source:'MC百科，需在文件页核对适用版本'}
    if(input.operation==='mcmod_files'){const files=await this.mcmod.listFiles(input.providerProjectId,signal),offset=input.offset??0;return {files:files.slice(offset,offset+24),offset,total:files.length,previousOffset:offset>0?Math.max(0,offset-24):null,nextOffset:offset+24<files.length?offset+24:null,source:'https://www.mcmod.cn/download/'+encodeURIComponent(input.providerProjectId)+'.html',targetVersion:project.minecraftVersion}}
    if(project.kind!=='modpack')throw Error('模组安装与内容下载用于整合包；开发工程请打开开发依赖')
    if(input.operation==='content_list'){const inventory=await listModpackContent(project,false,signal),offset=input.offset??0;return {items:inventory.items.slice(offset,offset+24),total:inventory.items.length,nextOffset:offset+24<inventory.items.length?offset+24:null}}
    if(input.operation==='installed'){const manifest=await readModpackManifest(project),lock=await readModpackLock(project),audit=await auditModpackLock(project);return {manifest:{...manifest,mods:manifest.mods.map(mod=>{const source=lock.mods.find(value=>value.fileName===mod.fileName&&value.sha256===mod.sha256);return {...source,...mod,lockVerified:Boolean(source&&audit.success)}})},audit,revision:(await this.transactions.scan(projectId)).revision}}
    const snapshot=await this.transactions.scan(projectId)
    let value:Plan
    if(input.operation==='preview'){
      const plan=await planModpack(registry,project,{required:[],requiredProjects:[{provider:input.provider,projectId:input.providerProjectId,versionId:input.versionId}],providers:[input.provider],maxMods:24},undefined,signal)
      const entries=[...plan.required,...plan.optional,...(plan.dependencies??[])].filter(v=>v.selected)
      const bytes=entries.reduce((sum,v)=>sum+(v.selected?.size??64*1024*1024),0)
      if(entries.length>24||bytes>64*1024*1024||snapshot.bytes+bytes>128*1024*1024)throw Error('本次安装超过手机事务预算，请减少选择或整理工程')
      value={id:randomUUID(),projectId,at:Date.now(),revision:snapshot.revision,kind:'mods',plan}
    }else if(input.operation==='content_preview'){
      if(snapshot.bytes+Math.min(input.size??64*1024*1024,64*1024*1024)>128*1024*1024)throw Error('内容与工程超过事务预算')
      if(!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,150}\.(?:zip|json|txt|toml|cfg|js|zs|snbt)$/i.test(input.fileName)||input.fileName.includes('..'))throw Error('内容文件名无效')
      value={id:randomUUID(),projectId,at:Date.now(),revision:snapshot.revision,kind:'content',input:{kind:input.kind,scope:input.scope??'common',fileName:input.fileName,url:input.url,sha1:input.sha1,sha512:input.sha512,size:input.size}}
      if(!input.sha1&&!input.sha512)throw Error('请提供来源发布的 SHA-1 或 SHA-512，供下载校验和续传')
    }else if(input.operation==='content_remove_preview'){const inventory=await listModpackContent(project,false,signal),current=inventory.items.find(item=>item.id===input.contentId);if(!current)throw Error('内容已变化，请刷新目录');value={id:randomUUID(),projectId,at:Date.now(),revision:snapshot.revision,kind:'remove',input:{contentId:input.contentId,current}}}else throw Error('未知下载操作')
    this.plans.set(value.id,value);for(const [id,plan]of this.plans)if(plan.at<Date.now()-300000)this.plans.delete(id);while(this.plans.size>8)this.plans.delete(this.plans.keys().next().value!)
    return {planId:value.id,revision:value.revision,kind:value.kind,plan:value.plan,input:value.input,expiresAt:value.at+300000}
  }
  approval(projectId:string,planId:string){const plan=this.plans.get(planId);if(!plan||plan.projectId!==projectId||plan.at<Date.now()-300000)throw Error('计划已过期，请重新预览');return JSON.stringify(plan,null,2)}
  async apply(projectId:string,input:any,signal:AbortSignal){const value=this.plans.get(input.planId);if(!value||value.projectId!==projectId||value.at<Date.now()-300000)throw Error('安装计划已过期，请重新预览');if(value.revision!==input.revision)throw Error('安装计划修订不一致');if(this.installProject)throw Error('已有平台安装进行中');this.installProject=projectId
    try{const result=await this.transactions.apply(projectId,value.kind==='mods'?'安装或替换平台模组':value.kind==='content'?'下载整合包内容':'移除整合包内容',value.revision,signal,async()=>{const project=await this.workspace.project(projectId);if(value.kind==='mods')return applyModpackPlan(await this.registry(),project,value.plan!,signal);if(value.kind==='remove')return removeModpackContent(project,value.input.contentId);const file=value.input,source=await this.downloads.fetch(projectId,{label:file.fileName,sha1:file.sha1,sha512:file.sha512,size:file.size,sources:[{id:'content-source',label:new URL(file.url).host,url:file.url}]},signal),directory=path.join(this.workspace.options.root,'content-staging',randomUUID());await fs.mkdir(directory,{recursive:true});try{const target=path.join(directory,file.fileName);await fs.copyFile(source,target);signal.throwIfAborted();const result=await importModpackContent(project,file.kind,[target],file.scope);const hash=createHash('sha1').update(await fs.readFile(target)).digest('hex');await registerImportedPackContent(project,result.items.map(item=>({path:item.path,sha1:hash,sourceUrl:file.url,size:file.size??result.items[0]?.size??0,scope:file.scope})));return result}finally{await fs.rm(directory,{recursive:true,force:true})}});this.plans.delete(value.id);return result}finally{this.installProject=undefined}
  }
}
