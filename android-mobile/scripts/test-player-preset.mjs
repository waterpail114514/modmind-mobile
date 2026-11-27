import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'

const repo=path.resolve(import.meta.dirname,'../..')
const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-player-preset-'))
const relative='overrides/options.txt',shaders='overrides/optionsshaders.txt'
const original=Buffer.from('\uFEFFrenderDistance: 12 \t\r\nversion:3955\r\nsimulationDistance:8\nguiScale:0\r\nfullscreen:false\r\nenableVsync:true\r\nmaxFps:120\r\nkey_key.jump:key.keyboard.space\r\nmod.example:原始:值')
const changed=Buffer.from(original.toString().replace('renderDistance: 12','renderDistance: 15').replace('fullscreen:false','fullscreen:true'))
const invalid=Buffer.from(original+'\nrenderDistance:17\r\nmaxFps:oops\n guiScale:3\r\nenableVsync=off')
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const token='a'.repeat(64)

async function browserTest(project,options,rpc){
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
  const errors=[]
  page.on('pageerror',error=>errors.push(error.message))
  page.setDefaultTimeout(12_000)
  try{
    await page.exposeFunction('__presetFixture',async(method,input)=>{
      if(method==='rpc')return rpc(input.action,input.input)
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      throw Error('Unexpected native method '+method)
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(request,method,input){
        void window.__presetFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(request,{ok:true,value}),
          error=>window.__modmindReply(request,{ok:false,error:{message:error.message}}))
      }}
    },project.id)
    const button=name=>page.getByRole('button',{name,exact:true})
    const openCategory=async()=>{
      await page.getByLabel('文件列表操作').click()
      await button('分类浏览').click()
      await page.getByLabel('内容分类',{exact:true}).selectOption('client')
    }
    const choose=entry=>page.getByRole('button').filter({hasText:entry}).click()
    await page.goto('http://127.0.0.1:'+web.httpServer.address().port)
    await button('添加项目内容').click()
    await button('项目文件').click()
    await openCategory()
    await choose(relative)
    const render=page.getByLabel('渲染距离',{exact:true})
    await render.fill('15')
    await page.getByLabel('全屏',{exact:true}).selectOption('true')
    await button('保存玩家设置').click()
    await page.getByText('已保存玩家设置',{exact:true}).waitFor()
    assert.deepEqual(await fs.readFile(options),changed)
    const restore=async(confirm)=>{
      await button('恢复上次保存').click()
      await page.getByRole('alertdialog',{name:'恢复上次玩家设置？'}).waitFor()
      await button(confirm?'恢复设置':'取消').click()
    }
    await restore(false)
    assert.deepEqual(await fs.readFile(options),changed)
    await restore(true)
    await page.getByText('已恢复玩家设置',{exact:true}).waitFor()
    assert.deepEqual(await fs.readFile(options),original)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const evidence=path.join(repo,'android-mobile/test-results/player-preset')
    await fs.mkdir(evidence,{recursive:true})
    await page.screenshot({path:path.join(evidence,'player-preset-320.png')})
    await button('打开原始文件').click()
    await page.locator('.cm-content').filter({hasText:'key_key.jump:key.keyboard.space'}).waitFor()
    await button('返回文件列表').click()
    await openCategory()
    await choose(shaders)
    await page.locator('.cm-content').filter({hasText:'shaderPack=OFF'}).waitFor()
    await button('返回文件列表').click()
    await fs.writeFile(options,invalid)
    await openCategory()
    await choose(relative)
    await page.getByText('渲染距离 · 第 1、10 行 · 重复设置',{exact:true}).waitFor()
    assert.equal(await button('保存玩家设置').isDisabled(),true)
    assert.deepEqual(errors,[])
    console.log('PASS 320px category, structured editing, cancelled and confirmed restore, original options and shaders editor, invalid line display')
  }catch(error){
    console.error(await page.locator('.context-sheet').innerText({timeout:1000}).catch(()=>''))
    throw error
  }finally{await browser.close();await web.close()}
}

