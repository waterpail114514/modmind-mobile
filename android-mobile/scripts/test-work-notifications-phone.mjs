import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {command,measure,output as samples} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const app='dev.modmind',activity=app+'/dev.modmind.mobile.MainActivity',permission='android.permission.POST_NOTIFICATIONS'
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/work-notifications-phone',String(stamp))
await Promise.all([fs.mkdir(output,{recursive:true}),fs.mkdir(samples,{recursive:true})])
const xml='/data/local/tmp/mm-work-notify-'+stamp+'.xml'
const packagePermission=async()=> (await command(['shell','dumpsys','package',app])).split(/\r?\n/).find(line=>line.includes(permission+': granted='))?.trim()
const originalPermission=await packagePermission()
assert.match(originalPermission,/granted=false/)
assert.doesNotMatch(originalPermission,/USER_FIXED/)
const priorDenial=process.argv.includes('--allow-after-denial')
const installed=(await command(['shell','pm','path',app])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).split(/\s+/)[0]
const initial=(await rpc('query',{operation:'projects'})).projects.map(item=>item.id)
const originalSettings=await rpc('settings',{operation:'read'})
assert.equal(originalSettings.notificationsEnabled,false)
const checks=[],pass=value=>{checks.push(value);console.log('PASS '+value)}
const start=()=>command(['shell','am','start','-W','-f','0x10008000','-n',activity],20000)
const health=async()=>{
  const response=await fetch('http://127.0.0.1:19087/health',{headers:{'x-modmind-token':phoneToken()},signal:AbortSignal.timeout(4000)})
  assert.ok(response.ok)
  return response.json()
}
const eventually=async(read,description,timeout=20000)=>{
  const until=Date.now()+timeout
  do{const value=await read().catch(()=>undefined);if(value)return value;await delay(400)}while(Date.now()<until)
  throw Error(description)
}
const tapLabel=async(...labels)=>{
  const bounds=await eventually(async()=>{
    try{await command(['shell','uiautomator','dump',xml],12000)}
    catch(error){if(error.code!==137||!error.stdout?.includes(xml))throw error}
    const nodes=(await command(['shell','cat',xml])).match(/<node\b[^>]*>/g)??[]
    const node=nodes.find(node=>labels.some(label=>node.includes('text="'+label+'"')))
    return node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
  },'Android control missing: '+labels.join('/'))
  await command(['shell','input','tap',String(Math.round((bounds[0]+bounds[2])/2)),String(Math.round((bounds[1]+bounds[3])/2))])
}
const closeSettings=async()=>connection.page.getByRole('button',{name:'关闭设置',exact:true}).click()
let connection,fixture,buildBudget,receipt,failure
try{
  connection=await phonePage()
  const {page}=connection
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.reload({waitUntil:'domcontentloaded'})
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('切换项目').click()
  await button('设置').click()
  await button('外观与使用').click()
  const setting=page.getByRole('checkbox',{name:'任务结果通知',exact:true})
  if(!priorDenial){
    await setting.click()
    await tapLabel('不允许','不允許','Don’t allow',"Don't allow")
    await page.getByText('通知权限未开启，可稍后在系统设置允许',{exact:true}).waitFor()
    assert.equal((await rpc('settings',{operation:'read'})).notificationsEnabled,false)
    assert.match(await packagePermission(),/granted=false/)
    pass('真机拒绝系统通知权限，应用设置保持关闭')
  }
  await setting.click()
  await tapLabel('允许','允許','Allow')
  await eventually(()=>rpc('settings',{operation:'read'}).then(settings=>settings.notificationsEnabled),'通知设置未启用')
  await closeSettings()

  fixture=await rpc('create',{name:'后台构建验收',namespace:'work_notify_'+stamp,kind:'mod'})
  const task=(operation,extra={})=>rpc('task',{operation,projectId:fixture.id,...extra})
  const tasks=()=>rpc('query',{operation:'tasks',projectId:fixture.id}).then(result=>result.tasks)
  const source=await rpc('query',{operation:'read',projectId:fixture.id,path:'build.gradle'})
  await rpc('write',{operation:'save',projectId:fixture.id,path:'build.gradle',revision:source.revision,content:"plugins { id 'java' }\nsourceSets.main.java.setSrcDirs(['notification-src'])\n"})
  await rpc('write',{operation:'save',projectId:fixture.id,path:'notification-src/Probe.java',revision:null,content:'public final class Probe {}\n'})
  await command(['shell','input','keyevent','3'])
  let currentId
  buildBudget=await measure('notification-background-build',async()=>{
    currentId=(await task('build',{offline:true})).id
    return eventually(async()=>{const current=(await tasks()).find(item=>item.id===currentId);return current?.status!=='running'&&current},'后台构建未完成',75000)
  },{durationMs:80000,stop:async()=>{if(currentId)await task('cancel',{taskId:currentId})}})
  receipt=buildBudget.result
  assert.equal(receipt.status,'completed',receipt.error)
  assert.ok(receipt.artifacts[0]?.sha256)
  await command(['shell','cmd','statusbar','expand-notifications'])
  await tapLabel('构建已完成，可查看产物')
  await eventually(async()=> (await command(['shell','dumpsys','window'])).split(/\r?\n/).some(line=>line.includes('mCurrentFocus=')&&line.includes(app+'/')),'通知未返回 ModMind')
  assert.equal((await tasks()).find(item=>item.id===currentId).artifacts[0].sha256,receipt.artifacts[0].sha256)
  pass('切到桌面后真实 Gradle 完成，Android 通知返回 ModMind，仍可读产物 SHA-256')

  const processBefore=(await command(['shell','pidof',app])).trim()
  await connection.close();connection=undefined
  await command(['shell','cmd','activity','stop-app',app])
  await eventually(()=>command(['shell','pidof',app]).then(()=>false,()=>true),'Android 未停止应用进程')
  await start()
  await eventually(health,'Android 前台服务未重新启动',45000)
  assert.notEqual((await command(['shell','pidof',app])).trim(),processBefore)
  assert.equal((await tasks()).find(item=>item.id===currentId).artifacts[0].sha256,receipt.artifacts[0].sha256)
  pass('Android 系统停止前台服务所属应用，重新打开后仍能读到已完成任务与产物')
}catch(error){failure=error.message;throw error}finally{
  try{
    await command(['shell','cmd','statusbar','collapse']).catch(()=>{})
    await start()
    await eventually(health,'收尾时本地服务不可用',45000)
    if(fixture){
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const entry=(await rpc('recycle',{operation:'list'})).entries.find(item=>item.projectId===fixture.id)
      if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(item=>item.id),initial)
    const current=await rpc('settings',{operation:'read'})
    if(current.notificationsEnabled)await rpc('settings',{operation:'save',revision:current.revision,patch:{notificationsEnabled:false}})
    assert.equal((await rpc('settings',{operation:'read'})).revision,originalSettings.revision)
  }finally{
    await connection?.close().catch(()=>{})
    if(/granted=true/.test(await packagePermission()??'')){
      await command(['shell','am','start','-W','-a','android.settings.APP_NOTIFICATION_SETTINGS','--es','android.provider.extra.APP_PACKAGE',app],20000)
      await tapLabel('允许通知','Allow notifications','允許通知')
    }
    assert.match(await packagePermission(),/granted=false/)
    await command(['shell','rm','-f',xml])
    await start()
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,buildBudget,originalPermission,restoredPermission:await packagePermission(),failure},null,2))
  }
}
