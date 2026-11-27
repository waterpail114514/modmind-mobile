import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const root=path.resolve(import.meta.dirname,'..'), vendor=path.join(root,'vendor/zencode')
const output=path.join(root,'dist/runtime/zencode')
await fs.mkdir(output,{recursive:true})
for(const [name,digest] of Object.entries({
  Parser:'0a409473d26befa14fcfbc0661d1e20a97061e612b508b6f458edf708664021d',
  Shared:'60e302376f03cf7d25b9f3525a57aa91e1c37b9b509b4bb0b9907c7e8875b081',
  CodeModel:'0a6bf2793a8564e69428a030407b6ecc890d994f00274ab1795b9a37cd0fdcdb'
})){
  const file = name+'-0.3.8.jar', cached = path.join(vendor,file)
  let bytes = await fs.readFile(cached).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(!bytes){
    const response=await fetch('https://maven.blamejared.com/org/openzen/zencode/'+name+'/0.3.8/'+file,{signal:AbortSignal.timeout(30000)})
    if(!response.ok)throw Error('获取 ZenCode 解析器失败 '+response.status)
    bytes=Buffer.from(await response.arrayBuffer())
  }
  if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('ZenCode 摘要不符 '+file)
  await fs.mkdir(vendor,{recursive:true})
  await fs.writeFile(cached,bytes)
  await fs.writeFile(path.join(output,file),bytes)
}
const javac=process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin/javac'):'javac'
execFileSync(javac,['--release','17','-encoding','UTF-8','-cp',path.join(output,'*'),'-d',output,path.join(root,'java/MobileZenSyntax.java')],{stdio:'inherit',timeout:30000})
