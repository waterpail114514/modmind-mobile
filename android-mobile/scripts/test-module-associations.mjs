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
import {ZipFile} from 'yazl'
import {fromBuffer} from 'yauzl'

const repo=path.resolve(import.meta.dirname,'../..')
const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-module-associations-'))
const token='c'.repeat(64)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const namespace='local_fixture',name='Local module fixture',key='module:'+namespace
const moduleEntry='server-overrides/mods/modmind-local-'+namespace+'.jar'
const ordinary='ordinary.jar'
async function jar(id){
  const file=new ZipFile()
  file.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id,version:'1.0',environment:'*',depends:{minecraft:'1.21.1'}})),'fabric.mod.json')
  file.addBuffer(Buffer.alloc(1024,42),'fixture-padding.bin',{compress:false})
  file.end()
  return buffer(file.outputStream)
}
async function archiveEntry(archive,name){
  const zip=await new Promise((resolve,reject)=>fromBuffer(archive,{lazyEntries:true,autoClose:false},(error,value)=>error?reject(error):resolve(value)))
  try{
    return await new Promise((resolve,reject)=>{
      zip.once('end',()=>resolve(null)).on('error',reject).on('entry',entry=>{
        if(entry.fileName!==name){zip.readEntry();return}
        zip.openReadStream(entry,(error,stream)=>error?reject(error):void buffer(stream).then(resolve,reject))
      })
      zip.readEntry()
    })
  }finally{zip.close()}
}

async function browserTest(project,rpc,bytes,outputFile){
  const {build:buildWeb,preview}=await import('vite')
  const {default:react}=await import('@vitejs/plugin-react')
  const {chromium}=await import('playwright')
  const config={root:path.join(repo,'android-mobile'),configFile:false,base:'./',logLevel:'error',
    build:{outDir:path.join(root,'web')},preview:{host:'127.0.0.1',port:0}}
  await buildWeb({...config,plugins:[react()],resolve:{alias:Object.fromEntries(
    ['react','react-dom','lucide-react'].map(name=>[name,path.join(repo,'node_modules',name)])
  )}})
  const web=await preview(config),browser=await chromium.launch({headless:true})
  const page=await browser.newPage({viewport:{width:320,height:740},deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce'})
  page.setDefaultTimeout(12_000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  try{
    await page.exposeFunction('__androidFixture',(method,input)=>method==='rpc'?rpc(input.action,input.input):{connected:true,bundled:true,version:'fixture'})
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){
        void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),
          error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))
      }}
    },project.id)
    const button=name=>page.getByRole('button',{name,exact:true})
    await page.goto('http://127.0.0.1:'+web.httpServer.address().port)
    await button('添加项目内容').click()
    await button('项目文件').click()
    await button('导出整合包').click()
    await button('预览移除 '+name).click()
    const preview=page.getByRole('region',{name:'模块移除预览'})
    await preview.getByText(new RegExp(moduleEntry)).waitFor()
    await preview.getByText(/保留源码 modules/).waitFor()
    await preview.getByText('同步 JAR',{exact:false}).last().click()
    await preview.getByText(hash(bytes),{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const folder=path.join(repo,'android-mobile/test-results/module-associations')
    await fs.mkdir(folder,{recursive:true})
    await page.screenshot({path:path.join(folder,'module-320.png')})
    await button('移除关联').click()
    await page.getByRole('alertdialog',{name:'移除模块关联？'}).waitFor()
    await button('取消').click()
    const current=()=>rpc('query',{operation:'modules',projectId:project.id})
    assert.equal((await current()).modules.length,1)
    await button('移除关联').click()
    await button('确认移除').click()
    await page.getByText('已移除模块关联',{exact:true}).waitFor()
    assert.equal((await current()).modules.length,0)
    assert.deepEqual(await fs.readFile(outputFile),bytes)
    await button('撤销上次移除 · '+name).click()
    await button('恢复关联').click()
    await button('确认恢复').click()
    await page.getByText('已恢复模块关联',{exact:true}).waitFor()
    assert.equal((await current()).modules[0].namespace,namespace)
    assert.equal((await current()).lastRemoval,undefined)
    assert.deepEqual(errors,[])
    console.log('PASS 320px impact and hash preview, cancel, module disassociation, retained JAR and undo')
  }catch(error){
    console.error(await page.locator('.context-sheet').innerText({timeout:1000}).catch(()=>''))
    throw error
  }finally{await browser.close();await web.close()}
}

