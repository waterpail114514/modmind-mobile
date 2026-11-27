import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash,randomBytes, randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {createRequire} from 'node:module'
import {PNG} from 'pngjs'
import {Sound} from 'jfxr'
import {ZipFile} from 'yazl'
import {startMobileServer} from '../dist/runtime/server.mjs'

const root = await fs.mkdtemp(path.resolve(import.meta.dirname,'../test-results/preflight-'))
const runtime = path.resolve(import.meta.dirname,'../dist/runtime')
const socket = net.createServer()
await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve))
const {port} = socket.address()
await new Promise(resolve=>socket.close(resolve))
const backend=await startMobileServer({root,runtime,port,gradleHome:path.join(root,'gradle'),token:randomBytes(32).toString('hex')})
const app=(action,input)=>backend.dispatch(action,input,{ui:true,readOnly:false})
let child
try {
  const project=await app('create',{kind:'modpack',name:'本地预检',namespace:'preflight_fixture'}),projectId=project.id
  const other=await app('create',{kind:'modpack',name:'隔离项目',namespace:'other_fixture'})
  const archive=await app('write',{operation:'export',projectId,version:'1.2.3',summary:'本地打包',requestId:randomUUID()})
  const session=await app('session',{projectId,readOnly:true})
  const pending=new Map()
  function connect(configFile){
    child?.stdin.end();child?.kill()
    child=spawn(process.execPath,[path.join(runtime,'mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','ignore']})
    createInterface({input:child.stdout}).on('line',s=>{const packet=JSON.parse(s);pending.get(packet.id)?.(packet)})
  }
  connect(session.configFile)
  let counter=0
  const call=(method,params)=>new Promise((resolve,reject)=>{
    const id=++counter,timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP 超时'))},12000)
    pending.set(id,packet=>{clearTimeout(timer);pending.delete(id);resolve(packet.result)})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'mobile-preflight-test',version:'1'}})
  const inventory=await call('tools/list',{})
  const gitee=await call('tools/call',{name:'modmind_mobile_query',arguments:{operation:'gitee_preflight'}})
  assert.ok(!gitee.isError,JSON.stringify(gitee.content))
  assert.equal(JSON.parse(gitee.content[0].text).repository,null)
  const ops=inventory.tools.find(t=>t.name==='modmind_mobile_project').inputSchema.properties.operation.enum
  assert.ok(ops.includes('iris_search')&&ops.includes('sound_catalog')&&!ops.includes('iris_save')&&!ops.includes('sound_event_save'))
  await app('project',{operation:'iris_create',projectId,pack:'mcp'})
  const studio=async(operation,fields={})=>{
    const r=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation,...fields}})
    assert.ok(!r.isError,JSON.stringify(r.content).slice(0,400))
    return JSON.parse(r.content[0].text)
  }
  const context=await studio('iris_context',{pack:'mcp',surface:'inspiration'})
  assert.equal(context.root,'iris/mcp');assert.equal(context.kind,'shader');assert.ok(context.instructions.includes('IRIS SHADER INSPIRATION'))
  assert.ok(context.draft.includes(context.target)&&context.draft.includes(context.revision))
  assert.equal((await studio('game_instance_status')).bound,false)
  const bindings=path.join(root,'instance-bindings',projectId)
  await fs.mkdir(bindings,{recursive:true})
  await fs.writeFile(path.join(bindings,'binding.json'),JSON.stringify({tree:'content://private-test-fixture',report:{version:context.target,assetCount:1}}))
  const instance=await studio('game_instance_status')
  assert.ok(instance.bound&&instance.compatible&&!JSON.stringify(instance).includes('private-test-fixture'))
  const shaders=await studio('iris_search',{pack:'mcp',query:'gl_FragColor'})
  assert.ok(shaders.matches.some(row=>row.path==='shaders/final.fsh'&&row.line>0))
  const source=await studio('iris_read',{pack:'mcp',path:'shaders/final.fsh'})
  assert.ok(source.content.includes('gl_FragColor'))
  const sounds=await studio('sound_catalog',{sourceType:'vanilla',query:'bell'})
  await app('project',{projectId,operation:'developer_create',extension:'mcp-demo',kind:'studio',name:'扩展预检'})
  assert.ok((await studio('developer_list',{})).projects.some(p=>p.extension==='mcp-demo'))
  const dev=await studio('developer_read',{extension:'mcp-demo',path:'manifest.json'})
  const checkpointArgs={extension:'mcp-demo',path:'manifest.json',revision:dev.revision,previous:null,mode:'save',confirmed:true}
  await app('project',{projectId,operation:'developer_checkpoint_write',...checkpointArgs})
  const {checkpoint}=await studio('developer_checkpoint_read',{extension:'mcp-demo'})
  assert.equal(checkpoint.revision,dev.revision)
  await assert.rejects(app('project',{projectId,operation:'developer_checkpoint_write',...checkpointArgs}),/恢复点已变化/)
  const restricted=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'developer_checkpoint_write',...checkpointArgs,previous:checkpoint.id}})
  assert.equal(restricted.isError,true)
  assert.equal(JSON.parse(dev.content).id,'mcp-demo')
  const manifest=JSON.parse(dev.content)
  manifest.actions.push({id:'write-note',handler:'writeNote',permission:'write',projectRequired:true,surfaces:['workbench'],inputSchema:{type:'object',required:['text'],properties:{text:{type:'string'}}}})
  const config=await app('project',{projectId,operation:'developer_write',extension:'mcp-demo',path:'manifest.json',revision:dev.revision,content:JSON.stringify(manifest,null,2)})
  const main=await studio('developer_read',{extension:'mcp-demo',path:'main.ts'})
  const sourceCode="import {readFile,writeFile} from 'node:fs/promises'\n"+main.content.replace('actions: {',"actions: {\n      async writeNote(input){await writeFile('/test-project/draft.md',input.text as string);return await readFile('/test-project/draft.md','utf8')},")
  await app('project',{projectId,operation:'developer_write',extension:'mcp-demo',path:'main.ts',revision:main.revision,content:sourceCode})
  const resolve=createRequire(import.meta.url).resolve,platform=process.platform+'-'+process.arch
  process.env.MODMIND_ESBUILD_PATH=path.join(path.dirname(resolve('@esbuild/'+platform+'/package.json')),process.platform==='win32'?'esbuild.exe':'bin/esbuild')
  const builtDev=await app('project',{projectId,operation:'developer_export',extension:'mcp-demo',revision:config.revision})
  const store=(operation,fields={})=>app('project',{operation,projectId,...fields})
  const packageSource={artifactId:builtDev.artifact.id}
  assert.ok(ops.includes('extension_inspect')&&ops.includes('extension_catalog')&&!ops.includes('extension_install'))
  const review=await studio('extension_inspect',packageSource)
  const otherStore=await app('create',{kind:'mod',name:'隔离扩展预检',namespace:'store_boundary'})
  await assert.rejects(app('project',{operation:'extension_inspect',projectId:otherStore.id,...packageSource}))
  assert.equal(review.record.sha256,builtDev.artifact.sha256)
  assert.equal(review.previous,null)
  assert.ok(review.record.permissions.includes('write')&&review.record.pages.length)
  const consent={...packageSource,sha256:review.record.sha256,previous:null,confirmed:true}
  await assert.rejects(store('extension_install',{...consent,sha256:'0'.repeat(64)}))
  await store('extension_install',consent)
  await assert.rejects(store('extension_install',consent),/变化/)
  const installedTarget={extension:review.record.id,sha256:review.record.sha256}
  await store('extension_enable',{...installedTarget,enabled:false,confirmed:true})
  await assert.rejects(store('extension_open',installedTarget),/启用/)
  await store('extension_enable',{...installedTarget,enabled:true,confirmed:true})
  assert.equal((await store('extension_open',installedTarget)).artifact.sha256,builtDev.artifact.sha256)
  await store('extension_remove',{...installedTarget,confirmed:true})
  assert.ok(!(await studio('extension_catalog')).installed.some(r=>r.id===review.record.id))
  const standalone={format:'modmind-feature',apiVersion:2,hostVersion:'1.5.0-plugintest',id:'isolated-count',name:'独立计数工具',version:'1.0.0',main:'main.cjs',renderer:'renderer.js',style:'renderer.css',files:{},
    actions:[{id:'count',handler:'count',permission:'read',projectRequired:false,inputSchema:{type:'object',additionalProperties:false,required:['text'],properties:{text:{type:'string'}}}}],
    tools:[{name:'modmind_isolated_count',action:'count',description:'统计输入的字符'}]}
  const pack=new ZipFile()
  const countSource=`exports.activate=()=>({actions:{count(input){
    if(input.text==="延迟样例"){const end=Date.now()+1200;while(Date.now()<end){}}
    return {count:Array.from(input.text).length}
  }}})`
  for(const [name,content] of Object.entries({'main.cjs':countSource,'renderer.js':'','renderer.css':''})){
    const bytes=Buffer.from(content);standalone.files[name]=createHash('sha256').update(bytes).digest('hex');pack.addBuffer(bytes,name)
  }
  pack.addBuffer(Buffer.from(JSON.stringify(standalone)),'manifest.json');pack.end()
  const portableSource={source:'portable-counter.mmfeature'}
  await fs.writeFile(path.join((await backend.workspace.project(projectId)).path,portableSource.source),Buffer.concat(await Array.fromAsync(pack.outputStream)))
  const inspected=await studio('extension_inspect',portableSource)
  await store('extension_install',{...portableSource,sha256:inspected.record.sha256,previous:null,confirmed:true})
  const discovered=(await call('tools/list',{})).tools.find(t=>t.name.startsWith('modmind_ext_')&&t.description.includes('统计输入的字符'))
  assert.ok(discovered);const counted=await call('tools/call',{name:discovered.name,arguments:{text:'独立😀'}})
  assert.ok(!counted.isError,JSON.stringify(counted.content));assert.deepEqual(JSON.parse(counted.content[0].text).output,{count:3})
  const badTool=await call('tools/call',{name:discovered.name,arguments:{text:123}});assert.ok(badTool.isError)
  const runtimeTarget={extension:inspected.record.id,sha256:inspected.record.sha256}
  assert.ok(ops.includes('extension_diagnostics')&&!ops.includes('extension_restart'))
  assert.deepEqual((await app('project',{projectId:otherStore.id,operation:'extension_diagnostics',...runtimeTarget})).history,[])
  assert.ok(!JSON.stringify((await studio('extension_catalog')).installed).includes('history'))
  const reports=await studio('extension_diagnostics',runtimeTarget)
  assert.ok(reports.history.some(e=>e.name===discovered.name&&e.status==='ok'))
  const readonlyRestart=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'extension_restart',...runtimeTarget,confirmed:true}})
  assert.ok(readonlyRestart.isError)
  for(const operation of ['extension_restart','extension_remove']){
    const pending=call('tools/call',{name:discovered.name,arguments:{text:'延迟样例'}})
    let running=0
    for(let i=0;i<80&&!running;i++){
      await new Promise(resolve=>setTimeout(resolve,10))
      running=(await store('extension_diagnostics',runtimeTarget)).running
    }
    assert.equal(running,1)
    await store(operation,{...runtimeTarget,confirmed:true})
    assert.ok((await pending).isError,'正在执行的旧实例应立即终止')
    if(operation==='extension_restart'){
      const fresh=await studio('extension_diagnostics',runtimeTarget)
      assert.equal(fresh.running,0);assert.equal(fresh.history.at(-1).event,'restart')
      const rerun=await call('tools/call',{name:discovered.name,arguments:{text:'重新执行'}})
      assert.deepEqual(JSON.parse(rerun.content[0].text).output,{count:4})
    }
  }
  await assert.rejects(store('extension_diagnostics',runtimeTarget),/变化/)
  console.log('PASS 扩展日志工程隔离、只读会话、重启和卸载中止在途工具、新实例执行')
  assert.ok(!(await call('tools/list',{})).tools.some(t=>t.name===discovered.name))
  const debugTarget={extension:'mcp-demo',artifactId:builtDev.artifact.id,sha256:builtDev.artifact.sha256}
  assert.ok(!ops.includes('developer_debug_write')&&ops.includes('developer_debug_read'))
  assert.ok(!(await studio('developer_debug_read',{...debugTarget,debugMode:'inspect'})).exists)
  const sample=await app('project',{projectId,...debugTarget,operation:'developer_debug_write',debugMode:'create',confirmed:true})
  assert.ok(sample.files.some(f=>f.path==='draft.md'&&f.text.includes('扩展示例项目')))
  const actual=await studio('developer_debug_read',{...debugTarget,debugMode:'tool',entry:'modmind_mcp_demo_check',arguments:{text:'abc\n🙂'}})
  assert.deepEqual(actual.output,{characters:5,lines:2})
  const writeNote={...debugTarget,debugMode:'action',entry:'write-note',arguments:{text:'只在独立测试项目内变化'}}
  await assert.rejects(app('project',{projectId,operation:'developer_debug_read',...writeNote}),/权限/)
  const written=await app('project',{projectId,operation:'developer_debug_write',...writeNote,confirmed:true})
  assert.equal(written.output,writeNote.arguments.text)
  const reread=await studio('developer_debug_read',{...debugTarget,debugMode:'inspect'})
  assert.equal(reread.files.find(f=>f.path==='draft.md').text,writeNote.arguments.text)
  await assert.rejects(app('project',{projectId,...debugTarget,operation:'developer_debug_read',debugMode:'create'}),/确认/)
  await assert.rejects(app('project',{projectId,...debugTarget,operation:'developer_debug_read',debugMode:'action',entry:'check',arguments:{text:7}}),/参数|text/)
  assert.match(builtDev.artifact.sha256,/^[a-f0-9]{64}$/)
  const denied=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'developer_write',extension:'mcp-demo',path:'manifest.json',revision:dev.revision,content:'{}'}})
  assert.ok(denied.isError)
  assert.ok(Array.isArray(sounds.events)&&sounds.items.length<=40)
  assert.ok(inventory.tools.some(t=>t.name==='modmind_mobile_project' && t.inputSchema.properties.operation.enum.includes('release_preflight')))
  const skinImage=new PNG({width:64,height:64})
  const invalidImage='data:image/png;base64,'+PNG.sync.write(skinImage).toString('base64')
  const skinCheck=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'skin_validate',model:'slim',image:invalidImage}})
  assert.equal(JSON.parse(skinCheck.content[0].text).errors[0].code,'base_alpha')
  const dependencyProject=await app('create',{kind:'mod',name:'发布依赖校验',namespace:'release_fixture'})
  const mod=await backend.workspace.project(dependencyProject.id)
  const jar=path.join(mod.path,'release-fixture.jar')
  const require=createRequire(import.meta.url),zip=new (require('yazl').ZipFile)(),chunks=[]
  zip.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id:mod.namespace,version:'1.2.3',name:'QA',depends:{minecraft:'*',dependency_fixture:'*'}})),'fabric.mod.json')
  zip.addBuffer(Buffer.from([0xca,0xfe,0xba,0xbe]),'qa/Fixture.class')
  zip.outputStream.on('data',chunk=>chunks.push(chunk))
  const completed=new Promise((resolve,reject)=>{zip.outputStream.on('end',resolve);zip.outputStream.on('error',reject)})
  zip.end();await completed;await fs.writeFile(jar,Buffer.concat(chunks))
  const modArtifact=await backend.workspace.artifact(dependencyProject.id,jar)
  const incomplete=await app('project',{operation:'release_preflight',projectId:dependencyProject.id,artifactId:modArtifact.id,target:'modrinth',destination:'fixture',version:'1.2.3',changelog:'本机声明依赖核验'})
  assert.ok(incomplete.checks.some(c=>c.id==='relationships'&&!c.passed&&c.detail.includes('dependency_fixture')))
  const input={operation:'release_preflight',artifactId:archive.id,target:'modrinth',destination:'fixture',version:'1.2.3',changelog:'测试发布说明'}
  const run=async(extra={})=>{
    const receipt=await call('tools/call',{name:'modmind_mobile_project',arguments:{...input,...extra}})
    assert.ok(!receipt.isError,JSON.stringify(receipt.content).slice(0,800))
    return JSON.parse(receipt.content.find(c=>c.type==='text').text)
  }
  const passed=await run()
  assert.ok(passed.ready,JSON.stringify(passed))
  assert.equal(passed.sha256,archive.sha256)
  assert.ok(passed.suggestedNotes.includes('本地打包')&&passed.suggestedNotes.includes('1.2.3'))
  assert.deepEqual(await app('settings',{operation:'contribution_preview'}),{enabled:false,days:[]})
  await app('settings',{operation:'contribution_toggle',enabled:true,confirmed:true})
  await app('write',{projectId,operation:'save',path:'overrides/config/release-example.json',content:'{"enabled":true}',revision:null})
  const successor=await app('write',{projectId,operation:'export',version:'1.2.4',summary:'新版整合包',requestId:randomUUID()})
  const nextNotes=await run({artifactId:successor.id,version:'1.2.4'})
  const stats=await app('settings',{operation:'contribution_preview'})
  assert.equal(stats.days.flatMap(d=>d.metrics).find(m=>m.feature==='file.save'&&m.outcome==='returned').count,1)
  assert.ok(!JSON.stringify(stats).includes('release-example')&&!JSON.stringify(stats).includes(projectId))
  await app('settings',{operation:'contribution_toggle',enabled:false,confirmed:true})
  assert.deepEqual(await app('settings',{operation:'contribution_preview'}),{enabled:false,days:[]})
  assert.ok(nextNotes.suggestedNotes.includes('与本机导出 1.2.3 比较')&&nextNotes.suggestedNotes.includes('release-example.json'),nextNotes.suggestedNotes)
  for (const extra of [{target:'curseforge',destination:'123'},{version:'1.0.0'},{destination:''},{changelog:' '}]) assert.equal((await run(extra)).ready,false)
  await assert.rejects(app('project',{...input,projectId:other.id}),/当前项目|project|不属于/i)
  const selected=await backend.workspace.artifactFile(archive.id,projectId),bytes=await fs.readFile(selected.file)
  // Change ZIP header metadata while keeping the archive readable and its size unchanged.
  bytes[10]^=1;await fs.writeFile(selected.file,bytes)
  const changed=await run()
  assert.equal(changed.suggestedNotes,undefined)
  assert.ok(!changed.ready && changed.checks.some(c=>c.id==='sha256'&&!c.passed))
  const synth={version:2,mode:'effect',gain:.5,eventId:'ui/sound',effect:{preset:'pickup',settings:new Sound().serialize(),layers:[]},
    music:{bpm:120,bars:1,drums:Array(16).fill(false),tracks:[{id:'0',name:'test',waveform:'sine',gain:.7,notes:Array.from({length:12},()=>[])}]}}
  const soundInput={operation:'sound_render',format:'ogg',draft:JSON.stringify(synth)}
  assert.equal((await call('tools/call',{name:'modmind_mobile_project',arguments:soundInput})).isError,true)
  connect((await app('session',{projectId,readOnly:false})).configFile)
  await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'mobile-sound-test',version:'1'}})
  async function readTool(name,args){
    const response=await call('tools/call',{name,arguments:args})
    assert.ok(!response.isError,JSON.stringify(response.content).slice(0,350))
    return JSON.parse(response.content[0].text)
  }
  let soundJob=await readTool('modmind_mobile_project',soundInput)
  for(let i=0;i<160&&soundJob.status==='running';i++){
    await new Promise(resolve=>setTimeout(resolve,100))
    soundJob=await readTool('modmind_mobile_job',{operation:'status',jobId:soundJob.id})
  }
  assert.equal(soundJob.status,'completed',soundJob.error)
  const audioResult=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'sound_result',artifactId:soundJob.result.id}})
  assert.ok(!audioResult.isError)
  const clip=audioResult.content.find(block=>block.type==='audio'&&block.mimeType==='audio/ogg')
  assert.ok(clip)
  const ogg=Buffer.from(clip.data,'base64')
  assert.equal(ogg.subarray(0,4).toString(),'OggS');assert.equal(createHash('sha256').update(ogg).digest('hex'),soundJob.result.sha256)
  console.log('PASS 只读 MCP 拒绝创作，工作台 stdio MCP 实际合成 OGG、查询任务并回读文件摘要')
  await fs.writeFile(path.join(root,'result.json'),JSON.stringify({stdio:true,readOnly:true,sha256:passed.sha256,wrongTarget:true,wrongVersion:true,missingMetadata:true,crossProjectDenied:true,changedBytes:true},null,2))
  console.log('PASS 实际只读 MCP 预检、平台格式、版本及说明、跨项目产物和等长变更')
} finally {
  child?.stdin.end();child?.kill()
  await backend.closeRuntime();await new Promise(resolve=>backend.server.close(resolve))
}
