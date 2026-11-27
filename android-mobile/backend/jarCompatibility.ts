import {createHash} from 'node:crypto'
import {crc32} from 'node:zlib'
import {normalizeClassReference,scanClassFile} from '../../feature-plugins/decompile/src/main/classReferenceScanner'
import {archiveRead} from '../../src/main/archiveInspection'
import type {JarCompatibilityPage,JarReferenceRisk} from '../shared/jarCompatibility'
import {comparisonSource,loadJar} from './uploadedJar'

const classLimit=512*1024
const batchLimit=4*1024*1024
const versionedEntry=/^META-INF\/versions\/\d+\/(.+\.class)$/
const ordinaryClass=(path:string)=>path.endsWith('.class')&&!path.startsWith('META-INF/')&&!/(^|\/)(module-info|package-info)\.class$/.test(path)
type Input={path:string;beforePath:string;afterPath:string;beforeRevision?:string;afterRevision?:string;revision?:string;offset?:number;query?:string}

export async function checkJarCompatibility(root:string,input:Input,signal?:AbortSignal):Promise<JarCompatibilityPage>{
  const paths=[input.path,input.beforePath,input.afterPath]
  if(new Set(paths.map(path=>path.replaceAll('\\','/').toLowerCase())).size!==3)throw Error('请选择使用方和两个不同的依赖 JAR')
  const [source,before,after]=await Promise.all([
    loadJar(root,{path:input.path},signal),
    loadJar(root,{path:input.beforePath,revision:input.beforeRevision},signal),
    loadJar(root,{path:input.afterPath,revision:input.afterRevision},signal)
  ])
  const query=input.query?.trim().toLowerCase()??''
  const revision=createHash('sha256').update(JSON.stringify([source.source,before.source,after.source,query])).digest('hex')
  const offset=input.offset??0
  if((input.revision||offset)&&input.revision!==revision)throw Object.assign(Error('JAR 或筛选条件已变化，请重新检查'),{code:'CONFLICT'})
  const files=source.index.entries.filter(entry=>ordinaryClass(entry.path)).sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
  const oldEntries=new Map(before.index.entries.filter(entry=>ordinaryClass(entry.path)).map(entry=>[entry.path,entry]))
  const newEntries=new Map(after.index.entries.filter(entry=>ordinaryClass(entry.path)).map(entry=>[entry.path,entry]))
  const versioned=new Map<string,string>()
  for(const entry of after.index.entries){
    const classPath=versionedEntry.exec(entry.path)?.[1]
    if(classPath&&!versioned.has(classPath))versioned.set(classPath,entry.path)
  }
  const findings:JarReferenceRisk[]=[]
  const coverage={scanned:0,skipped:0,total:files.length,versioned:source.index.entries.filter(entry=>versionedEntry.test(entry.path)).length}
  let totalFindings=0,responseBytes=0,bytes=0,index=offset
  for(;index<files.length&&index-offset<24;index++){
    signal?.throwIfAborted()
    const file=files[index]
    if(file.size>classLimit){coverage.skipped++;continue}
    if(bytes+file.size>batchLimit)break
    bytes+=file.size
    const data=await archiveRead(source.target,file.path,classLimit)
    const parsed=data.length===file.size&&crc32(data)===file.crc32?scanClassFile(data):null
    if(!parsed||parsed.className+'.class'!==file.path){coverage.skipped++;continue}
    coverage.scanned++
    for(const internal of new Set(parsed.referencedClasses.map(normalizeClassReference))){
      if(!internal||internal.length>400)continue
      const symbol=internal.replaceAll('/','.')
      if(query&&!symbol.toLowerCase().includes(query)&&!file.path.toLowerCase().includes(query))continue
      const classPath=internal+'.class'
      const baseline=oldEntries.get(classPath),target=newEntries.get(classPath),alternate=versioned.get(classPath)
      if(!baseline||target&&target.crc32===baseline.crc32&&target.size===baseline.size)continue
      const status=target?'changed':alternate?'versioned':'missing'
      const targetEntry=target?.path??alternate
      const finding:JarReferenceRisk={symbol,sourceClass:file.path,baselineEntry:baseline.path,status,...(targetEntry?{targetEntry}:{})}
      totalFindings++
      responseBytes+=Buffer.byteLength(JSON.stringify(finding))
      if(responseBytes<=12*1024&&findings.length<48)findings.push(finding)
    }
  }
  const identities=await Promise.all([source,before,after].map(jar=>comparisonSource(jar,signal)))
  await Promise.all([source,before,after].map(jar=>jar.confirm()))
  return {source:identities[0],before:identities[1],after:identities[2],revision,runtime:'not_evaluated',coverage,findings,totalFindings,
    offset,nextOffset:index<files.length?index:null}
}
