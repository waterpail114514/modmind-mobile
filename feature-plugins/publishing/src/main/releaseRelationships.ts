import type {ProjectInfo} from '../../../../src/shared/types'
import {readAddonRelationships} from '../../../relationships/src/main/addonRelationshipService'

export async function platformRelationships(project: ProjectInfo, provider: 'modrinth' | 'curseforge', requiredModIds: string[] = []): Promise<Array<{ projectId: string; slug?: string; role: 'required' | 'optional' }>> {
  const manifest = await readAddonRelationships(project)
  const direct = manifest.relationships.filter(entry => !entry.automatic && entry.role !== 'test')
  const registered = new Set(direct.filter(entry => entry.role === 'required').flatMap(entry => [entry.primaryModId, ...entry.modIds]))
  const missing = requiredModIds.filter(id => !registered.has(id))
  if (missing.length) throw new Error('请在项目依赖中登记产物声明的必需前置并关联目标平台：' + missing.join('、'))
  const relationships: Array<{ projectId: string; slug?: string; role: 'required' | 'optional' }> = []
  for (const entry of direct) {
    if (entry.provider === 'private') throw new Error(`${entry.name} 是私人定制前置，无法在 ${provider === 'modrinth' ? 'Modrinth' : 'CurseForge'} 建立可靠的发布关系`)
    const link = entry.platformLinks?.[provider]
      ?? (entry.provider === provider && entry.projectId ? { projectId: entry.projectId, slug: entry.slug } : undefined)
    if (!link) throw new Error(`${entry.name} 尚未匹配到 ${provider === 'modrinth' ? 'Modrinth' : 'CurseForge'} 项目，不能一键发布`)
    relationships.push({ projectId: link.projectId, slug: link.slug, role: entry.role === 'optional' ? 'optional' : 'required' })
  }
  return relationships
}
