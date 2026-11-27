// Isolated FTB chapter verification against the shipped mobile MCP and actual SNBT files.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {parse} from 'ftbq-nbt'
import {PNG} from 'pngjs'
import {verifyFtbBackup,verifyFtbBookSave,verifyFtbDraft,verifyFtbEdit} from './ftb-chapter-ui-fixture.mjs'

const repo=path.resolve(import.meta.dirname,'../..'),temp=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(temp,'modmind-ftb-chapters-')),token='d'.repeat(64)
const chapter={chapterId:'first_steps',title:'First steps',quests:[
  {id:'start',title:'Start',description:'First line\nSecond line',tasks:[{id:'goal',type:'checkmark',title:'Read the guide'}]},
  {id:'craft',title:'Craft',dependencies:['start'],tasks:[{id:'goal',type:'item',title:'Craft a table',item:'minecraft:crafting_table'}],rewards:[{id:'prize',type:'item',item:'minecraft:iron_ingot',count:2},{id:'bonus',type:'xp',xp:25}]}
]}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))
const bookModel='overrides/kubejs/assets/minecraft/models/item/book.json'
const bookTexture='overrides/kubejs/assets/demo/textures/item/reference.png'
const alternateTexture='resource-packs/alternate/assets/minecraft/textures/item/book.png'
const referencePng=red=>{
  const image=new PNG({width:64,height:64})
  for(let index=0;index<image.data.length;index+=4){image.data[index]=red;image.data[index+3]=255}
  return PNG.sync.write(image)
}

