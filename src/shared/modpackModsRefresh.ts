export const modpackModsRefreshTitle = '对账模组'

export interface ModpackModsRefresh {
  directory: string
  scanned: number
  updated: boolean
  added: { count: number; files: string[] }
  missing: { count: number; files: string[] }
  replaced: { count: number; files: string[] }
  duplicates: {
    count: number
    groups: Array<{ kind: 'name' | 'bytes'; count: number; files: string[] }>
  }
  blockedByDuplicateNames: boolean
}
