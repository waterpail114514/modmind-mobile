import {Script} from 'node:vm'
import {execFile} from 'node:child_process'
import path from 'node:path'
import {nativeRuntimeEnv} from './nativeRuntimeEnv'
import {packScriptRole,type PackScriptCheckResult} from '../shared/packContent'
import type {MobileWorkspace} from './workspace'

export async function checkPackScript(
  workspace:MobileWorkspace,projectId:string,relative:string,revision:string,signal?:AbortSignal
):Promise<PackScriptCheckResult>{
  const role=packScriptRole(relative)
  if(!role)throw Error('请选择 KubeJS 的 .js 或 CraftTweaker scripts 目录内的 .zs 脚本')
  const file=await workspace.read(projectId,relative,undefined,true)
  if(!file.exists||file.revision!==revision)throw Object.assign(Error('脚本已变化，请重新读取'),{code:'CONFLICT'})
  const source={path:relative,revision,role,runtime:'not_run' as const}
  if(role==='crafttweaker'){
    const home=workspace.options.javaHome || process.env.JAVA_HOME || (process.env.PREFIX && path.join(process.env.PREFIX,'lib/jvm/java-21-openjdk'))
    const java=home?path.join(home,'bin',process.platform==='win32'?'java.exe':'java'):'java'
    const directory=path.join(workspace.options.runtime,'zencode')
    const output=await new Promise<string>((resolve,reject)=>{
      const child=execFile(java,['-Xmx64m','-XX:+UseSerialGC','-Dfile.encoding=UTF-8','-cp',[directory,path.join(directory,'*')].join(path.delimiter),'MobileZenSyntax'],
        {env:{...nativeRuntimeEnv(),...(home?{JAVA_HOME:home}:{})},cwd:directory,signal,timeout:12000,killSignal:'SIGKILL',maxBuffer:16384,windowsHide:true},
        (error,stdout)=>error?reject(Error('ZenCode 解析器未完成，请检查 Java 环境或缩小脚本后重试')):resolve(stdout.trim()))
      child.stdin?.on('error',()=>{});child.stdin?.end(file.content,'utf8')
    })
    signal?.throwIfAborted()
    if(output==='OK')return {...source,syntax:'valid'}
    const diagnostic=/^ERROR (\d+) (\d+) ([A-Za-z0-9+/=]+)$/.exec(output)
    if(!diagnostic)throw Error('ZenCode 解析器返回了未知结果')
    return {...source,syntax:'error',diagnostic:{line:Number(diagnostic[1]),column:Number(diagnostic[2]),message:Buffer.from(diagnostic[3],'base64').toString('utf8')}}
  }
  try {
    new Script(file.content,{filename:'pack-script.js'})
    return {...source,syntax:'valid'}
  } catch(error) {
    if(!(error instanceof SyntaxError))throw error
    const stack=error.stack?.split('\n')
    const line=Number(stack?.[0]?.match(/^pack-script\.js:(\d+)$/)?.[1])
    const column=1+(stack?.[2]?.indexOf('^')??-1)
    return {...source,syntax:'error',diagnostic:{
      message:error.message.slice(0,240),...(line>0?{line}:{}),...(column>0?{column}:{})
    }}
  }
}
