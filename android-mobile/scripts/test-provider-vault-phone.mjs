import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'
import {tapNode} from './phone-publishing-account.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const root='files/home/.modmind-mobile/',old=root+'mod-providers.private.json',sealed=root+'provider-credentials/curseforge.bin'
const device=(args,options={})=>execFileSync(adb,['-d',...args],{timeout:18000,stdio:['pipe','pipe','pipe'],...options})
const exists=file=>{try{device(['shell','run-as','dev.modmind','test','-e',file]);return true}catch(e){if(e.status!==1)throw e;return false}}
for(const file of [old,old+'.pending',sealed,sealed+'.bak'])assert.ok(!exists(file),'This test requires an unused provider, existing user credentials are preserved')
const marker='qa-provider-'+randomUUID(),changed='new-'+randomUUID()
const out=path.resolve(import.meta.dirname,'../test-results/provider-vault-phone',String(Date.now()))
await fs.mkdir(out,{recursive:true})
const restart=async()=>{
  device(['shell','am','force-stop','dev.modmind'])
  device(['shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity'])
  for(let i=0;i<40;i++){try{await rpc('query',{operation:'projects'});return}catch{await delay(400)}}
  throw Error('环境重启超时')
}
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort(),before=await ids()
let fixture,client,prior
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
try{
  // The temporary plaintext fixture exists only for the upgrade exercise and is never used for network access.
  device(['shell','-T','run-as','dev.modmind','tee',old],{input:JSON.stringify({curseForgeApiKey:marker})})
  await restart();assert.ok(!exists(old)&&exists(sealed))
  fixture=await rpc('create',{kind:'modpack',name:'下载凭据验收',namespace:'vault_'+Date.now()})
  const status=async()=>(await rpc('mods',{projectId:fixture.id,operation:'providers'})).providers.find(p=>p.id==='curseforge')
  assert.ok((await status()).configured)
  function ciphertext(){return device(['exec-out','run-as','dev.modmind','cat',sealed])}
  const first=ciphertext()
  assert.ok(first.length>40&&!first.includes(Buffer.from(marker)))
  await assert.rejects(rpc('mods',{projectId:fixture.id,operation:'configure',apiKey:'should-never-persist'}),/安卓来源设置/)
  const connect=async()=>{
    client=await phonePage();const page=client.page
    if(!prior)prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
    await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixture.id)
    await page.reload()
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('添加项目内容').click()
    if(!await button('模组与下载').isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button('模组与下载').click();await page.getByRole('tab',{name:'来源设置'}).click()
    return button('管理 CurseForge 下载凭据')
  }
  let edit=await connect()
  await edit.click();await tapNode('text="取消"');assert.deepEqual(ciphertext(),first)
  await edit.click();await tapNode('class="android.widget.EditText"');device(['shell','input','text',changed]);await tapNode('text="保存到此设备"')
  for(let i=0;i<15&&ciphertext().equals(first);i++)await delay(200)
  const second=ciphertext();assert.ok(!second.equals(first)&&!second.includes(Buffer.from(changed)))
  await client.close();client=undefined
  await restart();assert.ok((await status()).configured)
  const damaged=Buffer.from(second);damaged[damaged.length-1]^=1
  device(['shell','-T','run-as','dev.modmind','tee',sealed],{input:damaged})
  await restart();const invalid=await status();assert.ok(invalid.invalid&&!invalid.configured);assert.ok(!exists(old))
  edit=await connect();await client.page.getByRole('alert').filter({hasText:'下载凭据已失效'}).waitFor()
  await edit.click();await tapNode('text="移除此凭据"')
  for(let i=0;i<20&&exists(sealed);i++)await delay(200)
  assert.ok(!exists(sealed)&&!exists(old));assert.equal((await status()).configured,false)
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify({legacyMigrated:true,plaintextRemoved:true,replacementPersisted:true,cancelPreserved:true,tamperDetected:true,removalVerified:true},null,2))
  console.log('PASS 旧版来源凭据迁移、取消与更换、冷重启回读、损坏检出及移除，未向平台发送请求')
}finally{
  for(const file of [old,old+'.pending',sealed,sealed+'.bak'])if(exists(file))device(['shell','run-as','dev.modmind','rm','-f',file])
  if(prior){if(!client)client=await phonePage();await client.page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await client.page.reload()}
  if(client)await client.close()
  if(fixture){await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const row=(await rpc('recycle',{operation:'list'})).entries.find(r=>r.projectId===fixture.id);if(row)await rpc('recycle',{operation:'purge',entryId:row.id,confirmed:true})}
  await restart();assert.deepEqual(await ids(),before)
}
