export const workLedgerPath='docs/modmind-work-ledger.json'
export const workLedgerKinds=[['requirement','需求'],['hypothesis','失败假设'],['evidence','交付证据']] as const
export const workLedgerStates=[['fact','事实'],['inference','推断'],['unverified','未验']] as const
export const workLedgerSources=[['reference','备注或引用'],['file','项目文件'],['task','本地任务']] as const

export interface WorkLedgerEntry {
  id:string
  kind:typeof workLedgerKinds[number][0]
  state:typeof workLedgerStates[number][0]
  text:string
  source:{kind:typeof workLedgerSources[number][0];value:string}
}
export interface WorkLedgerRecord extends WorkLedgerEntry {
  evidence?:{revision?:string;status?:string;artifactHashes?:string[]}
}
export interface WorkLedger {
  revision:string|null
  entries:WorkLedgerRecord[]
}

export const workLedgerEntrySchema={type:'object',additionalProperties:false,required:['id','kind','state','text','source'],properties:{
  id:{type:'string',pattern:'^[a-zA-Z0-9_-]{1,64}$'},kind:{enum:workLedgerKinds.map(([id])=>id)},state:{enum:workLedgerStates.map(([id])=>id)},
  text:{type:'string',minLength:1,maxLength:2000,pattern:'\\S'},source:{type:'object',additionalProperties:false,required:['kind','value'],properties:{
    kind:{enum:workLedgerSources.map(([id])=>id)},value:{type:'string',minLength:1,maxLength:512,pattern:'\\S'}
  }}
}}
