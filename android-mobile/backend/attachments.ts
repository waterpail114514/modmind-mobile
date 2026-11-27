import {imageSize} from 'image-size'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {docxText} from '../../src/main/documentRead'
import {assertManagedPath,MANAGED_DIRECTORIES} from './filePolicy'
import {decodeResourcePng,resourcePngPreview} from './resourcePng'
import type {MobileWorkspace} from './workspace'
import type {MobileAttachment} from '../shared/attachments'
const limit=8*1024*1024
const visualBudget={side:4096,pixels:4194304}
const secret=(value:string)=>/(?:^|\/)[^/]*(?:account|credential|secret|token|authlib)[^/]*\.(?:json|dat|db)$/i.test(value)||/(?:^|\/)(?:\.env(?:\.|$)|credentials(?:\.|$))|\.(?:pem|key|p12|pfx|keystore)$/i.test(value)
export class MobileAttachments {
  resource?:<T>(projectId:string,signal:AbortSignal|undefined,work:()=>Promise<T>)=>Promise<T>
  private documents=0
  constructor(private workspace:MobileWorkspace){}
  private async file(projectId:string,relative:string) {
    assertManagedPath(relative)
    if(secret(relative))throw Error('该文件属于凭据范围，请选择其他参考内容')
    const project=await this.workspace.project(projectId)
    let current=project.path;for(const part of relative.replaceAll('\\','/').split('/')){current=path.join(current,part);const stat=await fs.lstat(current);if(stat.isSymbolicLink())throw Error('附件不支持符号链接')}
    return scopedFilePath(project.path,relative)
  }
  async bytes(projectId:string,relative:string,maximum=limit) {
    const file=await this.file(projectId,relative),handle=await fs.open(file,'r')
    try {
      const stat=await handle.stat()
      if(!stat.isFile()||stat.nlink!==1||stat.size>maximum)throw Error('附件需为普通文件且不超过 '+Math.floor(maximum/1024/1024)+' MiB')
      const chunks:Buffer[]=[];let length=0
      while(true){const chunk=Buffer.alloc(Math.min(65536,maximum+1-length)),{bytesRead}=await handle.read(chunk);if(!bytesRead)break;length+=bytesRead;if(length>maximum)throw Error('附件读取期间超过容量限制');chunks.push(chunk.subarray(0,bytesRead))}
      const bytes=Buffer.concat(chunks)
      return {bytes,revision:createHash('sha256').update(bytes).digest('hex')}
    }finally{await handle.close()}
  }
  async preview(projectId:string,relative:string,signal?:AbortSignal):Promise<MobileAttachment> {
    const file=await this.file(projectId,relative),stat=await fs.lstat(file)
    if(stat.isSymbolicLink())throw Error('附件不支持符号链接')
    if(stat.isDirectory()) {
      const queue=[relative],entries:Array<{path:string;bytes:number;revision:string}>=[]
      let bytes=0,visited=0
      while(queue.length){signal?.throwIfAborted();const folder=queue.shift()!
        for(const item of (await fs.readdir(await this.file(projectId,folder),{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
          if(++visited>1024)throw Error('文件夹条目超过 1024，请选择更小的目录')
          const child=folder+'/'+item.name
          if(MANAGED_DIRECTORIES.has(item.name)||item.name==='dist'||secret(child)||item.isSymbolicLink())continue
          if(item.isDirectory()){queue.push(child);continue}
          if(!item.isFile())continue
          if(entries.length>=64)throw Error('文件夹附件最多 64 个文件，请选择子目录')
          const info=await this.bytes(projectId,child,limit-bytes)
          bytes+=info.bytes.length;entries.push({path:child,bytes:info.bytes.length,revision:info.revision})
        }
      }
      const preview=JSON.stringify(entries),revision=createHash('sha256').update(preview).digest('hex')
      return {kind:'folder',path:relative,bytes,revision,preview}
    }
    const {bytes,revision}=await this.bytes(projectId,relative)
    const extension=path.extname(relative).toLowerCase()
    if(['.png','.jpg','.jpeg','.webp'].includes(extension)) {
      const decode=async()=>decodeResourcePng(bytes,visualBudget)
      const image=extension==='.png'?(this.resource?await this.resource(projectId,signal,decode):await decode()):this.dimensions(bytes)
      return {kind:'image',path:relative,bytes:bytes.length,revision,preview:`${extension.slice(1).toUpperCase()} · ${image.width} × ${image.height}`}
    }
    if(extension==='.pdf'||extension==='.docx') {
      const value=await this.document(projectId,relative,1,0,12000,revision,signal)
      return {kind:'document',path:relative,bytes:bytes.length,revision,preview:JSON.stringify(value)}
    }
    if(extension==='.jar')return {kind:'jar',path:relative,bytes:bytes.length,revision,preview:'归档附件。使用 uploaded_jar 和 jar_sources 分页读取，保持来源 SHA-256。'}
    if(extension==='.log'||extension==='.txt')return {kind:'log',path:relative,bytes:bytes.length,revision,preview:'日志附件。使用 uploaded_log 分页检索原行号，先脱敏再引用。'}
    throw Error('请选择 PNG/JPEG/WebP、PDF、DOCX、JAR、日志或文件夹；普通文字可从编辑器加入引用')
  }
  private dimensions(bytes:Buffer){const value=imageSize(bytes);if(!['jpg','webp'].includes(value.type??'')||!value.width||!value.height||value.width>visualBudget.side||value.height>visualBudget.side||value.width*value.height>visualBudget.pixels)throw Error('JPEG/WebP 最多 4194304 像素、每边 4096，请先缩小图片');return value}
  async image(projectId:string,relative:string,revision?:string) {
    return this.resource?this.resource(projectId,undefined,()=>this.imageUnscheduled(projectId,relative,revision)):this.imageUnscheduled(projectId,relative,revision)
  }
  private async imageUnscheduled(projectId:string,relative:string,revision?:string) {
    const value=await this.bytes(projectId,relative)
    if(revision&&revision!==value.revision)throw Error('图片内容已变化，请重新选择')
    if(!/\.png$/i.test(relative)){const image=this.dimensions(value.bytes);return {path:relative,revision:value.revision,width:image.width,height:image.height,dataUrl:'data:image/'+(image.type==='jpg'?'jpeg':'webp')+';base64,'+value.bytes.toString('base64')}}
    const image=decodeResourcePng(value.bytes,visualBudget)
    return {path:relative,revision:value.revision,...resourcePngPreview(image,2048)}
  }
  async document(projectId:string,relative:string,page=1,offset=0,maxChars=12000,revision?:string,signal?:AbortSignal) {
    const work=()=>this.documentUnscheduled(projectId,relative,page,offset,maxChars,revision,signal)
    return this.resource?this.resource(projectId,signal,work):work()
  }
  private async documentUnscheduled(projectId:string,relative:string,page:number,offset:number,maxChars:number,revision?:string,signal?:AbortSignal) {
    if(this.documents)throw Error('文档正在读取，请等待或停止后重试')
    this.documents++
    try {
      const value=await this.bytes(projectId,relative)
      if(revision&&revision!==value.revision)throw Error('文档内容已变化，请重新附入或读取')
      signal?.throwIfAborted()
      const format=path.extname(relative).toLowerCase()
      const result=format==='.pdf'?await (await import('./pdfText')).mobilePdfText(value.bytes,page,signal):format==='.docx'&&page===1?{text:await docxText(value.bytes),totalPages:1}:undefined
      if(!result)throw Error('仅支持 PDF 页码读取和 DOCX 正文分段读取')
      signal?.throwIfAborted()
      if(offset>result.text.length)throw Error('文档范围已变化，请从头读取')
      let end=Math.min(offset+maxChars,result.text.length)
      if(end<result.text.length&&/[\uD800-\uDBFF]/.test(result.text[end-1]))end--
      if(end===offset&&end<result.text.length)end=Math.min(end+2,result.text.length)
      return {path:relative,revision:value.revision,page,totalPages:result.totalPages,offset,content:result.text.slice(offset,end),status:result.text?'text':'no-extractable-text',next:end<result.text.length?{page,offset:end}:page<result.totalPages?{page:page+1,offset:0}:null,warning:'仅提取正文文字；图片、扫描件和复杂表格需另行核对。'}
    }finally{this.documents--}
  }
}
