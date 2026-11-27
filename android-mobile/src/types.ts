import type {ModpackArchiveReport} from '../../src/main/modpackService'
import type {ModpackExportMode} from '../../src/shared/production'
import type {BuildProcessRecovery} from '../shared/taskRecovery'

export type Studio = 'mod' | 'modpack' | 'server-plugin'
export interface Project { id: string; name: string; namespace: string; kind: Studio; loader: string; minecraftVersion: string; createdAt: string; mobileDraft?:boolean; buildSystem?: 'maven' | 'ant' | 'bazel' | 'sbt' }
export interface FileEntry { name: string; path: string; directory: boolean; size: number }
export interface Document { path: string; content: string; revision: string | null; exists: boolean; readOnly?: boolean; segment?: { index: number; count: number; bytes: number; eol: '\n' | '\r\n'; reason?: string } }
export interface TextReferenceInput { path: string; revision: string; segment?: number; from?: number; to?: number }
export interface TextReference extends TextReferenceInput { preview: string; bytes: number; firstLine?: number; lastLine?: number }
export interface Artifact { id: string; name: string; size: number; sha256: string; projectId: string }
export interface PackExportArtifact extends Artifact { release: { version: string; summary: string; nextVersion: string; requestId: string; exportedAt: string; mode?: ModpackExportMode; report?: ModpackArchiveReport } }
export interface PackExportState { version: string; summary: string; mode: ModpackExportMode; artifacts: PackExportArtifact[] }
export interface BuildNetworkFailure { code: 'cache-missing' | 'proxy' | 'certificate' | 'distribution' | 'mirror' | 'repository'; host?: string }
export interface Task { id: string; projectId: string; module?: string; kind?:'build'|'project-test'|'dependency-preflight';evidence?:{gameVerified:false;projectTests?:string;count?:number;failed?:number;skipped?:number;dependencyConfigurations?:number};status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'; phase: string; startedAt: string; endedAt?: string; exitCode?: number | null; log?: string; artifacts: Artifact[]; error?: string; offline?: boolean; networkFailures?: BuildNetworkFailure[]; processTracked?: boolean; processRecovery?: BuildProcessRecovery; buildSource?: { scope: 'fabric-root-v1'; revision: string; artifactIds: string[] } }
export interface BuildLocation { path: string; line: number; message: string; editable: boolean }
export interface TaskLogPage {
  content: string; page: number; nextPage: number | null; truncated: boolean; running: boolean
  availability: 'saved' | 'empty' | 'missing' | 'unavailable'
  locations: BuildLocation[]
  locationsTruncated: boolean
  artifacts: { id: string; name: string; state: 'available' | 'expired' | 'unavailable' }[]
}
export interface Environment { connected: boolean; bundled: boolean; message?: string; version?: string; node?: string; java?: boolean }
export interface RpcError extends Error { code?: string }
