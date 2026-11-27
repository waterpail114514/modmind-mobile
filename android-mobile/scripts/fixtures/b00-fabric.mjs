// Isolated production Fabric loader smoke test. No client login or game account required.
import fs from 'node:fs/promises'
import path from 'node:path'
import {spawn} from 'node:child_process'
const bench='/data/data/dev.modmind/files/home/.modmind-mobile/b00-research',folder=bench+'/fabric',prefix='/data/data/dev.modmind/files/u',java=prefix+'/lib/jvm/java-21-openjdk',native=path.dirname(await fs.readlink(prefix+'/bin/java'))
const env={...process.env,HOME:'/data/data/dev.modmind/files/home',PREFIX:prefix,PATH:prefix+'/bin:/system/bin',JAVA_HOME:java,LD_LIBRARY_PATH:native+':'+prefix+'/lib:'+java+'/lib:'+java+'/lib/server',LD_PRELOAD:native+'/libmm_runtime_paths.so',TMPDIR:prefix+'/tmp',JAVA_TOOL_OPTIONS:'-Djava.awt.headless=true -Djava.io.tmpdir='+prefix+'/tmp'}
await fs.mkdir(folder+'/mods',{recursive:true})
if(process.argv[2]==='prepare'){
 let reuse='hardlink'
 await fs.link(bench+'/server/server.jar',folder+'/server.jar').catch(async e=>{if(e.code==='EEXIST')return;if(!['EACCES','EPERM','EXDEV','ENOTSUP'].includes(e.code))throw e;reuse='copy-fallback:'+e.code;await fs.copyFile(bench+'/server/server.jar',folder+'/server.jar')})
 await fs.writeFile(folder+'/reuse.json',JSON.stringify({reuse,bytes:(await fs.stat(folder+'/server.jar')).size}))
 await fs.writeFile(folder+'/fabric-server-launcher.properties','serverJar=server.jar\n')
 await fs.writeFile(folder+'/eula.txt','eula=true\n')
 const properties=await fs.readFile(bench+'/server/server.properties','utf8');await fs.writeFile(folder+'/server.properties',properties+'\nlevel-name=../server/world\n')
 console.log('Fabric server reuse: '+reuse+'; same isolated world')
}else if(process.argv[2]==='shared'){
 await fs.writeFile(folder+'/fabric-server-launcher.properties','serverJar=../server/server.jar\n')
 await fs.unlink(folder+'/server.jar')
 console.log('Configured launcher-owned reference to the verified shared server JAR')
}else{
 const variant=process.argv[2],child=spawn(java+'/bin/java',['-Xms256m','-Xmx1024m','-jar',folder+'/fabric-server-launch.jar','nogui'],{cwd:folder,env,stdio:['pipe','pipe','pipe']}),started=Date.now();let text='',code=null,closed=false
 await fs.writeFile(folder+'/process.json',JSON.stringify({pid:child.pid}));child.stdout.on('data',b=>text=(text+b).slice(-256*1024));child.stderr.on('data',b=>text=(text+b).slice(-256*1024));child.once('close',value=>{closed=true;code=value})
 const stop=()=>{try{child.stdin.write('stop\n')}catch{}};process.on('SIGTERM',()=>{stop();child.kill('SIGTERM')})
 const timer=setTimeout(()=>{stop();child.kill('SIGTERM')},115000)
 try{
  while(!closed&&Date.now()-started<110000){if(variant==='good'&&/Done \([\d.]+s\)!/.test(text)){stop();break}await new Promise(r=>setTimeout(r,100))}
  for(let i=0;i<100&&!closed;i++)await new Promise(r=>setTimeout(r,100));if(!closed)child.kill('SIGTERM')
  const result={variant,wallMs:Date.now()-started,closed,exitCode:code,modInitialized:/\[ModMind\].*initialized/.test(text),serverReady:/Done \([\d.]+s\)!/.test(text),dependencyRejected:/999\.0\.0/.test(text)&&/incompatible|requires|incompatible mod set/i.test(text),at:new Date().toISOString()}
  await fs.writeFile(folder+'/'+variant+'-result.json',JSON.stringify(result,null,2));await fs.writeFile(folder+'/'+variant+'.log',text);console.log(JSON.stringify(result))
 }finally{clearTimeout(timer);if(!closed)child.kill('SIGTERM');await fs.rm(folder+'/process.json',{force:true})}
}
