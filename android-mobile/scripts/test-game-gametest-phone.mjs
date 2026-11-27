// Debug APK and existing 19087 forward. Run each phase separately so the device can cool.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, measure, output as sampleRoot, overBudget, sample } from './b00-device.mjs'
import { withPhoneFabricProxy } from './fixtures/phone-fabric-proxy.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const timestamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/game-gametest-phone', String(timestamp))
const flag = name => process.argv.find(value => value.startsWith(name + '='))?.slice(name.length + 1)
const runFile = flag('--run')
const afterFile = flag('--after')
const hostProxy = process.argv.includes('--host-proxy')
assert.ok((process.argv.includes('--build') || runFile) && !(runFile && afterFile),
  'Use --build, --build --after=<pass-run-result.json>, or --run=<build-result.json>')
const receiptFile = runFile || afterFile
const receipt = receiptFile ? JSON.parse(await fs.readFile(path.resolve(receiptFile), 'utf8')) : undefined
const report = { stage: runFile ? 'run' : 'build', expected: runFile ? receipt.expected : afterFile ? 'failed' : 'passed', at: new Date().toISOString() }
const active = new Set(['preparing', 'starting', 'running', 'stopping'])
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])

const scope = () => ({ projectId: report.project?.id })
const query = (operation, input = {}) => rpc('query', { operation, ...scope(), ...input })
const task = (operation, input = {}) => rpc('task', { operation, ...scope(), ...input })
const jobs = async () => (await rpc('job', { operation: 'list', ...scope() })).jobs
const write = async (file, content) => {
  const { revision } = await query('read', { path: file })
  return rpc('write', { operation: 'save', ...scope(), path: file, content, revision })
}
async function waitFor(read, timeout, description) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await read()
    if (value) return value
    await delay(350)
  }
  throw Error('Timed out waiting for ' + description)
}
async function preflight() {
  assert.ok(!(await jobs()).some(job => job.status === 'running'), 'Finish the other phone job first')
  const { projects } = await query('projects')
  for (const project of projects) {
    const projectId = project.id
    assert.ok(!(await query('tasks', { projectId })).tasks.some(task => task.status === 'running'), 'Finish the existing build first')
    if (project.minecraftVersion === '1.21.1') {
      assert.ok(!active.has((await query('game_server', { projectId })).stage), 'Finish the running server first')
    }
  }
  const reading = await sample('Fabric GameTest ' + report.stage + ' preflight')
  assert.ok(Number.isFinite(reading.availableDiskKiB) && Number.isFinite(reading.memAvailableKiB) && !overBudget(reading), 'OPPO resource stop')
  return projects
}

