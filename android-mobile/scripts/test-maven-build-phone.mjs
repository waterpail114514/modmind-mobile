// Exclusive unlocked debug device. --tunnel uses an app-only Maven Central CONNECT route.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'
import { command, measure, output as samplesRoot, overBudget, sample } from './b00-device.mjs'
import { phoneConnectProxy, restorePhoneProxy } from './fixtures/phone-connect-proxy.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const flags = process.argv.slice(2), timestamp = Date.now(), app = 'dev.modmind'
const phase = flags.find(value => value.startsWith('--phase='))?.split('=')[1] ?? 'all'
assert.ok(['all', 'first', 'offline', 'diagnostics', 'cancel', 'reopen'].includes(phase))
const runPhase = name => phase === 'all' || phase === name
const apk = path.resolve(flags.find(value => !value.startsWith('--')) ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const resumeFile = flags.find(value => value.startsWith('--resume='))?.slice('--resume='.length)
const resume = resumeFile ? JSON.parse(await fs.readFile(path.resolve(resumeFile), 'utf8')) : undefined
if (resume) assert.match(resume.projectId, /^[a-f0-9-]{36}$/)
else assert.ok(runPhase('first'), 'Use --resume=<result.json> when running later phases separately')
const output = path.resolve(import.meta.dirname, '../test-results/maven-build-phone', String(timestamp))
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(samplesRoot, { recursive: true })])

