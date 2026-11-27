import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {assertManagedPath} from './filePolicy'
import {decodeResourcePng} from './resourcePng'
import {PNG} from 'pngjs'
import {setImmediate} from 'node:timers/promises'
import {runPerfectPixel} from '../../src/shared/perfectPixel'
import {removeSolidImageBackground} from '../../src/shared/solidImageBackground'
import type {MobileWorkspace} from './workspace'
import type {MobileTransactions} from './transactions'
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
export class MobileRaster {
  constructor(private workspace:MobileWorkspace,private transactions:MobileTransactions){}
  private async read(projectId:string,relative:string){const project=await this.workspace.project(projectId),file=await scopedFilePath(project.path,assertManagedPath(relative));if(!/\.png$/i.test(relative))throw Error('画布请选择项目内 PNG');const stat=await fs.stat(file).catch(e=>{if(e.code==='ENOENT')return null;throw e});if(!stat)return null;if(!stat.isFile()||stat.size>4*1024*1024||stat.nlink!==1)throw Error('PNG 需为普通文件且不超过 4 MiB');const bytes=await fs.readFile(file),image=decodeResourcePng(bytes);if(image.width>1024||image.height>1024)throw Error('画布最多编辑 1024×1024 像素');return {bytes,image,revision:hash(bytes)}}
  async operate(projectId:string,input:any,signal?:AbortSignal){
    const before=await this.read(projectId,input.path)
    if(input.operation==='workflow_preview'){
      if(!before||before.revision!==input.revision)throw Error('来源图已变化，请重读后再预览')
      if(before.image.width*before.image.height>262144)throw Error('图片流程最多处理 262144 个像素')
      let image={width:before.image.width,height:before.image.height,data:new Uint8Array(before.image.data)}
      for(const step of input.steps){
        await setImmediate(undefined,{signal})
        if(step==='perfect_pixel'){
          const next=runPerfectPixel({...image,channels:4},{})
          image={width:next.width,height:next.height,data:new Uint8Array(next.data)}
        }else if(step==='solid_background')removeSolidImageBackground(image.data,image.width,image.height)
        else throw Error('图像处理步骤无效')
      }
      const bytes=PNG.sync.write({...image,data:Buffer.from(image.data)} as PNG)
      if((await this.read(projectId,input.path))?.revision!==before.revision)throw Error('处理时来源图已变化，请重新预览')
      return {width:image.width,height:image.height,sourceRevision:before.revision,resultSha256:hash(bytes),dataUrl:'data:image/png;base64,'+bytes.toString('base64')}
    }
    if(input.operation==='read'){if(!before)throw Error('图片不存在，可先新建空白画布');return {path:input.path,revision:before.revision,width:before.image.width,height:before.image.height,dataUrl:'data:image/png;base64,'+before.bytes.toString('base64')}}
    if((before?.revision??null)!==input.revision)throw Error('图片已变化，请重新读取；当前画布草稿保留')
    const match=/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl);if(!match||match[1].length>6*1024*1024)throw Error('画布图片无效或超过 4 MiB')
    const decoded=decodeResourcePng(Buffer.from(match[1],'base64'));if(decoded.width>1024||decoded.height>1024)throw Error('画布最多 1024×1024 像素')
    const bytes=PNG.sync.write(decoded),snapshot=await this.transactions.scan(projectId,signal),project=await this.workspace.project(projectId)
    return this.transactions.apply(projectId,(before?'编辑图片 ':'新建画布 ')+input.path,snapshot.revision,signal,async()=>{
      if((await this.read(projectId,input.path))?.revision!==(before?.revision))throw Error('图片已更新，已保留原文件')
      const target=await scopedFilePath(project.path,assertManagedPath(input.path));await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,bytes);const saved=await this.read(projectId,input.path);if(saved?.revision!==hash(bytes))throw Error('PNG 保存回读不符');return {saved:true,path:input.path,revision:saved.revision,width:decoded.width,height:decoded.height}
    })
  }
}
