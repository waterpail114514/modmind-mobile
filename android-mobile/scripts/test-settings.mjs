import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import readline from 'node:readline'
import {buffer} from 'node:stream/consumers'
import {ZipFile} from 'yazl'
const root=path.resolve(import.meta.dirname,'..'),require=createRequire(path.resolve(root,'../package.json'))
const {startMobileServer}=await import('../dist/runtime/server.mjs'),folder=await fs.mkdtemp(path.join(root,'test-results/settings-')),token='e'.repeat(64),port=20096
const backend=await startMobileServer({root:folder,runtime:path.join(root,'dist/runtime'),gradleHome:folder+'/gradle',token,port})
const checks=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const request=async(action,input,credential=token,expected=200,signal)=>{const r=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':credential},body:JSON.stringify({action,input}),signal});const v=await r.json();assert.equal(r.status,expected,JSON.stringify(v));return v}
const call=(action,input)=>request(action,input)
try{
 const mod=await call('create',{name:'设置验证',namespace:'settings_qa',kind:'mod'}),readonly=await call('session',{projectId:mod.id,readOnly:true}),reader=JSON.parse(await fs.readFile(readonly.configFile,'utf8'))
 let settings=await call('settings',{operation:'read'});const previous=settings
 settings=await call('settings',{operation:'save',revision:settings.revision,patch:{theme:'dark',themePreset:'sage',fontScale:110,workspacePrompt:'保留中文输出，严格检查实际结果。',approvalMode:'manual'}})
 assert.equal(settings.theme,'dark');assert.equal(JSON.parse(await fs.readFile(folder+'/preferences.json','utf8')).fontScale,110)
 await request('settings',{operation:'save',revision:previous.revision,patch:{theme:'light'}},token,400)
 await request('settings',{operation:'save',revision:settings.revision,patch:{fontScale:900}},token,400)
 await request('settings',{operation:'read'},reader.token,403)
 pass('Settings save atomically, survive readback, reject stale/invalid values and stay private from MCP')
 assert.equal(settings.acceptMinecraftEula,true)
 settings=await call('settings',{operation:'save',revision:settings.revision,patch:{acceptMinecraftEula:false}})
 const denied=await request('task',{projectId:mod.id,operation:'server_start',acceptEula:true},token,403)
 assert.match(denied.error.message,/Minecraft EULA/)
 settings=await call('settings',{operation:'save',revision:settings.revision,patch:{acceptMinecraftEula:true}})
 pass('Minecraft EULA follows the desktop default and honors a saved opt-out before starting a server')
 const defaults=await call('settings',{operation:'defaults'}),bundle=JSON.parse(await fs.readFile(root+'/dist/runtime/desktop-ai.json','utf8'))
 const {sha256,...payload}=bundle
 assert.equal(defaults.sourceHash,createHash('sha256').update(JSON.stringify(payload)).digest('hex'))
 assert.equal(defaults.sourceFormat,1)
 assert.equal(defaults.source,'ModMind 共享工作台规则')
 const imported={...mod,kind:'mod',loader:'forge',minecraftVersion:'1.20.1'}
 const prompt=await backend.skills.prompt(imported,'workspace','fixture-model')
 assert.ok(prompt.includes('existing forge 1.20.1 project'))
 assert.ok(prompt.includes(sha256)&&prompt.includes('server_profiles')&&prompt.includes('历史消息仅供参考'))
 assert.equal(defaults.prompts.request,bundle.prompts.request);assert.ok(defaults.prompts.request.includes('用户要求制作'));assert.ok(defaults.prompts.skillPolicy.includes('只读取选中的 SKILL.md'))
 const list=await call('skills',{operation:'list'});assert.equal(list.skills.filter(s=>s.builtin).length,17)
 const read=await request('skills',{operation:'read',name:'minecraft-build-repair'},reader.token,400) // Not enabled on inspiration.
 const builtin=await call('skills',{operation:'read',name:'minecraft-build-repair'});assert.equal(builtin.content,await fs.readFile(path.join(root,'../resources/codex-skills/minecraft-build-repair/SKILL.md'),'utf8'))
 await request('skills',{operation:'read',name:'minecraft-build-repair',path:'../../account.json'},token,400)
 pass('Desktop prompts and all 17 original skills are bundled verbatim; mode routing and resource boundaries hold')
 const content='---\nname: phone-custom\ndescription: 手机验证规则\n---\n\n仅按当前任务验证实际文件。'
 const user=await call('skills',{operation:'save',content});assert.equal(user.enabled,true)
 await fs.writeFile(path.join(folder,'user-skills/phone-custom/reference.md'),'参考资料')
 const ref=await call('skills',{operation:'read',name:user.name,path:'reference.md'});assert.equal(ref.content,'参考资料')
 await call('skills',{operation:'enable',name:user.name,enabled:false})
 assert.ok(!(await backend.skills.list('mod','workspace')).skills.some(s=>s.name===user.name))
 await request('skills',{operation:'save',name:user.name,revision:'stale',content},token,400)
 await request('skills',{operation:'save',content},reader.token,403)
 pass('User Skills share desktop parsing, revision conflicts, reference reading, enable/disable and readonly management boundaries')
 const uploadSkill=async(name,files,credential=token,expected=200)=>{
   const zip=new ZipFile()
   for(const [entry,text,options] of files)zip.addBuffer(Buffer.from(text),entry,options)
   zip.end()
   const bytes=await buffer(zip.outputStream)
   const response=await fetch('http://127.0.0.1:'+port+'/skill-import?kind=file&name='+encodeURIComponent(name),{method:'POST',headers:{'x-modmind-token':credential},body:bytes})
   const value=await response.json()
   assert.equal(response.status,expected,JSON.stringify(value))
   return {value,bytes}
 }
 const importedContent='---\nname: mobile-imported\ndescription: Import fixture\n---\n\nRead the fixture reference.'
 const skillFiles=[['wrapped/SKILL.md',importedContent],['wrapped/references/usage.md','原始参考资料']]
 await uploadSkill('example.zip',skillFiles,reader.token,403)
 const {value:importedSkill,bytes:skillZip}=await uploadSkill('example.zip',skillFiles)
 assert.equal(importedSkill.skill.enabled,false)
 assert.deepEqual(importedSkill.source,{kind:'file',name:'example.zip',sha256:createHash('sha256').update(skillZip).digest('hex')})
 assert.equal(importedSkill.files,2)
 assert.equal((await call('skills',{operation:'read',name:importedSkill.skill.name,path:'references/usage.md'})).content,'原始参考资料')
 assert.ok(!(await backend.skills.list('mod','workspace')).skills.some(item=>item.name===importedSkill.skill.name))
 await uploadSkill('example.zip',[[skillFiles[0][0],importedContent+' duplicate']],token,400)
 await uploadSkill('escaped.zip',[['wrapped/SKILL.md',importedContent.replace('mobile-imported','mobile-escape')],['outside.md','do not publish']],token,400)
 assert.equal((await call('skills',{operation:'read',name:importedSkill.skill.name})).content,importedContent)
 assert.equal((await call('skills',{operation:'enable',name:importedSkill.skill.name,enabled:true})).enabled,true)
 assert.ok((await backend.skills.list('mod','workspace')).skills.some(item=>item.name===importedSkill.skill.name))
 assert.ok(!(await fs.readdir(folder)).some(name=>name.startsWith('.skill-import-')))
 pass('Skill import validates the source, keeps resources and starts disabled, rejects duplicates and outside files, and removes staging')
 const ledgerSource='docs/ledger-source.json'
 const ledgerFile=await call('write',{operation:'save',projectId:mod.id,path:ledgerSource,revision:null,content:'{"fixture":true}'})
 const ledgerEntry={id:'fixture',kind:'evidence',state:'fact',text:'源文件实际回读',source:{kind:'file',value:ledgerSource}}
 const ledger=await call('write',{operation:'work_ledger_save',projectId:mod.id,revision:null,entry:ledgerEntry})
 assert.equal(ledger.entries[0].evidence.revision,ledgerFile.revision)
 await request('write',{operation:'work_ledger_save',projectId:mod.id,revision:null,entry:ledgerEntry},token,400)
 await request('write',{operation:'work_ledger_save',projectId:mod.id,revision:ledger.revision,entry:{...ledgerEntry,source:{kind:'reference',value:'猜测'}}},token,400)
 await request('write',{operation:'work_ledger_save',projectId:mod.id,revision:ledger.revision,entry:{...ledgerEntry,source:{kind:'file',value:'../outside.json'}}},token,400)
 const hypothesis={id:'hypothesis',kind:'hypothesis',state:'inference',text:'待测试假设',source:{kind:'reference',value:'用户报错记录'}}
 const updatedLedger=await call('write',{operation:'work_ledger_save',projectId:mod.id,revision:ledger.revision,entry:hypothesis})
 assert.deepEqual(updatedLedger.entries.map(item=>item.state),['fact','inference'])
 assert.equal(updatedLedger.entries[1].evidence,undefined)
 const child=spawn(process.execPath,[root+'/dist/runtime/mcp-server.mjs'],{env:{...process.env,MODMIND_BRIDGE_CONFIG:readonly.configFile}}),pending=new Map();let seq=0
 readline.createInterface({input:child.stdout}).on('line',line=>{const v=JSON.parse(line);pending.get(v.id)?.(v);pending.delete(v.id)})
 const mcp=(method,params)=>new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>reject(Error('MCP timeout')),10000);pending.set(id,v=>{clearTimeout(timer);resolve(v)});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
 try {
   await mcp('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'settings-qa',version:'1'}})
   const catalog=await mcp('tools/list',{})
   assert.ok(catalog.result.tools.some(tool=>tool.name==='modmind_mobile_skills'))
   assert.ok(!catalog.result.tools.some(tool=>tool.name==='modmind_test_rendered'||tool.name==='modmind_mobile_task'))
   const result=await mcp('tools/call',{name:'modmind_mobile_skills',arguments:{operation:'read',name:'modmind-inspiration'}})
   assert.ok(!result.result.isError&&JSON.stringify(result).includes('ModMind Inspiration'))
   const ledgerRead=await mcp('tools/call',{name:'modmind_mobile_query',arguments:{operation:'work_ledger'}})
   assert.ok(!ledgerRead.result.isError&&JSON.stringify(ledgerRead).includes(ledgerFile.revision))
   const forbiddenLedgerWrite=await mcp('tools/call',{name:'modmind_mobile_write',arguments:{operation:'work_ledger_save',revision:updatedLedger.revision,entry:hypothesis}})
   assert.ok(forbiddenLedgerWrite.error||forbiddenLedgerWrite.result.isError)
   assert.deepEqual(await call('query',{operation:'work_ledger',projectId:mod.id}),updatedLedger)
   pass('Work ledger preserves facts and inferences, validates source bytes and revision, and remains scoped in real MCP')
   const desktop=await mcp('tools/call',{name:'modmind_test_rendered',arguments:{}})
   assert.ok(desktop.error||desktop.result?.isError)
   pass('Actual MCP preserves an existing read-only configuration and rejects unavailable desktop tools')
 }finally{child.stdin.end();child.kill()}
 const writable=await call('session',{projectId:mod.id,readOnly:false}),writer=JSON.parse(await fs.readFile(writable.configFile,'utf8'))
 let change=request('write',{operation:'save',path:'docs/manual.json',revision:null,content:'{}'},writer.token)
 let approval;for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,20));approval=(await call('settings',{operation:'approvals'})).pending[0];if(approval)break}
 assert.ok(approval);assert.equal((await call('query',{operation:'read',projectId:mod.id,path:'docs/manual.json'})).exists,false)
 await call('settings',{operation:'decide',id:approval.id,allow:true});await change
 assert.equal((await call('query',{operation:'read',projectId:mod.id,path:'docs/manual.json'})).content,'{}')
 pass('Manual approval blocks real MCP-side writes until the user allows the specific operation')
 const cancelled=new AbortController();change=request('write',{operation:'save',path:'docs/cancelled.json',revision:null,content:'{}'},writer.token,200,cancelled.signal).catch(()=>{})
 for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,20));approval=(await call('settings',{operation:'approvals'})).pending[0];if(approval)break}
 assert.ok(approval);cancelled.abort();await change;await new Promise(r=>setTimeout(r,100))
 assert.equal((await call('settings',{operation:'approvals'})).pending.length,0);assert.equal((await call('query',{operation:'read',projectId:mod.id,path:'docs/cancelled.json'})).exists,false)
 pass('Disconnecting a waiting approval removes it and cannot execute a delayed write')
 const other=await call('create',{name:'权限边界',namespace:'approval_scope',kind:'mod'})
 await request('write',{operation:'save',projectId:other.id,path:'docs/other.json',revision:null,content:'{}'},writer.token,403)
 assert.equal((await call('settings',{operation:'approvals'})).pending.length,0)
 const deniedBuild=request('task',{operation:'build',projectId:mod.id,offline:false},writer.token,400)
 approval=undefined
 for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,20));approval=(await call('settings',{operation:'approvals'})).pending[0];if(approval)break}
 assert.equal(approval?.projectId,mod.id)
 assert.equal(approval?.detail,'允许下载缺少的构建依赖')
 await call('settings',{operation:'decide',id:approval.id,allow:false})
 await deniedBuild
 assert.equal((await request('query',{operation:'tasks',projectId:mod.id},writer.token)).tasks.length,0)
 assert.equal((await request('query',{operation:'read',projectId:mod.id,path:'docs/manual.json'},writer.token)).content,'{}')
 pass('Approval shows the bound project and online build permission; denial retains read access and starts no build')
 const diagnostic=await call('settings',{operation:'diagnostics'})
 assert.match(diagnostic.name,/^modmind-android-diagnostics-[a-f0-9-]{36}\.zip$/)
 await request('settings',{operation:'diagnostics'},reader.token,403)
 pass('The settings entry generates a ZIP and tool sessions cannot export app diagnostics')
 const diagnosticDir = path.join(folder, 'diagnostics')
 const previousDir = diagnosticDir + '-available'
 const savedProject = await call('query', {operation:'project', projectId:mod.id})
 const savedSettings = await call('settings', {operation:'read'})
 const savedInput = await call('query', {operation:'read', projectId:mod.id, path:'docs/manual.json'})
 const jarCache=path.join(folder,'jar-research-v1.11.1')
 await fs.mkdir(path.join(jarCache,'cache'),{recursive:true})
 await fs.writeFile(path.join(jarCache,'vineflower.jar'),'fixture managed tool')
 await fs.writeFile(path.join(jarCache,'cache','fixture.zip'),'fixture derived sources')
 const overview=await call('settings',{operation:'storage'})
 assert.ok(overview.availableBytes>0)
 assert.equal(overview.entries.find(entry=>entry.id==='jarSources').bytes,43)
 await request('settings',{operation:'clear_cache',target:'jarSources',confirmed:true},reader.token,403)
 await request('settings',{operation:'clear_cache',target:'jarSources'},token,400)
 assert.deepEqual(await call('settings',{operation:'clear_cache',target:'jarSources',confirmed:true}),{cleared:true,target:'jarSources',bytesRemaining:0})
 assert.equal((await call('settings',{operation:'storage'})).entries.find(entry=>entry.id==='jarSources').bytes,0)
 assert.deepEqual(await call('query',{operation:'project',projectId:mod.id}),savedProject)
 assert.deepEqual(await call('query',{operation:'read',projectId:mod.id,path:'docs/manual.json'}),savedInput)
 assert.deepEqual(await call('settings',{operation:'read'}),savedSettings)
 pass('Storage preflight and confirmed optional component cleanup read back without altering the project or preferences')
 await fs.rename(diagnosticDir, previousDir)
 await fs.writeFile(diagnosticDir, 'injected storage failure')
 try {
   await request('settings', {operation:'diagnostics', projectId:mod.id, hours:1}, token, 400)
   assert.deepEqual(await call('query', {operation:'project', projectId:mod.id}), savedProject)
   assert.deepEqual(await call('settings', {operation:'read'}), savedSettings)
   assert.deepEqual(await call('query', {operation:'read', projectId:mod.id, path:'docs/manual.json'}), savedInput)
 } finally {
   await fs.unlink(diagnosticDir)
   await fs.rename(previousDir, diagnosticDir)
 }
 assert.notEqual((await call('settings', {operation:'diagnostics', projectId:mod.id, hours:1})).id, diagnostic.id)
 pass('A diagnostics destination failure preserves project data and settings, then allows retry')
 await fs.writeFile(root+'/test-results/settings-results.json',JSON.stringify({checks,desktopHash:bundle.sha256},null,2))
}finally{backend.server.closeAllConnections();await new Promise(r=>backend.server.close(r))}
