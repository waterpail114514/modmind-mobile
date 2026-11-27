import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const device=(args,opts={})=>execFileSync(process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe',['-d',...args],{timeout:18000,stdio:['pipe','pipe','pipe'],...opts})
const root='files/home/.modmind-mobile/',base=path.resolve(import.meta.dirname,'../test-results')
const exists=file=>{try{device(['shell','run-as','dev.modmind','test','-e',file]);return true}catch(e){if(e.status!==1)throw e;return false}}
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const accountFingerprint=async()=>{
  const rows=[]
  for(const scope of ['settings','workspace','inspiration']){
    const s=await rpc('account',{operation:'status',scope})
    assert.ok(!s.storageIssue);rows.push([s.connected,s.username,s.bound,s.preferences])
  }
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex')
}
const digestFile=path.join(base,'preview19-account-preupgrade.digest')
if(process.argv.includes('--before')){
  await fs.writeFile(digestFile,await accountFingerprint());console.log('记录升级前账号及模型状态摘要');process.exit()
}
const expected=(await fs.readFile(digestFile,'utf8')).trim()
assert.equal(await accountFingerprint(),expected)
assert.ok(!exists(root+'account.json')&&!exists(root+'account.json.pending'))
const restart=async()=>{
  device(['shell','am','force-stop','dev.modmind']);device(['shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity'])
  for(let i=0;i<40;i++){try{await ids();return}catch{await delay(400)}}
  throw Error('本机环境重启超时')
}
const before=await ids(),fixture=await rpc('create',{kind:'mod',name:'私有资料验收',namespace:'seal_'+Date.now()})
assert.match(fixture.id,/^[a-f0-9-]{36}$/)
const original=root+'git-credentials-'+fixture.id+'.private.json',cipher=original+'.sealed',marker='fixture-'+randomUUID()
const readFixture=()=>device(['exec-out','run-as','dev.modmind','cat',cipher])
const putFixture=(name,bytes)=>device(['shell','-T','run-as','dev.modmind','tee',name],{input:bytes})
const git=async(operation,fields={})=>rpc('git',{operation,projectId:fixture.id,revision:(await rpc('git',{operation:'status',projectId:fixture.id})).revision,confirmed:true,...fields})
try{
  assert.ok(!exists(original)&&!exists(cipher))
  await git('init',{name:'Private document fixture',email:'fixture@example.invalid'})
  putFixture(original+'.pending',JSON.stringify({origin:{username:'fixture',password:marker}}))
  await restart();assert.equal(await accountFingerprint(),expected)
  assert.ok(!exists(original)&&!exists(original+'.pending')&&exists(cipher))
  const first=readFixture();assert.ok(!first.includes(Buffer.from(marker)))
  // Read the migrated credentials when setting a remote. JGit only writes local configuration here.
  await git('remote',{remote:'origin',url:'https://example.invalid/fixture.git'})
  await git('credentials',{remote:'origin',username:'fixture',password:marker+'-new'})
  const updated=readFixture();assert.ok(!first.equals(updated)&&!updated.includes(Buffer.from(marker)))
  const damaged=Buffer.from(updated);damaged[damaged.length-1]^=1;putFixture(cipher,damaged)
  await assert.rejects(git('credentials',{remote:'origin',username:'fixture',password:'synthetic'}),/完整性/)
  assert.deepEqual(readFixture(),damaged)
  putFixture(cipher,updated);await restart()
  await git('remote',{remote:'second',url:'https://example.invalid/fixture-two.git'})
  assert.equal(await accountFingerprint(),expected)
  console.log('PASS OPPO 密钥迁移、账号及三处模型设置保留、实际 Git 读取和更换本机凭据、篡改拒绝、恢复后冷启动')
}finally{
  for(const name of [original,original+'.pending',cipher])if(exists(name))device(['shell','run-as','dev.modmind','rm',name])
  await rpc('project',{projectId:fixture.id,operation:'delete',confirmed:true})
  const entry=(await rpc('recycle',{operation:'list'})).entries.find(r=>r.projectId===fixture.id)
  if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
  assert.deepEqual(await ids(),before)
}
