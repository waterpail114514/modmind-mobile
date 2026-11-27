export type ShaderpackSource = {kind:'project'|'device';path:string} | {kind:'remote';host:string}

export interface ShaderpackDetail {
  path: string
  size: number
  sha256: string
  root: string
  files: number
  stages: number
  stagePaths: string[]
  properties: boolean
  source?: ShaderpackSource
}
