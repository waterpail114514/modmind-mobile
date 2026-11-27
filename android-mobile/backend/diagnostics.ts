import { randomUUID } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'
import type { MobileJobs } from './jobs'
import { WorkspaceError, type MobileWorkspace } from './workspace'
import { readRuntimeRecovery } from './runtimeRecovery'

export const diagnosticHours = [1, 24, 168] as const
const MAX_EXPORT_BYTES = 64 * 1024
type AndroidExit = { timestamp: number; reason: number; status: number }

async function androidExitHistory(root: string, from: string, to: string) {
  const file = path.join(root, 'android-exit-history.json')
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.size > 4096) return { available: false }
    const report = JSON.parse(await fs.readFile(file, 'utf8'))
    if (!Number.isInteger(report.apiLevel) || report.apiLevel < 29 || !Array.isArray(report.records)) return { available: false }
    const fromTime = Date.parse(from), toTime = Date.parse(to)
    const records = (report.records as AndroidExit[]).slice(0, 16)
      .filter(record => record && Number.isSafeInteger(record.timestamp) && record.timestamp >= fromTime &&
        record.timestamp <= toTime && Number.isInteger(record.reason) && Number.isInteger(record.status))
      .map(({ timestamp, reason, status }) => ({ at: new Date(timestamp).toISOString(), reason, status }))
    return { available: report.available === true, apiLevel: report.apiLevel, records }
  } catch { return { available: false } }
}

// Use persisted task state and explicitly select the fields allowed to leave
// the device. Gradle output, paths and errors can contain arbitrary user data.
export function taskDiagnostics(
  workspace: MobileWorkspace,
  jobs: MobileJobs,
  input: { projectId?: string; taskId?: string; hours?: number }
) {
  const to = new Date().toISOString()
  const hours = input.hours ?? 24
  const from = new Date(Date.parse(to) - hours * 3600000).toISOString()
  const builds = workspace.taskList(input.projectId)
  const records = [
    ...builds.tasks.map(task => ({
      taskId: task.id, kind: task.kind ?? 'build', status: task.status,
      startedAt: task.startedAt, endedAt: task.endedAt,
      artifactCount: task.artifacts.length,
      exitCode: task.exitCode,
      ...(task.processRecovery ? { processRecovery: {
        state: task.processRecovery.state, found: task.processRecovery.found, reaped: task.processRecovery.reaped
      } } : {})
    })),
    ...jobs.list(input.projectId).map(job => ({
      taskId: job.id, kind: 'file-operation', status: job.status,
      startedAt: job.startedAt, endedAt: job.endedAt
    }))
  ]
  if (input.taskId && !records.some(task => task.taskId === input.taskId)) {
    throw new WorkspaceError('TASK_MISSING', '找不到此任务，记录可能已过期')
  }
  const events = records
    .filter(task => !input.taskId || task.taskId === input.taskId)
    .flatMap(({ startedAt, endedAt, status, ...task }) => [
      { taskId: task.taskId, kind: task.kind, status: 'started', at: startedAt },
      ...(status !== 'running' && endedAt ? [{ ...task, status, at: endedAt }] : [])
    ])
    .filter(event => event.at >= from && event.at <= to)
    .sort((a, b) => a.at.localeCompare(b.at))
  return { from, to, taskId: input.taskId, retention: { buildTasks: builds.limit, fileOperations: jobs.limit }, events }
}

export async function exportDiagnostics(
  workspace: MobileWorkspace,
  summary: object,
  timeline: ReturnType<typeof taskDiagnostics>,
  includeAppExitHistory: boolean
) {
  const appExitHistory = includeAppExitHistory ? await androidExitHistory(workspace.options.root, timeline.from, timeline.to) : undefined
  const runtimeRecovery = includeAppExitHistory ? await readRuntimeRecovery(workspace.options.root, timeline.from, timeline.to) : undefined
  const report = Buffer.from(JSON.stringify({ format: 'modmind-mobile-diagnostics', formatVersion: 1, ...summary, ...timeline, appExitHistory, runtimeRecovery }, null, 2))
  if (report.byteLength > MAX_EXPORT_BYTES) throw new WorkspaceError('DIAGNOSTICS_SIZE', '诊断超过 64 KiB，请缩短时间范围后重试')
  const root = path.join(workspace.options.root, 'diagnostics')
  await fs.mkdir(root, { recursive: true })
  const folder = await fs.mkdtemp(path.join(root, 'pending-'))
  try {
    const file = path.join(folder, 'modmind-android-diagnostics-' + randomUUID() + '.zip')
    const archive = new yazl.ZipFile()
    archive.addBuffer(report, 'diagnostics.json', { compress: false })
    archive.end()
    await pipeline(archive.outputStream, createWriteStream(file, { flags: 'wx', mode: 0o600 }))
    return await workspace.artifact('application', file, true)
  } finally {
    await fs.rm(folder, { recursive: true, force: true })
  }
}
