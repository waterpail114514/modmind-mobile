import type { MobileGameTestReport } from './gameServer'

export type MobileTestTarget = 'build' | 'junit' | 'gametest' | 'client' | 'dedicated-server'
export type MobileTestStatus = 'not_run' | 'unsupported' | 'running' | 'passed' | 'observed' | 'failed' | 'incomplete'

export interface MobileTestEvidence {
  target: MobileTestTarget
  status: MobileTestStatus
  detail: string
  reference?: { kind: 'gradle-task' | 'server-session' | 'game-test-session'; id: string; startedAt: string; endedAt?: string; module?: string }
  junit?: { executed: number; failed: number; skipped: number }
  gameTest?: MobileGameTestReport
}

export interface MobileTestMatrixState {
  projectId: string
  source: 'mobile-local-history'
  sourceRevisionVerified: false
  rows: MobileTestEvidence[]
}

export interface MobileCiWorkflow {
  projectId: string
  source: 'generated-github-actions'
  file: '.github/workflows/modmind-verify.yml'
  runner: 'ubuntu-24.04'
  jobs: ('build' | 'junit')[]
  yaml?: string
  notes: string[]
}

export interface GiteePreflight {
  projectId:string
  commit:string|null
  branch:string|null
  repository:string|null
  files:{file:string;name:string;stages:number;sha256:string}[]
  notes:string[]
}
