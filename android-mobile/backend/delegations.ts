import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {moduleProject} from './packModules'
import type {ProjectInfo} from '../../src/shared/types'
import type {Project} from '../src/types'
import type {MobileWorkspace} from './workspace'
import type {MobileAi} from './ai'
import type {MobileTransactions} from './transactions'
type Status='running'|'completed'|'failed'|'cancelled'|'interrupted'|'applied'
type Delegation={id:string;projectId:string;targetProjectId:string;module?:string;childProjectId?:string;conversationId?:string;turnId?:string;prompt:string;engine:string;inputRevision:string;childRevision?:string;status:Status;at:string;endedAt?:string;error?:string;transactionId?:string;summary?:string}
const digest=(value:Buffer)=>createHash('sha256').update(value).digest('hex')
export class MobileDelegations {
  private file:string;private values:Delegation[]=[];private tail=Promise.resolve();private operation?:Promise<void>;private starting=false;private closed=false
  get busy(){return this.starting||Boolean(this.values.find(v=>v.status==='running'))}
  owns(projectId:string){return this.values.some(value=>value.childProjectId===projectId&&value.status==='running')}
  constructor(private workspace:MobileWorkspace,private ai:MobileAi,private transactions:MobileTransactions){this.file=path.join(workspace.options.root,'delegations.json')}
  private save(){const data=JSON.stringify(this.values);return this.tail=this.tail.catch(()=>{}).then(async()=>{await fs.writeFile(this.file+'.pending',data);await fs.rename(this.file+'.pending',this.file)})}
  async initialize(){this.values=await fs.readFile(this.file,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return [];throw e});for(const value of this.values)if(value.status==='running'){value.status='interrupted';value.error='上次委派中断，副本与已有记录保留';value.endedAt=new Date().toISOString()}await this.save()}
  list(projectId:string){return this.values.filter(v=>v.projectId===projectId).slice().reverse()}
  private read(projectId:string,id:string){const value=this.values.find(v=>v.id===id&&v.projectId===projectId);if(!value)throw Error('委派记录不属于当前项目');return value}
  async preview(projectId:string,input:any){
    await this.workspace.project(projectId);const target=await this.workspace.project(input.targetProjectId??projectId)
    if(target.mobileDraft)throw Error('请先初始化目标工程')
    let source:ProjectInfo & {id:string}=target,module:any
    if(input.module){const modules=(await this.workspace.modules(target.id)).modules;module=modules.find((v:any)=>v.namespace===input.module);if(!module)throw Error('目标项目没有此模块');source={...target,...await moduleProject(target,module),id:target.id}}
    if(!['mod','server-plugin','modpack'].includes(source.kind??''))throw Error('目标类型尚未适配')
    const snapshot=await this.transactions.scan(target.id)
    const prefix=input.module?'modules/'+input.module+'/':''
    const files=snapshot.files.filter(file=>(!prefix||file.path.startsWith(prefix))&&!['mobile.project.json','modmind.project.json'].includes(file.path.slice(prefix.length)))
    if(files.length>1024||files.reduce((n,f)=>n+f.bytes,0)>32*1024*1024)throw Error('委派副本最多 1024 个文件、32 MiB；请委派更小的模块')
    return {projectId,targetProjectId:target.id,targetName:target.name,module:input.module,inputRevision:snapshot.revision,files:files.map(f=>({...f,targetPath:f.path.slice(prefix.length)})),source,mode:'reviewed-copy',context:'子任务使用独立副本与新对话；原工程在确认交付前保持原状。'}
  }
  async start(projectId:string,input:any){
    if(this.closed||this.busy)throw Error('已有委派任务运行，请等待或取消')
    if(this.values.length>=16)throw Error('委派记录已达 16 条，请先归档不再需要的记录')
    this.starting=true
    let value:Delegation|undefined
    try{
      const plan=await this.preview(projectId,input);if(plan.inputRevision!==input.revision)throw Error('委派目标已变化，请重新预览')
      const controller=new AbortController(),stage=path.join(this.workspace.options.root,'delegation-staging',randomUUID());await fs.mkdir(path.dirname(stage),{recursive:true})
      const clone=await this.workspace.create({name:'委派 · '+plan.targetName,namespace:plan.source.namespace,kind:plan.source.kind as Project['kind'],minecraftVersion:plan.source.minecraftVersion,loader:plan.source.loader},{staging:stage,signal:controller.signal,seed:async(directory)=>{
        for(const file of plan.files){const data=await fs.readFile(await scopedFilePath(plan.source.path,file.targetPath));if(digest(data)!==file.sha256)throw Error('复制期间目标已变化');const target=await scopedFilePath(directory,file.targetPath);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,data)}
      }})
      const document:any=await this.ai.operate({operation:'create',projectId:clone.id,surface:'workspace'})
      value={id:randomUUID(),projectId,targetProjectId:plan.targetProjectId,module:input.module,childProjectId:clone.id,conversationId:document.id,prompt:input.prompt,engine:input.engine??'codex-native',inputRevision:plan.inputRevision,status:'running',at:new Date().toISOString()};this.values.push(value);await this.save()
      const accepted:any=await this.ai.operate({operation:'send',projectId:clone.id,conversationId:document.id,content:'这是用户确认的委派任务。仅在当前副本执行，完成后说明实际修改、验证和剩余事项。\n\n'+input.prompt,engine:value.engine,capabilities:input.capabilities})
      value.turnId=accepted.turnId;await this.save();const task=value
      this.operation=this.ai.waitForTurn().then(async()=>{
        const history:any=await this.ai.operate({operation:'read',projectId:clone.id,conversationId:document.id,tail:true})
        const answers=history.events.filter((e:any)=>e.turnId===task.turnId&&e.kind==='output'&&e.payload.kind==='answer')
        if(task.status==='cancelled')return
        task.status=answers.length?'completed':'failed';task.summary=answers.map((e:any)=>e.payload.content).join('\n').slice(-12000);task.error=answers.length?undefined:history.events.filter((e:any)=>e.turnId===task.turnId&&e.kind==='output'&&e.payload.kind==='warning').map((e:any)=>e.payload.content).join('\n').slice(-4000)||'子任务结束，未产生交付回复'
        task.childRevision=(await this.transactions.scan(clone.id)).revision;task.endedAt=new Date().toISOString();await this.save()
      }).catch(async error=>{task.status='failed';task.error=(error as Error).message;task.endedAt=new Date().toISOString();await this.save()})
      return {...value}
    }catch(error){if(value){value.status='failed';value.error=(error as Error).message;await this.save()}throw error}finally{this.starting=false}
  }
  async cancel(projectId:string,id:string){const value=this.read(projectId,id);if(value.status!=='running')return value;value.status='cancelled';value.endedAt=new Date().toISOString();await this.ai.close();await this.operation;await this.save();return value}
  async changes(projectId:string,id:string){
    const value=this.read(projectId,id);if(value.status==='applied')return {task:value,applied:true,files:[]}
    if(value.status!=='completed'||!value.childProjectId)throw Error('请先等待子任务完成')
    const target=await this.transactions.scan(value.targetProjectId),child=await this.transactions.scan(value.childProjectId)
    if(target.revision!==value.inputRevision)throw Error('目标工程已有新修改，请到委派副本逐项合入')
    if(child.revision!==value.childRevision)throw Error('交付副本已变化，请回读子任务并重新委派')
    const prefix=value.module?'modules/'+value.module+'/':'',before=new Map(target.files.map(f=>[f.path,f])),after=new Map(child.files.filter(f=>!['mobile.project.json','modmind.project.json'].includes(f.path)).map(f=>[prefix+f.path,f]))
    const files:Array<{path:string;kind:'add'|'replace'|'remove';sha256?:string}>=[]
    for(const [file,current]of after)if(before.get(file)?.sha256!==current.sha256)files.push({path:file,kind:before.has(file)?'replace':'add',sha256:current.sha256})
    for(const file of target.files)if((!prefix||file.path.startsWith(prefix))&&!['mobile.project.json','modmind.project.json'].includes(file.path.slice(prefix.length))&&!after.has(file.path))files.push({path:file.path,kind:'remove'})
    return {task:value,revision:target.revision,childRevision:child.revision,files}
  }
  async apply(projectId:string,input:any,signal?:AbortSignal){
    const preview=await this.changes(projectId,input.taskId);if(preview.applied)return {applied:true,transactionId:preview.task.transactionId}
    if(preview.revision!==input.revision||preview.childRevision!==input.childRevision)throw Error('交付预览已变化')
    const task=preview.task,target=await this.workspace.project(task.targetProjectId),child=await this.workspace.project(task.childProjectId!),prefix=task.module?'modules/'+task.module+'/':''
    const receipt=await this.transactions.apply(target.id,'合入委派任务 '+task.id.slice(0,8),input.revision,signal,async()=>{
      for(const file of preview.files){signal?.throwIfAborted();const destination=await scopedFilePath(target.path,file.path);if(file.kind==='remove')await fs.rm(destination,{force:true});else{const bytes=await fs.readFile(await scopedFilePath(child.path,file.path.slice(prefix.length)));if(digest(bytes)!==file.sha256)throw Error('交付文件已变化');await fs.mkdir(path.dirname(destination),{recursive:true});await fs.writeFile(destination,bytes)}}return {files:preview.files}
    });task.status='applied';task.transactionId=receipt.transactionId;await this.save();return receipt
  }
  async archive(projectId:string,id:string){const value=this.read(projectId,id);if(value.status==='running')throw Error('请先取消运行中的委派');this.values=this.values.filter(v=>v!==value);await this.save();return {archived:true,childProjectId:value.childProjectId,detail:'副本和对话保留，可在项目列表管理'} }
  async close(){this.closed=true;await this.ai.close();await this.operation;await this.save()}
}
