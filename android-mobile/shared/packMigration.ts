import type { JavaLoaderKind, ModpackMigrationContentAssessment } from '../../src/shared/types'
import { mobileFabricVersions } from './fabricTargets'
import { mobileJava17ModVersion, mobileNeoForgeVersion } from './modTargets'

type Target = { loader: JavaLoaderKind; minecraftVersion: string }
export const packMigrationTargets: Target[] = [
  ...mobileFabricVersions.map(minecraftVersion => ({loader:'fabric' as const,minecraftVersion})),
  {loader:'quilt',minecraftVersion:mobileJava17ModVersion},
  {loader:'forge',minecraftVersion:mobileJava17ModVersion},
  {loader:'neoforge',minecraftVersion:mobileNeoForgeVersion}
]

export const packMigrationTargetId = (target: Target) => `${target.loader}/${target.minecraftVersion}`

export interface PackMigrationPreview {
  revision?: string
  blocked?: string
  lockWarning?: string
  replacements?: { path: string; name: string; modrinthProjectId?: string }[]
  source: Target
  target: Target & {loaderVersion:string;javaVersion:number}
  downgrade: boolean
  loaderChanged: boolean
  mods: number
  modules: {total:number;names:string[]}
  content: ModpackMigrationContentAssessment[]
  findings: {id:string;label:string;status:'warning'|'failed';detail:string;path?:string}[]
}

export type PackMigrationChoice = { source: string } & (
  { path: string; sha256: string } | { versionId: string }
)
export type PackMigrationVersion = { id: string; name: string; fileName: string; bytes?: number }
export interface PackMigrationRecord {
  sourceProjectId: string
  targetProjectId: string
  target: string
  revision: string
  createdAt: string
  files: string[]
  omitted: string[]
  state: 'created' | 'undone'
}
