import {promises as fs} from 'node:fs'
import path from 'node:path'
import {compare, valid} from 'semver'
import {archiveEntries,archiveRead} from '../../src/main/archiveInspection'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {modpackModsRoot} from '../../src/main/modpackPaths'
import type {ModpackManifest, ProjectInfo} from '../../src/shared/types'
import type {VerificationCheck} from './verification'

type Side = 'client'|'server'
type Layer = Side|'both'
type Jar = {file:string;name:string;layer:Layer}
type Mod = Jar & {id:string;version:string;environment:Layer;provides:string[];raw:Record<string,unknown>}
const sides:Side[] = ['client','server']
const idPattern = /^[a-z][a-z0-9_-]{0,127}$/
const descriptorNames = {fabric:'fabric.mod.json',quilt:'quilt.mod.json',forge:'META-INF/mods.toml',neoforge:'META-INF/neoforge.mods.toml'}
const maxJars = 512

function normalizedVersion(value:string) {
  const match=/^(\d+)(?:\.(\d+))?(?:\.(\d+))?((?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/.exec(value)
  return match ? valid(`${match[1]}.${match[2]??'0'}.${match[3]??'0'}${match[4]}`) : null
}

function matchesTerm(version:string, term:string):boolean|undefined {
  if (term==='*') return true
  const wildcard=/^(\d+)(?:\.(\d+))?\.[xX*](?:\.[xX*])*$/.exec(term)
  const current=normalizedVersion(version)
  if(wildcard) return current ? current.split('.').slice(0,wildcard[2]===undefined?1:2).join('.')===wildcard.slice(1,3).filter(Boolean).join('.') : undefined
  const [,operator='',value='']=/^(>=|<=|=|>|<|\^|~)?([^<>=~^]+)$/.exec(term)??[]
  if (!value) return undefined
  const expected=normalizedVersion(value)
  if (!current || !expected) {
    if (operator&&operator!=='=') return undefined
    if (version===value) return true
    return [version,value].some(item=>/^\d+(?:\.\d+){3,}|^\d+(?:\.\d+)*-$/.test(item))?undefined:false
  }
  const order=compare(current,expected)
  switch(operator){
    case '>': return order>0
    case '<': return order<0
    case '>=': return order>=0
    case '<=': return order<=0
    // Fabric's caret keeps the same major even when the major is zero.
    case '^': return order>=0&&current.split('.')[0]===expected.split('.')[0]
    case '~': return order>=0&&current.split('.').slice(0,2).join('.')===expected.split('.').slice(0,2).join('.')
    default: return order===0
  }
}

function matchesRange(version:string, range:unknown):boolean|undefined {
  const alternatives=Array.isArray(range)?range:[range]
  if (!alternatives.length || alternatives.length>32) return undefined
  const results=alternatives.map(value=>{
    if (typeof value!=='string'||!value.trim()||value.length>240||value.includes('||')) return undefined
    const terms=value.trim().split(/\s+/).map(term=>matchesTerm(version,term))
    return terms.includes(false)?false:terms.includes(undefined)?undefined:true
  })
  return results.includes(true)?true:results.includes(undefined)?undefined:false
}

export async function inspectPackCompatibility(project:ProjectInfo,manifest:ModpackManifest,signal:AbortSignal):Promise<VerificationCheck[]> {
  const checks:VerificationCheck[]=[]
  let passed=0, omitted=0
  const add=(id:string,label:string,status:VerificationCheck['status'],detail:string,file?:string)=>{
    if(checks.length>=256||status==='passed'&&passed>=64){omitted++;return}
    if(status==='passed')passed++
    checks.push({id,label,status,detail:detail.slice(0,1200),path:file})
  }
  const modsDirectory=path.relative(project.path,modpackModsRoot(project,manifest)).split(path.sep).join('/')
  const jars:Jar[]=manifest.mods.map(mod=>({file:modsDirectory+'/'+mod.fileName,name:mod.fileName,layer:'both'}))
  for(const side of sides){
    const directory=side+'-overrides/mods'
    const entries=await fs.readdir(await scopedFilePath(project.path,directory),{withFileTypes:true}).catch(error=>{if(error.code==='ENOENT')return [];throw error})
    for(const entry of entries)if(entry.isFile()&&/\.jar$/i.test(entry.name))jars.push({file:directory+'/'+entry.name,name:entry.name,layer:side})
  }
  let incomplete=jars.length>maxJars||manifest.modules.length>0
  if(incomplete)add('compatibility-scope','兼容性范围','warning','最多检查 512 个整合包 JAR，自制模块与内嵌依赖由实际加载器进一步核验')
  const mods:Mod[]=[]
  const loader=project.loader as keyof typeof descriptorNames
  for(const jar of jars.slice(0,maxJars)){
    signal.throwIfAborted()
    try{
      const target=await scopedFilePath(project.path,jar.file)
      const entries=await archiveEntries(target)
      if(!entries.includes(descriptorNames[loader])){
        incomplete=true
        const other=Object.entries(descriptorNames).find(([,descriptor])=>entries.includes(descriptor))?.[0]
        add('loader:'+jar.file,'加载器兼容性',other&&loader==='fabric'?'failed':'warning',other?`${jar.name} 声明 ${other}，目标是 ${project.loader}，请更换目标加载器版本或核对兼容桥`:`${jar.name} 的 ${project.loader} 兼容性未知，未找到可识别的描述`,jar.file)
        continue
      }
      if(loader!=='fabric'){
        add('loader:'+jar.file,'加载器兼容性','warning',`${jar.name} 包含 ${loader} 描述；侧别和版本约束仍需加载器验证`,jar.file)
        continue
      }
      const raw=JSON.parse((await archiveRead(target,'fabric.mod.json',64*1024)).toString('utf8')) as Record<string,unknown>
      if(typeof raw.id!=='string'||!idPattern.test(raw.id)||typeof raw.version!=='string'||!raw.version||raw.version.length>160)throw Error('Fabric ID 或版本描述无效')
      if(raw.environment!==undefined&&raw.environment!=='*'&&raw.environment!=='client'&&raw.environment!=='server'){
        incomplete=true
        add('side:'+jar.file,'兼容侧别','warning',`${jar.name} 的 Fabric 侧别未知，请核对描述`,jar.file)
        continue
      }
      const environment=raw.environment==='client'||raw.environment==='server'?raw.environment:'both'
      if(jar.layer!=='both'&&environment!=='both'&&environment!==jar.layer){
        add('side:'+jar.file,'兼容侧别','failed',`${jar.name} 仅限 ${environment}，却放在 ${jar.layer} 层，请移动或更换 JAR`,jar.file)
        continue
      }
      const scope=jar.layer==='both'?environment:jar.layer
      add('side:'+jar.file,'兼容侧别','passed',`${raw.id} ${raw.version} · ${scope==='both'?'客户端和服务端':scope==='client'?'仅客户端':'仅服务端'}（Fabric 描述）`,jar.file)
      const provides=Array.isArray(raw.provides)?raw.provides.filter((value):value is string=>typeof value==='string'&&idPattern.test(value)).slice(0,64):[]
      incomplete ||= Array.isArray(raw.jars)&&raw.jars.length>0
      mods.push({...jar,id:raw.id,version:raw.version,environment,provides,raw})
    }catch(error){
      incomplete=true
      add('jar:'+jar.file,'模组 JAR','failed',`${jar.name} 无法读取有效元数据，检查 JAR 后重新导入`,jar.file)
    }
  }
  if(loader!=='fabric')return checks
  for(const side of sides){
    const overlays=new Set(jars.filter(jar=>jar.layer===side).map(jar=>jar.name))
    const active=mods.filter(mod=>(mod.layer===side||mod.layer==='both'&&!overlays.has(mod.name))&&(mod.environment==='both'||mod.environment===side))
    const providers=new Map<string,Mod[]>()
    for(const mod of active)for(const id of new Set([mod.id,...mod.provides]))providers.set(id,[...(providers.get(id)??[]),mod])
    const label=side==='client'?'客户端':'服务端'
    for(const [id,matching] of providers)if(matching.length>1)add('duplicate:'+side+':'+id,'重复模组','failed',`${label} ${id} 由 ${matching.map(mod=>mod.name).join('、')} 同时提供，请保留一个兼容版本`,matching[0].file)
    const builtins:Record<string,string|undefined>={minecraft:project.minecraftVersion,java:project.javaVersion===undefined?undefined:String(project.javaVersion),fabricloader:project.loaderVersion}
    for(const mod of active)for(const kind of ['depends','breaks','conflicts'] as const){
      const entries=mod.raw[kind]
      if(!entries||typeof entries!=='object'||Array.isArray(entries))continue
      for(const [id,range] of Object.entries(entries).slice(0,128)){
        if(!idPattern.test(id))continue
        const builtin=Object.hasOwn(builtins,id)
        const versions=builtin?(builtins[id]?[builtins[id]!]:[]):(providers.get(id)??[]).map(candidate=>candidate.version)
        const wanted=JSON.stringify(range).slice(0,200)
        const prefix=`${label} ${mod.id} ${kind==='depends'?'需要':'声明不兼容'} ${id} ${wanted}`
        const issue=(status:VerificationCheck['status'],detail:string)=>add(`${kind}:${side}:${mod.file}:${id}`,'依赖兼容性',status,prefix+'。'+detail,mod.file)
        if(!versions.length){
          if(kind==='depends')issue(incomplete||builtin?'warning':'failed',incomplete||builtin?'当前无法确认满足项，请核对目标版本、内嵌依赖或加载日志':'未找到提供者，请安装匹配的依赖或替换模组')
          continue
        }
        const compatible=versions.map(version=>matchesRange(version,range))
        if(kind==='depends'&&!compatible.includes(true))issue(compatible.includes(undefined)?'warning':'failed',`当前 ${versions.join('、')}，请核对目标版本或更换匹配版本`)
        if(kind!=='depends'&&compatible.includes(true))issue(kind==='breaks'?'failed':'warning',`与当前 ${versions.join('、')} 冲突，请移除或更换其中一个`)
        if(kind!=='depends'&&!compatible.includes(true)&&compatible.includes(undefined))issue('warning','当前版本范围无法可靠判断，请核对加载日志')
      }
    }
  }
  if(omitted)checks.push({id:'compatibility-limit',label:'兼容性范围',status:'warning',detail:`还有 ${omitted} 条结果超过展示上限，请分批核验`})
  return checks
}
