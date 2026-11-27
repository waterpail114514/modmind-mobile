import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import {setImmediate} from 'node:timers/promises'
import {PNG} from 'pngjs'
import {inspectResourcePack} from '../../feature-plugins/resource-packs/src/main/resourcePackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {normalizePerfectPixelOptions} from '../../src/shared/imageStudioRequest'
import {runPerfectPixel} from '../../src/shared/perfectPixel'
import {removeSolidImageBackground} from '../../src/shared/solidImageBackground'
import type {ProjectInfo} from '../../src/shared/types'
import {editMobileResourcePack} from './resourcePackEdits'
import {resourcePackLimits} from './resourcePacks'
import {decodeResourcePng} from './resourcePng'

const MiB=1024*1024
const maximumInputBytes=4*MiB
const previewLifetime=5*60_000
const sha256=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
type Project=ProjectInfo & {id:string}
type Input={packId:string;path:string;method:'perfect_pixel'|'solid_background';options?:unknown}
type Preview={projectId:string;packId:string;source:string;sourceSha256:string;output:Buffer;sizeChanged:boolean;expiresAt:number;applying?:boolean}

export class MobileResourceImageProcessing {
  private previews=new Map<string,Preview>()

  private preview(project:Project,packId:string,id:string) {
    const value=this.previews.get(id)
    if(!value||value.expiresAt<=Date.now()||value.projectId!==project.id||value.packId!==packId) throw Error('当前资源包没有这个有效预览，请重新处理')
    return value
  }

  async process(project:Project,input:Input,signal:AbortSignal) {
    const options=input.method==='perfect_pixel'?normalizePerfectPixelOptions(input.options):undefined
    if(input.method==='solid_background'&&input.options!==undefined) throw Error('纯色去背无需 PerfectPixel 参数')
    const original=await withProjectMutation(project.path,async()=>{
      signal.throwIfAborted()
      const pack=await inspectResourcePack(project,input.packId,resourcePackLimits)
      if(pack.readOnly) throw Error('请先把 ZIP 导入为可编辑资源包')
      const entry=pack.files.find(item=>item.path===input.path)
      if(!entry||!entry.path.endsWith('.png')) throw Error('请选择当前资源包中的 PNG 图片')
      const file=await fs.open(await scopedFilePath(project.path,pack.path+'/'+entry.path),'r')
      try{
        const stat=await file.stat()
        if(!stat.isFile()||stat.nlink>1||stat.size>maximumInputBytes) throw Error('PNG 图片不得超过 4 MiB')
        const bytes=Buffer.alloc(stat.size+1)
        const {bytesRead}=await file.read(bytes)
        if(bytesRead!==stat.size) throw Error('PNG 文件已变化，请重新读取')
        return bytes.subarray(0,bytesRead)
      }finally{await file.close()}
    })
    await setImmediate(undefined,{signal})
    const decoded=decodeResourcePng(original)
    const inputSize={width:decoded.width,height:decoded.height}
    let image={...inputSize,data:decoded.data as Uint8Array}
    let background:ReturnType<typeof removeSolidImageBackground>|undefined
    let gridSize:[number,number]|undefined
    if(input.method==='perfect_pixel'){
      const processed=runPerfectPixel({...image,channels:4},options)
      image=processed
      gridSize=processed.gridSize
    }else background=removeSolidImageBackground(image.data,image.width,image.height)
    await setImmediate(undefined,{signal})
    const pixels=Buffer.from(image.data)
    const output=PNG.sync.write({width:image.width,height:image.height,data:pixels} as PNG,{colorType:6})
    const checked=decodeResourcePng(output)
    if(checked.width!==image.width||checked.height!==image.height||!checked.data.equals(pixels)) throw Error('PNG 结果回读校验失败')
    await setImmediate(undefined,{signal})
    let transparentPixels=0
    for(let alpha=3;alpha<checked.data.length;alpha+=4) if(checked.data[alpha]<255) transparentPixels+=1
    const previewId=randomUUID(),sourceSha256=sha256(original)
    const expiresAt=Date.now()+previewLifetime
    for(const [id,item] of this.previews) if(item.expiresAt<=Date.now()) this.previews.delete(id)
    while(this.previews.size>=2) this.previews.delete(this.previews.keys().next().value!)
    const sizeChanged=checked.width!==inputSize.width||checked.height!==inputSize.height
    this.previews.set(previewId,{projectId:project.id,packId:input.packId,source:input.path,sourceSha256,output,sizeChanged,expiresAt})
    return {
      previewId,expiresAt,method:input.method,source:input.path,sourceSha256,input:inputSize,
      output:{width:checked.width,height:checked.height,size:output.length,sha256:sha256(output),transparentPixels},
      ...(options?{options,gridSize}:{}),...(background?{background}:{})
    }
  }

  read(project:Project,packId:string,previewId:string) {
    return {dataUrl:'data:image/png;base64,'+this.preview(project,packId,previewId).output.toString('base64')}
  }

  async apply(project:Project,packId:string,previewId:string,target:{to:string}|{baseline:string},signal?:AbortSignal) {
    const value=this.preview(project,packId,previewId)
    const replace='baseline' in target
    if(replace&&target.baseline!==value.sourceSha256)throw Error('原图与预览版本不同，请重新打开并处理')
    if(value.applying) throw Error('此图片正在保存')
    value.applying=true
    try{
      const edited=await editMobileResourcePack(project,{operation:'processed_image',packId,path:replace?value.source:target.to,source:value.source,sourceSha256:value.sourceSha256,bytes:value.output,replace,sizeChanged:value.sizeChanged},signal)
      this.previews.delete(previewId)
      return {...edited,sha256:sha256(value.output),size:value.output.length}
    }finally{value.applying=false}
  }
}
