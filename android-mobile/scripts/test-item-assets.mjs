// Isolated shipped MCP and optional 320 px WebView-equivalent item asset workflow.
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
import {PNG} from 'pngjs'
import {assetRoot,png,sourcePath,verifyItemAssetsUi} from './item-assets-fixture.mjs'

const repo=path.resolve(import.meta.dirname,'../..'),temp=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(temp,'modmind-item-assets-')),token='d'.repeat(64)
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))

async function browserVerification(project,rpc){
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
    let picks=0
    await page.exposeFunction('__androidFixture',(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      if(method==='pickAsset')return ++picks===1?{}:{path:sourcePath}
      throw Error('Unsupported native fixture method '+method)
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))}}
    },project.id)
    const output=path.join(repo,'android-mobile/test-results/item-assets-browser')
    await fs.mkdir(output,{recursive:true})
    await page.goto(`http://127.0.0.1:${web.address().port}`)
    await verifyItemAssetsUi(page,{
      read:itemId=>rpc('project',{operation:'item_assets',projectId:project.id,itemId}),output,
      selectAsset:async(trigger,field)=>{
        await trigger.click()
        await trigger.waitFor()
        assert.equal(await field.inputValue(),'drafts/missing.png')
        await trigger.click()
        await page.waitForFunction(()=>document.querySelector('input[placeholder="assets/item.png"]')?.value==='drafts/coin.png')
      }
    })
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind keeps the item draft after a missing PNG and cancelled picker or exit, then saves and reopens real bilingual resources and thumbnail')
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
  for(const file of ['gradlew','gradle-wrapper.jar'])await fs.copyFile(path.join(repo,'vendor/gradle-wrapper',file),path.join(root,file))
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
    const project=await rpc('create',{name:'Item asset verification',namespace:'item_assets',kind:'mod'})
    const other=await rpc('create',{name:'Other mod',namespace:'other_assets',kind:'mod'})
    const folder=(await workspace.project(project.id)).path,otherFolder=(await workspace.project(other.id)).path
    const seed=async(base,file,content)=>{const target=path.join(base,file);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,content)}
    for(const base of [folder,otherFolder])await seed(base,sourcePath,png)
    const asset=assetRoot(project)
    const zh=asset+'/lang/zh_cn.json',en=asset+'/lang/en_us.json'
    await seed(folder,zh,JSON.stringify({'existing.key':'保留','item.item_assets.occupied':'已有名称'}))
    await seed(folder,en,JSON.stringify({'existing.key':'Keep'}))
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
      await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'item-assets-verification',version:'1'}})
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
    for(const operation of ['item_assets','item_asset_save'])assert.ok(discovered.inputSchema.properties.operation.enum.includes(operation))
    const initial=await tool('item_assets')
    const item={itemId:'copper_coin',itemRevision:initial.revision,chineseName:'铜币',englishName:'Copper Coin',mode:'create',sourcePath}
    await tool('item_asset_save',{...item,projectId:other.id},/PROJECT_SCOPE/)
    await tool('item_asset_save',{...item,sourcePath:'../coin.png'},/Unsafe scoped path/)
    await tool('item_asset_save',{...item,sourcePath:'drafts/missing.png'},/drafts\/missing\.png.*缺少贴图/)
    await tool('item_asset_save',{...item,itemId:'occupied'},/zh_cn\.json.*已存在/)
    assert.equal((await tool('item_assets')).revision,initial.revision)
    const created=await tool('item_asset_save',item)
    const {evidence}=created
    assert.deepEqual(evidence.names,{zh_cn:{path:zh,value:'铜币'},en_us:{path:en,value:'Copper Coin'}})
    assert.equal(evidence.model.path,asset+'/models/item/copper_coin.json')
    assert.equal(evidence.texture.sha256,sha(png))
    const tracked=[zh,en,evidence.model.path,evidence.texture.path,'src/main/resources/fabric.mod.json','src/main/java/dev/modmind/item_assets/generated/ModMindItems.java','.modmind/item-editor.json']
    const readFiles=()=>Promise.all(tracked.map(file=>fs.readFile(path.join(folder,file))))
    const original=await readFiles()
    assert.deepEqual(original[3],png)
    assert.equal(JSON.parse(original[0])['existing.key'],'保留')
    assert.equal(JSON.parse(original[1])['existing.key'],'Keep')
    assert.equal(JSON.parse(original[2]).textures.layer0,evidence.model.texture)
    assert.ok(JSON.parse(original[4]).entrypoints.main.includes('dev.modmind.item_assets.generated.ModMindItems'))
    assert.match(original[5].toString(),/register\("copper_coin",/)
    await tool('item_asset_save',{...item,itemRevision:created.revision},/铜币|copper_coin.*已存在/)
    await tool('item_asset_save',{...item,mode:'update'},/物品列表已更新/)
    const missing=path.join(folder,evidence.texture.path)
    await fs.rm(missing)
    const damaged=(await tool('item_assets',{itemId:item.itemId})).evidence
    assert.equal(damaged.diagnostics[0].path,evidence.texture.path)
    await tool('item_asset_save',{...item,mode:'update',itemRevision:created.revision,chineseName:'试图改名',englishName:'Should roll back',sourcePath:undefined},/缺少贴图文件/)
    await fs.writeFile(missing,png)
    assert.deepEqual(await readFiles(),original)
    assert.equal((await tool('item_assets')).revision,created.revision)
    const icon=await tool('item_reference',{itemId:evidence.id},undefined,'modmind_mobile_query')
    assert.equal(icon.displayName,'铜币')
    assert.equal(icon.icon.sha256,sha(png))
    assert.equal(PNG.sync.read(Buffer.from(icon.image.data,'base64')).data[0],227)
    const updated=await tool('item_asset_save',{...item,mode:'update',itemRevision:created.revision,chineseName:'旧铜币',englishName:'Old Copper Coin',sourcePath:undefined})
    assert.equal(updated.evidence.names.en_us.value,'Old Copper Coin')
    assert.equal(updated.evidence.texture.sha256,evidence.texture.sha256)
    await connect(true)
    assert.equal((await tool('item_assets',{itemId:item.itemId})).evidence.names.zh_cn.value,'旧铜币')
    await tool('item_asset_save',{...item,itemRevision:updated.revision},/READ_ONLY/)
    console.log('PASS shipped MCP writes, reads and updates actual bilingual names, model/texture, registration and PNG SHA; duplicate, missing, scope, revision and readonly boundaries verified')
    if(process.argv.includes('--browser'))await browserVerification(other,rpc)
  }finally{
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections();await close(server);await closeRuntime()
  }
}finally{
  if(path.dirname(root)!==temp||!path.basename(root).startsWith('modmind-item-assets-'))throw Error('Unsafe fixture cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
