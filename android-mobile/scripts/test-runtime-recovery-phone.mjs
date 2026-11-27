// Default reads the journal. Destructive modes require an idle dedicated debug test phone and an explicit flag.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yauzl from 'yauzl'
import { command, measure } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const app = 'dev.modmind'
const base = 'http://127.0.0.1:19087'
const appData = 'files/home/.modmind-mobile/'
const mode = process.argv.find(value => value.startsWith('--mode='))?.slice(7) ?? 'read'
assert.ok(['read', 'force-stop', 'app-crash', 'backend-kill'].includes(mode))
const request = (route, signal = AbortSignal.timeout(3000)) => fetch(base + route, {
  headers: { 'x-modmind-token': phoneToken() }, signal
})
async function health() {
  const response = await request('/health')
  assert.ok(response.ok)
  return response.json()
}
const boot = () => command(['shell', 'run-as', app, 'cat', appData + 'runtime-boot.json']).then(JSON.parse)
const readLedger = () => command(['shell', 'run-as', app, 'cat', appData + 'runtime-recovery.json']).then(JSON.parse)
const idle = async () => {
  const { activity } = await health()
  assert.ok(activity && ['build', 'job', 'server', 'ai', 'assets'].every(key => activity[key] === false),
    'A current debug APK and idle ModMind environment are required')
}
async function waitFor(check, ms, error) {
  const expires = Date.now() + ms
  do {
    const value = await check()
    if (value) return value
    await delay(350)
  } while (Date.now() < expires)
  throw Error(error)
}
async function processes() {
  return (await command(['shell', 'ps', '-A', '-o', 'PID,PPID,ARGS'])).split(/\r?\n/).flatMap(line => {
    const row = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/)
    return row ? [{ pid: Number(row[1]), parent: Number(row[2]), args: row[3] }] : []
  })
}
async function liveProcessIdentity(pid) {
  const stat = await command(['shell', 'run-as', app, 'cat', '/proc/' + pid + '/stat']).catch(() => '')
  const end = stat.lastIndexOf(')')
  const fields = stat.slice(end + 1).trim().split(/\s+/)
  return end >= 0 && !['Z', 'X'].includes(fields[0]) && /^\d+$/.test(fields[19] ?? '') ? fields[19] : undefined
}
async function diagnostic() {
  const artifact = await phoneRpc('settings', { operation: 'diagnostics', hours: 1 })
  const response = await request('/artifact/' + artifact.id, AbortSignal.timeout(5000))
  assert.ok(response.ok)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.ok(bytes.length < 70 * 1024)
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, value) => error ? reject(error) : resolve(value)))
  try {
    return await new Promise((resolve, reject) => {
      zip.once('error', reject)
      zip.once('entry', entry => {
        assert.equal(entry.fileName, 'diagnostics.json')
        zip.openReadStream(entry, (error, stream) => {
          if (error) { reject(error); return }
          const chunks = []
          stream.on('data', chunk => chunks.push(chunk))
          stream.on('error', reject)
          stream.on('end', () => {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) }
            catch (error) { reject(error) }
          })
        })
      })
      zip.readEntry()
    })
  } finally { zip.close() }
}

