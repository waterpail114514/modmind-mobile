import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'
import {checkConversationHistory,historyFixture,historyMessage} from './conversation-history-ui.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/conversation-history-phone',String(stamp))
const planFile=process.argv.find(value=>value.startsWith('--plan-from='))?.slice('--plan-from='.length)
await fs.mkdir(output,{recursive:true})
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).trim().split(/\s+/)[0]
const {page,close}=await phonePage(),checks=[],errors=[]
await page.emulateMedia({reducedMotion:'reduce'})
const pass=message=>{checks.push(message);console.log('PASS '+message)}
page.on('pageerror',error=>errors.push(error.message))
const keys=['project','surface','recent-projects','messages','active'].map(key=>'modmind.mobile.'+key)
const prior=await page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
let fixture,failure

async function seedJournal(id,contents){
  assert.match(fixture.id,/^[a-f0-9-]{36}$/)
  assert.match(id,/^ws-[a-z0-9]+-[a-f0-9]{8}$/)
  const directory='files/home/.modmind-mobile/projects/'+fixture.id+'/.modmind/workbench-journal/'+id
  await new Promise((resolve,reject)=>{
    const shell=`run-as dev.modmind sh -c 'umask 077; mkdir -p ${directory} && test ! -e ${directory}/events.jsonl && cat > ${directory}/events.jsonl'`
    const child=spawn(adb,['-d','shell','-T',shell],{stdio:['pipe','ignore','pipe'],timeout:15000})
    let error=''
    child.stderr.on('data',chunk=>{error+=chunk})
    child.stdin.on('error',reject)
    child.on('error',reject)
    child.on('exit',code=>code===0?resolve():reject(Error('Unable to seed isolated journal: '+error)))
    child.stdin.end(contents)
  })
}

try{
  fixture=await rpc('create',{name:'会话历史验收',namespace:'history_fixture_'+stamp,kind:'mod'})
  const create=async title=>{
    const {id}=await rpc('ai',{operation:'create',projectId:fixture.id,surface:'workspace'})
    await rpc('ai',{operation:'rename',projectId:fixture.id,conversationId:id,title})
    return id
  }
  const conversationId=await create('长历史夹具'),otherId=await create('短历史夹具')
  await seedJournal(conversationId,historyFixture(conversationId))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixture.id)
  await page.reload()
  await checkConversationHistory({page,rpc,projectId:fixture.id,conversationId,otherId,output,pass})
  if(process.argv.includes('--fork')){
    const sourceTurn=page.locator('.chat-turn').filter({hasText:historyMessage(325)})
    const turnId=await sourceTurn.getAttribute('data-turn-id')
    await sourceTurn.getByRole('button',{name:'从这轮创建分支',exact:true}).click()
    await page.getByText(historyMessage(325),{exact:true}).waitFor()
    await page.getByText(historyMessage(326),{exact:true}).waitFor({state:'hidden'})
    const {conversations}=await rpc('ai',{operation:'list',projectId:fixture.id,surface:'workspace'})
    const branch=conversations.find(item=>item.title==='长历史夹具（分支）')
    assert.ok(branch&&branch.id!==conversationId)
    const read=id=>rpc('ai',{operation:'read',projectId:fixture.id,conversationId:id,tail:true})
    const [forked,original]=await Promise.all([read(branch.id),read(conversationId)])
    assert.equal(forked.events.at(-1).turnId,turnId)
    assert.equal(forked.events.at(-1).sequence,650)
    assert.equal(original.events.at(-1).sequence,700)
    await page.screenshot({path:path.join(output,'conversation-fork.png')})
    pass('OPPO 从第 325 轮分叉并回读第 650 条事件，原会话仍含全部 700 条事件')
  }
  if(planFile){
    const planId=await create('计划记录夹具')
    const recorded=(await fs.readFile(planFile,'utf8')).trim().split('\n').map(row=>JSON.parse(row))
    const replay=recorded.filter(event=>event.kind==='user'||['tool','warning','answer'].includes(event.payload.kind)).map((event,index)=>{
      const {kind,content,prompt,time,itemId,streamId,activity,mobileTool,terminal}=event.payload
      return {...event,sequence:index+1,conversationId:planId,payload:{kind,content,prompt,time,itemId,streamId,activity,mobileTool,terminal,conversationId:planId,turnId:event.turnId,generation:0}}
    })
    const planUpdates=replay.filter(event=>event.payload.itemId==='turn-plan')
    assert.deepEqual(planUpdates.map(event=>event.payload.activity.progress.current),[0,1,1,0])
    await seedJournal(planId,replay.map(row=>JSON.stringify(row)).join('\n')+'\n')
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('对话历史').click()
    await page.getByRole('button',{name:/计划记录夹具/}).first().click()
    const stopped=page.locator('.chat-turn').filter({hasText:'请发布一项即将取消的计划。'})
    await stopped.getByText('已停止。已完成的操作和对话已保留',{exact:true}).waitFor()
    assert.equal(await stopped.locator('.final-message').count(),0)
    const completed=page.locator('.chat-turn').filter({hasText:'请求写入文件，再请求联网构建。'})
    for(const heading of await completed.locator('.agent-activity-heading[aria-expanded="false"]').all())await heading.click()
    await completed.getByRole('button',{name:/本轮计划.*AI 标记 1 \/ 2 项完成/}).click()
    await completed.getByText('AI 标记完成 · 写入确认文件\n待处理 · 准备联网构建',{exact:true}).waitFor()
    await page.screenshot({path:path.join(output,'turn-plan-replay.png')})
    pass('OPPO 通过真实日志回放显示分步计划、已确认写入、拒绝构建仍待处理和已停止轮次')
  }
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
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,errors,failure,planReplayed:Boolean(planFile)},null,2))
  console.log(path.join(output,'result.json'))
}
