import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {PNG} from 'pngjs'

const repo=path.resolve(import.meta.dirname,'../..')
const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-ui-assets-'))
const token='a'.repeat(64)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const image=(width,red)=>{
  const png=new PNG({width,height:2})
  for(let index=0;index<png.data.length;index+=4)png.data.set([red,30,70,255],index)
  return PNG.sync.write(png)
}
const original=image(3,10),replacement=image(4,120)
const assetPath='overrides/config/fancymenu/assets/menu.png'
const layoutPath='overrides/config/fancymenu/customization/menu.txt'
const defaultPath='overrides/defaultoptions/options.txt'
const sourcePath='replacement.png'
const layout=Buffer.from('type = image\r\npath = /config/fancymenu/assets/menu.png\r\n')
const seed=async(folder,relative,bytes)=>{
  const file=path.join(folder,relative)
  await fs.mkdir(path.dirname(file),{recursive:true})
  await fs.writeFile(file,bytes)
}

async function browserTest(project,rpc,readAsset,getArtifact){
  const {build:buildWeb,preview}=await import('vite')
  const {default:react}=await import('@vitejs/plugin-react')
  const {chromium}=await import('playwright')
  const config={root:path.join(repo,'android-mobile'),configFile:false,base:'./',logLevel:'error',
    build:{outDir:path.join(root,'web')},preview:{host:'127.0.0.1',port:0}}
  await buildWeb({...config,plugins:[react()],resolve:{alias:Object.fromEntries(
    ['react','react-dom','lucide-react'].map(name=>[name,path.join(repo,'node_modules',name)])
  )}})
  const web=await preview(config)
  const browser=await chromium.launch({headless:true})
  const page=await browser.newPage({viewport:{width:320,height:740},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(12_000)
  const errors=[]
  let exported
  page.on('pageerror',error=>errors.push(error.message))
  try{
    await page.exposeFunction('__androidFixture',async(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      if(method==='previewAsset'){
        const bytes=await readAsset(input.projectId,input.path),pixels=PNG.sync.read(bytes)
        return {dataUrl:'data:image/png;base64,'+bytes.toString('base64'),width:pixels.width,height:pixels.height}
      }
      if(method==='export'){exported=await getArtifact(input.artifactId);return {location:'下载/ModMind'}}
      throw Error('Unexpected native method '+method)
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){
        void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),
          error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))
      }}
    },project.id)
    const button=name=>page.getByRole('button',{name,exact:true})
    const category=async()=>{
      await page.getByLabel('文件列表操作').click()
      await button('分类浏览').click()
      await page.getByLabel('内容分类',{exact:true}).selectOption('ui')
    }
    const selected=relative=>page.getByRole('button').filter({hasText:relative}).click()
    await page.goto('http://127.0.0.1:'+web.httpServer.address().port)
    await button('添加项目内容').click()
    await button('项目文件').click()
    await category()
    await selected(layoutPath)
    await button('打开编辑器').click()
    const editor=page.locator('.cm-content')
    await editor.filter({hasText:'/config/fancymenu/assets/menu.png'}).waitFor()
    await editor.fill('type = image\npath = /config/fancymenu/assets/menu.png\nalignment = center\n')
    await button('保存').click()
    await page.getByText('已保存',{exact:true}).first().waitFor()
    await page.getByLabel('文件操作',{exact:true}).click()
    await button('恢复上次保存').click()
    await button('恢复文件').click()
    await page.getByText('已恢复文件',{exact:true}).waitFor()
    assert.equal((await rpc('query',{operation:'read',projectId:project.id,path:layoutPath})).content,layout.toString('utf8'))
    await button('返回文件列表').click()
    await category()
    await selected(assetPath)
    await button('查看图片').click()
    const previewImage=page.getByRole('img',{name:'menu.png'})
    await previewImage.waitFor()
    assert.equal(await previewImage.evaluate(img=>img.naturalWidth),3)
    await button('返回文件列表').click()
    await category()
    await selected(assetPath)
    await page.getByText('替换或恢复图片',{exact:true}).click()
    await page.getByLabel('替换图片的项目相对路径').fill(sourcePath)
    await button('替换界面图片').click()
    await page.getByRole('alertdialog',{name:'替换界面图片？'}).waitFor()
    await button('取消').click()
    assert.deepEqual(await readAsset(project.id,assetPath),original)
    await button('替换界面图片').click()
    await button('替换图片').click()
    await page.getByText('已替换图片',{exact:true}).waitFor()
    assert.deepEqual(await readAsset(project.id,assetPath),replacement)
    const history=page.getByLabel('界面图片恢复点')
    await history.selectOption({index:1})
    await button('恢复所选图片').click()
    await button('恢复图片').click()
    await page.getByText('已恢复图片',{exact:true}).waitFor()
    assert.deepEqual(await readAsset(project.id,assetPath),original)
    await button('准备原文件').click()
    await button('导出').click()
    await page.getByText('已导出到下载/ModMind',{exact:true}).waitFor()
    assert.deepEqual(exported,original)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const folder=path.join(repo,'android-mobile/test-results/pack-ui-assets')
    await fs.mkdir(folder,{recursive:true})
    await page.screenshot({path:path.join(folder,'ui-assets-320.png')})
    assert.deepEqual(errors,[])
    console.log('PASS 320px classification, existing text edit/restore and PNG preview, cancellation, scoped PNG restore and original export')
  }catch(error){
    console.error(await page.locator('.context-sheet').innerText({timeout:1000}).catch(()=>''))
    throw error
  }finally{await browser.close();await web.close()}
}

