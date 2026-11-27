import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/turn-capabilities-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).split(/\s+/)[0]
const {page,close}=await phonePage()
await page.emulateMedia({reducedMotion:'reduce'})
const errors=[],checks=[]
page.on('pageerror',error=>errors.push(error.message))
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects','modmind.mobile.messages']
const prior=await page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
const initial=(await rpc('query',{operation:'projects'})).projects.map(item=>item.id)
let fixture,failure
try {
  fixture=await rpc('create',{name:'轮次能力验收',namespace:'turn_caps_'+stamp,kind:'mod'})
  await page.evaluate(id=>{
    localStorage.setItem('modmind.mobile.project',id)
    localStorage.setItem('modmind.mobile.surface','workspace')
  },fixture.id)
  await page.reload({waitUntil:'domcontentloaded'})
  const message=page.getByRole('textbox',{name:'AI 消息',exact:true}),open=page.getByRole('button',{name:'本轮制作能力',exact:true})
  const draft='核对这个项目的依赖，不更改文件。'
  await message.fill(draft)
  await message.evaluate(element=>element.blur())
  await open.click()
  const sheet=page.getByRole('dialog',{name:'本轮制作能力'})
  const checked=()=>sheet.getByRole('checkbox',{checked:true}).count()
  assert.equal(await checked(),6)
  await sheet.getByRole('checkbox',{name:'文件写入',exact:true}).click()
  await sheet.getByRole('checkbox',{name:'构建与检查',exact:true}).click()
  assert.equal(await checked(),4)
  await page.screenshot({path:path.join(output,'selected.png')})
  const dismiss=()=>sheet.getByRole('button',{name:'关闭本轮制作能力',exact:true}).click()
  await dismiss()
  await sheet.waitFor({state:'hidden'})
  assert.equal(await message.inputValue(),draft)
  await open.click()
  assert.equal(await checked(),4)
  await sheet.getByRole('checkbox',{name:'构建与检查',exact:true}).click()
  assert.equal(await checked(),5)
  await dismiss()
  assert.deepEqual(errors,[])
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  checks.push('OPPO WebView 可逐项关闭与重新开启能力，重开面板保留选择，输入框保留原草稿')
  console.log('PASS '+checks[0])
}catch(error){
  failure=error.message
  throw error
}finally{
  try{
    await page.evaluate(values=>{for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)},prior)
    await page.reload({waitUntil:'domcontentloaded'})
    if(fixture){
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const removed=(await rpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===fixture.id)
      if(removed)await rpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
      assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(item=>item.id),initial)
    }
  }finally{
    await close()
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,errors,failure},null,2))
  }
}