if (mode === 'read') {
  const info = await health()
  const ledger = await readLedger().catch(() => null)
  console.log(JSON.stringify({ mode, version: info.version, apiLevel: ledger?.apiLevel,
    events: ledger?.events.map(value => ({ startedAt: value.startedAt, observedAt: value.observedAt,
      appExit: value.appExit, backendExit: value.backendExit, userStopAt: value.userStopAt })) ?? [] }, null, 2))
} else {
  assert.ok(process.argv.includes('--isolated-test-device'), 'Confirm an idle dedicated test device with --isolated-test-device')
  await idle()
  const previous = await boot()
  assert.ok(Number.isSafeInteger(previous.appPid) && previous.appPid > 1 && Number.isSafeInteger(previous.backendStartedAt))
  const out = path.resolve(import.meta.dirname, '../test-results/runtime-recovery-phone', mode + '-' + Date.now())
  await fs.mkdir(out, { recursive: true })
  const expectedAppExit = mode === 'force-stop' ? [10] : mode === 'app-crash' ? [4,5] : undefined
  const evidence = { mode, expectedAppExit, previousRunStartedAt: previous.startedAt }
  let fixture, ownTask, attached
  const task = (operation, input = {}) => phoneRpc('task', { projectId: fixture.id, operation, ...input })
  const tasks = async () => (await phoneRpc('query', { operation: 'tasks', projectId: fixture.id })).tasks
  const stop = () => ownTask ? task('cancel', { taskId: ownTask }).catch(() => {}) : undefined
  const waitBoot = () => waitFor(async () => {
    const current = await boot().catch(() => null)
    if (!current || current.startedAt === previous.startedAt) return false
    return health().then(() => current, () => false)
  }, 55_000, 'Fresh backend did not become ready')
  try {
    if (mode !== 'backend-kill') {
      if (mode === 'force-stop') await command(['shell', 'am', 'force-stop', app])
      else await command(['shell', 'am', 'crash', '--user', 'current', app])
      await waitFor(async () => !(await processes()).some(value => value.pid === previous.appPid && value.args === app),
        15_000, 'Previous app PID still alive')
      await command(['shell', 'am', 'start', '-W', '-f', '0x10008000', '-n', app + '/dev.modmind.mobile.MainActivity'], 20000)
      const current = await waitBoot()
      assert.notEqual(current.appPid, previous.appPid)
    } else {
      fixture = await phoneRpc('create', { name: '构建进程恢复验收', namespace: 'runtime_recovery_' + Date.now(), kind: 'mod' })
      // A real dependency-free Java build keeps this recovery experiment within the phone's thermal budget.
      const buildFile = await phoneRpc('query', { operation: 'read', projectId: fixture.id, path: 'build.gradle' })
      await phoneRpc('write', { operation: 'save', projectId: fixture.id, path: 'build.gradle', revision: buildFile.revision,
        content: "plugins { id 'java' }\nsourceSets.main.java.setSrcDirs(['recovery-src'])\n" })
      await phoneRpc('write', { operation: 'save', projectId: fixture.id, path: 'recovery-src/Probe.java', revision: null,
        content: 'public final class Probe { public static int answer() { return 42; } }\n' })
      const completed = await measure('runtime-recovery-completed-baseline', async () => {
        ownTask = (await task('build', { offline: true })).id
        return waitFor(async () => {
          const value = (await tasks()).find(value => value.id === ownTask)
          return value?.status !== 'running' && value
        }, 145_000, 'Offline build did not finish')
      }, { durationMs: 150_000, intervalMs: 2500, stop })
      assert.equal(completed.result.status, 'completed', completed.result.error)
      assert.ok(completed.result.artifacts.some(value => value.name.endsWith('.jar')))
      const completedId = ownTask
      ownTask = undefined
      await idle()
      const source = await phoneRpc('query', { operation: 'read', projectId: fixture.id, path: 'build.gradle' })
      await phoneRpc('write', { operation: 'save', projectId: fixture.id, path: 'build.gradle',
        content: source.content + "\n tasks.named('build') { doFirst { Thread.sleep(60000) } }\n", revision: source.revision })
      attached = await phonePage()
      await measure('runtime-recovery-backend-kill', async () => {
        ownTask = (await task('build', { offline: true })).id
        const { node, java, javaIdentity } = await waitFor(async () => {
          const list = await processes()
          const candidates = list.filter(row => row.parent === previous.appPid && /\/\.modmind-mobile\/runtime\/server\.mjs(?:\s|$)/.test(row.args))
          if (candidates.length !== 1) return false
          const node = candidates[0]
          const java = list.find(row => row.parent === node.pid && /(?:\/java\b|java\s+-D)/.test(row.args))
          const javaIdentity = java && await liveProcessIdentity(java.pid)
          return javaIdentity && { node, java, javaIdentity }
        }, 20_000, 'Test build did not start a Java child')
        const { activity } = await health()
        assert.ok(activity.build && !activity.job && !activity.server && !activity.ai && !activity.assets)
        assert.ok((await processes()).some(row => row.pid === node.pid && row.parent === node.parent && row.args === node.args))
        await command(['shell', 'run-as', app, 'kill', '-9', String(node.pid)])
        await waitFor(async () => {
          const stopped = await boot().catch(() => null)
          return stopped?.startedAt === previous.startedAt && stopped.backendExit?.code === 137
        }, 10_000, 'Node SIGKILL exit code was not observed by the Android host')
        const javaSurvivedOwner = await liveProcessIdentity(java.pid) === javaIdentity
        await attached.page.evaluate(() => window.ModMindNative.invoke(crypto.randomUUID(), 'connect', '{}'))
        const current = await waitBoot()
        assert.equal(current.appPid, previous.appPid)
        const rows = await tasks()
        const recovered = rows.find(value => value.id === ownTask)
        assert.equal(rows.find(value => value.id === completedId).status, 'completed')
        assert.equal(recovered.status, 'interrupted')
        assert.ok(recovered.processRecovery && recovered.processRecovery.reaped <= recovered.processRecovery.found)
        if (javaSurvivedOwner) {
          assert.ok(recovered.processRecovery.reaped > 0, 'Android Gradle child survived its owner but no recovery was verified')
          assert.notEqual(await liveProcessIdentity(java.pid), javaIdentity, 'Tracked Android Gradle child still runs after recovery')
        }
        const projectEvidence = await phoneRpc('query', { operation: 'diagnostics', projectId: fixture.id, taskId: ownTask, hours: 1 })
        assert.deepEqual(projectEvidence.events.find(value => value.status === 'interrupted').processRecovery, recovered.processRecovery)
        evidence.buildRecovery = { ...recovered.processRecovery, javaSurvivedOwner, javaReapVerified: javaSurvivedOwner }
      }, { durationMs: 95_000, intervalMs: 2500, stop })
      ownTask = undefined
    }
    const report = await diagnostic()
    const observed = report.runtimeRecovery.events.find(value => value.startedAt === new Date(previous.startedAt).toISOString())
    evidence.observed = observed
    evidence.apiLevel = report.runtimeRecovery.apiLevel
    evidence.lowMemoryKillReportSupported = report.runtimeRecovery.lowMemoryKillReportSupported
    if (mode === 'backend-kill') {
      assert.equal(observed.source, 'backend-exit')
      assert.equal(observed.backendExit.code, 137)
    } else {
      assert.equal(observed.source, 'android')
      assert.ok(expectedAppExit.includes(observed.appExit.reason))
      assert.equal(observed.appExit.category, {4:'java-crash',5:'native-crash',10:'system-user-request'}[observed.appExit.reason])
    }
    if (fixture) {
      await phoneRpc('project', { operation: 'delete', projectId: fixture.id, confirmed: true })
      const entry = (await phoneRpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === fixture.id)
      if (entry) await phoneRpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    }
    evidence.passed = true
    console.log(JSON.stringify(evidence, null, 2))
  } catch (error) {
    evidence.failure = error.message
    if (fixture) evidence.retainedFixture = fixture.id
    await stop()
    throw error
  } finally {
    await attached?.close().catch(() => {})
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(evidence, null, 2) + '\n')
  }
}