const sourcePath = 'src/main/java/Fixture.java', testPath = 'src/test/java/FixtureTest.java'
const source = 'public class Fixture {\n  public static int value() { return 7; }\n}\n'
const junit = `import org.junit.Test;
import static org.junit.Assert.assertEquals;
public class FixtureTest {
  @Test public void exercise() throws Exception {
    assertEquals(7, Fixture.value());
  }
}`
const pom = `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>dev.modmind.fixture</groupId>
  <artifactId>maven-fixture</artifactId>
  <version>1.0.0</version>
  <properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
  <dependencies>
    <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency>
  </dependencies>
</project>`
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const request = (endpoint, options) => fetch('http://127.0.0.1:19087' + endpoint, {
  ...options, headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(15000)
})
const report = { phase, projectId: resume?.projectId, prep: resume?.prep, steps: [...resume?.steps ?? []], checks: [...resume?.checks ?? []], measurements: [], cleanupErrors: [] }
const pass = message => { report.checks.push(message); console.log('PASS ' + message) }
let projectId = report.projectId, attached, previousSelection, hadCdpForward, proxy, previousProxy
const tasks = id => rpc('query', { operation: 'tasks', projectId: id }).then(value => value.tasks)
const log = (taskId, page = 0) => rpc('query', { operation: 'task_log', projectId, taskId, page })
const read = file => rpc('query', { operation: 'read', projectId, path: file })
const write = async (file, content) => rpc('write', { operation: 'save', projectId, path: file, content, revision: (await read(file)).revision })
const prepare = () => rpc('query', { operation: 'build_preparation', projectId })
const start = (operation, offline) => rpc('task', { operation, projectId, ...(offline === undefined ? {} : { offline }) })
const noOtherWork = async () => {
  const response = await request('/health')
  assert.ok(response.ok)
  const environment = await response.json()
  assert.ok(environment.activity && Object.values(environment.activity).every(value => !value), 'An unrelated ModMind task is running')
  for (const project of (await rpc('query', { operation: 'projects' })).projects) assert.ok(!(await tasks(project.id)).some(task => task.status === 'running'))
  assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
}
const cool = async label => {
  const deadline = Date.now() + 180000
  for (;;) {
    const gate = await sample(`MIG-005.11 ${label}:preflight`)
    assert.ok(Number.isFinite(gate.availableDiskKiB) && Number.isFinite(gate.memAvailableKiB) && !overBudget(gate), 'OPPO resource gate')
    assert.ok(gate.temperatures.some(value => value.type === 3), 'OPPO skin temperature sensor is unavailable')
    if (gate.temperatures.every(value => value.type !== 3 || value.celsius < 39)) return
    if (Date.now() >= deadline) throw Error('OPPO surface did not cool below 39°C')
    await delay(9000)
  }
}
const zip = async files => {
  const archive = new yazl.ZipFile()
  for (const [name, value] of Object.entries(files)) archive.addBuffer(Buffer.from(value), name)
  archive.end()
  return Buffer.concat(await Array.fromAsync(archive.outputStream))
}
const completeJob = async job => {
  for (let i = 0; i < 70; i++) {
    const value = await rpc('job', { operation: 'status', jobId: job.id })
    if (value.status === 'completed') return value.result
    assert.equal(value.status, 'running', JSON.stringify(value))
    await delay(400)
  }
  throw Error('Maven import did not complete')
}
const attach = async () => {
  if (attached) return attached.page
  hadCdpForward ??= /\btcp:19223\b/.test(await command(['forward', '--list']))
  attached = await phonePage()
  previousSelection = await attached.page.evaluate(id => {
    const keys = ['modmind.mobile.project', 'modmind.mobile.surface', 'modmind.mobile.recent-projects']
    const prior = Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)]))
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
    return prior
  }, projectId)
  await attached.page.reload()
  await attached.page.getByRole('button', { name: '当前项目', exact: true }).waitFor({ timeout: 30000 })
  return attached.page
}
const detach = async () => {
  if (attached) {
    const current = attached
    attached = undefined
    try {
      if (previousSelection) await current.page.evaluate(prior => Object.entries(prior).forEach(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)), previousSelection)
      await current.page.reload()
    } finally { await current.close() }
  }
}
const openBuildPanel = async () => {
  const web = await attach()
  const button = name => web.getByRole('button', { name, exact: true })
  if (!await web.getByRole('dialog', { name: '构建记录' }).isVisible()) {
    await button('添加项目内容').click()
    await button('构建记录').click()
  }
  return web
}
const run = async (label, launch, expected, onRunning) => {
  await cool(label)
  let taskId
  const previous = new Set((await tasks(projectId)).map(task => task.id))
  const controller = new AbortController()
  const cancel = id => rpc('task', { operation: 'cancel', projectId, taskId: id })
  const save = async () => {
    if (!taskId) return
    const task = (await tasks(projectId)).find(value => value.id === taskId)
    if (!task) return
    const pages = []
    for (let page = 0; page !== null && pages.length < 9;) {
      const next = await log(task.id, page)
      pages.push(next); page = next.nextPage
    }
    const result = { label, task, pages }
    report.steps.push(result)
    return result
  }
  try {
    report.measurements.push(await measure(`MIG-005.11 ${label}`, async () => {
      taskId = (await launch(controller.signal)).id
      controller.signal.throwIfAborted()
      for (;;) {
        const current = (await tasks(projectId)).find(task => task.id === taskId)
        assert.ok(current)
        if (current.status !== 'running') return current
        if (onRunning && await onRunning()) await cancel(taskId)
        controller.signal.throwIfAborted()
        await delay(650)
      }
    }, { durationMs: label === 'online-package' ? 240000 : 95000, intervalMs: 4000, stop: async () => {
      controller.abort(Error('B00 stopped Maven'))
      taskId ??= (await tasks(projectId)).find(task => task.status === 'running' && !previous.has(task.id))?.id
      if (taskId) await cancel(taskId)
    } }))
  } catch (error) {
    await save().catch(() => undefined)
    throw error
  }
  const result = await save()
  assert.equal(result.task.status, expected, result.pages.map(page => page.content).join(''))
  return result
}
const verifyJar = async receipt => {
  assert.equal(receipt.name, 'maven-fixture-1.0.0.jar')
  const response = await request('/artifact/' + receipt.id)
  assert.ok(response.ok)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(digest(bytes), receipt.sha256)
  await new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, archive) => {
    if (error) return reject(error)
    let found = false
    archive.on('error', reject)
    archive.on('entry', entry => { found ||= entry.fileName === 'Fixture.class'; archive.readEntry() })
    archive.on('end', () => found ? resolve() : reject(Error('Compiled Fixture.class is absent')))
    archive.readEntry()
  }))
  await fs.writeFile(path.join(output, `${receipt.id}.jar`), bytes)
}
const settings = () => rpc('settings', { operation: 'read' })
const saveProxy = (url, revision) => rpc('settings', { operation: 'save', revision, patch: { networkProxyUrl: url } })

