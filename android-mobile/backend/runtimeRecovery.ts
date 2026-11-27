import { promises as fs } from 'node:fs'
import path from 'node:path'

const MAX_NATIVE_BYTES = 8192
const appReasons: Record<number, string> = {
  0: 'unknown', 1: 'exit-self', 2: 'signalled', 3: 'system-low-memory', 4: 'java-crash',
  5: 'native-crash', 6: 'anr', 7: 'initialization-failure', 8: 'permission-change', 9: 'system-resource-limit',
  10: 'system-user-request', 11: 'user-profile-stopped', 12: 'dependency-died', 13: 'system-other',
  14: 'app-freezer', 15: 'package-state-change', 16: 'package-updated'
}
const timestamp = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8.64e15
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Math.abs(Number(value)) <= 2 ** 31 - 1
type RuntimeEvent = {
  startedAt?: unknown
  observedAt?: unknown
  userStopAt?: unknown
  backendStartedAt?: unknown
  appExit?: { timestamp?: unknown; reason?: unknown; status?: unknown }
  backendExit?: { timestamp?: unknown; code?: unknown }
}

/** App-level evidence is reserved for the user's full diagnostic export. */
export async function readRuntimeRecovery(root: string, from: string, to: string) {
  const file = path.join(root, 'runtime-recovery.json')
  try {
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_NATIVE_BYTES) return { available: false }
    const report = JSON.parse(await fs.readFile(file, 'utf8'))
    if (report.version !== 1 || !integer(report.apiLevel) || report.apiLevel < 29 || !Array.isArray(report.events)) return { available: false }
    const fromTime = Date.parse(from), toTime = Date.parse(to)
    const events = (report.events as RuntimeEvent[]).slice(-8).flatMap(value => {
      if (!value || !timestamp(value.startedAt) || !timestamp(value.observedAt) || value.startedAt > value.observedAt) return []
      const appExit = value.appExit ?? {}
      const { timestamp: appAt, reason, status } = appExit
      const validAppExit = timestamp(appAt) && appAt >= value.startedAt && appAt <= value.observedAt
        && integer(reason) && reason >= 0 && integer(status)
      const userStopAt = value.userStopAt
      const validUserStop = timestamp(userStopAt) && userStopAt >= value.startedAt && userStopAt <= value.observedAt
      const backendExit = value.backendExit ?? {}
      const { timestamp: backendAt, code } = backendExit
      const validBackend = timestamp(backendAt) && backendAt >= value.startedAt && backendAt <= value.observedAt && integer(code)
      const backendStartedAt = value.backendStartedAt
      const validBackendStarted = timestamp(backendStartedAt) && backendStartedAt >= value.startedAt && backendStartedAt <= value.observedAt
      const actualAt = validAppExit ? appAt : validUserStop ? userStopAt : validBackend ? backendAt : value.observedAt
      if (actualAt < fromTime || actualAt > toTime) return []
      return [{
        startedAt: new Date(value.startedAt).toISOString(),
        observedAt: new Date(value.observedAt).toISOString(),
        ...(validBackendStarted ? { backendStartedAt: new Date(backendStartedAt).toISOString() } : {}),
        ...(validUserStop ? { userStopRequestedAt: new Date(userStopAt).toISOString() } : {}),
        ...(validBackend ? { backendExit: { at: new Date(backendAt).toISOString(), code } } : {}),
        ...(validAppExit ? { appExit: { at: new Date(appAt).toISOString(), reason, status, category: appReasons[reason] ?? 'unknown' } } : {}),
        source: validAppExit ? 'android' : validUserStop ? 'explicit-service-stop' : validBackend ? 'backend-exit' : 'unavailable'
      }]
    })
    return { available: true, apiLevel: report.apiLevel, systemExitHistory: report.systemExitHistory === true,
      lowMemoryKillReportSupported: report.lowMemoryKillReportSupported === true, events }
  } catch { return { available: false } }
}