async function browserVerification(project,draftProject,draftFolder,rpc,damage,addTexture){
  const {build:buildWeb}=await import('vite')
  const {default:react}=await import('@vitejs/plugin-react')
  const {chromium}=await import('playwright')
  const webRoot=path.join(root,'web')
  await buildWeb({root:path.join(repo,'android-mobile'),configFile:false,base:'./',plugins:[react()],logLevel:'error',resolve:{alias:{react:path.join(repo,'node_modules/react'),'react-dom':path.join(repo,'node_modules/react-dom'),'lucide-react':path.join(repo,'node_modules/lucide-react')}},build:{outDir:webRoot}})
  const web=http.createServer(async(req,res)=>{
    try{
      const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1)||'index.html'
      const file=path.resolve(webRoot,name)
      if(!file.startsWith(webRoot+path.sep))throw Error('Outside test build')
      res.setHeader('content-type',/\.js$/.test(file)?'text/javascript':/\.css$/.test(file)?'text/css':'text/html')
      res.end(await fs.readFile(file))
    }catch{res.writeHead(404);res.end()}
  })
  await listen(web)
  let browser,page
  try{
    browser=await chromium.launch({headless:true})
    page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,deviceScaleFactor:1})
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    page.setDefaultTimeout(12_000)
    const button=name=>page.getByRole('button',{name,exact:true})
    await page.exposeFunction('__androidFixture',(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      throw Error('Unsupported native fixture method '+method)
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',new URL(location.href).searchParams.get('project')||id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))}}
    },project.id)
    await page.goto(`http://127.0.0.1:${web.address().port}`)
    await button('添加项目内容').click()
    await page.locator('summary').getByText('更多工具',{exact:true}).click()
    await button('FTB 任务书').click()
    await button('Legacy guide chapters/Old-Guide.v2.snbt').click()
    await page.getByText('chapters/Old-Guide.v2.snbt · SNBT',{exact:true}).waitFor()
    await page.locator('summary').getByText('Read the old quest',{exact:true}).click()
    await page.getByText('Old description',{exact:true}).waitFor()
    await page.getByText('Old item · minecraft:book',{exact:true}).waitFor()
    await button('物品参照').click()
    const reference=page.getByRole('region',{name:'物品参照',exact:true})
    await reference.getByText('当前来源没有可预览的本地图标',{exact:true}).waitFor()
    await addTexture()
    await button('重试图标').click()
    const image=reference.getByRole('img',{name:'书',exact:true})
    await image.waitFor()
    await image.evaluate(value=>value.decode())
    assert.equal(await image.evaluate(value=>value.naturalWidth),32)
    await reference.getByText('project:overrides/kubejs / assets/demo/textures/item/reference.png',{exact:true}).waitFor()
    await button('选择资源包').click()
    await page.getByLabel('图标来源',{exact:true}).selectOption('alternate')
    await reference.getByText('alternate / assets/minecraft/textures/item/book.png',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const output=path.join(repo,'android-mobile/test-results/ftb-chapters-browser')
    await fs.mkdir(output,{recursive:true})
    await page.screenshot({path:path.join(output,'chapters-320.png')})
    await button('返回章节').click()
    await page.locator('summary').filter({hasText:'文件诊断'}).click()
    await button('查看源文件 '+damage).click()
    await page.getByRole('dialog',{name:'项目文件',exact:true}).waitFor()
    await page.locator('.cm-content').filter({hasText:'{broken'}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind opens an existing FTB quest from More Tools and locates a damaged chapter in the project editor')
    await button('关闭项目文件').click()
    await button('添加项目内容').click()
    await button('原版物品').click()
    await page.getByLabel('搜索原版物品',{exact:true}).fill('minecraft:book')
    await page.getByRole('button').filter({has:page.getByText('minecraft:book',{exact:true})}).click()
    await reference.getByRole('img',{name:'书',exact:true}).waitFor()
    console.log('PASS 320px FTB and item catalog use the same local PNG and item name; missing local texture can be retried')
    await page.goto(`http://127.0.0.1:${web.address().port}/?project=${draftProject.id}`)
    const read=async sourcePath=>{
      const value=await rpc('query',{operation:'read',projectId:draftProject.id,path:sourcePath})
      const disk=await fs.readFile(path.join(draftFolder,sourcePath),'utf8').catch(error=>{if(error.code==='ENOENT')return null;throw error})
      assert.equal(disk,value.exists?value.content:null)
      return value
    }
    const legacyPath='overrides/config/ftbquests/quests/chapters/Old-Guide.v2.snbt'
    const oldChapter=await read(legacyPath)
    const receipt=await verifyFtbDraft(page,{output,read})
    assert.deepEqual(await read(legacyPath),oldChapter)
    assert.equal(receipt.viewport.width,320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind draft retains changes after dependency-cycle rejection and cancelled exit, then creates and reopens actual FTB chapter and goals')
    await verifyFtbEdit(page,{read,output,sourcePath:receipt.path})
    assert.deepEqual(await read(legacyPath),oldChapter)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind edits existing task item, experience reward and prerequisite, preserving a rejected cyclic edit draft and original IDs')
    await verifyFtbBackup(page,{read,output,write:(sourcePath,content,revision)=>rpc('write',{operation:'save',projectId:draftProject.id,path:sourcePath,content,revision})})
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind whole-book backup, cancelled restore and confirmed restore, with on-disk root and locale files')
    await verifyFtbBookSave(page,{read,output,firstPath:receipt.path,secondPath:legacyPath,secondQuestTitle:'Read the old quest',
      write:(sourcePath,content,revision)=>rpc('write',{operation:'save',projectId:draftProject.id,path:sourcePath,content,revision})})
    assert.deepEqual(errors,[])
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    console.log('PASS 320px ModMind queues edits across two chapters, preserves them when reopened or stale, then saves both and reads actual SNBT')
  }catch(error){
    if(page)console.error(await page.locator('.context-sheet').innerText({timeout:1000}).catch(()=>''))
    throw error
  }finally{
    await browser?.close()
    web.closeAllConnections()
    await close(web)
  }
}

try{
  const moduleFile=path.join(root,'mobile.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:moduleFile,bundle:true,platform:'node',format:'esm',target:'node22',external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  const {startMobileServer}=await import(pathToFileURL(moduleFile).href)
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  const probe=net.createServer()
  await listen(probe)
  const port=probe.address().port
  await close(probe)
  const {server,workspace,closeRuntime}=await startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  let client,reader,lines,seq=0
  try{
    const rpc=async(action,input)=>{
      const response=await fetch(`http://127.0.0.1:${port}/rpc`,{method:'POST',headers:{'x-modmind-token':token,'content-type':'application/json'},body:JSON.stringify({action,input})})
      const result=await response.json()
      if(!response.ok)throw Error(result.error?.message??JSON.stringify(result))
      return result
    }
    const project=await rpc('create',{name:'FTB verification',namespace:'ftb_chapter_pack',kind:'modpack'})
    const other=await rpc('create',{name:'Other pack',namespace:'other_ftb_pack',kind:'modpack'})
    const folder=(await workspace.project(project.id)).path
    const ui=(operation,params={})=>rpc('project',{operation,projectId:project.id,...params})
    const call=async(method,params)=>{
      const id=++seq
      client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
      const line=await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error('MCP response timeout')})])
      assert.equal(line.done,false)
      const response=JSON.parse(line.value)
      assert.equal(response.id,id)
      assert.ok(!response.error,JSON.stringify(response.error))
      return response.result
    }
    const connect=async readOnly=>{
      const {configFile}=await rpc('session',{projectId:project.id,readOnly})
      reader?.close();client?.stdin.end();client?.kill()
      client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
      reader=createInterface({input:client.stdout})
      lines=reader[Symbol.asyncIterator]()
      await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'ftb-chapter-verification',version:'1'}})
    }
    const tool=async(operation,input={},reject)=>{
      const result=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation,...input}})
      const body=result.content[0].text
      if(reject){assert.ok(result.isError,body);assert.match(body,reject);return}
      assert.ok(!result.isError,body)
      return JSON.parse(body)
    }
    const chapterFolder=path.join(folder,'overrides/config/ftbquests/quests/chapters')
    await fs.mkdir(chapterFolder,{recursive:true})
    const existing='{ id: "123456789ABCDEF0", title: "Existing", filename: "existing", quests: [], unknown: { value: 9L } }\n'
    await fs.writeFile(path.join(chapterFolder,'existing.snbt'),existing)
    await connect(false)
    const discovered=(await call('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    for(const operation of ['ftb_chapters','ftb_chapter_read','ftb_chapter_generate','ftb_chapter_update','ftb_book_backups','ftb_book_backup','ftb_book_save','ftb_book_restore','ftb_backup_remove'])assert.ok(discovered.inputSchema.properties.operation.enum.includes(operation))
    const listed=await tool('ftb_chapters')
    assert.equal(listed.chapters[0].title,'Existing')
    assert.deepEqual(listed.runtime,{state:'untested',missing:['ftbquests']})
    await tool('ftb_chapter_generate',{chapter,projectId:other.id},/PROJECT_SCOPE/)
    await tool('ftb_chapter_generate',{chapter:{...chapter,chapterId:'../outside'}},/参数|pattern/i)
    const cycle=structuredClone(chapter);cycle.quests[0].dependencies=['craft']
    await tool('ftb_chapter_generate',{chapter:cycle},/循环/)
    const missing=structuredClone(chapter);missing.quests[0].dependencies=['missing']
    await tool('ftb_chapter_generate',{chapter:missing},/前置任务不存在/)
    assert.deepEqual(await fs.readdir(chapterFolder),['existing.snbt'])
    const created=await tool('ftb_chapter_generate',{chapter})
    const disk=await fs.readFile(path.join(folder,created.chapter.path),'utf8')
    assert.equal(created.chapter.sha256,sha(disk))
    assert.equal(created.chapter.path,'overrides/config/ftbquests/quests/chapters/first_steps.snbt')
    const parsed=parse(disk,{skipComma:true,useBoolean:true})
    const identifiers=[parsed.id,...parsed.quests.flatMap(quest=>[quest.id,...quest.tasks.map(task=>task.id),...quest.rewards.map(reward=>reward.id)])]
    assert.ok(identifiers.every(id=>/^[1-7][0-9A-F]{15}$/.test(id)))
    assert.equal(new Set(identifiers).size,identifiers.length)
    assert.deepEqual(parsed.quests[0].description,['First line','Second line'])
    assert.deepEqual(parsed.quests[1].dependencies,[parsed.quests[0].id])
    assert.equal(parsed.quests[1].tasks[0].item.id,'minecraft:crafting_table')
    assert.equal(parsed.quests[1].rewards[0].item.id,'minecraft:iron_ingot')
    assert.equal(Number(parsed.quests[1].rewards[0].count),2)
    assert.equal(Number(parsed.quests[1].rewards[1].xp),25)
    assert.deepEqual((await tool('ftb_chapter_read',{chapterId:chapter.chapterId})).chapter,created.chapter)
    await tool('ftb_chapter_generate',{chapter},/已存在/)
    assert.equal(await fs.readFile(path.join(chapterFolder,'existing.snbt'),'utf8'),existing)
    assert.equal(await fs.readFile(path.join(folder,created.chapter.path),'utf8'),disk)
    const concurrent={...chapter,chapterId:'another_chapter'}
    const attempts=await Promise.allSettled([ui('ftb_chapter_generate',{chapter:concurrent}),ui('ftb_chapter_generate',{chapter:concurrent})])
    assert.equal(attempts.filter(value=>value.status==='fulfilled').length,1)
    assert.match(attempts.find(value=>value.status==='rejected').reason.message,/已存在/)
    const editable=attempts.find(value=>value.status==='fulfilled').value.chapter
    const editablePath=path.join(folder,editable.path)
    const editableRaw=(await fs.readFile(editablePath,'utf8')).replace('{','{ unknown: { amount: 9223372036854775807L, flag: true }, ')
    await fs.writeFile(editablePath,editableRaw)
    const change={chapterId:editable.source,questId:editable.quests[1].id,revision:sha(editableRaw),questChanges:{
      tasks:[{id:editable.quests[1].tasks[0].id,item:'minecraft:wheat'}],
      rewards:[{id:editable.quests[1].rewards[0].id,item:'minecraft:emerald',count:3},{id:editable.quests[1].rewards[1].id,xp:12}],dependencies:[]
    }}
    await tool('ftb_chapter_update',{...change,projectId:other.id},/PROJECT_SCOPE/)
    await tool('ftb_chapter_update',{...change,chapterId:'chapters/../another_chapter.snbt'},/参数|pattern/i)
    await tool('ftb_chapter_update',{...change,revision:editable.sha256},/已在磁盘变化/)
    await tool('ftb_chapter_update',{...change,questChanges:{dependencies:['MISSING']}},/前置任务不存在/)
    await tool('ftb_chapter_update',{...change,questId:editable.quests[0].id,questChanges:{dependencies:[editable.quests[1].id]}},/循环/)
    assert.equal(await fs.readFile(editablePath,'utf8'),editableRaw)
    const updated=await tool('ftb_chapter_update',change)
    const updatedDisk=await fs.readFile(editablePath,'utf8')
    assert.equal(sha(updatedDisk),updated.chapter.sha256)
    const updatedSnbt=parse(updatedDisk,{skipComma:true,useBoolean:true})
    assert.deepEqual(updatedSnbt.unknown,{amount:9223372036854775807n,flag:true})
    assert.equal(updatedSnbt.quests[1].id,editable.quests[1].id)
    assert.equal(updatedSnbt.quests[1].tasks[0].id,editable.quests[1].tasks[0].id)
    assert.equal(updatedSnbt.quests[1].tasks[0].item.id,'minecraft:wheat')
    assert.equal(updatedSnbt.quests[1].rewards[0].id,editable.quests[1].rewards[0].id)
    assert.equal(updatedSnbt.quests[1].rewards[0].item.id,'minecraft:emerald')
    assert.equal(Number(updatedSnbt.quests[1].rewards[0].count),3)
    assert.equal(Number(updatedSnbt.quests[1].rewards[1].xp),12)
    assert.deepEqual(updatedSnbt.quests[1].dependencies,[])
    await tool('ftb_chapter_update',change,/已在磁盘变化/)
    console.log('PASS shipped MCP updates one existing FTB quest and keeps raw IDs and the maximum signed long; stale, cyclic and missing-reference drafts leave disk unchanged')
    const bookFolder=path.dirname(chapterFolder)
    const records={
      'data.snbt':'{version:13,custom:9223372036854775807L}\r\n',
      'chapter_groups.snbt':'{chapter_groups:[]}\n',
      'reward_tables/first.snbt':'{id:"5223456789ABCDEF",rewards:[]}\n',
      'lang/zh_cn.snbt':'{translation:"示例"}\n',
      'unrelated.txt':'should stay outside FTB backup\n'
    }
    for(const [name,content] of Object.entries(records)){
      const file=path.join(bookFolder,name)
      await fs.mkdir(path.dirname(file),{recursive:true})
      await fs.writeFile(file,content)
    }
    const book=await tool('ftb_book_backups')
    assert.deepEqual(book.files.map(file=>file.path),['chapter_groups.snbt','chapters/another_chapter.snbt','chapters/existing.snbt','chapters/first_steps.snbt','data.snbt','lang/zh_cn.snbt','reward_tables/first.snbt'])
    const backup=await tool('ftb_book_backup',{revision:book.revision})
    assert.equal(backup.files,book.files.length)
    await fs.writeFile(path.join(bookFolder,'data.snbt'),'{version:14}')
    await fs.rm(path.join(bookFolder,'lang/zh_cn.snbt'))
    await fs.writeFile(path.join(bookFolder,'reward_tables/new.snbt'),'{id:"6223456789ABCDEF",rewards:[]}')
    await fs.writeFile(path.join(bookFolder,'unrelated.txt'),'changed independently')
    const changedBook=await tool('ftb_book_backups')
    assert.notEqual(changedBook.revision,book.revision)
    const restore={snapshotId:backup.id,revision:changedBook.revision,confirmed:true}
    await tool('ftb_book_restore',{...restore,projectId:other.id},/PROJECT_SCOPE/)
    await tool('ftb_book_restore',{...restore,confirmed:false},/参数|allowed value|确认/i)
    await tool('ftb_book_restore',{...restore,revision:book.revision},/已在磁盘变化/)
    const rename=fs.rename
    try{
      fs.rename=async (source,destination)=>{
        if(String(source).includes('.pending-')&&destination===path.join(bookFolder,'lang/zh_cn.snbt'))throw Error('fixture restore failure')
        return rename(source,destination)
      }
      await tool('ftb_book_restore',restore,/fixture restore failure/)
    }finally{fs.rename=rename}
    assert.equal((await tool('ftb_book_backups')).revision,changedBook.revision)
    const restored=await tool('ftb_book_restore',restore)
    assert.equal(restored.revision,book.revision)
    assert.equal(restored.restored,2)
    assert.equal(restored.removed,1)
    assert.equal(restored.recovery.revision,changedBook.revision)
    assert.deepEqual((await tool('ftb_book_backups')).files,book.files)
    assert.equal(await fs.readFile(path.join(bookFolder,'unrelated.txt'),'utf8'),'changed independently')
    assert.equal(await fs.readFile(path.join(bookFolder,'data.snbt'),'utf8'),records['data.snbt'])
    assert.equal(await fs.readFile(path.join(bookFolder,'lang/zh_cn.snbt'),'utf8'),records['lang/zh_cn.snbt'])
    const edits=[created.chapter,updated.chapter].map((value,index)=>({
      chapterId:value.source,revision:value.sha256,questId:value.quests[1].id,
      questChanges:{tasks:[{id:value.quests[1].tasks[0].id,item:index?'minecraft:carrot':'minecraft:potato'}]}
    }))
    const save={revision:book.revision,questEdits:edits}
    await tool('ftb_book_save',{...save,revision:changedBook.revision},/已在磁盘变化/)
    await tool('ftb_book_save',{...save,questEdits:[edits[0],{...edits[1],questChanges:{dependencies:['MISSING']}}]},/前置任务不存在/)
    try{
      fs.rename=async (source,destination)=>{
        if(String(source).includes('.pending-')&&destination===path.join(folder,created.chapter.path))throw Error('fixture save failure')
        return rename(source,destination)
      }
      await tool('ftb_book_save',save,/fixture save failure/)
    }finally{fs.rename=rename}
    assert.equal((await tool('ftb_book_backups')).revision,book.revision)
    assert.equal(await fs.readFile(path.join(folder,created.chapter.path),'utf8'),disk)
    assert.equal(await fs.readFile(editablePath,'utf8'),updatedDisk)
    const savedBook=await tool('ftb_book_save',save)
    assert.equal(savedBook.written,2)
    assert.equal(savedBook.recovery.reason,'before-save')
    assert.equal(savedBook.recovery.revision,book.revision)
    assert.equal((await tool('ftb_chapter_read',{chapterId:created.chapter.source})).chapter.quests[1].tasks[0].item,'minecraft:potato')
    assert.equal((await tool('ftb_chapter_read',{chapterId:updated.chapter.source})).chapter.quests[1].tasks[0].item,'minecraft:carrot')
    assert.equal(await fs.readFile(path.join(bookFolder,'data.snbt'),'utf8'),records['data.snbt'])
    assert.equal(await fs.readFile(path.join(bookFolder,'lang/zh_cn.snbt'),'utf8'),records['lang/zh_cn.snbt'])
    assert.equal((await tool('ftb_book_restore',{snapshotId:savedBook.recovery.id,revision:savedBook.revision,confirmed:true})).revision,book.revision)
    await tool('ftb_backup_remove',{snapshotId:backup.id,confirmed:true})
    assert.ok(!(await tool('ftb_book_backups')).backups.some(value=>value.id===backup.id))
    console.log('PASS shipped MCP saves multiple chapters and restores the complete book, validates scope and revision, rolls back injected partial failures, and preserves unrelated bytes')
    const damage='overrides/config/ftbquests/quests/chapters/broken.snbt'
    await fs.writeFile(path.join(folder,damage),'{broken')
    const damaged=await tool('ftb_chapters')
    assert.ok(damaged.diagnostics.some(value=>value.code==='parse-failed'&&value.message.startsWith(damage)))
    await tool('ftb_chapter_generate',{chapter:{...chapter,chapterId:'blocked_by_damage'}},/broken\.snbt/)
    assert.equal(await fs.readFile(path.join(folder,damage),'utf8'),'{broken')
    await connect(true)
    assert.equal((await tool('ftb_chapter_read',{chapterId:chapter.chapterId})).chapter.sha256,sha(disk))
    await tool('ftb_chapter_generate',{chapter},/READ_ONLY/)
    await tool('ftb_chapter_update',change,/READ_ONLY/)
    await tool('ftb_book_backups')
    await tool('ftb_book_backup',{revision:book.revision},/READ_ONLY/)
    await tool('ftb_book_save',save,/READ_ONLY/)
    const legacySource='chapters/Old-Guide.v2.snbt',jsonSource='chapters/Old-Guide.v2.json5'
    const legacy='{ id: "1BCDEF0123456789", title: "Legacy guide", quests: [{ id: "2123456789ABCDEF", title: "Read the old quest", description: ["Old description"], tasks: [{ id: "3123456789ABCDEF", type: "item", title: "Old item", item: { id: "minecraft:book" } }], rewards: [{ id: "4123456789ABCDEF", type: "item", item: { id: "minecraft:emerald" }, count: 3 }] }], unknown: { nested: 9223372036854775807L } }\n'
    const json5='{ id: "1123456789ABCDEF", title: "Same name JSON5", quests: [], unknown: { enable: true, }, }\n'
    const idless='{ id: "5123456789ABCDEF", title: "Missing child ID", quests: [{ tasks: [{ type: "checkmark" }] }] }\n'
    for(const [source,content] of [[legacySource,legacy],[jsonSource,json5],['chapters/existing.json5',json5],['chapters/idless.snbt',idless]]){
      await fs.writeFile(path.join(chapterFolder,path.basename(source)),content)
    }
    const legacyList=await tool('ftb_chapters')
    assert.equal(legacyList.chapters.find(value=>value.source===legacySource).sha256,sha(legacy))
    assert.ok(legacyList.chapters.some(value=>value.source===jsonSource))
    assert.ok(legacyList.diagnostics.some(value=>value.code==='missing-source-id'&&value.source==='chapters/idless.snbt'))
    assert.ok(legacyList.diagnostics.some(value=>value.code==='parse-failed'&&value.path===damage))
    const legacyRead=await tool('ftb_chapter_read',{chapterId:legacySource})
    assert.equal(legacyRead.format,'snbt')
    assert.equal(legacyRead.chapter.id,'1BCDEF0123456789')
    assert.equal(legacyRead.chapter.quests[0].id,'2123456789ABCDEF')
    assert.equal(legacyRead.chapter.quests[0].tasks[0].id,'3123456789ABCDEF')
    assert.equal(legacyRead.chapter.quests[0].rewards[0].id,'4123456789ABCDEF')
    assert.equal((await tool('ftb_chapter_read',{chapterId:jsonSource})).format,'json5')
    const missingIds=await tool('ftb_chapter_read',{chapterId:'chapters/idless.snbt'})
    assert.equal(missingIds.chapter.quests[0].id,'')
    assert.equal(missingIds.chapter.quests[0].tasks[0].id,'')
    assert.equal(missingIds.diagnostics.find(value=>value.code==='missing-source-id').path,legacyRead.chapter.path.replace('Old-Guide.v2','idless'))
    await tool('ftb_chapter_read',{chapterId:'chapters/broken.snbt'},/broken\.snbt.*无法读取或解析/)
    await tool('ftb_chapter_read',{chapterId:'existing'},/同名任务章节/)
    await tool('ftb_chapter_read',{chapterId:'chapters/../existing.snbt'},/参数|pattern/i)
    const raw=await rpc('query',{operation:'read',projectId:project.id,path:legacyRead.chapter.path})
    assert.equal(raw.content,legacy)
    assert.equal((await fs.readFile(path.join(folder,legacyRead.chapter.path),'utf8')),legacy)
    for(const [file,content] of [[bookModel,JSON.stringify({parent:'minecraft:item/handheld',textures:{layer0:'demo:item/reference'}})],[bookTexture,referencePng(37)],[alternateTexture,referencePng(61)]]){
      const target=path.join(folder,file)
      await fs.mkdir(path.dirname(target),{recursive:true})
      await fs.writeFile(target,content)
    }
    const queries=(await call('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_query')
    assert.ok(queries.inputSchema.properties.operation.enum.includes('item_reference'))
    const itemReference=async(input,reject)=>{
      const value=await call('tools/call',{name:'modmind_mobile_query',arguments:{operation:'item_reference',itemId:'minecraft:book',...input}})
      const body=value.content[0].text
      if(reject){assert.ok(value.isError,body);assert.match(body,reject);return}
      assert.ok(!value.isError,body)
      return {...JSON.parse(body),image:value.content.find(entry=>entry.type==='image')}
    }
    const icon=await itemReference({})
    assert.equal(icon.item.name,'书')
    assert.equal(icon.nameSource,'bundled')
    assert.equal(icon.icon.packId,'project:overrides/kubejs')
    assert.equal(icon.icon.modelPath,'assets/minecraft/models/item/book.json')
    assert.equal(icon.icon.sha256,sha(referencePng(37)))
    assert.equal(icon.image.mimeType,'image/png')
    assert.equal(PNG.sync.read(Buffer.from(icon.image.data,'base64')).data[0],37)
    assert.equal((await itemReference({packId:'alternate'})).icon.sha256,sha(referencePng(61)))
    await itemReference({itemId:'minecraft:../book'},/引用路径无效/)
    await itemReference({projectId:other.id},/PROJECT_SCOPE/)
    await fs.writeFile(path.join(folder,bookTexture),referencePng(90))
    assert.equal((await itemReference({})).icon.sha256,sha(referencePng(90)))
    await fs.rm(path.join(folder,bookTexture))
    assert.ok((await itemReference({})).diagnostics.some(value=>value.code==='missing'&&value.path==='assets/demo/textures/item/reference.png'))
    assert.equal((await itemReference({packId:'../outside'})).icon,undefined)
    console.log('PASS shipped read-only MCP resolves versioned name, real local item PNG and source hashes, rejects traversal and scope, and refreshes updated pixels')
    console.log('PASS shipped MCP creates and reads verified FTB SNBT with 64-bit IDs, item compounds and dependency validation. Existing exact paths, unknown bytes, mixed-format siblings, damaged files, concurrent duplicates, traversal and readonly writes verified')
    if(process.argv.includes('--browser')){
      const otherFolder=(await workspace.project(other.id)).path
      const oldPath=path.join(otherFolder,legacyRead.chapter.path)
      await fs.mkdir(path.dirname(oldPath),{recursive:true})
      await fs.writeFile(oldPath,legacy)
      await browserVerification(project,other,otherFolder,rpc,damage,()=>fs.writeFile(path.join(folder,bookTexture),referencePng(55)))
      assert.equal(parse(await fs.readFile(oldPath,'utf8'),{skipComma:true,useBoolean:true}).unknown.nested,9223372036854775807n)
    }
  }finally{
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections();await close(server);await closeRuntime()
  }
}finally{
  if(path.dirname(root)!==temp||!path.basename(root).startsWith('modmind-ftb-chapters-'))throw Error('Unsafe test cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
