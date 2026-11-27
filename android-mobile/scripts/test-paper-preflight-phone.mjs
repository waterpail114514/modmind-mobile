import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {phoneRpc as rpc} from './phone-rpc.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/paper-preflight-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const project=await rpc('create',{kind:'server-plugin',loader:'paper',minecraftVersion:'1.21.1',name:'本机插件预检',namespace:'paper_'+Date.now()})
const projectId=project.id,task=(operation,extra={})=>rpc('task',{operation,projectId,...extra}),query=(operation,extra={})=>rpc('query',{operation,projectId,...extra})
const record={projectId,checks:[]}
let current
try{
  let state=await query('server_paper')
  if(!state.ready){
    const job=await task('server_prepare_paper')
    let jobState
    try{
      for(let i=0;i<180;i++){
        jobState=await rpc('job',{operation:'status',jobId:job.id})
        if(!['running','queued'].includes(jobState.status))break
        await wait(1000)
      }
    }finally{if(jobState?.status==='running')await rpc('job',{operation:'cancel',jobId:job.id})}
    state=await query('server_paper')
    record.preparation=jobState?.phase
  }
  record.core={ready:state.ready,missing:state.missingBytes,version:state.core.version,build:state.core.build}
  try{current=await task('build',{offline:true})}
  catch(e){
    if(!String(e).includes('GRADLE_CACHE_MISSING'))throw e
    current=await task('build',{offline:false})
  }
  let built
  for(let i=0;i<360;i++){
    built=(await query('tasks')).tasks.find(t=>t.id===current.id)
    if(built&&built.status!=='running')break
    await wait(1000)
  }
  if(built?.status==='running')await task('cancel',{taskId:current.id})
  record.build=built?.status
  if(built?.status!=='completed'){
    const log=await query('task_log',{taskId:current.id})
    await fs.writeFile(path.join(output,'build-log.json'),JSON.stringify(log,null,2))
    throw Error('Paper 本机构建依赖未就绪；已保存任务日志')
  }
  const result=await query('server_paper'),artifact=result.artifacts.find(a=>a.taskId===current.id)
  assert.ok(artifact?.commands.length);assert.equal(artifact.sha256,built.artifacts.find(a=>a.id===artifact.artifactId).sha256)
  record.artifact=artifact;record.checks.push('项目当前修订、受管插件 JAR、声明命令及构建摘要一致')
  assert.ok(result.ready,'手机上缺少通过校验的 Paper 核心')
}finally{
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify(record,null,2))
  removePhoneFixtureArtifacts(projectId)
  await rpc('project',{operation:'delete',projectId,confirmed:true})
  const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===projectId)
  if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
  console.log(record)
}
