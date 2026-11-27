import type { ServerPackDeploymentPlan, ServerPackDeploymentReceipt } from './serverPack'
import { androidJavaThermalProfile } from './androidJavaThermal'

export const officialServerCore = {
  version: '1.21.1',
  javaMajor: 21,
  bytes: 51627615,
  sha1: '59353fb40c36d304f2035d51e7d6e6baa98dc05c',
  sha256: 'e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb',
  url: 'https://piston-data.mojang.com/v1/objects/59353fb40c36d304f2035d51e7d6e6baa98dc05c/server.jar'
} as const

export const supportedServerCores = [{ ...officialServerCore,
  metadataUrl: 'https://piston-meta.mojang.com/v1/packages/82ba6501da174a665c1787775f946487422f2432/1.21.1.json',
  unpackedMiB: 55
}, {
  version: '1.20.1',
  javaMajor: 17,
  bytes: 47791053,
  sha1: '84194a2f286ef7c14ed7ce0090dba59902951553',
  sha256: '3af73a9dc5a102e38147946360dd27d4d70bae7055bf91cf2151cd5d121b79e0',
  url: 'https://piston-data.mojang.com/v1/objects/84194a2f286ef7c14ed7ce0090dba59902951553/server.jar',
  metadataUrl: 'https://piston-meta.mojang.com/v1/packages/72ae93b0934df5541860e3e6b72cf883c74da491/1.20.1.json',
  unpackedMiB: 51
}, {
  version: '1.20.4', javaMajor: 17, bytes: 49150256,
  sha1: '8dd1a28015f51b1803213892b50b7b4fc76e594d',
  sha256: 'c03fa6f39daa69ddf413c965a3a83084db746a7a138ce535a693293b5472d363',
  url: 'https://piston-data.mojang.com/v1/objects/8dd1a28015f51b1803213892b50b7b4fc76e594d/server.jar',
  metadataUrl: 'https://piston-meta.mojang.com/v1/packages/bd984a42a9b403c620eae6cd77a1095850ca4479/1.20.4.json',
  unpackedMiB: 52
}, {
  version: '1.21.4', javaMajor: 21, bytes: 56880250,
  sha1: '4707d00eb834b446575d89a61a11b5d548d8c001',
  sha256: '1066970b09e9c671844572291c4a871cc1ac2b85838bf7004fa0e778e10f1358',
  url: 'https://piston-data.mojang.com/v1/objects/4707d00eb834b446575d89a61a11b5d548d8c001/server.jar',
  metadataUrl: 'https://piston-meta.mojang.com/v1/packages/87fcc1eec25874d12bca737d6579a247ce2d2746/1.21.4.json',
  unpackedMiB: 60
}, {
  version: '1.21.11', javaMajor: 21, bytes: 56327581,
  sha1: '64bb6d763bed0a9f1d632ec347938594144943ed',
  sha256: 'f83b8e093865806f931c7e34aae41b177d4c076335263dd124c75d6d65dd1726',
  url: 'https://piston-data.mojang.com/v1/objects/64bb6d763bed0a9f1d632ec347938594144943ed/server.jar',
  metadataUrl: 'https://piston-meta.mojang.com/v1/packages/812ee7fdfdf648bb872f7a1dca33718de4e786b4/1.21.11.json',
  unpackedMiB: 60
}] as const
export type OfficialServerCore = typeof supportedServerCores[number]
export const officialServerCoreFor = (version: string | undefined) => supportedServerCores.find(core => core.version === version)
const serverJavaLoaders = new Set(['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'])
export const officialProjectServerCore = (project: { minecraftVersion?: string; loader: string }) =>
  serverJavaLoaders.has(project.loader) ? officialServerCoreFor(project.minecraftVersion) : undefined

