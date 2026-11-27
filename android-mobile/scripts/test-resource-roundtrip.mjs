// Host acceptance for in-place resource edits. Run with --browser for the 320 px UI.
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
import {modelPreviewDocuments,modelPreviewPaths,modelPreviewTexture,resourceImageFixture,solidFixturePixels} from './resource-image-fixture.mjs'

const repo=path.resolve(import.meta.dirname,'../..')
const tempRoot=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(tempRoot,'modmind-resource-roundtrip-'))
const token='b'.repeat(64)
const {parent,child,texture}=modelPreviewPaths
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const listen=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))

async function browserVerification({project,rpc,pack,verifyImage,verifyModel}){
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
  let browser
  try{
    browser=await chromium.launch({headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']})
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,deviceScaleFactor:1})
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
    await button('资源包').click()
    await page.getByRole('combobox',{name:'资源包',exact:true}).selectOption(pack.id)
    await button(texture).click()
    await button('图片处理').click()
    await page.getByLabel('处理方式').selectOption('solid_background')
    await button('生成预览').click()
    await page.getByRole('img',{name:'处理后预览'}).waitFor()
    await button('保存到原图').click()
    const dialog=page.getByRole('alertdialog',{name:'替换原图？'})
    await dialog.getByRole('button',{name:'取消',exact:true}).click()
    await verifyImage(false)
    await button('保存到原图').click()
    await dialog.getByRole('button',{name:'替换原图',exact:true}).click()
    await page.getByText('已保存到原图',{exact:true}).waitFor()
    await verifyImage(true)
    await button('返回资源包').click()
    await button(parent).click()
    await button('模型预览').click()
    await page.getByLabel('模型宽',{exact:true}).fill('9')
    await button('保存尺寸').click()
    await page.getByText('已保存模型尺寸',{exact:true}).waitFor()
    assert.equal(await page.getByLabel('模型宽',{exact:true}).inputValue(),'9')
    await verifyModel([9,16,16])
    await page.locator('summary').getByText('关联资源 · 1',{exact:true}).click()
    await button(texture).click()
    await button('图片处理').waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
    console.log('PASS 320px ModMind resource UI cancels replacement, saves and reopens same image, edits model dimensions and opens original texture reference')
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
  const call=async(method,params)=>{
    const id=++seq
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const line=await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error('MCP response timeout')})])
    assert.equal(line.done,false)
    const result=JSON.parse(line.value)
    assert.equal(result.id,id)
    assert.ok(!result.error,JSON.stringify(result.error))
    return result.result
  }
  try{
    const rpc=async(action,input)=>{
      const response=await fetch(`http://127.0.0.1:${port}/rpc`,{method:'POST',headers:{'x-modmind-token':token,'content-type':'application/json'},body:JSON.stringify({action,input})})
      const result=await response.json()
      if(!response.ok)throw Error(JSON.stringify(result))
      return result
    }
    const project=await rpc('create',{name:'Resource round-trip verification',namespace:'pack_roundtrip',kind:'modpack'})
    const other=await rpc('create',{name:'Other resource project',namespace:'other_roundtrip',kind:'modpack'})
    const ui=(operation,input={})=>rpc('project',{operation:'resource_pack_'+operation,projectId:project.id,...input})
    const pack=await ui('create',{name:'Resource round-trip'})
    const projectDir=(await workspace.project(project.id)).path
    const packDir=path.join(projectDir,pack.path)
    const imageFile=path.join(packDir,texture)
    const modelFile=path.join(packDir,parent)
    const childFile=path.join(packDir,child)
    const sidecarFile=imageFile+'.mcmeta'
    await fs.mkdir(path.dirname(imageFile),{recursive:true})
    await fs.writeFile(imageFile,resourceImageFixture)
    const model={...modelPreviewDocuments[parent],gui_light:'side',display:{gui:{scale:[0.5,0.5,0.5]}},elements:[...modelPreviewDocuments[parent].elements,{from:[1,1,1],to:[3,3,3],faces:{north:{texture:'#body',uv:[0,0,2,2]}}}]}
    const savedModel=JSON.stringify(model)
    await ui('save',{packId:pack.id,path:parent,content:savedModel,baseline:null})
    await ui('save',{packId:pack.id,path:child,content:JSON.stringify(modelPreviewDocuments[child]),baseline:null})
    const savedChild=await fs.readFile(childFile)
    const modelBaseline=sha(savedModel)
    const imageBaseline=sha(resourceImageFixture)
    const connect=async readOnly=>{
      const {configFile}=await rpc('session',{projectId:project.id,readOnly})
      reader?.close();client?.stdin.end();client?.kill()
      client=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
      reader=createInterface({input:client.stdout})
      lines=reader[Symbol.asyncIterator]()
      await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'resource-roundtrip-verification',version:'1'}})
    }
    const tool=async(operation,input={},reject)=>{
      const result=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'resource_pack_'+operation,packId:pack.id,...input}})
      if(reject){
        assert.ok(result.isError,JSON.stringify(result))
        assert.match(result.content[0].text,reject)
        return
      }
      assert.ok(!result.isError,JSON.stringify(result))
      return JSON.parse(result.content[0].text)
    }
    const completed=async task=>{
      for(let attempt=0;attempt<160;attempt++){
        const job=await rpc('job',{operation:'status',jobId:task.id})
        if(job.status==='completed')return job.result
        assert.equal(job.status,'running',job.error)
        await wait(25)
      }
      throw Error('Image processing job timed out')
    }
    const processImage=async(method='solid_background',options)=>completed(await tool('image_process',{path:texture,method,...(options?{options}:{})}))
    const verifyImage=async changed=>{
      const bytes=await fs.readFile(imageFile)
      if(changed)assert.deepEqual(PNG.sync.read(bytes).data,solidFixturePixels)
      else assert.deepEqual(bytes,resourceImageFixture)
      const preview=await ui('model_preview',{packId:pack.id,path:child})
      assert.deepEqual(preview.references,[parent,texture])
      assert.equal(preview.textures[0].sha256,sha(bytes))
      assert.deepEqual(await fs.readFile(childFile),savedChild)
    }
    const verifyModel=async dimensions=>{
      const expected=structuredClone(model)
      expected.elements[0].to=dimensions
      assert.deepEqual(JSON.parse(await fs.readFile(modelFile,'utf8')),expected)
      const preview=await ui('model_preview',{packId:pack.id,path:child})
      assert.deepEqual(preview.references,[parent,texture])
      assert.deepEqual(preview.model.minecraft.elements[0].to,dimensions)
      assert.deepEqual(await fs.readFile(childFile),savedChild)
    }

    await connect(false)
    const discovered=(await call('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
    for(const operation of ['resource_pack_image_replace','resource_pack_model_resize'])assert.ok(discovered.inputSchema.properties.operation.enum.includes(operation))
    const solid=await processImage()
    const replacement={previewId:solid.previewId,baseline:imageBaseline,confirmed:true}
    await tool('image_replace',{...replacement,confirmed:false},/confirmed|参数/i)
    await tool('image_replace',{...replacement,projectId:other.id},/PROJECT_SCOPE|项目/i)
    await tool('image_replace',{...replacement,baseline:'0'.repeat(64)},/版本不同/)
    await fs.writeFile(imageFile,modelPreviewTexture)
    await tool('image_replace',replacement,/已变化/)
    assert.deepEqual(await fs.readFile(imageFile),modelPreviewTexture)
    await fs.writeFile(imageFile,resourceImageFixture)
    await verifyImage(false)
    const applied=await tool('image_replace',replacement)
    assert.equal(applied.path,texture)
    assert.equal(applied.sha256,solid.output.sha256)
    assert.equal((await tool('read',{path:texture})).baseline,applied.sha256)
    await tool('image_replace',replacement,/有效预览/)
    await verifyImage(true)
    await tool('undo',{historyId:applied.historyId,confirmed:true})
    await verifyImage(false)
    const animation=JSON.stringify({animation:{frametime:2}})
    const attached=await ui('save',{packId:pack.id,path:texture+'.mcmeta',baseline:null,content:animation})
    const resized=await processImage('perfect_pixel',{gridSize:[2,2],sampleMethod:'center',fixSquare:false})
    await tool('image_replace',{previewId:resized.previewId,baseline:imageBaseline,confirmed:true},/尺寸变化时请另存/)
    assert.equal(await fs.readFile(sidecarFile,'utf8'),animation)
    assert.deepEqual((await ui('model_preview',{packId:pack.id,path:child})).references,[parent,texture,texture+'.mcmeta'])
    await tool('undo',{historyId:attached.historyId,confirmed:true})
    await verifyImage(false)
    console.log('PASS shipped MCP replaces the exact PNG after consent, rejects stale/foreign and resized sidecar previews, reopens linked texture and restores exact original bytes')

    const modelInput={path:parent,baseline:modelBaseline,dimensions:[10,12,14]}
    await tool('model_resize',{...modelInput,dimensions:[40,12,14]},/模型坐标/)
    await tool('model_resize',{...modelInput,baseline:'0'.repeat(64)},/已变化/)
    await tool('model_resize',{...modelInput,projectId:other.id},/PROJECT_SCOPE|项目/i)
    await tool('model_resize',{...modelInput,path:child,baseline:sha(savedChild)},/自带/)
    assert.equal(await fs.readFile(modelFile,'utf8'),savedModel)
    const edit=await tool('model_resize',modelInput)
    assert.equal(edit.path,parent)
    const readback=await tool('read',{path:parent})
    assert.notEqual(readback.baseline,modelBaseline)
    assert.deepEqual(JSON.parse(readback.text).elements[0].to,modelInput.dimensions)
    await verifyModel(modelInput.dimensions)
    await tool('model_resize',modelInput,/已变化/)
    assert.equal((await tool('history')).entries[0].operation,'model_resize')
    await tool('undo',{historyId:edit.historyId,confirmed:true})
    assert.equal(await fs.readFile(modelFile,'utf8'),savedModel)
    await verifyModel(model.elements[0].to)
    await connect(true)
    await tool('image_replace',replacement,/READ_ONLY/)
    await tool('model_resize',modelInput,/READ_ONLY/)
    console.log('PASS shipped MCP edits original Java model cuboid, resolves inherited geometry and unchanged references, rejects invalid or stale edits and preserves exact original on undo')

    if(process.argv.includes('--browser'))await browserVerification({project,rpc,pack,verifyImage,verifyModel})
  }finally{
    reader?.close();client?.stdin.end();client?.kill()
    server.closeAllConnections()
    await close(server)
    await closeRuntime()
  }
}finally{
  if(path.dirname(root)!==tempRoot||!path.basename(root).startsWith('modmind-resource-roundtrip-'))throw Error('Unsafe test cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
