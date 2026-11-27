import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
import {open as openZip} from 'yauzl'

// The phone fixture creates and compiles this specific sample. Run only that artifact.
const [coreArg,buildArg]=process.argv.slice(2)
const root=path.resolve(import.meta.dirname,'../test-results')
const core=path.resolve(coreArg),build=await fs.realpath(buildArg)
assert.ok(path.dirname(build)===path.join(root,'loader-builds-phone'))
const row=JSON.parse(await fs.readFile(path.join(build,'result.json'),'utf8')).find(r=>r.loader==='velocity'&&r.imported&&r.built)
assert.equal(row.minecraftVersion,'3.4.0')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const coreSha='fb599cbda6a6d01decce5e281f71f51cae7cacffcfafca32a09601f407b0583e'
assert.equal(hash(await fs.readFile(core)),coreSha)
const jar=await fs.readFile(path.join(build,'velocity.jar'));assert.equal(hash(jar),row.sha256)
function defaultConfig(){
  return new Promise((resolve,reject)=>openZip(core,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error)
    zip.once('error',reject);zip.once('end',()=>reject(Error('找不到官方默认配置')))
    zip.on('entry',entry=>{
      if(entry.fileName!=='default-velocity.toml')return zip.readEntry()
      zip.openReadStream(entry,async(e,stream)=>{
        if(e){zip.close();return reject(e)}
        try{resolve(Buffer.concat(await Array.fromAsync(stream)).toString('utf8'))}catch(e){reject(e)}finally{zip.close()}
      })
    });zip.readEntry()
  }))
}
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-velocity-'))
let child
try{
  const portProbe=net.createServer()
  portProbe.listen(0,'127.0.0.1');await once(portProbe,'listening')
  const port=portProbe.address().port
  await new Promise(resolve=>portProbe.close(resolve))
  const sample=await defaultConfig()
  assert.match(sample,/^bind = "0\.0\.0\.0:25565"$/m)
  const config=sample.replace(/^bind = "0\.0\.0\.0:25565"$/m,'bind = "127.0.0.1:'+port+'"')
  await fs.writeFile(path.join(scratch,'velocity.toml'),config)
  await fs.mkdir(path.join(scratch,'plugins','bStats'),{recursive:true})
  await fs.writeFile(path.join(scratch,'plugins','bStats','config.txt'),'enabled=false\nserver-uuid='+randomUUID()+'\n')
  await fs.writeFile(path.join(scratch,'plugins','phone-sample.jar'),jar)
  child=spawn(process.env.JAVA_HOME?path.join(process.env.JAVA_HOME,'bin','java'):'java',['-Xmx384m','-Dterminal.jline=false','-Dterminal.ansi=false','-jar',core],{cwd:scratch,stdio:'pipe',windowsHide:true})
  let log='',stopping=false
  const output=path.join(root,'velocity-runtime')
  await fs.mkdir(output,{recursive:true})
  const collect=chunk=>{
    log=(log+chunk.toString()).slice(-160000)
    if(!stopping&&log.includes('Enabled 0.1.0')&&/Done \(/.test(log)){
      stopping=true;child.stdin.write('shutdown\n')
    }
  }
  child.stdout.on('data',collect);child.stderr.on('data',collect)
  const deadline=setTimeout(()=>child.kill(),45000)
  try{
    const [exitCode]=await once(child,'close')
    await fs.writeFile(path.join(output,'proxy.log'),log)
    assert.equal(exitCode,0,log.slice(-4500))
    assert.ok(stopping&&log.includes('127.0.0.1:'+port)&&log.includes('Disabled 0.1.0'),log.slice(-4500))
    const report={version:'3.4.0',build:566,coreSha256:coreSha,phoneJarSha256:row.sha256,loopbackOnly:true,enabled:true,disabled:true,exitCode}
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(report,null,2))
    console.log('PASS 手机 JAR 在真实 Velocity 代理加载并正常停用',row.sha256)
  }finally{clearTimeout(deadline)}
}finally{
  if(child&&child.exitCode===null&&!child.killed)child.kill()
  await fs.rm(scratch,{recursive:true,force:true})
}
