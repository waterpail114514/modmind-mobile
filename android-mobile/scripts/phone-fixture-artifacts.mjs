import {execFileSync} from 'node:child_process'

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const root='files/home/.modmind-mobile/artifacts'
export function removePhoneFixtureArtifacts(projectId){
  if(!uuid.test(projectId))throw Error('无效测试项目')
  const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
  const run=(...args)=>execFileSync(adb,['-d','shell','run-as','dev.modmind',...args],{encoding:'utf8',timeout:6000})
  for(const id of run('ls','-1',root).trim().split(/\s+/).filter(name=>uuid.test(name))){
    const dir=root+'/'+id, data=JSON.parse(run('cat',dir+'/artifact.json'))
    if(data.projectId===projectId&&data.id===id)run('rm','-r',dir)
  }
}
