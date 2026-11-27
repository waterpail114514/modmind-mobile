import {parseAppVersion} from './appUpdatePolicy'
import {FEATURE_PLUGIN_ARCHIVE_LIMIT} from '../shared/featurePlugins'
import type {OfficialFeatureIndex,OfficialFeatureRelease} from '../shared/featureStore'

const idPattern = /^[a-z][a-z0-9-]{0,63}$/
const packageLimit = FEATURE_PLUGIN_ARCHIVE_LIMIT
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const text = (value: unknown, max: number): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= max
const strings = (value: unknown, max: number, length: number): value is string[] => Array.isArray(value) && value.length <= max && value.every(item => text(item, length))

/** Public HTTPS objects only. Bucket credentials never enter this protocol. */
export function validateOfficialFeatureIndex(value: unknown): OfficialFeatureIndex {
  if (!object(value) || value.format !== 'modmind-feature-catalog' || value.schemaVersion !== 1 || !text(value.generatedAt, 50) || !Number.isFinite(Date.parse(value.generatedAt)) || !Array.isArray(value.features) || value.features.length > 100) throw new Error('官方功能目录格式不正确')
  const seen = new Set<string>()
  const features = value.features.map(raw => {
    if (!object(raw) || !text(raw.id,64) || !idPattern.test(raw.id) || seen.has(raw.id) || !text(raw.name,80) || !text(raw.description,1500) || !text(raw.version,80) || !parseAppVersion(raw.version) || !text(raw.hostVersion,80) || !Number.isSafeInteger(raw.apiVersion) || !text(raw.sha256,64) || !/^[a-f0-9]{64}$/.test(raw.sha256) || !Number.isSafeInteger(raw.size) || Number(raw.size) <= 0 || Number(raw.size) > packageLimit || !text(raw.publishedAt,50) || !Number.isFinite(Date.parse(raw.publishedAt)) || !strings(raw.changelog,20,500) || !strings(raw.dependencies,32,64) || raw.dependencies.some(id => !idPattern.test(id) || id === raw.id) || new Set(raw.dependencies).size !== raw.dependencies.length || !strings(raw.groups,16,40)) throw new Error('官方功能目录包含无效或重复的功能')
    if (!['mmfeature', 'mmstudio'].some(extension => raw.path === `features/packages/${raw.id}/${raw.version}/${raw.sha256}.${extension}`) || /[\\/%?#]/.test(raw.version)) throw new Error('官方功能下载路径无效')
    if (raw.target !== undefined && (!object(raw.target) || !text(raw.target.platform,20) || !text(raw.target.arch,20))) throw new Error('官方功能平台信息无效')
    seen.add(raw.id)
    return structuredClone(raw) as unknown as OfficialFeatureRelease
  })
  for (const entry of features) if (entry.dependencies.some(id => !seen.has(id))) throw new Error(`官方功能目录缺少 ${entry.name} 的依赖`)
  const visiting = new Set<string>(), visited = new Set<string>(), byId = new Map(features.map(entry => [entry.id,entry]))
  const visit = (id: string): void => { if (visiting.has(id)) throw new Error('官方功能目录存在循环依赖'); if (visited.has(id)) return; visiting.add(id); byId.get(id)!.dependencies.forEach(visit); visiting.delete(id); visited.add(id) }
  features.forEach(entry => visit(entry.id))
  return { format: 'modmind-feature-catalog', schemaVersion: 1, generatedAt: value.generatedAt, features }
}
