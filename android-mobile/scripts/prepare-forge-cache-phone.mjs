import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

// A previously built, local ForgeGradle cache can supply the mapping step on
// this debug device. The APK and project exports never include this game JAR.
const source=process.argv[2]
if(!source)throw Error('请传入本机已构建 Forge 1.20.1-47.4.0 的 Gradle 缓存目录')
const relative='caches/forge_gradle/minecraft_user_repo/net/minecraftforge/forge/1.20.1-47.4.0_mapped_official_1.20.1'
const base='forge-1.20.1-47.4.0_mapped_official_1.20.1.jar'
const expected={
  '.input':'17e7ef3309cf793bb1c39f49b7e0b7aa9ed8cc4dcbab22f3c5b839efd0be87b3',
  '.sha1':'40b3c26ee7d70f5bac0fd7bc0d1d70d4bf82aa2a717b67ea6defdd28d5a212a8',
  '':'c8860a20ce975662882ad40016250e9cbae7deb0e719163f4ec39d835a6c0168'
}
const directory='files/home/.modmind-mobile/gradle-cache/'+relative
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const run=(...args)=>execFileSync(adb,['-d','shell','run-as','dev.modmind',...args],{encoding:'utf8',timeout:15000})
const digest=data=>createHash('sha256').update(data).digest('hex')
const files=await Promise.all(Object.entries(expected).map(async([ext,hash])=>{
  const name=base+ext,local=path.resolve(source,relative,name),file=await fs.readFile(local)
  assert.equal(digest(file),hash,'本机的受管缓存摘要不一致 '+name)
  return {target:directory+'/'+name,local,hash}
}))
run('mkdir','-p',directory)
const existing=new Set(run('ls',directory).trim().split(/\s+/))
for(const {target,hash} of files)if(existing.has(path.posix.basename(target))){
  assert.equal(run('sha256sum',target).split(/\s/)[0],hash,'设备已有不同缓存')
}
for(const {target,local,hash} of files){
  if(existing.has(path.posix.basename(target)))continue
  const nonce=randomUUID(),temp=directory+'/qa-'+nonce,transfer='/data/local/tmp/modmind-qa-forge-'+nonce
  try{
    execFileSync(adb,['-d','push',local,transfer],{stdio:'ignore',timeout:120000})
    // Both paths here are constructed from fixed ASCII names and a generated UUID.
    execFileSync(adb,['-d','shell','cat '+transfer+' | run-as dev.modmind tee '+temp+' >/dev/null'],{timeout:120000})
    run('chmod','600',temp)
    assert.equal(run('sha256sum',temp).split(/\s/)[0],hash)
    run('mv','-n',temp,target)
    assert.equal(run('sha256sum',target).split(/\s/)[0],hash)
  }finally{try{run('rm','-f',temp)}finally{execFileSync(adb,['-d','shell','rm','-f',transfer])}}
}
console.log('ForgeGradle 映射依赖已按三个固定摘要核对，设备原缓存已保留')
