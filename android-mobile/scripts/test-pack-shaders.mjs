import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {buffer} from 'node:stream/consumers'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {fromBuffer} from 'yauzl'
import {ZipFile} from 'yazl'

const repo=path.resolve(import.meta.dirname,'../..')
const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-shaders-'))
const token='b'.repeat(64)
const hash=(data,algorithm='sha256')=>createHash(algorithm).update(data).digest('hex')
const program='#version 150\nvoid main(){gl_Position=vec4(0.0);}\n'
const vertex='Example release/shaders/basic.vsh'
const fragment='Example release/shaders/basic.fsh'
const fixtureEntries={[vertex]:program,[fragment]:'#version 150\nvoid main(){}\n','Example release/shaders/shaders.properties':'oldLighting=false\n','README.txt':'Fixture archive'}
async function zip(entries){
  const archive=new ZipFile()
  for(const [name,data] of Object.entries(entries))archive.addBuffer(Buffer.from(data),name,{compress:false,mtime:new Date('2000-01-01T00:00:00Z')})
  archive.end()
  return buffer(archive.outputStream)
}
async function unzip(bytes){
  const archive=await new Promise((resolve,reject)=>fromBuffer(bytes,{lazyEntries:true,autoClose:false},(error,value)=>error?reject(error):resolve(value)))
  const entries=new Map()
  try{
    await new Promise((resolve,reject)=>{
      archive.on('error',reject).once('end',resolve).on('entry',entry=>{
        archive.openReadStream(entry,(error,stream)=>{
          if(error){reject(error);return}
          void buffer(stream).then(bytes=>{entries.set(entry.fileName,bytes);archive.readEntry()},reject)
        })
      })
      archive.readEntry()
    })
    return entries
  }finally{archive.close()}
}

