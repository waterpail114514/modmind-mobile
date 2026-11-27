// Isolated local data only; no device, model provider or paid generation is called.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
import readline from 'node:readline'
import {randomUUID} from 'node:crypto'
import {startMobileServer, MobileAi} from '../dist/runtime/server.mjs'
const mobile=path.resolve(import.meta.dirname,'..'),output=path.join(mobile,'test-results/recovery');await fs.mkdir(output,{recursive:true})
const root=await fs.mkdtemp(path.join(output,'data-')),token='e'.repeat(64),options={root,runtime:path.join(mobile,'dist/runtime'),gradleHome:path.join(root,'gradle'),token,port:20217}
let backend=await startMobileServer(options)
const checks=[],clients=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const call=async(action,input,credential=token,status=200)=>{const response=await fetch('http://127.0.0.1:20217/rpc',{method:'POST',headers:{'x-modmind-token':credential,'content-type':'application/json'},body:JSON.stringify({action,input})});const value=await response.json();assert.equal(response.status,status,JSON.stringify(value));return value}
const complete=async job=>{for(let i=0;i<200;i++){const current=await call('job',{operation:'status',jobId:job.id});if(current.status==='completed')return current.result;if(current.status!=='running')throw Error(current.error);await new Promise(resolve=>setTimeout(resolve,10))}throw Error('job timeout')}
const mcp=async configFile=>{
 const client=spawn(process.execPath,[path.join(mobile,'dist/runtime/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:configFile},stdio:['pipe','pipe','pipe']});clients.push(client)
 const pending=new Map();let counter=0;readline.createInterface({input:client.stdout}).on('line',line=>{const value=JSON.parse(line);pending.get(value.id)?.(value);pending.delete(value.id)})
 const request=(method,params)=>new Promise((resolve,reject)=>{const id=++counter,timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP timeout'))},10000);pending.set(id,value=>{clearTimeout(timer);resolve(value)});client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
 await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'mobile-recovery',version:'1'}})
 return {request,tool:async arguments_=>{const value=await request('tools/call',{name:'modmind_mobile_project',arguments:arguments_});assert.ok(!value.result.isError,JSON.stringify(value));return JSON.parse(value.result.content.find(v=>v.type==='text').text)}}
}
try{
 const project=await call('create',{name:'恢复隔离验证',kind:'modpack',namespace:'recovery_test'}),id=project.id,p=await backend.workspace.project(id),rel='overrides/scripts/example.zs'
 const save=async(file,content)=>{const doc=await call('query',{operation:'read',projectId:id,path:file});return call('write',{operation:'save',projectId:id,path:file,content,revision:doc.revision})}
 await save(rel,'val original = 1;');await complete(await call('project',{operation:'snapshot',projectId:id,label:'zs baseline'}))
 const point=(await call('project',{operation:'snapshots',projectId:id})).points[0]
 await save(rel,'val changed = 2;');await complete(await call('project',{operation:'restore_snapshot',projectId:id,snapshotId:point.id,confirmed:true}))
 assert.equal((await call('query',{operation:'read',projectId:id,path:rel})).content,'val original = 1;');pass('.zs is included in verified snapshots and restores exact content')
 const before=(await call('project',{operation:'snapshots',projectId:id})).points.map(v=>v.id),free=backend.projectFiles.freeBytes
 backend.projectFiles.freeBytes=async()=>0
 await assert.rejects(backend.projectFiles.snapshot(id,'no space',new AbortController().signal),/可用空间不足/);backend.projectFiles.freeBytes=free
 const limit=backend.projectFiles.recoveryLimit;Object.defineProperty(backend.projectFiles,'recoveryLimit',{value:1,configurable:true})
 await assert.rejects(backend.projectFiles.snapshot(id,'over capacity',new AbortController().signal),/128 MiB|容量/);Object.defineProperty(backend.projectFiles,'recoveryLimit',{value:limit,configurable:true})
 assert.deepEqual((await call('project',{operation:'snapshots',projectId:id})).points.map(v=>v.id),before);pass('disk and snapshot capacity failures keep every previously committed point')
 let doc=await call('query',{operation:'read',projectId:id,path:rel})
 await call('project',{operation:'remove_file',projectId:id,path:rel,revision:'0'.repeat(64),confirmed:true},token,400)
 await call('project',{operation:'remove_file',projectId:id,path:rel,revision:doc.revision,confirmed:true})
 let entry=(await call('project',{operation:'recycle',projectId:id})).entries.find(e=>e.path===rel)
 await save(rel,'replacement')
 await call('project',{operation:'restore_recycled',projectId:id,entryId:entry.id,confirmed:true},token,400)
 assert.equal((await call('query',{operation:'read',projectId:id,path:rel})).content,'replacement')
 await call('project',{operation:'restore_recycled',projectId:id,entryId:entry.id,to:'overrides/scripts/recovered.zs',confirmed:true})
 assert.equal((await call('query',{operation:'read',projectId:id,path:'overrides/scripts/recovered.zs'})).content,'val original = 1;');pass('file trash enforces revisions and restores a conflict to another path without overwrite')
 await call('project',{operation:'mkdir',projectId:id,path:'overrides/new'})
 await save('overrides/new/note.txt','directory original');await fs.writeFile(path.join(p.path,'overrides/new/binary.bin'),Buffer.from([0,1,255]));await fs.mkdir(path.join(p.path,'overrides/new/empty'))
 let directory=await call('project',{operation:'directory_info',projectId:id,path:'overrides/new'})
 await save('overrides/new/note.txt','directory changed')
 await call('project',{operation:'move_directory',projectId:id,path:directory.path,to:'overrides/renamed',revision:directory.revision},token,400)
 directory=await call('project',{operation:'directory_info',projectId:id,path:'overrides/new'})
 await call('project',{operation:'move_directory',projectId:id,path:directory.path,to:'overrides/new/sub',revision:directory.revision},token,400)
 await call('project',{operation:'move_directory',projectId:id,path:directory.path,to:'overrides/renamed',revision:directory.revision})
 directory=await call('project',{operation:'directory_info',projectId:id,path:'overrides/renamed'})
 const abort=new AbortController();abort.abort();await assert.rejects(backend.projectFiles.directoryOperation(id,'remove_directory',directory.path,undefined,directory.revision,abort.signal))
 await call('project',{operation:'remove_directory',projectId:id,path:directory.path,revision:directory.revision,confirmed:true})
 entry=(await call('project',{operation:'recycle',projectId:id})).entries.find(e=>e.kind==='directory')
 await call('project',{operation:'restore_recycled',projectId:id,entryId:entry.id,confirmed:true})
 assert.deepEqual(await fs.readFile(path.join(p.path,'overrides/renamed/binary.bin')),Buffer.from([0,1,255]));assert.ok((await fs.stat(path.join(p.path,'overrides/renamed/empty'))).isDirectory());pass('directory create/move/recycle/restore retains binary assets and empty directories; stale, self and cancelled operations fail safely')
 for(const file of ['../escape','.git','build/new','mobile.project.json','gradle/new'])await call('project',{operation:'mkdir',projectId:id,path:file},token,400)
 const outside=path.join(root,'outside');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'keep.txt'),'outside')
 await fs.symlink(outside,path.join(p.path,'overrides/link'),process.platform==='win32'?'junction':'dir')
 await call('project',{operation:'directory_info',projectId:id,path:'overrides/link'},token,400)
 await fs.unlink(path.join(p.path,'overrides/link'));assert.equal(await fs.readFile(path.join(outside,'keep.txt'),'utf8'),'outside');pass('managed directories, root metadata, traversal and linked ancestors cannot be modified')
 const recycleLimit=backend.workspace.recycle.limit;Object.defineProperty(backend.workspace.recycle,'limit',{value:1,configurable:true})
 await call('project',{operation:'remove_directory',projectId:id,path:directory.path,revision:directory.revision,confirmed:true},token,400)
 Object.defineProperty(backend.workspace.recycle,'limit',{value:recycleLimit,configurable:true});assert.ok(await fs.stat(path.join(p.path,directory.path)));pass('a full recycle store refuses deletion and preserves the source')
 const writable=await call('session',{projectId:id,readOnly:false}),readonly=await call('session',{projectId:id,readOnly:true}),writer=await mcp(writable.configFile),reader=await mcp(readonly.configFile)
 const tools=await writer.request('tools/list',{});assert.ok(tools.result.tools.find(t=>t.name==='modmind_mobile_project').inputSchema.properties.operation.enum.includes('mkdir'))
 await writer.tool({operation:'mkdir',path:'overrides/mcp-created'})
 const state=await writer.tool({operation:'directory_info',path:'overrides/mcp-created'})
 await writer.tool({operation:'remove_directory',path:state.path,revision:state.revision,confirmed:true})
 entry=(await reader.tool({operation:'recycle'})).entries.find(e=>e.path===state.path)
 let denied=await reader.request('tools/call',{name:'modmind_mobile_project',arguments:{operation:'restore_recycled',entryId:entry.id,confirmed:true}});assert.ok(denied.result.isError)
 await writer.tool({operation:'restore_recycled',entryId:entry.id,confirmed:true});assert.ok(await fs.stat(path.join(p.path,state.path)))
 const other=await call('create',{name:'其他隔离项目',namespace:'other_test',kind:'modpack'})
 const otherRecovery=await complete(await call('project',{operation:'snapshot',projectId:other.id,label:'foreign point'}))
 const ownRecovery=await complete(await call('project',{operation:'snapshot',projectId:id,label:'batch point'}))
 assert.equal(ownRecovery.points.length,3)
 const [firstPoint, secondPoint, retained]=ownRecovery.points.map(value=>value.id)
 const foreign=otherRecovery.points[0].id
 const removeArgs={operation:'remove_snapshots',snapshotIds:[firstPoint,secondPoint],confirmed:true}
 const deniedBatch=await reader.request('tools/call',{name:'modmind_mobile_project',arguments:removeArgs})
 assert.ok(deniedBatch.result.isError)
 await assert.rejects(complete(await writer.tool({...removeArgs,snapshotIds:[firstPoint,foreign]})),/不属于/)
 assert.equal((await writer.tool({operation:'snapshots'})).points.length,3)
 const blockedPending=path.join(root,'recovery','.pending-'+secondPoint)
 await fs.mkdir(blockedPending)
 await fs.writeFile(path.join(blockedPending,'occupied'),'simulated interrupted cleanup')
 assert.deepEqual(await complete(await writer.tool(removeArgs)),{removed:[firstPoint],retained:[secondPoint]})
 assert.ok((await writer.tool({operation:'snapshots'})).points.some(value=>value.id===secondPoint))
 await fs.rm(blockedPending,{recursive:true})
 assert.deepEqual(await complete(await writer.tool({...removeArgs,snapshotIds:[secondPoint]})),{removed:[secondPoint],retained:[]})
 assert.deepEqual((await writer.tool({operation:'snapshots'})).points.map(value=>value.id),[retained])
 assert.equal((await call('project',{operation:'snapshots',projectId:other.id})).points[0].id,foreign)
 assert.equal((await call('query',{operation:'read',projectId:id,path:rel})).content,'replacement')
 pass('actual MCP rejects a mixed-project batch and preserves a snapshot on filesystem failure until retry')
 const readToken=JSON.parse(await fs.readFile(readonly.configFile,'utf8')).token
 await call('project',{operation:'recycle',projectId:other.id},readToken,403);await call('recycle',{operation:'list'},readToken,403)
 await call('project',{operation:'remove_directory',projectId:id,path:state.path,revision:state.revision},token,400);pass('real MCP discovers directory operations, recycles/restores files, and rejects readonly, cross-project and unconfirmed writes')
 const largePath='overrides/large.txt',largeFile=path.join(p.path,largePath),first='a'.repeat(32767),second='😀'+'b'.repeat(32764),third='\r\n'+'内容\r\n'.repeat(27000)
 await fs.writeFile(largeFile,first+second+third)
 const segmentCall=(client,tool,input)=>client.request('tools/call',{name:'modmind_mobile_'+tool,arguments:input})
 const segmentResult=async(...args)=>{
   const {result}=await segmentCall(...args)
   assert.ok(!result.isError,JSON.stringify(result))
   return JSON.parse(result.content.find(v=>v.type==='text').text)
 }
 const page=(index,client=writer)=>segmentResult(client,'query',{operation:'read',path:largePath,segment:index})
 const firstPage=await page(0),secondPage=await page(1),thirdPage=await page(2,reader)
 assert.equal(firstPage.content,first);assert.equal(secondPage.content,second);assert.ok(thirdPage.content.startsWith('\r\n内容'))
 const edit={operation:'save',path:largePath,segment:1,content:'更新😀',revision:secondPage.revision}
 assert.ok((await segmentCall(reader,'write',edit)).result.isError)
 assert.ok((await segmentCall(writer,'write',{...edit,projectId:other.id})).result.isError)
 await segmentResult(writer,'write',edit)
 assert.equal(await fs.readFile(largeFile,'utf8'),first+'更新😀'+third)
 assert.ok((await segmentCall(writer,'write',edit)).result.isError)
 assert.equal(await fs.readFile(largeFile,'utf8'),first+'更新😀'+third)
 assert.ok((await segmentCall(writer,'write',{...edit,revision:(await page(1)).revision,content:'大'.repeat(23000)})).result.isError)
 const cancelledEdit=AbortSignal.abort(Error('测试取消'))
 await assert.rejects(backend.workspace.saveSegment(id,{...edit,revision:(await page(1)).revision},cancelledEdit),/abort|取消/i)
 assert.equal(await fs.readFile(largeFile,'utf8'),first+'更新😀'+third)
 await assert.rejects(fs.stat(path.join(root,'text-edit.pending')),{code:'ENOENT'})
 const jsonPath='overrides/large.json';await fs.writeFile(path.join(p.path,jsonPath),JSON.stringify({value:'a'.repeat(270000)}))
 const json=await segmentResult(writer,'query',{operation:'read',path:jsonPath,segment:0})
 assert.match(json.segment.reason,/仅支持分段查看/)
 assert.ok((await segmentCall(writer,'write',{...edit,path:jsonPath,segment:0,revision:json.revision})).result.isError)
 pass('real MCP edits bounded UTF-8 segments with intact CRLF and neighboring bytes; rejects stale, oversized, readonly and cross-project changes')
 const conversations=[];for(let n=0;n<100;n++)conversations.push(await call('ai',{operation:'create',projectId:id,surface:n%2?'workspace':'inspiration'}))
 await call('ai',{operation:'create',projectId:id,surface:'workspace'},token,400)
 await call('ai',{operation:'delete',projectId:id,conversationId:conversations[0].id},token,400)
 await call('ai',{operation:'delete',projectId:other.id,conversationId:conversations[0].id,confirmed:true},token,400)
 await call('ai',{operation:'delete',projectId:id,conversationId:conversations[0].id,confirmed:true});assert.equal((await call('ai',{operation:'list',projectId:id,surface:'inspiration'})).total,99)
 await call('ai',{operation:'create',projectId:id,surface:'workspace'});pass('100-conversation capacity spans both surfaces and confirmed deletion permits creating again')
 const ai=new MobileAi(backend.workspace,{},async()=>({}));ai.running={projectId:id,conversationId:conversations[1].id,controller:new AbortController()}
 await assert.rejects(ai.operate({operation:'delete',projectId:id,conversationId:conversations[1].id,confirmed:true}),/停止此对话/)
 await assert.rejects(ai.operate({operation:'rename',projectId:id,conversationId:conversations[1].id,title:'active rename'}),/结束后再重命名/)
 assert.equal((await call('ai',{operation:'list',projectId:id,surface:'workspace'})).conversations.find(item=>item.id===conversations[1].id).title,'新的对话')
 pass('running conversations cannot be deleted or renamed')
 await call('project',{operation:'delete',projectId:id,confirmed:true});assert.ok(!(await call('query',{operation:'projects'})).projects.some(v=>v.id===id))
 entry=(await call('recycle',{operation:'list'})).entries.find(v=>v.projectId===id)
 await call('recycle',{operation:'restore',entryId:entry.id,confirmed:true})
 assert.equal((await call('ai',{operation:'list',projectId:id,surface:'workspace'})).total,100);assert.ok((await call('project',{operation:'snapshots',projectId:id})).points.length>0);pass('whole-project restore preserves its identity, conversation association and recovery points')
 await call('project',{operation:'remove_directory',projectId:id,path:state.path,revision:state.revision,confirmed:true})
 entry=(await call('project',{operation:'recycle',projectId:id})).entries.find(v=>v.path===state.path)
 const metadata=path.join(root,'recycle',entry.id,'entry.json');await fs.writeFile(metadata,JSON.stringify({...entry,state:'prepared'}))
 const incomplete=path.join(root,'recycle',randomUUID());await fs.mkdir(incomplete);await fs.writeFile(path.join(incomplete,'entry.pending'),'{"id":')
 await new Promise(resolve=>backend.server.close(resolve));backend=await startMobileServer(options)
 await assert.rejects(fs.stat(incomplete),{code:'ENOENT'})
 assert.equal((await call('project',{operation:'recycle',projectId:id})).entries.find(v=>v.id===entry.id).state,'stored')
 await call('project',{operation:'purge_recycled',projectId:id,entryId:entry.id,confirmed:true});assert.ok(!(await call('project',{operation:'recycle',projectId:id})).entries.some(v=>v.id===entry.id));pass('restart reconciles a move interrupted before journal commit; permanent purge removes only the confirmed record')
 await call('project',{operation:'delete',projectId:other.id,confirmed:true});entry=(await call('recycle',{operation:'list'})).entries.find(v=>v.projectId===other.id)
 await call('recycle',{operation:'purge',entryId:entry.id},token,400);await call('recycle',{operation:'purge',entryId:entry.id,confirmed:true});assert.ok(!(await call('recycle',{operation:'list'})).entries.some(v=>v.id===entry.id));pass('project permanent deletion is separately confirmed and rereads reclaimed capacity')
 await fs.writeFile(path.join(output,'service.json'),JSON.stringify({checks,scope:'isolated backend and actual MCP stdio; no device or game verification',at:new Date().toISOString()},null,2))
}finally{for(const child of clients){child.stdin.end();child.kill()}backend.server.closeAllConnections();await new Promise(resolve=>backend.server.close(resolve))}
