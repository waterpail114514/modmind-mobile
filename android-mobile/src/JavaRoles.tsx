import {useEffect,useState} from 'react'
import type {MobileJavaRoles} from '../shared/javaRoles'
import {rpc} from './bridge'
import {size} from './jobs'

export default function JavaRoles({projectId}:{projectId:string}){
  const [roles,setRoles]=useState<MobileJavaRoles>(),[error,setError]=useState(''),[attempt,setAttempt]=useState(0)
  useEffect(()=>{
    let active=true
    void rpc<MobileJavaRoles>('query',{operation:'java_roles',projectId}).then(value=>{if(active)setRoles(value)}).catch(reason=>{if(active)setError(reason.message)})
    return()=>{active=false}
  },[projectId,attempt])
  if(error)return <div><p className="inline-error" role="alert">{error}</p><button className="text-button" onClick={()=>{setError('');setAttempt(value=>value+1)}}>重试</button></div>
  if(!roles)return <p className="muted" role="status">正在检查 Java 和可用空间</p>
  const {runtime,game,build,tools}=roles
  return <>
    <div className="setting-row"><span>共享运行时</span><span>{runtime?`${runtime.source==='bundled'?'内置':'主机'} JDK ${runtime.version}`:'未找到可用 Java'}</span></div>
    <div className="setting-row"><span>可用空间</span><span>{size(roles.availableBytes)}</span></div>
    <div className="setting-row"><span>游戏</span><span>{game?`${game.version} · 最低 Java ${game.minimumMajor}`:'无 Java 游戏目标'}</span></div>
    {game?<p className="muted">{game.server?`本地服务端待下载 ${size(game.server.downloadBytes)}，首次展开约 ${game.server.unpackedMiB} MiB。`:'此版本的本地服务端尚未接入。'} 完整客户端尚未接入。</p>:null}
    <div className="setting-row"><span>构建</span><span>{build?`JDK ${build.minimumMajor} 起${build.targetMajor?` · 游戏目标 Java ${build.targetMajor}`:''}`:'当前工程无受管构建'}</span></div>
    {build?<p className="muted">{build.preparation.maven?`Maven ${build.preparation.maven.version} ${build.preparation.maven.ready?'已准备':`待下载 ${size(build.preparation.maven.bytes)}`}。`:
      build.preparation.distribution?`Gradle ${build.preparation.distribution.version} ${build.preparation.distribution.ready?'已准备':'待准备'}。`:'Gradle 分发由项目 Wrapper 决定。'} {build.preparation.neoForge&&!build.preparation.neoForge.officialInputsCached?'首次构建需联网准备 Minecraft 编译依赖。':'缺少的依赖在解析时计量。'}</p>:null}
    <div className="setting-row"><span>辅助工具</span><span>{tools.component} · Java {tools.major}</span></div>
    <p className="muted">首次准备反编译组件需 {size(tools.downloadBytes)}，按需下载。</p>
  </>
}
