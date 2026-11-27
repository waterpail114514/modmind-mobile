import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {mobileModTarget} from '../shared/modTargets'
import {mobilePluginTarget} from '../shared/serverPlugin'
import {mobileAddonTarget} from '../shared/addonTargets'
import {EDITABLE_TEXT} from './filePolicy'
import type {MobileWorkspace} from './workspace'
import type {MobileTransactions} from './transactions'

export class MobileProjectSetup {
  constructor(private workspace:MobileWorkspace,private transactions:MobileTransactions){}
  private async initialization(projectId:string,input:any){
    const project=await this.workspace.project(projectId);if(!project.mobileDraft)throw Error('此项目已有工程，请使用版本迁移')
    const loader=input.loader??project.loader,minecraftVersion=input.minecraftVersion??project.minecraftVersion
    const target=project.kind==='server-plugin'?mobilePluginTarget(loader,minecraftVersion):mobileAddonTarget(loader,minecraftVersion)??mobileModTarget(loader,minecraftVersion)
    if(!target)throw Error('当前项目类型未适配所选目标')
    const stage=path.join(this.workspace.options.root,'initialization',randomUUID());await fs.mkdir(stage,{recursive:true})
    const next={...project,...target,loader,minecraftVersion,mobileDraft:false}
    try{
      await this.workspace.seedTemplate({...next,path:stage})
      // Template metadata must reference the permanent destination.
      await fs.writeFile(path.join(stage,'modmind.project.json'),JSON.stringify(next,null,2))
      const files=(await fs.readdir(stage,{recursive:true})).filter(file=>!file.includes('..')).map(file=>file.replaceAll('\\','/'))
      const values=[];for(const file of files)if((await fs.stat(path.join(stage,file))).isFile()){if(await fs.lstat(await scopedFilePath(project.path,file)).catch(e=>{if(e.code==='ENOENT')return null;throw e}))throw Error('已有文件冲突：'+file+'。请先移动或恢复草稿');values.push(file)}
      return {stage,next,files:values}
    }catch(error){await fs.rm(stage,{recursive:true,force:true});throw error}
  }
  async initialize(projectId:string,input:any,signal?:AbortSignal){
    const template=await this.initialization(projectId,input)
    try{
      const current=await this.transactions.scan(projectId,signal)
      const preview={projectId,revision:current.revision,loader:template.next.loader,minecraftVersion:template.next.minecraftVersion,files:template.files}
      if(input.operation==='initialize_preview')return preview
      return await this.transactions.apply(projectId,'初始化工程',input.revision,signal,async()=>{
        for(const file of template.files){signal?.throwIfAborted();const target=await scopedFilePath(template.next.path,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(path.join(template.stage,file),target,fs.constants.COPYFILE_EXCL)}
        await fs.writeFile(path.join(template.next.path,'mobile.project.json'),JSON.stringify(template.next,null,2))
        return {initialized:true,project:template.next}
      })
    }finally{await fs.rm(template.stage,{recursive:true,force:true})}
  }
  private async namespacePlan(projectId:string,namespace:string,signal?:AbortSignal){
    const project=await this.workspace.project(projectId);if(project.namespace===namespace)throw Error('新标识与当前相同')
    if(!/^[a-z][a-z0-9_]{1,47}$/.test(namespace))throw Error('项目标识无效')
    const current=await this.transactions.scan(projectId,signal),changes:Array<{path:string;to:string;content:string|null;references:number}>=[],warnings:string[]=[]
    const pattern=new RegExp('(?<![a-z0-9_])'+project.namespace+'(?![a-z0-9_])','g'),known=new Set(current.files.map(v=>v.path))
    for(const file of current.files){
      signal?.throwIfAborted()
      const destination=/^src\//.test(file.path)||/^(?:assets|data)\//.test(file.path)?file.path.split('/').map(part=>part===project.namespace?namespace:part).join('/'):file.path
      if(destination!==file.path&&known.has(destination))throw Error('目标路径冲突：'+destination)
      if(!EDITABLE_TEXT.test(file.path)||file.bytes>256*1024){if(destination!==file.path)changes.push({path:file.path,to:destination,content:null,references:0});if(file.bytes>256*1024&&EDITABLE_TEXT.test(file.path))warnings.push('大文本保留原文，请人工核对引用：'+file.path);continue}
      const source=await fs.readFile(await scopedFilePath(project.path,file.path),'utf8')
      let content=source,references=0,to=destination
      if(['mobile.project.json','modmind.project.json'].includes(file.path)){
        const document=JSON.parse(source);document.namespace=namespace;content=JSON.stringify(document,null,2);references=1
      }else{
        content=source.replace(pattern,()=>{references++;return namespace})
      }
      if(to!==file.path&&known.has(to))throw Error('目标路径冲突：'+to)
      if(content!==source||to!==file.path)changes.push({path:file.path,to,content,references})
    }
    if(changes.length>512)throw Error('迁移超过 512 个文本文件，请分工程处理')
    return {project,current,changes,warnings}
  }
  async namespace(projectId:string,input:any,signal?:AbortSignal){
    const plan=await this.namespacePlan(projectId,input.namespace,signal)
    const preview={revision:plan.current.revision,from:plan.project.namespace,to:input.namespace,files:plan.changes.map(({content,...entry})=>entry),warnings:plan.warnings}
    if(input.operation==='namespace_preview')return preview
    return this.transactions.apply(projectId,'迁移标识 '+plan.project.namespace+' → '+input.namespace,input.revision,signal,async()=>{
      for(const file of plan.changes){signal?.throwIfAborted();const target=await scopedFilePath(plan.project.path,file.to);await fs.mkdir(path.dirname(target),{recursive:true});if(file.content===null)await fs.copyFile(await scopedFilePath(plan.project.path,file.path),target,fs.constants.COPYFILE_EXCL);else await fs.writeFile(target,file.content);if(file.to!==file.path)await fs.rm(await scopedFilePath(plan.project.path,file.path))}
      return {migrated:true,...preview,project:await this.workspace.project(projectId)}
    })
  }
}
