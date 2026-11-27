// Exercises scoped Android routes through the shipped MCP and optionally the 320 px UI.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {buffer} from 'node:stream/consumers'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {open as openZip} from 'yauzl'

const repo=path.resolve(import.meta.dirname,'../..')
const tempRoot=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(tempRoot,'modmind-patchouli-'))
const token='e'.repeat(64)
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))
const source={bookId:'guide',name:'Start here',landingText:'Welcome to the pack',raw:{book_texture:'demo:textures/book.png',show_progress:false},categories:[{
  id:'start',name:'Starting',icon:'minecraft:book',raw:{sortnum:8},entries:[{id:'intro',name:'Introduction',icon:'minecraft:crafting_table',text:'Hello',raw:{advancement:'demo:welcome'},pages:[{type:'patchouli:text',text:'Hello'},{type:'demo:diagram',texture:'demo:textures/diagram.png',config:{newField:true}}]}]
}]}

async function browserVerification(project,rpc){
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
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))}}
    },project.id)
    await page.goto(`http://127.0.0.1:${web.address().port}`)
    await button('添加项目内容').click()
    await page.locator('summary').getByText('更多工具',{exact:true}).click()
    await button('Patchouli 指南书').click()
    await button('新建指南书').click()
    await page.getByLabel('书籍标识',{exact:true}).fill('phone_guide')
    await page.getByLabel('书籍名称',{exact:true}).fill('手机指南')
    await page.getByLabel('首页文本',{exact:true}).fill('欢迎进入世界')
    await button('新增分类').click()
    await button('新增条目').click()
    await page.getByLabel('正文',{exact:true}).fill('手机保存回读')
    await button('保存指南书').click()
    await page.getByText('已保存并回读 3 个文件',{exact:true}).waitFor()
    await button('返回指南书').click()
    await page.getByRole('combobox',{name:'打开指南书',exact:true}).selectOption('guide_pack:phone_guide/en_us')
    assert.equal(await page.getByLabel('正文',{exact:true}).inputValue(),'手机保存回读')
    await page.getByLabel('正文',{exact:true}).fill('临时草稿')
    await button('返回指南书').click()
    await button('继续编辑').click()
    assert.equal(await page.getByLabel('正文',{exact:true}).inputValue(),'临时草稿')
    await button('返回指南书').click()
    await button('放弃修改').click()
    await page.getByRole('combobox',{name:'打开指南书',exact:true}).selectOption('guide_pack:phone_guide/en_us')
    assert.equal(await page.getByLabel('正文',{exact:true}).inputValue(),'手机保存回读')
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    const output=path.join(repo,'android-mobile/test-results/patchouli-books-browser')
    await fs.mkdir(output,{recursive:true})
    await page.screenshot({path:path.join(output,'guide-320.png')})
    console.log('PASS 320px ModMind Patchouli UI creates category and entry, reopens actual source and guards an unsaved draft')
  }catch(error){
    if(page)console.error(await page.locator('.context-sheet').innerText({timeout:1000}).catch(()=>''))
    throw error
  }finally{
    await browser?.close()
    web.closeAllConnections()
    await close(web)
  }
}

