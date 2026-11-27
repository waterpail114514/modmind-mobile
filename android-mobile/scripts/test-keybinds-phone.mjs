// Unlocked dev.modmind, open debug WebView and active port 19087 forward.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {adb,command} from './b00-device.mjs'
import {originalOptions,verifyKeybindUi} from './keybind-ui-fixture.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),optionsPath='overrides/options.txt'
const output=path.resolve(import.meta.dirname,'../test-results/keybinds-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const apk=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(apk)
const apkSha256=(await command(['shell','sha256sum',apk],20000)).trim().split(/\s+/)[0]
assert.match(apkSha256,/^[a-f0-9]{64}$/)
const pageErrors=[],initialProjects=(await rpc('query',{operation:'projects'})).projects.map(project=>project.id)
let fixtureId,attached,previous,receipt,viewport,failure,cleanupError
try{
  const fixture=await rpc('create',{name:'玩家预设验收 '+stamp.toString(36),namespace:'keybind_ui_'+stamp,kind:'modpack'})
  fixtureId=fixture.id
  const project=(operation,input={})=>rpc('project',{operation,projectId:fixtureId,...input})
  const readOptions=()=>execFileSync(adb,['-d','exec-out','run-as','dev.modmind','cat','files/home/.modmind-mobile/projects/'+fixtureId+'/'+optionsPath],{encoding:'utf8',timeout:10000,maxBuffer:128*1024})
  await rpc('write',{operation:'save',projectId:fixtureId,path:optionsPath,revision:null,content:originalOptions})
  assert.equal(readOptions(),originalOptions)
  const original=await project('keybinds')
  assert.deepEqual(original.conflicts,[])
  assert.equal(original.path,optionsPath)
  const rejected={
    version:'1.20.1',revision:original.revision,bindings:{'key_example.open':'key.keyboard.k'}
  }
  await assert.rejects(()=>project('keybind_apply',rejected),/版本.*不同/)
  assert.equal(readOptions(),originalOptions)

  attached=await phonePage()
  const {page}=attached
  await page.emulateMedia({reducedMotion:'reduce'})
  page.on('pageerror',error=>pageErrors.push(error.message))
  previous=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixtureId)
  await page.reload()
  await page.getByRole('textbox',{name:'AI 消息',exact:true}).waitFor({timeout:30000})
  viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
  await verifyKeybindUi(page,{readOptions,output})
  const current=await project('keybinds')
  assert.equal(current.bindings['key_example.open'],'key.keyboard.k')
  assert.deepEqual(current.unsupported,[{action:'key_forge.action',line:4}])
  await assert.rejects(()=>project('keybind_apply',{...rejected,version:original.version}),/options.txt 已变化/)
  assert.deepEqual(pageErrors,[])
  receipt={path:current.path,version:current.version,before:original.revision,after:current.revision,unsupported:current.unsupported}
  console.log('PASS MIG-018.09 真机玩家预设定位冲突，取消保留输入和原文件，修正保存后重开，跨版本及陈旧修订拒绝，原格式按键逐字节保留')
}catch(error){
  failure=String(error.message)
  throw error
}finally{
  try{
    if(previous&&attached){
      await attached.page.evaluate(values=>{for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)},previous)
      await attached.page.reload()
    }
    if(fixtureId&&!failure){
      await rpc('project',{operation:'delete',projectId:fixtureId,confirmed:true})
      const removed=(await rpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===fixtureId)
      if(removed)await rpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
      assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(project=>project.id),initialProjects)
    }
  }catch(error){cleanupError=String(error.message)}
  await attached?.close()
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,viewport,receipt,failure,cleanupError,pageErrors,...(failure||cleanupError?{fixtureId}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