export const serverProfiles = ['vanilla', 'fabric'] as const
export type MobileServerProfile = typeof serverProfiles[number]
export const fabricServerVersion = '0.19.3'
export const fabricProfileSource = 'https://meta.fabricmc.net/v2/versions/loader/1.21.1/0.19.3/server/json'
const fabricMaven = 'https://maven.fabricmc.net/'
export const fabricServerLibraries = [
  ['org/ow2/asm/asm/9.10.1/asm-9.10.1.jar', 126151, 'ed825d10ab1399c8c0cb669e688cf0c8c82629b4c8399b58352b68e92ca10fcb'],
  ['org/ow2/asm/asm-analysis/9.10.1/asm-analysis-9.10.1.jar', 35140, 'dede75a21306b65974ecd8f87114ff6970f09fb794157a4ca09ab25c888c2bfc'],
  ['org/ow2/asm/asm-commons/9.10.1/asm-commons-9.10.1.jar', 74840, '6d0abefb7cbf972ea16edb37ec14835372505063a45f976ab7ea889ed9497895'],
  ['org/ow2/asm/asm-tree/9.10.1/asm-tree-9.10.1.jar', 51958, '3dfb0d5b6a106cd40b5b250e39935fbf2f927f4477546a5369a3ac609cf0506b'],
  ['org/ow2/asm/asm-util/9.10.1/asm-util-9.10.1.jar', 95628, '1bb99d091fba2597dc6d51193e9bbcf0d8447e7ed96bd8f0198b18152f09655c'],
  ['net/fabricmc/sponge-mixin/0.17.3+mixin.0.8.7/sponge-mixin-0.17.3+mixin.0.8.7.jar', 1540060, '9e90efec71d2bad5b96c9089f019d14a8603227d3c5f408d12f53fae89d99d41'],
  ['net/fabricmc/intermediary/1.21.1/intermediary-1.21.1.jar', 657725, '6059157dfb4a536ec151697004f74f6004b7d346b289c2f89849e0e585aa36fa'],
  ['net/fabricmc/fabric-loader/0.19.3/fabric-loader-0.19.3.jar', 1976502, '73eed8c34bbad0320a2a3cba5346351e822f74f82b3f3c060574068474132958']
].map(([coordinate, bytes, sha256]) => ({
  fileName: String(coordinate).split('/').at(-1)!, url: fabricMaven + coordinate, bytes: Number(bytes), sha256: String(sha256)
}))
export const fabricGameTestLibraries = [
  ['fabric-api-base', '0.4.42+6573ed8c19', 31142, '6921082d59e5df6a7fb03f4bf57b0bc543fede848d236eb1d2fb85e7a0091505'],
  ['fabric-resource-loader-v0', '1.3.1+5b5275af19', 119077, '8b87d1d8070d9735923e27f53b9c1fa93767927869b17259ee9e5d880b053005'],
  ['fabric-gametest-api-v1', '2.0.5+6fc22b9919', 36953, '1844602aba201ca58a2d02c4dbb51435fa33d6c6b25ace2d158db44ab1688125'],
].map(([artifact, version, bytes, sha256]) => {
  const fileName = `${artifact}-${version}.jar`
  return { fileName, url: `${fabricMaven}net/fabricmc/fabric-api/${artifact}/${version}/${fileName}`, bytes: Number(bytes), sha256: String(sha256) }
})
export const serverJavaProfile = { major: 21, minHeapMiB: 256, maxHeapMiB: 1024, processors: 2 } as const
export const androidServerJavaProfile = { ...serverJavaProfile, ...androidJavaThermalProfile } as const
export type MobileServerJavaProfile = typeof serverJavaProfile | typeof androidServerJavaProfile
export const serverDependencyLimits = { count: 8, fileBytes: 32 * 1024 * 1024, totalBytes: 128 * 1024 * 1024 } as const

export interface MobileServerPreparation {
  profile: MobileServerProfile
  core: OfficialServerCore
  java: MobileServerJavaProfile
  loader?: { version: typeof fabricServerVersion; source: string; libraries: typeof fabricServerLibraries }
  enabled: boolean
  unavailable?: string
  coreBytes: number
  loaderBytes: number
  coreCached: boolean
  loaderCached: boolean
  estimatedUnpackedMiB: number
}

export interface MobileServerDependency {
  path: string
  sha256: string
}

export interface MobileServerBuildRef {
  taskId: string
  artifactId: string
  sourceRevision: string
  sha256: string
}

export interface MobileServerBuildArtifact extends MobileServerBuildRef {
  fileName: string
  bytes: number
  modId: string
  modVersion: string
  side: 'server' | 'both'
  gameTestClasses?: string[]
}

export interface MobileServerBuildCandidates {
  artifacts: MobileServerBuildArtifact[]
  message?: string
}

export interface MobileServerCore {
  version: OfficialServerCore['version']
  javaMajor: OfficialServerCore['javaMajor']
  source: 'official' | 'file'
  fileName: string
  bytes: number
  sha256: string
}

export interface MobileServerLog {
  seq: number
  at: string
  stream: 'stdout' | 'stderr'
  text: string
}

export const serverControlModes = ['shared', 'paused', 'human'] as const
export type MobileServerControlMode = typeof serverControlModes[number]
export interface MobileServerControl {
  mode: MobileServerControlMode
  sessionId: string
  checkedAt: string
  ticks: 'running' | 'frozen' | 'unknown'
  evidence?: MobileServerLog
}

export interface MobileServerObservation {
  source: 'dedicated-server-console'
  projectId: string
  sessionId: string
  version: OfficialServerCore['version']
  profile: MobileServerProfile
  observedAt: string
  world: { dimension: 'minecraft:overworld'; gameTimeTicks: number; difficulty: 'peaceful' | 'easy' | 'normal' | 'hard' }
  players: { online: number; max: number; names: string[] }
  entities: { center: 'server-console' | 'protocol-player'; radiusBlocks: number; type?: string; count: number; capped: boolean }
  firstSeq: number
  lastSeq: number
  evidence: { gameTime: MobileServerLog; difficulty: MobileServerLog; players: MobileServerLog; entities: MobileServerLog }
}

