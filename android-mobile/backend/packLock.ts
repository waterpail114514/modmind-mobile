import path from 'node:path'
import {manageModpackLock, restoreModpackLockBackup} from '../../src/main/modpackLockService'
import type {ProjectInfo} from '../../src/shared/types'
import {modpackLockTitles, type MobileModpackLockResult} from '../../src/shared/modpackLock'
import type {MobileJobs} from './jobs'

export async function mobilePackLock(
  project: ProjectInfo,
  input: {operation:string;revision?:string;repairId?:string},
  signal: AbortSignal,
  readJob: MobileJobs['read']
) {
  if (input.operation==='modpack_lock_restore') {
    const job=readJob(input.repairId!)
    const undo:MobileModpackLockResult['undo']=job.result?.undo
    if(job.title!==modpackLockTitles.modpack_lock_repair||job.status!=='completed'||!undo)throw Error('找不到此项目已完成的来源锁修复')
    await restoreModpackLockBackup(project,undo,signal)
    return {restored:true,repairId:job.id}
  }
  const {backupPath,backupRevision,lockRevision,duplicateFiles,errors,...result}=await manageModpackLock(
    project,{operation:input.operation==='modpack_lock_inspect'?'inspect':'repair'},{revision:input.revision,signal}
  )
  const undo=backupPath&&backupRevision&&lockRevision?{backupId:path.basename(backupPath),before:backupRevision,after:lockRevision}:undefined
  return {
    ...result,canRepair:result.canRepair&&!result.repaired&&duplicateFiles.length>0,
    duplicateCount:duplicateFiles.length,duplicateFiles:duplicateFiles.slice(0,30),
    errorCount:errors.length,errors:errors.slice(0,30).map(error=>({...error,message:error.message.slice(0,500)})),
    ...(undo?{undo}:{})
  } satisfies MobileModpackLockResult
}
