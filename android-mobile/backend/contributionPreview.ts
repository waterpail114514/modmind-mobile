import {promises as fs} from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import type {ContributionMetric} from '../../src/shared/contributions'

const features=new Set(['project.create','file.save','build.project'])
const durations:ContributionMetric['duration'][]=['<100ms','<1s','<10s','<60s','>=60s']
type Day={day:string;metrics:ContributionMetric[]}
type Preview={enabled:boolean;days:Day[]}

function prune(days:Day[],now:number):Day[]{
  const cutoff=new Date(now-6*86400000).toISOString().slice(0,10),today=new Date(now).toISOString().slice(0,10)
  return days.filter(d=>d.day>=cutoff&&d.day<=today).slice(-7)
}

export class MobileContributionPreview{
  private enabled=false
  private epoch=0
  private days:Day[]=[]
  private pending=Promise.resolve()
  private readonly file:string
  constructor(root:string){this.file=path.join(root,'contribution-local-preview.json')}
  async initialize(){
    try{
      const stat=await fs.lstat(this.file)
      if(!stat.isFile()||stat.size>131072)return
      const saved=JSON.parse(await fs.readFile(this.file,'utf8'))
      if(saved.mode!=='local-preview-v1'||!Array.isArray(saved.days)||saved.days.length>7)return
      const days:Day[]=[]
      for(const item of saved.days){
        if(typeof item.day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(item.day)||!Array.isArray(item.metrics)||item.metrics.length>40)return
        const metrics:ContributionMetric[]=[]
        for(const row of item.metrics){
          if(!features.has(row.feature)||!durations.includes(row.duration)||!['returned','failed'].includes(row.outcome)||
            !Number.isSafeInteger(row.count)||row.count<1||row.count>1000000)return
          metrics.push({feature:row.feature,outcome:row.outcome,duration:row.duration,count:row.count})
        }
        days.push({day:item.day,metrics})
      }
      this.days=prune(days,Date.now());this.enabled=true
    }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')this.enabled=false}
  }
  private queue<T>(action:()=>Promise<T>):Promise<T>{
    const running=this.pending.then(action)
    this.pending=running.then(()=>undefined,()=>undefined)
    return running
  }
  private async persist(days:Day[]){
    const temporary=this.file+'.'+randomUUID()
    try{await fs.writeFile(temporary,JSON.stringify({mode:'local-preview-v1',days}),{flag:'wx',mode:0o600});await fs.rename(temporary,this.file)}
    finally{await fs.rm(temporary,{force:true})}
  }
  async read():Promise<Preview>{
    await this.pending
    return {enabled:this.enabled,days:this.enabled?structuredClone(prune(this.days,Date.now())):[]}
  }
  async toggle(enabled:boolean){
    await this.queue(async()=>{
      if(enabled===this.enabled&&enabled)return
      if(enabled)await this.persist([])
      else await fs.rm(this.file,{force:true})
      this.days=[];this.enabled=enabled;this.epoch++
    })
    return this.read()
  }
  begin(action:string,operation:unknown){
    if(!this.enabled)return
    const feature=action==='create'?'project.create':action==='write'&&operation==='save'?'file.save':
      action==='task'&&operation==='build'?'build.project':undefined
    if(!feature)return
    const started=performance.now(),epoch=this.epoch
    return (outcome:'returned'|'failed')=>{
      const elapsed=performance.now()-started,now=Date.now()
      const duration=durations[elapsed<100?0:elapsed<1000?1:elapsed<10000?2:elapsed<60000?3:4]
      return this.queue(async()=>{
        if(!this.enabled||epoch!==this.epoch)return
        const days=structuredClone(prune(this.days,now)),day=new Date(now).toISOString().slice(0,10)
        let bucket=days.find(d=>d.day===day)
        if(!bucket){bucket={day,metrics:[]};days.push(bucket)}
        const row=bucket.metrics.find(m=>m.feature===feature&&m.outcome===outcome&&m.duration===duration)
        if(row)row.count=Math.min(1000000,row.count+1)
        else bucket.metrics.push({feature,outcome,duration,count:1})
        await this.persist(days);this.days=days
      })
    }
  }
}
