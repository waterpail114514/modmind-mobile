import Ajv from 'ajv'
import type {MobileWorkspace} from './workspace'
import {workLedgerEntrySchema,workLedgerPath,type WorkLedger,type WorkLedgerEntry,type WorkLedgerRecord} from '../shared/workLedger'

const hash={type:'string',pattern:'^[a-f0-9]{64}$'}
const validate=new Ajv().compile<WorkLedgerRecord[]>({type:'array',maxItems:64,items:{...workLedgerEntrySchema,properties:{...workLedgerEntrySchema.properties,evidence:{
  type:'object',additionalProperties:false,properties:{revision:hash,status:{enum:['completed','failed','cancelled','interrupted']},artifactHashes:{type:'array',maxItems:4,items:hash}}
}}}})

export async function readWorkLedger(workspace:MobileWorkspace,projectId:string):Promise<WorkLedger> {
  const document=await workspace.read(projectId,workLedgerPath)
  if(!document.exists)return {revision:null,entries:[]}
  const stored=JSON.parse(document.content)
  const entries:unknown=stored?.entries
  if(stored?.version!==1||!validate(entries)||new Set(entries.map(entry=>entry.id)).size!==entries.length){
    throw Error('项目台账格式无效，请查看或恢复原文件')
  }
  return {revision:document.revision,entries}
}

export async function saveWorkLedger(workspace:MobileWorkspace,projectId:string,revision:string|null,entry:WorkLedgerEntry):Promise<WorkLedger> {
  const ledger=await readWorkLedger(workspace,projectId)
  if(ledger.revision!==revision)throw Error('项目台账已变化，草稿已保留，请刷新后重试')
  const current=ledger.entries.find(item=>item.id===entry.id)
  if(!current&&ledger.entries.length>=64)throw Error('一个项目最多保存 64 条台账记录')
  const value=entry.source.value.trim(),source={kind:entry.source.kind,value}
  const record:WorkLedgerRecord={...entry,text:entry.text.trim(),source}
  if(source.kind==='file'){
    if(value===workLedgerPath)throw Error('台账不能引用自身')
    const file=await workspace.read(projectId,value,0,true)
    if(!file.exists||!file.revision)throw Error('项目文件来源不存在')
    record.evidence={revision:file.revision}
  }else if(source.kind==='task'){
    const task=workspace.taskList(projectId).tasks.find(task=>task.id===value)
    if(!task||task.status==='running')throw Error('选择当前项目已结束的任务')
    record.evidence={status:task.status,artifactHashes:task.artifacts.slice(0,4).map(artifact=>artifact.sha256)}
  }else if(record.kind==='evidence'&&record.state==='fact')throw Error('交付事实需要已结束任务或项目文件来源')
  const entries=current?ledger.entries.map(item=>item.id===entry.id?record:item):[...ledger.entries,record]
  const content=JSON.stringify({version:1,entries},null,2)+'\n'
  if(Buffer.byteLength(content)>256*1024)throw Error('台账超过 256 KiB，请缩短记录')
  const saved=await workspace.save(projectId,{path:workLedgerPath,revision,content})
  return {revision:saved.revision,entries}
}
