// Unlocked dev.modmind with a live 19087 debug forward. --manual-approval exercises decline and consent.
// No game launch. On success deletes only its fixture; on failure records the fixture for diagnosis.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {parse} from 'ftbq-nbt'
import {adb,command} from './b00-device.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),base='http://127.0.0.1:19087'
const output=path.resolve(import.meta.dirname,'../test-results/ftb-chapters-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const health=await fetch(base+'/health',{headers:{'x-modmind-token':phoneToken()},signal:AbortSignal.timeout(3000)})
assert.equal(health.status,200)
const {version}=await health.json()
const packageInfo=await command(['shell','dumpsys','package','dev.modmind'])
assert.match(packageInfo,/pkgFlags=\[[^\]]*DEBUGGABLE/)
const versionCode=Number(packageInfo.match(/versionCode=(\d+)/)?.[1])
const apk=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(apk,'Cannot identify installed debug APK')
const apkSha256=(await command(['shell','sha256sum',apk],20000)).trim().split(/\s+/)[0]
assert.match(apkSha256,/^[a-f0-9]{64}$/)
const apiLevel=Number((await command(['shell','getprop','ro.build.version.sdk'])).trim())
const checks=[],clients=[]
const pass=message=>{checks.push(message);console.log('PASS '+message)}
const folder='overrides/config/ftbquests/quests/chapters/'
const chapter={chapterId:'phone_intro',title:'真机 FTB 任务章节',quests:[
  {id:'start',title:'开始',description:'准备第一组物品\n然后合成',tasks:[{id:'goal',type:'checkmark',title:'阅读指南'}]},
  {id:'craft',title:'合成',dependencies:['start'],tasks:[{id:'goal',type:'item',title:'工作台',item:'minecraft:crafting_table'}],rewards:[{id:'iron',type:'item',item:'minecraft:iron_ingot',count:2},{id:'xp',type:'xp',xp:25}]}
]}

async function mcp(projectId,readOnly){
  const {configFile}=await rpc('session',{projectId,readOnly})
  const prefix='/data/data/dev.modmind/files/u',home='/data/data/dev.modmind/files/home'
  const child=spawn(adb,['-d','shell','-T','run-as','dev.modmind','env','HOME='+home,'PREFIX='+prefix,'PATH='+prefix+'/bin:/system/bin','MODMIND_BRIDGE_CONFIG='+configFile,prefix+'/bin/node',home+'/.modmind-mobile/runtime/mcp-server.mjs'],{stdio:['pipe','pipe','pipe']})
  clients.push(child)
  const pending=new Map()
  let seq=0,stderr=''
  child.stderr.on('data',bytes=>{stderr=(stderr+bytes).slice(-800)})
  createInterface({input:child.stdout}).on('line',line=>{
    try{const response=JSON.parse(line);pending.get(response.id)?.(response);pending.delete(response.id)}catch{}
  })
  const request=(method,params)=>new Promise((resolve,reject)=>{
    const id=++seq
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Phone MCP timed out '+stderr.replace(/[a-f0-9]{64}/g,'<redacted>')))},25000)
    pending.set(id,packet=>{clearTimeout(timer);resolve(packet)})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  assert.ok((await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'phone-ftb-verification',version:'1'}})).result?.capabilities.tools)
  return {request,async tool(args,{reject,decision,beforeDecision}={}){
    const call=request('tools/call',{name:'modmind_mobile_project',arguments:args})
    let settled=false,found=false
    void call.then(()=>{settled=true},()=>{settled=true})
    if(decision!==undefined)for(let attempt=0;attempt<24&&!settled;attempt++){
      const {pending:approvals}=await rpc('settings',{operation:'approvals'})
      const approval=approvals.find(item=>item.projectId===projectId&&item.title==='生成 FTB 任务章节'&&item.path===args.chapter.chapterId)
      if(approval){
        assert.match(approval.detail,/创建一个 FTB Quests 章节/)
        await beforeDecision?.()
        await rpc('settings',{operation:'decide',id:approval.id,allow:decision})
        found=true
        break
      }
      await wait(125)
    }
    if(decision!==undefined)assert.ok(found,'Expected fixture-scoped manual approval was not presented')
    const packet=await call
    assert.ok(!packet.error,JSON.stringify(packet.error))
    const response=packet.result
    const body=response.content.find(item=>item.type==='text')?.text
    if(reject){assert.ok(response.isError,body);assert.match(body,reject);return}
    assert.ok(!response.isError,body)
    return JSON.parse(body)
  }}
}

