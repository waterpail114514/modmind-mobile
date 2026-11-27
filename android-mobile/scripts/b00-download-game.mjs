// Official Mojang version metadata; exact hashes, bounded parallelism and a wire-byte ceiling.
import fs from 'node:fs/promises'
import {createHash} from 'node:crypto'
import path from 'node:path'
const root=path.resolve(import.meta.dirname,'../test-results/b00'),game=path.join(root,'game-1.21.1'),version=JSON.parse(await fs.readFile(root+'/minecraft-1.21.1.json','utf8')),index=JSON.parse(await fs.readFile(root+'/assets-1.21.1.json','utf8')),items=[]
await fs.mkdir(game+'/versions/1.21.1',{recursive:true});await fs.mkdir(game+'/assets/indexes',{recursive:true})
await fs.writeFile(game+'/versions/1.21.1/1.21.1.json',JSON.stringify(version));await fs.writeFile(game+'/assets/indexes/'+version.assetIndex.id+'.json',JSON.stringify(index))
items.push({...version.downloads.client,file:'versions/1.21.1/1.21.1.jar'})
const ruleMatches=rule=>!rule.os||(!rule.os.name||rule.os.name==='linux')&&(!rule.os.arch||/arm64|aarch64/.test(rule.os.arch))
for(const library of version.libraries){let allowed=!library.rules;for(const rule of library.rules||[])if(ruleMatches(rule))allowed=rule.action==='allow';if(allowed&&library.downloads?.artifact)items.push({...library.downloads.artifact,file:'libraries/'+library.downloads.artifact.path})}
for(const object of new Map(Object.values(index.objects).map(value=>[value.hash,value])).values())items.push({url:'https://resources.download.minecraft.net/'+object.hash.slice(0,2)+'/'+object.hash,sha1:object.hash,size:object.size,file:'assets/objects/'+object.hash.slice(0,2)+'/'+object.hash})
if(version.logging?.client?.file)items.push({...version.logging.client.file,file:'assets/log_configs/'+version.logging.client.file.id})
const manifest={version:version.id,files:items.length,expectedBytes:items.reduce((n,item)=>n+item.size,0),at:new Date().toISOString()};await fs.writeFile(root+'/download-game-plan.json',JSON.stringify(manifest,null,2))
let next=0,done=0,wire=0,reused=0,failures=[]
await Promise.all(Array.from({length:24},async()=>{while(next<items.length){const item=items[next++],file=path.join(game,item.file);const old=await fs.readFile(file).catch(()=>null);if(old&&createHash('sha1').update(old).digest('hex')===item.sha1){reused+=old.length;done++;continue}
 for(let attempt=0;attempt<2;attempt++){
  try{const response=await fetch(item.url,{signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('HTTP '+response.status);const chunks=[];let bytes=0;for await(const chunk of response.body){wire+=chunk.length;bytes+=chunk.length;if(wire>1.2*1024**3)throw Error('Game preparation wire-byte ceiling');if(bytes>item.size)throw Error('Size exceeds metadata');chunks.push(Buffer.from(chunk))}const buffer=Buffer.concat(chunks);if(buffer.length!==item.size||createHash('sha1').update(buffer).digest('hex')!==item.sha1)throw Error('SHA-1 or size mismatch');await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,buffer);done++;break}catch(error){if(attempt===1){failures.push({file:item.file,error:error.message})}}}
 if(done%250===0)console.log(JSON.stringify({done,total:items.length,wireBytes:wire}))
}}))
const result={...manifest,completed:done,wireBytes:wire,reusedBytes:reused,failures,endedAt:new Date().toISOString()};await fs.writeFile(root+'/download-game-result.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));if(failures.length)process.exitCode=1
