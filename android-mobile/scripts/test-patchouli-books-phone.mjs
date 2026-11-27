// Unlocked dev.modmind only. Use the current 19087 runtime forward and foreground WebView.
// This creates temporary local projects and retains them with evidence if a check fails.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {buffer} from 'node:stream/consumers'
import {setTimeout as wait} from 'node:timers/promises'
import {fromBuffer} from 'yauzl'
import {adb,command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),base='http://127.0.0.1:19087'
const output=path.resolve(import.meta.dirname,'../test-results/patchouli-books-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const headers={'x-modmind-token':phoneToken()}
const health=await fetch(base+'/health',{headers,signal:AbortSignal.timeout(3000)})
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
const original=(await phoneRpc('query',{operation:'projects'})).projects.map(project=>project.id)
const fixtures=new Set(),checks=[],pageErrors=[],clients=[]
const pass=message=>{checks.push(message);console.log('PASS '+message)}
const completed=async task=>{
  for(let attempt=0;attempt<160;attempt++){
    const job=await phoneRpc('job',{operation:'status',jobId:task.id})
    if(job.status==='completed')return job.result
    assert.equal(job.status,'running',job.error)
    await wait(80)
  }
  throw Error('Phone job timed out')
}

async function mcp(projectId,readOnly){
  const {configFile}=await phoneRpc('session',{projectId,readOnly})
  const prefix='/data/data/dev.modmind/files/u',home='/data/data/dev.modmind/files/home'
  const child=spawn(adb,['-d','shell','-T','run-as','dev.modmind','env','HOME='+home,'PREFIX='+prefix,'PATH='+prefix+'/bin:/system/bin','MODMIND_BRIDGE_CONFIG='+configFile,prefix+'/bin/node',home+'/.modmind-mobile/runtime/mcp-server.mjs'],{stdio:['pipe','pipe','pipe']})
  clients.push(child)
  const pending=new Map()
  let next=0,stderr=''
  child.stderr.on('data',bytes=>{stderr=(stderr+bytes).slice(-800)})
  createInterface({input:child.stdout}).on('line',line=>{
    try{const packet=JSON.parse(line);pending.get(packet.id)?.(packet);pending.delete(packet.id)}catch{}
  })
  const request=(method,params)=>new Promise((resolve,reject)=>{
    const id=++next
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Phone MCP timed out '+stderr.replace(/[a-f0-9]{64}/g,'<redacted>')))},15000)
    pending.set(id,packet=>{clearTimeout(timer);resolve(packet)})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  assert.ok((await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'phone-patchouli-verification',version:'1'}})).result?.capabilities.tools)
  const tool=async(args,reject)=>{
    const call=request('tools/call',{name:'modmind_mobile_project',arguments:args})
    let settled=false
    void call.then(()=>{settled=true},()=>{settled=true})
    if(!readOnly&&args.operation==='patchouli_save')for(let attempt=0;attempt<12&&!settled;attempt++){
      const result=await phoneRpc('settings',{operation:'approvals'})
      const approval=result.pending.find(item=>item.projectId===projectId&&item.title==='保存 Patchouli 指南书'&&item.path===args.book.bookId)
      if(approval){await phoneRpc('settings',{operation:'decide',id:approval.id,allow:true});break}
      if(!settled)await wait(100)
    }
    const packet=await call
    assert.ok(!packet.error,JSON.stringify(packet.error))
    const result=packet.result
    const body=result.content.find(item=>item.type==='text')?.text
    if(reject){assert.ok(result.isError,body);assert.match(body,reject);return}
    assert.ok(!result.isError,body)
    return JSON.parse(body)
  }
  return {request,tool}
}

const zipContents=bytes=>new Promise((resolve,reject)=>fromBuffer(bytes,{lazyEntries:true},(failure,zip)=>{
  if(failure)return reject(failure)
  const files=new Map()
  zip.on('error',reject);zip.on('end',()=>resolve(files))
  zip.on('entry',entry=>zip.openReadStream(entry,(error,stream)=>{
    if(error){zip.close();return reject(error)}
    void buffer(stream).then(value=>{files.set(entry.fileName,value);zip.readEntry()},reject)
  }))
  zip.readEntry()
}))

