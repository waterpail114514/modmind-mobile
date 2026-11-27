import {nativeRuntimeEnv} from './nativeRuntimeEnv'
import path from 'node:path'
import fs from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {spawnManaged,stopProcessTree} from '../../src/main/processTree'
import {assertManagedPath} from './filePolicy'
import type {MobileWorkspace} from './workspace'
import {redactDiagnosticText} from '../../src/shared/redactDiagnosticText'
export class MobileCommands {
  constructor(private workspace:MobileWorkspace){}
  async native(projectId:string,input:{program:'node'|'java'|'sh';args:string[]},signal?:AbortSignal){
    const project=await this.workspace.project(projectId);signal?.throwIfAborted()
    const javaHome=this.workspace.options.javaHome||process.env.JAVA_HOME||path.join(process.env.PREFIX||'/data/data/com.termux/files/usr','lib/jvm/java-21-openjdk')
    const executable=input.program==='node'?process.execPath:input.program==='java'?path.join(javaHome,'bin',process.platform==='win32'?'java.exe':'java'):'/system/bin/sh'
    await fs.access(executable)
    const child=spawnManaged(executable,input.args,{cwd:project.path,env:{...nativeRuntimeEnv(),HOME:project.path,TEMP:project.path,TMP:project.path,TMPDIR:project.path,JAVA_HOME:javaHome,LANG:'C.UTF-8'},windowsHide:true,stdio:['ignore','pipe','pipe']})
    let output='',truncated=false,expired=false;const append=(chunk:Buffer)=>{const remaining=65536-output.length;if(remaining>0)output+=chunk.toString('utf8').slice(0,remaining);if(chunk.length>remaining)truncated=true};child.stdout.on('data',append);child.stderr.on('data',append)
    const stop=()=>{void stopProcessTree(child)},timer=setTimeout(()=>{expired=true;stop()},60000);signal?.addEventListener('abort',stop,{once:true})
    try{const exitCode=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});signal?.throwIfAborted();return {exitCode,output:redactDiagnosticText(output),truncated,timedOut:expired,program:input.program,cwd:'当前项目',boundary:'受信任原生进程，与 ModMind 共享应用权限；参数以独立数组传入，输出上限 64 KiB，60 秒超时。'}}finally{clearTimeout(timer);signal?.removeEventListener('abort',stop)}
  }
  async execute(projectId:string,script:string,signal?:AbortSignal){
    const project=await this.workspace.project(projectId)
    signal?.throwIfAborted()
    const projectDirectory=await fs.realpath(project.path)
    const env:NodeJS.ProcessEnv={...nativeRuntimeEnv(),TEMP:project.path,TMP:project.path,LANG:'C.UTF-8'}
    const child=spawnManaged(process.execPath,['--permission','--allow-fs-read='+projectDirectory,'--allow-fs-write='+projectDirectory,'--eval',script],{cwd:projectDirectory,env,stdio:['ignore','pipe','pipe'],windowsHide:true})
    let output='',truncated=false
    const append=(chunk:Buffer)=>{const remaining=65536-output.length;if(remaining>0)output+=chunk.toString('utf8').slice(0,remaining);if(chunk.length>remaining)truncated=true}
    child.stdout.on('data',append);child.stderr.on('data',append)
    let expired=false
    const stop=()=>{void stopProcessTree(child)},timer=setTimeout(()=>{expired=true;stop()},60000)
    signal?.addEventListener('abort',stop,{once:true})
    try{const exitCode=await new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});signal?.throwIfAborted();return {exitCode,output:redactDiagnosticText(output),truncated,timedOut:expired,source:{projectId,sha256:createHash('sha256').update(script).digest('hex')},boundary:'Node.js 权限模式：当前项目文件读写；禁止子进程、原生插件和工作线程。'}}
    finally{clearTimeout(timer);signal?.removeEventListener('abort',stop)}
  }
  async patch(projectId:string,input:{path:string;revision:string;before:string;after:string}){
    assertManagedPath(input.path)
    const document=await this.workspace.read(projectId,input.path,undefined,true)
    if(document.revision!==input.revision)throw Error('文件已变化，请重新读取后应用补丁')
    const count=document.content.split(input.before).length-1
    if(!input.before||count!==1)throw Error('补丁原文需在当前文件中恰好出现一次')
    return this.workspace.save(projectId,{path:input.path,revision:input.revision,content:document.content.replace(input.before,()=>input.after)})
  }
}
