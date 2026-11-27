import type { ModpackContentItem, ModpackContentKind, ModpackMigrationContentAssessment } from './types'

const sensitive = new Set<ModpackContentKind>(['config', 'scripts', 'datapacks', 'quests', 'resourcepacks', 'ui', 'worlds', 'server'])

export function assessModpackMigrationContent(kind: ModpackContentKind, items: ModpackContentItem[], downgrade: boolean): ModpackMigrationContentAssessment {
  const blocked = kind === 'worlds' && downgrade
  return {
    kind,
    count: items.length,
    paths: items.map(item => item.path).slice(0, 8),
    status: blocked ? 'blocked' : sensitive.has(kind) ? 'review' : 'compatible',
    reason: blocked
      ? '世界降级不可逆，默认不复制；只能在副本上人工验证'
      : sensitive.has(kind)
        ? '会复制到目标包，但格式、注册 ID 和配置键仍需启动后验证'
        : '可作为普通覆盖内容复制，仍会保留在迁移报告中',
    copyByDefault: !blocked
  }
}