const initialProjects=(await rpc('query',{operation:'projects'})).projects.map(project=>project.id)
const originalSettings=await rpc('settings',{operation:'read'})
let fixture,failure,cleanupError,manual=originalSettings.approvalMode==='manual',changedMode=false,sourceReceipt
try{
  if(!manual&&process.argv.includes('--manual-approval')){
    await rpc('settings',{operation:'save',patch:{approvalMode:'manual'},revision:originalSettings.revision})
    changedMode=true
    manual=true
  }
  fixture=await rpc('create',{name:'FTB 真机验收 '+stamp.toString(36),namespace:'ftb_phone_'+stamp,kind:'modpack'})
  const projectId=fixture.id,sourcePath=folder+chapter.chapterId+'.snbt'
  const read=relative=>rpc('query',{operation:'read',projectId,path:relative})
  const oldPath=folder+'existing.snbt',oldSource='{id:"123456789ABCDEF0",filename:"existing",title:"Existing",quests:[],unknown:{value:9223372036854775807L}}\n'
  await rpc('write',{operation:'save',projectId,path:oldPath,revision:null,content:oldSource})
  const original=await read(oldPath)
  const writer=await mcp(projectId,false)
  const discovery=(await writer.request('tools/list',{})).result.tools.find(tool=>tool.name==='modmind_mobile_project')
  for(const operation of ['ftb_chapters','ftb_chapter_read','ftb_chapter_generate'])assert.ok(discovery.inputSchema.properties.operation.enum.includes(operation))
  assert.ok((await writer.tool({operation:'ftb_chapters'})).chapters.some(value=>value.path===oldPath&&value.sha256===original.revision))
  const generate={operation:'ftb_chapter_generate',chapter}
  const unmodified=async()=>assert.equal((await read(sourcePath)).exists,false)
  await writer.tool({...generate,projectId:'00000000-0000-0000-0000-000000000000'},{reject:/PROJECT_SCOPE/})
  await writer.tool({...generate,chapter:{...chapter,chapterId:'../unsafe'}},{reject:/参数|pattern/i})
  if(manual){
    await writer.tool(generate,{decision:false,beforeDecision:unmodified,reject:/未获允许/})
    await unmodified()
    pass('手动审批显示夹具、章节和写入范围，拒绝时磁盘无新章节')
  }else console.log('SKIP 手动审批分支，传入 --manual-approval 可临时切换并还原')
  const created=await writer.tool(generate,manual?{decision:true,beforeDecision:unmodified}:{})
  assert.equal(created.chapter.path,sourcePath)
  const actual=await read(sourcePath)
  assert.equal(actual.revision,created.chapter.sha256)
  assert.equal(createHash('sha256').update(actual.content).digest('hex'),created.chapter.sha256)
  const parsed=parse(actual.content,{skipComma:true,useBoolean:true})
  const ids=[parsed.id,...parsed.quests.flatMap(quest=>[quest.id,...quest.tasks.map(task=>task.id),...quest.rewards.map(reward=>reward.id)])]
  assert.ok(ids.every(id=>/^[1-7][0-9A-F]{15}$/.test(id)))
  assert.equal(ids.length,new Set(ids).size)
  assert.deepEqual(parsed.quests[0].description,['准备第一组物品','然后合成'])
  assert.deepEqual(parsed.quests[1].dependencies,[parsed.quests[0].id])
  assert.equal(parsed.quests[1].tasks[0].item.id,'minecraft:crafting_table')
  assert.equal(parsed.quests[1].rewards[0].item.id,'minecraft:iron_ingot')
  assert.equal(Number(parsed.quests[1].rewards[0].count),2)
  assert.equal(Number(parsed.quests[1].rewards[1].xp),25)
  assert.deepEqual((await writer.tool({operation:'ftb_chapter_read',chapterId:chapter.chapterId})).chapter,created.chapter)
  await writer.tool(generate,manual?{decision:true,reject:/已存在/}:{reject:/已存在/})
  assert.deepEqual(await read(sourcePath),actual)
  assert.deepEqual(await read(oldPath),original)
  sourceReceipt={path:sourcePath,sha256:actual.revision,quests:parsed.quests.length,existing:original.revision}
  await fs.writeFile(path.join(output,'phone_intro.snbt'),actual.content)
  pass('MIG-017.05 手机 Node MCP 生成单章，Android 文件、独立 SNBT 解析和回读 SHA 一致，重复生成保留原字节')

  const reader=await mcp(projectId,true)
  assert.equal((await reader.tool({operation:'ftb_chapter_read',chapterId:chapter.chapterId})).chapter.sha256,actual.revision)
  await reader.tool({...generate,chapter:{...chapter,chapterId:'readonly_forbidden'}},{reject:/READ_ONLY/})
  assert.equal((await read(folder+'readonly_forbidden.snbt')).exists,false)
  const {pending}=await rpc('settings',{operation:'approvals'})
  assert.ok(!pending.some(item=>item.projectId===projectId))
  pass('手机 MCP 拒绝跨项目、无效参数和只读写入，已授权只读会话可回读同一文件')
}catch(error){
  failure=String(error.message)
  throw error
}finally{
  try{
    if(fixture){
      const {pending}=await rpc('settings',{operation:'approvals'})
      for(const entry of pending.filter(item=>item.projectId===fixture.id))await rpc('settings',{operation:'decide',id:entry.id,allow:false})
    }
    if(changedMode){
      const current=await rpc('settings',{operation:'read'})
      if(current.approvalMode==='manual')await rpc('settings',{operation:'save',patch:{approvalMode:originalSettings.approvalMode},revision:current.revision})
    }
  }catch(error){cleanupError=String(error.message)}
  for(const client of clients){
    client.stdin.end()
    if(client.exitCode===null)await Promise.race([new Promise(resolve=>client.once('exit',resolve)),wait(1500)])
    if(client.exitCode===null)client.kill()
  }
  if(!failure&&!cleanupError&&fixture)try{
    await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
    const removed=(await rpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===fixture.id)
    if(removed)await rpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
    assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(project=>project.id),initialProjects)
  }catch(error){cleanupError=String(error.message)}
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({version,versionCode,apiLevel,apkSha256,manual,checks,sourceReceipt,failure,cleanupError,...(failure||cleanupError?{fixtureId:fixture?.id}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
