// dev.modmind debug only. Creates one isolated fixture, uses no online AI, and restores UI selection.
// Success removes only this fixture; failure keeps it for diagnosis. Release restoration is a separate step.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import readline from 'node:readline'
process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const {phoneRpc,phoneToken}=await import('./phone-rpc.mjs'),{phonePage}=await import('./phone-page.mjs'),run=promisify(execFile),adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const compare=process.argv.includes('--compare')
const output=path.resolve(import.meta.dirname,'../test-results/recovery-phone',compare?'comparison-'+Date.now():'.');await fs.mkdir(output,{recursive:true})
const command=async args=>(await run(adb,['-d',...args],{timeout:10000,maxBuffer:2*1024*1024})).stdout
const before=(await phoneRpc('query',{operation:'projects'})).projects.map(p=>p.id),checks=[],errors=[],children=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const stamp=Date.now()
const fixture=await phoneRpc('create',{name:'恢复真机验证 '+stamp.toString(36),namespace:'recovery_phone_'+stamp,kind:'modpack'}),projectId=fixture.id
await fs.writeFile(output+'/fixture.json',JSON.stringify({id:projectId,namespace:fixture.namespace},null,2));
const {page,close}=await phonePage();page.on('pageerror',e=>errors.push(e.message));const prior=await page.evaluate(()=>({project:localStorage.getItem('modmind.mobile.project'),surface:localStorage.getItem('modmind.mobile.surface')}))
let succeeded=false
const button=name=>page.getByRole('button',{name,exact:true})
const complete=async job=>{for(let i=0;i<100;i++){const value=await phoneRpc('job',{operation:'status',jobId:job.id});if(value.status==='completed')return value.result;if(value.status!=='running')throw Error(value.error);await new Promise(r=>setTimeout(r,100))}throw Error('phone job timeout')}
const settled=async()=>page.waitForFunction(()=>!document.querySelector('dialog[data-exiting="true"]')&&[...document.querySelectorAll('dialog[open] .sheet-surface')].every(e=>{const value=getComputedStyle(e).transform;return value==='none'||Math.abs(new DOMMatrix(value).m41)<.2&&Math.abs(new DOMMatrix(value).m42)<.2}))
const shot=async name=>{await settled();await page.screenshot({path:output+'/'+name+'.png',timeout:10000})}
let bounds
const tap=async locator=>{await locator.scrollIntoViewIfNeeded();await settled();const value=await locator.evaluate(el=>{const r=el.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth}});const scale=(bounds.right-bounds.left)/value.width;await command(['shell','input','tap',String(Math.round(bounds.left+value.x*scale)),String(Math.round(bounds.top+value.y*scale))])}
const mcp=async config=>{
 const prefix='/data/data/dev.modmind/files/u',home='/data/data/dev.modmind/files/home'
 const child=spawn(adb,['-d','shell','-T','run-as','dev.modmind','env','HOME='+home,'PREFIX='+prefix,'PATH='+prefix+'/bin:/system/bin','MODMIND_BRIDGE_CONFIG='+config,prefix+'/bin/node',home+'/.modmind-mobile/runtime/mcp-server.mjs'],{stdio:['pipe','pipe','pipe']});children.push(child)
 const pending=new Map();let counter=0,stderr='';child.stderr.on('data',b=>{stderr=(stderr+b).slice(-1000)})
 readline.createInterface({input:child.stdout}).on('line',line=>{try{const packet=JSON.parse(line);pending.get(packet.id)?.(packet);pending.delete(packet.id)}catch{}})
 const request=(method,params)=>new Promise((resolve,reject)=>{const id=++counter,timer=setTimeout(()=>{pending.delete(id);reject(Error('Phone MCP timeout; transport exit='+child.exitCode+'; '+stderr.replace(/([a-f0-9]{64})/g,'<redacted>')))},15000);pending.set(id,packet=>{clearTimeout(timer);resolve(packet)});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
 await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'phone-recovery-validation',version:'1'}})
 return {request,tool:async args=>{const response=await request('tools/call',{name:'modmind_mobile_project',arguments:args});assert.ok(!response.error&&!response.result.isError,JSON.stringify(response));return JSON.parse(response.result.content.find(v=>v.type==='text').text)}}
}
try{
 await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId);await page.reload();await button('当前项目').waitFor({timeout:30000})
 await command(['shell','uiautomator','dump','/data/local/tmp/modmind-recovery-window.xml']);const xml=await command(['shell','cat','/data/local/tmp/modmind-recovery-window.xml']),node=xml.match(/<node\b[^>]*class="android.webkit.WebView"[^>]*>/)?.[0],match=node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
 if(!match)throw Error('Cannot determine actual WebView bounds for physical taps')
 bounds={left:+match[1],top:+match[2],right:+match[3],bottom:+match[4]};assert.ok(bounds.right>bounds.left)
 const view=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio}));await fs.writeFile(output+'/viewport.json',JSON.stringify({bounds,view},null,2))
 const file='overrides/scripts/phone.zs';await phoneRpc('write',{operation:'save',projectId,path:file,content:'val original = 1;',revision:null});await complete(await phoneRpc('project',{operation:'snapshot',projectId,label:'真机恢复基线'}));const point=(await phoneRpc('project',{operation:'snapshots',projectId})).points[0]
 let doc=await phoneRpc('query',{operation:'read',projectId,path:file});await phoneRpc('write',{operation:'save',projectId,path:file,content:'val changed = 2;',revision:doc.revision});await complete(await phoneRpc('project',{operation:'restore_snapshot',projectId,snapshotId:point.id,confirmed:true}));assert.equal((await phoneRpc('query',{operation:'read',projectId,path:file})).content,'val original = 1;');pass('Android filesystem snapshot restores exact .zs contents')
 const writer=await mcp((await phoneRpc('session',{projectId,readOnly:false})).configFile)
 const catalog=await writer.request('tools/list',{});assert.ok(catalog.result.tools.find(t=>t.name==='modmind_mobile_project').inputSchema.properties.operation.enum.includes('mkdir'))
 await writer.tool({operation:'mkdir',path:'overrides/mcp-phone'});let info=await writer.tool({operation:'directory_info',path:'overrides/mcp-phone'});await writer.tool({operation:'remove_directory',path:info.path,revision:info.revision,confirmed:true});let entry=(await writer.tool({operation:'recycle'})).entries.find(e=>e.path===info.path);await writer.tool({operation:'restore_recycled',entryId:entry.id,confirmed:true});assert.ok((await phoneRpc('query',{operation:'files',projectId,path:'overrides'})).entries.some(e=>e.path===info.path))
 const reader=await mcp((await phoneRpc('session',{projectId,readOnly:true})).configFile),denied=await reader.request('tools/call',{name:'modmind_mobile_project',arguments:{operation:'mkdir',path:'forbidden'}});assert.ok(denied.result?.isError);pass('bundled Node runs actual MCP stdio on the phone, discovers operations, restores a directory and rejects readonly writes')
 await tap(button('添加项目内容'));await button('项目文件').waitFor();await tap(button('项目文件'));await page.getByLabel('文件列表操作').waitFor();await tap(page.getByLabel('文件列表操作'));await tap(button('新建文件夹'));await page.getByLabel('文件夹名称').fill('phone-folder');const ime=await command(['shell','dumpsys','input_method']);if(/mInputShown=true|mIsInputViewShown=true/.test(ime))await command(['shell','input','keyevent','4'])
 await tap(page.locator('.prompt-dialog').getByRole('button',{name:'创建文件夹',exact:true}));await page.getByLabel('目录操作 phone-folder').waitFor()
 await tap(page.getByLabel('目录操作 phone-folder'));await tap(button('回收目录'));await tap(page.getByRole('alertdialog').getByRole('button',{name:'回收目录',exact:true}));await page.getByLabel('目录操作 phone-folder').waitFor({state:'detached'})
 await tap(page.getByLabel('文件列表操作'));await tap(button('文件回收站'));await button('恢复 phone-folder').waitFor();await shot('file-recycle');await tap(button('恢复 phone-folder'));await page.getByText('没有回收的文件或目录',{exact:true}).waitFor();await command(['shell','input','keyevent','4']);await page.getByLabel('文件列表操作').waitFor();await tap(button('关闭项目文件'));pass('physical Android taps create, recycle and restore a folder; system Back returns to files')
 await phoneRpc('ai',{operation:'create',projectId,surface:'workspace'});await tap(button('对话历史'));await tap(page.getByRole('button',{name:/^对话操作 /}));await page.getByRole('button',{name:/^删除对话 /}).waitFor();await tap(page.getByRole('button',{name:/^删除对话 /}));await tap(page.getByRole('alertdialog').getByRole('button',{name:'删除对话',exact:true}));await page.getByText('还没有对话',{exact:true}).waitFor();assert.equal((await phoneRpc('ai',{operation:'list',projectId,surface:'workspace'})).total,0);await shot('conversation-history');await tap(button('关闭对话'));pass('physical taps confirm conversation deletion and release its capacity')
 await tap(button('切换项目'));await tap(button('管理项目 '+fixture.name));await button('创建恢复点').waitFor();await shot('project-recovery')
 if(compare){
   const content='val review = 3;\n'+('// 真机比较\n'.repeat(3200))
   const current=await phoneRpc('query',{operation:'read',projectId,path:file})
   await phoneRpc('write',{operation:'save',projectId,path:file,content,revision:current.revision})
   const comparison=await reader.tool({operation:'snapshot_compare',snapshotId:point.id})
   const detail=await reader.tool({operation:'snapshot_compare_file',snapshotId:point.id,revision:comparison.revision,path:file})
   assert.equal(detail.snapshotText,'val original = 1;')
   assert.ok(detail.currentText.startsWith('val review = 3;'))
   assert.ok(detail.count>1)
   await tap(button('比较恢复点 '+point.label))
   await tap(button(file+' 将替换'))
   await page.getByText('val original = 1;',{exact:true}).waitFor()
   await shot('snapshot-comparison')
   await tap(button('下一段'))
   await page.getByText('第 2 / '+detail.count+' 段',{exact:true}).waitFor()
   await tap(button('返回文件列表'))
   await tap(button('恢复文件'))
   await tap(page.getByRole('alertdialog').getByRole('button',{name:'取消',exact:true}))
   assert.equal((await phoneRpc('query',{operation:'read',projectId,path:file})).content,content)
   await tap(button('恢复文件'))
   await tap(button('确认恢复'))
   await page.locator('.project-manage p.inline-notice[role="status"]').filter({hasText:/^已完成$/}).waitFor()
   assert.equal((await phoneRpc('query',{operation:'read',projectId,path:file})).content,'val original = 1;')
   pass('actual WebView and bundled MCP review snapshot differences, cancel safely and restore after confirmation')
 }
 await tap(button('删除项目'));await tap(page.getByRole('alertdialog').getByRole('button',{name:'移入回收站',exact:true}));await page.locator('.project-manage').waitFor({state:'detached'});await tap(button('切换项目'));await tap(button('设置'));await tap(button('项目回收站'));await button('恢复 '+fixture.name).waitFor();await shot('project-recycle');await tap(button('恢复 '+fixture.name));await page.getByText('没有回收的项目',{exact:true}).waitFor();assert.ok((await phoneRpc('query',{operation:'projects'})).projects.some(p=>p.id===projectId));await tap(button('关闭项目回收站'));pass('physical taps recycle and restore a whole project with the same identity')
 assert.deepEqual(errors,[]);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth));succeeded=true
 const health=await fetch('http://127.0.0.1:19087/health',{headers:{'x-modmind-token':phoneToken()},signal:AbortSignal.timeout(3000)})
 assert.equal(health.status,200)
 const version=(await health.json()).version
 const versionCode=Number((await command(['shell','dumpsys','package','dev.modmind'])).match(/versionCode=(\d+)/)?.[1])
 assert.ok(Number.isInteger(versionCode))
 await fs.writeFile(output+'/result.json',JSON.stringify({version,versionCode,checks,errors,view,bounds,scope:'OPPO Android 16; actual WebView, Android filesystem, native taps and phone-side MCP; no game or online AI test',at:new Date().toISOString()},null,2))
}finally{
 for(const child of children){child.stdin.end();await Promise.race([new Promise(r=>child.once('exit',r)),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill()}
 if(succeeded){await phoneRpc('project',{operation:'delete',projectId,confirmed:true});const entry=(await phoneRpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===projectId);if(entry)await phoneRpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true});assert.deepEqual((await phoneRpc('query',{operation:'projects'})).projects.map(p=>p.id),before)}
 await page.evaluate(({prior,id})=>{for(const [key,value]of [['modmind.mobile.project',prior.project],['modmind.mobile.surface',prior.surface]]){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)}for(const key of ['modmind.mobile.active','modmind.mobile.messages','modmind.mobile.drafts']){try{const values=JSON.parse(localStorage.getItem(key)||'[]').filter(v=>v.projectId!==id&&!v.key?.startsWith(id+':'));localStorage.setItem(key,JSON.stringify(values))}catch{}}},{prior,id:projectId}).catch(()=>{});await page.reload().catch(()=>{});await close()
}
