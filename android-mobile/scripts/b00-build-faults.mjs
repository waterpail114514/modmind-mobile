import fs from 'node:fs/promises'
import {measure,command,output} from './b00-device.mjs'
process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const {phoneRpc,phoneToken}=await import('./phone-rpc.mjs'),fixture=JSON.parse(await fs.readFile(output+'/fixture.private.json','utf8')),projectId=fixture.project.id,file='src/main/java/dev/modmind/b00_research/ModMindEntry.java',original=await phoneRpc('query',{operation:'read',projectId,path:file})
const save=async content=>{const current=await phoneRpc('query',{operation:'read',projectId,path:file});await phoneRpc('write',{operation:'save',projectId,path:file,content,revision:current.revision})}
const build=async(label,expected)=>{let task;return measure(label,async()=>{task=await phoneRpc('task',{operation:'build',projectId,offline:true});for(let i=0;i<180;i++){const value=(await phoneRpc('query',{operation:'tasks',projectId})).tasks.find(t=>t.id===task.id);if(value.status!=='running'){await fs.writeFile(output+'/'+label+'.json',JSON.stringify(value,null,2));if(value.status!==expected)throw Error('Expected '+expected+', got '+value.status);return{status:value.status,expected,log:label+'.json'}}await new Promise(r=>setTimeout(r,1000))}throw Error('Build timeout')},{durationMs:180000,stop:()=>task?phoneRpc('task',{operation:'cancel',projectId,taskId:task.id}):undefined})}
try{
 await build('T4-wrong-tick-still-compiles','completed')
 await save(original.content+'\nB00_DELIBERATE_SYNTAX_ERROR\n');await build('T4-java-syntax-error','failed')
 await save(original.content);let task
 await measure('T6-cancel-build',async()=>{task=await phoneRpc('task',{operation:'build',projectId,offline:true});await new Promise(r=>setTimeout(r,1500));const cancelled=await phoneRpc('task',{operation:'cancel',projectId,taskId:task.id});return{status:cancelled.status,taskId:task.id}},{durationMs:20000})
 await measure('T6-after-cancel-30s',undefined,{durationMs:30000})
 // Only this fixture owns running work. Check all project tasks before interrupting the app.
 for(const p of (await phoneRpc('query',{operation:'projects'})).projects)if((await phoneRpc('query',{operation:'tasks',projectId:p.id})).tasks.some(t=>t.status==='running'))throw Error('Unexpected running build before restart experiment')
 task=await phoneRpc('task',{operation:'build',projectId,offline:true});await new Promise(r=>setTimeout(r,1000))
 await command(['shell','am','force-stop','dev.modmind']);await command(['shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity']);const token=phoneToken();let ready=false
 for(let i=0;i<40;i++){try{const r=await fetch('http://127.0.0.1:19087/health',{headers:{'x-modmind-token':token},signal:AbortSignal.timeout(1000)});if(r.ok){ready=true;break}}catch{}await new Promise(r=>setTimeout(r,500))}if(!ready)throw Error('App restart health failed')
 const value=(await phoneRpc('query',{operation:'tasks',projectId})).tasks.find(t=>t.id===task.id);await fs.writeFile(output+'/T6-restart-task.json',JSON.stringify(value,null,2));if(value.status!=='interrupted')throw Error('Restart did not mark interrupted')
 await measure('T6-after-app-restart-30s',undefined,{durationMs:30000});await build('T6-retry-after-interruption','completed')
}finally{await save(original.content)}
