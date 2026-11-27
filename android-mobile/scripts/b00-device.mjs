import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
const run=promisify(execFile)
export const output=path.resolve(import.meta.dirname,'../test-results/b00')
export const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
export const packages=['dev.modmind','org.angelauramc.amethyst.debug']
export const command=async(args,timeout=10000)=>(await run(adb,['-d',...args],{encoding:'utf8',timeout,maxBuffer:4*1024*1024})).stdout
const matchNumber=(text,pattern)=>{const value=text.match(pattern)?.[1];return value===undefined?null:Number(value)}
export async function sample(label){
 const started=Date.now(),activity=await command(['shell','dumpsys','activity','processes']),ps=await command(['shell','ps','-A','-o','UID,PID,PPID,NAME']),selected=new Set(),uids=new Set()
 for(const block of activity.split(/(?=^  \*APP\* UID )/m)){
  if(!packages.some(pkg=>new RegExp('packageList=\\{[^}]*\\b'+pkg.replaceAll('.','\\.')+'\\b').test(block)))continue
  const pid=matchNumber(block,/ProcessRecord\{\S+ (\d+):/),uid=matchNumber(block,/user #0 uid=(\d+)/)
  if(pid)selected.add(pid);if(uid)uids.add(uid)
 }
 const all=ps.split(/\r?\n/).map(line=>{const [uid,pid,ppid,name]=line.trim().split(/\s+/);return{uid:Number(uid),pid:Number(pid),ppid:Number(ppid),name}}).filter(p=>Number.isFinite(p.pid))
 for(const p of all)if(uids.has(p.uid))selected.add(p.pid)
 let grew=true;while(grew){grew=false;for(const p of all)if(selected.has(p.ppid)&&!selected.has(p.pid)){selected.add(p.pid);grew=true}}
 const processes=[]
 for(const p of all.filter(p=>selected.has(p.pid))){
  try{
   const mem=await command(['shell','dumpsys','meminfo',String(p.pid)]),stat=(await command(['shell','cat','/proc/'+p.pid+'/stat'])).split(') ').at(-1).trim().split(/\s+/)
   processes.push({...p,pssKiB:matchNumber(mem,/TOTAL PSS:\s*(\d+)/)??matchNumber(mem,/^\s*TOTAL\s+(\d+)/m),rssKiB:matchNumber(mem,/TOTAL RSS:\s*(\d+)/),cpuTicks:Number(stat[11])+Number(stat[12]),startTicks:Number(stat[19]),graphicsKiB:matchNumber(mem,/Graphics:\s*(\d+)/)})
  }catch(error){processes.push({...p,error:error.message.split('\n')[0]})}
 }
 const memory=await command(['shell','cat','/proc/meminfo']),battery=await command(['shell','dumpsys','battery']),thermal=await command(['shell','dumpsys','-t','3','thermalservice']),disk=(await command(['shell','df','-k','/data'])).trim().split(/\r?\n/).at(-1).trim().split(/\s+/)
 const currentThermal=thermal.split('Current temperatures from HAL:')[1]?.split('Current cooling devices from HAL:')[0]||thermal.split('Cached temperatures:')[1]?.split('HAL Ready:')[0]||''
 const temperatures=[...currentThermal.matchAll(/Temperature\{mValue=([\d.-]+), mType=(\d+), mName=([^,]+), mStatus=(\d+)\}/g)].map(v=>({celsius:Number(v[1]),type:Number(v[2]),name:v[3],status:Number(v[4])}))
 const result={label,at:new Date().toISOString(),elapsedMs:Date.now()-started,processes,totalPssKiB:processes.every(v=>v.pssKiB!==null&&!v.error)?processes.reduce((s,p)=>s+p.pssKiB,0):null,memAvailableKiB:matchNumber(memory,/MemAvailable:\s*(\d+)/),memTotalKiB:matchNumber(memory,/MemTotal:\s*(\d+)/),swapFreeKiB:matchNumber(memory,/SwapFree:\s*(\d+)/),availableDiskKiB:Number(disk[3]),batteryC:matchNumber(battery,/\n\s*temperature:\s*(\d+)/)/10,chargePercent:matchNumber(battery,/\n\s*level:\s*(\d+)/),usbPowered:/USB powered: true/.test(battery),thermalStatus:matchNumber(thermal,/Thermal Status:\s*(\d+)/),temperatures}
 await fs.appendFile(path.join(output,'samples.jsonl'),JSON.stringify(result)+'\n')
 return result
}
export function overBudget(sample){return sample.memAvailableKiB<2*1024*1024||sample.availableDiskKiB<4*1024*1024||sample.totalPssKiB>3.5*1024*1024||sample.thermalStatus>=3||sample.batteryC>=43||sample.temperatures.some(t=>t.type===3&&t.celsius>=42)}
export async function measure(label,work,{durationMs=30000,intervalMs=3000,stop}={}){
 const start=Date.now(),samples=[],begin=await sample(label+':start');samples.push(begin)
 if(overBudget(begin))throw Error('Preflight resource stop: '+label)
 let finished=false,result,error
 const pending=work?Promise.resolve().then(work).then(v=>{result=v},e=>{error=e}).finally(()=>{finished=true}):undefined
 while(Date.now()-start<durationMs&&(!work||!finished)){
  await new Promise(r=>setTimeout(r,intervalMs));let value
  try { value=await sample(label) }
  catch(error) { await stop?.(); throw error }
  samples.push(value)
  if(overBudget(value)){await stop?.();throw Error('Resource stop: '+label)}
 }
 if(work&&!finished){await stop?.();error=Error('Experiment time limit: '+label)}
 if(finished)await pending
 const end=await sample(label+':end');samples.push(end)
 let cpuSeconds=0;for(let i=1;i<samples.length;i++){const previous=new Map(samples[i-1].processes.map(p=>[p.pid+':'+p.startTicks,p]));for(const p of samples[i].processes){const old=previous.get(p.pid+':'+p.startTicks);if(old&&p.cpuTicks>=old.cpuTicks)cpuSeconds+=(p.cpuTicks-old.cpuTicks)/100}}
 const summary={label,wallMs:Date.now()-start,samples:samples.length,peakPssKiB:Math.max(...samples.map(s=>s.totalPssKiB||0)),minimumMemAvailableKiB:Math.min(...samples.map(s=>s.memAvailableKiB)),minimumAvailableDiskKiB:Math.min(...samples.map(s=>s.availableDiskKiB)),peakBatteryC:Math.max(...samples.map(s=>s.batteryC)),peakSkinC:Math.max(...samples.flatMap(s=>s.temperatures.filter(t=>t.type===3).map(t=>t.celsius))),cpuSecondsObserved:cpuSeconds,cpuClockTicksPerSecond:100,cpuLimit:'short lived processes between samples are missed; sampling overhead included',...(error?{error:error.message}:{result})}
 await fs.appendFile(path.join(output,'experiments.jsonl'),JSON.stringify(summary)+'\n');console.log(JSON.stringify(summary))
 if(error)throw error
 return summary
}
if(process.argv[1]===new URL(import.meta.url).pathname.replace(/^\/(\w:)/,'$1'))await measure(process.argv[2]||'idle',undefined,{durationMs:Number(process.argv[3]||30000)})