export interface MobileServerStartOptions {
  acceptEula: boolean
  port?: number
  dataPack?: string
  profile?: MobileServerProfile
  dependencies?: MobileServerDependency[]
  trustDependencies?: boolean
}

export interface MobileServerStep {
  command: string
  expect?: string[]
  timeoutMs?: number
}

export interface MobileServerStepResult {
  command: string
  passed: boolean
  missing: string[]
  logs: MobileServerLog[]
  firstSeq: number
  lastSeq: number
  message?: string
}

export interface MobileServerScenarioResult {
  sessionId: string
  passed: boolean
  steps: MobileServerStepResult[]
  status?: 'running' | 'passed' | 'failed' | 'stopped' | 'interrupted'
  revision?: string
  totalSteps?: number
  attemptedSteps?: number
  message?: string
}

export interface MobileServerScenarioDraft {
  name: string
  profile: MobileServerProfile
  minecraftVersion?: OfficialServerCore['version']
  dataPack?: string
  dataPackSha256?: string
  dependencies: MobileServerDependency[]
  buildArtifact?: MobileServerBuildArtifact
  packRevision?: string
  packDeployment?: ServerPackDeploymentPlan
  steps: MobileServerStep[]
}

export interface MobileServerSavedScenario {
  revision: string
  draft: MobileServerScenarioDraft
}

export type MobileServerScenarioInput = Omit<MobileServerScenarioDraft, 'minecraftVersion' | 'dataPackSha256' | 'dependencies' | 'buildArtifact' | 'packDeployment'> & {
  dependencies: { path: string; sha256?: string }[]
  buildArtifact?: MobileServerBuildRef
}

export interface MobileServerIsolatedResult extends MobileServerScenarioResult {
  revision: string
  profile: MobileServerProfile
  cleaned: true
  deployedBuild?: MobileServerBuildArtifact
  deployedPack?: ServerPackDeploymentReceipt
}

export interface MobileGameTestReport {
  status: 'passed' | 'failed' | 'incomplete'
  executed: number
  failed: number
  projectTests: number
  cases: { name: string; passed: boolean; failure?: string }[]
}

export const serverProtocolProfiles = {
  '1.20.1': { version: '1.20.1', protocol: 763, configuration: 'not_applicable' },
  '1.21.1': { version: '1.21.1', protocol: 767, configuration: true }
} as const satisfies Partial<Record<OfficialServerCore['version'], unknown>>
export type MobileProtocolProfile = typeof serverProtocolProfiles[keyof typeof serverProtocolProfiles]
export const serverProtocolProfileFor = (version: OfficialServerCore['version']): MobileProtocolProfile | undefined =>
  Object.hasOwn(serverProtocolProfiles, version) ? serverProtocolProfiles[version as keyof typeof serverProtocolProfiles] : undefined

export type MobileProtocolEvidence = MobileProtocolProfile & {
  login: true
  play: true
  chunk: { x: number; z: number; bytes: number }
  packets: number
  readyMs: number
  roster: [0, 1, 0]
  before: [number, number, number]
  after: [number, number, number]
  consoleSeq: { first: number; last: number }
  observation?: MobileServerObservation
}
export type MobileProtocolReport = MobileProtocolEvidence & { cleaned: true }

export interface MobileProtocolState {
  enabled: boolean
  state?: Pick<MobileServerState, 'sessionId' | 'stage' | 'message' | 'startedAt' | 'endedAt'> & { report?: MobileProtocolReport }
}

export interface MobileServerState {
  paper?: { report?: import('./serverPlugin').MobilePaperReport; attempt?: MobileServerStepResult }
  gameTest?: { report?: MobileGameTestReport }
  protocol?: { report?: MobileProtocolReport }
  projectId: string
  stage: 'idle' | 'preparing' | 'starting' | 'running' | 'stopping' | 'stopped' | 'error' | 'interrupted'
  running: boolean
  message: string
  core?: MobileServerCore
  officialCached: boolean
  sessionId?: string
  dataPack?: string
  profile?: MobileServerProfile
  dependencies?: MobileServerDependency[]
  port?: number
  address?: string
  startedAt?: string
  readyAt?: string
  endedAt?: string
  logs: MobileServerLog[]
  control?: MobileServerControl
  isolated?: boolean
  lastScenario?: MobileServerScenarioResult
  lastObservation?: MobileServerObservation
  deployedBuild?: MobileServerBuildArtifact
  deployedPack?: ServerPackDeploymentReceipt
}
