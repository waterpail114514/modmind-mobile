import type {FtbQuestBookFormat,FtbQuestDiagnostic} from '../../src/shared/types'
import type {FtbQuestChanges} from '../../feature-plugins/ftb-quests/src/main/ftbQuestBookService'

export const ftbChapterId={type:'string',pattern:'^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$)[a-z0-9]+(?:_[a-z0-9]+)*$',maxLength:56}
const ftbSource={type:'string',maxLength:256,pattern:'^chapters/[^/\\\\:\\x00-\\x1f]+\\.(?:[sS][nN][bB][tT]|[jJ][sS][oO][nN]5)$'}
export const ftbChapterReference={anyOf:[ftbChapterId,ftbSource]}
export const ftbSnbtSource={...ftbSource,pattern:'^chapters/[^/\\\\:\\x00-\\x1f]+\\.[sS][nN][bB][tT]$'}
const label={type:'string',minLength:1,maxLength:160}
const item={type:'string',maxLength:180,pattern:'^[a-z0-9_.-]+:[a-z0-9_./-]+$'}
const coordinate={type:'integer',minimum:-1024,maximum:1024}
const positive=(maximum:number)=>({type:'integer',minimum:1,maximum})
export const ftbObjectId={type:'string',pattern:'^[a-zA-Z0-9_-]+$',maxLength:64}
const boundedChanges=(items:object)=>({type:'array',minItems:1,maxItems:12,items})
export const ftbQuestChanges={type:'object',additionalProperties:false,minProperties:1,properties:{
  tasks:boundedChanges({type:'object',additionalProperties:false,required:['id','item'],properties:{id:ftbObjectId,item}}),
  rewards:boundedChanges({anyOf:[
    {type:'object',additionalProperties:false,required:['id','item','count'],properties:{id:ftbObjectId,item,count:positive(64)}},
    {type:'object',additionalProperties:false,required:['id','xp'],properties:{id:ftbObjectId,xp:positive(10000)}}
  ]}),
  dependencies:{type:'array',maxItems:24,uniqueItems:true,items:ftbObjectId}
}}
export type FtbQueuedEdit={chapterId:string;revision:string;questId:string;questChanges:FtbQuestChanges}
export const maxFtbQueuedEdits=12
export const ftbQueuedEdits={type:'array',minItems:1,maxItems:maxFtbQueuedEdits,items:{
  type:'object',additionalProperties:false,required:['chapterId','revision','questId','questChanges'],
  properties:{chapterId:ftbSnbtSource,revision:{type:'string',pattern:'^[a-f0-9]{64}$'},questId:ftbObjectId,questChanges:ftbQuestChanges}
}}
const task={type:'object',additionalProperties:false,required:['id','type','title'],properties:{id:ftbChapterId,type:{enum:['checkmark','item']},title:label,item},
  allOf:[{if:{properties:{type:{const:'item'}}},then:{required:['item']},else:{not:{required:['item']}}}]}
const reward={type:'object',additionalProperties:false,required:['id','type'],properties:{id:ftbChapterId,type:{enum:['item','xp']},item,count:positive(64),xp:positive(10000)},
  allOf:[{if:{properties:{type:{const:'item'}}},then:{required:['item'],not:{required:['xp']}},else:{required:['xp'],not:{anyOf:[{required:['item']},{required:['count']}]}}}]}
export const ftbChapterSchema={type:'object',additionalProperties:false,required:['chapterId','title','quests'],properties:{chapterId:ftbChapterId,title:label,quests:{
  type:'array',minItems:1,maxItems:24,items:{type:'object',additionalProperties:false,required:['id','title','tasks'],properties:{id:ftbChapterId,title:label,
    description:{type:'string',maxLength:2000},x:coordinate,y:coordinate,
    tasks:{type:'array',minItems:1,maxItems:12,items:task},rewards:{type:'array',maxItems:12,items:reward},
    dependencies:{type:'array',maxItems:12,uniqueItems:true,items:ftbChapterId}
  }}
}}}

type FtbObjectView={id:string;type:string;item?:string}
export type FtbChapterSummary={source:string;path:string;sha256:string;id:string;title:string;quests:number}
export type FtbChapterDetail=Omit<FtbChapterSummary,'quests'>&{quests:{
  id:string;title:string;description:string;x:number;y:number;dependencies:string[];icon?:string;
  tasks:(FtbObjectView&{title?:string})[];rewards:(FtbObjectView&{count?:number;xp?:number})[];
}[]}
export type FtbChapterDiagnostic=FtbQuestDiagnostic&{source?:string;path?:string}
type FtbReadBase={root:string;format:FtbQuestBookFormat;diagnostics:FtbChapterDiagnostic[];runtime:{state:string;missing:string[]}}
export type FtbChapterList=FtbReadBase&{chapters:FtbChapterSummary[]}
export type FtbChapterRead=FtbReadBase&{chapter:FtbChapterDetail}
