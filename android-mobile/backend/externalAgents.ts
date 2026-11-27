import {nativeRuntimeEnv} from './nativeRuntimeEnv'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import readline from 'node:readline'
import {spawnManaged,stopProcessTree} from '../../src/main/processTree'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {redactDiagnosticText} from '../../src/shared/redactDiagnosticText'
import type {MobileWorkspace} from './workspace'
type Agent={id:string;name:string;bytes:number;sha256:string;source:{projectId:string;path:string};installedAt:string;protocol:'modmind-jsonl-v1'}
export class MobileExternalAgents {
  private root:string
  constructor(private workspace:MobileWorkspace){this.root=path.join(workspace.options.root,'external-agents')}
  async list(){const ids=(await fs.readdir(this.root).catch(()=>[])).filter(id=>/^[a-f0-9-]{36}$/.test(id)).slice(0,8);return {protocol:'modmind-jsonl-v1',node:process.version,agents:await Promise.all(ids.map(async id=>{const info:Agent=JSON.parse(await fs.readFile(path.join(this.root,id,'agent.json'),'utf8'));const bytes=await fs.readFile(path.join(this.root,id,'agent.mjs')).catch(()=>null);return {...info,state:!bytes?'missing':createHash('sha256').update(bytes).digest('hex')===info.sha256?'ready':'changed'}}))}}
  async inspect(projectId:string,relative:string){if(!/\.mjs$/i.test(relative))throw Error('请选择单文件 ES Module（.mjs）；依赖请先打包到此文件');const project=await this.workspace.project(projectId),file=await scopedFilePath(project.path,relative),stat=await fs.stat(file);if(!stat.isFile()||stat.size>512*1024)throw Error('Agent 文件需为普通文件且不超过 512 KiB');const bytes=await fs.readFile(file);return {path:relative,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),protocol:'modmind-jsonl-v1',boundary:'兼容 Node.js 单文件 Agent。读取当前项目，写入和构建经当前 MCP 会话；子进程及原生插件被拒绝。'} }
  async install(projectId:string,input:{path:string;sha256:string;name:string}){if((await this.list()).agents.length>=8)throw Error('最多安装 8 个外部 Agent');const info=await this.inspect(projectId,input.path);if(info.sha256!==input.sha256)throw Error('安装来源已变化，请重新查看');const project=await this.workspace.project(projectId),bytes=await fs.readFile(await scopedFilePath(project.path,input.path));if(createHash('sha256').update(bytes).digest('hex')!==info.sha256)throw Error('安装期间来源已变化');const id=randomUUID(),directory=path.join(this.root,id),value:Agent={id,name:input.name.trim(),bytes:bytes.length,sha256:info.sha256,source:{projectId,path:input.path},installedAt:new Date().toISOString(),protocol:'modmind-jsonl-v1'};await fs.mkdir(directory,{recursive:true});try{await fs.writeFile(path.join(directory,'agent.mjs'),bytes,{flag:'wx'});await fs.writeFile(path.join(directory,'agent.json'),JSON.stringify(value),{flag:'wx'})}catch(error){await fs.rm(directory,{recursive:true,force:true});throw error}return value}
  async remove(id:string){if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Agent 标识无效');await fs.rm(path.join(this.root,id),{recursive:true,force:true});return {removed:true}}
  async run(id:string,input:{projectId:string;prompt:string;history:unknown[];images:string[];mcp:any},signal:AbortSignal,emit:(kind:string,text:string)=>Promise<unknown>){
    const agent=(await this.list()).agents.find(v=>v.id===id&&v.state==='ready');if(!agent)throw Error('外部 Agent 缺失或源码变化，请重新安装')
    const project=await this.workspace.project(input.projectId),directory=await fs.realpath(path.join(this.root,id)),projectDirectory=await fs.realpath(project.path),images=await Promise.all(input.images.map(file=>fs.realpath(file)))
    const child=spawnManaged(process.execPath,['--permission','--allow-fs-read='+projectDirectory,'--allow-fs-read='+directory,...images.map(file=>'--allow-fs-read='+file),path.join(directory,'agent.mjs')],{cwd:projectDirectory,env:{...nativeRuntimeEnv(),LANG:'C.UTF-8'},windowsHide:true,stdio:['pipe','pipe','pipe']})
    const stop=()=>{void stopProcessTree(child)};signal.addEventListener('abort',stop,{once:true});let stderr='',count=0,answered=false,lineBytes=0,totalBytes=0,overflow:Error|undefined
    child.stderr.on('data',(chunk:Buffer)=>{stderr=(stderr+chunk.toString('utf8')).slice(-4096)})
    const closed=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)})
    void closed.catch(()=>{})
    child.stdin.on('error',()=>{})
    child.stdout.on('data',(chunk:Buffer)=>{totalBytes+=chunk.length;const last=chunk.lastIndexOf(10);lineBytes=last<0?lineBytes+chunk.length:chunk.length-last-1;if(lineBytes>65536||totalBytes>2*1024*1024){overflow=Error('外部 Agent 输出超过 2 MiB 或单行 64 KiB');stop()}})
    const lines=readline.createInterface({input:child.stdout,crlfDelay:Infinity})
    child.stdin.end(JSON.stringify({protocol:'modmind-jsonl-v1',...input,images,projectPath:projectDirectory})+'\n')
    try{for await(const line of lines){signal.throwIfAborted();if(overflow)throw overflow;if(line.length>65536||++count>2000)throw Error('外部 Agent 输出超过本轮容量');let value;try{value=JSON.parse(line)}catch{throw Error('外部 Agent 需逐行返回 JSON，不要将日志写入标准输出')}if(!['answer','reasoning','tool','warning'].includes(value.type)||typeof value.content!=='string')throw Error('外部 Agent 返回不支持的事件');if(value.type==='answer')answered=true;await emit(value.type,value.content)}const exitCode=await closed;signal.throwIfAborted();if(overflow)throw overflow;if(exitCode!==0)throw Error('外部 Agent 退出：'+redactDiagnosticText(stderr||String(exitCode)));if(!answered)throw Error('外部 Agent 已结束，未返回 answer 事件');return {agentId:id,sha256:agent.sha256}}
    finally{lines.close();signal.removeEventListener('abort',stop);await stopProcessTree(child);await closed.catch(()=>{})}
  }
}
