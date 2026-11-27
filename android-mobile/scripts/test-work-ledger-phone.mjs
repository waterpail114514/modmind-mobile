import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'
import {checkWorkLedger} from './work-ledger-ui.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/work-ledger-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).trim().split(/\s+/)[0]
const {page,close}=await phonePage(),checks=[],errors=[]
page.on('pageerror',error=>errors.push(error.message))
const keys=['project','surface','recent-projects','tool-layout','workspace-mode','messages','active','knowledge-draft'].map(key=>'modmind.mobile.'+key)
const prior=await page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
let fixture,failure
try {
  fixture=await rpc('create',{name:'制作台账验收',namespace:'ledger_fixture_'+stamp,kind:'mod'})
  await page.evaluate(id=>{
    localStorage.setItem('modmind.mobile.project',id)
    localStorage.setItem('modmind.mobile.surface','workspace')
    localStorage.removeItem('modmind.mobile.tool-layout')
    localStorage.removeItem('modmind.mobile.workspace-mode')
  },fixture.id)
  await page.reload()
  await checkWorkLedger({page,rpc,projectId:fixture.id,output,pass(message){checks.push(message);console.log('PASS '+message)}})
  assert.deepEqual(errors,[])
}catch(error){
  failure=error.message
  throw error
}finally{
  await page.evaluate(values=>{
    for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)
  },prior)
  if(fixture){
    await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
    const item=(await rpc('recycle',{operation:'list'})).entries.find(value=>value.projectId===fixture.id)
    if(item)await rpc('recycle',{operation:'purge',entryId:item.id,confirmed:true})
  }
  await page.reload().catch(()=>{})
  await close()
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,errors,failure},null,2))
  console.log(path.join(output,'result.json'))
}
