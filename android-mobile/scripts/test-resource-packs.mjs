// Isolated host verification for the mobile resource pack service, picker transport and MCP.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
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
import {ZipFile} from 'yazl'
import {PNG} from 'pngjs'
import {fromBuffer} from 'yauzl'
import {modelPreviewDocuments,modelPreviewPaths,modelPreviewTexture,pixelFixtureColors,resourceImageFixture,solidFixturePixels} from './resource-image-fixture.mjs'

const repo = path.resolve(import.meta.dirname,'../..')
const tempRoot = path.resolve(os.tmpdir())
const root = await fs.mkdtemp(path.join(tempRoot,'modmind-resource-pack-'))
const token = 'c'.repeat(64)
const modelPath = 'assets/demo/models/block/widget.json'
const imagePath = 'assets/demo/textures/block/widget.png'
const model = Buffer.from(JSON.stringify({textures:{all:'demo:block/widget'}}))
const image = PNG.sync.write(new PNG({width:1,height:1}))
const meta = Buffer.from(JSON.stringify({pack:{pack_format:32,description:'Preserved metadata'}}))
const zip = async files => {
  const value = new ZipFile()
  for(const [name,bytes] of Object.entries(files)) value.addBuffer(bytes,name)
  value.end()
  return buffer(value.outputStream)
}
const contents = bytes => new Promise((resolve,reject)=>{
  fromBuffer(bytes,{lazyEntries:true},(error,value)=>{
    if(error)return reject(error)
    const entries = new Map()
    value.on('error',reject);value.on('end',()=>resolve(entries))
    value.on('entry',entry=>value.openReadStream(entry,(failure,input)=>{
      if(failure){value.close();return reject(failure)}
      void buffer(input).then(data=>{entries.set(entry.fileName,data);value.readEntry()},reject)
    }))
    value.readEntry()
  })
})

