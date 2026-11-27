import {promises as fs} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {parse} from 'yaml'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {MobileGit} from './git'
import type {MobileWorkspace} from './workspace'
import type {GiteePreflight} from '../shared/testMatrix'

/** Inspect local checkout metadata only. Pipeline scripts and platform tokens never leave this service. */
export async function giteePreflight(workspace:MobileWorkspace,git:MobileGit,id:string,signal?:AbortSignal):Promise<GiteePreflight>{
  const project=await workspace.project(id),status=await git.operate(id,{operation:'status'},signal)
  const result:GiteePreflight={projectId:id,commit:status.head??null,branch:status.branch??null,repository:null,files:[],notes:[]}
  const remotes=status.remotes as {name:string;urls:string[]}[]
  for(const address of remotes.find(r=>r.name==='origin')?.urls??[]){
    const matched=/^https:\/\/gitee\.com\/([\w.-]+)\/([\w.-]+?)\/?$/i.exec(address)
    if(matched&&![matched[1],matched[2]].some(part=>part==='.'||part==='..')){
      result.repository=matched[1]+'/'+matched[2].replace(/\.git$/i,'')
      break
    }
  }
  if(!status.initialized||!result.commit)result.notes.push('当前工程还没有本地 Git 提交。')
  else if(!status.clean)result.notes.push('工作区有未提交修改。流水线文件摘要取自当前工作区。')
  if(!result.repository)result.notes.push('尚未配置 Gitee HTTPS origin。')
  const dir=await scopedFilePath(project.path,'.workflow')
  const files=(await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e}))
    .filter(entry=>entry.isFile()&&/\.ya?ml$/i.test(entry.name)).sort((a,b)=>a.name.localeCompare(b.name))
  if(files.length>16)result.notes.push('本次仅检查前 16 份流水线配置。')
  for(const entry of files.slice(0,16)){
    signal?.throwIfAborted()
    const file=await scopedFilePath(dir,entry.name),relative=path.posix.join('.workflow',entry.name)
    const stat=await fs.lstat(file)
    if(stat.nlink!==1||stat.size>65536){result.notes.push(relative+' 超出文件读取范围');continue}
    const body=await fs.readFile(file)
    try{
      const config=parse(body.toString('utf8'),{maxAliasCount:16})
      if(typeof config?.name!=='string'||!/^[a-z0-9_-]{1,128}$/.test(config.name)||!(config.version==='1.0'||config.version===1)||
        !Array.isArray(config.stages)||!config.stages.length||!config.stages.every((stage:{steps?:{step?:string}[]}|null)=>
          Array.isArray(stage?.steps)&&stage.steps.length&&stage.steps.every(step=>typeof step?.step==='string'&&step.step.trim())))throw Error()
      result.files.push({file:relative,name:config.name,stages:config.stages.length,sha256:createHash('sha256').update(body).digest('hex')})
    }catch{result.notes.push(relative+' 的 YAML、版本、流水线标识或阶段列表需要检查。')}
  }
  if(!files.length)result.notes.push('当前工程缺少 .workflow 下的 Gitee Go YAML。')
  return result
}
