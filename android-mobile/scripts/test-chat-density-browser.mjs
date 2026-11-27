// Real React and store fixture. No model requests or phone data are used.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {randomUUID} from 'node:crypto'
const mobile=path.resolve(import.meta.dirname,'..'),require=createRequire(path.join(mobile,'../package.json')),{chromium}=require('playwright'),{startMobileServer,MobileAi}=await import('../dist/runtime/server.mjs')
const output=path.join(mobile,'test-results/b00/chat-density');await fs.mkdir(output,{recursive:true});const data=await fs.mkdtemp(output+'/data-'),token='8'.repeat(64),backend=await startMobileServer({root:data,runtime:mobile+'/dist/runtime',gradleHome:data+'/gradle',token,port:20227})
const call=async(action,input)=>{const r=await fetch('http://127.0.0.1:20227/rpc',{method:'POST',headers:{'x-modmind-token':token,'content-type':'application/json'},body:JSON.stringify({action,input})});const v=await r.json();if(!r.ok)throw Error(v.error?.message);return v}
const project=await call('create',{name:'聊天密度验证',namespace:'chat_density',kind:'modpack'}),info=await backend.workspace.project(project.id),ai=new MobileAi(backend.workspace,{},async()=>{}),conversation=await ai.conversations.create(info.path,{surface:'workspace',title:'间距'}),turnId=randomUUID(),runId=randomUUID()
await ai.conversations.appendUser(info.path,conversation.id,conversation.generation,turnId,{prompt:'检查配置并保存结果'},runId)
for(const [kind,content,extra]of [['tool','读取配置完成',{activity:{kind:'tool',title:'读取配置完成',status:'completed'}}],['thinking','核对项目范围',{reasoning:{summary:['核对项目范围'],text:[]}}],['response','文件已读取，现在保存验证结果。',{}],['tool','编辑了 1 个文件',{activity:{kind:'file',title:'编辑了 1 个文件',status:'completed',files:[{path:'config/result.json',operation:'update'}]}}],['answer','已完成检查，文件已保存。\n\n第一段保留清楚的行距。这里有较长的中文内容，用于检查窄屏自动换行和阅读密度。\n\n- 配置有效\n- 保存完成',{}]])await ai.conversations.appendOutput(info.path,{kind,content,time:new Date().toISOString(),projectPath:info.path,conversationId:conversation.id,generation:conversation.generation,turnId,runId,itemId:randomUUID(),...extra})
await ai.conversations.flush()
const web=http.createServer(async(req,res)=>{try{const relative=decodeURIComponent(new URL(req.url,'http://local').pathname).slice(1)||'index.html',file=path.resolve(mobile,'dist/web',relative);if(!file.startsWith(path.resolve(mobile,'dist/web')+path.sep))throw Error('path');res.setHeader('Content-Type',/\.js$/.test(file)?'text/javascript':/\.css$/.test(file)?'text/css':'text/html');res.end(await fs.readFile(file))}catch{res.writeHead(404);res.end()}});await new Promise(r=>web.listen(20228,'127.0.0.1',r))
const browser=await chromium.launch({headless:true}),page=await browser.newPage({viewport:{width:360,height:764},isMobile:true,hasTouch:true}),errors=[];page.on('pageerror',e=>errors.push(e.message))
await page.exposeFunction('__fixture',async(method,input)=>method==='rpc'?call(input.action,input.input):['connect','environment'].includes(method)?{connected:true,bundled:true}:{})
await page.addInitScript(({projectId,conversationId})=>{localStorage.setItem('modmind.mobile.project',projectId);localStorage.setItem('modmind.mobile.active',JSON.stringify([{key:projectId+':workspace',id:conversationId}]));window.ModMindNative={invoke(id,method,input){void window.__fixture(method,JSON.parse(input)).then(value=>window.__modmindReply(id,{ok:true,value}),e=>window.__modmindReply(id,{ok:false,error:{message:e.message}}))}}},{projectId:project.id,conversationId:conversation.id})
try{
 await page.goto('http://127.0.0.1:20228');await page.locator('.final-message').waitFor();assert.equal(await page.getByLabel('复制回复',{exact:true}).count(),1)
 const compact=await page.locator('.chat-turn').evaluate(el=>el.getBoundingClientRect().height)
 const legacy=await page.addStyleTag({content:'.chat-turn{margin-bottom:26px}.user-message{margin-bottom:22px}.reply-markdown{line-height:1.75}.reply-markdown p{margin-bottom:14px}.mobile-app .agent-activity-list{margin:10px 0 14px}.mobile-app .agent-reasoning{margin:8px 0 14px}.mobile-app .assistant-message+.assistant-message{margin-top:20px}'})
 const old=await page.locator('.chat-turn').evaluate(el=>el.getBoundingClientRect().height);await legacy.evaluate(el=>el.remove());assert.ok(compact<old)
 await page.locator('.conversation').evaluate(el=>el.scrollTop=0);await page.screenshot({path:output+'/compact-360.png'})
 assert.ok(await page.locator('.agent-activity-heading').first().evaluate(el=>el.getBoundingClientRect().height>=44));await page.locator('.agent-activity-heading').first().click();assert.equal(await page.locator('.agent-activity-heading').first().getAttribute('aria-expanded'),'true')
 await page.setViewportSize({width:320,height:720});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth));await page.screenshot({path:output+'/compact-320.png'});assert.deepEqual(errors,[])
 await fs.writeFile(output+'/result.json',JSON.stringify({compactHeight:compact,legacySpacingHeight:old,copyActions:1,touchTargetAtLeast44:true,narrowOverflow:false,errors},null,2));console.log(JSON.stringify({compactHeight:compact,legacySpacingHeight:old,errors}))
}finally{await browser.close();backend.server.closeAllConnections();await new Promise(r=>backend.server.close(r));web.closeAllConnections();await new Promise(r=>web.close(r))}
