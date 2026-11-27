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

const repo=path.resolve(import.meta.dirname,'../..')
const tempRoot=path.resolve(os.tmpdir())
const root=await fs.mkdtemp(path.join(tempRoot,'modmind-snapshot-compare-'))
const token='6'.repeat(64)
const waitReady=server=>new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
const close=server=>new Promise(resolve=>server.close(resolve))
let server,mcpProcess,reader

async function browserVerification(rpc,project,point,fixtureFile){
  const {build:buildWeb}=await import('vite')
  const {default:react}=await import('@vitejs/plugin-react')
  const {chromium}=await import('playwright')
  const webRoot=path.join(root,'web')
  await buildWeb({
    root:path.join(repo,'android-mobile'),configFile:false,base:'./',plugins:[react()],logLevel:'error',
    resolve:{alias:{react:path.join(repo,'node_modules/react'),'react-dom':path.join(repo,'node_modules/react-dom'),'lucide-react':path.join(repo,'node_modules/lucide-react')}},
    build:{outDir:webRoot}
  })
  const web=http.createServer(async(request,response)=>{
    try{
      const name=decodeURIComponent(new URL(request.url,'http://localhost').pathname).slice(1)||'index.html'
      const file=path.resolve(webRoot,name)
      if(!file.startsWith(webRoot+path.sep))throw Error('Outside test build')
      response.setHeader('content-type',/\.js$/.test(file)?'text/javascript':/\.css$/.test(file)?'text/css':/\.png$/.test(file)?'image/png':'text/html')
      response.end(await fs.readFile(file))
    }catch{response.writeHead(404);response.end()}
  })
  await waitReady(web)
  let browser
  try{
    browser=await chromium.launch({headless:true})
    const page=await browser.newPage({viewport:{width:320,height:740},isMobile:true,hasTouch:true,deviceScaleFactor:1})
    page.setDefaultTimeout(10000)
    const pageErrors=[]
    const opened=[]
    page.on('pageerror',error=>pageErrors.push(error.message))
    await page.exposeFunction('__androidFixture',async(method,input)=>{
      if(method==='rpc'){
        opened.push(input.input.operation)
        return rpc(input.action,input.input)
      }
      if(method==='environment'||method==='connect')return {connected:true,bundled:true,version:'fixture'}
      return {}
    })
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(id,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(id,{ok:true,value}),error=>window.__modmindReply(id,{ok:false,error:{message:error.message}}))}}
    },project.id)
    const button=name=>page.getByRole('button',{name,exact:true})
    await page.goto('http://127.0.0.1:'+web.address().port)
    await button('当前项目').click()
    await button('管理项目 '+project.name).click()
    await button('比较恢复点 '+point.label).click()
    await page.getByText(/补回 1 · 替换 1/).waitFor()
    assert.ok(!opened.includes('snapshot_compare_file'))
    await page.getByLabel('比较文件').selectOption('retain')
    await page.getByText('new-project-note.txt',{exact:true}).waitFor()
    await page.getByLabel('比较文件').selectOption('')
    await page.getByRole('button',{name:'notes.txt 将替换',exact:true}).click()
    await page.getByText('CURRENT VERSION',{exact:true}).waitFor()
    await page.getByText('第 1 / 3 段',{exact:true}).waitFor()
    await button('下一段').click()
    await page.getByText('第 2 / 3 段',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    const output=path.join(repo,'android-mobile/test-results/snapshot-comparison-browser')
    await fs.mkdir(output,{recursive:true})
    await page.screenshot({path:path.join(output,'comparison-320.png')})
    await button('返回文件列表').click()
    await button('恢复文件').click()
    await button('取消').click()
    assert.equal(await fs.readFile(fixtureFile,'utf8'),'CURRENT VERSION')
    assert.ok(!opened.includes('restore_snapshot'))
    await button('恢复文件').click()
    await button('确认恢复').click()
    await page.getByText('已完成',{exact:true}).waitFor()
    assert.ok((await fs.readFile(fixtureFile,'utf8')).startsWith('RECOVERY VERSION'))
    assert.deepEqual(pageErrors,[])
    console.log('PASS 320px ModMind review compares loaded segments, keeps cancelled changes and restores after confirmation')
  }finally{
    await browser?.close()
    web.closeAllConnections()
    await close(web)
  }
}