let server,closeRuntime,client,reader
try{
  const bundle=path.join(root,'mobile.mjs')
  await build({absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:bundle,bundle:true,platform:'node',format:'esm',target:'node22',
    external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}})
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  const probe=net.createServer()
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve))
  const port=probe.address().port
  await new Promise(resolve=>probe.close(resolve))
  const runtime=await (await import(pathToFileURL(bundle).href)).startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  ;({server,closeRuntime}=runtime)
  const rpc=async(action,input)=>{
    const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'x-modmind-token':token,'content-type':'application/json'},body:JSON.stringify({action,input})})
    const result=await response.json()
    if(!response.ok)throw Error([result.error?.code,result.error?.message].filter(Boolean).join(' '))
    return result
  }
  async function create(namespace,version='1.21.1'){
    if(version==='1.21.1')return rpc('create',{name:namespace,namespace,kind:'modpack'})
    const stage=path.join(root,'transfers',randomUUID(),'content')
    await fs.mkdir(stage,{recursive:true})
    return runtime.workspace.adopt(stage,{name:namespace,namespace,kind:'modpack',loader:'fabric',minecraftVersion:version},AbortSignal.timeout(10_000))
  }
  const folder=async project=>(await runtime.workspace.project(project.id)).path
  const seed=async project=>{
    const directory=await folder(project)
    await fs.writeFile(path.join(directory,relative),original)
    await fs.writeFile(path.join(directory,shaders),'shaderPack=OFF\n')
    return path.join(directory,relative)
  }
  const project=await create('player_preset'),other=await create('player_other')
  const options=await seed(project)
  const missing=await rpc('project',{operation:'player_preset_inspect',projectId:other.id})
  assert.equal(missing.exists,false)
  assert.equal(missing.revision,null)

  let serial=0,lines
  async function request(method,params){
    const id=++serial
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const line=await Promise.race([lines.next(),wait(10_000,undefined,{ref:false}).then(()=>{throw Error('MCP timeout')})])
    assert.ok(!line.done)
    const response=JSON.parse(line.value)
    assert.equal(response.id,id)
    assert.ok(!response.error,JSON.stringify(response.error))
    return response.result
  }
  async function connect(target,readOnly=false){
    const {configFile}=await rpc('session',{projectId:target.id,readOnly})
    reader?.close();client?.stdin.end();client?.kill()
    client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
    reader=createInterface({input:client.stdout})
    lines=reader[Symbol.asyncIterator]()
    await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'modmind-player-preset-verification',version:'1'}})
  }
  async function tool(operation,args={},failure){
    const response=await request('tools/call',{name:'modmind_mobile_project',arguments:{operation,...args}})
    const text=response.content[0].text
    if(failure){assert.ok(response.isError,text);assert.match(text,failure);return}
    assert.ok(!response.isError,text)
    return JSON.parse(text)
  }
  async function approvalMode(mode){
    const {revision}=await rpc('settings',{operation:'read'})
    await rpc('settings',{operation:'save',revision,patch:{approvalMode:mode}})
  }
  await approvalMode('managed')
  await connect(project)
  const schema=(await request('tools/list',{})).tools.find(tool=>tool.name==='modmind_mobile_project').inputSchema
  for(const suffix of ['inspect','save','restore'])assert.ok(schema.properties.operation.enum.includes('player_preset_'+suffix))
  const classification=await tool('modpack_content',{kind:'client'})
  for(const entry of [relative,shaders])assert.ok(classification.entries.some(item=>item.path===entry&&item.scope==='client'&&item.editable))
  const before=await tool('player_preset_inspect')
  assert.equal(before.path,relative)
  assert.equal(before.revision,hash(original))
  assert.deepEqual(before.values,{renderDistance:12,simulationDistance:8,guiScale:0,fullscreen:false,enableVsync:true,maxFps:120})
  const save={path:before.path,version:before.version,revision:before.revision,changes:{renderDistance:15,fullscreen:true}}
  await tool('player_preset_inspect',{projectId:other.id},/PROJECT_SCOPE/)
  await tool('player_preset_inspect',{path:shaders},/VALIDATION|additional properties/)
  await tool('player_preset_save',{...save,changes:{key_key_jump:'key.keyboard.k'}},/VALIDATION|additional properties/)
  await tool('player_preset_save',{...save,changes:{simulationDistance:4}},/VALIDATION|minimum/)
  await tool('player_preset_save',{...save,version:'1.20.1'},/CONFLICT/)
  await tool('player_preset_save',{...save,path:'options.txt'},/CONFLICT/)
  await approvalMode('manual')
  const denied=tool('player_preset_save',save,/未获允许/)
  for(let attempt=0;;attempt++){
    const {pending}=await rpc('settings',{operation:'approvals'})
    if(pending.length){await rpc('settings',{operation:'decide',id:pending[0].id,allow:false});break}
    assert.ok(attempt<100,'Expected project settings approval')
    await wait(30)
  }
  await denied
  assert.deepEqual(await fs.readFile(options),original)
  await approvalMode('managed')
  const saved=await tool('player_preset_save',save)
  assert.equal(saved.revision,hash(changed))
  assert.equal(saved.values.fullscreen,true)
  assert.deepEqual(await fs.readFile(options),changed)
  await tool('player_preset_save',save,/CONFLICT/)
  const undo={path:saved.path,version:saved.version,revision:saved.revision}
  await tool('player_preset_restore',undo,/VALIDATION|required/)
  const restored=await tool('player_preset_restore',{...undo,confirmed:true})
  assert.equal(restored.revision,before.revision)
  assert.deepEqual(await fs.readFile(options),original)

  await fs.writeFile(options,invalid)
  const issues=await tool('player_preset_inspect')
  assert.deepEqual(issues.issues,[
    {key:'renderDistance',type:'duplicate',lines:[1,10],count:2},
    {key:'guiScale',type:'duplicate',lines:[4,12],count:2},{key:'guiScale',type:'format',lines:[12],count:1},
    {key:'enableVsync',type:'duplicate',lines:[6,13],count:2},{key:'enableVsync',type:'format',lines:[13],count:1},
    {key:'maxFps',type:'duplicate',lines:[7,11],count:2},{key:'maxFps',type:'format',lines:[11],count:1}
  ])
  await tool('player_preset_save',{...save,revision:issues.revision},/PRESET_FORMAT.*第 1、10 行/)
  assert.deepEqual(await fs.readFile(options),invalid)
  const partial=Buffer.from(original.toString().replace('maxFps:120\r\n',''))
  await fs.writeFile(options,partial)
  const partialPreset=await tool('player_preset_inspect')
  assert.equal(partialPreset.values.maxFps,undefined)
  await tool('player_preset_save',{...save,revision:partialPreset.revision,changes:{maxFps:144}},/PRESET_FIELD/)
  assert.deepEqual(await fs.readFile(options),partial)
  await fs.writeFile(options,invalid)
  await connect(project,true)
  assert.equal((await tool('player_preset_inspect')).revision,hash(invalid))
  await tool('player_preset_save',{...save,revision:issues.revision},/READ_ONLY/)
  await tool('player_preset_restore',{...undo,revision:issues.revision,confirmed:true},/READ_ONLY/)

  const older=await create('player_older','1.20.1'),oldOptions=await seed(older)
  await connect(older)
  const oldPreset=await tool('player_preset_inspect')
  assert.equal(oldPreset.version,'1.20.1')
  assert.equal(oldPreset.supported,true)
  const oldSaved=await tool('player_preset_save',{path:oldPreset.path,version:oldPreset.version,revision:oldPreset.revision,changes:{simulationDistance:16,guiScale:2,enableVsync:false,maxFps:260}})
  const oldChanged=Buffer.from(original.toString().replace('simulationDistance:8','simulationDistance:16').replace('guiScale:0','guiScale:2').replace('enableVsync:true','enableVsync:false').replace('maxFps:120','maxFps:260'))
  assert.equal(oldSaved.revision,hash(oldChanged))
  assert.deepEqual(await fs.readFile(oldOptions),oldChanged)
  const unsupported=await create('player_unsupported','1.20.6'),unsupportedOptions=await seed(unsupported)
  await connect(unsupported)
  const unsupportedPreset=await tool('player_preset_inspect')
  assert.equal(unsupportedPreset.supported,false)
  assert.deepEqual(unsupportedPreset.values,{})
  await tool('player_preset_save',{...save,revision:unsupportedPreset.revision},/PRESET_VERSION/)
  assert.deepEqual(await fs.readFile(unsupportedOptions),original)
  console.log('PASS real MCP two Java versions, full settings, permissions and manual rejection, conflicts with actual line numbers, and byte-exact restore')
  if(process.argv.includes('--browser'))await browserTest(other,await seed(other),rpc)
}finally{
  reader?.close();client?.stdin.end();client?.kill()
  await closeRuntime?.()
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
  await fs.rm(root,{recursive:true,force:true})
}
