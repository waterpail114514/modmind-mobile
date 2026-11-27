import type { UploadedJarSource } from './uploadedJar'

export const vineflowerTool = {
  name: 'Vineflower', version: '1.11.1', license: 'Apache-2.0',
  release: 'https://github.com/Vineflower/vineflower/releases/tag/1.11.1',
  url: 'https://repo.maven.apache.org/maven2/org/vineflower/vineflower/1.11.1/vineflower-1.11.1.jar',
  bytes: 1_847_869, sha256: 'a615d07ddbbcd489369674f40e42df639c32be95410890b38f173d5c1e2ea39c'
} as const

export const jarSourceLimits = {
  inputBytes: 16 * 1024 ** 2, expandedInputBytes: 32 * 1024 ** 2, classes: 512,
  outputBytes: 16 * 1024 ** 2, sourceBytes: 256 * 1024, sources: 512, timeSeconds: 90,
  cacheEntries: 3, cacheDays: 7, responseBytes: 12 * 1024
} as const

export const jarDecompileTitle = (path: string) => '反编译 JAR 源码 · ' + path.replaceAll('\\', '/')
export const jarAdoptionTitle = (path: string) => '创建源码工程 · ' + path.replaceAll('\\', '/')

export interface JarSourceCursor { offset?: number; startLine?: number }
export interface JarSourceLine { line: number; text: string; truncated?: true }
export interface JarSourceResult {
  source: UploadedJarSource
  tool: typeof vineflowerTool
  toolPrepared: boolean
  unavailable?: string
  cache?: { bytes: number; files: number; expiresAt: string }
  adoption?: { minecraftVersion: string; termsVersion: string; terms: string;moduleSupported?:boolean }
  page?:
    | { kind: 'files'; files: Array<{ path: string; size: number }>; next: JarSourceCursor | null }
    | { kind: 'text'; path: string; lines: JarSourceLine[]; next: JarSourceCursor | null }
    | { kind: 'search'; matches: Array<JarSourceLine & { path: string }>; next: JarSourceCursor | null }
}
