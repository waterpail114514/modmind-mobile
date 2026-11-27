import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import net from 'node:net'
import {createHash,randomBytes} from 'node:crypto'
import WavEncoder from 'wav-encoder'
import WavDecoder from 'wav-decoder'
import {Sound} from 'jfxr'
import {ZipFile} from 'yazl'
import {startMobileServer} from '../dist/runtime/server.mjs'

const root=await fs.mkdtemp(path.resolve(import.meta.dirname,'../test-results/sound-'))
const runtime=path.resolve(import.meta.dirname,'../dist/runtime'), socket=net.createServer()
await new Promise(r=>socket.listen(0,'127.0.0.1',r))
const {port}=socket.address();await new Promise(r=>socket.close(r))
const token=randomBytes(32).toString('hex')
const server=await startMobileServer({root,runtime,port,gradleHome:path.join(root,'gradle'),token})
const app=(action,input)=>server.dispatch(action,input,{ui:true,readOnly:false})
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const sha1=bytes=>createHash('sha1').update(bytes).digest('hex')
try{
  const host=await app('create',{kind:'modpack',name:'声音测试',namespace:'sound_fixture',minecraftVersion:'1.21.1'})
  const project=await server.workspace.project(host.id)
  const perform=(operation,extra={})=>app('project',{operation,projectId:host.id,...extra})
  const folder=await perform('sound_import_directory')
  const mono=Float32Array.from({length:11025},(_,i)=>Math.sin(i*.04)*.4)
  const wav=Buffer.from(WavEncoder.encode.sync({sampleRate:44100,channelData:[mono]}))
  async function importTree(name,files){
    const zip=new ZipFile()
    for(const [file,data] of files)zip.addBuffer(data,file)
    zip.end()
    const chunks=[];for await(const chunk of zip.outputStream)chunks.push(chunk)
    return fetch('http://127.0.0.1:'+port+'/sound-folder?'+new URLSearchParams({projectId:host.id,name}),{method:'POST',headers:{'x-modmind-token':token},body:Buffer.concat(chunks)})
  }
  const files=[['sub/record.wav',wav]]
  assert.equal((await importTree('samples',files)).status,200)
  assert.ok(!(await importTree('samples',files)).ok)
  assert.deepEqual(await fs.readFile(path.join(project.path,'audio/imports/samples/sub/record.wav')),wav)
  assert.ok(!(await importTree('bad',[...files,['oops.ogg',Buffer.from('wrong')]])).ok)
  await assert.rejects(fs.stat(path.join(project.path,'audio/imports/bad')),{code:'ENOENT'})
  await fs.writeFile(path.join(project.path,folder.directory,'fixture.wav'),wav)
  const items=await perform('sound_catalog',{sourceType:'library',query:'fixture.wav',refresh:true})
  assert.equal(items.total,1)
  const source=items.items[0]
  const get=async(operation,fields)=>Buffer.from((await perform(operation,fields)).dataUrl.split(',')[1],'base64')
  assert.equal(sha(await get('sound_audio',{soundId:source.id})),sha(wav))
  const effect=new Sound()
  const draft={version:2,mode:'effect',gain:.5,eventId:'ui/sound',effect:{preset:'pickup',settings:effect.serialize(),layers:[]},music:{bpm:120,bars:1,drums:Array(16).fill(false),tracks:[{id:'0',name:'test',waveform:'sine',gain:.7,notes:Array.from({length:12},()=>[])}]}}
  async function wait(task){
    for(let i=0;i<200&&task.status==='running';i++){await new Promise(r=>setTimeout(r,100));task=await app('job',{operation:'status',jobId:task.id})}
    return task
  }
  async function render(fields){
    const task=await wait(await perform('sound_render',{format:'ogg',draft:JSON.stringify(draft),...fields}))
    assert.equal(task.status,'completed',task.error)
    const bytes=await get('sound_result',{artifactId:task.result.id})
    assert.equal(sha(bytes),task.result.sha256)
    return bytes
  }
  const reversed=await render({format:'wav',soundId:source.id,reverse:true})
  const signal=WavDecoder.decode.sync(reversed).channelData[0]
  for(const i of [0,10,33,700])assert.ok(Math.abs(signal[i]-mono[mono.length-1-i]*.5)<.00012)
  draft.effect.layers=[{sourceId:source.id,name:source.name,offset:.4,rate:1.3,gain:.2}]
  const ogg=await render({})
  assert.equal(ogg.toString('ascii',0,4),'OggS');assert.ok(ogg.includes(Buffer.from('vorbis')))
  // Construct an actual local Mojang-layout index and content-addressed objects.
  const game=path.join(project.path,'audio/localgame'),version=project.minecraftVersion
  const objects={}
  async function object(name,bytes){
    const hash=sha1(bytes),dir=path.join(game,'assets/objects',hash.slice(0,2))
    await fs.mkdir(dir,{recursive:true});await fs.writeFile(path.join(dir,hash),bytes);objects[name]={hash,size:bytes.length}
  }
  await object('minecraft/sounds.json',Buffer.from(JSON.stringify({bell:{sounds:['bell']}})))
  await object('minecraft/sounds/bell.ogg',ogg)
  const index=Buffer.from(JSON.stringify({objects}))
  const indexDir=path.join(game,'assets/indexes'),versionDir=path.join(game,'versions',version)
  await fs.mkdir(indexDir,{recursive:true});await fs.mkdir(versionDir,{recursive:true})
  await fs.writeFile(path.join(indexDir,'local.json'),index)
  await fs.writeFile(path.join(versionDir,version+'.json'),JSON.stringify({id:version,assetIndex:{id:'local',sha1:sha1(index)}}))
  const folders=await perform('sound_folder',{path:'audio/localgame',game:true,revision:null})
  assert.ok(folders.revision)
  await assert.rejects(perform('sound_folder',{path:'audio/localgame',game:true,revision:null}),/变化/)
  const vanilla=await perform('sound_catalog',{sourceType:'vanilla',refresh:true,query:'bell'})
  assert.equal(vanilla.total,1,JSON.stringify(vanilla));assert.ok(vanilla.items[0].available)
  assert.equal(sha(await get('sound_audio',{soundId:vanilla.items[0].id})),sha(ogg))
  const event={id:'demo',namespace:project.namespace,definition:{sounds:['sound_fixture:missing']}}
  await perform('sound_event_save',{event})
  const events=await perform('sound_catalog',{sourceType:'project',query:'demo',refresh:true})
  assert.equal(events.events.length,1);assert.equal(events.items[0].available,false)
  const e=events.events[0]
  await assert.rejects(perform('sound_event_save',{event:{...event,key:e.key,revision:'a'.repeat(64)}}),/修改/)
  await assert.rejects(perform('sound_event_save',{event:{...event,key:e.key,revision:e.revision,definition:{sounds:[{type:'event',name:'sound_fixture:demo'}]}}}),/循环|引用/)
  await perform('sound_event_undo',{confirmed:true})
  assert.equal((await perform('sound_catalog',{sourceType:'project',refresh:true})).eventTotal,0)
  const job=await perform('sound_render',{format:'ogg',draft:JSON.stringify(draft)})
  await app('job',{operation:'cancel',jobId:job.id})
  assert.equal((await wait(job)).status,'cancelled')
  await fs.writeFile(path.join(root,'result.json'),JSON.stringify({samples:signal.length,oggBytes:ogg.length,oggSha:sha(ogg),vanillaSha:sha(ogg),eventRevision:e.revision,cancellation:true},null,2))
  console.log('PASS WAV 反向/增益、混音 OGG、项目声音事件/撤销、缺失及循环引用、原版本地索引与对象、修订冲突、取消')
}finally{await server.closeRuntime();await new Promise(r=>server.server.close(r))}
