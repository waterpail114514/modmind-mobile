import {randomUUID} from 'node:crypto'
export type ResourceKind='ai'|'build'|'game'|'decode'|'transfer'
const costs:Record<ResourceKind,{cpu:number;memory:number;slots:number}>={ai:{cpu:0,memory:128,slots:1},build:{cpu:2,memory:1024,slots:1},game:{cpu:2,memory:1024,slots:1},decode:{cpu:1,memory:192,slots:1},transfer:{cpu:0,memory:64,slots:1}}
type Entry={id:string;kind:ResourceKind;projectId:string;requirements:{cpu:number;memory:number;slots:number};state:'queued'|'running'|'completed'|'cancelled'|'timed-out';at:string;endedAt?:string}
/** One process-wide budget. Lightweight model I/O can call heavy tools without nesting a CPU lease. */
export class MobileCapacity {
  buildMemory=()=>1024
  private budget(){return {cpu:2,memory:Math.max(1536,Math.ceil(this.buildMemory()*1.25)+512),slots:4}}
  private active=new Map<string,Entry>()
  private history:Entry[]=[]
  private queue:Array<{entry:Entry;start():void}>=[]
  list(){return {budget:this.budget(),active:[...this.active.values()],queued:this.queue.map(v=>v.entry),history:this.history.slice(-32)}}
  private fits(entry:Entry){const used=[...this.active.values()].reduce((sum,e)=>{const c=e.requirements;return {cpu:sum.cpu+c.cpu,memory:sum.memory+c.memory,slots:sum.slots+c.slots}},{cpu:0,memory:0,slots:0}),c=entry.requirements,b=this.budget();return used.cpu+c.cpu<=b.cpu&&used.memory+c.memory<=b.memory&&used.slots+c.slots<=b.slots&&[...this.active.values()].filter(e=>e.kind===entry.kind).length<(entry.kind==='ai'?2:['build','game'].includes(entry.kind)?1:4)}
  private drain(){for(const item of [...this.queue])if(this.fits(item.entry)){this.queue.splice(this.queue.indexOf(item),1);item.start()}}
  async acquire(kind:ResourceKind,projectId:string,signal?:AbortSignal,timeoutMs=110000):Promise<()=>void>{
    signal?.throwIfAborted();if(this.queue.length>=16)throw Error('等待任务已满，请取消不需要的任务')
    const entry:Entry={id:randomUUID(),kind,projectId,requirements:{...costs[kind],...(kind==='build'?{memory:Math.ceil(this.buildMemory()*1.25)}:{})},state:'queued',at:new Date().toISOString()}
    return new Promise((resolve,reject)=>{
      let settled=false
      const finish=(state:Entry['state'])=>{if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);this.active.delete(entry.id);this.queue=this.queue.filter(v=>v.entry!==entry);entry.state=state;entry.endedAt=new Date().toISOString();this.history.push(entry);this.history=this.history.slice(-32);this.drain()}
      const abort=()=>{if(entry.state==='queued'){finish('cancelled');reject(signal?.reason??Error('任务已取消'))}}
      const timer=setTimeout(()=>{finish('timed-out');reject(Error('等待运行容量超时，请结束重任务后重试'))},timeoutMs)
      const start=()=>{clearTimeout(timer);entry.state='running';this.active.set(entry.id,entry);resolve(()=>finish(signal?.aborted?'cancelled':'completed'))}
      this.queue.push({entry,start});signal?.addEventListener('abort',abort,{once:true});this.drain()
    })
  }
  async run<T>(kind:ResourceKind,projectId:string,signal:AbortSignal|undefined,work:()=>Promise<T>){const release=await this.acquire(kind,projectId,signal);try{return await work()}finally{release()}}
}