let attached,prior,viewport,failure,fixtureId
try{
  const fixture=await phoneRpc('create',{name:'Patchouli 真机验收 '+stamp.toString(36),namespace:'patchouli_phone_'+stamp,kind:'modpack'})
  fixtureId=fixture.id;fixtures.add(fixtureId)
  const project=(operation,input={})=>phoneRpc('project',{operation,projectId:fixtureId,...input})
  const read=async file=>(await phoneRpc('query',{operation:'read',projectId:fixtureId,path:file})).content
  const ids={namespace:fixture.namespace,bookId:'phone_guide',locale:'en_us'}
  const data=`overrides/kubejs/data/${ids.namespace}/patchouli_books/${ids.bookId}/book.json`
  const assets=`overrides/kubejs/assets/${ids.namespace}/patchouli_books/${ids.bookId}/${ids.locale}`
  const paths=[data,assets+'/categories/category_1.json',assets+'/entries/category_1/entry_1.json']
  attached=await phonePage()
  const {page}=attached
  page.on('pageerror',error=>pageErrors.push(error.message))
  prior=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixtureId)
  await page.reload()
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('当前项目').waitFor({timeout:30000})
  await button('添加项目内容').click()
  await page.locator('summary').getByText('更多工具',{exact:true}).click()
  await button('Patchouli 指南书').click()
  const sheet=page.getByRole('dialog',{name:'Patchouli 指南书',exact:true})
  const openBook=()=>sheet.getByRole('combobox',{name:'打开指南书',exact:true}).selectOption(`${ids.namespace}:${ids.bookId}/${ids.locale}`)
  await sheet.getByRole('button',{name:'新建指南书',exact:true}).click()
  await sheet.getByLabel('书籍标识',{exact:true}).fill(ids.bookId)
  await sheet.getByLabel('书籍名称',{exact:true}).fill('手机指南')
  await sheet.getByLabel('首页文本',{exact:true}).fill('欢迎进入世界')
  await button('新增分类').click()
  await button('新增条目').click()
  await sheet.getByLabel('正文',{exact:true}).fill('手机保存回读')
  await button('保存指南书').click()
  await sheet.getByText('已保存并回读 3 个文件',{exact:true}).waitFor()
  await button('返回指南书').click()
  await openBook()
  assert.equal(await sheet.getByLabel('正文',{exact:true}).inputValue(),'手机保存回读')
  const originalBytes=await Promise.all(paths.map(read))
  assert.equal(JSON.parse(originalBytes[0]).use_resource_pack,true)
  assert.equal(JSON.parse(originalBytes[2]).category,ids.namespace+':category_1')
  await page.screenshot({path:path.join(output,'guide-created.png')})
  const point=(await completed(await project('snapshot',{label:'Patchouli 编辑前'}))).points[0]
  pass('MIG-018.11 Android 界面创建书籍、分类和条目，正确关联并重开实际 JSON')

  const writer=await mcp(fixtureId,false)
  const discovered=(await writer.request('tools/list',{})).result.tools.find(value=>value.name==='modmind_mobile_project')
  for(const name of ['patchouli_books','patchouli_read','patchouli_save'])assert.ok(discovered.inputSchema.properties.operation.enum.includes(name))
  await writer.tool({operation:'patchouli_read',...ids,projectId:'00000000-0000-0000-0000-000000000000'},/PROJECT_SCOPE/)
  await writer.tool({operation:'patchouli_read',...ids,bookId:'../outside'},/参数|pattern/i)
  const first=await writer.tool({operation:'patchouli_read',...ids})
  const customPage={type:'demo:diagram',texture:'demo:textures/diagram.png',options:{future:true}}
  first.raw.book_texture='demo:textures/book.png'
  first.categories[0].entries[0].pages.push(customPage)
  const marked=await writer.tool({operation:'patchouli_save',book:first})
  assert.deepEqual(marked.paths,paths)
  assert.deepEqual(JSON.parse(await read(paths[2])).pages[1],customPage)
  await writer.tool({operation:'patchouli_save',book:first},/已在磁盘上变化/)
  const reader=await mcp(fixtureId,true)
  assert.deepEqual(await reader.tool({operation:'patchouli_read',...ids}),marked.book)
  await reader.tool({operation:'patchouli_save',book:marked.book},/READ_ONLY/)
  pass('MIG-018.13 手机内 MCP 发现、读取、真实写入、参数及项目范围、只读和过期保护通过')

  await button('返回指南书').click()
  await openBook()
  await sheet.getByLabel('正文',{exact:true}).fill('修改已有指南')
  await button('返回指南书').click()
  await button('继续编辑').click()
  assert.equal(await sheet.getByLabel('正文',{exact:true}).inputValue(),'修改已有指南')
  await button('保存指南书').click()
  await sheet.getByText('已保存并回读 3 个文件',{exact:true}).waitFor()
  assert.equal(JSON.parse(await read(paths[0])).book_texture,'demo:textures/book.png')
  assert.deepEqual(JSON.parse(await read(paths[2])).pages,[{type:'patchouli:text',text:'修改已有指南'},customPage])
  pass('MIG-018.12 Android 界面打开已有书并编辑正文，保留未知页、资源引用和草稿')

  const artifact=await phoneRpc('write',{operation:'export',projectId:fixtureId})
  const exported=await fetch(base+'/artifact/'+artifact.id,{headers,signal:AbortSignal.timeout(12000)})
  assert.equal(exported.status,200)
  const bytes=Buffer.from(await exported.arrayBuffer())
  assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256)
  const zipped=await zipContents(bytes)
  for(const file of paths)assert.deepEqual(zipped.get(file),Buffer.from(await read(file)))
  const upload=await fetch(`${base}/import-project?name=${encodeURIComponent(artifact.name)}`,{method:'POST',headers:{...headers,'content-type':'application/octet-stream'},body:bytes,signal:AbortSignal.timeout(12000)})
  assert.equal(upload.status,200)
  const transfer=await upload.json()
  const imported=(await completed(await phoneRpc('project',{operation:'import_start',ticket:transfer.id,name:'Patchouli 导入验收 '+stamp.toString(36)}))).project
  fixtures.add(imported.id)
  assert.notEqual(imported.namespace,ids.namespace)
  assert.deepEqual((await project('patchouli_books',{projectId:imported.id})).books,[ids])
  assert.equal((await project('patchouli_read',{projectId:imported.id,...ids})).categories[0].entries[0].text,'修改已有指南')
  const compare=await project('snapshot_compare',{snapshotId:point.id})
  await completed(await project('restore_snapshot',{snapshotId:point.id,revision:compare.revision,confirmed:true}))
  assert.deepEqual(await Promise.all(paths.map(read)),originalBytes)
  pass('MIG-018.11/.12 真机导出 MRPACK 字节核对、导入独立项目保留原书命名空间、恢复点回读通过')
  viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scrollWidth:document.documentElement.scrollWidth}))
  assert.equal(viewport.scrollWidth,viewport.width)
  assert.deepEqual(pageErrors,[])
}catch(error){
  failure=String(error.message)
  throw error
}finally{
  for(const client of clients){
    client.stdin.end()
    if(client.exitCode===null)await Promise.race([new Promise(resolve=>client.once('exit',resolve)),wait(1500)])
    if(client.exitCode===null)client.kill()
  }
  if(attached&&prior)await attached.page.evaluate(values=>{
    for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)
  },prior).catch(()=>{})
  let cleanupError
  try{
    if(!failure){
      for(const id of fixtures){
        await phoneRpc('project',{operation:'delete',projectId:id,confirmed:true})
        const removed=(await phoneRpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===id)
        if(removed)await phoneRpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
      }
      assert.deepEqual((await phoneRpc('query',{operation:'projects'})).projects.map(project=>project.id),original)
    }
  }catch(error){cleanupError=String(error.message)}
  await attached?.page.reload().catch(()=>{})
  await attached?.close().catch(()=>{})
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({version,versionCode,apiLevel,apkSha256,viewport,checks,pageErrors,failure,cleanupError,...(failure||cleanupError?{fixtureIds:[...fixtures]}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
