import {createHash} from 'node:crypto'
import {bundledVanillaItems} from '../../feature-plugins/item-editor/src/main/itemCatalogBundled'
import {inspectResourcePack,projectResourceRoots,readResourcePackBytes} from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import {inheritJavaModel,javaModelTextureReference,modelObject} from '../../src/main/javaModelPreview'
import type {ProjectInfo} from '../../src/shared/types'
import {catalogVersions,type ItemReference} from '../shared/itemCatalog'
import {resourcePackLimits} from './resourcePacks'
import {decodeResourcePng,resourcePngPreview} from './resourcePng'

const generatedParents=new Set(['minecraft:builtin/generated','minecraft:item/generated','minecraft:item/handheld','minecraft:item/handheld_rod'])
const pngCache=new Map<string,ReturnType<typeof resourcePngPreview>>()
const resourceId=/^[a-z0-9_.-]+:[a-z0-9_.\/-]+$/
const qualified=(reference:string)=>reference.includes(':')?reference:'minecraft:'+reference
const absent=(error:unknown)=>(error as NodeJS.ErrnoException)?.code==='ENOENT'||(error instanceof Error&&error.message.startsWith('Resource missing: '))
function asset(reference:string,kind:'models'|'textures'){
  const id=qualified(reference),[namespace,name]=id.split(':')
  if(!resourceId.test(id)||!name.split('/').every(value=>value&&value!=='.'&&value!=='..'))throw Error('资源引用路径无效')
  return `assets/${namespace}/${kind}/${name}.${kind==='models'?'json':'png'}`
}

export async function mobileItemReference(project:ProjectInfo,input:{itemId:string;version?:string;packId?:string},signal?:AbortSignal):Promise<ItemReference>{
  const id=input.itemId,version=input.version??project.minecraftVersion
  const [namespace,key]=id.split(':')
  const modelPath=asset(`${namespace}:item/${key}`,'models')
  const item=namespace==='minecraft'&&catalogVersions.some(value=>value===version)?bundledVanillaItems(version)?.find(value=>value.id===key):undefined
  const result:ItemReference={id,version,item,displayName:item?.name,nameSource:item?'bundled':undefined,diagnostics:[]}
  const packs=input.packId?[input.packId]:projectResourceRoots(project).map(value=>'project:'+value)
  for(const packId of packs){
    signal?.throwIfAborted()
    const read=async(file:string,maximum:number)=>{
      signal?.throwIfAborted()
      const bytes=await readResourcePackBytes(project,packId,file,maximum)
      signal?.throwIfAborted()
      if(bytes.length>maximum)throw Error('资源文件超出手机预览容量')
      return bytes
    }
    const document=async(file:string)=>modelObject(JSON.parse((await read(file,64*1024)).toString('utf8')))
    let source=modelPath
    let blockTexture=false
    try{
      if(input.packId?.startsWith('installed:')&&/\.zip$/i.test(input.packId))await inspectResourcePack(project,packId,{...resourcePackLimits,signal})
      if(!result.displayName&&namespace!=='minecraft'){
        const nameKey=`item.${namespace}.${key}`
        for(const locale of ['zh_cn','en_us']){
          const language=await document(`assets/${namespace}/lang/${locale}.json`).catch(()=>undefined)
          signal?.throwIfAborted()
          const name=language?.[nameKey]
          if(typeof name==='string'&&name.trim()&&name.length<=160){
            result.displayName=name;result.nameSource='project';break
          }
        }
      }
      const rootModel=await document(modelPath).catch(reason=>{if(absent(reason))return undefined;throw reason})
      if(rootModel){
        let textureLayer=''
        const model=await inheritJavaModel(rootModel,async parent=>{
          const reference=qualified(parent)
          if(generatedParents.has(reference)){textureLayer='layer0';return {}}
          if(reference==='minecraft:block/cube_all'){textureLayer='all';return {}}
          source=asset(reference,'models')
          return document(source)
        })
        if(!textureLayer||model.loader||model.elements?.length||model.overrides?.length){
          result.diagnostics.push({code:'unsupported',message:'此模型需要更多渲染信息，当前可查看原模型',packId,path:modelPath})
          continue
        }
        const texture=javaModelTextureReference('#'+textureLayer,modelObject(model.textures))
        blockTexture=textureLayer==='all'
        source=asset(texture,'textures')
      }else source=asset(`${namespace}:item/${key}`,'textures')
      const png=await read(source,1024*1024)
      const sha256=createHash('sha256').update(png).digest('hex')
      let icon=pngCache.get(sha256)
      if(!icon){
        icon=resourcePngPreview(decodeResourcePng(png),32)
        pngCache.set(sha256,icon)
        if(pngCache.size>48)pngCache.delete(pngCache.keys().next().value!)
      }
      const {dataUrl,...size}=icon
      result.dataUrl=dataUrl
      result.icon={...size,sha256,packId,path:source,modelPath:rootModel?modelPath:undefined,...(blockTexture?{blockTexture:true}:{})}
      return result
    }catch(reason){
      signal?.throwIfAborted()
      result.diagnostics.push({code:absent(reason)?'missing':'unreadable',message:absent(reason)?'当前来源缺少本地模型或贴图':'当前来源的模型或贴图无法读取',packId,path:source})
    }
  }
  if(!result.diagnostics.length)result.diagnostics.push({code:'missing',message:'当前项目没有可用的本地图标来源'})
  return result
}
