export interface ModpackLockResult {
  success: boolean
  canRepair: boolean
  repaired: boolean
  records: number
  files: number
  duplicateFiles: string[]
  errors: Array<{ fileName: string; message: string; actualSha256?: string }>
  backupPath?: string
  revision?: string | null
  lockRevision?: string
  backupRevision?: string
  recordsAfterRepair?: number
}

export const modpackLockOperations = ['modpack_lock_inspect','modpack_lock_repair','modpack_lock_restore'] as const
export const modpackLockTitles = {
  modpack_lock_inspect: '核验来源锁',
  modpack_lock_repair: '修复来源锁',
  modpack_lock_restore: '撤销来源锁修复'
} as const

export type MobileModpackLockResult = Omit<ModpackLockResult, 'backupPath' | 'lockRevision' | 'backupRevision'> & {
  duplicateCount: number
  errorCount: number
  undo?: { backupId: string; before: string; after: string }
}