try{
  const bundled=path.join(root,'runtime.mjs')
  await build({
    absWorkingDir:repo,entryPoints:['android-mobile/backend/server.ts'],outfile:bundled,bundle:true,platform:'node',format:'esm',target:'node22',
    external:['electron','sharp','7zip-bin','ffmpeg-static'],banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}
  })
  const {startMobileServer}=await import(pathToFileURL(bundled).href)
  const probe=net.createServer()
  await waitReady(probe)
  const port=probe.address().port
  await close(probe)
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  for(const file of ['gradlew','gradle-wrapper.jar'])await fs.copyFile(path.join(repo,'vendor/gradle-wrapper',file),path.join(root,file))
  const runtime=await startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),port,token})
  server=runtime.server
  const rpc=async(action,input,credential=token,status=200)=>{
    const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'x-modmind-token':credential,'content-type':'application/json'},body:JSON.stringify({action,input})})
    const result=await response.json()
    assert.equal(response.status,status,JSON.stringify(result))
    return result
  }
  const done=async task=>{
    for(let attempt=0;attempt<150;attempt++){
      const job=await rpc('job',{operation:'status',jobId:task.id})
      if(job.status!=='running')return job
      await wait(30)
    }
    throw Error('Recovery job timed out')
  }
  const project=await rpc('create',{name:'Restore comparison fixture',namespace:'snapshot_comparison',kind:'mod'})
  const other=await rpc('create',{name:'Other snapshot project',namespace:'snapshot_other',kind:'mod'})
  const directory=(await runtime.workspace.project(project.id)).path
  const projectCall=(operation,input={},credential=token,status=200)=>rpc('project',{operation,projectId:project.id,...input},credential,status)
  const fixture=path.join(directory,'notes.txt')
  const source='RECOVERY VERSION\n'+('示例行\n'.repeat(8000))
  await fs.writeFile(fixture,source)
  await fs.writeFile(path.join(directory,'missing.txt'),'Recovered text')
  await fs.mkdir(path.join(directory,'reference'))
  for(let i=0;i<40;i++)await fs.writeFile(path.join(directory,'reference',i+'.txt'),'Unchanged '+i)
  const retained='new-project-note.txt'
  const unmanaged=path.join(directory,'third-party.jar')
  await fs.writeFile(unmanaged,'external jar stays')
  const created=await done(await projectCall('snapshot',{label:'Before changes'}))
  assert.equal(created.status,'completed',created.error)
  const point=created.result.points[0],snapshotId=point.id
  await fs.writeFile(fixture,'CURRENT VERSION')
  await fs.rm(path.join(directory,'missing.txt'))
  await fs.writeFile(path.join(directory,retained),'Added after snapshot')

  const session=await rpc('session',{projectId:project.id,readOnly:true})
  mcpProcess=spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:session.configFile},stdio:['pipe','pipe','ignore']})
  reader=createInterface({input:mcpProcess.stdout})
  const lines=reader[Symbol.asyncIterator]()
  let seq=0
  const mcp=async(method,params)=>{
    const id=++seq
    mcpProcess.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const line=await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error('MCP response timeout')})])
    assert.equal(line.done,false)
    const result=JSON.parse(line.value)
    assert.equal(result.id,id)
    assert.ok(!result.error,JSON.stringify(result.error))
    return result.result
  }
  const call=async(operation,input={},expectError=false)=>{
    const response=await mcp('tools/call',{name:'modmind_mobile_project',arguments:{operation,snapshotId,...input}})
    assert.equal(Boolean(response.isError),expectError,JSON.stringify(response))
    return expectError?response:JSON.parse(response.content[0].text)
  }
  await mcp('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'restore-comparison',version:'1'}})
  const tools=(await mcp('tools/list',{})).tools.find(value=>value.name==='modmind_mobile_project')
  assert.ok(tools.inputSchema.properties.operation.enum.includes('snapshot_compare_file'))
  const compared=await call('snapshot_compare')
  assert.equal(compared.counts.add,1)
  assert.equal(compared.counts.replace,1)
  assert.equal(compared.counts.retain,1)
  assert.ok(compared.counts.same>=40)
  assert.deepEqual(compared.entries.slice(0,3).map(({path,change})=>[path,change]),[['notes.txt','replace'],['missing.txt','add'],[retained,'retain']])
  assert.equal(compared.nextOffset,32)
  const {revision}=compared
  assert.ok((await call('snapshot_compare',{revision,offset:compared.nextOffset})).entries.length)
  assert.equal((await call('snapshot_compare',{revision,change:'retain'})).entries[0].path,retained)
  assert.ok(compared.entries.every(entry=>!('currentText'in entry)&&!('snapshotText'in entry)))
  const first=await call('snapshot_compare_file',{revision,path:'notes.txt'})
  assert.equal(first.currentText,'CURRENT VERSION')
  assert.ok(first.snapshotText.startsWith('RECOVERY VERSION'))
  assert.equal(first.count,3)
  assert.ok(Buffer.byteLength(first.snapshotText)<=32*1024)
  const last=await call('snapshot_compare_file',{revision,path:'notes.txt',segment:2})
  assert.ok(last.snapshotText.endsWith('示例行\n'))
  assert.equal(last.currentText,undefined)
  await call('snapshot_compare_file',{revision,path:'third-party.jar'},true)
  await call('snapshot_compare',{projectId:other.id},true)
  await call('restore_snapshot',{revision,confirmed:true},true)
  await projectCall('restore_snapshot',{snapshotId,revision},token,400)
  console.log('PASS real read-only MCP discovers recovery comparison, pages metadata, loads bounded UTF-8 and enforces scope')

  await fs.writeFile(fixture,'Changed after preview')
  const stale=await done(await projectCall('restore_snapshot',{snapshotId,revision,confirmed:true}))
  assert.equal(stale.status,'failed')
  assert.match(stale.error,/重新比较/)
  assert.equal(await fs.readFile(fixture,'utf8'),'Changed after preview')
  await assert.rejects(fs.stat(path.join(directory,'missing.txt')),{code:'ENOENT'})
  assert.equal((await projectCall('snapshots')).points.length,1)
  await fs.mkdir(path.join(directory,'missing.txt'))
  const conflict=await projectCall('snapshot_compare',{snapshotId})
  assert.equal(conflict.counts.conflict,1)
  const blocked=await done(await projectCall('restore_snapshot',{snapshotId,revision:conflict.revision,confirmed:true}))
  assert.match(blocked.error,/路径冲突/)
  await fs.rmdir(path.join(directory,'missing.txt'))
  const current=await projectCall('snapshot_compare',{snapshotId})
  const restored=await done(await projectCall('restore_snapshot',{snapshotId,revision:current.revision,confirmed:true}))
  assert.equal(restored.status,'completed',restored.error)
  assert.equal(restored.result.restored,2)
  assert.equal(await fs.readFile(fixture,'utf8'),source)
  assert.equal(await fs.readFile(path.join(directory,'missing.txt'),'utf8'),'Recovered text')
  assert.equal(await fs.readFile(path.join(directory,retained),'utf8'),'Added after snapshot')
  assert.equal(await fs.readFile(unmanaged,'utf8'),'external jar stays')
  const backup=(await projectCall('snapshots')).points.find(value=>value.label==='恢复前')
  assert.equal(await fs.readFile(path.join(root,'recovery',backup.id,'files','notes.txt'),'utf8'),'Changed after preview')
  console.log('PASS stale and conflicting previews keep project bytes intact; confirmed restore preserves unrelated files and records previous content')

  if(process.argv.includes('--browser')){
    await fs.writeFile(fixture,'CURRENT VERSION')
    await fs.rm(path.join(directory,'missing.txt'))
    await browserVerification(rpc,project,point,fixture)
  }
}finally{
  reader?.close()
  mcpProcess?.stdin.end()
  mcpProcess?.kill()
  if(server){server.closeAllConnections();await close(server)}
  if(path.dirname(root)!==tempRoot||!path.basename(root).startsWith('modmind-snapshot-compare-'))throw Error('Unsafe test cleanup')
  await fs.rm(root,{recursive:true,force:true,maxRetries:3})
}
