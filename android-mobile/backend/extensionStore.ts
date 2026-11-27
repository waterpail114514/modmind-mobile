import {promises as fs} from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {strictArchiveFingerprintInfo} from '../../src/main/archiveInspection'
import {prepareFeaturePlugin,validateFeaturePluginInput} from '../../src/main/featurePluginPackage'
import {executeIsolatedExtension} from './extensionDebug'
import {validateOfficialFeatureIndex} from '../../src/main/featureCatalogIndex'
import {verifiedDownload} from '../../src/main/downloadService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {FEATURE_PLUGIN_API,FEATURE_PLUGIN_HOST,type FeaturePluginManifest} from '../../src/shared/featurePlugins'
import {OFFICIAL_FEATURE_BASE,OFFICIAL_FEATURE_INDEX,type OfficialFeatureIndex,type OfficialFeatureRelease} from '../../src/shared/featureStore'
import {assertManagedPath} from './filePolicy'
import type {MobileWorkspace} from './workspace'

const budget=16*1048576
const bytesHash=(data:Buffer)=>createHash('sha256').update(data).digest('hex')
type Surface='inspiration'|'workbench'
type RuntimeEvent={owner:string;at:string;event:'tool'|'restart'|'enable'|'disable'|'install';status:'ok'|'error'|'cancelled';name?:string;elapsedMs?:number}
type Binding={name:string;description:string;handler:string;inputSchema:Record<string,unknown>;surfaces:Surface[];permission:'read'}
type RecordInfo={id:string;name:string;version:string;format:string;sha256:string;bytes:number;enabled:boolean;official:boolean;dependencies:string[];pages:{id:string;label:string}[];permissions:string[];hostCapabilities:string[];tools?:Binding[]}
type Input={operation:string;source?:string;extension?:string;artifactId?:string;sha256?:string;previous?:string|null;confirmed?:boolean;enabled?:boolean;recommendations?:{id:string;reason:string}[]}
type Installed=RecordInfo&{instance?:string;history?:RuntimeEvent[]}
function publicRecord({history,instance,...record}:Installed){return record}
function remember(record:Installed,event:RuntimeEvent){record.history=[...(record.history??[]),event].slice(-32)}
async function readJson<T>(file:string,fallback:T):Promise<T>{
  try{return JSON.parse(await fs.readFile(file,'utf8'))}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return fallback;throw e}
}
async function atomicJson(file:string,value:unknown){
  const pending=file+'.'+randomUUID()
  try{await fs.writeFile(pending,JSON.stringify(value),{flag:'wx',mode:0o600});await fs.rename(pending,file)}
  finally{await fs.rm(pending,{force:true})}
}
function platform(release:OfficialFeatureRelease){
  if(release.target&&(release.target.platform!=='android'||release.target.arch!=='arm64'))return '适用于 '+release.target.platform+' / '+release.target.arch
  if(release.apiVersion!==FEATURE_PLUGIN_API||release.hostVersion!==FEATURE_PLUGIN_HOST)return '宿主版本不匹配'
  if(release.size>budget)return '超出手机单包容量'
  return ''
}
const permissions=(m:FeaturePluginManifest)=>[...new Set((m.actions??[]).map(action=>action.permission))].sort()
function standaloneTools(m:FeaturePluginManifest,digest:string):Binding[]{
  if(m.hostCapabilities?.length||m.dependencies?.length||m.studioIds?.length||m.loaders?.length)return []
  const tools:Binding[]=[]
  for(const tool of m.tools??[]){
    const action=m.actions?.find(a=>a.id===tool.action)
    if(action?.permission!=='read'||action.projectRequired!==false||action.studioIds?.length||action.loaders?.length)continue
    if(Buffer.byteLength(JSON.stringify(action.inputSchema))>8192||tools.length>=8)continue
    const tag=createHash('sha256').update(digest+' '+tool.name).digest('hex').slice(0,16)
    tools.push({name:'modmind_ext_'+tool.name.slice(8,42)+'_'+tag,description:tool.description.slice(0,500),permission:'read',inputSchema:action.inputSchema,handler:action.handler,surfaces:action.surfaces??['workbench','inspiration']})
  }
  return tools
}
export class ExtensionStore{
  constructor(private workspace:MobileWorkspace){}
  private checkedStorage=false
  private active=new Map<AbortController,{id:string;owner:string}>()
  private stop(id:string){
    for(const [controller,runtime] of this.active)if(runtime.id===id)controller.abort()
  }
  private get root(){return path.join(this.workspace.options.root,'extension-store')}
  private async records(){
    const installed=await readJson<Installed[]>(path.join(this.root,'installed.json'),[])
    if(!Array.isArray(installed)||installed.length>32||installed.some(r=>!r||!/^[a-f0-9]{64}$/.test(r.sha256)||!['mmstudio','mmfeature'].includes(r.format)))throw Error('扩展安装记录损坏')
    return installed
  }
  async discover(surface:Surface){
    const installed=await this.records()
    return installed.filter(r=>r.enabled).flatMap(r=>(r.tools??[]).filter(t=>t.surfaces.includes(surface)).map(({handler,surfaces,...tool})=>({...tool,description:r.name+' · '+tool.description})))
  }
  async invoke(owner:string,surface:Surface,name:string,args:unknown,signal?:AbortSignal){
    await this.workspace.project(owner)
    if(!args||typeof args!=='object'||Array.isArray(args)||Buffer.byteLength(JSON.stringify(args))>32768)throw Error('扩展工具参数超出范围')
    const controller=new AbortController()
    const cancellation=signal?AbortSignal.any([signal,controller.signal]):controller.signal
    const run=await withProjectMutation(this.root,async()=>{
      cancellation.throwIfAborted()
      const installed=await this.records(),record=installed.find(r=>r.enabled&&r.tools?.some(t=>t.name===name&&t.surfaces.includes(surface)))
      if(!record)throw Error('扩展工具已停用或不适用于本次会话')
      const file=path.join(this.root,record.sha256+'.'+record.format)
      if((await fs.stat(file)).size!==record.bytes||bytesHash(await fs.readFile(file))!==record.sha256)throw Error('扩展包摘要已变化')
      const {manifest,files}=await prepareFeaturePlugin(file)
      const tool=standaloneTools(manifest,record.sha256).find(t=>t.name===name&&t.surfaces.includes(surface))
      if(!tool)throw Error('扩展包未声明可调用的独立工具')
      validateFeaturePluginInput(args,tool.inputSchema)
      this.active.set(controller,{id:record.id,owner})
      return {record,tool,code:files.get('main.cjs')!.toString('utf8')}
    })
    const {record,tool,code}=run,started=Date.now()
    let status:RuntimeEvent['status']='error'
    try{
      const response=await executeIsolatedExtension(this.workspace.options.runtime,code,{operation:'tool',handler:tool.handler,standalone:true,permission:'read',plugin:record.id,surface,input:args,project:null,files:{},events:[]},cancellation)
      cancellation.throwIfAborted();status='ok'
      return {extension:record.id,sha256:record.sha256,output:response.value}
    }finally{
      this.active.delete(controller)
      await withProjectMutation(this.root,async()=>{
        const installed=await this.records(),current=installed.find(r=>r.id===record.id&&r.sha256===record.sha256&&r.instance===record.instance)
        if(current){
          remember(current,{owner,at:new Date().toISOString(),event:'tool',name:tool.name,status:cancellation.aborted?'cancelled':status,elapsedMs:Date.now()-started})
          await atomicJson(path.join(this.root,'installed.json'),installed)
        }
      })
      cancellation.throwIfAborted()
    }
  }
  private async catalog(){
    const data=await readJson<OfficialFeatureIndex|null>(path.join(this.root,'catalog.json'),null)
    return data?validateOfficialFeatureIndex(data):null
  }
  async refresh(signal?:AbortSignal){
    return withProjectMutation(path.join(this.root,'catalog'),async()=>{
      await fs.mkdir(this.root,{recursive:true})
      const temp=path.join(this.root,'catalog-'+randomUUID()+'.pending')
      try{
        await verifiedDownload.download({sources:[{id:'official',label:'官方功能目录',url:new URL(OFFICIAL_FEATURE_INDEX,OFFICIAL_FEATURE_BASE).href}],destination:temp,maxBytes:1048576,timeoutMs:15000,retriesPerSource:1,signal,trackActivity:false})
        const data=validateOfficialFeatureIndex(JSON.parse(await fs.readFile(temp,'utf8')))
        signal?.throwIfAborted();await fs.rename(temp,path.join(this.root,'catalog.json'))
        return {count:data.features.length,generatedAt:data.generatedAt}
      }finally{await fs.rm(temp,{force:true})}
    })
  }
  async download(owner:string,id:string,signal:AbortSignal){
    const catalog=await this.catalog(),release=catalog?.features.find(r=>r.id===id)
    if(!release)throw Error('请先刷新官方目录，再选择扩展')
    const reason=platform(release)
    if(reason)throw Error(reason)
    const project=await this.workspace.project(owner),exports=await scopedFilePath(project.path,'exports')
    await fs.mkdir(exports,{recursive:true})
    const stage=await fs.mkdtemp(path.join(exports,'feature-')),file=path.join(stage,id+path.extname(release.path))
    try{
      await verifiedDownload.download({sources:[{id:'official',label:'官方功能包',url:new URL(release.path,OFFICIAL_FEATURE_BASE).href}],destination:file,expectedHash:{algorithm:'sha256',value:release.sha256},maxBytes:release.size,signal,timeoutMs:90000,retriesPerSource:1,trackActivity:false})
      if((await fs.stat(file)).size!==release.size)throw Error('下载大小与官方目录不一致')
      signal.throwIfAborted();return {artifact:await this.workspace.artifact(owner,file,true)}
    }finally{await fs.rm(stage,{force:true,recursive:true})}
  }
  private async inspect(owner:string,input:Input,catalog:OfficialFeatureIndex|null,signal?:AbortSignal){
    if(Boolean(input.source)===Boolean(input.artifactId))throw Error('请选择一个扩展包')
    const project=await this.workspace.project(owner)
    const file=input.artifactId?(await this.workspace.artifactFile(input.artifactId,owner)).file:await scopedFilePath(project.path,assertManagedPath(input.source!))
    const format=path.extname(file).slice(1).toLowerCase(),stat=await fs.lstat(file)
    if(!['mmfeature','mmstudio'].includes(format)||!stat.isFile()||stat.nlink!==1||stat.size>budget)throw Error('请选择 16 MiB 以内的扩展包')
    const stage=await fs.mkdtemp(path.join(this.root,'verify-')),copy=path.join(stage,'package.'+format)
    try{
      const bytes=await fs.readFile(file),sha256=bytesHash(bytes)
      if(bytes.length>budget||input.sha256&&input.sha256!==sha256)throw Error('扩展包已变化，请重新预览')
      await fs.writeFile(copy,bytes)
      const entries=await strictArchiveFingerprintInfo(copy,512,signal)
      if(entries.reduce((n,e)=>n+e.size,0)>budget)throw Error('展开大小超过手机扩展预算')
      const {manifest}=await prepareFeaturePlugin(copy)
      if((format==='mmstudio')!==Boolean(manifest.studios?.length))throw Error('扩展包后缀与清单不一致')
      const official=Boolean(catalog?.features.some(r=>r.id===manifest.id&&r.sha256===sha256&&r.version===manifest.version&&r.size===bytes.length))
      const record:Installed={id:manifest.id,name:manifest.name,version:manifest.version,format,sha256,bytes:bytes.length,enabled:true,official,dependencies:manifest.dependencies??[],pages:[...(manifest.views??[]),...(manifest.settings??[])].map(({id,label})=>({id,label})),permissions:permissions(manifest),hostCapabilities:manifest.hostCapabilities??[]}
      record.tools=standaloneTools(manifest,sha256)
      return {record,bytes}
    }finally{await fs.rm(stage,{recursive:true,force:true})}
  }
  async run(owner:string,input:Input,signal?:AbortSignal,surface:Surface='workbench'){
    await this.workspace.project(owner)
    return withProjectMutation(this.root,async()=>{
      await fs.mkdir(this.root,{recursive:true});signal?.throwIfAborted()
      const stateFile=path.join(this.root,'installed.json')
      const installed=await this.records()
      const catalog=await this.catalog()
      const blob=(r:RecordInfo)=>path.join(this.root,r.sha256+'.'+r.format)
      if(!this.checkedStorage){
        const live=new Set(installed.map(r=>path.basename(blob(r))))
        for(const entry of await fs.readdir(this.root,{withFileTypes:true})){
          const staleBlob=/^[a-f0-9]{64}\.mm(feature|studio)$/.test(entry.name)&&!live.has(entry.name)
          const pending=/^(installed\.json|[a-f0-9]{64}\.mm(feature|studio))\.[a-f0-9-]{36}$/.test(entry.name)
          if(entry.isFile()&&(staleBlob||pending))await fs.unlink(path.join(this.root,entry.name))
          if(entry.isDirectory()&&/^verify-[A-Za-z0-9]{6}$/.test(entry.name))await fs.rm(path.join(this.root,entry.name),{recursive:true})
        }
        this.checkedStorage=true
      }
      if(input.operation==='extension_catalog')return {installed:installed.map(publicRecord),generatedAt:catalog?.generatedAt??null,entries:(catalog?.features??[]).map(r=>({id:r.id,name:r.name,description:r.description,version:r.version,sha256:r.sha256,bytes:r.size,groups:r.groups,dependencies:r.dependencies,target:r.target??null,reason:platform(r)}))}
      if(input.operation==='extension_recommend'){
        if(!catalog)throw Error('请先刷新官方目录')
        const choices=input.recommendations??[]
        if(new Set(choices.map(r=>r.id)).size!==choices.length)throw Error('推荐项重复')
        return {recommendations:choices.map(({id,reason})=>{
          const release=catalog.features.find(r=>r.id===id)
          if(!release)throw Error('推荐的扩展不在官方目录')
          const local=installed.find(r=>r.id===id)
          return {id,name:release.name,version:release.version,reason,blocked:platform(release)||null,installed:!!local,enabled:local?.enabled??false,requiresInstallConfirmation:local?.sha256!==release.sha256,tools:local?.enabled?(local.tools??[]).filter(t=>t.surfaces.includes(surface)).map(t=>t.name):[]}
        })}
      }
      if(input.operation==='extension_inspect'||input.operation==='extension_install'){
        const {record,bytes}=await this.inspect(owner,input,catalog,signal)
        const current=installed.find(r=>r.id===record.id)
        const missing=record.dependencies.filter(id=>!installed.some(r=>r.id===id&&r.enabled))
        if(input.operation==='extension_inspect')return {record,previous:current?.sha256??null,missing}
        if(!input.confirmed||!input.sha256||!Object.hasOwn(input,'previous')||input.previous!==(current?.sha256??null))throw Error('安装状态已变化，请重新核对并确认')
        if(missing.length)throw Error('请先启用依赖 '+missing.join('、'))
        const retained=installed.filter(r=>r.id!==record.id)
        if(retained.length>=32||retained.reduce((n,r)=>n+r.bytes,bytes.length)>64*1048576)throw Error('本机扩展最多 32 个，总计 64 MiB')
        const declared=[...retained,record].flatMap(r=>r.tools??[])
        if(declared.length>64||Buffer.byteLength(JSON.stringify(declared))>256*1024)throw Error('本机独立工具目录超过容量，请先卸载不用的扩展')
        record.enabled=current?.enabled??true
        record.instance=randomUUID()
        remember(record,{owner,event:'install',status:'ok',at:new Date().toISOString()})
        if(record.dependencies.some(dep=>{
          const visit=(id:string,seen:Set<string>):boolean=>{if(id===record.id)return true;if(seen.has(id))return false;seen.add(id);return (retained.find(r=>r.id===id)?.dependencies??[]).some(child=>visit(child,seen))}
          return visit(dep,new Set())
        }))throw Error('扩展存在循环依赖')
        const target=blob(record),pending=target+'.'+randomUUID()
        try{
          await fs.writeFile(pending,bytes,{flag:'wx',mode:0o600})
          if(bytesHash(await fs.readFile(pending))!==record.sha256)throw Error('扩展包写入回读失败')
          signal?.throwIfAborted();await fs.rename(pending,target)
          try{await atomicJson(stateFile,[...retained,record])}catch(error){if(!current||blob(current)!==target)await fs.rm(target,{force:true});throw error}
        }finally{await fs.rm(pending,{force:true})}
        if(current){this.stop(current.id);if(blob(current)!==target)await fs.rm(blob(current),{force:true})}
        return {record:publicRecord(record)}
      }
      const current=installed.find(r=>r.id===input.extension)
      if(!current||input.sha256!==current.sha256)throw Error('扩展已变化，请刷新目录')
      if(input.operation==='extension_diagnostics'){
        const history=(current.history??[]).filter(row=>row.owner===owner).map(({owner,...event})=>event)
        const running=[...this.active.values()].filter(r=>r.id===current.id&&r.owner===owner).length
        return {extension:current.id,sha256:current.sha256,enabled:current.enabled,running,history}
      }
      if(input.operation==='extension_open'){
        if(!current.enabled||!current.pages.length)throw Error('此扩展没有已启用的页面')
        const existing=blob(current),bytes=await fs.readFile(existing)
        if(bytesHash(bytes)!==current.sha256)throw Error('已安装扩展文件损坏，请重新安装')
        const project=await this.workspace.project(owner),exports=await scopedFilePath(project.path,'exports')
        await fs.mkdir(exports,{recursive:true});const stage=await fs.mkdtemp(path.join(exports,'feature-'))
        try{const out=path.join(stage,current.id+'.'+current.format);await fs.writeFile(out,bytes);return {artifact:await this.workspace.artifact(owner,out,true)}}
        finally{await fs.rm(stage,{force:true,recursive:true})}
      }
      if(!input.confirmed)throw Error('请确认本机扩展管理操作')
      const users=installed.filter(r=>r.dependencies.includes(current.id)&&(input.operation==='extension_remove'||r.enabled))
      if((input.operation==='extension_remove'||input.enabled===false)&&users.length)throw Error('仍有扩展依赖此包 · '+users.map(r=>r.name).join('、'))
      if(input.operation==='extension_remove'){
        await atomicJson(stateFile,installed.filter(r=>r.id!==current.id));this.stop(current.id);await fs.rm(blob(current),{force:true});return {removed:true}
      }
      const restart=input.operation==='extension_restart'
      if(restart&&!current.enabled)throw Error('请先启用扩展')
      if(!restart&&(input.operation!=='extension_enable'||typeof input.enabled!=='boolean'))throw Error('无效的扩展管理操作')
      const enabled=restart||input.enabled===true
      if(enabled&&current.dependencies.some(id=>!installed.some(r=>r.id===id&&r.enabled)))throw Error('请先启用依赖')
      if(restart||current.enabled!==enabled){
        current.enabled=enabled;current.instance=randomUUID()
        remember(current,{owner,event:restart?'restart':enabled?'enable':'disable',status:'ok',at:new Date().toISOString()})
        await atomicJson(stateFile,installed);this.stop(current.id)
      }
      return {record:publicRecord(current)}
    })
  }
}