async function browserVerification({root,project,rpc,request}){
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
      res.setHeader('content-type',/\.js$/.test(file)?'text/javascript':/\.css$/.test(file)?'text/css':/\.png$/.test(file)?'image/png':'text/html')
      res.end(await fs.readFile(file))
    }catch{res.writeHead(404);res.end()}
  })
  await new Promise((resolve,reject)=>web.once('error',reject).listen(0,'127.0.0.1',resolve))
  let browser
  try{
    browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']})
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,deviceScaleFactor:1})
    page.setDefaultTimeout(10000)
    const pageErrors=[]
    page.on('pageerror',error=>pageErrors.push(error.message))
    const button=name=>page.getByRole('button',{name,exact:true})
    const fixture=await rpc('project',{operation:'resource_pack_create',projectId:project.id,name:'Preview Fixture'})
    const fixtureStage=await request('project-asset?'+new URLSearchParams({resourceAsset:fixture.id,projectId:project.id,directory:'assets/demo/textures/block',name:'preview-pixel.png'}),modelPreviewTexture,token,200,'application/octet-stream')
    await request(`project-asset?ticket=${fixtureStage.ticket}&bytes=${modelPreviewTexture.length}`,{})
    for(const [path,document] of Object.entries(modelPreviewDocuments))await rpc('project',{operation:'resource_pack_save',projectId:project.id,packId:fixture.id,path,content:JSON.stringify(document),baseline:null})
    let cancelAsset=true
    await page.exposeFunction('__androidFixture',async(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      if(method==='pickResourceAsset'){
        if(cancelAsset){cancelAsset=false;return {}}
        const query=new URLSearchParams({resourceAsset:input.packId,projectId:input.projectId,directory:input.directory,name:'browser.png'})
        const staged=await request(`project-asset?${query}`,resourceImageFixture,token,200,'application/octet-stream')
        return request(`project-asset?ticket=${staged.ticket}&bytes=${resourceImageFixture.length}`,{})
      }
      return {}
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))}}
    },project.id)
    await page.goto(`http://127.0.0.1:${web.address().port}`)
    await button('添加项目内容').click()
    await button('资源包').click()
    await page.locator('summary').getByText('新建资源包',{exact:true}).click()
    await page.getByLabel('名称',{exact:true}).fill('Browser Fixture')
    await button('创建资源包').click()
    await page.getByText('格式 34 · 1 个文件',{exact:true}).waitFor()
    const addAsset=async()=>{
      await button('导入素材').click()
      await page.getByLabel('包内目录').fill('assets/demo/textures/block')
      await button('选择文件').click()
    }
    await addAsset()
    await button('导入素材').waitFor()
    const imported='assets/demo/textures/block/browser.png'
    assert.equal(await button(imported).count(),0)
    await addAsset()
    await button(imported).click()
    await button('重命名').click()
    await page.getByLabel('新路径').fill('assets/demo/textures/block/renamed.png')
    await page.getByRole('dialog',{name:'重命名资源'}).getByRole('button',{name:'重命名',exact:true}).click()
    await button('assets/demo/textures/block/renamed.png').waitFor()
    await button('资源历史').click()
    await button('撤销修改').click()
    await page.getByRole('alertdialog').getByRole('button',{name:'撤销修改',exact:true}).click()
    await button(imported).waitFor()
    await button('pack.mcmeta').click()
    const content=page.getByLabel('文件内容')
    await content.fill('{"pack":{"description":"Saved in browser","pack_format":34}}')
    await button('返回资源包').click()
    await button('继续编辑').click()
    await button('保存').click()
    await page.getByText('已保存',{exact:true}).waitFor()
    await button('返回资源包').click()
    await button('校验').click()
    await page.getByText('静态校验完成 · 2 个文件',{exact:true}).waitFor()
    assert.deepEqual(pageErrors,[])
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const output=path.join(repo,'android-mobile/test-results/resource-packs-browser')
    await fs.mkdir(output,{recursive:true})
    await page.screenshot({path:path.join(output,'resource-pack-320.png')})
    console.log('PASS 320px resource pack UI supports creation, picker cancellation, asset import, rename, undo, unsaved guard, save and validation')
    await button(imported).click()
    await button('图片处理').click()
    await page.locator('summary').getByText('像素参数',{exact:true}).click()
    await page.getByLabel('网格宽').fill('2')
    await page.getByLabel('网格高').fill('2')
    await button('生成预览').click()
    const preview=page.getByRole('img',{name:'处理后预览'})
    await preview.waitFor()
    const pixel=PNG.sync.read(Buffer.from((await preview.getAttribute('src')).split(',')[1],'base64'))
    assert.deepEqual([pixel.width,pixel.height],[2,2])
    assert.deepEqual(pixel.data,Buffer.from(pixelFixtureColors.flat()))
    await button('另存 PNG').click()
    await button('assets/demo/textures/block/browser-pixel.png').waitFor()
    await button(imported).click()
    await button('图片处理').click()
    await page.getByLabel('处理方式').selectOption('solid_background')
    await button('生成预览').click()
    await preview.waitFor()
    assert.deepEqual(PNG.sync.read(Buffer.from((await preview.getAttribute('src')).split(',')[1],'base64')).data,solidFixturePixels)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    await page.screenshot({path:path.join(output,'resource-image-processing-320.png')})
    await button('另存 PNG').click()
    await button('assets/demo/textures/block/browser-transparent.png').waitFor()
    assert.deepEqual(pageErrors,[])
    console.log('PASS 320px image processing runs in the resource file editor and saves both displayed PNG outputs')
    await page.getByRole('combobox',{name:'资源包',exact:true}).selectOption(fixture.id)
    const textureRow=button(modelPreviewPaths.texture)
    await textureRow.scrollIntoViewIfNeeded()
    const thumbnail=textureRow.locator('img')
    await thumbnail.waitFor()
    const reduced=PNG.sync.read(Buffer.from((await thumbnail.getAttribute('src')).split(',')[1],'base64'))
    assert.deepEqual([reduced.width,reduced.height],[32,16])
    assert.deepEqual([...reduced.data.subarray(0,4)],[241,63,28,255])
    await button(modelPreviewPaths.child).click()
    await button('模型预览').click()
    const stage=page.locator('.resource-model-stage')
    const canvas=stage.locator('canvas')
    await canvas.waitFor()
    const height=(await stage.boundingBox()).height
    await page.locator('summary').getByText('关联资源 · 2',{exact:true}).click()
    await button(modelPreviewPaths.parent).waitFor()
    await page.screenshot({path:path.join(output,'resource-model-preview-320.png')})
    await canvas.evaluate(element=>{window.__resourceContext=element.getContext('webgl2')})
    await stage.evaluate(element=>{element.style.transform='translateY(1000px)'})
    await canvas.waitFor({state:'detached'})
    await page.waitForFunction(()=>window.__resourceContext?.isContextLost())
    await stage.evaluate(element=>{element.style.removeProperty('transform')})
    await canvas.waitFor()
    await button('关闭模型预览').click()
    await canvas.waitFor({state:'detached'})
    await button('返回资源包').click()
    await button(modelPreviewPaths.cycle).click()
    await button('模型预览').click()
    await stage.scrollIntoViewIfNeeded()
    await stage.getByRole('alert').filter({hasText:'模型父级循环'}).waitFor()
    assert.equal((await stage.boundingBox()).height,height)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(pageErrors,[])
    console.log('PASS 320px resource model loads real textures and references, releases WebGL offscreen and on close, and keeps failure height stable')
  }finally{
    await browser?.close()
    web.closeAllConnections()
    await new Promise(resolve=>web.close(resolve))
  }
}

