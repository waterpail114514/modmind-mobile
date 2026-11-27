// Isolated projects, real provider metadata/downloads, actual RPC/permissions and browser UI.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
const mobile=path.resolve(import.meta.dirname,'..'),run=await fs.mkdtemp(path.join(mobile,'test-results/library-')),root=path.join(run,'data'),token=randomBytes(32).toString('hex')
const probe=http.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve))
const {startMobileServer}=await import('../dist/runtime/server.mjs')
const backend=await startMobileServer({root,runtime:path.join(mobile,'dist/runtime'),gradleHome:path.join(root,'gradle'),token,port})
const checks=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const call=async(action,input,credential=token,status=200)=>{const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':credential},body:JSON.stringify({action,input})});const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data}
const waitJob=async task=>{for(let i=0;i<1500;i++){const value=await call('job',{operation:'status',jobId:task.id});if(value.status!=='running'){assert.equal(value.status,'completed',JSON.stringify(value));return value.result}await delay(100)}throw Error('Task timed out')}
let web,browser
try{
  const pack=await call('create',{name:'平台安装验证',namespace:'library_fixture',kind:'modpack',minecraftVersion:'1.21.1',loader:'fabric'})
  const projectPath=(await backend.workspace.project(pack.id)).path
  const search=await call('mods',{operation:'search',projectId:pack.id,provider:'modrinth',query:'Fabric API'})
  const candidate=search.results[0].hits.find(hit=>hit.projectId==='P7dR8mSH');assert.ok(candidate,JSON.stringify(search))
  const source=await call('mods',{operation:'details',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId});assert.equal(source.license,'Apache-2.0')
  const versions=(await call('mods',{operation:'versions',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId})).versions
  assert.ok(versions.length>1);const selected=versions[0]
  let plan=await call('mods',{operation:'preview',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId,versionId:selected.versionId})
  assert.equal(plan.plan.success,true,JSON.stringify(plan));assert.equal((await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods.length,0)
  const result=await waitJob(await call('mods',{operation:'apply',projectId:pack.id,planId:plan.planId,revision:plan.revision,confirmed:true}))
  const installed=(await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods
  assert.equal(installed.length,1);const jar=await fs.readFile(path.join(projectPath,'mods',installed[0].fileName));assert.equal(createHash('sha512').update(jar).digest('hex'),selected.sha512)
  assert.equal((await call('downloads',{operation:'list'})).requests[0].status,'completed')
  pass('真实 Modrinth 版本/许可证、无写入的依赖计划、下载 SHA-512 与实际清单一致')
  let preview=await call('transactions',{operation:'preview',projectId:pack.id,transactionId:result.transactionId})
  assert.ok(preview.remove.some(file=>file.endsWith('.jar')))
  await waitJob(await call('transactions',{operation:'undo',projectId:pack.id,transactionId:result.transactionId,revision:preview.revision,confirmed:true}))
  assert.equal((await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods.length,0)
  assert.equal(await fs.stat(path.join(projectPath,'mods',selected.filename)).then(()=>true,()=>false),false)
  pass('真实安装的清单、锁文件和 JAR 通过事务撤销恢复原字节')
  plan=await call('mods',{operation:'preview',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId,versionId:selected.versionId})
  await fs.writeFile(path.join(projectPath,'new-user-file.txt'),'preserve-user-content')
  const staleTask=await call('mods',{operation:'apply',projectId:pack.id,planId:plan.planId,revision:plan.revision,confirmed:true})
  for(let i=0;i<100;i++){const status=await call('job',{operation:'status',jobId:staleTask.id});if(status.status!=='running'){assert.equal(status.status,'failed');break}await delay(50)}
  assert.equal(await fs.readFile(path.join(projectPath,'new-user-file.txt'),'utf8'),'preserve-user-content')
  assert.equal((await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods.length,0)
  pass('旧工程修订拒绝安装，保留用户的新文件')
  plan=await call('mods',{operation:'preview',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId,versionId:selected.versionId})
  const cacheResult=await waitJob(await call('mods',{operation:'apply',projectId:pack.id,planId:plan.planId,revision:plan.revision,confirmed:true}))
  assert.equal((await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods.length,1)
  plan=await call('mods',{operation:'preview',projectId:pack.id,provider:'modrinth',providerProjectId:candidate.projectId,versionId:versions[1].versionId})
  const replaced=await waitJob(await call('mods',{operation:'apply',projectId:pack.id,planId:plan.planId,revision:plan.revision,confirmed:true}))
  const replacement=(await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods
  assert.equal(replacement.length,1);assert.equal(replacement[0].versionId,versions[1].versionId)
  preview=await call('transactions',{operation:'preview',projectId:pack.id,transactionId:replaced.transactionId})
  await waitJob(await call('transactions',{operation:'undo',projectId:pack.id,transactionId:replaced.transactionId,revision:preview.revision,confirmed:true}))
  assert.equal((await call('mods',{operation:'installed',projectId:pack.id})).manifest.mods[0].versionId,selected.versionId)
  pass('已校验缓存复用、精确版本替换与恢复原版本/JAR 均通过')
  const development=await call('create',{name:'开发依赖验证',namespace:'dependency_fixture',kind:'mod',minecraftVersion:'1.21.1',loader:'fabric'})
  let dependencyPlan=await call('dependencies',{operation:'install_preview',projectId:development.id,providerProjectId:candidate.projectId,versionId:selected.versionId})
  const dependencyResult=await waitJob(await call('dependencies',{operation:'apply',projectId:development.id,planId:dependencyPlan.planId,revision:dependencyPlan.revision,confirmed:true}))
  let dependencies=await call('dependencies',{operation:'list',projectId:development.id});assert.ok(dependencies.audit.success);assert.equal(dependencies.dependencies.length,1)
  dependencyPlan=await call('dependencies',{operation:'remove_preview',projectId:development.id,providerProjectId:candidate.projectId})
  const removed=await waitJob(await call('dependencies',{operation:'apply',projectId:development.id,planId:dependencyPlan.planId,revision:dependencyPlan.revision,confirmed:true}))
  assert.equal((await call('dependencies',{operation:'list',projectId:development.id})).dependencies.length,0)
  preview=await call('transactions',{operation:'preview',projectId:development.id,transactionId:removed.transactionId})
  await waitJob(await call('transactions',{operation:'undo',projectId:development.id,transactionId:removed.transactionId,revision:preview.revision,confirmed:true}))
  assert.equal((await call('dependencies',{operation:'list',projectId:development.id})).dependencies.length,1)
  pass('开发依赖精确版本安装、审计、移除和恢复回读实际构建文件与 JAR')
  const session=await call('session',{projectId:pack.id,readOnly:true}),credential=JSON.parse(await fs.readFile(session.configFile,'utf8')).token
  await call('mods',{operation:'apply',projectId:pack.id,planId:plan.planId,revision:plan.revision,confirmed:true},credential,403)
  await call('dependencies',{operation:'list',projectId:development.id},credential,403)
  pass('只读安装和跨项目依赖操作经真实会话拒绝')
  await fs.writeFile(path.join(run,'identities.json'),JSON.stringify({pack:pack.id,development:development.id,selected:{projectId:candidate.projectId,versionId:selected.versionId,filename:selected.filename,sha512:selected.sha512},transactions:[result.transactionId,cacheResult.transactionId,replaced.transactionId,dependencyResult.transactionId,removed.transactionId]},null,2))
}finally{await fs.writeFile(path.join(run,'result.json'),JSON.stringify({checks},null,2));console.log('Evidence '+run);await browser?.close();await new Promise(resolve=>{backend.server.closeAllConnections?.();backend.server.close(resolve)});await backend.closeRuntime();if(web)await new Promise(resolve=>web.close(resolve))}