let server,closeRuntime,client,reader
try{
  const entry=path.join(root,'mobile.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',target:'node22',
    external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  for(const name of ['gradlew','gradle-wrapper.jar'])await fs.copyFile(path.join(repo,'vendor/gradle-wrapper',name),path.join(root,name))
  const probe=net.createServer()
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const runtime=await (await import(pathToFileURL(entry).href)).startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  server=runtime.server
  closeRuntime=runtime.closeRuntime
  const base='http://127.0.0.1:'+port,headers={'x-modmind-token':token,'content-type':'application/json'}
  async function rpc(action,input){
    const response=await fetch(base+'/rpc',{method:'POST',headers,body:JSON.stringify({action,input})})
    const result=await response.json()
    if(!response.ok)throw Error([result.error?.code,result.error?.message].filter(Boolean).join(' '))
    return result
  }
  async function complete(job){
    for(let count=0;count<200;count++){
      const result=await rpc('job',{operation:'status',jobId:job.id})
      if(result.status==='completed')return result.result
      if(result.status!=='running')throw Error(result.error||result.phase)
      await wait(50)
    }
    throw Error('Module job timed out')
  }
  const artifact=async({id,sha256})=>{
    const response=await fetch(base+'/artifact/'+id,{headers})
    assert.equal(response.status,200)
    const bytes=Buffer.from(await response.arrayBuffer())
    assert.equal(hash(bytes),sha256)
    return bytes
  }
  const bytes=await jar(namespace),ordinaryBytes=await jar('ordinary')
  async function create(projectNamespace){
    const project=await rpc('create',{name:projectNamespace,namespace:projectNamespace,kind:'modpack'})
    await rpc('project',{projectId:project.id,operation:'module_create',namespace,name,side:'server'})
    const folder=(await runtime.workspace.project(project.id)).path
    const moduleRoot=path.join(folder,'modules',namespace)
    const output=path.join(moduleRoot,'.modmind/mobile-module-output')
    await fs.mkdir(output,{recursive:true})
    const outputFile=path.join(output,hash(bytes)+'.jar')
    await fs.writeFile(outputFile,bytes)
    await fs.writeFile(path.join(output,'current.json'),JSON.stringify({sha256:hash(bytes),size:bytes.length,environment:'*'}))
    const uploaded=await fetch(base+'/upload?'+new URLSearchParams({projectId:project.id,name:ordinary}),
      {method:'POST',headers:{...headers,'content-type':'application/octet-stream'},body:ordinaryBytes})
    assert.equal(uploaded.status,200,await uploaded.text())
    return {project,folder,moduleRoot,outputFile}
  }
  const {project,folder,moduleRoot,outputFile}=await create('module_association_test')
  const {project:other}=await create('module_association_other')
  const action=(operation,args={})=>rpc('project',{projectId:project.id,operation,...args})
  const file=path.join(folder,'modmind.pack.json')
  const manifest=JSON.parse(await fs.readFile(file,'utf8'))
  const source=await fs.readFile(path.join(moduleRoot,'build.gradle'))
  const oldRelease=await rpc('write',{operation:'export',projectId:project.id})
  const oldBytes=await artifact(oldRelease)
  assert.deepEqual(await archiveEntry(oldBytes,moduleEntry),bytes)
  const originalDeployment=await action('server_pack_deployment')
  assert.ok(originalDeployment.mods.some(value=>value.fileName.endsWith(namespace+'.jar')))
  const selection=path.join(root,'server-packs',project.id+'.json')
  for(const selected of ['mod:'+ordinary,key]){
    const change={operation:'remove',key:selected}
    const {revision}=await action('server_pack_preview',{change})
    await action('server_pack_apply',{change,revision})
  }
  const beforeSelection=JSON.parse(await fs.readFile(selection,'utf8'))
  const beforeDeployment=await action('server_pack_deployment')
  const beforeServer=await action('server_pack')
  assert.equal(beforeServer.lastChange.key,key)
  assert.deepEqual(beforeSelection.excluded,['mod:'+ordinary,key])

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
    await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'modmind-module-verification',version:'1'}})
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
    throw Error('Expected manual approval in managed mode')
  }
  const settings=await rpc('settings',{operation:'read'})
  await rpc('settings',{operation:'save',revision:settings.revision,patch:{approvalMode:'managed'}})
  await connect(false)
  const schema=(await request('tools/list',{})).tools.find(tool=>tool.name==='modmind_mobile_project').inputSchema
  for(const operation of ['module_remove_preview','module_remove','module_restore_preview','module_restore'])assert.ok(schema.properties.operation.enum.includes(operation))
  assert.match((await tool('module_remove_preview',{projectId:other.id,namespace})).content[0].text,/PROJECT_SCOPE/)
  const preview=value(await tool('module_remove_preview',{namespace}))
  assert.equal(preview.side,'server')
  assert.equal(preview.source.state,'present')
  assert.equal(preview.source.path,'modules/'+namespace)
  assert.equal(preview.artifact.entry,moduleEntry)
  assert.equal(preview.artifact.sha256,hash(bytes))
  assert.equal(preview.references.serverState,'excluded')
  assert.equal(preview.references.serverChoice.lastChange.sha256,hash(bytes))
  const remove={namespace,revision:preview.revision,confirmed:true}
  assert.ok((await tool('module_remove',{namespace,revision:preview.revision})).isError)
  assert.ok((await approved(false,'module_remove',remove)).isError)
  assert.deepEqual(JSON.parse(await fs.readFile(selection,'utf8')),beforeSelection)
  const changed=Buffer.from(bytes)
  changed[0]^=255
  await fs.writeFile(outputFile,changed)
  assert.equal((await action('module_remove_preview',{namespace})).artifact.state,'invalid')
  await assert.rejects(action('module_remove',remove).then(complete),/已变化/)
  await fs.writeFile(outputFile,bytes)
  await action('module_side',{namespace,side:'both'})
  await assert.rejects(action('module_remove',remove).then(complete),/已变化/)
  await action('module_side',{namespace,side:'server'})
  const oldChoice=await action('module_remove_preview',{namespace})
  for(const operation of ['add','remove']){
    const change={operation,key}
    const {revision}=await action('server_pack_preview',{change})
    await action('server_pack_apply',{change,revision})
    if(operation==='add')await assert.rejects(action('module_remove',{...remove,revision:oldChoice.revision}).then(complete),/已变化/)
  }
  const withExtension=JSON.parse(await fs.readFile(file,'utf8'))
  withExtension.modules[0].originHint={label:'fixture import',details:['keep',null]}
  await fs.writeFile(file,JSON.stringify({...withExtension,fixtureOwnerFlag:{retain:true}}))
  const reviewed=await action('module_remove_preview',{namespace})
  const applied=await complete(value(await approved(true,'module_remove',{...remove,revision:reviewed.revision})))
  assert.equal(applied.removed,true)
  const modules=()=>rpc('query',{operation:'modules',projectId:project.id})
  assert.deepEqual((await modules()).modules,[])
  assert.equal((await modules()).lastRemoval.namespace,namespace)
  const afterSelection=JSON.parse(await fs.readFile(selection,'utf8'))
  assert.deepEqual(afterSelection.excluded,['mod:'+ordinary])
  assert.equal(afterSelection.lastChange,undefined)
  const afterDeployment=await action('server_pack_deployment')
  assert.notEqual(afterDeployment.revision,beforeDeployment.revision)
  assert.ok(!(await action('server_pack')).available.some(row=>row.key===key))
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).mods,manifest.mods)
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).fixtureOwnerFlag,{retain:true})
  assert.deepEqual(await fs.readFile(path.join(folder,'mods',ordinary)),ordinaryBytes)
  assert.deepEqual(await fs.readFile(path.join(moduleRoot,'build.gradle')),source)
  assert.deepEqual(await fs.readFile(outputFile),bytes)
  assert.deepEqual(await artifact(oldRelease),oldBytes)
  const latest=await artifact(await rpc('write',{operation:'export',projectId:project.id}))
  assert.equal(await archiveEntry(latest,moduleEntry),null)
  assert.deepEqual(await archiveEntry(latest,'overrides/mods/'+ordinary),ordinaryBytes)
  const recovery=path.join(folder,'.modmind/mobile-module-removal.json')
  const saved=await fs.readFile(recovery)
  const malformed=JSON.parse(saved)
  malformed.rawModule.path='invalid-path'
  await fs.writeFile(recovery,JSON.stringify(malformed))
  const broken=await action('module_restore_preview')
  await assert.rejects(action('module_restore',{namespace,revision:broken.revision,confirmed:true}).then(complete),/包含无效的自制 Mod/)
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).modules,[])
  assert.deepEqual(JSON.parse(await fs.readFile(selection,'utf8')),afterSelection)
  await fs.writeFile(recovery,saved)
  const undo=value(await tool('module_restore_preview'))
  const restore={namespace,revision:undo.revision,confirmed:true}
  assert.equal(undo.artifact.sha256,hash(bytes))
  assert.equal((await complete(value(await approved(true,'module_restore',restore)))).restored,true)
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).modules,withExtension.modules)
  assert.deepEqual(JSON.parse(await fs.readFile(selection,'utf8')).excluded,beforeSelection.excluded)
  assert.equal((await action('server_pack')).lastChange.key,key)
  assert.equal((await modules()).lastRemoval,undefined)
  const restoredRelease=await artifact(await rpc('write',{operation:'export',projectId:project.id}))
  assert.deepEqual(await archiveEntry(restoredRelease,moduleEntry),bytes)
  await connect(true)
  assert.equal(value(await tool('module_remove_preview',{namespace})).artifact.sha256,hash(bytes))
  assert.match((await tool('module_remove',remove)).content[0].text,/READ_ONLY/)
  assert.match((await tool('module_restore',restore)).content[0].text,/READ_ONLY/)
  console.log('PASS real MCP approval in managed mode, scope/confirmation/stale rejection, manifest and server selection cleanup, unchanged source/ordinary mod/old MRPACK, verified new MRPACK and undo')
  if(process.argv.includes('--browser')){
    const fixture=await create('module_association_browser')
    await browserTest(fixture.project,rpc,bytes,fixture.outputFile)
  }
}finally{
  reader?.close();client?.stdin.end();client?.kill()
  await closeRuntime?.()
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  await fs.rm(root,{recursive:true,force:true})
}
