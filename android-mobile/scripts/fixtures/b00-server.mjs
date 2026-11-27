// Device-only bounded dedicated-server experiment. Localhost, isolated world and logs.
import fs from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
const root='/data/data/dev.modmind/files/home/.modmind-mobile/b00-research',server=path.join(root,'server'),prefix='/data/data/dev.modmind/files/u',java=prefix+'/lib/jvm/java-21-openjdk',native=path.dirname(await fs.readlink(prefix+'/bin/java'))
const env={...process.env,HOME:'/data/data/dev.modmind/files/home',PREFIX:prefix,PATH:prefix+'/bin:/system/bin',JAVA_HOME:java,LD_LIBRARY_PATH:native+':'+prefix+'/lib:'+java+'/lib:'+java+'/lib/server',LD_PRELOAD:native+'/libmm_runtime_paths.so',TMPDIR:prefix+'/tmp',JAVA_TOOL_OPTIONS:'-Djava.awt.headless=true -Djava.io.tmpdir='+prefix+'/tmp'}
await fs.mkdir(server,{recursive:true})
const pack=server+'/world/datapacks/b00',fn=pack+'/data/b00/function',tags=pack+'/data/minecraft/tags/function'
const writeTick=async increment=>fs.writeFile(fn+'/tick.mcfunction','scoreboard players add #counter b00 '+increment+'\n')
if(process.argv[2]==='prepare'){
 await fs.mkdir(fn,{recursive:true});await fs.mkdir(tags,{recursive:true})
 await fs.writeFile(pack+'/pack.mcmeta',JSON.stringify({pack:{pack_format:48,description:'B00 controlled tick fixture'}}))
 await fs.writeFile(fn+'/load.mcfunction','scoreboard objectives add b00 dummy\nscoreboard players set #counter b00 0\n')
 await writeTick(1);await fs.writeFile(tags+'/load.json',JSON.stringify({values:['b00:load']}));await fs.writeFile(tags+'/tick.json',JSON.stringify({values:['b00:tick']}))
 await fs.writeFile(server+'/eula.txt','eula=true\n')
 await fs.writeFile(server+'/server.properties','server-ip=127.0.0.1\nserver-port=22565\nonline-mode=true\nmax-players=1\nview-distance=2\nsimulation-distance=2\nlevel-type=minecraft:flat\ngenerate-structures=false\nspawn-protection=0\nspawn-animals=false\nspawn-monsters=false\nspawn-npcs=false\nlevel-seed=1\nsync-chunk-writes=false\n')
 console.log(JSON.stringify({prepared:true,packFormat:48,server,bind:'127.0.0.1:22565'}))
}else if(process.argv[2]==='run'){
 const child=spawn(java+'/bin/java',['-Xms256m','-Xmx1024m','-jar',server+'/server.jar','nogui'],{cwd:server,env,stdio:['pipe','pipe','pipe']}),started=Date.now(),results=[],log=await fs.open(server+'/experiment.log','w');let text='',ready=false,closed=false,sequence=0
 await fs.writeFile(server+'/process.json',JSON.stringify({pid:child.pid,startedAt:new Date().toISOString()}))
 const output=chunk=>{text=(text+chunk).slice(-256*1024);void log.appendFile(chunk)}
 child.stdout.on('data',output);child.stderr.on('data',output);child.once('exit',()=>{closed=true})
 const waitFor=async(pattern,timeout=120000)=>{const begin=Date.now();while(Date.now()-begin<timeout){if(pattern.test(text))return;if(closed)throw Error('Server exited before expected evidence');await new Promise(r=>setTimeout(r,100))}throw Error('Server evidence timeout')}
 const send=command=>{child.stdin.write(command+'\n')}
 const check=async label=>{const marker='B00_'+(++sequence);const before=Date.now();text='';send('scoreboard players get #counter b00');send('execute if score #counter b00 matches 20.. run say '+marker+'_PASS');send('execute unless score #counter b00 matches 20.. run say '+marker+'_FAIL');await waitFor(new RegExp(marker+'_(PASS|FAIL)'),10000);const passed=text.includes(marker+'_PASS');results.push({label,passed,queryMs:Date.now()-before,evidence:text.split('\n').filter(v=>/#counter|B00_/.test(v))});console.log(JSON.stringify(results.at(-1)))}
 const stop=()=>{try{send('stop')}catch{}}
 const timeout=setTimeout(stop,115000)
 const shutdown=()=>{stop();setTimeout(()=>child.kill('SIGTERM'),3000).unref()};process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown)
 try{
  await waitFor(/Done \([\d.]+s\)!/);ready=true;results.push({label:'cold-ready',ms:Date.now()-started});console.log(JSON.stringify(results.at(-1)));await new Promise(r=>setTimeout(r,2500));await check('correct-cold')
  await writeTick(0);await check('wrong-on-disk-without-reload-stale')
  let begin=Date.now();text='';send('reload');await waitFor(/Reloading!/);await new Promise(r=>setTimeout(r,3000));results.push({label:'reload-wrong',ms:Date.now()-begin});await check('wrong-after-reload-reset')
  await writeTick(1);begin=Date.now();text='';send('reload');await waitFor(/Reloading!/);await new Promise(r=>setTimeout(r,3000));results.push({label:'reload-fixed',ms:Date.now()-begin});await check('fixed-after-reload-reset')
 }catch(error){results.push({error:error.message,ready});console.log(JSON.stringify(results.at(-1)));process.exitCode=1}
 finally{clearTimeout(timeout);stop();for(let i=0;i<100&&!closed;i++)await new Promise(r=>setTimeout(r,100));if(!closed)child.kill('SIGTERM');await log.close();await fs.writeFile(server+'/result.json',JSON.stringify({results,wallMs:Date.now()-started,closed,at:new Date().toISOString()},null,2));await fs.rm(server+'/process.json',{force:true})}
}
