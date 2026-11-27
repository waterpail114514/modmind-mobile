import { useEffect, useState } from 'react'
import type { PluginDescriptor } from '../../src/shared/serverPlugin'
import { rpc } from './bridge'
type Profile={path:string|null;descriptor:PluginDescriptor|null;target:{loader:string;apiVersion:string}}

export default function ServerPluginProfile({ projectId, onFile }: { projectId: string; onFile(path: string): void }) {
  const [profile, setProfile] = useState<Profile>()
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    void rpc<Profile>('query', { projectId, operation: 'server_plugin' })
      .then(value => { if (alive) setProfile(value) }, reason => { if (alive) setError(reason instanceof Error ? reason.message : String(reason)) })
    return () => { alive = false }
  }, [projectId])
  if (error) return <p className="inline-error" role="alert">{error}</p>
  if (!profile) return <p className="muted">正在读取插件描述</p>
  const { descriptor, path } = profile
  if(!descriptor||!path)return <p>Velocity API {profile.target.apiVersion} · 插件描述由构建生成，可在产物中核对。</p>
  return <div className="server-plugin-profile">
    <p>{descriptor.name} · {descriptor.apiVersion ? `API ${descriptor.apiVersion}` : '未声明 API 版本'}</p>
    <p><code>{descriptor.main}</code></p>
    {descriptor.dependencies.map((entry, index) => <p className="muted" key={`${entry.name}-${index}`}>{entry.name} · {entry.optional ? '可选依赖' : '必需依赖'}</p>)}
    <button type="button" className="text-button" onClick={() => onFile(path)}>查看插件描述</button>
  </div>
}
