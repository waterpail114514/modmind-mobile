import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {ZipFile} from 'yazl'
import {command} from './b00-device.mjs'
import {phonePicker} from './phone-picker.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const name='mm-hand-'+randomUUID().slice(0,8)+'.jar'
const out=path.resolve(import.meta.dirname,'../test-results/manual-mod-phone',String(Date.now()))
await fs.mkdir(out,{recursive:true})
const archive=new ZipFile()
archive.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id:'manual_fixture',name:'验收模组',version:'1.0.0',environment:'*'})),'fabric.mod.json')
archive.addBuffer(Buffer.from(JSON.stringify({type:'minecraft:crafting_shapeless',ingredients:[{item:'minecraft:sugar_cane'}],result:{id:'minecraft:paper'}})),'data/manual_fixture/recipe/paper.json')
archive.addBuffer(await fs.readFile(path.resolve(import.meta.dirname,'../../LICENSE')),'LICENSE')
archive.end()
const parts=[];for await(const part of archive.outputStream)parts.push(part)
const bytes=Buffer.concat(parts),sha256=createHash('sha256').update(bytes).digest('hex'),file=path.join(out,name)
await fs.writeFile(file,bytes)
const {page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const before=await ids(),remote='/sdcard/Download/'+name,xml='/data/local/tmp/'+name+'.xml',picker=phonePicker(xml)
let projectId
try{
  await command(['push',file,remote])
  projectId=(await rpc('create',{kind:'modpack',name:'人工回收验收',namespace:'hand_'+Date.now()})).id
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload();await button('添加项目内容').click()
  if(!await button('模组与下载').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('模组与下载').click();await page.getByText('手动获取模组',{exact:true}).click()
  const pending=button('选择已下载的 JAR 并校验'),field=page.getByLabel('发布者的 SHA-256')
  assert.equal(await pending.isDisabled(),true)
  const mods=async()=>(await rpc('mods',{operation:'installed',projectId})).manifest.mods
  await field.fill('0'.repeat(64));await pending.click();await picker.focus(/documentsui|filemanager/i)
  await command(['shell','input','keyevent','KEYCODE_BACK']);await picker.focus(/dev\.modmind/)
  assert.equal((await mods()).length,0)
  await pending.click();await picker.focus(/documentsui|filemanager/i);await picker.selectDownload(name)
  await page.getByRole('alert').filter({hasText:'SHA-256 不符'}).waitFor();assert.equal((await mods()).length,0)
  await field.fill(sha256);await pending.click();await picker.focus(/documentsui|filemanager/i);await picker.selectDownload(name)
  await page.getByText('已核对并导入 '+name,{exact:true}).waitFor()
  const item=(await mods()).find(i=>i.fileName===name);assert.equal(item.sha256,sha256)
  await page.screenshot({path:path.join(out,'verified.png')})
  await fs.writeFile(path.join(out,'result.json'),JSON.stringify({verified:sha256,bytes:bytes.length,cancelled:true,mismatchPreserved:true,projectId},null,2))
  console.log('PASS Android 系统选择器取消、错误文件摘要拒绝、正确 JAR 导入并在当前工程回读 SHA-256')
}finally{
  await command(['shell','rm','-f',remote,xml])
  try{
    await page.evaluate(rows=>{for(const [key,value] of rows){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)}},prior)
    await page.reload()
    if(projectId){await rpc('project',{operation:'delete',projectId,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===projectId);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}
    assert.deepEqual(await ids(),before)
  }finally{await close()}
}
