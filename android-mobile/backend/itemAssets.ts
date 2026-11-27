import {createHash} from 'node:crypto'
import {promises as fs} from 'node:fs'
import {bundledVanillaItems} from '../../feature-plugins/item-editor/src/main/itemCatalogBundled'
import {itemEditorPaths,itemEditorSupportReason} from '../../feature-plugins/item-editor/src/main/itemEditorGenerator'
import {listManagedItems,saveManagedItem,removeManagedItem} from '../../feature-plugins/item-editor/src/main/itemEditorService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import type {ItemEditorState,ManagedItem} from '../../src/shared/itemEditor'
import type {ProjectInfo} from '../../src/shared/types'
import type {ItemAssetEvidence,MobileItemAssetInput,MobileItemAssets} from '../shared/itemAssets'
import {decodeResourcePng} from './resourcePng'

const maxTextBytes=256*1024,maxPngBytes=4*1024*1024
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const missing=(error:NodeJS.ErrnoException)=>error.code==='ENOENT'
const textureName=/^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)*$/

async function scopedBytes(project:ProjectInfo,relative:string,limit:number){
  const file=await scopedFilePath(project.path,relative)
  const handle=await fs.open(file,'r').catch((error:NodeJS.ErrnoException)=>{if(missing(error))return null;throw error})
  if(!handle)return null
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||stat.nlink!==1||stat.size>limit)throw Error(relative+' 超出手机读取范围')
    const buffer=Buffer.alloc(stat.size+1)
    let offset=0
    while(offset<buffer.length){
      const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset)
      if(!bytesRead)break
      offset+=bytesRead
    }
    if(offset!==stat.size)throw Error(relative+' 在读取时变化')
    return buffer.subarray(0,offset)
  }finally{await handle.close()}
}

async function textureBytes(project:ProjectInfo,file:string){
  const bytes=await scopedBytes(project,file,maxPngBytes)
  if(!bytes)throw Error(file+' 缺少贴图文件')
  try{
    const value=decodeResourcePng(bytes)
    if(value.width>1024||value.height>1024)throw Error('尺寸过大')
  }catch{throw Error(file+' 需要可读取的非交错 PNG，宽高不超过 1024')}
  return bytes
}

const modelPath=(assets:string,id:string)=>`${assets}/models/item/${id}.json`
const namePath=(assets:string,locale:string)=>`${assets}/lang/${locale}.json`
function ownedTexture(project:ProjectInfo,texture:string){
  const [namespace,value]=texture.split(':')
  if(namespace!==project.namespace||!value?.startsWith('item/')||!textureName.test(value.slice(5)))return undefined
  return `${itemEditorPaths(project).assets}/textures/${value}.png`
}

async function state(project:ProjectInfo){
  const reason=itemEditorSupportReason(project)
  if(reason)return {supported:false,reason,revision:0,items:[],textures:[]} satisfies ItemEditorState
  await scopedBytes(project,'.modmind/item-editor.json',maxTextBytes)
  const result=await listManagedItems(project)
  if(result.items.length>128)throw Error('项目物品数量超出手机编辑范围')
  return result
}

async function evidence(project:ProjectInfo,item:ManagedItem):Promise<ItemAssetEvidence>{
  const {assets}=itemEditorPaths(project),key=`item.${project.namespace}.${item.id}`
  const result:ItemAssetEvidence={
    id:`${project.namespace}:${item.id}`,
    names:{zh_cn:{path:namePath(assets,'zh_cn')},en_us:{path:namePath(assets,'en_us')}},
    model:{path:modelPath(assets,item.id)},diagnostics:[]
  }
  const document=async(relative:string)=>{
    try{
      const value=await scopedBytes(project,relative,maxTextBytes)
      if(!value)throw Error('文件缺失')
      const parsed:unknown=JSON.parse(value.toString('utf8'))
      if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('不是 JSON 对象')
      return parsed as Record<string,unknown>
    }catch(error){
      result.diagnostics.push({path:relative,message:error instanceof Error?error.message:String(error)})
      return undefined
    }
  }
  for(const [locale,entry] of Object.entries(result.names)){
    const language=await document(entry.path)
    const value=language?.[key]
    if(typeof value==='string')entry.value=value
    if(language&&(typeof value!=='string'||value!== (locale==='zh_cn'?item.name:item.englishName)))result.diagnostics.push({path:entry.path,message:`${key} 缺失或与物品记录不同`})
  }
  const model=await document(result.model.path)
  const layer=(model?.textures as {layer0?:unknown}|undefined)?.layer0
  if(typeof layer==='string')result.model.texture=layer
  if(model&&layer!==item.texture)result.diagnostics.push({path:result.model.path,message:'物品模型的贴图引用与记录不同'})
  const file=ownedTexture(project,item.texture)
  if(file){
    try{result.texture={path:file,sha256:sha(await textureBytes(project,file))}}
    catch(error){result.diagnostics.push({path:file,message:error instanceof Error?error.message:String(error)})}
  }else if(!item.texture.startsWith('minecraft:item/')||!bundledVanillaItems(project.minecraftVersion)?.some(value=>'minecraft:item/'+value.id===item.texture)){
    result.diagnostics.push({path:result.model.path,message:'无法在当前项目定位贴图 '+item.texture})
  }
  return result
}

