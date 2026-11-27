import type { MobileServerBuildRef, MobileServerLog, MobileServerState, MobileServerStepResult } from './gameServer'
import { mobileFabricVersions } from './fabricTargets'

export const mobilePluginPlatforms = ['paper', 'spigot', 'folia', 'velocity'] as const
export type MobilePluginPlatform = typeof mobilePluginPlatforms[number]
export const mobilePluginNames = { paper: 'Paper', spigot: 'Spigot', folia: 'Folia', velocity:'Velocity' } as const
export const mobileVelocityVersion = '3.4.0'
export const mobilePluginVersion = '1.21.1'
export const mobilePluginVersions = mobileFabricVersions

export function mobilePluginTarget(platform: string, version: string) {
  if(platform==='velocity')return version===mobileVelocityVersion ? {loader:'velocity' as const,javaVersion:17,apiVersion:version,loaderVersion:version} : undefined
  if (!mobilePluginPlatforms.includes(platform as MobilePluginPlatform) || !mobilePluginVersions.some(value => value === version)) return undefined
  if (platform === 'folia' && version === '1.21.1') return undefined
  const revision = platform === 'spigot' && version === '1.21.11' ? 2 : 1
  const apiVersion = `${version}-R0.${revision}-SNAPSHOT`
  return { loader: platform as MobilePluginPlatform, javaVersion: version.startsWith('1.20.') ? 17 : 21, apiVersion, loaderVersion: apiVersion }
}
export const officialPaperCore = {
  version: '1.21.1', build: 133, javaMajor: 21, fileName: 'paper-1.21.1-133.jar', bytes: 49_394_394,
  sha256: '39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9',
  url: 'https://fill-data.papermc.io/v1/objects/39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9/paper-1.21.1-133.jar',
  source: 'https://fill.papermc.io/v3/projects/paper/versions/1.21.1/builds'
} as const

export const paperCommandPattern = '^[a-z0-9][a-z0-9_-]{0,39}$'
export interface MobilePaperArtifact extends MobileServerBuildRef {
  fileName: string
  bytes: number
  plugin: string
  version: string
  commands: string[]
}
export interface MobilePaperRunInput {
  artifact: MobileServerBuildRef
  command: string
  expect: string
  acceptEula: true
  trustPlugin: true
}
export interface MobilePaperReport {
  artifact: MobilePaperArtifact
  command: MobileServerStepResult
  coreLog: MobileServerLog
  enableLog: MobileServerLog
  cleaned: true
  exitCode: 0
}
export interface MobilePaperState {
  core: typeof officialPaperCore
  missingBytes: number
  ready: boolean
  artifacts: MobilePaperArtifact[]
  state?: Pick<MobileServerState, 'sessionId' | 'stage' | 'message' | 'startedAt' | 'endedAt' | 'logs'> & NonNullable<MobileServerState['paper']>
}
