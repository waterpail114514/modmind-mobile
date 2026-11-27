// Debug APK only. Prepare and build, let the phone cool, then resume with --run=<result.json>.
import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, measure, output as sampleRoot, overBudget, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const runFile = process.argv.find(value => value.startsWith('--run='))?.slice('--run='.length)
const buildReceipt = runFile ? JSON.parse(await fs.readFile(path.resolve(runFile), 'utf8')) : undefined
const timestamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/game-server-build-phone', String(timestamp))
const core = process.env.MODMIND_TEST_SERVER_JAR ?? path.resolve(import.meta.dirname, '../test-results/b00/downloads/server-1.21.1.jar')
const report = { phase: buildReceipt ? 'run' : 'build', at: new Date().toISOString() }
const active = new Set(['preparing', 'starting', 'running', 'stopping'])
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])

const query = (operation, input = {}) => rpc('query', { operation, projectId: report.project?.id, ...input })
const task = (operation, input = {}) => rpc('task', { operation, projectId: report.project.id, ...input })
const write = async (file, content) => {
  const { revision } = await query('read', { path: file })
  return rpc('write', { operation: 'save', projectId: report.project.id, path: file, revision, content })
}
async function assertIdle() {
  const { projects } = await query('projects')
  assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
  for (const project of projects) {
    assert.ok(!(await query('tasks', { projectId: project.id })).tasks.some(value => value.status === 'running'))
    if (project.minecraftVersion === '1.21.1') {
      const state = await query('game_server', { projectId: project.id })
      assert.ok(!active.has(state.stage), 'Finish the existing local server before acceptance')
    }
  }
  const gate = await sample('Gradle-to-Fabric preflight ' + timestamp)
  assert.ok(Number.isFinite(gate.availableDiskKiB) && Number.isFinite(gate.memAvailableKiB) && !overBudget(gate), 'OPPO resource gate')
}
const stopServer = async () => {
  const current = await query('game_server')
  if (current.sessionId && active.has(current.stage)) await task('server_stop', { sessionId: current.sessionId })
}
let attached, prior, buildTaskId
try {
  const info = await command(['shell', 'dumpsys', 'package', 'dev.modmind'])
  assert.match(info, /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(installed)
  report.apkSha256 = (await command(['shell', 'sha256sum', installed], 20_000)).split(/\s+/)[0]
  report.apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
  await assertIdle()
  if (!buildReceipt) {
    const namespace = 'built_phone_' + timestamp
    const { id } = await rpc('create', { kind: 'mod', namespace, name: '构建产物真机验收 ' + timestamp })
    report.project = { id, namespace }
    report.source = 'src/main/java/dev/modmind/' + namespace + '/ModMindEntry.java'
    report.marker = 'MODMIND_DEVICE_BUILT_' + timestamp
    const { content } = await query('read', { path: report.source })
    assert.match(content, /public void onInitialize\(\) \{/)
    await write(report.source, content.replace('public void onInitialize() {',
      'public void onInitialize() {\n        System.out.println("' + report.marker + '");'))
    report.buildBudget = await measure('offline Gradle build for isolated Fabric', async () => {
      buildTaskId = (await task('build', { offline: true })).id
      for (;;) {
        const current = (await query('tasks')).tasks.find(value => value.id === buildTaskId)
        assert.ok(current)
        if (current.status !== 'running') return current
        await delay(500)
      }
    }, { durationMs: 120_000, intervalMs: 2500, stop: () => buildTaskId ? task('cancel', { taskId: buildTaskId }) : undefined })
    const finished = report.buildBudget.result
    if (finished.status !== 'completed') await fs.writeFile(path.join(output, 'build-log.json'),
      JSON.stringify(await query('task_log', { taskId: buildTaskId }), null, 2))
    assert.equal(finished.status, 'completed', 'Prepare the template Gradle and dependency caches in ModMind first')
    assert.equal(finished.exitCode, 0)
    const candidates = await query('server_build_artifacts')
    report.candidate = candidates.artifacts.find(value => value.taskId === buildTaskId)
    assert.ok(report.candidate, JSON.stringify(candidates))
    assert.ok(finished.buildSource.artifactIds.includes(report.candidate.artifactId))
    assert.equal(report.candidate.sourceRevision, finished.buildSource.revision)
    assert.equal(report.candidate.sha256, finished.artifacts.find(artifact => artifact.id === report.candidate.artifactId).sha256)
  } else {
    assert.equal(buildReceipt.phase, 'build')
    assert.equal(buildReceipt.passed, true)
    assert.equal(buildReceipt.apkSha256, report.apkSha256, 'Use the same APK for both phases')
    assert.match(buildReceipt.project.id, uuid)
    assert.match(buildReceipt.project.namespace, /^built_phone_\d{13}$/)
    assert.match(buildReceipt.marker, /^MODMIND_DEVICE_BUILT_\d{13}$/)
    const { projects } = await query('projects')
    assert.ok(projects.some(value => value.id === buildReceipt.project.id && value.namespace === buildReceipt.project.namespace))
    report.project = buildReceipt.project
    const candidate = (await query('server_build_artifacts')).artifacts.find(value => value.artifactId === buildReceipt.candidate.artifactId)
    assert.deepEqual(candidate, buildReceipt.candidate)
    report.candidate = candidate
    const { profiles } = await query('server_profiles')
    assert.ok(profiles.some(value => value.profile === 'fabric' && value.loaderCached), 'Prepare the verified Fabric cache before running')
    const scope = { projectId: report.project.id }
    const imported = await fetch('http://127.0.0.1:19087/server-core?' + new URLSearchParams({ ...scope, name: 'server.jar' }), {
      method: 'POST', headers: { 'x-modmind-token': phoneToken() }, body: createReadStream(core), duplex: 'half',
      signal: AbortSignal.timeout(30_000)
    })
    assert.ok(imported.ok, imported.ok ? '' : await imported.text())
    attached = await phonePage()
    const { page } = attached
    prior = await page.evaluate(id => {
      const keys = ['modmind.mobile.project', 'modmind.mobile.surface']
      const previous = keys.map(key => [key, localStorage.getItem(key)])
      localStorage.setItem(keys[0], id)
      localStorage.setItem(keys[1], 'workspace')
      return previous
    }, report.project.id)
    await page.reload()
    const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
    await button('添加项目内容').click()
    await button('本地服务端').click()
    await page.getByText('隔离命令场景', { exact: true }).click()
    await page.getByRole('combobox', { name: '场景运行配置', exact: true }).selectOption('fabric')
    await page.getByRole('combobox', { name: '项目构建产物', exact: true }).selectOption(candidate.artifactId)
    await page.getByLabel('预期日志，每行一条', { exact: true }).fill('players online')
    await button('保存场景').click()
    await button('运行已保存场景').waitFor()
    const { scenario } = await query('server_scenario_draft')
    assert.deepEqual(scenario.draft.buildArtifact, candidate)
    report.serverBudget = await measure('built JAR in isolated Fabric', async () => {
      await button('运行已保存场景').click()
      await button('接受并运行选中的模组', page.getByRole('alertdialog')).click()
      await page.getByText('本次服务端场景通过', { exact: true }).waitFor({ timeout: 142_000 })
      const state = await query('game_server')
      const { jobs } = await rpc('job', { operation: 'list', ...scope })
      const proof = jobs.find(value => value.title === '运行隔离服务端场景' && value.result?.revision === scenario.revision)?.result
      assert.equal(state.stage, 'stopped')
      assert.ok(state.logs.some(line => line.text.includes(buildReceipt.marker)))
      assert.equal(proof?.passed, true)
      assert.equal(proof.cleaned, true)
      assert.deepEqual(proof.deployedBuild, candidate)
      assert.equal((await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).includes('-Dmodmind.mobile.serverSession=' + proof.sessionId), false)
      assert.equal((await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])).includes('session-' + proof.sessionId), false)
      await page.screenshot({ path: path.join(output, 'scenario.png'), timeout: 12_000 })
      return proof
    }, { durationMs: 150_000, intervalMs: 2500, stop: stopServer })
    await rpc('project', { operation: 'delete', ...scope, confirmed: true })
    const recycled = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === scope.projectId)
    if (recycled) await rpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
  }
  report.passed = true
} catch (error) {
  report.passed = false
  report.error = error.message
  if (report.project && buildReceipt) await stopServer().catch(() => {})
  if (buildTaskId && !report.buildBudget) await task('cancel', { taskId: buildTaskId }).catch(() => {})
  throw error
} finally {
  if (attached && prior) await attached.page.evaluate(previous => {
    for (const [key, value] of previous) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  }, prior).catch(() => {})
  await attached?.close().catch(() => {})
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(path.join(output, 'result.json'))
}
