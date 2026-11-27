import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import yazl from 'yazl'
import {adb,command,measure,output as samples,overBudget,sample} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/build-preflight-phone',String(stamp))
await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(samples,{recursive:true})])
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).trim().split(/\s+/)[0]
const {page,close}=await phonePage(),errors=[],checks=[]
page.on('pageerror',error=>errors.push(error.message))
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['project','surface','recent-projects','tool-layout','workspace-mode','messages','active','editor-tabs'].map(key=>'modmind.mobile.'+key)
const prior=await page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
const repo=new yazl.ZipFile()
repo.addBuffer(Buffer.from('Manifest-Version: 1.0\n\n'),'META-INF/MANIFEST.MF');repo.end()
const jar=Buffer.concat(await Array.fromAsync(repo.outputStream))
const group='preflightfixture'+stamp
let fixture,active,failure
const tasks=()=>rpc('query',{operation:'tasks',projectId:fixture.id}).then(value=>value.tasks)
const read=file=>rpc('query',{operation:'read',projectId:fixture.id,path:file})
const write=async(file,content)=>rpc('write',{operation:'save',projectId:fixture.id,path:file,content,revision:(await read(file)).revision})
const cancel=async()=>{
  const current=(await tasks()).find(task=>task.status==='running')
  if(current)await rpc('task',{operation:'cancel',projectId:fixture.id,taskId:current.id})
}
async function publish(name,transitive){
  const directory=`files/home/.modmind-mobile/projects/${fixture.id}/repository/${group}/${name}/1.0`
  assert.match(fixture.id,/^[a-f0-9-]{36}$/)
  assert.match(name,/^[a-z-]+$/)
  const pom=`<project><modelVersion>4.0.0</modelVersion><groupId>${group}</groupId><artifactId>${name}</artifactId><version>1.0</version>${transitive?`<dependencies><dependency><groupId>${group}</groupId><artifactId>${transitive}</artifactId><version>1.0</version></dependency></dependencies>`:''}</project>`
  for(const [extension,content] of [['pom',pom],['jar',jar]]){
    const target=`${directory}/${name}-1.0.${extension}`
    await new Promise((resolve,reject)=>{
      const child=spawn(adb,['-d','shell','-T',`run-as dev.modmind sh -c 'mkdir -p ${directory} && test ! -e ${target} && cat > ${target}'`],{stdio:['pipe','ignore','pipe'],timeout:10000})
      let error='';child.stderr.on('data',value=>{error+=value});child.stdin.on('error',reject);child.on('error',reject)
      child.on('exit',code=>code===0?resolve():reject(Error(error)));child.stdin.end(content)
    })
  }
}
async function run(label,expected){
  const gate=Date.now()+120000
  while(true){
    const state=await sample('MIG-005.05 '+label)
    assert.ok(!overBudget(state))
    if(state.temperatures.some(value=>value.type===3)&&state.temperatures.every(value=>value.type!==3||value.celsius<39))break
    if(Date.now()>=gate)throw Error('OPPO did not cool before '+label)
    await delay(5000)
  }
  const before=new Set((await tasks()).map(task=>task.id))
  active=true
  const measurement=await measure('MIG-005.05 '+label,async()=>{
    await button('检查构建依赖').click()
    while(true){
      const current=(await tasks()).find(task=>!before.has(task.id))
      if(current&&current.status!=='running')return current
      await delay(400)
    }
  },{durationMs:65000,stop:cancel})
  active=false
  const task=measurement.result,log=await rpc('query',{operation:'task_log',projectId:fixture.id,taskId:task.id})
  checks.push({label,measurement,log})
  assert.equal(task.status,expected,log.content)
  assert.equal(task.kind,'dependency-preflight')
  assert.deepEqual(task.artifacts,[])
  return {task,log}
}

try{
  fixture=await rpc('create',{name:'Gradle 依赖预检验收',kind:'mod',namespace:'preflight_phone_'+stamp})
  assert.equal((await rpc('query',{operation:'build_preparation',projectId:fixture.id})).distribution.ready,true)
  await write('settings.gradle',`rootProject.name = '${fixture.namespace}'\n`)
  const script=`plugins { id 'java' }\nrepositories { maven { url = uri('repository') } }\ndependencies {\n  implementation '${group}:parent:1.0'\n  implementation '${group}:absent:1.0'\n}\n`
  await write('build.gradle',script)
  await publish('parent','transitive-child');await publish('available')
  await page.evaluate(id=>{
    localStorage.setItem('modmind.mobile.project',id)
    localStorage.setItem('modmind.mobile.surface','workspace')
    localStorage.removeItem('modmind.mobile.tool-layout')
    localStorage.removeItem('modmind.mobile.workspace-mode')
  },fixture.id)
  await page.reload()
  const open=async()=>{await button('添加项目内容').click();await button('构建记录').click()}
  await open()
  const rejected=await run('direct-and-transitive','failed')
  assert.match(rejected.task.error,new RegExp(`${group}:absent:1.0.*${group}:transitive-child:1.0`))
  assert.ok(rejected.log.locations.some(location=>location.path==='build.gradle'&&location.line===5&&location.editable))
  await page.getByText('查看日志',{exact:true}).first().click()
  await button('build.gradle:5').click()
  await page.locator('.cm-activeLine').filter({hasText:`${group}:absent:1.0`}).waitFor()
  const editor=page.locator('.cm-content')
  await editor.press('Control+a');await page.keyboard.insertText(script.replace(':absent:1.0',':available:1.0'))
  await button('保存').click()
  await page.getByText('已保存',{exact:true}).waitFor()
  assert.equal((await read('build.gradle')).content,script.replace(':absent:1.0',':available:1.0'))
  await page.screenshot({path:path.join(output,'repair.png')})
  await button('关闭构建记录').click()
  await page.getByRole('dialog',{name:'构建记录',exact:true}).waitFor({state:'detached'})
  await open()
  const remaining=await run('transitive-only','failed')
  assert.match(remaining.task.error,new RegExp(`${group}:transitive-child:1.0`))
  assert.doesNotMatch(remaining.task.error,/:absent:/)
  await publish('transitive-child')
  const confirmed=await run('resolved','completed')
  assert.equal(confirmed.task.evidence.dependencyConfigurations,2)
  assert.deepEqual(errors,[])
  console.log('PASS OPPO real Gradle preflight points to the exact saved line, reports the remaining transitive dependency, and passes after repair')
}catch(error){failure=error.message;throw error}finally{
  if(active)await cancel().catch(()=>{})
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