try {
  const moduleFile = path.join(root,'mobile.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:moduleFile,bundle:true,platform:'node',format:'esm',target:'node22',external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  const {startMobileServer} = await import(pathToFileURL(moduleFile).href)
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  const probe = net.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  const port = probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const {server,workspace} = await startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  const base = `http://127.0.0.1:${port}`
  let client,reader
  try {
    const request = async (endpoint,body,credential=token,status=200,contentType='application/json')=>{
      const response = await fetch(`${base}/${endpoint}`,{method:'POST',headers:{'x-modmind-token':credential,'content-type':contentType},body:contentType==='application/json'?JSON.stringify(body):body})
      const result = await response.json()
      assert.equal(response.status,status,JSON.stringify(result))
      return result
    }
    const rpc = (action,input,credential,status) => request('rpc',{action,input},credential,status)
    const project = await rpc('create',{name:'Resource pack verification',namespace:'pack_verification',kind:'modpack'})
    const other = await rpc('create',{name:'Other project',namespace:'pack_other',kind:'modpack'})
    const projectCall = (operation,extra,credential,status) => rpc('project',{operation,projectId:project.id,...extra},credential,status)
    const completed = async task => {
      for(let attempt=0;attempt<160;attempt++){
        const job=await rpc('job',{operation:'status',jobId:task.id})
        if(job.status!=='running')return job
        await wait(25)
      }
      throw Error('Resource pack job timed out')
    }
    const stage = (bytes,name) => request(`project-asset?resourcePack=1&projectId=${project.id}&name=${name}`,bytes,token,200,'application/octet-stream')
    const finish = (ticket,bytes,status) => request(`project-asset?ticket=${ticket}&bytes=${bytes}`,{},token,status)

    const created = await projectCall('resource_pack_create',{name:'New Pack',description:'New pack description'})
    assert.equal(created.id,'new-pack')
    assert.equal(created.packFormat,34)
    await projectCall('resource_pack_create',{name:'New Pack'},token,400)
    const raw = await projectCall('resource_pack_read',{packId:created.id,path:'pack.mcmeta'})
    assert.deepEqual(JSON.parse(raw.text),{pack:{description:'New pack description',pack_format:34}})
    assert.equal(raw.baseline,createHash('sha256').update(raw.text).digest('hex'))
    console.log('PASS resource pack creation records the target format and exposes file revision')

    const bytes = await zip({'folder/pack.mcmeta':meta,['folder/'+modelPath]:model,['folder/'+imagePath]:image})
    const incomplete = await stage(bytes,'incomplete.zip')
    await finish(incomplete.ticket,bytes.length-1,400)
    const uploaded = await stage(bytes,'local-assets.zip')
    const imported = await finish(uploaded.ticket,bytes.length)
    assert.equal(imported.id,'local-assets')
    assert.equal(imported.packFormat,32)
    assert.equal(imported.description,'Preserved metadata')
    const directory = (await workspace.project(project.id)).path
    const local = path.join(directory,imported.path)
    assert.deepEqual(await fs.readFile(path.join(local,'pack.mcmeta')),meta)
    assert.deepEqual(await fs.readFile(path.join(local,imagePath)),image)
    const bad = await zip({'pack.mcmeta':meta,'assets/demo/item.json':model,'assets/demo/ITEM.json':model})
    const badTicket = await stage(bad,'duplicate-assets.zip')
    assert.match((await finish(badTicket.ticket,bad.length,400)).error.message,/重名/)
    const empty = await zip({[modelPath]:model})
    const emptyTicket = await stage(empty,'missing-meta.zip')
    assert.match((await finish(emptyTicket.ticket,empty.length,400)).error.message,/pack.mcmeta/)
    const list=await projectCall('resource_packs',{})
    assert.deepEqual(list.packs.map(item=>item.id).sort(),[imported.id,created.id].sort())
    assert.deepEqual((await fs.readdir(path.join(root,'asset-import'))),[])
    console.log('PASS the picker transport preserves a wrapped ZIP and rejects incomplete, case-colliding and missing metadata without publication')

    const valid = await completed(await projectCall('resource_pack_validate',{packId:imported.id}))
    assert.equal(valid.status,'completed',valid.error)
    assert.equal(valid.result.success,true)
    assert.ok(valid.result.issues.some(issue=>issue.path==='pack.mcmeta'&&issue.message.includes('34')))
    const artifactJob = await completed(await projectCall('resource_pack_export',{packId:imported.id}))
    assert.equal(artifactJob.status,'completed',artifactJob.error)
    const file=await workspace.artifactFile(artifactJob.result.id,project.id)
    const exported=await fs.readFile(file.file)
    assert.equal(createHash('sha256').update(exported).digest('hex'),artifactJob.result.sha256)
    const exportedFiles=await contents(exported)
    assert.deepEqual(exportedFiles,new Map([[modelPath,model],[imagePath,image],['pack.mcmeta',meta]]))
    await wait(2200)
    const deployed=await completed(await projectCall('resource_pack_deploy',{packId:imported.id}))
    assert.equal(deployed.status,'completed',deployed.error)
    assert.deepEqual(deployed.result,{path:'overrides/resourcepacks/local-assets.zip',sha256:artifactJob.result.sha256,size:exported.length,gameVerified:false,message:'已部署到整合包资源包目录，可在游戏资源包选项中启用'})
    const installedFile=path.join(directory,deployed.result.path)
    assert.deepEqual(await fs.readFile(installedFile),exported)
    const containingPack=await workspace.exportPack(project.id)
    const containingFiles=await contents(await fs.readFile((await workspace.artifactFile(containingPack.id,project.id)).file))
    assert.deepEqual(containingFiles.get(deployed.result.path),exported)
    await fs.writeFile(installedFile,'External replacement')
    assert.equal((await completed(await projectCall('resource_pack_deploy',{packId:imported.id}))).status,'failed')
    assert.equal(await fs.readFile(installedFile,'utf8'),'External replacement')
    await fs.unlink(installedFile)
    console.log('PASS deployed archive and receipt match export SHA-256, are included in the enclosing pack and never overwrite external files')
    await fs.unlink(path.join(local,imagePath))
    const invalid=await completed(await projectCall('resource_pack_validate',{packId:imported.id}))
    assert.ok(invalid.result.issues.some(issue=>issue.severity==='error'&&issue.path===modelPath&&issue.message.includes(imagePath)))
    assert.equal((await completed(await projectCall('resource_pack_export',{packId:imported.id}))).status,'failed')
    console.log('PASS format warning and linked missing texture are visible; checked export round-trips actual metadata and PNG bytes')

    const writable = await rpc('session',{projectId:project.id,readOnly:false})
    const readable = await rpc('session',{projectId:project.id,readOnly:true})
    const readonlyToken = JSON.parse(await fs.readFile(readable.configFile,'utf8')).token
    const writableToken = JSON.parse(await fs.readFile(writable.configFile,'utf8')).token
    const tool = (input,credential,status) => request('tool',{action:'feature_tool_call',input:{tool:'modmind_mobile_project',input}},credential,status)
    await tool({operation:'resource_pack_export',packId:imported.id},readonlyToken,403)
    await tool({operation:'resource_pack_deploy',packId:imported.id},readonlyToken,403)
    await tool({operation:'resource_packs',projectId:other.id},writableToken,403)
    await tool({operation:'resource_pack_entries',packId:'../outside'},writableToken,400)
    await tool({operation:'resource_pack_entries'},writableToken,400)
    await fs.writeFile(path.join(directory,'mcp-source.zip'),bytes)
    const fromTool = await completed(await tool({operation:'resource_pack_import',path:'mcp-source.zip'},writableToken))
    assert.equal(fromTool.status,'completed',fromTool.error)
    assert.equal(fromTool.result.packFormat,32)

    let lines,seq=0
    const connectMcp=configFile=>{
      reader?.close();client?.stdin.end();client?.kill()
      client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
      reader=createInterface({input:client.stdout})
      lines=reader[Symbol.asyncIterator]()
    }
    connectMcp(readable.configFile)
    const mcp=async(method,params)=>{
      const id=++seq
      client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
      const line=await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error('MCP response timeout')})])
      assert.equal(line.done,false)
      const result=JSON.parse(line.value)
      assert.equal(result.id,id)
      assert.ok(!result.error,JSON.stringify(result.error))
      return result.result
    }
    await mcp('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'resource-pack-acceptance',version:'1'}})
    assert.ok((await mcp('tools/list',{})).tools.some(value=>value.name==='modmind_mobile_project'&&value.inputSchema.properties.operation.enum.includes('resource_pack_validate')))
    const result=await mcp('tools/call',{name:'modmind_mobile_project',arguments:{operation:'resource_pack_entries',packId:fromTool.result.id}})
    assert.ok(!result.isError,JSON.stringify(result))
    assert.ok(JSON.parse(result.content[0].text).entries.some(entry=>entry.path===imagePath))
    console.log('PASS shipped MCP discovers resource operations, enforces scope and permissions, imports a scoped ZIP and reads actual files')

    const packId=fromTool.result.id
    const edit=(operation,input={},credential=writableToken,status)=>tool({operation:'resource_pack_'+operation,packId,...input},credential,status)
    const editRoot=path.join(directory,fromTool.result.path)
    const originalModel=await edit('read',{path:modelPath})
    await edit('save',{path:modelPath,baseline:'0'.repeat(64),content:'{}'},writableToken,400)
    assert.deepEqual(await fs.readFile(path.join(editRoot,modelPath)),model)
    await edit('save',{path:modelPath,baseline:originalModel.baseline,content:JSON.stringify({textures:{all:'demo:block/widget'},unrelated:'demo:block/widget'})})
    const textHistory=(await edit('history')).entries[0]
    assert.equal(textHistory.operation,'save')
    await edit('undo',{historyId:textHistory.id,confirmed:true})
    assert.deepEqual(await fs.readFile(path.join(editRoot,modelPath)),model)

    const stageAsset = (bytes,name) => request('project-asset?'+new URLSearchParams({resourceAsset:packId,projectId:project.id,directory:'assets/demo/textures/block',name}),bytes,token,200,'application/octet-stream')
    const cancelledAsset=await stageAsset(image,'cancelled.png')
    await finish(cancelledAsset.ticket,image.length-1,400)
    const asset=await stageAsset(image,'candidate.png')
    const assetResult=await finish(asset.ticket,image.length)
    assert.equal(assetResult.path,'assets/demo/textures/block/candidate.png')
    const duplicateAsset=await stageAsset(image,'candidate.png')
    await finish(duplicateAsset.ticket,image.length,400)
    const corruptAsset=await stageAsset(Buffer.from('invalid PNG'),'bad.png')
    await finish(corruptAsset.ticket,11,400)
    assert.deepEqual(await fs.readFile(path.join(editRoot,assetResult.path)),image)
    assert.equal(await fs.stat(path.join(editRoot,'assets/demo/textures/block/cancelled.png')).catch(()=>null),null)
    assert.equal(await fs.stat(path.join(editRoot,'assets/demo/textures/block/bad.png')).catch(()=>null),null)
    const newest=(await edit('history')).entries[0]
    assert.equal(newest.operation,'asset')
    await edit('undo',{historyId:newest.id,confirmed:true})
    assert.equal(await fs.stat(path.join(editRoot,assetResult.path)).catch(()=>null),null)
    console.log('PASS resource text revision, native asset staging, invalid images, duplicates, cancellation and undo preserve actual bytes')

    await edit('save',{path:imagePath+'.mcmeta',baseline:null,content:'{"animation":{}}'})
    const animation=await fs.readFile(path.join(editRoot,imagePath+'.mcmeta'))
    const renamed='assets/demo/textures/block/renamed.png'
    const imageDocument=await edit('read',{path:imagePath})
    assert.equal(imageDocument.baseline,createHash('sha256').update(image).digest('hex'))
    const move = (to,baseline=imageDocument.baseline) => edit('move',{path:imagePath,to,baseline,confirmed:true}).then(completed)
    await edit('move',{path:imagePath,to:renamed,baseline:imageDocument.baseline},writableToken,400)
    assert.equal((await move(renamed,'0'.repeat(64))).status,'failed')
    const moved=await move(renamed)
    assert.equal(moved.status,'completed',moved.error)
    assert.equal(moved.result.references,1)
    assert.equal(JSON.parse(await fs.readFile(path.join(editRoot,modelPath))).textures.all,'demo:block/renamed')
    assert.deepEqual(await fs.readFile(path.join(editRoot,renamed)),image)
    assert.deepEqual(await fs.readFile(path.join(editRoot,renamed+'.mcmeta')),animation)
    const restoreId=(await edit('history')).entries[0].id
    assert.equal(restoreId,moved.result.historyId)
    await edit('undo',{historyId:restoreId,confirmed:true})
    assert.deepEqual(await fs.readFile(path.join(editRoot,modelPath)),model)
    assert.deepEqual(await fs.readFile(path.join(editRoot,imagePath)),image)
    assert.equal(await fs.stat(path.join(editRoot,renamed)).catch(()=>null),null)
    const interrupted=await move(renamed)
    assert.equal(interrupted.status,'completed',interrupted.error)
    const journal=path.join(directory,'.modmind/resource-pack-edits',interrupted.result.historyId)
    await fs.rename(journal,journal+'.pending')
    await projectCall('resource_packs',{})
    assert.deepEqual(await fs.readFile(path.join(editRoot,modelPath)),model)
    assert.deepEqual(await fs.readFile(path.join(editRoot,imagePath+'.mcmeta')),animation)
    assert.equal(await fs.stat(path.join(editRoot,renamed)).catch(()=>null),null)
    console.log('PASS rename updates exact model texture references and animation sidecar, while undo and interrupted-journal recovery restore all original bytes')

    await edit('remove',{path:imagePath,baseline:imageDocument.baseline,confirmed:true},readonlyToken,403)
    await edit('remove',{path:imagePath,baseline:imageDocument.baseline,confirmed:true})
    assert.equal(await fs.stat(path.join(editRoot,imagePath)).catch(()=>null),null)
    const removal=(await edit('history')).entries[0]
    assert.equal(removal.operation,'remove')
    await edit('undo',{historyId:removal.id,confirmed:true})
    assert.deepEqual(await fs.readFile(path.join(editRoot,imagePath)),image)
    console.log('PASS confirmed deletion and recovery retain the original asset and enforce read-only scope')

    const fixturePath='assets/demo/textures/block/processing-fixture.png'
    const pixelPath='assets/demo/textures/block/processing-pixel.png'
    const transparentPath='assets/demo/textures/block/processing-transparent.png'
    const fixture=await stageAsset(resourceImageFixture,'processing-fixture.png')
    await finish(fixture.ticket,resourceImageFixture.length)
    await edit('image_process',{path:fixturePath,method:'perfect_pixel'},readonlyToken,403)
    await edit('image_process',{path:fixturePath,method:'perfect_pixel',options:{gridSize:[2,0]}},writableToken,400)
    const mcpProject=async(operation,input)=>{
      const result=await mcp('tools/call',{name:'modmind_mobile_project',arguments:{operation:'resource_pack_'+operation,packId,...input}})
      assert.ok(!result.isError,JSON.stringify(result))
      return JSON.parse(result.content[0].text)
    }
    connectMcp(writable.configFile)
    await mcp('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'resource-image-acceptance',version:'1'}})
    const discovered=(await mcp('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    assert.ok(discovered.inputSchema.properties.operation.enum.includes('resource_pack_image_process'))
    const pixel=await completed(await mcpProject('image_process',{path:fixturePath,method:'perfect_pixel',options:{gridSize:[2,2],sampleMethod:'center',fixSquare:false}}))
    assert.equal(pixel.status,'completed',pixel.error)
    const {previewId,output:pixelInfo}=pixel.result
    assert.deepEqual(pixel.result.input,{width:8,height:8})
    assert.deepEqual(pixel.result.gridSize,[2,2])
    assert.deepEqual([pixelInfo.width,pixelInfo.height,pixelInfo.transparentPixels],[2,2,1])
    const previewBytes=async id=>Buffer.from((await projectCall('resource_pack_image_preview',{packId,previewId:id})).dataUrl.split(',')[1],'base64')
    const before=await previewBytes(previewId)
    assert.deepEqual(PNG.sync.read(before).data,Buffer.from(pixelFixtureColors.flat()))
    assert.equal(createHash('sha256').update(before).digest('hex'),pixelInfo.sha256)
    await edit('image_preview',{previewId},writableToken,403)
    await rpc('project',{operation:'resource_pack_image_preview',projectId:other.id,packId,previewId},token,400)
    await edit('image_apply',{previewId,to:fixturePath},writableToken,400)
    const saved=await mcpProject('image_apply',{previewId,to:pixelPath})
    assert.equal(saved.sha256,pixelInfo.sha256)
    assert.deepEqual(await fs.readFile(path.join(editRoot,pixelPath)),before)
    await edit('image_apply',{previewId,to:transparentPath},writableToken,400)
    assert.equal((await edit('read',{path:pixelPath})).baseline,saved.sha256)
    console.log('PASS stdio MCP discovers, processes and applies shared PerfectPixel; exact RGBA and SHA-256 match the saved PNG')

    const solid=await completed(await edit('image_process',{path:fixturePath,method:'solid_background'}))
    assert.equal(solid.status,'completed',solid.error)
    assert.deepEqual(solid.result.background,{changedPixels:32,color:[30,200,40]})
    assert.deepEqual([solid.result.output.width,solid.result.output.height,solid.result.output.transparentPixels],[8,8,48])
    const solidBytes=await previewBytes(solid.result.previewId)
    assert.deepEqual(PNG.sync.read(solidBytes).data,solidFixturePixels)
    const fixtureFile=path.join(editRoot,fixturePath)
    await fs.writeFile(fixtureFile,image)
    await edit('image_apply',{previewId:solid.result.previewId,to:transparentPath},writableToken,400)
    await fs.writeFile(fixtureFile,resourceImageFixture)
    const removedBg=await edit('image_apply',{previewId:solid.result.previewId,to:transparentPath})
    assert.deepEqual(await fs.readFile(path.join(editRoot,transparentPath)),solidBytes)
    assert.deepEqual(await fs.readFile(fixtureFile),resourceImageFixture)
    await edit('undo',{historyId:removedBg.historyId,confirmed:true})
    await assert.rejects(fs.stat(path.join(editRoot,transparentPath)),{code:'ENOENT'})
    const invalidPng=Buffer.from(resourceImageFixture)
    invalidPng.writeUInt32BE(2049,16)
    await fs.writeFile(fixtureFile,invalidPng)
    assert.match((await completed(await edit('image_process',{path:fixturePath,method:'perfect_pixel'}))).error,/总像素/)
    invalidPng.writeUInt32BE(8,16)
    invalidPng[28]=1
    await fs.writeFile(fixtureFile,invalidPng)
    assert.match((await completed(await edit('image_process',{path:fixturePath,method:'perfect_pixel'}))).error,/非交错/)
    invalidPng[28]=0
    invalidPng[29]^=0xff
    await fs.writeFile(fixtureFile,invalidPng)
    assert.match((await completed(await edit('image_process',{path:fixturePath,method:'perfect_pixel'}))).error,/损坏/)
    console.log('PASS solid color removal preserves foreground and existing alpha, persists preview bytes, rejects changed source, and verifies PNG limits and undo')

    const previewAsset=await stageAsset(modelPreviewTexture,'preview-pixel.png')
    await finish(previewAsset.ticket,modelPreviewTexture.length)
    for(const [path,document] of Object.entries(modelPreviewDocuments))await edit('save',{path,baseline:null,content:JSON.stringify(document)})
    connectMcp(readable.configFile)
    await mcp('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'resource-preview-acceptance',version:'1'}})
    const previewTool=(await mcp('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    assert.ok(previewTool.inputSchema.properties.operation.enum.includes('resource_pack_model_preview'))
    const thumbnailReply=await mcp('tools/call',{name:'modmind_mobile_project',arguments:{operation:'resource_pack_thumbnail',packId,path:modelPreviewPaths.texture}})
    assert.ok(!thumbnailReply.isError,JSON.stringify(thumbnailReply))
    const thumbnail=JSON.parse(thumbnailReply.content[0].text)
    const png=PNG.sync.read(Buffer.from(thumbnailReply.content.find(item=>item.type==='image').data,'base64'))
    assert.deepEqual([png.width,png.height,thumbnail.sourceWidth,thumbnail.sourceHeight],[32,16,64,32])
    assert.deepEqual([...png.data.subarray(0,4),...png.data.subarray(31*4,32*4)],[241,63,28,255,24,113,230,255])
    const preview=await mcpProject('model_preview',{path:modelPreviewPaths.child})
    assert.deepEqual(preview.references,[modelPreviewPaths.parent,modelPreviewPaths.texture])
    assert.equal(preview.elements,1)
    assert.equal(preview.textures[0].sha256,thumbnail.sha256)
    assert.deepEqual(preview.warnings,[])
    const model3D=await projectCall('resource_pack_model_preview',{packId,path:modelPreviewPaths.child})
    const embedded=PNG.sync.read(Buffer.from(model3D.model.minecraft.textures['#alias'].split(',')[1],'base64'))
    assert.deepEqual(embedded.data,PNG.sync.read(modelPreviewTexture).data)
    assert.equal((await mcpProject('model_preview',{path:modelPreviewPaths.generated})).layers,1)
    await edit('model_preview',{path:modelPreviewPaths.cycle},readonlyToken,400)
    await edit('thumbnail',{path:'../private.png'},readonlyToken,400)
    await tool({operation:'resource_pack_model_preview',projectId:other.id,packId,path:modelPreviewPaths.child},readonlyToken,403)
    const installed='preview-fixture.zip'
    const overlayChild='overlay/'+modelPreviewPaths.child,overlayTexture='overlay/'+modelPreviewPaths.texture
    const installedBytes=await zip({
      'pack.mcmeta':meta,...Object.fromEntries(Object.entries(modelPreviewDocuments).map(([path,value])=>[path,Buffer.from(JSON.stringify(value))])),
      [modelPreviewPaths.texture]:modelPreviewTexture,
      [overlayChild]:Buffer.from(JSON.stringify(modelPreviewDocuments[modelPreviewPaths.child])),
      [overlayTexture]:resourceImageFixture
    })
    await fs.writeFile(path.join(directory,'overrides/resourcepacks',installed),installedBytes)
    const overlay=await projectCall('resource_pack_model_preview',{packId:'installed:'+installed,path:overlayChild})
    assert.deepEqual(overlay.references,[modelPreviewPaths.parent,overlayTexture])
    assert.equal(overlay.textures[0].width,8)
    console.log('PASS read-only MCP resolves local model parents and texture aliases, verifies real PNG pixels and hashes, and rejects cycles and cross-project access')
    if(process.argv.includes('--browser'))await browserVerification({root,project:other,rpc,request})
  } finally {
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }
} finally {
  if(path.dirname(root)!==tempRoot||!path.basename(root).startsWith('modmind-resource-pack-'))throw Error('Unsafe test cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