const zipContents=file=>new Promise((resolve,reject)=>openZip(file,{lazyEntries:true},(failure,zip)=>{
  if(failure)return reject(failure)
  const files=new Map()
  zip.on('error',reject)
  zip.on('end',()=>resolve(files))
  zip.on('entry',entry=>zip.openReadStream(entry,(error,stream)=>{
    if(error){zip.close();return reject(error)}
    void buffer(stream).then(value=>{files.set(entry.fileName,value);zip.readEntry()},reject)
  }))
  zip.readEntry()
}))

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
    const project=await rpc('create',{name:'Patchouli verification',namespace:'guide_pack',kind:'modpack'})
    const other=await rpc('create',{name:'Other Patchouli pack',namespace:'other_guide',kind:'modpack'})
    const folder=(await workspace.project(project.id)).path
    const projectCall=(operation,params={})=>rpc('project',{operation,projectId:project.id,...params})
    const completed=async task=>{
      for(let attempt=0;attempt<160;attempt++){
        const job=await rpc('job',{operation:'status',jobId:task.id})
        if(job.status==='completed')return job.result
        assert.equal(job.status,'running',job.error)
        await wait(25)
      }
      throw Error('Patchouli job timed out')
    }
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
      await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'patchouli-verification',version:'1'}})
    }
    const tool=async(operation,input={},reject)=>{
      const result=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation,...input}})
      if(reject){assert.ok(result.isError,JSON.stringify(result));assert.match(result.content[0].text,reject);return}
      assert.ok(!result.isError,JSON.stringify(result))
      return JSON.parse(result.content[0].text)
    }
    await connect(false)
    const discovered=(await call('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    for(const operation of ['patchouli_books','patchouli_read','patchouli_save'])assert.ok(discovered.inputSchema.properties.operation.enum.includes(operation))
    assert.deepEqual(await tool('patchouli_books'),{books:[],truncated:false,runtime:{state:'untested',missing:['patchouli','kubejs']}})
    await tool('patchouli_save',{book:{...source,bookId:'../outside'}},/参数|pattern/i)
    await tool('patchouli_save',{book:source,projectId:other.id},/PROJECT_SCOPE/)
    const saved=await tool('patchouli_save',{book:source})
    const ids={namespace:'guide_pack',bookId:'guide',locale:'en_us'}
    assert.deepEqual((await tool('patchouli_books')).books,[ids])
    assert.deepEqual(await tool('patchouli_read',ids),saved.book)
    assert.equal(saved.paths.length,3)
    const [bookPath,categoryPath,entryPath]=saved.paths
    const disk=async file=>fs.readFile(path.join(folder,file))
    const read=async file=>JSON.parse(await disk(file))
    assert.equal((await read(bookPath)).use_resource_pack,true)
    assert.equal((await read(categoryPath)).sortnum,8)
    assert.equal((await read(entryPath)).category,'guide_pack:start')
    const templatePath=entryPath.replace('entries/start/intro.json','templates/custom.json')
    await fs.mkdir(path.dirname(path.join(folder,templatePath)),{recursive:true})
    await fs.writeFile(path.join(folder,templatePath),'{"components":[]}\n')
    const initial=await Promise.all([...saved.paths,templatePath].map(disk))
    const point=(await completed(await projectCall('snapshot',{label:'Before guide edit'}))).points[0]
    const duplicate={...source,categories:[source.categories[0],source.categories[0]],baseline:saved.book.baseline}
    await tool('patchouli_save',{book:duplicate},/重复/)
    await tool('patchouli_save',{book:source},/已存在/)
    assert.deepEqual(await Promise.all([...saved.paths,templatePath].map(disk)),initial)
    const updated=structuredClone(source)
    updated.baseline=saved.book.baseline
    delete updated.raw
    delete updated.categories[0].raw
    delete updated.categories[0].entries[0].raw
    delete updated.categories[0].entries[0].pages
    updated.categories[0].entries[0].text='Changed locally'
    const edit=await tool('patchouli_save',{book:updated})
    assert.notEqual(edit.book.baseline,saved.book.baseline)
    const changedEntry=await read(entryPath)
    assert.deepEqual(changedEntry.pages,[{type:'patchouli:text',text:'Changed locally'},source.categories[0].entries[0].pages[1]])
    assert.equal(changedEntry.advancement,'demo:welcome')
    assert.equal((await read(bookPath)).book_texture,'demo:textures/book.png')
    assert.equal((await read(categoryPath)).sortnum,8)
    await tool('patchouli_save',{book:updated},/已在磁盘上变化/)
    assert.deepEqual(await read(entryPath),changedEntry)
    const exportArtifact=await workspace.exportPack(project.id)
    const exportPath=(await workspace.artifactFile(exportArtifact.id,project.id)).file
    const exported=await zipContents(exportPath)
    for(const file of [...saved.paths,templatePath])assert.deepEqual(exported.get(file),await disk(file))
    const upload=await fetch(`http://127.0.0.1:${port}/import-project?name=${encodeURIComponent(exportArtifact.name)}`,{method:'POST',headers:{'x-modmind-token':token,'content-type':'application/octet-stream'},body:await fs.readFile(exportPath)})
    assert.equal(upload.status,200)
    const transfer=await upload.json()
    const imported=(await completed(await rpc('project',{operation:'import_start',ticket:transfer.id,name:'Imported Patchouli pack'}))).project
    assert.notEqual(imported.namespace,ids.namespace)
    assert.deepEqual((await projectCall('patchouli_books',{projectId:imported.id})).books,[ids])
    assert.deepEqual(await projectCall('patchouli_read',{projectId:imported.id,...ids}),edit.book)
    const importedSave=await projectCall('patchouli_save',{projectId:imported.id,book:{...edit.book,name:'Imported source edit'}})
    assert.equal(importedSave.book.namespace,ids.namespace)
    assert.equal((await read(bookPath)).name,source.name)
    assert.equal((await projectCall('patchouli_read',{projectId:imported.id,...ids})).name,'Imported source edit')
    const diff=await projectCall('snapshot_compare',{snapshotId:point.id})
    await completed(await projectCall('restore_snapshot',{snapshotId:point.id,revision:diff.revision,confirmed:true}))
    assert.deepEqual(await Promise.all([...saved.paths,templatePath].map(disk)),initial)
    assert.deepEqual(await tool('patchouli_read',ids),saved.book)
    await connect(true)
    assert.deepEqual(await tool('patchouli_read',ids),saved.book)
    await tool('patchouli_save',{book:updated},/READ_ONLY/)
    console.log('PASS shipped MCP discovers and edits actual Patchouli source, retains unknown pages/references, rejects stale or unscoped writes, and verifies export, project reimport and recovery-point restoration')
    if(process.argv.includes('--browser'))await browserVerification(project,rpc)
  }finally{
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections()
    await close(server)
    await closeRuntime()
  }
}finally{
  if(path.dirname(root)!==tempRoot||!path.basename(root).startsWith('modmind-patchouli-'))throw Error('Unsafe test cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
