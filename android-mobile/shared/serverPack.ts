import type { ModpackModuleSide } from '../../src/shared/types'

export interface ServerPackMod {
  key: string
  fileName: string
  side: ModpackModuleSide
  source: 'lock' | 'jar' | 'module'
  sha256?: string
  size?: number
  detail?: string
}

export type ServerPackOperation = 'add' | 'remove' | 'restore'

export interface ServerPackChange {
  operation: ServerPackOperation
  key: string
}

export interface ServerPackState {
  projectId: string
  minecraftVersion: string
  loader: string
  revision: string
  mods: ServerPackMod[]
  available: ServerPackMod[]
  skipped: ServerPackMod[]
  lastChange?: { key: string; fileName: string; included: boolean }
}

export interface ServerPackPreview extends ServerPackChange {
  projectId: string
  revision: string
  mod: ServerPackMod
  before: { included: boolean; count: number }
  after: { included: boolean; count: number }
}

export interface ServerPackExportEstimate {
  revision: string
  modBytes: number
  configBytes: number
  runtimeBytes: number
  archivePeakBytes: number
  externalCoreBytes: number
  unavailable?: string
}

export interface ServerPackDeploymentPlan {
  revision: string
  manifestRevision: string
  minecraftVersion: '1.21.1'
  loaderVersion: '0.19.3'
  mods: { fileName: string; sha256: string; bytes: number }[]
  jarBytes: number
  mutableFiles: number
  mutableBytes: number
}

export interface ServerPackDeploymentReceipt {
  revision: string
  mods: number
  copiedJars: number
  copiedJarBytes: number
  reusedJars: number
  reusedJarBytes: number
  mutableFiles: number
  mutableBytes: number
}
