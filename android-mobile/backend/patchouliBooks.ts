import {listPatchouliBookSources,readPatchouliBookSource,writePatchouliBook} from '../../feature-plugins/modpack-content/src/main/modpackContentService'
import {readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {patchouliLocalePattern,patchouliSourceIdPattern,type PatchouliBookInput} from '../../src/shared/patchouli'
import type {ProjectInfo} from '../../src/shared/types'

export const patchouliBookId={type:'string',pattern:patchouliSourceIdPattern}
export const patchouliBookLocale={type:'string',pattern:patchouliLocalePattern}
const label={type:'string',minLength:1,maxLength:180}
const text={type:'string',maxLength:24000}
const icon={type:'string',maxLength:180,pattern:'^[a-z0-9_.-]+:[a-z0-9_./-]+$'}
const raw={type:'object'}
const entry={type:'object',additionalProperties:false,required:['id','name','icon','text'],properties:{
  id:patchouliBookId,name:label,icon,text,raw,
  pages:{type:'array',maxItems:48,items:{type:'object',required:['type'],properties:{type:{type:'string',minLength:1,maxLength:128}}}}
}}
const category={type:'object',additionalProperties:false,required:['id','name','icon','entries'],properties:{
  id:patchouliBookId,name:label,icon,description:text,raw,entries:{type:'array',maxItems:48,items:entry}
}}
export const patchouliBookSchema={type:'object',additionalProperties:false,required:['bookId','name','landingText','categories'],properties:{
  bookId:patchouliBookId,locale:patchouliBookLocale,namespace:patchouliBookId,name:label,landingText:text,baseline:{type:'string',pattern:'^[a-f0-9]{64}$'},raw,
  categories:{type:'array',maxItems:32,items:category}
}}

const limits={maxFileBytes:48*1024,maxBytes:128*1024,maxFiles:96,maxDepth:3}

export async function listMobilePatchouliBooks(project:ProjectInfo,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const result=await listPatchouliBookSources(project,signal)
    const manifest=await readModpackManifest(project)
    const modNames=manifest.mods.map(item=>item.fileName.toLowerCase().replace(/[^a-z0-9]/g,''))
    return {...result,runtime:{state:'untested',missing:['patchouli','kubejs'].filter(id=>!modNames.some(name=>name.includes(id)))}}
  })
}

export function readMobilePatchouliBook(project:ProjectInfo,bookId:string,locale:string,namespace=project.namespace,signal?:AbortSignal) {
  return withProjectMutation(project.path,()=>readPatchouliBookSource({...project,namespace},bookId,locale,{...limits,signal}))
}

export function saveMobilePatchouliBook(project:ProjectInfo,input:PatchouliBookInput,signal?:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const locale=input.locale??'en_us'
    const namespace=input.namespace??project.namespace
    if(namespace!==project.namespace&&!input.baseline)throw Error('请先打开此命名空间中已有的指南书')
    if(input.raw?.use_resource_pack===false)throw Error('此书使用外部书籍格式，请在项目文件中查看原内容')
    const source={...project,namespace}
    const paths=await writePatchouliBook(source,{...input,locale},{...limits,signal})
    const book=await readPatchouliBookSource(source,input.bookId,locale,limits)
    return {paths,book}
  })
}
