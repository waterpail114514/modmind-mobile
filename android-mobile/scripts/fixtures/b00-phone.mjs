// Runs only inside dev.modmind debug as an isolated research fixture. Never calls AI.
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {MobileWorkspace,MobileAi} from '/data/data/dev.modmind/files/home/.modmind-mobile/runtime/server.mjs'
const root='/data/data/dev.modmind/files/home/.modmind-mobile',bench=path.join(root,'b00-research'),workspace=new MobileWorkspace({root,runtime:root+'/runtime',gradleHome:root+'/gradle-cache'}),ai=new MobileAi(workspace,{},async()=>{throw Error('No model calls')})
await fs.mkdir(bench,{recursive:true})
if(process.argv[2]==='prepare'){
 const summary=await workspace.create({name:'B00 资源实验',namespace:'b00_research',kind:'mod'}),project=await workspace.project(summary.id)
 const conversation=await ai.conversations.create(project.path,{surface:'workspace',title:'B00 长历史（隔离数据）'})
 for(let i=0;i<40;i++){
  const turnId=randomUUID(),runId=randomUUID();await ai.conversations.appendUser(project.path,conversation.id,conversation.generation,turnId,{prompt:'隔离记录 '+i+'：查看配置与已有文件。'},runId)
  await ai.conversations.appendOutput(project.path,{kind:'thinking',content:'核对范围与数据。',time:new Date().toISOString(),projectPath:project.path,conversationId:conversation.id,generation:conversation.generation,turnId,runId,itemId:'thinking-'+i})
  await ai.conversations.appendOutput(project.path,{kind:'answer',content:'记录 '+i+' 已核对。\n\n'+('这是一段用于分页、滚动与内存采样的隔离内容。'.repeat(12)),time:new Date().toISOString(),projectPath:project.path,conversationId:conversation.id,generation:conversation.generation,turnId,runId,itemId:'answer-'+i})
 }
 await ai.conversations.flush()
 const modelPath='src/main/resources/assets/b00_research/models/probe.bbmodel',elements=[]
 for(let i=0;i<48;i++)elements.push({name:'cube-'+i,from:[i%8*2,Math.floor(i/8)*2,0],to:[i%8*2+1.5,Math.floor(i/8)*2+1.5,2],faces:Object.fromEntries(['north','south','east','west','up','down'].map(face=>[face,{uv:[0,0,16,16]}])),uuid:randomUUID()})
 await fs.mkdir(path.dirname(path.join(project.path,modelPath)),{recursive:true});await fs.writeFile(path.join(project.path,modelPath),JSON.stringify({meta:{format_version:'4.10',model_format:'free'},name:'B00 48 cubes',resolution:{width:16,height:16},elements,outliner:elements.map(e=>e.uuid),textures:[]}))
 const fixture={project:summary,conversationId:conversation.id,modelPath,bench};await fs.writeFile(bench+'/fixture.json',JSON.stringify(fixture));console.log(JSON.stringify(fixture))
}else if(process.argv[2]==='extend_history'){
 const fixture=JSON.parse(await fs.readFile(bench+'/fixture.json','utf8')),project=await workspace.project(fixture.project.id),conversation=await ai.conversations.read(project.path,fixture.conversationId)
 for(let i=40;i<640;i++){
  const turnId=randomUUID(),runId=randomUUID();await ai.conversations.appendUser(project.path,conversation.id,conversation.generation,turnId,{prompt:'隔离长记录 '+i},runId)
  for(const [kind,content]of [['thinking','核对范围与数据。'],['answer','记录 '+i+' 已核对。\n\n'+('用于分页、滚动与内存采样的隔离内容。'.repeat(12))]])await ai.conversations.appendOutput(project.path,{kind,content,time:new Date().toISOString(),projectPath:project.path,conversationId:conversation.id,generation:conversation.generation,turnId,runId,itemId:randomUUID()})
 }
 await ai.conversations.flush();console.log(JSON.stringify({turns:640,events:1920,fixtureProject:fixture.project.id}))
}else if(process.argv[2]==='cleanup'){
 const expected=path.join(await fs.realpath(root),'b00-research'),actual=await fs.realpath(bench)
 if(actual!==expected||path.dirname(actual)!==await fs.realpath(root))throw Error('Unexpected research directory')
 await fs.rm(actual,{recursive:true});console.log(JSON.stringify({researchRemoved:true}))
}else if(process.argv[2]==='storage'){
 const usage=async folder=>{let bytes=0,logical=0,files=0;const seen=new Set();const walk=async file=>{const stat=await fs.lstat(file);if(stat.isSymbolicLink())return;const key=stat.dev+':'+stat.ino;if(seen.has(key))return;seen.add(key);bytes+=Math.max(stat.size,(stat.blocks||0)*512);logical+=stat.isFile()?stat.size:0;files++;if(stat.isDirectory())for(const name of await fs.readdir(file))await walk(path.join(file,name))};try{await walk(folder);return{bytes,logical,files}}catch(e){return{error:e.code}}}
 const results={};for(const [name,folder]of Object.entries({tools:'/data/data/dev.modmind/files/u',runtime:root+'/runtime',gradle:root+'/gradle-cache',projects:root+'/projects',recovery:root+'/recovery',research:bench}))results[name]=await usage(folder)
 console.log(JSON.stringify(results))
}