export function readMobileItemAssets(project:ProjectInfo,itemId?:string){
  return withProjectMutation(project.path,async():Promise<MobileItemAssets>=>{
    const current=await state(project)
    if(!itemId||!current.supported)return current
    const item=current.items.find(value=>value.id===itemId)
    if(!item)throw Error('未找到当前项目的物品 '+itemId)
    return {...current,evidence:await evidence(project,item)}
  })
}

export function saveMobileItemAssets(project:ProjectInfo,input:MobileItemAssetInput,signal?:AbortSignal){
  return withProjectMutation(project.path,async():Promise<MobileItemAssets>=>{
    signal?.throwIfAborted()
    const current=await state(project)
    if(!current.supported)throw Error(current.reason)
    if(current.revision!==input.revision)throw Error('物品列表已更新，请刷新后重试')
    const previous=current.items.find(item=>item.id===input.itemId)
    if(input.mode==='create'&&previous)throw Error(`物品 ${project.namespace}:${input.itemId} 已存在`)
    if(input.mode==='update'&&!previous)throw Error('请打开当前项目已有的物品')
    if(!previous&&current.items.length>=128)throw Error('当前项目已达手机物品数量上限')
    const {assets,java,descriptor}=itemEditorPaths(project)
    const models=[...new Set([...current.items.map(item=>item.id),input.itemId])].map(id=>modelPath(assets,id))
    for(const file of [java,...(descriptor?[descriptor]:[]),namePath(assets,'zh_cn'),namePath(assets,'en_us'),...models]){
      await scopedBytes(project,file,maxTextBytes)
    }
    let bytes:Buffer|undefined,texture=input.texture||previous?.texture
    if(input.texture&&!input.texture.startsWith('minecraft:item/'))throw Error('外部贴图需要选择项目内 PNG；原版贴图请使用 minecraft:item/ 标识')
    if(input.sourcePath){
      if(!/\.png$/i.test(input.sourcePath))throw Error(input.sourcePath+' 不是 PNG 文件')
      bytes=await textureBytes(project,input.sourcePath)
      texture=`${project.namespace}:item/${input.itemId}_${sha(bytes).slice(0,12)}`
    }
    if(!texture)throw Error('请为新物品选择项目内的 PNG 贴图')
    const item:ManagedItem={
      id:input.itemId,name:input.chineseName,englishName:input.englishName,texture,
      kind:input.kind??previous?.kind??'item',stackSize:input.stackSize??previous?.stackSize??64,durability:input.durability??previous?.durability??0,
      tier:input.tier??previous?.tier,attackDamage:input.attackDamage??previous?.attackDamage,attackSpeed:input.attackSpeed??previous?.attackSpeed,
      armorSlot:input.armorSlot??previous?.armorSlot,armorMaterial:input.armorMaterial??previous?.armorMaterial
    }
    let savedEvidence:ItemAssetEvidence|undefined
    const saved=await saveManagedItem(project,{revision:input.revision,item},{
      createOnly:input.mode==='create',textureBytes:bytes,signal,
      verify:async result=>{
        const persisted=result.items.find(value=>value.id===item.id)!
        savedEvidence=await evidence(project,persisted)
        const diagnostic=savedEvidence.diagnostics[0]
        if(diagnostic)throw Error(diagnostic.path+'：'+diagnostic.message)
        if(bytes&&savedEvidence.texture?.sha256!==sha(bytes))throw Error('贴图保存回读不符')
        signal?.throwIfAborted()
      }
    })
    return {...saved,evidence:savedEvidence}
  })
}

export function removeMobileItemAsset(project:ProjectInfo,itemId:string,revision:number){
  return withProjectMutation(project.path,async()=>{await state(project);return removeManagedItem(project,itemId,revision)})
}
