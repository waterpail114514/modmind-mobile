import fs from 'node:fs/promises'
import {measure,command,output} from './b00-device.mjs'
process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const {phonePage}=await import('./phone-page.mjs'),fixture=JSON.parse(await fs.readFile(output+'/fixture.private.json','utf8')),{page,close}=await phonePage(),errors=[];page.on('pageerror',e=>errors.push(e.message))
const config=`buffers { size_kb: 16384 fill_policy: RING_BUFFER }
duration_ms: 45000
data_sources { config { name: "linux.process_stats" process_stats_config { scan_all_processes_on_start: true proc_stats_poll_ms: 250 } } }
data_sources { config { name: "android.gpu.memory" } }
data_sources { config { name: "android.surfaceflinger.frametimeline" } }
data_sources { config { name: "linux.ftrace" ftrace_config { ftrace_events: "sched/sched_switch" ftrace_events: "sched/sched_process_exit" atrace_apps: "dev.modmind" atrace_categories: "gfx" atrace_categories: "webview" } } }
`
await fs.writeFile(output+'/ui-perfetto.cfg',config)
await command(['push',output+'/ui-perfetto.cfg','/data/misc/perfetto-configs/modmind-b00-perfetto.cfg'])
console.log('PERFETTO',await command(['shell','perfetto','--txt','-c','/data/misc/perfetto-configs/modmind-b00-perfetto.cfg','-o','/data/misc/perfetto-traces/modmind-b00-ui.pftrace','--background']))
try{
 await measure('T0-P3-long-history-1920-events',async()=>{
  await page.evaluate(({id,c})=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace');const old=JSON.parse(localStorage.getItem('modmind.mobile.active')||'[]').filter(v=>v.key!==id+':workspace');localStorage.setItem('modmind.mobile.active',JSON.stringify([{key:id+':workspace',id:c},...old].slice(0,16)))},{id:fixture.project.id,c:fixture.conversationId})
  const start=Date.now();await page.reload();await page.waitForFunction(()=>document.querySelectorAll('.chat-turn').length>=640,{},{timeout:30000});const loadMs=Date.now()-start
  const frames=await page.evaluate(()=>new Promise(resolve=>{const values=[],begin=performance.now();let previous=begin,frame;const step=time=>{values.push(time-previous);previous=time;const el=document.querySelector('.conversation');if(el)el.scrollTop=Math.floor((Math.sin((time-begin)/1200)+1)/2*el.scrollHeight);if(time-begin<20000)frame=requestAnimationFrame(step);else resolve(values)};frame=requestAnimationFrame(step)}))
  const sorted=frames.slice(1).sort((a,b)=>a-b),result={loadMs,turns:await page.locator('.chat-turn').count(),frames:frames.length,frameP95Ms:sorted[Math.floor(sorted.length*.95)],frameMaxMs:Math.max(...sorted),gapsAbove250ms:sorted.filter(v=>v>250).length,scope:'WebView requestAnimationFrame during scripted scrolling; not physical touch latency or GPU timing'}
  await fs.writeFile(output+'/long-history-ui.json',JSON.stringify(result,null,2));await page.screenshot({path:output+'/long-history.png'});return result
 },{durationMs:60000})
 await measure('T0-P3-model-preview-48-cubes',async()=>{
  await page.getByRole('button',{name:'添加项目内容',exact:true}).click();await page.getByRole('button',{name:'项目文件',exact:true}).click()
  for(const folder of fixture.modelPath.split('/').slice(0,-1))await page.locator('.file-row').filter({hasText:new RegExp('^'+folder+'$')}).click()
  await page.locator('.file-row').filter({hasText:'probe.bbmodel'}).click();await page.locator('canvas').waitFor();await new Promise(r=>setTimeout(r,15000));await page.screenshot({path:output+'/model-preview.png'});return{canvases:await page.locator('canvas').count(),errors}
 },{durationMs:30000})
 await page.getByRole('button',{name:'关闭probe.bbmodel',exact:true}).click();await page.locator('canvas').waitFor({state:'detached'});await measure('T3-preview-closed-release-30s',undefined,{durationMs:30000})
 await fs.writeFile(output+'/ui-errors.json',JSON.stringify({errors},null,2))
}finally{await close();await command(['pull','/data/misc/perfetto-traces/modmind-b00-ui.pftrace',output+'/ui.pftrace']).catch(e=>console.log('trace pull '+e.message))}
