import {promises as fs} from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'

export interface MobileJob {id:string;projectId?:string;title:string;status:'running'|'completed'|'failed'|'cancelled'|'interrupted';phase:string;startedAt:string;endedAt?:string;result?:any;error?:string}
export class MobileJobs {
  resource?:<T>(projectId:string,signal:AbortSignal,work:()=>Promise<T>)=>Promise<T>
  readonly limit = 32
  private values=new Map<string,MobileJob>()
  private controllers=new Map<string,AbortController>()
  private operations=new Map<string,Promise<void>>()
  async close(){for(const controller of this.controllers.values())controller.abort(Error('本地环境正在停止'));await Promise.allSettled([...this.operations.values()])}
  private tail=Promise.resolve()
  constructor(private root:string){}
  async initialize(){
    await fs.mkdir(this.root,{recursive:true})
    const saved:MobileJob[]=await fs.readFile(path.join(this.root,'jobs.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return[];throw e})
    let interrupted = false
    for (const job of saved.slice(-this.limit)) {
      if (job.status === 'running') {
        interrupted = true
        this.values.set(job.id, { ...job, status: 'interrupted', phase: '上次操作已中断，请检查后重试', endedAt: new Date().toISOString() })
      } else this.values.set(job.id, job)
    }
    if (interrupted) await this.persist().catch(error => {
      // Keep the in-memory recovery state available when storage is exhausted.
      if (error.code !== 'ENOSPC' && error.code !== 'EDQUOT') throw error
    })
  }
  get busy(){return this.controllers.size>0}
  private persist(){const data=JSON.stringify([...this.values.values()].slice(-this.limit));this.tail=this.tail.catch(()=>{}).then(async()=>{const file=path.join(this.root,'jobs.json');await fs.writeFile(file+'.pending',data);await fs.rename(file+'.pending',file)});return this.tail}
  list(projectId?:string){return [...this.values.values()].filter(j=>!projectId||j.projectId===projectId).reverse().slice(0,this.limit)}
  read(id:string,projectId?:string){const value=this.values.get(id);if(!value||projectId&&value.projectId!==projectId)throw Error('操作记录不属于当前项目');return value}
  async cancel(id:string,projectId?:string){const job=this.read(id,projectId);this.controllers.get(id)?.abort(Error('用户已取消'));return job}
  async start(title:string,projectId:string|undefined,work:(signal:AbortSignal,phase:(text:string)=>void)=>Promise<any>){
    if(this.busy)throw Error('已有文件或下载操作进行中，请等待或取消')
    const controller=new AbortController(),job:MobileJob={id:randomUUID(),projectId,title,status:'running',phase:title,startedAt:new Date().toISOString()}
    this.values.set(job.id,job);this.controllers.set(job.id,controller)
    try { await this.persist() }
    catch (error) { this.values.delete(job.id); this.controllers.delete(job.id); throw error }
    while(this.values.size>this.limit){const old=[...this.values.values()].find(v=>v.status!=='running');if(!old)break;this.values.delete(old.id)}
    const operation = (async () => {
      try {
        const execute=()=>work(controller.signal, text => { job.phase = text.slice(0, 160) })
        job.result = await (this.resource?this.resource(projectId??'',controller.signal,execute):execute())
        job.status = 'completed'
        job.phase = '已完成'
      } catch (error) {
        job.status = controller.signal.aborted ? 'cancelled' : 'failed'
        job.error = error instanceof Error ? error.message : String(error)
        job.phase = job.status === 'cancelled' ? '已取消' : '未完成'
      } finally {
        job.endedAt = new Date().toISOString()
        this.controllers.delete(job.id)
        try { await this.persist() }
        catch { job.phase += '（记录暂未写入磁盘）' }
      }
    })()
    this.operations.set(job.id,operation)
    void operation.finally(()=>this.operations.delete(job.id)).catch(()=>{})
    return {...job}
  }
}