try {
  assert.match(await command(['shell', 'dumpsys', 'package', app]), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const installed = (await command(['shell', 'pm', 'path', app])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
  assert.ok(installed)
  report.apkSha256 = digest(await fs.readFile(apk))
  assert.equal((await command(['shell', 'sha256sum', installed])).split(/\s+/)[0], report.apkSha256)
  if (resume && resume.apkSha256 !== report.apkSha256) {
    assert.ok(flags.includes('--allow-apk-change'), 'APK changed. Pass --allow-apk-change to use this isolated fixture with the new build')
    report.resumedFromApkSha256 = resume.apkSha256
  }
  const health = await request('/health')
  assert.ok(health.ok, 'Open the installed app and its existing 19087 forward')
  report.version = (await health.json()).version
  await noOtherWork()
  if (!projectId) {
    const archive = await zip({ 'Fixture/pom.xml': pom, [`Fixture/${sourcePath}`]: source, [`Fixture/${testPath}`]: junit, 'Fixture/target/old.jar': 'discard this generated file' })
    const response = await request(`/import-project?name=Maven-OPPO-${timestamp}.zip`, { method: 'POST', body: archive })
    assert.ok(response.ok, await response.clone().text())
    const preview = await response.json()
    assert.equal(preview.buildSystem, 'maven')
    assert.equal(preview.skipped, 1)
    const { project } = await completeJob(await rpc('project', { operation: 'import_start', ticket: preview.id }))
    assert.equal(project.buildSystem, 'maven')
    assert.equal(project.minecraftVersion, '未指定')
    projectId = report.projectId = project.id
    pass('The normal ZIP import detects a standalone Maven project and discards generated target content')
  } else {
    const fixture = (await rpc('query', { operation: 'projects' })).projects.find(project => project.id === projectId)
    assert.ok(fixture?.buildSystem === 'maven' && /^Maven-OPPO-\d+$/.test(fixture.name), 'Resume only the isolated Maven fixture')
  }
  if (flags.includes('--tunnel')) {
    const preferences = await settings()
    previousProxy = preferences
    proxy = await phoneConnectProxy({ allow: ['repo.maven.apache.org'] })
    report.tlsTunnel = proxy.traffic
    await saveProxy(proxy.url, preferences.revision)
  }

  if (runPhase('first')) {
    const before = await prepare()
    report.prep ??= before.maven
    assert.equal(before.maven.version, '3.9.16')
    assert.equal(before.maven.bytes, 9395475)
    assert.match(before.maven.sha512, /^[a-f0-9]{128}$/)
    if (!before.maven.ready) {
      const missing = await run('cold-offline', () => start('build', true), 'failed')
      assert.match(missing.task.error, /Maven 分发尚未缓存/)
      assert.equal((await prepare()).maven.ready, false)
    }
    const build = await run('online-package', async signal => {
      if (before.maven.ready) return start('build', false)
      const web = await openBuildPanel()
      const previous = new Set((await tasks(projectId)).map(task => task.id))
      await web.getByRole('button', { name: /^(构建 JAR|重新构建)$/ }).click()
      const dialog = web.getByRole('alertdialog', { name: '准备构建环境？' })
      await dialog.getByText(/Apache Maven 3\.9\.16.*SHA-512/).waitFor()
      await web.screenshot({ path: path.join(output, 'confirm-official-download.png') })
      signal.throwIfAborted()
      await dialog.getByRole('button', { name: '联网准备', exact: true }).click()
      for (let i = 0; i < 40; i++) {
        const task = (await tasks(projectId)).find(value => !previous.has(value.id))
        if (task) return task
        signal.throwIfAborted(); await delay(400)
      }
      throw Error('The Maven preparation confirmation did not start a build')
    }, 'completed')
    if (!before.maven.ready) {
      assert.match(build.pages.map(page => page.content).join(''), /Apache Maven 3\.9\.16 已通过 SHA-512 校验/)
      if (proxy) assert.ok(proxy.traffic['repo.maven.apache.org'].bytes >= before.maven.bytes)
      pass('The WebView confirmation downloaded and verified the official Maven distribution')
    } else pass('Maven distribution was already present at this attempt; this phase verifies package only')
    assert.equal((await prepare()).maven.ready, true)
    await verifyJar(build.task.artifacts[0])
    pass('The Android Java/Maven lifecycle compiled and packaged a downloadable JAR with a matching hash')
  }

  if (runPhase('offline')) {
    const attempts = proxy?.traffic['repo.maven.apache.org'].attempts
    const offline = await run('offline-package', () => start('build', true), 'completed')
    assert.equal(offline.task.offline, true)
    assert.equal(proxy?.traffic['repo.maven.apache.org'].attempts, attempts)
    await verifyJar(offline.task.artifacts[0])
    pass('The same project rebuilt offline with a verified artifact')
  }

  if (runPhase('diagnostics')) {
    await write('pom.xml', pom.replace('<version>4.13.2</version>', ''))
    try {
      const broken = await run('broken-model', () => start('preflight'), 'failed')
      assert.ok(broken.pages[0].locations.some(item => item.path === 'pom.xml' && item.line === 8 && item.editable))
    } finally { await write('pom.xml', pom) }
    await run('repaired-model', () => start('preflight'), 'completed')
    await write(sourcePath, source.replace('return 7;', 'return missing;'))
    try {
      const broken = await run('broken-java', () => start('build', true), 'failed')
      assert.ok(broken.pages[0].locations.some(item => item.path === sourcePath && item.line === 2 && item.editable))
      assert.deepEqual(broken.task.artifacts, [])
    } finally { await write(sourcePath, source) }
    pass('Real Maven model and compiler errors resolve to editable POM and Java lines, and the saved POM repair passes')
  }

  if (runPhase('cancel')) {
    const marker = `files/home/.modmind-mobile/projects/${projectId}/target/cancel-${timestamp}.pid`
    let pid
    await write(testPath, junit.replace('assertEquals(7, Fixture.value());', `java.nio.file.Files.writeString(java.nio.file.Path.of("target", "cancel-${timestamp}.pid"), Long.toString(ProcessHandle.current().pid())); Thread.sleep(60000);`))
    try {
      const cancelled = await run('cancel-running-test', () => start('test', true), 'cancelled', async () => {
        pid = (await command(['shell', 'run-as', app, 'cat', marker]).catch(() => '')).trim()
        return /^\d+$/.test(pid)
      })
      assert.deepEqual(cancelled.task.artifacts, [])
      assert.match(pid, /^\d+$/)
      for (let attempt = 0; attempt < 24; attempt++) {
        const alive = (await command(['shell', 'run-as', app, 'test', '-d', '/proc/' + pid]).then(() => true, () => false))
        if (!alive) { pid = undefined; break }
        await delay(500)
      }
      assert.equal(pid, undefined, 'Cancelled Surefire JVM still exists')
      pass('Cancellation stopped an observed Android Surefire JVM during a running test')
    } finally { await write(testPath, junit) }
  }

  if (runPhase('reopen')) {
    const previous = report.steps.findLast(step => step.label === 'offline-package' && step.task.status === 'completed')
      ?? report.steps.findLast(step => step.label === 'online-package' && step.task.status === 'completed')
    const failure = report.steps.findLast(step => step.label === 'broken-java' && step.task.status === 'failed')
    assert.ok(previous && failure, 'Resume evidence must contain the successful package and compiler failure')
    await detach()
    await noOtherWork()
    await command(['shell', 'am', 'force-stop', app])
    await command(['shell', 'am', 'start', '-n', app + '/dev.modmind.mobile.MainActivity'])
    let ready
    for (let i = 0; i < 30; i++) {
      ready = await request('/health').catch(() => undefined)
      if (ready?.ok) break
      await delay(650)
    }
    assert.equal((await ready.json()).version, report.version)
    assert.deepEqual(await log(failure.task.id), failure.pages[0])
    assert.equal((await log(previous.task.id)).artifacts[0].state, 'available')
    await verifyJar(previous.task.artifacts[0])
    pass('Cold app restart preserves the Maven error locations and the exact compiled JAR')
  }
} catch (error) {
  report.failure = error.message
  throw error
} finally {
  await detach().catch(error => report.cleanupErrors.push(error.message))
  if (hadCdpForward === false) await command(['forward', '--remove', 'tcp:19223']).catch(error => report.cleanupErrors.push(error.message))
  if (proxy) {
    await restorePhoneProxy(proxy.url, previousProxy).catch(error => report.cleanupErrors.push(error.message))
    await proxy.close().catch(error => report.cleanupErrors.push(error.message))
  }
  if (flags.includes('--cleanup') && projectId && !report.failure && !report.cleanupErrors.length) {
    try {
      await rpc('project', { operation: 'delete', projectId, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === projectId)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    } catch (error) { report.cleanupErrors.push(error.message) }
  }
  const currentSteps = report.steps.slice(resume?.steps?.length ?? 0)
  report.jansiNativeLoadFailureSeen = currentSteps.some(step => step.pages.some(page => /Failed to load native library:jansi/.test(page.content)))
  report.distributionVerified = report.steps.some(step => step.pages.some(page => /Apache Maven 3\.9\.16 已通过 SHA-512 校验/.test(page.content)))
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log('Evidence: ' + output)
  if (!report.failure && report.cleanupErrors.length) throw Error(report.cleanupErrors.join('\n'))
}
