import type {ModpackContentKind, ModpackContentScope} from '../../src/shared/types'

export const packContentKinds = {
  config: '配置与默认项',
  scripts: '脚本',
  datapacks: '数据包',
  quests: '任务书',
  resourcepacks: '资源包',
  shaderpacks: '光影包',
  ui: '界面资源',
  worlds: '世界与存档',
  client: '玩家预设',
  server: '服务端配置',
  other: '其他'
} satisfies Record<ModpackContentKind,string>

export interface PackContentPage {
  total: number
  nextOffset: number | null
  entries: Array<{
    path: string
    kind: ModpackContentKind
    scope: ModpackContentScope
    directory: boolean
    bytes?: number
    present: boolean
    editable: boolean
    recordedOrigin?: string
    ownerHint?: {id:string;name:string}
  }>
}

export function kubeJsScriptRole(relative: string) {
  const match=/^(?:(?:overrides|server-overrides|client-overrides)\/)?kubejs\/(client_scripts|server_scripts|startup_scripts)\/.+\.js$/i.exec(relative)
  return match?.[1]?.toLowerCase()
}

export function packScriptRole(relative: string) {
  if (/^(?:(?:overrides|server-overrides|client-overrides)\/)?scripts\/.+\.zs$/i.test(relative)) return 'crafttweaker'
  return kubeJsScriptRole(relative)
}

export interface PackScriptCheckResult {
  path: string
  revision: string
  role: string
  syntax: 'valid' | 'error'
  runtime: 'not_run'
  diagnostic?: {line?:number;column?:number;message:string}
}
