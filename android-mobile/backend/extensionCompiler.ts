import {promises as fs} from 'node:fs'
import path from 'node:path'
import {createHash} from 'node:crypto'
import extractZip from 'extract-zip'
import {DeveloperService} from '../../src/main/developer/service'
import {prepareFeaturePlugin} from '../../src/main/featurePluginPackage'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {MobileWorkspace} from './workspace'

const installing=new Map<string,Promise<string>>()
async function prepareKit(runtime:string,base:string){
  const name=(await fs.readFile(path.join(runtime,'extension-compiler.sha256'),'utf8')).trim()
  if(!/^[0-9a-f]{64}$/.test(name))throw Error('扩展编译组件摘要无效')
  const folder=path.join(base,name)
  if(await fs.stat(path.join(folder,'build-worker.cjs')).then(s=>s.isFile(),()=>false))return folder
  await fs.mkdir(base,{recursive:true})
  const archive=path.join(runtime,'extension-compiler.zip')
  const bytes=await fs.readFile(archive)
  if(bytes.length>8*1048576||createHash('sha256').update(bytes).digest('hex')!==name)throw Error('扩展编译组件校验失败')
  const staged=await fs.mkdtemp(path.join(base,'unpack-'))
  let count=0,total=0
  try{
    await extractZip(archive,{dir:staged,onEntry(entry){
      total+=entry.uncompressedSize
      if(++count>1600||total>40*1048576)throw Error('扩展编译组件容量超限')
    }})
    await fs.rename(staged,folder)
  }finally{await fs.rm(staged,{recursive:true,force:true})}
  // A runtime upgrade restarts the service before installing a compiler with a new digest.
  for(const old of await fs.readdir(base))if(old!==name&&/^[0-9a-f]{64}$/.test(old)){
    await fs.rm(path.join(base,old),{recursive:true,force:true})
  }
  return folder
}
export async function buildSourceExtension(workspace:MobileWorkspace,owner:string,root:string,folder:string,revision:string,signal?:AbortSignal){
  const binary=process.env.MODMIND_ESBUILD_PATH
  if(!binary||!path.isAbsolute(binary))throw Error('此运行环境缺少配套的 esbuild 编译器')
  const base=path.join(workspace.options.root,'extension-compiler-cache')
  let pending=installing.get(base)
  if(!pending){pending=prepareKit(workspace.options.runtime,base);installing.set(base,pending)}
  let kit:string
  try{kit=await fs.realpath(await pending)}finally{if(installing.get(base)===pending)installing.delete(base)}
  signal?.throwIfAborted()
  const compiler=new DeveloperService(kit,root),state=await compiler.open(folder,false)
  if((await compiler.read(state.project.session,'manifest.json')).revision!==revision)throw Error('清单已变化，请重新读取')
  const builds=path.join(folder,'.modmind-dev','builds')
  const existing=new Set(await fs.readdir(builds).catch(e=>{if(e.code!=='ENOENT')throw e;return [] as string[]}))
  const cancel=()=>{void compiler.cancel()}
  signal?.addEventListener('abort',cancel,{once:true})
  let completed=''
  try{
    const result=await compiler.build(state.project.session,binary)
    signal?.throwIfAborted()
    const archive=path.join(builds,result.id,result.manifest.id+'.mm'+state.project.kind)
    const verified=await prepareFeaturePlugin(archive)
    if(verified.manifest.id!==state.project.id)throw Error('构建产物与扩展工程不匹配')
    const project=await workspace.project(owner),exports=await scopedFilePath(project.path,'exports')
    await fs.mkdir(exports,{recursive:true})
    const temp=await fs.mkdtemp(path.join(exports,'extension-'))
    try{
      const copy=path.join(temp,path.basename(archive))
      await fs.copyFile(archive,copy)
      const artifact=await workspace.artifact(owner,copy,true)
      if(artifact.sha256!==result.archiveSha256)throw Error('扩展构建产物校验失败')
      completed=result.id
      return {artifact,sourceRevision:result.sourceRevision}
    }finally{await fs.rm(temp,{recursive:true,force:true})}
  }finally{
    signal?.removeEventListener('abort',cancel)
    for(const name of await fs.readdir(builds).catch(()=>[] as string[]))if(name!==completed&&!existing.has(name)&&/^[a-f0-9-]{36}$/.test(name)){
      await fs.rm(path.join(builds,name),{recursive:true,force:true})
    }
  }
}
