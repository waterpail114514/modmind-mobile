import {promises as fs} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {decodeResourcePng} from './resourcePng'
import type {ProjectInfo} from '../../src/shared/types'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {shaderTemplateFiles} from '../../feature-plugins/studio-shader/src/main/shaderTemplates'
import {inspectShaderSource} from '../../feature-plugins/studio-shader/src/main/shaderAdoption'
import {safeFile, walk} from '../../feature-plugins/shader-shared/src/main/shaderFiles'
import {expandedShader, readShaderFile, saveShaderFile, setShaderOptions, shaderInventory, undoShaderChange} from '../../feature-plugins/shader-shared/src/main/shaderSourceService'
import {validateShader} from '../../feature-plugins/shader-shared/src/main/shaderValidationService'
import {exportShader} from '../../feature-plugins/shader-shared/src/main/shaderExportService'
import {assertManagedPath} from './filePolicy'
import shaderManifest from '../../feature-plugins/studio-shader/manifest.json'
import type {MobileWorkspace} from './workspace'

export const irisNamePattern='^[a-z0-9][a-z0-9_-]{0,47}$'
type Input={surface?:'workspace'|'inspiration';operation:string;pack:string;source?:string;path:string;content:string;revision:string;offset?:number;query?:string;image?:string;sourceHash?:string;values?:Record<string,string>;programs?:Record<string,boolean>;profile?:string}
export async function irisOperation(workspace:MobileWorkspace,id:string,input:Input,signal?:AbortSignal) {
  const host=await workspace.project(id), parent=await scopedFilePath(host.path,'iris')
  if(input.operation==='iris_list'){
    try {
      const page=await workspace.files(id,'iris',input.offset)
      return {packs:page.entries.filter(e=>e.directory&&new RegExp(irisNamePattern).test(e.name)).map(e=>e.name),nextOffset:page.nextOffset,minecraftVersion:host.minecraftVersion}
    }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return {packs:[],nextOffset:null,minecraftVersion:host.minecraftVersion};throw e}
  }
  if(!new RegExp(irisNamePattern).test(input.pack))throw Error('光影工程 ID 仅支持小写字母、数字、横线和下划线')
  const folder=await scopedFilePath(host.path,'iris/'+input.pack)
  const project:ProjectInfo={...host,path:folder,kind:'shader',studioId:'minecraft-shader',loader:'iris',namespace:input.pack,name:input.pack}
  if(input.operation==='iris_create')return withProjectMutation(host.path,async()=>{
    if(await fs.lstat(folder).catch(e=>{if(e.code!=='ENOENT')throw e}))throw Error('已有同名光影工程')
    await fs.mkdir(parent,{recursive:true})
    const temp=await fs.mkdtemp(path.join(parent,'.import-'))
    try{
      if(input.source){
        const source=await scopedFilePath(host.path,assertManagedPath(input.source))
        if(!await inspectShaderSource(source))throw Error('来源目录缺少 shaders 下的着色阶段')
        for(const row of await walk(source)){
          signal?.throwIfAborted()
          const from=await safeFile(source,row.path),to=await safeFile(temp,row.path,true)
          await fs.mkdir(path.dirname(to),{recursive:true});await fs.copyFile(from,to)
        }
      }else{
        for(const [name,contents] of Object.entries(shaderTemplateFiles(project))){
          const to=await safeFile(temp,name,true)
          await fs.mkdir(path.dirname(to),{recursive:true});await fs.writeFile(to,contents)
        }
      }
      signal?.throwIfAborted()
      await fs.rename(temp,folder)
    }finally{await fs.rm(temp,{recursive:true,force:true,maxRetries:3})}
    return shaderInventory(project)
  })
  if(input.operation==='iris_context'){
    const inventory=await shaderInventory(project),surface=input.surface==='inspiration'?'inspiration':'workbench'
    const profile=shaderManifest.studios[0].ai[surface].instructions
      .replaceAll('{{name}}',project.name).replaceAll('{{version}}',host.minecraftVersion)
    const context={kind:project.kind,studioId:project.studioId,loader:project.loader,pack:input.pack,
      root:'iris/'+input.pack,target:host.minecraftVersion,revision:inventory.revision,
      programs:inventory.programs.map(p=>p.name).slice(0,64),fileCount:inventory.files.length,
      preview:'手机支持当前 final 阶段预览。游戏内验证需要单独配置的 Iris 客户端实例。'}
    return {...context,instructions:profile,draft:[profile,JSON.stringify(context,null,2),
      '在当前项目先调用 iris_inventory 和 iris_read 核对源码，保存时使用当前文件的修订。'].join('\n\n')}
  }
  if(input.operation==='iris_inventory')return shaderInventory(project)
  if(input.operation==='iris_search'){
    const query=input.query?.trim().toLowerCase()
    if(!query)throw Error('请输入要查找的源码')
    const files=(await walk(project.path)).filter(f=>f.path.startsWith('shaders/')&&['shader','config','text'].includes(f.kind))
    const matches:Array<{path:string;line:number;snippet:string}>=[]
    let offset=input.offset??0,scanned=0,largeFiles=0
    while(offset<files.length&&scanned<2*1024*1024&&matches.length<40){
      signal?.throwIfAborted()
      const file=files[offset++]
      if(file.size>256*1024){largeFiles++;continue}
      scanned+=file.size
      const lines=(await readShaderFile(project,file.path)).content.split(/\r?\n/)
      for(let i=0;i<lines.length;i++){
        const at=lines[i].toLowerCase().indexOf(query)
        if(at<0)continue
        matches.push({path:file.path,line:i+1,snippet:lines[i].slice(Math.max(0,at-40),at+120)})
        // One jump target per file keeps a page small even for repetitive sources.
        break
      }
    }
    return {matches,largeFiles,nextOffset:offset<files.length?offset:null}
  }
  if(input.operation==='iris_read'){
    const doc=await readShaderFile(project,input.path)
    if(Buffer.byteLength(doc.content)>256*1024)throw Error('编辑器单文件上限为 256 KiB，请在项目文件中分段查看')
    return doc
  }
  if(input.operation==='iris_check')return validateShader(project)
  if(input.operation==='iris_final'){
    const before=await shaderInventory(project), expanded=await expandedShader(project,'shaders/final.fsh')
    if(before.revision!==(await shaderInventory(project)).revision)throw Error('预览期间光影工程已变化，请重试')
    if(Buffer.byteLength(expanded.source)>256*1024)throw Error('展开后的 final 阶段超过 256 KiB')
    return {...expanded,revision:before.revision}
  }
  return withProjectMutation(host.path,async()=>{
    if(input.operation==='iris_save')return saveShaderFile(project,input.path,input.content,input.revision)
    const inventory=await shaderInventory(project)
    if(inventory.revision!==input.revision)throw Error('光影工程已变化，请重新读取')
    if(input.operation==='iris_capture'){
      const source=(await expandedShader(project,'shaders/final.fsh')).source
      const sha=createHash('sha256').update(source).digest('hex')
      if(input.sourceHash!==sha)throw Error('预览画面来自其他源码，请重新打开示例')
      const encoded=input.image?.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/)
      if(!encoded||encoded[1].length>512*1024)throw Error('截图超过 384 KiB 或格式无效')
      const bytes=Buffer.from(encoded[1],'base64')
      const pixels=decodeResourcePng(bytes,{side:768,pixels:768*512})
      const exports=await scopedFilePath(host.path,'exports')
      await fs.mkdir(exports,{recursive:true})
      const temp=await fs.mkdtemp(path.join(exports,'iris-frame-'))
      try{
        const file=path.join(temp,'final-'+sha.slice(0,12)+'.png')
        await fs.writeFile(file,bytes)
        return {artifact:await workspace.artifact(id,file,true),revision:input.revision,sourceHash:sha,width:pixels.width,height:pixels.height}
      }finally{await fs.rm(temp,{recursive:true,force:true})}
    }
    if(input.operation==='iris_options'){
      const name=input.profile
      if(name && (!Object.hasOwn(inventory.profiles,name)||inventory.profileIssues[name]?.length))throw Error('预设不存在或含冲突，请检查其选项')
      return setShaderOptions(project,input.revision,name?inventory.profiles[name]:input.values??{},name?inventory.profilePrograms[name]:input.programs??{})
    }
    if(input.operation==='iris_undo')return undoShaderChange(project)
    if(input.operation!=='iris_export')throw Error('未知光影操作')
    const result=await exportShader(project)
    const artifact=await workspace.artifact(id,result.path)
    if(result.revision!==input.revision || artifact.sha256!==result.sha256)throw Error('导出与当前修订不一致，请重新检查')
    return {artifact,revision:result.revision,validation:result.validation}
  })
}
