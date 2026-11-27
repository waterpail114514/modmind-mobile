import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {crc32} from 'node:zlib'
import {strictArchiveFingerprintInfo,strictArchiveRead} from '../../src/main/archiveInspection'
import {readEditableYsm} from '../../feature-plugins/model-studio/src/main/editableYsm'
import {assertManagedPath} from './filePolicy'
import {createStoredZip} from '../../src/main/bedrockAddon'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {compileAdvancedAsset} from '../../feature-plugins/model-studio/src/main/advancedAssetCompiler'
import {analyzeReferencePixels,compileReferenceProfile} from '../../feature-plugins/model-studio/src/main/referenceImageProfile'
import type {ReferenceImageAssetProgram} from '../../src/shared/advancedAsset'
import {compileAssetIntent} from '../../feature-plugins/model-studio/src/main/assetIntentCompiler'
import {compileAssetRefinement,type RefinementState} from '../../feature-plugins/model-studio/src/main/assetRefinementCompiler'
import {decodeResourcePng} from './resourcePng'
import type {MobileWorkspace} from './workspace'

type Mode='inspect'|'intent'|'refine'|'advanced'|'ysm'|'reference'
type View={view:string;dataUrl:string}
type NativeExport={geometry:string;animations?:string}
type Input={operation:string;path:string;revision:string;mode:Mode;program?:string;receiptId:string;content:string;views:View[];intentHash:string;nativeExport?:NativeExport}
type Review={id:string;projectId:string;path:string;revision:string;mode:Mode;content:string;views:View[];intentHash:string;expires:number;nativeExport?:NativeExport}
const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
async function referencePlan(root:string,relative:string){
  const file=await scopedFilePath(root,assertManagedPath(relative)),stat=await fs.lstat(file)
  if(!/\.png$/i.test(file)||!stat.isFile()||stat.nlink!==1||stat.size>128*1024)throw Error('请选择 128 KiB 以内的项目 PNG')
  const bytes=await fs.readFile(file),image=decodeResourcePng(bytes,{side:256,pixels:256*256})
  if(image.width<2||image.height<2||!image.data.some((v,i)=>i%4===3&&v>16))throw Error('参考图片需要至少 2 × 2 像素且有可见内容')
  const dataUrl='data:image/png;base64,'+bytes.toString('base64')
  const input:ReferenceImageAssetProgram={version:1,metadata:{name:path.basename(file,path.extname(file))},image:{dataUrl}}
  const analysis=analyzeReferencePixels(image.data,image,image,1,input)
  const candidate=compileReferenceProfile(input,analysis,image.width,image.height,dataUrl)
  const intentHash=createHash('sha256').update(candidate.programHash).update(bytes).digest('hex')
  const actions=candidate.actions.map(action=>action.type==='set-asset-metadata'?{...action,metadata:{...action.metadata,intentHash}}:action)
  return {mode:'reference',intentHash,actions,diagnostics:candidate.diagnostics,reference:analysis,
    summary:{parts:candidate.summary.primitives,animations:candidate.summary.animations}}
}
async function ysmPlan(root:string,relative:string){
  const source=await scopedFilePath(root,assertManagedPath(relative))
  if(/\.ysm$/i.test(source))throw Error('加密 .ysm 需要作者提供可编辑的 ysm.json 或源码 ZIP')
  const stat=await fs.lstat(source)
  if(!stat.isFile()||stat.nlink!==1||stat.size>2*1024*1024)throw Error('请选择项目中 2 MiB 以内的 YSM 描述或源码 ZIP')
  const archive=/\.zip$/i.test(source)
  const entries=archive?await strictArchiveFingerprintInfo(source,128):[]
  if(entries.reduce((sum,f)=>sum+f.size,0)>2*1024*1024)throw Error('YSM 源码包解压后超过 2 MiB')
  const document=await readEditableYsm(source,{maxBytes:256*1024,texture(bytes){decodeResourcePng(bytes,{side:1024,pixels:1024*1024});return bytes},
    async checkEntry(file){
      if(archive)return
      const target=path.join(path.dirname(source),file)
      await scopedFilePath(root,assertManagedPath(path.relative(root,target).split(path.sep).join('/')))
      const stat=await fs.lstat(target)
      if(!stat.isFile()||stat.nlink!==1)throw Error('YSM 引用必须是普通项目文件')
    },
    ...(archive?{async read(file:string,name:string,remaining:number){
      const entry=entries.find(e=>e.path===name)
      if(!entry||entry.size>remaining)throw Error('YSM 资源缺失或超出容量')
      const data=await strictArchiveRead(file,name,remaining,128)
      if(data.length!==entry.size||crc32(data)!==entry.crc32)throw Error('YSM 资源校验失败')
      return data
    }}:{})})
  return {mode:'ysm',intentHash:digest(JSON.stringify(document)),actions:[{type:'load-source-document',document}],
    diagnostics:[{severity:'info',message:'导入主模型、默认贴图与 main/extra 动画。皮肤变体、控制器和游戏行为保留在原始来源。'}],
    summary:{parts:(document.model['minecraft:geometry'] as {bones:unknown[]}[])[0].bones.length,animations:document.animations.length}}
}
function structuralIssues(model:any) {
  const diagnostics:{severity:'error';message:string}[]=[]
  const report=(message:string)=>{if(diagnostics.length<32)diagnostics.push({severity:'error',message})}
  const ids=new Set<string>(), placed=new Set<string>()
  for(const element of model.elements??[]){
    if(!element?.uuid||ids.has(element.uuid))report('模型元素标识缺失或重复')
    ids.add(element.uuid)
    if(!element.type||element.type==='cube'){
      for(const key of ['from','to'])if(!Array.isArray(element[key])||element[key].length!==3||!element[key].every(Number.isFinite))report(element.name+' 的立方体坐标无效')
    }else if(element.type==='mesh'){
      for(const face of Object.values(element.faces??{}) as {vertices?:string[]}[]){
        if(!Array.isArray(face.vertices)||face.vertices.length<2||face.vertices.some(v=>!Object.hasOwn(element.vertices??{},v)))report(element.name+' 的网格面引用无效')
      }
    }
  }
  function walk(children:unknown[],depth:number){
    if(depth>32){report('层级深度超过 32');return}
    for(const row of children){
      const group=row as {uuid:string;children:unknown[]}, id=typeof row==='string'?row:group?.uuid
      if(!id||placed.has(id)){report('层级中存在缺失或重复的标识');continue}
      placed.add(id)
      if(typeof row==='string'){if(!ids.has(row))report('层级引用了已移除的元素 '+row)}
      else if(Array.isArray(group.children))walk(group.children,depth+1)
    }
  }
  walk(model.outliner??[],0)
  return diagnostics
}
async function exportBundle(workspace:MobileWorkspace,projectId:string,review:Review){
  if(review.mode!=='inspect')throw Error('请先生成已保存模型的三视图')
  const model=JSON.parse(review.content),entries=[{name:'model.bbmodel',data:Buffer.from(review.content)}]
  const textures:{index:number;name:string;uuid?:string;file:string}[]=[]
  for(const [index,texture] of (model.textures??[]).entries()){
    const match=typeof texture?.source==='string'&&texture.source.match(/^data:image\/png;base64,([\w+/]+={0,2})$/)
    if(!match)throw Error('贴图 '+(texture?.name||index)+' 需要先在模型编辑器嵌入 PNG')
    const bytes=Buffer.from(match[1],'base64')
    decodeResourcePng(bytes,{side:1024,pixels:1024*1024})
    const file='textures/'+index+'.png'
    textures.push({index,name:String(texture.name??''),uuid:texture.uuid,file})
    entries.push({name:file,data:bytes})
  }
  for(const view of review.views)entries.push({name:'views/'+view.view+'.png',data:Buffer.from(view.dataUrl.slice(22),'base64')})
  if(review.nativeExport){
    const {geometry,animations}=review.nativeExport
    entries.push({name:'model.geo.json',data:Buffer.from(geometry)})
    if(animations)entries.push({name:'model.animation.json',data:Buffer.from(animations)})
    if(textures.length)entries.push({name:'ysm.json',data:Buffer.from(JSON.stringify({metadata:{name:model.name},files:{player:{
      model:{main:'model.geo.json'},texture:textures.map(t=>t.file),...(animations?{animation:{main:'model.animation.json'}}:{})
    }}}))})
  }
  const manifest={version:1,sourcePath:review.path,revision:review.revision,metadata:model.modmind_asset??null,textures,
    files:entries.map(e=>({path:e.name,sha256:createHash('sha256').update(e.data).digest('hex')}))}
  entries.push({name:'manifest.json',data:Buffer.from(JSON.stringify(manifest,null,2))})
  const project=await workspace.project(projectId),folder=await scopedFilePath(project.path,'exports')
  await fs.mkdir(folder,{recursive:true})
  const temporary=await fs.mkdtemp(path.join(folder,'model-')),file=path.join(temporary,'model-'+review.revision.slice(0,12)+'.zip')
  try{
    await fs.writeFile(file,createStoredZip(entries,true),{flag:'wx'})
    return {artifact:await workspace.artifact(projectId,file,true),revision:review.revision}
  }finally{await fs.rm(file,{force:true});await fs.rmdir(temporary)}
}
function modelState(model:any,revision:string):RefinementState{
  const nodes=new Map<string,{uuid:string;name:string}>(),parents=new Map<string,string>()
  for(const group of model.groups??[])if(typeof group?.uuid==='string')nodes.set(group.uuid,{uuid:group.uuid,name:group.name})
  function walk(children:unknown[],parent:string,depth:number){
    if(depth>32||parents.size>4096)throw Error('模型层级超过手机预览限制')
    for(const row of children){
      if(typeof row==='string'){parents.set(row,parent);continue}
      const group=row as {uuid?:string;name?:string;children?:unknown[]}
      if(!group?.uuid||!Array.isArray(group.children))continue
      nodes.set(group.uuid,{uuid:group.uuid,name:group.name??nodes.get(group.uuid)?.name??''})
      walk(group.children,group.uuid,depth+1)
    }
  }
  walk(model.outliner??[],'',0)
  const cubes=(model.elements??[]).filter((v:any)=>(!v.type||v.type==='cube')&&Array.isArray(v.from)&&Array.isArray(v.to)).map((v:any)=>({...v,inflate:v.inflate??0,parentUuid:parents.get(v.uuid)}))
  return {revision,format:{id:model.meta?.model_format??'free'},groups:[...nodes.values()],cubes,animations:model.animations??[],metadata:model.modmind_asset}
}
export class ModelPlans{
  private reviews=new Map<string,Review>()
  constructor(private workspace:MobileWorkspace){}
  async operate(id:string,input:Input){
    if(!/\.bbmodel$/i.test(input.path))throw Error('请选择当前项目的 BBModel')
    const file=await this.workspace.read(id,input.path,undefined,true)
    if(!file.exists||!file.revision||file.revision!==input.revision)throw Error('模型修订已变化，请重新打开')
    for(const [key,v] of this.reviews)if(v.expires<Date.now())this.reviews.delete(key)
    const model=JSON.parse(file.content),state=modelState(model,file.revision)
    if(input.operation==='model_plan'){
      const diagnostics=structuralIssues(model)
      if(input.mode==='inspect'||(input.mode==='refine'&&diagnostics.length))return {mode:input.mode,intentHash:digest(file.content),actions:[],diagnostics,summary:{parts:state.cubes.length,groups:state.groups.length,animations:state.animations.length}}
      if(input.mode==='ysm')return ysmPlan((await this.workspace.project(id)).path,input.program??'')
      if(input.mode==='reference')return referencePlan((await this.workspace.project(id)).path,input.program??'')
      const program=JSON.parse(input.program??'{}')
      if(input.mode==='advanced'){
        const candidate=compileAdvancedAsset(program)
        return {mode:input.mode,intentHash:candidate.programHash,actions:candidate.actions,diagnostics:candidate.diagnostics,
          summary:{parts:candidate.summary.primitives,animations:candidate.summary.animations}}
      }
      const compiled=input.mode==='intent'?compileAssetIntent(program):compileAssetRefinement(program,state)
      return {...compiled,mode:input.mode}
    }
    if(input.operation==='model_preview_store'){
      if(Buffer.byteLength(input.content)>256*1024||input.views.length!==3)throw Error('模型或截图超过限制')
      if(input.mode==='inspect'&&(input.content!==file.content||input.intentHash!==digest(file.content)))throw Error('截图与文件修订不一致')
      const candidate=JSON.parse(input.content)
      if(!candidate?.meta||!Array.isArray(candidate.elements)||candidate.elements.length>512)throw Error('预览模型结构超限')
      const [issue]=structuralIssues(candidate)
      if(issue)throw Error(issue.message)
      for(const [i,v] of input.views.entries()){
        if(v.view!==['isometric_right','north','east'][i])throw Error('模型截图视角不匹配')
        const raw=v.dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/)
        if(!raw||raw[1].length>88000)throw Error('无效模型截图')
        const image=decodeResourcePng(Buffer.from(raw[1],'base64'),{side:192,pixels:192*192})
        if(image.width!==160||image.height!==160)throw Error('模型截图尺寸不匹配')
        let drawn=0
        for(let at=3;at<image.data.length;at+=4)if(image.data[at])drawn++
        if(!drawn||drawn===image.width*image.height)throw Error('模型截图没有可辨识的轮廓，请检查可见部件')
      }
      const nativeExport=input.nativeExport
      if(nativeExport){
        if(input.mode!=='inspect'||candidate.meta.model_format!=='bedrock'||!Array.isArray(JSON.parse(nativeExport.geometry)['minecraft:geometry']))throw Error('基岩几何导出与当前模型格式不一致')
        if(nativeExport.animations&&!JSON.parse(nativeExport.animations).animations)throw Error('基岩动画导出无效')
      }
      const review:Review={id:randomUUID(),projectId:id,path:file.path,revision:file.revision,mode:input.mode,intentHash:input.intentHash,content:input.content,views:input.views,expires:Date.now()+300000,nativeExport}
      if(this.reviews.size>=6)this.reviews.delete(this.reviews.keys().next().value!)
      this.reviews.set(review.id,review)
      return {id:review.id,sha256:digest(review.content),revision:review.revision}
    }
    const review=input.receiptId?this.reviews.get(input.receiptId):[...this.reviews.values()].reverse().find(r=>r.projectId===id&&r.path===file.path&&r.revision===file.revision)
    if(!review||review.projectId!==id||review.path!==file.path||review.revision!==file.revision)throw Error('请在手机模型预览中生成当前修订的回执')
    if(input.operation==='model_preview_read')return {id:review.id,sourceRevision:review.revision,sha256:digest(review.content),mode:review.mode,intentHash:review.intentHash,captures:review.views,expires:review.expires}
    if(input.operation==='model_preview_export')return exportBundle(this.workspace,id,review)
    if(input.operation!=='model_preview_apply'||review.mode==='inspect')throw Error('请选择可应用的候选模型')
    const saved=await this.workspace.save(id,{path:file.path,revision:review.revision,content:review.content})
    this.reviews.delete(review.id)
    return {path:saved.path,revision:saved.revision,sha256:digest(review.content)}
  }
}
