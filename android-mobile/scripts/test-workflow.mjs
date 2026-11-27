// Real Codex + stdio MCP, deterministic loopback model, isolated project and live mobile UI.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import {randomBytes} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {createRequire} from 'node:module'
const require=createRequire(import.meta.url)
const mobile=path.resolve(import.meta.dirname,'..'),run=await fs.mkdtemp(path.join(mobile,'test-results/workflow-'))
const codex=process.argv[2]
if(!codex)throw Error('Pass the existing local Codex executable')
process.env.MODMIND_CODEX_PATH=path.resolve(codex)
const token=randomBytes(32).toString('hex'),model='workflow-fixture',root=path.join(run,'data')
const listen=server=>new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>resolve(server.address().port))})
const close=server=>server&&new Promise(resolve=>{server.closeAllConnections?.();server.close(resolve)})
let backend,browser,web,providerFailure,sequence=0
const checks=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const question='请制作铜币，颜色为青绿色。'
const prompt='# 铜币\n\n创建青绿色铜币物品，保存源码和贴图，再构建并检查产物。'
let submission={prompt:{state:'ready',text:prompt},knowledge:[{title:'铜币颜色',content:'铜币使用青绿色。',sourceQuote:'颜色为青绿色',scope:'project'}],suggestions:[{text:'添加铜币配方',reason:'便于生存模式获得'}]}
const requests=[]
let imageReference
const mock=http.createServer(async(request,response)=>{
  try{
    if(request.url.endsWith('/models')){response.end(JSON.stringify({data:[{id:model,input_modalities:['text','image']}]}));return}
    const chunks=[];for await(const chunk of request)chunks.push(chunk)
    const body=JSON.parse(Buffer.concat(chunks))
    if(body.stream===false){response.setHeader('content-type','application/json');response.end(JSON.stringify({choices:[{message:{content:'铜币方案'}}],status:'completed',output_text:'铜币方案'}));return}
    const tools=(body.tools??[]).flatMap(tool=>tool.type==='namespace'?(tool.tools??[]).map(child=>({...child,namespace:tool.name})):[tool])
    const input=body.input??[],start=input.findLastIndex(item=>item.role==='user')
    const outputs=input.slice(start+1).filter(item=>item.type==='function_call_output')
    const tool=tools.find(tool=>tool.name?.endsWith('modmind_mobile_inspiration'))
    assert.ok(tool,'actual MCP tool discovery')
    assert.ok(!tools.some(tool=>tool.name?.endsWith('modmind_mobile_write')),'inspiration is read-only')
    assert.ok(JSON.stringify(body).includes(question))
    const id=++sequence
    requests.push({model:body.model,receivedResults:outputs.length,tools:tools.map(tool=>tool.name)})
    if(outputs.length>=2)assert.match(JSON.stringify(outputs),/registered/)
    const imageCount=(JSON.stringify(body.input).match(/data:image\/png;base64/g)??[]).length
    assert.ok(imageCount>=1,'actual visual input is present in the model request')
    if(outputs.length===1)assert.ok(imageCount>=2,'MCP image result also enters the real model request')
    const selected=outputs.length===0?tools.find(tool=>tool.name?.endsWith('modmind_mobile_attachments')):tool
    const args=outputs.length===0?{operation:'image',path:imageReference.path,revision:imageReference.revision}:{operation:'submit',submission}
    const item=outputs.length>=2?{type:'message',role:'assistant',id:'msg_'+id,phase:'final_answer',content:[{type:'output_text',text:'已整理铜币方案，请查看制作提示词。'}]}:{type:'function_call',id:'function-'+id,call_id:'call-'+id,name:selected.name,...(selected.namespace?{namespace:selected.namespace}:{}),arguments:JSON.stringify(args)}
    response.writeHead(200,{'content-type':'text/event-stream'})
    const emit=event=>response.write('data: '+JSON.stringify(event)+'\n\n')
    emit({type:'response.created',response:{id:'resp-'+id,status:'in_progress'}})
    emit({type:'response.output_item.done',item})
    emit({type:'response.completed',response:{id:'resp-'+id,status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}})
    response.end()
  }catch(error){providerFailure??=error;response.writeHead(400).end(JSON.stringify({error:{message:'Fixture assertion: '+error.message}}))}
})
try{
  const providerPort=await listen(mock)
  const {startMobileServer}=await import('../dist/runtime/server.mjs')
  backend=await startMobileServer({root,runtime:path.join(mobile,'dist/runtime'),gradleHome:path.join(root,'gradle'),token,port:0})
  const port=backend.server.address().port
  const call=async(action,input,{status=200,credential=token}={})=>{
    const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':credential},body:JSON.stringify({action,input})})
    const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data
  }
  // MCP config uses the supplied port, so start with a known free port.
  await close(backend.server);await backend.closeRuntime()
  backend=await startMobileServer({root,runtime:path.join(mobile,'dist/runtime'),gradleHome:path.join(root,'gradle'),token,port})
  const project=await call('create',{name:'灵感链路验证',namespace:'workflow_fixture',kind:'mod'})
  const projectPath=(await backend.workspace.project(project.id)).path
  const references=path.join(projectPath,'references');await fs.mkdir(references)
  const {PNG}=require('pngjs'),png=new PNG({width:2,height:2});png.data.fill(127)
  await fs.writeFile(path.join(references,'ref.png'),PNG.sync.write(png))
  const fixtures=path.resolve(mobile,'../src/main/__fixtures__/documents')
  for(const name of ['text-and-empty.pdf','paragraphs-table.docx','encrypted.pdf'])await fs.copyFile(path.join(fixtures,name),path.join(references,name))
  await fs.writeFile(path.join(references,'.env.local'),'PRIVATE_ATTACHMENT_SECRET')
  const folder=await call('attachments',{operation:'preview',projectId:project.id,path:'references'})
  assert.ok(!folder.preview.includes('.env.local'))
  await call('attachments',{operation:'preview',projectId:project.id,path:'../account.json'},{status:400})
  const docx=await call('attachments',{operation:'document',projectId:project.id,path:'references/paragraphs-table.docx',maxChars:6})
  assert.equal(docx.content,'阅读答案 &');assert.equal(docx.next.offset,6)
  const pdf=await call('attachments',{operation:'document',projectId:project.id,path:'references/text-and-empty.pdf'})
  assert.equal(pdf.totalPages,3);assert.ok(pdf.content.length>0)
  const emptyPdf=await call('attachments',{operation:'document',projectId:project.id,path:'references/text-and-empty.pdf',page:2,revision:pdf.revision})
  assert.equal(emptyPdf.status,'no-extractable-text')
  await call('attachments',{operation:'document',projectId:project.id,path:'references/encrypted.pdf'},{status:400})
  imageReference=await call('attachments',{operation:'preview',projectId:project.id,path:'references/ref.png'})
  pass('PDF/DOCX 离线正文分页、空页、加密文档和排除凭据的文件夹预览均核对')
  const conversation=await call('ai',{operation:'create',projectId:project.id,surface:'inspiration'})
  await call('account',{operation:'configure',baseUrl:`http://127.0.0.1:${providerPort}/v1`,apiKey:'local-fixture-key',model})
  await call('ai',{operation:'send',projectId:project.id,conversationId:conversation.id,content:question,features:{autoSaveKnowledge:false},attachments:[{path:imageReference.path,kind:imageReference.kind,revision:imageReference.revision}]})
  let document
  for(let i=0;i<600;i++){
    document=await call('ai',{operation:'read',projectId:project.id,conversationId:conversation.id})
    if(!document.running)break
    await delay(100)
  }
  assert.equal(document.running,false,JSON.stringify(document.events).slice(-3000))
  assert.ifError(providerFailure)
  assert.ok(document.events.some(event=>event.payload.kind==='answer'),JSON.stringify(document.events).slice(-5000))
  const turnId=document.events.find(event=>event.kind==='user').turnId
  const identity={projectId:project.id,conversationId:conversation.id,turnId,generation:document.generation}
  const read=()=>call('ai',{operation:'workflow_read',...identity})
  let artifact=await read()
  assert.equal(artifact.finalized,true)
  assert.equal(artifact.workflow.prompt.text,prompt)
  assert.equal(artifact.knowledge.status,'pending')
  assert.deepEqual((await call('ai',{operation:'notes',projectId:project.id})).notes,[])
  pass('真实 Codex 发现并调用产物工具，提示词和待确认知识按本轮身份持久保存')
  assert.equal((await call('account',{operation:'vision',scope:'inspiration'})).status,'supported')
  pass('实际 PNG 附件和受限 MCP 读图结果均进入真实 Codex 模型请求')
  const {chromium}=require('playwright')
  web=http.createServer(async(request,response)=>{
    try{const file=path.resolve(mobile,'dist/web','.'+(request.url==='/'?'/index.html':new URL(request.url,'http://localhost').pathname));if(!file.startsWith(path.join(mobile,'dist/web')+path.sep))throw Error('path');const target=request.url==='/'?path.join(mobile,'dist/web/index.html'):file;response.setHeader('content-type',({'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png'})[path.extname(target)]??'application/octet-stream');response.end(await fs.readFile(target))}catch{response.writeHead(404).end()}
  })
  const webPort=await listen(web)
  browser=await chromium.launch()
  const page=await browser.newPage({viewport:{width:320,height:700},isMobile:true,hasTouch:true})
  const errors=[];page.on('pageerror',e=>errors.push(e.message))
  await page.exposeFunction('__fixture',async(method,input)=>method==='rpc'?call(input.action,input.input):{connected:true,bundled:true})
  await page.addInitScript(({projectId,conversationId})=>{
    if(!localStorage.getItem('modmind.mobile.project'))localStorage.setItem('modmind.mobile.project',projectId)
    if(!localStorage.getItem('modmind.mobile.surface'))localStorage.setItem('modmind.mobile.surface','inspiration')
    if(!localStorage.getItem('modmind.mobile.active'))localStorage.setItem('modmind.mobile.active',JSON.stringify([{key:projectId+':inspiration',id:conversationId}]))
    window.ModMindNative={invoke(id,method,input){void window.__fixture(method,JSON.parse(input)).then(value=>window.__modmindReply(id,{ok:true,value}),e=>window.__modmindReply(id,{ok:false,error:{message:e.message}}))}}
  },{projectId:project.id,conversationId:conversation.id})
  const button=name=>page.getByRole('button',{name,exact:true})
  await page.goto(`http://127.0.0.1:${webPort}`)
  await page.getByRole('region',{name:'制作提示词'}).waitFor({timeout:20000})
  await button('编辑提示词').tap()
  await page.getByLabel('编辑制作提示词').fill(prompt+'\n保留已有文件。')
  await button('保存编辑').tap();await button('编辑提示词').waitFor()
  assert.match((await read()).promptEdit,/保留已有文件/)
  await page.screenshot({path:path.join(run,'prompt-320.png')})
  await button('知识更新 · 1').tap();await button('确认保存知识').tap()
  await page.getByText('已保存',{exact:true}).first().waitFor()
  await button('关闭知识更新').tap()
  assert.equal((await call('ai',{operation:'notes',projectId:project.id})).notes[0].content,'铜币使用青绿色。')
  await button('撤销保存').tap()
  await page.getByText('已撤销',{exact:true}).waitFor()
  assert.deepEqual((await call('ai',{operation:'notes',projectId:project.id})).notes,[])
  pass('320px 实际界面编辑提示词、预览原文、确认保存及撤销均回读业务结果')
  await button('交给工作台').tap()
  await page.waitForFunction(()=>document.querySelector('[aria-label="AI 消息"]').value.includes('保留已有文件'))
  assert.equal(await page.getByLabel('AI 消息').inputValue(),prompt+'\n保留已有文件。')
  assert.equal((await call('ai',{operation:'list',projectId:project.id,surface:'workspace'})).conversations.length,0,'handoff fills draft without silently executing')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
  await page.screenshot({path:path.join(run,'handoff-320.png')})
  const beforeReload=await page.evaluate(()=>({surface:localStorage.getItem('modmind.mobile.surface'),drafts:localStorage.getItem('modmind.mobile.messages')}))
  await page.reload();await page.waitForFunction(()=>document.querySelector('[aria-label="AI 消息"]')?.value.includes('保留已有文件'),{},{timeout:10000}).catch(async()=>{throw Error(JSON.stringify({beforeReload,after:await page.evaluate(()=>({surface:localStorage.getItem('modmind.mobile.surface'),drafts:localStorage.getItem('modmind.mobile.messages')}))}))});assert.equal(await page.getByLabel('AI 消息').inputValue(),prompt+'\n保留已有文件。')
  pass('交给同项目工作台保留可编辑草稿，重载后回读一致')
  artifact=await read()
  await call('ai',{operation:'workflow_edit',...identity,revision:'stale',text:'错误版本'},{status:400})
  assert.match((await read()).promptEdit,/保留已有文件/)
  await call('ai',{operation:'workflow_read',...identity,turnId:randomBytes(16).toString('hex')},{status:400})
  const other=await call('create',{name:'隔离工程',namespace:'workflow_other',kind:'mod'})
  await call('ai',{operation:'workflow_read',...identity,projectId:other.id},{status:400})

  const waitJob=async job=>{for(let n=0;n<300;n++){const value=await call('job',{operation:'status',jobId:job.id});if(value.status!=='running')return value;await delay(50)}throw Error('job did not settle')}
  let command=await waitJob(await call('command',{operation:'run',projectId:project.id,script:"require('node:fs').writeFileSync('command-result.txt','bounded-node-ok');console.log('node-ok')",confirmed:true}))
  assert.equal(command.status,'completed');assert.equal(command.result.exitCode,0)
  assert.equal(await fs.readFile(path.join(projectPath,'command-result.txt'),'utf8'),'bounded-node-ok')
  const original=await call('query',{operation:'read',projectId:project.id,path:'command-result.txt'})
  await call('command',{operation:'patch',projectId:project.id,path:'command-result.txt',revision:original.revision,before:'bounded-node-ok',after:'patched-node-ok',confirmed:true})
  assert.equal(await fs.readFile(path.join(projectPath,'command-result.txt'),'utf8'),'patched-node-ok')
  command=await waitJob(await call('command',{operation:'run',projectId:project.id,script:"require('node:fs').writeFileSync('../outside.txt','escape')",confirmed:true}))
  assert.notEqual(command.result.exitCode,0);assert.equal(await fs.stat(path.join(projectPath,'../outside.txt')).then(()=>true,()=>false),false)
  pass('原生 Node 权限进程实际写入、补丁、越界写入拒绝和有限输出均回读')
  await call('bridge',{operation:'toggle',enabled:true})
  const bridge=await call('bridge',{operation:'create',projectId:project.id,readOnly:true,confirmed:true})
  const config=bridge.config.mcpServers.modmind
  const {spawn}=await import('node:child_process')
  const client=spawn(process.execPath,config.args,{env:{...process.env,...config.env},stdio:['pipe','pipe','pipe'],windowsHide:true})
  const {createInterface}=await import('node:readline'),lines=createInterface({input:client.stdout})
  const pending=new Map();lines.on('line',line=>{const value=JSON.parse(line);pending.get(value.id)?.(value);pending.delete(value.id)})
  let rpcId=0
  const clientCall=async(method,params)=>{const id=++rpcId;const result=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP response timeout'))},15000);pending.set(id,value=>{clearTimeout(timer);resolve(value)})});client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');return result}
  try{
    const tools=(await clientCall('tools/list',{})).result.tools
    assert.ok(tools.some(tool=>tool.name==='modmind_mobile_capacity'))
    assert.ok(!tools.some(tool=>tool.name==='modmind_mobile_command'))
    let response=await clientCall('tools/call',{name:'modmind_mobile_query',arguments:{operation:'files'}})
    assert.ok(response.result,JSON.stringify(response))
    response=await clientCall('tools/call',{name:'modmind_mobile_query',arguments:{operation:'files',projectId:other.id}})
    assert.ok(response.error)
    await call('bridge',{operation:'revoke',sessionId:bridge.sessionId})
    assert.ok((await clientCall('tools/list',{})).error)
  }finally{client.stdin.end();lines.close();client.kill()}
  await call('bridge',{operation:'toggle',enabled:false})
  pass('便携 stdio MCP 客户端实际发现与读取，跨项目拒绝、撤销和桥关闭生效')
  const agentSource=String.raw`import readline from 'node:readline';for await(const line of readline.createInterface({input:process.stdin})){const input=JSON.parse(line);if(input.protocol!=='modmind-jsonl-v1')throw Error('protocol');const call=async(action,value)=>{const response=await fetch(input.mcp.endpoint,{method:'POST',headers:{'content-type':'application/json','x-modmind-token':input.mcp.token},body:JSON.stringify({action,input:value})});if(!response.ok)throw Error('MCP access '+response.status);return response.json()};await call('feature_tool_call',{tool:'modmind_mobile_query',input:{operation:'files'}});if(input.prompt.includes('DELEGATED_WRITE')){await new Promise(r=>setTimeout(r,1500));const discovery=await call('feature_plugin_availability',{});if(discovery.tools.some(v=>v.name==='modmind_mobile_delegations'))throw Error('recursive delegation exposed');await call('feature_tool_call',{tool:'modmind_mobile_write',input:{operation:'save',path:'delegated-result.txt',revision:null,content:'delegated-mcp-bytes'}})}console.log(JSON.stringify({type:'answer',content:'external-agent-mcp-ok'}));break}`
  await fs.writeFile(path.join(projectPath,'fixture-agent.mjs'),agentSource)
  const inspected=await call('agents',{operation:'inspect',projectId:project.id,path:'fixture-agent.mjs'})
  const agent=await call('agents',{operation:'install',projectId:project.id,path:'fixture-agent.mjs',sha256:inspected.sha256,name:'隔离测试 Agent',confirmed:true})
  await call('ai',{operation:'send',projectId:project.id,conversationId:conversation.id,content:'读取当前项目状态',engine:'external:'+agent.id})
  for(let n=0;n<300;n++){document=await call('ai',{operation:'read',projectId:project.id,conversationId:conversation.id});if(!document.running)break;await delay(50)}
  assert.ok(document.events.some(event=>event.payload?.content==='external-agent-mcp-ok'),JSON.stringify(document.events).slice(-2000))

  let delegationPlan=await call('delegations',{operation:'preview',projectId:project.id,targetProjectId:other.id})
  const delegation=await call('delegations',{operation:'start',projectId:project.id,targetProjectId:other.id,prompt:'DELEGATED_WRITE 修改独立副本',revision:delegationPlan.inputRevision,engine:'external:'+agent.id,confirmed:true})
  await call('ai',{operation:'send',projectId:project.id,conversationId:conversation.id,content:'并行读取当前项目状态',engine:'external:'+agent.id})
  assert.equal((await call('capacity',{operation:'status'})).active.filter(v=>v.kind==='ai').length,2)
  let task;for(let n=0;n<300;n++){task=(await call('delegations',{operation:'list',projectId:project.id})).tasks.find(v=>v.id===delegation.id);if(task.status!=='running')break;await delay(50)}
  assert.equal(task.status,'completed',JSON.stringify(task))
  const originalTarget=(await backend.workspace.project(other.id)).path
  assert.equal(await fs.stat(path.join(originalTarget,'delegated-result.txt')).then(()=>true,()=>false),false)
  let delivery=await call('delegations',{operation:'changes',projectId:project.id,taskId:delegation.id});assert.ok(delivery.files.some(v=>v.path==='delegated-result.txt'&&v.kind==='add'))
  const merged=await waitJob(await call('delegations',{operation:'apply',projectId:project.id,taskId:delegation.id,revision:delivery.revision,childRevision:delivery.childRevision,confirmed:true}));assert.equal(merged.status,'completed',JSON.stringify(merged))
  assert.equal(await fs.readFile(path.join(originalTarget,'delegated-result.txt'),'utf8'),'delegated-mcp-bytes')
  const repeated=await waitJob(await call('delegations',{operation:'apply',projectId:project.id,taskId:delegation.id,revision:delivery.revision,childRevision:delivery.childRevision,confirmed:true}));assert.equal(repeated.result.transactionId,merged.result.transactionId)
  const restore=await call('transactions',{operation:'preview',projectId:other.id,transactionId:merged.result.transactionId})
  await waitJob(await call('transactions',{operation:'undo',projectId:other.id,transactionId:merged.result.transactionId,revision:restore.revision,confirmed:true}))
  assert.equal(await fs.stat(path.join(originalTarget,'delegated-result.txt')).then(()=>true,()=>false),false)
  pass('跨项目真实子 Agent 通过 MCP 写副本，双 AI 容量并行、递归权限隐藏、交付审核/幂等合入/事务恢复均验证')

  const pack=await call('create',{name:'委派模块验证',namespace:'delegation_pack',kind:'modpack',minecraftVersion:'1.21.1',loader:'fabric'});await call('project',{operation:'module_create',projectId:pack.id,name:'被委派模块',namespace:'delegated_module',side:'both'});
  const modulePlan=await call('delegations',{operation:'preview',projectId:project.id,targetProjectId:pack.id,module:'delegated_module'});const moduleTask=await call('delegations',{operation:'start',projectId:project.id,targetProjectId:pack.id,module:'delegated_module',prompt:'DELEGATED_WRITE 模块内容',revision:modulePlan.inputRevision,engine:'external:'+agent.id,confirmed:true});let moduleStatus;for(let n=0;n<300;n++){moduleStatus=(await call('delegations',{operation:'list',projectId:project.id})).tasks.find(v=>v.id===moduleTask.id);if(moduleStatus.status!=='running')break;await delay(50)}assert.equal(moduleStatus.status,'completed',JSON.stringify(moduleStatus));const moduleDelivery=await call('delegations',{operation:'changes',projectId:project.id,taskId:moduleTask.id});assert.ok(moduleDelivery.files.some(v=>v.path==='modules/delegated_module/delegated-result.txt'));await waitJob(await call('delegations',{operation:'apply',projectId:project.id,taskId:moduleTask.id,revision:moduleDelivery.revision,childRevision:moduleDelivery.childRevision,confirmed:true}));assert.equal(await fs.readFile(path.join((await backend.workspace.project(pack.id)).path,'modules/delegated_module/delegated-result.txt'),'utf8'),'delegated-mcp-bytes');
  const cancelPlan=await call('delegations',{operation:'preview',projectId:project.id,targetProjectId:other.id});const cancelledChild=await call('delegations',{operation:'start',projectId:project.id,targetProjectId:other.id,prompt:'DELEGATED_WRITE 取消前保留副本',revision:cancelPlan.inputRevision,engine:'external:'+agent.id,confirmed:true});await call('delegations',{operation:'cancel',projectId:project.id,taskId:cancelledChild.id});assert.equal((await call('delegations',{operation:'list',projectId:project.id})).tasks.find(v=>v.id===cancelledChild.id).status,'cancelled');assert.equal(await fs.stat(path.join(originalTarget,'delegated-result.txt')).then(()=>true,()=>false),false);
  pass('真实模块委派按模块路径合入；取消子进程保留副本且原目标无半成品')
  await call('agents',{operation:'remove',agentId:agent.id,confirmed:true})
  assert.ok(!(await call('agents',{operation:'list'})).agents.some(value=>value.id===agent.id))
  assert.equal((await call('capacity',{operation:'status'})).active.length,0)
  pass('兼容 Node Agent 来源预检、摘要安装、更换执行、真实 MCP 查询与移除均通过')


  submission={prompt:{state:'draft',text:'等待确认玩法',blockingQuestionIds:['currency']},questions:[{id:'currency',text:'用于哪种玩法？',blocking:true,options:[{id:'trade',label:'交易货币'},{id:'collect',label:'收集物'}]}],suggestions:[{id:'recipe',text:'增加配方',reason:'生存模式可获取'}],knowledge:[{title:'本任务颜色',content:'铜币使用青绿色',sourceQuote:'颜色为青绿色',scope:'task'}]}
  const sdkConversation=await call('ai',{operation:'create',projectId:project.id,surface:'inspiration'})
  const sdkTurn=await call('ai',{operation:'send',projectId:project.id,conversationId:sdkConversation.id,content:question,engine:'codex-sdk',features:{autoSaveKnowledge:true},attachments:[{path:imageReference.path,kind:imageReference.kind,revision:imageReference.revision}]})
  let sdkDocument;for(let n=0;n<400;n++){sdkDocument=await call('ai',{operation:'read',projectId:project.id,conversationId:sdkConversation.id});if(!sdkDocument.running)break;await delay(50)}
  const sdkIdentity={projectId:project.id,conversationId:sdkConversation.id,turnId:sdkTurn.turnId,generation:0}
  let sdkArtifact=await call('ai',{operation:'workflow_read',...sdkIdentity});assert.equal(sdkArtifact.finalized,true,JSON.stringify(sdkDocument.events).slice(-2000));assert.equal(sdkArtifact.knowledge.status,'saved')
  assert.equal((await call('ai',{operation:'notes',projectId:project.id,conversationId:sdkConversation.id})).notes.filter(v=>v.scope==='task').length,1)
  assert.equal((await call('ai',{operation:'notes',projectId:project.id,conversationId:conversation.id})).notes.filter(v=>v.scope==='task').length,0)
  await call('ai',{operation:'workflow_handoff',...sdkIdentity,revision:sdkArtifact.revision},{status:400})
  await page.evaluate(({id,conversation})=>{localStorage.setItem('modmind.mobile.surface','inspiration');localStorage.setItem('modmind.mobile.active',JSON.stringify([{key:id+':inspiration',id:conversation}]))},{id:project.id,conversation:sdkConversation.id});await page.reload();await page.getByRole('button',{name:'交易货币',exact:true}).waitFor();await page.getByRole('button',{name:'交易货币',exact:true}).click();assert.equal(await page.getByRole('button',{name:'交易货币',exact:true}).getAttribute('aria-pressed'),'true');assert.equal(await page.getByLabel('用于哪种玩法？',{exact:true}).inputValue(),'交易货币');assert.equal(await page.getByRole('button',{name:'交给工作台',exact:true}).isDisabled(),true);await page.screenshot({path:path.join(run,'questions-320.png')})
  sdkArtifact=await call('ai',{operation:'workflow_answer',...sdkIdentity,revision:sdkArtifact.revision,answers:{currency:'交易货币'}})
  assert.equal((await call('ai',{operation:'workflow_read',...sdkIdentity})).answers.currency,'交易货币')
  sdkArtifact=await call('ai',{operation:'workflow_adopt',...sdkIdentity,revision:sdkArtifact.revision,suggestionId:'recipe'});assert.deepEqual(sdkArtifact.adopted,['recipe'])
  await call('ai',{operation:'workflow_commit',...sdkIdentity,revision:sdkArtifact.revision,undo:true})
  assert.equal((await call('ai',{operation:'notes',projectId:project.id,conversationId:sdkConversation.id})).notes.filter(v=>v.scope==='task').length,0)
  await call('ai',{operation:'history_entry',...sdkIdentity,hidden:true});assert.deepEqual((await call('ai',{operation:'read',projectId:project.id,conversationId:sdkConversation.id})).hiddenTurns,[sdkTurn.turnId])
  await call('ai',{operation:'history_entry',...sdkIdentity,hidden:false});assert.deepEqual((await call('ai',{operation:'read',projectId:project.id,conversationId:sdkConversation.id})).hiddenTurns,[])
  pass('真实 SDK 执行引擎、问题选项回读、阻塞交接、建议采纳、任务知识隔离/自动保存/撤销及历史收起恢复均验证')
  assert.deepEqual(errors,[])
  pass('旧修订、伪造轮次及跨项目身份被拒绝且现有内容保留')
}finally{
  await fs.writeFile(path.join(run,'result.json'),JSON.stringify({checks,requests,providerFailure:providerFailure?.message},null,2))
  console.log('Evidence '+run)
  await browser?.close();await close(web);await close(backend?.server);await backend?.closeRuntime();await close(mock)
}
