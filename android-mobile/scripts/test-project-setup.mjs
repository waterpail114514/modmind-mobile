// Isolated projects, real provider metadata/downloads, actual RPC/permissions and browser UI.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {png} from './item-assets-fixture.mjs'
import {randomBytes,createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
const mobile=path.resolve(import.meta.dirname,'..'),run=await fs.mkdtemp(path.join(mobile,'test-results/setup-')),root=path.join(run,'data'),token=randomBytes(32).toString('hex')
const probe=http.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve))
const {startMobileServer}=await import('../dist/runtime/server.mjs')
const backend=await startMobileServer({root,runtime:path.join(mobile,'dist/runtime'),gradleHome:process.env.MODMIND_SETUP_GRADLE_CACHE||path.join(root,'gradle'),javaHome:process.env.JAVA_HOME,token,port})
const checks=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const call=async(action,input,credential=token,status=200)=>{const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':credential},body:JSON.stringify({action,input})});const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data}
const waitJob=async task=>{for(let i=0;i<1500;i++){const value=await call('job',{operation:'status',jobId:task.id});if(value.status!=='running'){assert.equal(value.status,'completed',JSON.stringify(value));return value.result}await delay(100)}throw Error('Task timed out')}

try{
  const project=await call('create',{name:'先聊后建验收',namespace:'setup_fixture',kind:'mod',draft:true})
  let current=await backend.workspace.project(project.id);assert.ok(current.mobileDraft)
  assert.deepEqual(await fs.readdir(current.path),['mobile.project.json'])
  const conversation=await call('ai',{operation:'create',projectId:project.id,surface:'inspiration'})
  await call('ai',{operation:'note_save',projectId:project.id,conversationId:conversation.id,scope:'task',title:'已确认需求',content:'保留对话与知识'})
  let plan=await call('setup',{operation:'initialize_preview',projectId:project.id,loader:'fabric',minecraftVersion:'1.21.1'})
  assert.ok(plan.files.some(file=>file.endsWith('ModMindEntry.java')))
  assert.deepEqual((await fs.readdir(current.path)).filter(v=>v!=='.modmind'),['mobile.project.json'])
  await waitJob(await call('setup',{operation:'initialize',projectId:project.id,loader:'fabric',minecraftVersion:'1.21.1',revision:plan.revision,confirmed:true}))
  current=await backend.workspace.project(project.id);assert.equal(current.mobileDraft,false)
  assert.equal((await call('ai',{operation:'notes',projectId:project.id,conversationId:conversation.id})).notes[0].content,'保留对话与知识')
  assert.equal((await call('ai',{operation:'read',projectId:project.id,conversationId:conversation.id})).id,conversation.id)
  pass('草稿不生成工程；初始化预览无写入，确认后同项目/对话/任务知识保留')
  const draft=await call('create',{name:'初始化冲突验证',namespace:'draft_collision',kind:'mod',draft:true}),directory=(await backend.workspace.project(draft.id)).path
  await fs.writeFile(path.join(directory,'build.gradle'),'user draft')
  await (async()=>{const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':token},body:JSON.stringify({action:'setup',input:{operation:'initialize_preview',projectId:draft.id}})});assert.equal(response.status,400)})()
  assert.equal(await fs.readFile(path.join(directory,'build.gradle'),'utf8'),'user draft')
  pass('初始化文件冲突保留用户草稿，当前草稿项目继续可读')
  await fs.writeFile(path.join(current.path,'coin.png'),png)
  let state=await call('project',{operation:'item_assets',projectId:project.id})
  const values=[{itemId:'coin',kind:'item',sourcePath:'coin.png',stackSize:64,durability:0},...['sword','pickaxe','axe','shovel','hoe'].map(kind=>({itemId:'sample_'+kind,kind,texture:'minecraft:item/iron_'+kind,stackSize:1,durability:250,tier:'iron',attackDamage:3,attackSpeed:-2.4})),...['helmet','chestplate','leggings','boots'].map(armorSlot=>({itemId:'sample_'+armorSlot,kind:'armor',armorSlot,armorMaterial:'iron',texture:'minecraft:item/iron_'+armorSlot,stackSize:1,durability:250}))]
  for(const value of values){state=await call('project',{operation:'item_asset_save',projectId:project.id,itemRevision:state.revision,mode:'create',chineseName:'样例'+value.itemId,englishName:'Sample '+value.itemId,...value});assert.deepEqual(state.evidence.diagnostics,[])}
  const before=await fs.readFile(path.join(current.path,'.modmind/item-editor.json'))
  state=await call('project',{operation:'item_asset_save',projectId:project.id,itemId:'coin',itemRevision:state.revision,mode:'update',chineseName:'铜币',englishName:'Copper Coin'})
  assert.equal(state.items.find(v=>v.id==='coin').name,'铜币')
  state=await call('project',{operation:'item_asset_remove',projectId:project.id,itemId:'coin',itemRevision:state.revision,confirmed:true});assert.equal(state.items.some(v=>v.id==='coin'),false)
  const receipt=(await call('transactions',{operation:'list',projectId:project.id})).transactions[0]
  const undo=await call('transactions',{operation:'preview',projectId:project.id,transactionId:receipt.id});assert.ok(undo.restore.includes('.modmind/item-editor.json'))
  await waitJob(await call('transactions',{operation:'undo',projectId:project.id,transactionId:receipt.id,revision:undo.revision,confirmed:true}))
  assert.equal((await call('project',{operation:'item_assets',projectId:project.id})).items.find(v=>v.id==='coin').name,'铜币')
  pass('普通物品 CRUD、五种工具与四种护甲逐项回读资源；删除恢复包含宿主物品元数据')
  plan=await call('setup',{operation:'namespace_preview',projectId:project.id,namespace:'migrated_fixture'})
  assert.ok(plan.files.some(v=>v.path==='.modmind/item-editor.json'))
  const migration=await waitJob(await call('setup',{operation:'namespace',projectId:project.id,namespace:'migrated_fixture',revision:plan.revision,confirmed:true}))
  const migrated=await backend.workspace.project(project.id);assert.equal(migrated.namespace,'migrated_fixture')
  assert.deepEqual((await call('project',{operation:'item_assets',projectId:project.id,itemId:'coin'})).evidence.diagnostics,[])
  assert.equal(await fs.stat(path.join(migrated.path,'src/main/java/dev/modmind/migrated_fixture/generated/ModMindItems.java')).then(()=>true,()=>false),true)
  pass('namespace 迁移回读真实注册类、资源路径、中英文语言键与模型引用')
  if(process.argv.includes('--build')){
    const task=await call('task',{operation:'build',projectId:project.id,offline:false})
    let result;for(let n=0;n<1800;n++){result=(await call('query',{operation:'tasks',projectId:project.id})).tasks.find(v=>v.id===task.id);if(result.status!=='running')break;await delay(500)}
    const log=await call('query',{operation:'task_log',projectId:project.id,taskId:task.id,page:0});await fs.writeFile(path.join(run,'build.json'),JSON.stringify({result,log},null,2));assert.equal(result.status,'completed',JSON.stringify(result));assert.ok(result.artifacts.some(v=>v.name.endsWith('.jar')))
    pass('包含普通物品、五种工具、四种护甲与迁移标识的真实 Fabric Gradle 构建通过')
  }
  const session=await call('session',{projectId:project.id,readOnly:true}),credential=JSON.parse(await fs.readFile(session.configFile,'utf8')).token
  await call('setup',{operation:'namespace',namespace:'forbidden_change',revision:plan.revision,confirmed:true},credential,403)
  await call('setup',{operation:'namespace_preview',projectId:draft.id,namespace:'forbidden_change'},credential,403)
  pass('只读迁移和跨项目设置均经真实会话拒绝')
}finally{await fs.writeFile(path.join(run,'result.json'),JSON.stringify({checks},null,2));console.log('Evidence '+run);await new Promise(resolve=>{backend.server.closeAllConnections?.();backend.server.close(resolve)});await backend.closeRuntime()}