let server,closeRuntime,client,reader
try{
  const file=path.join(root,'backend.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:file,bundle:true,platform:'node',format:'esm',target:'node22',
    external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  for(const name of ['gradlew','gradle-wrapper.jar'])await fs.copyFile(path.join(repo,'vendor/gradle-wrapper',name),path.join(root,name))
  const probe=net.createServer()
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const runtime=await (await import(pathToFileURL(file).href)).startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  server=runtime.server
  closeRuntime=runtime.closeRuntime
  const base='http://127.0.0.1:'+port,headers={'x-modmind-token':token,'content-type':'application/json'}
  const rpc=async(action,input)=>{
    const response=await fetch(base+'/rpc',{method:'POST',headers,body:JSON.stringify({action,input})})
    const result=await response.json()
    if(!response.ok)throw Error([result.error?.code,result.error?.message].filter(Boolean).join(' '))
    return result
  }
  const get=async route=>{
    const response=await fetch(base+route,{headers})
    assert.equal(response.status,200)
    return Buffer.from(await response.arrayBuffer())
  }
  const getArtifact=id=>get('/artifact/'+id)
  const readAsset=(projectId,path)=>get('/project-asset?'+new URLSearchParams({projectId,path}))
  const complete=async(job)=>{
    for(let attempt=0;attempt<240;attempt++){
      const result=await rpc('job',{operation:'status',jobId:job.id})
      if(result.status==='completed')return result.result
      if(result.status!=='running')throw Error(result.error||result.phase)
      await wait(50)
    }
    throw Error('File job timed out')
  }
  const create=async(namespace)=>{
    const project=await rpc('create',{name:namespace,namespace,kind:'modpack'})
    const folder=(await runtime.workspace.project(project.id)).path
    for(const [relative,bytes] of [[assetPath,original],[layoutPath,layout],[defaultPath,'chatOpacity:1\n'],[sourcePath,replacement],['broken.png','not PNG'],['outside.png',original]])await seed(folder,relative,bytes)
    return {project,folder}
  }
  const {project,folder}=await create('ui_asset_test')
  const {project:other}=await create('ui_asset_other')
  let serial=0,lines
  async function request(method,params){
    const id=++serial
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const line=await Promise.race([lines.next(),wait(15_000,undefined,{ref:false}).then(()=>{throw Error('MCP timeout')})])
    assert.ok(!line.done)
    const {id:actual,error,result}=JSON.parse(line.value)
    assert.equal(actual,id)
    assert.ok(!error,JSON.stringify(error))
    return result
  }
  async function connect(readOnly){
    const {configFile}=await rpc('session',{projectId:project.id,readOnly})
    reader?.close();client?.stdin.end();client?.kill()
    client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
    reader=createInterface({input:client.stdout})
    lines=reader[Symbol.asyncIterator]()
    await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'modmind-pack-ui-verification',version:'1'}})
  }
  const tool=(operation,args={})=>request('tools/call',{name:'modmind_mobile_project',arguments:{operation,...args}})
  const value=response=>{
    const text=response.content[0].text
    assert.ok(!response.isError,text)
    return JSON.parse(text)
  }
  async function approved(allow,operation,args){
    const submitted=tool(operation,args)
    for(let count=0;count<100;count++){
      const {pending}=await rpc('settings',{operation:'approvals'})
      if(pending.length){
        await rpc('settings',{operation:'decide',id:pending[0].id,allow})
        return submitted
      }
      await wait(30)
    }
    throw Error('Expected manual approval')
  }
  const settings=await rpc('settings',{operation:'read'})
  await rpc('settings',{operation:'save',revision:settings.revision,patch:{approvalMode:'manual'}})
  await connect(false)
  const schema=(await request('tools/list',{})).tools.find(tool=>tool.name==='modmind_mobile_project').inputSchema
  for(const suffix of ['inspect','replace','restore','export'])assert.ok(schema.properties.operation.enum.includes('ui_asset_'+suffix))
  const page=value(await tool('modpack_content',{kind:'ui'}))
  for(const relative of [assetPath,layoutPath,defaultPath])assert.ok(page.entries.some(entry=>entry.path===relative&&entry.scope==='client'))
  assert.match((await tool('ui_asset_inspect',{projectId:other.id,path:assetPath})).content[0].text,/PROJECT_SCOPE/)
  assert.match((await tool('ui_asset_inspect',{path:'outside.png'})).content[0].text,/不在整合包界面资源目录/)
  const before=value(await tool('ui_asset_inspect',{path:assetPath}))
  assert.equal(before.sha256,hash(original))
  const args={path:assetPath,sha256:before.sha256,confirmed:true,source:sourcePath}
  const invoke=async(operation,args)=>complete(await rpc('project',{projectId:project.id,operation,...args}))
  const rejected=await approved(false,'ui_asset_replace',args)
  assert.ok(rejected.isError)
  await assert.rejects(invoke('ui_asset_replace',{...args,source:'broken.png'}),/有效的 PNG/)
  await assert.rejects(invoke('ui_asset_replace',{...args,source:'../replacement.png'}),/位置/)
  assert.deepEqual(await readAsset(project.id,assetPath),original)
  const changed=await complete(value(await approved(true,'ui_asset_replace',args)))
  assert.equal(changed.sha256,hash(replacement))
  assert.equal(changed.versions[0].sha256,before.sha256)
  assert.deepEqual(await readAsset(project.id,assetPath),replacement)
  await assert.rejects(invoke('ui_asset_replace',args),/已变化/)
  await assert.rejects(invoke('ui_asset_export',{path:assetPath,sha256:before.sha256}),/已变化/)
  const changedLayout=Buffer.concat([layout,Buffer.from('changed outside image history\r\n')])
  await seed(folder,layoutPath,changedLayout)
  const restore={path:assetPath,sha256:changed.sha256,snapshotId:changed.versions[0].id,confirmed:true}
  const after=await complete(value(await approved(true,'ui_asset_restore',restore)))
  assert.equal(after.sha256,before.sha256)
  assert.deepEqual(await readAsset(project.id,assetPath),original)
  assert.deepEqual(await fs.readFile(path.join(folder,layoutPath)),changedLayout)
  await assert.rejects(invoke('ui_asset_restore',restore),/已变化/)
  for(const [relative,bytes] of [[assetPath,original],[layoutPath,changedLayout]]){
    const artifact=await complete(value(await approved(true,'ui_asset_export',{path:relative,sha256:hash(bytes)})))
    assert.equal(artifact.sha256,hash(bytes))
    assert.deepEqual(await getArtifact(artifact.id),bytes)
  }
  await connect(true)
  assert.equal(value(await tool('ui_asset_inspect',{path:assetPath})).sha256,before.sha256)
  assert.match((await tool('ui_asset_replace',args)).content[0].text,/READ_ONLY/)
  assert.match((await tool('ui_asset_restore',restore)).content[0].text,/READ_ONLY/)
  assert.match((await tool('ui_asset_export',{path:assetPath,sha256:before.sha256})).content[0].text,/READ_ONLY/)
  console.log('PASS shipped MCP discovers scoped UI resources; rejects invalid PNG, traversal, old revision and denied writes; restores one asset and exports exact PNG/text bytes')
  if(process.argv.includes('--browser'))await browserTest((await create('ui_asset_browser')).project,rpc,readAsset,getArtifact)
}finally{
  reader?.close();client?.stdin.end();client?.kill()
  await closeRuntime?.()
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  await fs.rm(root,{recursive:true,force:true})
}
