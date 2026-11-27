import {createHash} from 'node:crypto'
import {inspectResourcePack,readResourcePackBytes} from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import {inheritJavaModel,javaModelTextureReference,modelObject} from '../../src/main/javaModelPreview'
import type {ProjectInfo} from '../../src/shared/types'
import type {ResourceModelPreview,ResourceThumbnailPreview} from '../shared/resourcePreview'
import {resourceAsset} from './resourcePackReferences'
import {resourcePackLimits} from './resourcePacks'
import {decodeResourcePng,resourcePngPreview} from './resourcePng'

const maxTextureBytes=4*1024*1024
const maxJsonBytes=256*1024
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const faces=new Set(['north','south','east','west','up','down'])
const generatedParents=new Set(['minecraft:builtin/generated','minecraft:item/generated','minecraft:item/handheld','minecraft:item/handheld_rod'])
const qualified=(reference:string)=>reference.includes(':')?reference:'minecraft:'+reference

export async function mobileResourceThumbnail(project:ProjectInfo,packId:string,file:string):Promise<ResourceThumbnailPreview> {
  if(file!=='pack.png'&&!/^(?:[a-z0-9_.-]+\/)?assets\/[a-z0-9_.-]+\/[a-z0-9_.\/-]+\.png$/i.test(file))throw Error('只预览当前资源包中的 PNG')
  const bytes=await readResourcePackBytes(project,packId,file,maxTextureBytes)
  const image=decodeResourcePng(bytes)
  return {...resourcePngPreview(image,32),sourceWidth:image.width,sourceHeight:image.height,sha256:digest(bytes)}
}

export async function mobileResourceModelPreview(project:ProjectInfo,packId:string,file:string,signal?:AbortSignal):Promise<ResourceModelPreview> {
  const asset=resourceAsset(file)
  if(asset?.kind!=='models')throw Error('请选择当前资源包内的 Java 模型')
  const pack=await inspectResourcePack(project,packId,resourcePackLimits)
  const available=new Set(pack.files.map(entry=>entry.path))
  if(!available.has(file))throw Error('模型不在当前资源包中')
  const result:ResourceModelPreview={layers:[],references:[],textures:[],warnings:[]}
  const references=new Set<string>()
  const resourcePath=(reference:string,kind:'models'|'textures')=>{
    const [namespace,name,...extra]=qualified(reference).split(':')
    if(extra.length||!/^[a-z0-9_.-]+$/.test(namespace)||!name?.split('/').every(part=>/^[a-z0-9_.-]+$/.test(part)&&part!=='.'&&part!=='..'))throw Error('模型引用路径无效')
    const key=`assets/${namespace}/${kind}/${name}.${kind==='models'?'json':'png'}`
    const overlay=asset.layer&&asset.layer+'/'+key
    return overlay&&available.has(overlay)?overlay:available.has(key)?key:undefined
  }
  const read=(target:string,max:number)=>{signal?.throwIfAborted();return readResourcePackBytes(project,packId,target,max)}
  const document=async(target:string)=>modelObject(JSON.parse((await read(target,maxJsonBytes)).toString('utf8')))
  let generated=false,custom=false
  const visited=new Set([file])
  const model=await inheritJavaModel(await document(file),async reference=>{
    const target=resourcePath(reference,'models')
    if(target){
      if(visited.has(target))throw Error('模型父级循环')
      visited.add(target);references.add(target)
      return document(target)
    }
    if(generatedParents.has(qualified(reference)))generated=true
    else if(qualified(reference)==='minecraft:builtin/entity')custom=true
    else result.warnings.push('当前资源包缺少父模型：'+reference)
    return {}
  })
  const elements=Array.isArray(model.elements)?model.elements:[]
  if(elements.length>512)throw Error('模型超过 512 个预览部件')
  const definitions=modelObject(model.textures)
  const layers=Object.keys(definitions).filter(key=>/^layer\d{1,3}$/.test(key)).sort((a,b)=>Number(a.slice(5))-Number(b.slice(5)))
  const used=new Set<string>()
  for(const raw of elements)for(const [direction,value] of Object.entries(modelObject(modelObject(raw).faces))){
    const texture=modelObject(value).texture
    if(faces.has(direction)&&typeof texture==='string')used.add(texture)
  }
  if(!elements.length)for(const layer of layers.slice(0,4))used.add('#'+layer)
  if(used.size>16)throw Error('模型超过 16 个贴图引用')
  const textures:Record<string,string>=Object.create(null)
  const decoded=new Map<string,string>()
  let totalBytes=0,totalPixels=0
  for(const reference of used){
    signal?.throwIfAborted()
    try{
      const target=resourcePath(javaModelTextureReference(reference,definitions),'textures')
      if(!target)throw Error('资源包内未找到')
      references.add(target)
      let preview=decoded.get(target)
      if(!preview){
        const bytes=await read(target,maxTextureBytes-totalBytes)
        totalBytes+=bytes.length
        const image=decodeResourcePng(bytes)
        totalPixels+=image.width*image.height
        if(totalPixels>2*1024*1024)throw Error('模型贴图超过总像素预算')
        let frame
        if(available.has(target+'.mcmeta')){
          const metadata=await document(target+'.mcmeta')
          if(Object.hasOwn(metadata,'animation')){
            const animation=modelObject(metadata.animation)
            const minimum=Math.min(image.width,image.height)
            const width=animation.width??(animation.height===undefined?minimum:image.width)
            const height=animation.height??(animation.width===undefined?minimum:image.height)
            const first=animation.frames?.[0]
            const index=typeof first==='number'?first:modelObject(first).index??0
            const columns=image.width/width,rows=image.height/height
            if(!Number.isInteger(width)||!Number.isInteger(height)||!Number.isInteger(columns)||!Number.isInteger(rows)||columns<1||rows<1||!Number.isInteger(index)||index<0||index>=columns*rows)throw Error('动画贴图帧无效')
            frame={width,height,left:index%columns*width,top:Math.floor(index/columns)*height}
            references.add(target+'.mcmeta')
          }
        }
        preview=resourcePngPreview(image,128,frame).dataUrl
        decoded.set(target,preview)
        result.textures.push({path:target,sha256:digest(bytes),width:image.width,height:image.height})
      }
      textures[reference]=preview
    }catch(error){
      signal?.throwIfAborted()
      result.warnings.push(`无法读取贴图 ${reference.slice(0,100)}：${error instanceof Error?error.message:'预览失败'}`)
    }
  }
  result.references=[...references]
  if(custom||typeof model.loader==='string')result.warnings.push('模型依赖游戏渲染器，当前显示已解析的引用')
  else if(elements.length)result.model={path:file,name:file.split('/').at(-1)!,warnings:[],minecraft:{elements,display:modelObject(model.display),textures}}
  else if(generated||layers.length)result.layers=layers.flatMap(layer=>textures['#'+layer]?[textures['#'+layer]]:[])
  if(!result.model&&!result.layers.length&&!result.warnings.length)result.warnings.push('模型没有可显示的部件或物品贴图')
  return result
}
