import fs from 'node:fs/promises'
import {measure,output} from './b00-device.mjs'
process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const {phoneRpc}=await import('./phone-rpc.mjs'),fixture=JSON.parse(await fs.readFile(output+'/fixture.private.json','utf8')),projectId=fixture.project.id
for(const label of process.argv.slice(2).length?process.argv.slice(2):['T0-build-existing-global-cache','T0-build-warm']){
 let task
 try{await measure(label,async()=>{
  task=await phoneRpc('task',{operation:'build',projectId,offline:true})
  for(let i=0;i<180;i++){
   const value=(await phoneRpc('query',{operation:'tasks',projectId})).tasks.find(v=>v.id===task.id)
   if(value.status!=='running'){await fs.writeFile(output+'/'+label+'.json',JSON.stringify(value,null,2));if(value.status!=='completed')throw Error('Build '+value.status+': '+value.error);return{status:value.status,artifactBytes:value.artifacts.reduce((n,v)=>n+v.size,0),taskId:task.id}}
   await new Promise(r=>setTimeout(r,1000))
  }throw Error('Build observation timeout')
 },{durationMs:180000,stop:()=>task?phoneRpc('task',{operation:'cancel',projectId,taskId:task.id}):undefined})}catch(error){console.log('RECORDED FAILURE '+error.message);break}
}
await measure('T3-after-build-release-30s',undefined,{durationMs:30000})