async function browserTest(project,rpc,stage,artifact){
  const {build:buildWeb,preview}=await import('vite')
  const {default:react}=await import('@vitejs/plugin-react')
  const {chromium}=await import('playwright')
  const webRoot=path.join(root,'web')
  const appRoot=path.join(repo,'android-mobile')
  const config={root:appRoot,configFile:false,base:'./',logLevel:'error',build:{outDir:webRoot},preview:{host:'127.0.0.1',port:0}}
  await buildWeb({...config,plugins:[react()],resolve:{alias:Object.fromEntries(
    ['react','react-dom','lucide-react'].map(name=>[name,path.join(repo,'node_modules',name)])
  )}})
  const web=await preview(config)
  const browser=await chromium.launch({headless:true})
  const page=await browser.newPage({viewport:{width:320,height:740},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(12_000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  const fixture=await zip(fixtureEntries)
  let picked=0,saved
  try{
    await page.exposeFunction('__androidFixture',async(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      if(method==='pickShaderPack'){
        picked++
        return stage(project.id,picked===1?'not-shader.zip':'界面光影.zip',picked===1?await zip({'README.txt':'not shaders'}):fixture)
      }
      if(method==='export'){
        saved=await artifact(input.artifactId)
        return {location:'下载/ModMind'}
      }
      throw Error('Unexpected bridge method '+method)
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
    const open=async()=>{
      await button('添加项目内容').click()
      await button('项目文件').click()
      await page.getByLabel('文件列表操作').click()
      await button('分类浏览').click()
      await page.getByLabel('内容分类',{exact:true}).selectOption('shaderpacks')
    }
    await page.goto('http://127.0.0.1:'+web.httpServer.address().port)
    await open()
    await button('导入光影 ZIP').click()
    await page.getByText(/没有包含光影阶段文件/).waitFor()
    await button('导入光影 ZIP').click()
    await page.getByText('系统文件 界面光影.zip',{exact:true}).waitFor()
    await page.getByText('归档条目与 SHA-256',{exact:true}).click()
    await page.getByText(vertex,{exact:true}).waitFor()
    await button('准备原 ZIP').click()
    await button('导出').click()
    await page.getByText('已导出到下载/ModMind',{exact:true}).waitFor()
    assert.deepEqual(saved,fixture)
    const selected='overrides/shaderpacks/界面光影.zip'
    const inspect=()=>rpc('project',{operation:'shaderpack_inspect',projectId:project.id,path:selected})
    const before=await inspect()
    const removal=page.getByRole('alertdialog',{name:'移除光影包？'})
    await button('移除光影包').click()
    await removal.getByRole('button',{name:'取消',exact:true}).click()
    assert.deepEqual(await inspect(),before)
    await button('移除光影包').click()
    await removal.getByRole('button',{name:'移到回收站',exact:true}).click()
    await page.getByText('已移到项目回收站',{exact:true}).waitFor()
    await assert.rejects(inspect,/ENOENT/)
    await button('恢复刚移除的光影包').click()
    await page.getByText('已恢复光影包',{exact:true}).waitFor()
    await page.getByText('系统文件 界面光影.zip',{exact:true}).waitFor()
    assert.deepEqual(await inspect(),before)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const folder=path.join(repo,'android-mobile/test-results/shaderpack-browser')
    await fs.mkdir(folder,{recursive:true})
    await page.screenshot({path:path.join(folder,'shaderpack-320.png')})
    await button('关闭项目文件').click()
    await button('灵感台').click()
    await open()
    assert.equal(await button('导入光影 ZIP').count(),0)
    await page.getByRole('button').filter({hasText:'界面光影.zip'}).click()
    await page.getByText('系统文件 界面光影.zip',{exact:true}).waitFor()
    assert.equal(await button('准备原 ZIP').count(),0)
    assert.equal(await button('移除光影包').count(),0)
    assert.deepEqual(errors,[])
    console.log('PASS 320px workspace import, original ZIP, cancelled and confirmed removal, recovered provenance, and read-only inspiration')
  }finally{await browser.close();await web.close()}
}

let server,closeRuntime,client,reader
try{
  const out=path.join(root,'backend.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:out,bundle:true,platform:'node',format:'esm',target:'node22',
    external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  for(const name of ['gradlew','gradle-wrapper.jar'])await fs.copyFile(path.join(repo,'vendor/gradle-wrapper',name),path.join(root,name))
  const probe=net.createServer()
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const {startMobileServer}=await import(pathToFileURL(out).href)
  const start=()=>startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  const runtime=await start()
  server=runtime.server
  closeRuntime=runtime.closeRuntime
  const base='http://127.0.0.1:'+port
  const headers={'x-modmind-token':token,'content-type':'application/json'}
  const send=async(route,options)=>{
    const response=await fetch(base+route,options)
    const result=await response.json()
    if(!response.ok)throw Error([result.error?.code,result.error?.message].filter(Boolean).join(' ')||JSON.stringify(result))
    return result
  }
  const rpc=(action,input)=>send('/rpc',{method:'POST',headers,body:JSON.stringify({action,input})})
  const stage=async(projectId,name,bytes)=>{
    const params=new URLSearchParams({projectId,name,shaderPack:'1'})
    const {ticket}=await send('/project-asset?'+params,{method:'POST',headers:{...headers,'content-type':'application/octet-stream'},body:bytes})
    return send('/project-asset?'+new URLSearchParams({ticket,bytes:String(bytes.length)}),{method:'POST',headers})
  }
  const getArtifact=async id=>{
    const response=await fetch(base+'/artifact/'+id,{headers})
    assert.equal(response.status,200)
    return Buffer.from(await response.arrayBuffer())
  }
  const complete=async(job)=>{
    for(let attempt=0;attempt<240;attempt++){
      const result=await rpc('job',{operation:'status',jobId:job.id})
      if(result.status==='completed')return result.result
      if(result.status!=='running')throw Error(result.error||result.phase)
      await wait(50)
    }
    throw Error('File job timed out')
  }
  const create=(name,namespace,kind='modpack')=>rpc('create',{name,namespace,kind})
  const project=await create('Shader pack fixture','shader_test')
  const other=await create('Shader separate project','shader_other')
  const mod=await create('Shader unsupported type','shader_mod','mod')
  const folder=(await runtime.workspace.project(project.id)).path
  const source='Local source.zip'
  const shaderPath='overrides/shaderpacks/'+source
  const fixture=await zip(fixtureEntries)
  await fs.writeFile(path.join(folder,source),fixture)
  await fs.writeFile(path.join(folder,'plain.zip'),await zip({'readme.txt':'not shaders'}))
  const traversal=await zip({'ZZ/shaders/basic.vsh':program})
  for(let index=traversal.indexOf('ZZ/');index!==-1;index=traversal.indexOf('ZZ/',index+3))Buffer.from('../').copy(traversal,index)
  await fs.writeFile(path.join(folder,'unsafe.zip'),traversal)
  const corrupt=Buffer.from(fixture)
  corrupt[corrupt.indexOf(program)]=0
  await fs.writeFile(path.join(folder,'corrupt.zip'),corrupt)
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
    await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'modmind-shaderpack-verification',version:'1'}})
  }
  const tool=(operation,args={})=>request('tools/call',{name:'modmind_mobile_project',arguments:{operation,...args}})
  const success=async(...args)=>{
    const response=await tool(...args),body=response.content[0].text
    assert.ok(!response.isError,body)
    return JSON.parse(body)
  }
  const denied=async(operation,args,pattern)=>{
    const response=await tool(operation,args)
    assert.ok(response.isError,response.content[0].text)
    assert.match(response.content[0].text,pattern)
  }
  const throughApproval=async(allow,operation,args)=>{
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
  const tools=(await request('tools/list',{})).tools
  const schema=tools.find(tool=>tool.name==='modmind_mobile_project').inputSchema
  for(const suffix of ['import','inspect','export','remove'])assert.ok(schema.properties.operation.enum.includes('shaderpack_'+suffix))
  await denied('shaderpack_inspect',{projectId:other.id,path:shaderPath},/PROJECT_SCOPE/)
  const invoke=async(operation,args)=>complete(await rpc('project',{operation,projectId:project.id,...args}))
  for(const [bad,reason] of [['plain.zip',/没有包含/],['unsafe.zip',/不安全/],['corrupt.zip',/校验失败/],['../Local source.zip',/位置/]]){
    await assert.rejects(invoke('shaderpack_import',{path:bad}),reason)
  }
  await assert.rejects(rpc('project',{operation:'shaderpack_inspect',projectId:mod.id,path:shaderPath}),/PROJECT_SCOPE/)
  const refusal=await throughApproval(false,'shaderpack_import',{path:source})
  assert.ok(refusal.isError)
  await assert.rejects(fs.stat(path.join(folder,shaderPath)),/ENOENT/)
  const accepted=await throughApproval(true,'shaderpack_import',{path:source})
  assert.ok(!accepted.isError,accepted.content[0].text)
  const imported=await complete(JSON.parse(accepted.content[0].text))
  assert.deepEqual(imported.source,{kind:'project',path:source})
  assert.equal(imported.sha256,hash(fixture))
  assert.deepEqual(imported.stagePaths,[vertex,fragment])
  assert.equal(imported.root,'Example release/shaders')
  assert.equal(imported.properties,true)
  assert.deepEqual(await fs.readFile(path.join(folder,source)),fixture)
  assert.deepEqual(await success('shaderpack_inspect',{path:shaderPath}),imported)
  const inventory=JSON.parse(await fs.readFile(path.join(folder,'modmind.pack-content.json'),'utf8'))
  assert.deepEqual(inventory.items.map(({path,scope,delivery,sha1,sha512})=>({path,scope,delivery,sha1,sha512})),[{
    path:'shaderpacks/'+source,scope:'client',delivery:'embedded',sha1:hash(fixture,'sha1'),sha512:hash(fixture,'sha512')
  }])
  assert.equal((await success('modpack_content',{kind:'shaderpacks'})).entries[0].scope,'client')
  await assert.rejects(stage(project.id,'local source.zip',fixture),/已有同名/)
  await assert.rejects(stage(project.id,'Invalid phone.zip',await zip({'readme.txt':'no shaders'})),/没有包含/)
  assert.deepEqual(await fs.readdir(path.join(root,'asset-import')),[])
  const nativeFixture=await zip({'shaders/basic.vsh':program})
  const phone=await stage(project.id,'系统光影.ZIP',nativeFixture)
  assert.deepEqual(phone.source,{kind:'device',path:'系统光影.ZIP'})
  assert.equal(phone.root,'shaders')
  await assert.rejects(fs.stat(path.join(folder,'系统光影.ZIP')),/ENOENT/)
  assert.deepEqual(await success('shaderpack_inspect',{path:phone.path}),phone)
  await assert.rejects(invoke('shaderpack_export',{path:shaderPath,sha256:'0'.repeat(64)}),/已变化/)
  const exported=await throughApproval(true,'shaderpack_export',{path:shaderPath,sha256:imported.sha256})
  assert.ok(!exported.isError,exported.content[0].text)
  const originalArtifact=await complete(JSON.parse(exported.content[0].text))
  assert.equal(originalArtifact.sha256,imported.sha256)
  assert.deepEqual(await getArtifact(originalArtifact.id),fixture)
  const portable=await invoke('shaderpack_export',{path:phone.path,sha256:phone.sha256})
  assert.match(portable.name,/^shaderpack-[a-f0-9]{12}\.zip$/)
  assert.deepEqual(await getArtifact(portable.id),nativeFixture)
  const pack=await rpc('write',{operation:'export',projectId:project.id})
  const shipped=await unzip(await getArtifact(pack.id))
  assert.deepEqual(shipped.get('client-overrides/shaderpacks/'+source),fixture)
  assert.deepEqual(shipped.get('client-overrides/shaderpacks/系统光影.ZIP'),nativeFixture)
  assert.ok(![...shipped.keys()].some(name=>name.includes('shaderpack-receipts')))

  const removal={path:shaderPath,sha256:imported.sha256,confirmed:true}
  const installed=path.join(folder,shaderPath),inventoryPath=path.join(folder,'modmind.pack-content.json')
  const beforeRemoval=await fs.readFile(inventoryPath,'utf8')
  const remote=JSON.parse(beforeRemoval)
  const originalItem=remote.items.find(item=>item.path==='shaderpacks/'+source)
  originalItem.delivery='remote';originalItem.sourceUrl='https://cdn.modrinth.com/fixture.zip'
  await fs.writeFile(inventoryPath,JSON.stringify(remote))
  await assert.rejects(invoke('shaderpack_remove',removal),/仅移除本地/)
  assert.deepEqual(await fs.readFile(installed),fixture)
  await fs.writeFile(inventoryPath,beforeRemoval)
  const approvalSettings=await rpc('settings',{operation:'read'})
  await rpc('settings',{operation:'save',revision:approvalSettings.revision,patch:{approvalMode:'managed'}})
  await denied('shaderpack_remove',{path:shaderPath,sha256:imported.sha256},/VALIDATION|required/)
  await denied('shaderpack_remove',{...removal,projectId:other.id},/PROJECT_SCOPE/)
  await assert.rejects(invoke('shaderpack_remove',{...removal,path:source}),/shaderpacks/)
  await assert.rejects(invoke('shaderpack_remove',{...removal,sha256:'0'.repeat(64)}),/已变化/)
  assert.ok((await throughApproval(false,'shaderpack_remove',removal)).isError)
  assert.deepEqual(await fs.readFile(installed),fixture)
  const removedCall=await throughApproval(true,'shaderpack_remove',removal)
  assert.ok(!removedCall.isError,removedCall.content[0].text)
  const removed=await complete(JSON.parse(removedCall.content[0].text))
  assert.equal(removed.sha256,hash(fixture))
  assert.equal(removed.recoverable,true)
  await assert.rejects(fs.stat(installed),/ENOENT/)
  assert.deepEqual(await fs.readFile(path.join(folder,source)),fixture)
  assert.ok(!(await success('modpack_content',{kind:'shaderpacks'})).entries.some(item=>item.path===shaderPath))
  const reduced=await unzip(await getArtifact((await rpc('write',{operation:'export',projectId:project.id})).id))
  assert.ok(!reduced.has('client-overrides/shaderpacks/'+source))
  assert.deepEqual(reduced.get('client-overrides/shaderpacks/系统光影.ZIP'),nativeFixture)
  assert.deepEqual(await getArtifact(originalArtifact.id),fixture)
  await assert.rejects(invoke('shaderpack_import',{path:source}),/回收站有同名/)
  const recovered=(await success('recycle')).entries.find(entry=>entry.id===removed.entry.id)
  assert.equal(recovered.path,shaderPath)
  // Recreate the persisted window after the ZIP move but before inventory commit.
  await fs.writeFile(inventoryPath,beforeRemoval)
  const journal=path.join(root,'recycle',removed.entry.id,'entry.json')
  await fs.writeFile(journal,JSON.stringify({...JSON.parse(await fs.readFile(journal,'utf8')),state:'prepared'}))
  await closeRuntime()
  server.closeAllConnections()
  await new Promise(resolve=>server.close(resolve))
  const restarted=await start()
  server=restarted.server
  closeRuntime=restarted.closeRuntime
  await connect(false)
  assert.equal((await success('recycle')).entries.find(entry=>entry.id===removed.entry.id).state,'stored')
  assert.ok(!JSON.parse(await fs.readFile(inventoryPath,'utf8')).items.some(item=>item.path==='shaderpacks/'+source))
  const replayedPack=await unzip(await getArtifact((await rpc('write',{operation:'export',projectId:project.id})).id))
  assert.ok(!replayedPack.has('client-overrides/shaderpacks/'+source))
  const restore={entryId:removed.entry.id,confirmed:true}
  await denied('restore_recycled',{...restore,projectId:other.id},/PROJECT_SCOPE/)
  await denied('restore_recycled',{...restore,to:'elsewhere.zip'},/恢复到原位置/)
  await fs.writeFile(installed,nativeFixture)
  await denied('restore_recycled',restore,/已有同名/)
  assert.deepEqual(await fs.readFile(installed),nativeFixture)
  await fs.unlink(installed)
  assert.equal((await success('restore_recycled',restore)).path,shaderPath)
  assert.deepEqual(await fs.readFile(installed),fixture)
  assert.deepEqual(await success('shaderpack_inspect',{path:shaderPath}),imported)
  const inventoryAfter=JSON.parse(await fs.readFile(inventoryPath,'utf8'))
  assert.deepEqual(inventoryAfter.items.find(item=>item.path==='shaderpacks/'+source),JSON.parse(beforeRemoval).items.find(item=>item.path==='shaderpacks/'+source))
  const restoredPack=await unzip(await getArtifact((await rpc('write',{operation:'export',projectId:project.id})).id))
  assert.deepEqual(restoredPack.get('client-overrides/shaderpacks/'+source),fixture)
  assert.ok(!(await success('recycle')).entries.some(entry=>entry.id===removed.entry.id))
  await connect(true)
  assert.deepEqual(await success('shaderpack_inspect',{path:shaderPath}),imported)
  await denied('shaderpack_import',{path:source},/READ_ONLY/)
  await denied('shaderpack_export',{path:shaderPath,sha256:imported.sha256},/READ_ONLY/)
  await denied('shaderpack_remove',removal,/READ_ONLY/)
  await denied('restore_recycled',restore,/READ_ONLY/)
  console.log('PASS real MCP discovery, explicit removal approval, stale/remote/scope rejection, restarted journal replay, recoverable ZIP bytes and provenance, and MRPACK export across removal/restore')
  if(process.argv.includes('--browser'))await browserTest(await create('Shader UI','shader_ui'),rpc,stage,getArtifact)
}finally{
  reader?.close();client?.stdin.end();client?.kill()
  await closeRuntime?.()
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  await fs.rm(root,{recursive:true,force:true})
}
