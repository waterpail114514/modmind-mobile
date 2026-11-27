import { useState } from 'react'
import type { previewMavenDependency } from '../backend/mavenDependency'
import { rpc } from './bridge'

type Preview = Awaited<ReturnType<typeof previewMavenDependency>>
const scopes = [['compile', '编译与运行'], ['provided', '运行环境提供'], ['runtime', '仅运行'], ['test', '仅测试']] as const

export default function MavenDependency({ projectId, disabled, onFile }: { projectId: string; disabled: boolean; onFile(): void }) {
  const [coordinate, setCoordinate] = useState('')
  const [scope, setScope] = useState<Preview['scope']>('compile')
  const [preview, setPreview] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const clear = () => { setError(''); setPreview(undefined) }
  async function run(apply?: Preview) {
    setError('')
    setBusy(true)
    try {
      const result = apply
        ? await rpc<Preview>('write', { operation: 'maven_dependency_add', projectId, coordinate: apply.coordinate,
          scope: apply.scope, revision: apply.revision, confirmed: true })
        : await rpc<Preview>('query', { operation: 'maven_dependency_preview', projectId, coordinate: coordinate.trim(), scope })
      setPreview(result)
    } catch (reason) {
      if (!apply) setPreview(undefined)
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally { setBusy(false) }
  }
  return <div className="server-plugin-profile">
    <label className="field">Maven 坐标<input value={coordinate} maxLength={302} placeholder="group:artifact:version" autoCapitalize="none"
      autoCorrect="off" disabled={busy || disabled} onChange={event => { setCoordinate(event.target.value); clear() }}/></label>
    <label className="field">依赖范围<select value={scope} disabled={busy || disabled}
      onChange={event => { setScope(event.target.value as Preview['scope']); clear() }}>
      {scopes.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select></label>
    <div className="test-actions">
      <button type="button" className="text-button" disabled={busy || disabled || !coordinate.trim()} onClick={() => void run()}>预览依赖</button>
      {preview?.status === 'add' && <button type="button" className="text-button" disabled={busy || disabled} onClick={() => void run(preview)}>写入 pom.xml</button>}
      <button type="button" className="text-button" disabled={busy} onClick={onFile}>查看 pom.xml</button>
    </div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {preview && <div role="status" style={{overflowWrap:'anywhere'}}>
      <p>{preview.status === 'add' ? '将添加直接依赖' : '已在 pom.xml 声明'} · {preview.coordinate}</p>
      {preview.repositories.map((repository, index) => <p className="muted" key={index}>
        {repository.source === 'default' ? '默认仓库' : repository.id || '项目仓库'} · {repository.url}
      </p>)}
      {preview.repositoriesIncomplete && <p className="muted">还有继承或动态配置的仓库，实际来源见 Maven 构建日志。</p>}
      <p className="muted">运行 Maven 构建后确认依赖解析结果。</p>
    </div>}
  </div>
}
