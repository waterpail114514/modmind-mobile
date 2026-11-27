import type { MobileFabricVersion } from './fabricTargets'

export interface FabricMigrationChange {
  path: string
  setting: string
  before: string
  after: string
}

export interface FabricMigrationPreview {
  source: string
  target: MobileFabricVersion
  revision: string | null
  changes: FabricMigrationChange[]
  blockers: string[]
  files: number
  bytes: number
  javaFiles: number
  verification: 'build_required'
}
