// Debug-device idle observation, not a performance budget pass or a peak-memory benchmark.
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
const run=promisify(execFile),adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const command=async args=>(await run(adb,['-d',...args],{timeout:10000,maxBuffer:2*1024*1024})).stdout
const uid=Number((await command(['shell','run-as','dev.modmind','id','-u'])).trim()),user='u0_a'+(uid-10000)
if(!Number.isInteger(uid)||uid<10000)throw Error('Could not resolve app UID')
const processes=[]
for(const line of (await command(['shell','ps','-A','-o','UID,PID,PPID,NAME'])).split(/\r?\n/)){
 const [owner,pid,parent,name]=line.trim().split(/\s+/);if(owner!==String(uid)&&owner!==user)continue
 const mem=await command(['shell','dumpsys','meminfo',pid]),match=mem.match(/TOTAL PSS:\s*(\d+)/)
 processes.push({name,pid:Number(pid),parent:Number(parent),pssKiB:match?Number(match[1]):null})
}
if(!processes.length)throw Error('No app processes were measured; do not report zero memory')
const pkg=await command(['shell','dumpsys','package','dev.modmind']),disk=(await command(['shell','df','-k','/data'])).trim().split(/\r?\n/).at(-1).trim().split(/\s+/)
const value={version:pkg.match(/versionName=(\S+)/)?.[1],versionCode:Number(pkg.match(/versionCode=(\d+)/)?.[1]),android:(await command(['shell','getprop','ro.build.version.release'])).trim(),api:Number((await command(['shell','getprop','ro.build.version.sdk'])).trim()),webview:(await command(['shell','dumpsys','webviewupdate'])).split(/\r?\n/).find(line=>line.includes('Current WebView package'))?.trim(),availableKiB:Number(disk[3]),privateFilesKiB:Number((await command(['shell','run-as','dev.modmind','du','-sk','files'])).trim().split(/\s+/)[0]),processes,totalPssKiB:processes.every(p=>p.pssKiB!==null)?processes.reduce((n,p)=>n+p.pssKiB,0):null,scope:'single idle sample of app UID processes and private files; no peak, thermal, GPU, game or budget-pass claim',at:new Date().toISOString()}
const output=path.resolve(import.meta.dirname,'../test-results/recovery-phone/resources-preview2.json');await fs.writeFile(output,JSON.stringify(value,null,2));console.log(JSON.stringify({version:value.version,processes:processes.length,totalPssKiB:value.totalPssKiB,availableKiB:value.availableKiB}))
