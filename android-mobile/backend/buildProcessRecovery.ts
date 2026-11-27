import { promises as fs } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import type { BuildProcessRecovery } from '../shared/taskRecovery'

const markerName = 'MODMIND_MOBILE_GRADLE_OWNER'
const taskPattern = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}'
const taskIdPattern = new RegExp('^' + taskPattern + '$')
const markerPattern = new RegExp('^' + markerName + '=(' + taskPattern + '):([1-9]\\d{0,8}):(\\d{1,20})$')
const procHost = process.platform === 'android' || process.platform === 'linux'
const vanished = (error: unknown) => ['ENOENT', 'ESRCH'].includes((error as NodeJS.ErrnoException).code ?? '')

type ProcessIdentity = { state: string; startTicks: string }
type BuildOwner = { taskId: string; pid: number; startTicks: string }
type VisibleProcess = ProcessIdentity & { marker?: BuildOwner }

export function parseProcessIdentity(text: string): ProcessIdentity {
  const end = text.lastIndexOf(')')
  const fields = text.slice(end + 1).trim().split(/\s+/)
  if (end < 0 || !/^[A-Za-z]$/.test(fields[0] ?? '') || !/^\d{1,20}$/.test(fields[19] ?? '')) {
    throw Error('进程标识无法读取')
  }
  return { state: fields[0], startTicks: fields[19] }
}

function buildMarker(environment: Buffer): BuildOwner | undefined {
  const match = environment.toString('utf8').split('\0').find(entry => entry.startsWith(markerName + '='))?.match(markerPattern)
  if (match) return { taskId: match[1], pid: Number(match[2]), startTicks: match[3] }
}

export async function gradleOwnerEnvironment(taskId: string): Promise<Record<string, string>> {
  if (!procHost) return {}
  if (!taskIdPattern.test(taskId)) throw Error('构建任务标识无效')
  const owner = parseProcessIdentity(await fs.readFile('/proc/self/stat', 'utf8'))
  return { [markerName]: taskId + ':' + process.pid + ':' + owner.startTicks }
}

async function visibleProcess(pid: number, uid: number, readMarker: boolean): Promise<VisibleProcess | undefined> {
  try {
    const base = '/proc/' + pid
    const directory = await fs.stat(base)
    if (directory.uid !== uid) return undefined
    const identity = parseProcessIdentity(await fs.readFile(base + '/stat', 'utf8'))
    if (identity.state === 'Z' || identity.state === 'X') return undefined
    return readMarker ? { ...identity, marker: buildMarker(await fs.readFile(base + '/environ')) } : identity
  } catch (error) {
    if (vanished(error)) return undefined
    throw error
  }
}

export async function reapInterruptedBuilds(taskIds: string[]): Promise<Map<string, BuildProcessRecovery>> {
  const ids = [...new Set(taskIds.filter(id => taskIdPattern.test(id)))].slice(0, 16)
  const unavailable = () => new Map<string, BuildProcessRecovery>(ids.map(id => [id, { state: 'unavailable', found: 0, reaped: 0 }]))
  const uid = process.getuid?.()
  if (!ids.length || !procHost || uid === undefined) return unavailable()
  const report = new Map<string, BuildProcessRecovery>(ids.map(id => [id, { state: 'none', found: 0, reaped: 0 }]))
  const sent: { pid: number; startTicks: string; outcome: BuildProcessRecovery }[] = []
  const scanned = new Set<string>()
  let incomplete = false
  for (let pass = 0; pass < 2; pass++) {
    const candidates = await fs.readdir('/proc').catch(() => [])
    const pids = candidates.filter(value => /^\d{1,9}$/.test(value)).map(Number).filter(pid => pid > 1 && pid !== process.pid)
    if (!candidates.length || pids.length > 4096) {
      if (pass === 0) return unavailable()
      incomplete = true
      break
    }
    for (const pid of pids) {
      try {
        const candidate = await visibleProcess(pid, uid, true)
        const marker = candidate?.marker
        if (!candidate || !marker) continue
        const outcome = report.get(marker.taskId)
        const key = pid + ':' + candidate.startTicks
        if (!outcome || scanned.has(key)) continue
        scanned.add(key)
        outcome.found++
        if (marker.pid <= 1 || marker.pid === pid) { outcome.state = 'incomplete'; continue }
        const owner = await visibleProcess(marker.pid, uid, false)
        if (owner?.startTicks === marker.startTicks) { outcome.state = 'incomplete'; continue }
        const current = await visibleProcess(pid, uid, true)
        if (!current || current.startTicks !== candidate.startTicks) continue
        if (current.marker?.taskId !== marker.taskId || current.marker.pid !== marker.pid
          || current.marker.startTicks !== marker.startTicks) { outcome.state = 'incomplete'; continue }
        try { process.kill(pid, 'SIGKILL') }
        catch (error) { if (vanished(error)) continue; throw error }
        sent.push({ pid, startTicks: current.startTicks, outcome })
      } catch (error) {
        if (!vanished(error)) incomplete = true
      }
    }
    if (!sent.length) break
  }
  const deadline = Date.now() + 2000
  while (sent.length) {
    for (let index = sent.length - 1; index >= 0; index--) {
      const record = sent[index]
      try {
        const current = await visibleProcess(record.pid, uid, false)
        if (current?.startTicks === record.startTicks) continue
        record.outcome.reaped++
        sent.splice(index, 1)
      } catch {
        record.outcome.state = 'incomplete'
        sent.splice(index, 1)
      }
    }
    if (!sent.length || Date.now() >= deadline) break
    await delay(50)
  }
  for (const { outcome } of sent) outcome.state = 'incomplete'
  for (const outcome of report.values()) {
    if (incomplete || outcome.state === 'incomplete') outcome.state = 'incomplete'
    else if (outcome.reaped > 0) outcome.state = 'reaped'
  }
  return report
}
