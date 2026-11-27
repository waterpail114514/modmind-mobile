import {promises as fs} from 'node:fs'
import path from 'node:path'
import {Worker} from 'node:worker_threads'
import {createHash,randomUUID} from 'node:crypto'
import {strictArchiveFingerprintInfo} from '../../src/main/archiveInspection'
import {prepareFeaturePlugin,validateFeaturePluginInput} from '../../src/main/featurePluginPackage'
import {studioFormValues} from '../../src/shared/studios'
import type {MobileWorkspace} from './workspace'

export type DebugInput={operation:string;artifactId:string;sha256:string;debugMode:'action'|'tool'|'create'|'inspect';entry?:string;arguments?:Record<string,unknown>;confirmed?:boolean}
type Project={name:string;path:string;namespace:string;loader:string;minecraftVersion:string;kind:string;studioId?:string;studioValues?:Record<string,string>;createdAt:string}
type State={digest:string;project:Project;files:Record<string,string>}
type Result={value:unknown;logs:string[];events:unknown[];files:Record<string,string>}
const sha=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex')
function validateFiles(files:unknown):asserts files is Record<string,string>{
  if(!files||typeof files!=='object'||Array.isArray(files)||Object.keys(files).length>64)throw Error('测试项目最多容纳 64 个文件')
  let total=0
  for(const [name,text] of Object.entries(files)){
    if(name.length>240||name.split('/').some(p=>!p||p==='.'||p==='..'||['__proto__','constructor','prototype'].includes(p)||/[\\:<>"|?*\x00-\x1f]/.test(p)))throw Error('测试文件路径无效')
    if(typeof text!=='string'||Buffer.byteLength(text)>65536||(total+=Buffer.byteLength(text))>131072)throw Error('测试项目文本超出容量')
  }
}
export async function executeIsolatedExtension(runtime:string,code:string,request:object,signal?:AbortSignal){
  signal?.throwIfAborted()
  const worker=new Worker(path.join(runtime,'extension-debug.cjs'),{workerData:{code,request},env:{},resourceLimits:{maxOldGenerationSizeMb:80,stackSizeMb:3}})
  let abort=()=>{}
  try{
    return await new Promise<Result>((resolve,reject)=>{
      abort=()=>reject(Error('已取消扩展调试'))
      const timer=setTimeout(()=>reject(Error('扩展调试超时')),5000)
      worker.once('message',m=>m.ok?resolve(m.result):reject(Error(m.error)))
      worker.once('error',reject)
      worker.once('exit',()=>{clearTimeout(timer);reject(Error('扩展调试已停止'))})
      signal?.addEventListener('abort',abort,{once:true})
      if(signal?.aborted)abort()
    })
  }finally{signal?.removeEventListener('abort',abort);await worker.terminate()}
}
export async function debugExtension(workspace:MobileWorkspace,owner:string,id:string,folder:string,input:DebugInput,surface:'workbench'|'inspiration',signal?:AbortSignal){
  if(Buffer.byteLength(JSON.stringify(input.arguments??{}))>32768)throw Error('调试参数最多 32 KiB')
  const {file,artifact}=await workspace.artifactFile(input.artifactId,owner)
  if(![id+'.mmstudio',id+'.mmfeature'].includes(artifact.name)||artifact.size>8*1048576||input.sha256!==artifact.sha256||sha(await fs.readFile(file))!==input.sha256)throw Error('请选择当前扩展的已校验构建产物')
  const entries=await strictArchiveFingerprintInfo(file,512,signal)
  if(entries.reduce((n,e)=>n+e.size,0)>8*1048576)throw Error('扩展包超过调试容量')
  const {manifest,files}=await prepareFeaturePlugin(file)
  if(manifest.id!==id)throw Error('包标识与开发工程不一致')
  const local=path.join(folder,'.modmind-dev','mobile-test-project.json')
  const saved:State|null=await fs.readFile(local,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return null;throw e})
  const current=saved?.digest===input.sha256?saved:null
  const describe=(state:State|null)=>({exists:Boolean(state),project:state?.project,files:Object.entries(state?.files??{}).map(([name,text])=>({path:name,sha256:sha(text),bytes:Buffer.byteLength(text),text:text.slice(0,1024)}))})
  if(input.debugMode==='inspect')return describe(current)
  const write=input.operation==='developer_debug_write',create=input.debugMode==='create'
  if(write&&(surface!=='workbench'||!input.confirmed))throw Error('修改独立测试项目需要工作台确认')
  if(!create&&!current)throw Error('请先为此构建创建独立测试项目')
  const studio=create?(input.entry?manifest.studios?.find(s=>s.id===input.entry):manifest.studios?.[0]):undefined
  if(create&&(!write||input.entry&&!studio))throw Error('测试项目需要有效工作台和创建确认')
  if(create&&current)return describe(current)
  const project=current?.project??{name:'扩展示例项目',path:'/test-project',namespace:'devtest',createdAt:new Date().toISOString(),kind:studio?.projectKind??'development',loader:studio?.defaultTarget.loader??'development',minecraftVersion:studio?.defaultTarget.version??'1',...(studio?{studioId:studio.id,studioValues:studioFormValues(studio,{name:'扩展示例项目'})}:{})}
  const tool=input.debugMode==='tool'?manifest.tools?.find(t=>t.name===input.entry):null
  if(input.debugMode==='tool'&&!tool)throw Error('工具未在扩展清单声明')
  const action=create?null:manifest.actions?.find(a=>a.id===(tool?.action??input.entry))
  if(!create){
    if(!action||!['read','write'].includes(action.permission)||!write&&action.permission!=='read'||action.surfaces&&!action.surfaces.includes(surface))throw Error('此动作超出当前调试权限')
    for(const scope of [action,manifest])if(scope.studioIds&&!scope.studioIds.includes(project.studioId??'')||scope.loaders&&!scope.loaders.includes(project.loader))throw Error('此动作不适用于测试项目')
    validateFeaturePluginInput(input.arguments??{},action.inputSchema)
  }
  const metadata=JSON.stringify(project,null,2),initial=current?.files??{'modmind.project.json':metadata}
  validateFiles(initial)
  const permission=create?'write':action!.permission
  const response=await executeIsolatedExtension(workspace.options.runtime,files.get('main.cjs')!.toString('utf8'),{project,files:initial,plugin:id,input:input.arguments??{},surface,events:manifest.events??[],permission,operation:input.debugMode,handler:create?studio?.templateHandler:action!.handler},signal)
  validateFiles(response.files)
  if(response.files['modmind.project.json']!==metadata)throw Error('测试项目元数据受到保护')
  const next={digest:input.sha256,project,files:permission==='write'?response.files:initial}
  if(permission==='write'){
    const staged=local+'.'+randomUUID()
    try{await fs.writeFile(staged,JSON.stringify(next),{mode:0o600,flag:'wx'});signal?.throwIfAborted();await fs.rename(staged,local)}
    finally{await fs.rm(staged,{force:true})}
  }
  return {...describe(next),action:action?.id,tool:tool?.name,permission,output:response.value,logs:response.logs,events:response.events,artifactSha256:input.sha256}
}
