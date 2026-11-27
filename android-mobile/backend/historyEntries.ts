import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
export class MobileHistoryEntries {
  constructor(private root:string){}
  private file(projectPath:string,conversationId:string){return path.join(this.root,createHash('sha256').update(path.resolve(projectPath)).digest('hex'),createHash('sha256').update(conversationId).digest('hex')+'.json')}
  async read(projectPath:string,conversationId:string,generation:number):Promise<string[]>{const value=await fs.readFile(this.file(projectPath,conversationId),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e});return value?.generation===generation&&Array.isArray(value.turns)?value.turns.slice(0,256):[]}
  async set(projectPath:string,conversationId:string,generation:number,turnId:string,hidden:boolean){const turns=new Set(await this.read(projectPath,conversationId,generation));if(hidden)turns.add(turnId);else turns.delete(turnId);if(turns.size>256)throw Error('此对话已收起 256 轮，请先整理对话');const file=this.file(projectPath,conversationId),temporary=file+'.'+randomUUID()+'.tmp';await fs.mkdir(path.dirname(file),{recursive:true});try{await fs.writeFile(temporary,JSON.stringify({generation,turns:[...turns]}));await fs.rename(temporary,file)}finally{await fs.rm(temporary,{force:true})}return {hiddenTurns:[...turns]}}
}
