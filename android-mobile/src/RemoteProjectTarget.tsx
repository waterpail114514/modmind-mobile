import { useEffect, useState } from 'react'
import { ensureDevicePairing, readLinkPage } from './linkCatalog'
import { record, string } from './linkClient'
import type { Studio } from './types'

export type RemoteProjectSelection = { deviceId: string; kind: Studio; loader: string; minecraftVersion: string }
type Option = { value: string; title: string }
type Catalog = { platforms: Option[]; versions: Option[]; loader: string; defaultVersion: string; expires: number }
const cache = new Map<string, Catalog>()
const options = (value: unknown): Option[] => (Array.isArray(value) ? value.slice(0, 512).map(record) : []).flatMap(item =>
  typeof item.value === 'string' && typeof item.title === 'string' && item.value.length <= 64 && item.title.length <= 120
    ? [{ value: item.value, title: item.title }] : [])

export default function RemoteProjectTarget({ deviceId, me, kind, disabled, onChange }: {
  deviceId: string; me: string; kind: Studio; disabled: boolean
  onChange(value: RemoteProjectSelection | undefined): void
}) {
  const [loader, setLoader] = useState(''), [version, setVersion] = useState('')
  const [catalog, setCatalog] = useState<Catalog>(), [loading, setLoading] = useState(true)
  const [error, setError] = useState(''), [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController(), key = JSON.stringify([me, deviceId, kind, loader])
    setLoading(true); setError(''); onChange(undefined)
    void (async () => {
      let result = cache.get(key)
      if (!result || result.expires <= Date.now()) {
        await ensureDevicePairing(me, deviceId, 'workbench')
        controller.signal.throwIfAborted()
        const versions: Option[] = [], cursors = new Set<string>()
        let cursor = ''
        do {
          const page = await readLinkPage(deviceId, 'list_projects', {
            instruction: JSON.stringify({ query: 'creation_options', kind, ...(loader ? { loader } : {}) }),
            ...(cursor ? { cursor } : {})
          }, controller.signal)
          controller.signal.throwIfAborted()
          const platforms = options(page.platforms)
          if (!platforms.length || !Array.isArray(page.versions) || !platforms.some(item => item.value === page.loader)) {
            throw new Error('请更新电脑端后读取游戏版本')
          }
          versions.push(...options(page.versions))
          if (versions.length > 512) throw new Error('电脑版本列表过长，请重新读取')
          result = { platforms, versions, loader: string(page.loader), defaultVersion: string(page.defaultVersion), expires: Date.now() + 300_000 }
          cursor = string(page.nextCursor)
          if (cursor && (cursors.has(cursor) || cursors.size >= 16)) throw new Error('电脑版本列表读取不完整，请重试')
          cursors.add(cursor)
        } while (cursor)
        if (!versions.length) throw new Error('电脑上此平台暂无可用版本')
        cache.delete(key); cache.set(key, result!)
        while (cache.size > 12) cache.delete(cache.keys().next().value!)
      }
      controller.signal.throwIfAborted()
      const selected = result.versions.find(option => option.value === result!.defaultVersion)?.value ?? result.versions[0].value
      setCatalog(result); setVersion(selected); setLoading(false)
      onChange({ deviceId, kind, loader: result.loader, minecraftVersion: selected })
    })().catch(reason => {
      if (!controller.signal.aborted) { setLoading(false); setError(reason instanceof Error ? reason.message : String(reason)) }
    })
    return () => controller.abort()
  }, [deviceId, me, kind, loader, retry, onChange])
  return <>
    <label className="field">目标平台<select aria-label="目标平台" value={loader || catalog?.loader || ''} disabled={disabled || loading}
      onChange={event => { setLoader(event.target.value); setVersion(''); onChange(undefined) }}>
      {!catalog ? <option value="">{loading ? '正在读取电脑版本' : '未读取到平台'}</option> : catalog.platforms.map(option =>
        <option key={option.value} value={option.value}>{option.title}</option>)}
    </select></label>
    <label className="field">{kind === 'server-plugin' ? '游戏 / API 版本' : 'Minecraft 版本'}<select aria-label="Minecraft 版本" value={version}
      disabled={disabled || loading || Boolean(error)} onChange={event => {
        setVersion(event.target.value); if (catalog) onChange({ deviceId, kind, loader: catalog.loader, minecraftVersion: event.target.value })
      }}>
      {loading || error ? <option value={version}>{loading ? '正在读取电脑版本' : '暂未读取到版本'}</option>
        : catalog?.versions.map(option => <option key={option.value} value={option.value}>{option.title}</option>)}
    </select></label>
    {error ? <div className="inline-error" role="alert">{error}<button className="text-button" type="button" onClick={() => setRetry(value => value + 1)}>重新读取版本</button></div> : null}
  </>
}