let attached, prior, buildId, jobId, pendingJob
const cancelJob = async () => {
  if (!jobId && pendingJob) {
    const { title, known } = pendingJob
    const started = await waitFor(async () => (await jobs()).find(value => value.title === title && !known.includes(value.id)), 3500, title).catch(() => undefined)
    jobId = started?.id
  }
  if (jobId) await rpc('job', { ...scope(), operation: 'cancel', jobId })
}
try {
  const packageInfo = await command(['shell', 'dumpsys', 'package', 'dev.modmind'])
  assert.match(packageInfo, /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(installed)
  report.apkSha256 = (await command(['shell', 'sha256sum', installed], 20_000)).split(/\s+/)[0]
  report.apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
  const projects = await preflight()
  if (receipt) {
    assert.equal(receipt.passed, true)
    assert.equal(receipt.apkSha256, report.apkSha256)
    assert.equal(receipt.stage, runFile ? 'build' : 'run')
    assert.ok(['passed', 'failed'].includes(receipt.expected))
    assert.match(receipt.project.namespace, /^gametest_phone_\d{13}$/)
    assert.ok(projects.some(value => value.id === receipt.project.id && value.namespace === receipt.project.namespace && value.kind === 'mod'))
    report.project = receipt.project
  }
  if (!runFile) {
    if (!receipt) {
      const namespace = 'gametest_phone_' + timestamp
      const { id } = await rpc('create', { kind: 'mod', namespace, name: 'Fabric GameTest 真机验收 ' + timestamp })
      report.project = { id, namespace }
      const descriptorFile = 'src/main/resources/fabric.mod.json'
      const descriptor = JSON.parse((await query('read', { path: descriptorFile })).content)
      descriptor.entrypoints['fabric-gametest'] = ['dev.modmind.' + namespace + '.BlockPlacementTest']
      await write(descriptorFile, JSON.stringify(descriptor, null, 2) + '\n')
    } else {
      assert.equal(receipt.expected, 'passed')
      assert.equal(receipt.result.report.status, 'passed')
      assert.ok((await query('server_build_artifacts')).artifacts.some(value => value.sha256 === receipt.candidate.sha256))
    }
    const namespace = report.project.namespace
    const source = `src/main/java/dev/modmind/${namespace}/BlockPlacementTest.java`
    await write(source, `package dev.modmind.${namespace};

import net.minecraft.core.BlockPos;
import net.minecraft.gametest.framework.GameTest;
import net.minecraft.gametest.framework.GameTestHelper;
import net.minecraft.world.level.block.Blocks;

public class BlockPlacementTest {
    @GameTest(template = "fabric-gametest-api-v1:empty", timeoutTicks = 30)
    public void placeBlock(GameTestHelper test) {
        var position = new BlockPos(2, 1, 2);
        test.setBlock(position, Blocks.STONE);
        test.assertBlockPresent(Blocks.${report.expected === 'passed' ? 'STONE' : 'DIRT'}, position);
        test.succeed();
    }
}
`)
    report.buildBudget = await measure('phone offline Gradle Fabric GameTest ' + report.expected, async () => {
      buildId = (await task('build', { offline: true })).id
      return waitFor(async () => {
        const row = (await query('tasks')).tasks.find(value => value.id === buildId)
        return row && row.status !== 'running' ? row : undefined
      }, 150_000, 'phone Gradle build')
    }, { durationMs: 150_000, intervalMs: 2500, stop: () => buildId ? task('cancel', { taskId: buildId }) : undefined })
    const build = report.buildBudget.result
    if (build.status !== 'completed') await fs.writeFile(path.join(output, 'build-log.json'), JSON.stringify(await query('task_log', { taskId: build.id }), null, 2))
    assert.equal(build.status, 'completed', 'Prepare the Fabric template Gradle/dependency caches in ModMind')
    assert.equal(build.exitCode, 0)
    report.candidate = (await query('server_build_artifacts')).artifacts.find(value => value.taskId === build.id)
    assert.ok(report.candidate?.gameTestClasses?.length, 'The current phone-built JAR must declare Fabric GameTest')
    assert.equal(report.candidate.sourceRevision, build.buildSource.revision)
    assert.equal(report.candidate.sha256, build.artifacts.find(artifact => artifact.id === report.candidate.artifactId).sha256)
    if (receipt) assert.notEqual(receipt.candidate.sourceRevision, report.candidate.sourceRevision)
  } else {
    const candidate = (await query('server_build_artifacts')).artifacts.find(value => value.artifactId === receipt.candidate.artifactId)
    assert.deepEqual(candidate, receipt.candidate)
    report.candidate = candidate
    assert.ok((await query('server_profiles')).profiles.some(value => value.profile === 'fabric' && value.loaderCached), 'Prepare the verified Fabric Loader cache')
    assert.equal((await query('game_server')).officialCached, true, 'Prepare the official core cache before the test')
    const before = await query('test_matrix')
    attached = await phonePage()
    const { page } = attached
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    prior = await page.evaluate(id => {
      const keys = ['modmind.mobile.project', 'modmind.mobile.surface']
      const old = keys.map(key => [key, localStorage.getItem(key)])
      localStorage.setItem(keys[0], id)
      localStorage.setItem(keys[1], 'workspace')
      return old
    }, report.project.id)
    await page.reload()
    const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
    await button('添加项目内容').click()
    await button('本地服务端').click()
    if (!(await query('game_server')).core) {
      await button('使用已缓存核心').click()
      await waitFor(async () => (await query('game_server')).core, 25_000, 'official core binding')
    }
    await page.getByText('隔离命令场景', { exact: true }).click()
    await page.getByRole('combobox', { name: '场景运行配置', exact: true }).selectOption('fabric')
    await page.getByRole('combobox', { name: '项目构建产物', exact: true }).selectOption(candidate.artifactId)
    await button('保存场景').click()
    const scenario = await waitFor(async () => {
      const current = (await query('server_scenario_draft')).scenario
      return current?.draft.buildArtifact?.artifactId === candidate.artifactId ? current : undefined
    }, 15000, 'selected build artifact to be saved')
    await page.getByText('Fabric GameTest', { exact: true }).click()
    const preparation = await query('server_gametest')
    assert.ok(preparation.enabled && preparation.bytes <= 187172)
    const waitNewJob = async (known, title) => waitFor(async () => (await jobs()).find(value => value.title === title && !known.includes(value.id)), 15000, title)
    const jobResult = () => waitFor(async () => {
      const current = await rpc('job', { ...scope(), operation: 'status', jobId })
      return current.status === 'running' ? undefined : current
    }, 190_000, 'phone GameTest job completion')
    if (preparation.bytes) {
      const known = (await jobs()).map(value => value.id)
      pendingJob = { known, title: '准备本地服务端' }
      const prepare = () => measure('download exact Fabric GameTest components', async () => {
        await page.getByRole('button', { name: /^准备 GameTest 组件/ }).click()
        jobId = (await waitNewJob(known, '准备本地服务端')).id
        const prepared = await jobResult()
        assert.equal(prepared.status, 'completed', JSON.stringify(prepared))
        assert.equal((await query('server_gametest')).bytes, 0)
        return { preparedBytes: preparation.bytes }
      }, { durationMs: 95_000, intervalMs: 2000, stop: cancelJob })
      report.preparation = hostProxy ? await withPhoneFabricProxy(rpc, command, async stats => {
        report.proxy = stats
        const measured = await prepare()
        assert.ok(stats.connections >= 1 && stats.responseBytes >= preparation.bytes)
        return measured
      }) : await prepare()
      jobId = undefined
      pendingJob = undefined
    }
    const known = (await jobs()).map(value => value.id)
    pendingJob = { known, title: '运行 Fabric GameTest' }
    const previousSession = (await query('server_gametest')).state?.sessionId
    report.gameTestBudget = await measure('actual phone Fabric GameTest ' + report.expected, async () => {
      await button('运行 GameTest').click()
      await button('接受并运行选中的模组', page.getByRole('alertdialog')).click()
      jobId = (await waitNewJob(known, '运行 Fabric GameTest')).id
      const done = await jobResult()
      const { state } = await query('server_gametest')
      assert.equal(done.status, 'completed', JSON.stringify({ done, state }))
      const result = done.result
      assert.deepEqual(result.deployedBuild, candidate)
      assert.notEqual(result.sessionId, previousSession)
      assert.deepEqual(state.gameTest.report, result.report)
      assert.equal(result.report.status, report.expected)
      assert.equal(result.report.projectTests, 1)
      assert.equal(result.report.executed, 1)
      assert.equal(result.report.failed, Number(report.expected === 'failed'))
      assert.equal(result.report.cases[0].name, 'blockplacementtest.placeblock')
      if (report.expected === 'failed') assert.match(result.report.cases[0].failure ?? state.logs.map(line => line.text).join('\n'), /Expected Dirt, got Stone/)
      const after = await query('test_matrix')
      assert.equal(after.rows.find(value => value.target === 'gametest').status, report.expected)
      assert.deepEqual(after.rows.find(value => value.target === 'dedicated-server'), before.rows.find(value => value.target === 'dedicated-server'))
      assert.equal(after.rows.find(value => value.target === 'client').status, 'unsupported')
      assert.ok(!(await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).includes('-Dmodmind.mobile.serverSession=' + result.sessionId))
      assert.ok(!(await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])).includes('session-' + result.sessionId))
      const summary = page.getByText(report.expected === 'passed' ? 'Fabric GameTest 已通过' : 'Fabric GameTest 有失败断言', { exact: true })
      await summary.waitFor({ timeout: 12000 })
      await summary.scrollIntoViewIfNeeded()
      await page.screenshot({ path: path.join(output, 'gametest.png'), timeout: 12000 })
      assert.deepEqual(errors, [])
      return result
    }, { durationMs: 190_000, intervalMs: 2500, stop: cancelJob })
    report.result = report.gameTestBudget.result
    report.scenarioRevision = scenario.revision
    if (report.expected === 'failed') {
      await rpc('project', { operation: 'delete', ...scope(), confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === report.project.id)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    }
  }
  report.passed = true
} catch (error) {
  report.passed = false
  report.error = error.message
  if (buildId && !report.buildBudget) await task('cancel', { taskId: buildId }).catch(() => {})
  if (jobId || pendingJob) await cancelJob().catch(() => {})
  throw error
} finally {
  if (attached && prior) await attached.page.evaluate(values => {
    for (const [key, value] of values) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
  }, prior).catch(() => {})
  await attached?.close().catch(() => {})
  const file = path.join(output, 'result.json')
  await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n')
  console.log(file)
}
