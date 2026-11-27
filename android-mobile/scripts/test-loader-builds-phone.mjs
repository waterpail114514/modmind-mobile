import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import {open as openZip} from 'yauzl'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const targets={velocity:['3.4.0','velocity-plugin.json'],fabric:['1.21.1','fabric.mod.json'],spigot:['1.21.1','plugin.yml'],folia:['1.21.4','plugin.yml'],quilt:['1.20.1','quilt.mod.json'],forge:['1.20.1','META-INF/mods.toml'],neoforge:['1.21.1','META-INF/neoforge.mods.toml']}
const imported=process.argv.includes('--imported')
const regionProof=process.argv.includes('--folia-region')
const chosen=process.argv.slice(2).filter(key=>!['--imported','--folia-region'].includes(key));for(const key of chosen)assert.ok(targets[key])
const output=path.resolve(import.meta.dirname,'../test-results/loader-builds-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort(),before=await ids()
const token=phoneToken(),rows=[]
function entries(file){return new Promise((resolve,reject)=>openZip(file,{lazyEntries:false},(error,zip)=>{
  if(error)return reject(error)
  const names=[];zip.on('entry',entry=>names.push(entry.fileName));zip.on('error',reject);zip.on('end',()=>resolve(names))
}))}
async function complete(job){
  for(let i=0;i<300;i++){
    const state=await rpc('job',{operation:'status',jobId:job.id})
    if(state.status==='completed')return state.result
    if(state.status!=='running')throw Error(state.error||state.phase)
    await delay(300)
  }
  throw Error('源码交接超时')
}
for(const loader of chosen.length?chosen:Object.keys(targets)){
  const [minecraftVersion,descriptor]=targets[loader],kind=['spigot','folia','velocity'].includes(loader)?'server-plugin':'mod'
  let owner,running,ticket
  const fixtureIds=[]
  const row={loader,minecraftVersion};rows.push(row)
  try{
    owner=await rpc('create',{kind,loader,minecraftVersion,name:'本机构建 '+loader,namespace:'qa_'+loader+'_'+Date.now()})
    fixtureIds.push(owner.id)
    if(imported){
      const source=await complete(await rpc('project',{operation:'archive',projectId:owner.id}))
      const headers={'x-modmind-token':token},download=await fetch('http://127.0.0.1:19087/artifact/'+source.id,{headers})
      assert.ok(download.ok);const data=Buffer.from(await download.arrayBuffer());assert.equal(createHash('sha256').update(data).digest('hex'),source.sha256)
      const upload=await fetch('http://127.0.0.1:19087/import-project?name='+loader+'.zip',{method:'POST',headers,body:data})
      const preview=await upload.json();assert.ok(upload.ok,JSON.stringify(preview));ticket=preview.id
      const copy=await complete(await rpc('project',{operation:'import_start',ticket,name:'从源码导入 '+loader}))
      assert.notEqual(copy.project.id,owner.id)
      owner=copy.project;fixtureIds.push(owner.id);ticket=undefined
      assert.equal(owner.loader,loader);assert.equal(owner.minecraftVersion,minecraftVersion)
      Object.assign(row,{sourceBytes:data.length,sourceSha256:source.sha256,imported:true})
    }
    const projectId=owner.id,task=(operation,fields={})=>rpc('task',{operation,projectId,...fields}),query=(operation,fields={})=>rpc('query',{operation,projectId,...fields})
    if(regionProof && loader==='folia'){
      const descriptorFile=await query('read',{path:'src/main/resources/plugin.yml'})
      const main=/^main:\s*["']?([\w.]+)/m.exec(descriptorFile.content)?.[1]
      assert.ok(main?.includes('.'),'Folia template must declare a Java plugin entry point')
      const type=main.slice(main.lastIndexOf('.')+1),pkg=main.slice(0,main.lastIndexOf('.'))
      const source=await query('read',{path:'src/main/java/'+main.replaceAll('.','/')+'.java'})
      assert.ok(source.exists)
      const content=`package ${pkg};
import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.plugin.java.JavaPlugin;
public final class ${type} extends JavaPlugin {
    @Override public void onEnable() {
        World world = Bukkit.getWorlds().get(0);
        int x = world.getSpawnLocation().getBlockX() >> 4;
        int z = world.getSpawnLocation().getBlockZ() >> 4;
        world.getChunkAtAsync(x, z, true).thenAccept(chunk ->
            Bukkit.getRegionScheduler().runDelayed(this, world, x, z, task ->
                getLogger().info("MODMIND_REGION_OWNED=" + Bukkit.isOwnedByCurrentRegion(world, x, z)), 2L));
    }
}
`
      await rpc('write',{operation:'save',projectId,path:source.path,content,revision:source.revision})
      row.regionProof=true
    }
    for(const offline of [true,false]){
      let build
      try{build=await task('build',{offline})}catch(e){
        if(offline&&/\b(?:GRADLE|NEOFORGE)_CACHE_MISSING\b/.test(String(e)))continue
        throw e
      }
      running=build.id
      const started=Date.now();let state
      while(Date.now()-started<480000){
        state=(await query('tasks')).tasks.find(t=>t.id===running)
        if(state&&state.status!=='running')break
        await delay(1500)
      }
      if(!state||state.status==='running')throw Error('手机单次构建超过 8 分钟')
      running=undefined
      if(state.status!=='completed'){
        const log=await query('task_log',{taskId:build.id})
        await fs.writeFile(path.join(output,loader+(offline?'-offline':'-online')+'.json'),JSON.stringify(log,null,2))
        if(offline)continue
        throw Error('联网构建未完成，完整日志已保存')
      }
      const artifact=state.artifacts.find(a=>a.name?.endsWith('.jar'))
      assert.ok(artifact,'缺少编译 JAR')
      const res=await fetch('http://127.0.0.1:19087/artifact/'+artifact.id,{headers:{'x-modmind-token':token}})
      assert.ok(res.ok);const bytes=Buffer.from(await res.arrayBuffer())
      assert.equal(createHash('sha256').update(bytes).digest('hex'),artifact.sha256)
      const file=path.join(output,loader+'.jar');await fs.writeFile(file,bytes)
      const files=await entries(file);assert.ok(files.includes(descriptor)&&files.some(f=>f.endsWith('.class')))
      Object.assign(row,{built:true,offline,seconds:Math.round((Date.now()-started)/1000),sha256:artifact.sha256,bytes:bytes.length})
      break
    }
  }catch(e){row.error=e.message;process.exitCode=1}
  finally{
    if(owner){
      if(running){
        await rpc('task',{operation:'cancel',projectId:owner.id,taskId:running})
        for(let i=0;i<30;i++){const all=(await rpc('query',{operation:'tasks',projectId:owner.id})).tasks;if(!all.some(t=>t.id===running&&t.status==='running'))break;await delay(500)}
      }
    }
    if(ticket)await rpc('project',{operation:'import_discard',ticket})
    for(const projectId of fixtureIds.reverse()){
      removePhoneFixtureArtifacts(projectId);await rpc('project',{operation:'delete',projectId,confirmed:true})
      const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===projectId)
      if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify(rows,null,2));console.log(JSON.stringify(row))
  }
}
assert.deepEqual(await ids(),before)
