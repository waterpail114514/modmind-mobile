// Shipped MCP and optional 320px verification of actual project options.txt.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import {originalOptions,verifyKeybindUi} from './keybind-ui-fixture.mjs'


const repo=path.resolve(import.meta.dirname,'../..'),temp=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(temp,'modmind-keybind-')),token='d'.repeat(64)
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))



async function browserVerification(project,rpc,readOptions){
  const {build:buildWeb}=await import('vite'),{default:react}=await import('@vitejs/plugin-react'),{chromium}=await import('playwright')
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
    page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,deviceScaleFactor:1,reducedMotion:'reduce'})
    page.setDefaultTimeout(12_000)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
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
    const output=path.join(repo,'android-mobile/test-results/keybinds-browser')
    await fs.mkdir(output,{recursive:true})
    await verifyKeybindUi(page,{readOptions,output})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind locates a conflict, cancels with draft intact, saves and reopens the actual modified binding')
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

    const project=await rpc('create',{name:'Keybind verification',namespace:'keybind_fixture',kind:'modpack'})
    const other=await rpc('create',{name:'Keybind UI',namespace:'keybind_ui',kind:'modpack'})
    const instance=await rpc('create',{name:'Keybind instance',namespace:'keybind_instance',kind:'modpack'})
    const options=async item=>path.join((await workspace.project(item.id)).path,'overrides','options.txt')
    const projectOptions=await options(project),browserOptions=await options(other)
    for(const target of [projectOptions,browserOptions]){
      await fs.mkdir(path.dirname(target),{recursive:true})
      await fs.writeFile(target,originalOptions)
    }
    const call=async(method,params)=>{
      const id=++seq
      client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
      const line=await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error('MCP response timeout')})])
      assert.equal(line.done,false)
      const value=JSON.parse(line.value)
      assert.equal(value.id,id)
      assert.ok(!value.error,JSON.stringify(value.error))
      return value.result
    }
    const connect=async readOnly=>{
      const {configFile}=await rpc('session',{projectId:project.id,readOnly})
      reader?.close();client?.stdin.end();client?.kill()
      client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
      reader=createInterface({input:client.stdout})
      lines=reader[Symbol.asyncIterator]()
      await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'keybind-verification',version:'1'}})
    }
    const tool=async(operation,input={},reject,name='modmind_mobile_project')=>{
      const result=await call('tools/call',{name,arguments:{operation,...input}})
      const body=result.content[0].text
      if(reject){assert.ok(result.isError,body);assert.match(body,reject);return}
      assert.ok(!result.isError,body)
      return {...JSON.parse(body),image:result.content.find(value=>value.type==='image')}
    }

    await connect(false)
    const discovered=(await call('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    assert.ok(discovered.inputSchema.properties.operation.enum.includes('keybinds'))
    assert.ok(discovered.inputSchema.properties.operation.enum.includes('keybind_apply'))
    const initial=await tool('keybinds')
    assert.equal(initial.path,'overrides/options.txt')
    assert.equal(initial.version,'1.21.1')
    assert.deepEqual(initial.conflicts,[])
    assert.deepEqual(initial.unsupported,[{action:'key_forge.action',line:4}])
    const update={version:initial.version,revision:initial.revision,bindings:{'key_example.open':'key.keyboard.k'}}
    await tool('keybind_apply',{...update,projectId:other.id},/PROJECT_SCOPE/)
    await tool('keybind_apply',{...update,version:'1.20.1'},/版本.*不同/)
    await tool('keybind_apply',{...update,bindings:{'key_forge.action':'key.keyboard.k'}},/第 4 行.*原文件/)
    await tool('keybind_apply',{...update,bindings:{'key_example.open':'key.keyboard.e'}},/键位冲突.*key_key.inventory.*key_example.open/)
    assert.equal(await fs.readFile(projectOptions,'utf8'),originalOptions)

    const denied=tool('keybind_apply',{...update,bindings:{'key_example.open':'key.keyboard.e'},allowConflicts:true},/未获允许/)
    let requested=false
    for(let attempt=0;attempt<20;attempt++){
      const approval=(await rpc('settings',{operation:'approvals'})).pending.find(item=>item.projectId===project.id&&item.title==='保存玩家预设')
      if(approval){
        requested=true
        assert.match(approval.detail,/允许保留冲突/)
        await rpc('settings',{operation:'decide',id:approval.id,allow:false})
        break
      }
      await wait(100)
    }
    assert.ok(requested)
    await denied
    assert.equal(await fs.readFile(projectOptions,'utf8'),originalOptions)

    const changed=await tool('keybind_apply',update)
    assert.deepEqual(changed.changed,['key_example.open'])
    assert.notEqual(changed.revision,initial.revision)
    const persisted=originalOptions.replace('key_example.open:key.keyboard.j','key_example.open:key.keyboard.k')
    assert.equal(await fs.readFile(projectOptions,'utf8'),persisted)
    await tool('keybind_apply',update,/options.txt 已变化/)
    const advance=key=>rpc('project',{operation:'keybind_apply',projectId:project.id,...update,revision:changed.revision,bindings:{'key_example.open':key}})
    const races=await Promise.allSettled([advance('key.keyboard.b'),advance('key.keyboard.c')])
    assert.equal(races.filter(value=>value.status==='fulfilled').length,1)
    assert.match(races.find(value=>value.status==='rejected').reason.message,/options.txt 已变化/)
    await connect(true)
    const latest=await tool('keybinds')
    assert.match(latest.bindings['key_example.open'],/^key\.keyboard\.[bc]$/)
    await tool('keybind_apply',{...update,revision:latest.revision},/READ_ONLY/)

    const instanceRoot=(await workspace.project(instance.id)).path
    const manifestFile=path.join(instanceRoot,'modmind.pack.json')
    const manifest=JSON.parse(await fs.readFile(manifestFile,'utf8'))
    manifest.source={format:'instance',layout:'instance',importedAt:new Date().toISOString()}
    await fs.writeFile(manifestFile,JSON.stringify(manifest))
    await fs.writeFile(path.join(instanceRoot,'options.txt'),originalOptions)
    const instanceState=await rpc('project',{operation:'keybinds',projectId:instance.id})
    assert.equal(instanceState.path,'options.txt')
    await rpc('project',{operation:'keybind_apply',projectId:instance.id,...update,revision:instanceState.revision})
    assert.equal(await fs.readFile(path.join(instanceRoot,'options.txt'),'utf8'),persisted)
    await assert.rejects(fs.readFile(await options(instance)),{code:'ENOENT'})
    console.log('PASS real MCP keys validate scope, permissions, version/revision, conflicts, concurrent saves and preserve unknown options byte-for-byte; both project layouts reread actual files')
    if(process.argv.includes('--browser'))await browserVerification(other,rpc,()=>fs.readFile(browserOptions,'utf8'))
  }finally{
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections();await close(server);await closeRuntime()
  }
}finally{
  if(path.dirname(root)!==temp||!path.basename(root).startsWith('modmind-keybind-'))throw Error('Unsafe fixture cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
