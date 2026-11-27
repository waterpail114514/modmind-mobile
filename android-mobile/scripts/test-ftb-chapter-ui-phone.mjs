// Unlocked dev.modmind, open debug WebView and active port 19087 forward.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {command} from './b00-device.mjs'
import {openFtbChapters,verifyFtbBackup,verifyFtbBookSave,verifyFtbDraft,verifyFtbEdit} from './ftb-chapter-ui-fixture.mjs'
import {png} from './item-assets-fixture.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now()
const output=path.resolve(import.meta.dirname,'../test-results/ftb-chapter-ui-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const apk=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(apk)
const apkSha256=(await command(['shell','sha256sum',apk],20000)).trim().split(/\s+/)[0]
assert.match(apkSha256,/^[a-f0-9]{64}$/)
const folder='overrides/config/ftbquests/quests/chapters/'
const oldPath=folder+'Old-Guide.v2.snbt',brokenPath=folder+'broken.snbt'
const book=process.argv.includes('--book')
const reference=process.argv.includes('--reference')
const oldTask=book||reference?'type:"item",title:"Read old task",item:{id:"minecraft:book"}':'type:"checkmark",title:"Read old task"'
const oldSource=`{id:"123456789ABCDEF0",title:"Legacy guide",quests:[{id:"2123456789ABCDEF",title:"Old quest",tasks:[{id:"3123456789ABCDEF",${oldTask}}]}],unknown:{value:9223372036854775807L}}\n`
const pageErrors=[]
const initialProjects=(await rpc('query',{operation:'projects'})).projects.map(project=>project.id)
let fixtureId,attached,previous,receipt,editReceipt,bookReceipt,referenceReceipt,failure,cleanupError
try{
  const fixture=await rpc('create',{name:'FTB 界面验收 '+stamp.toString(36),namespace:'ftb_ui_'+stamp,kind:'modpack'})
  fixtureId=fixture.id
  const read=file=>rpc('query',{operation:'read',projectId:fixtureId,path:file})
  const write=(file,content,revision=null)=>rpc('write',{operation:'save',projectId:fixtureId,path:file,revision,content})
  const seed=(file,content)=>write(file,content)
  await seed(oldPath,oldSource)
  const previousChapter=await read(oldPath)
  assert.equal(previousChapter.content,oldSource)
  attached=await phonePage()
  const {page}=attached
  await page.emulateMedia({reducedMotion:'reduce'})
  page.on('pageerror',error=>pageErrors.push(error.message))
  previous=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixtureId)
  await page.reload()
  await page.getByRole('textbox',{name:'AI 消息',exact:true}).waitFor({timeout:30000})
  if(reference){
    const model='overrides/kubejs/assets/minecraft/models/item/book.json'
    const directory='overrides/kubejs/assets/demo/textures/item',texture=directory+'/reference.png'
    await seed(model,JSON.stringify({parent:'minecraft:item/generated',textures:{layer0:'demo:item/reference'}}))
    const query=()=>rpc('query',{operation:'item_reference',projectId:fixtureId,itemId:'minecraft:book'})
    const before=await query()
    assert.equal(before.displayName,'书')
    assert.ok(before.diagnostics.some(value=>value.code==='missing'&&value.path==='assets/demo/textures/item/reference.png'))
    await openFtbChapters(page)
    await page.getByRole('button',{name:'Legacy guide chapters/Old-Guide.v2.snbt',exact:true}).click()
    await page.locator('summary').getByText('Old quest',{exact:true}).click()
    await page.getByText('Read old task · minecraft:book',{exact:true}).waitFor()
    await page.getByRole('button',{name:'物品参照',exact:true}).click()
    const source=page.getByRole('region',{name:'物品参照',exact:true})
    await source.getByText('当前来源没有可预览的本地图标',{exact:true}).waitFor()
    await source.locator('summary').getByText('来源诊断',{exact:true}).click()
    await source.getByText('当前来源缺少本地模型或贴图 · assets/demo/textures/item/reference.png',{exact:true}).waitFor()
    const send=async(parameters,body)=>{
      const response=await fetch('http://127.0.0.1:19087/project-asset?'+new URLSearchParams(parameters),{method:'POST',headers:{'x-modmind-token':phoneToken()},body,signal:AbortSignal.timeout(10000)})
      assert.equal(response.status,200,await response.clone().text())
      return response.json()
    }
    const parts=directory.split('/')
    for(let length=4;length<=parts.length;length++){
      await rpc('project',{operation:'mkdir',projectId:fixtureId,path:parts.slice(0,length).join('/')})
    }
    const {ticket}=await send({projectId:fixtureId,directory,name:'reference.png'},png)
    assert.equal((await send({ticket,bytes:String(png.length)})).path,texture)
    await source.getByRole('button',{name:'重试图标',exact:true}).click()
    const icon=source.getByRole('img',{name:'书',exact:true})
    await icon.waitFor()
    assert.equal(await icon.evaluate(async value=>{await value.decode();return value.naturalWidth}),16)
    await source.getByText('project:overrides/kubejs / assets/demo/textures/item/reference.png',{exact:true}).waitFor()
    const after=await query()
    assert.equal(after.icon.sha256,createHash('sha256').update(png).digest('hex'))
    assert.deepEqual(await read(oldPath),previousChapter)
    assert.deepEqual(pageErrors,[])
    await icon.scrollIntoViewIfNeeded()
    await page.screenshot({path:path.join(output,'item-reference.png')})
    referenceReceipt={id:after.id,displayName:after.displayName,nameSource:after.nameSource,missing:before.diagnostics,icon:after.icon}
    console.log('PASS MIG-017.04 真机 FTB 任务共享物品名称、精确缺图来源与重试，实际本地 PNG 回读，原章节保持')
  }else{
  receipt=await verifyFtbDraft(page,{read,output})
  assert.deepEqual(await read(oldPath),previousChapter)
  console.log('PASS MIG-017.01 真机章节和任务创建、循环拒绝保留草稿、已保存 SHA 与磁盘 SNBT 回读')
  if(process.argv.includes('--edit')){
    editReceipt=await verifyFtbEdit(page,{read,output,sourcePath:receipt.path})
    console.log('PASS MIG-017.02 真机既有任务目标、经验奖励和前置关系修改，循环拒绝保留草稿与原文件，修正后回读原 ID')
  }
  if(book||process.argv.includes('--backup')){
    await verifyFtbBackup(page,{read,output,write})
    console.log('PASS MIG-017.03 真机备份整本任务书，取消不写入，确认恢复并回读配置与本地化')
  }
  if(book){
    bookReceipt=await verifyFtbBookSave(page,{read,write,output,firstPath:receipt.path,secondPath:oldPath,secondQuestTitle:'Old quest'})
    console.log('PASS MIG-017.03 真机跨两章暂存，冲突时保留草稿且磁盘不变，修正后同批保存并回读两份 SNBT SHA')
  }

  await seed(brokenPath,'{broken')
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('关闭FTB 任务书').click()
  await openFtbChapters(page)
  await button('Legacy guide chapters/Old-Guide.v2.snbt').click()
  await page.locator('summary').getByText('Old quest',{exact:true}).click()
  await page.getByText(book?'Read old task · minecraft:coal':'Read old task',{exact:true}).waitFor()
  await button('返回章节').click()
  await page.locator('summary').filter({hasText:'文件诊断'}).click()
  await button('查看源文件 '+brokenPath).click()
  await page.getByRole('dialog',{name:'项目文件',exact:true}).waitFor()
  await page.locator('.cm-content').filter({hasText:'{broken'}).waitFor()
  if(bookReceipt)assert.equal((await read(oldPath)).revision,bookReceipt.second.sha256)
  else assert.deepEqual(await read(oldPath),previousChapter)
  assert.deepEqual(pageErrors,[])
  await page.screenshot({path:path.join(output,'damaged-source.png')})
  console.log('PASS MIG-017.01 真机旧章原始大整数和 ID 文件字节保留，坏章诊断打开原文件')
  }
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
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,receipt,editReceipt,bookReceipt,referenceReceipt,failure,cleanupError,pageErrors,...(failure||cleanupError?{fixtureId}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
