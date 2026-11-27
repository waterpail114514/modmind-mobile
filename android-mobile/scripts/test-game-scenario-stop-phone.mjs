// Runs one cached Vanilla 1.21.1 Java session on the unlocked debug APK over USB port 19087.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, measure, output as sampleRoot, overBudget, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const stamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/game-scenario-stop-phone', String(stamp))
const receipt = { at: new Date().toISOString() }
const scope = () => ({ projectId: receipt.project?.id })
const query = (operation, input = {}) => rpc('query', { operation, ...scope(), ...input })
const job = (operation, input = {}) => rpc('job', { operation, ...scope(), ...input })
const activeStages = new Set(['preparing', 'starting', 'running', 'stopping'])
const title = '运行隔离服务端场景'
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])

async function waitFor(check, timeout, description) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const result = await check()
    if (result) return result
    await delay(250)
  }
  throw Error('Timed out waiting for ' + description)
}

let attached, prior, jobId, launched
const activeJob = async () => (await job('list')).jobs.find(row => row.title === title)
const cancel = async () => {
  if (!launched) return
  jobId ??= (await waitFor(activeJob, 3500, title).catch(() => undefined))?.id
  if (!jobId) return
  await job('cancel', { jobId })
  await waitFor(async () => (await job('status', { jobId })).status !== 'running', 18000, 'server cleanup')
}

try {
  assert.match(await command(['shell', 'dumpsys', 'package', 'dev.modmind']), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const apk = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(apk)
  receipt.apkSha256 = (await command(['shell', 'sha256sum', apk], 20000)).trim().split(/\s+/)[0]
  assert.match(receipt.apkSha256, /^[a-f0-9]{64}$/)
  assert.ok(!(await job('list')).jobs.some(row => row.status === 'running'), 'Finish the existing phone job first')
  for (const { id: projectId } of (await query('projects')).projects) {
    assert.ok(!(await query('tasks', { projectId })).tasks.some(row => row.status === 'running'), 'Finish the existing phone build first')
    assert.ok(!activeStages.has((await query('game_server', { projectId })).stage), 'Stop the existing server first')
  }
  const preflight = await sample('phone saved scenario cancellation preflight')
  assert.ok(Number.isFinite(preflight.availableDiskKiB) && Number.isFinite(preflight.memAvailableKiB) && !overBudget(preflight), 'OPPO resource stop')
  const namespace = 'scenario_stop_' + stamp
  const { id } = await rpc('create', { kind: 'modpack', minecraftVersion: '1.21.1', namespace, name: '隔离命令场景停止验收' })
  receipt.project = { id, namespace }
  assert.equal((await query('game_server')).officialCached, true, 'Prepare the shared verified Vanilla 1.21.1 core first')
  const say = marker => ({ command: 'say ' + marker, expect: [marker] })
  const saved = await rpc('task', { ...scope(), operation: 'server_save_scenario', revision: null,
    draft: { name: '真机停止保留回执', profile: 'vanilla', dependencies: [], steps: [say('MODMIND_RETAIN_FIRST'),
      { command: 'say MODMIND_BLOCKING', expect: ['MODMIND_IMPOSSIBLE_ASSERTION'], timeoutMs: 10000 }, say('MODMIND_NEVER_SENT')] } })

  attached = await phonePage()
  const { page } = attached
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  prior = await page.evaluate(id => {
    const keys = ['modmind.mobile.project', 'modmind.mobile.surface']
    const previous = keys.map(key => [key, localStorage.getItem(key)])
    localStorage.setItem(keys[0], id)
    localStorage.setItem(keys[1], 'workspace')
    return previous
  }, id)
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  const openPanel = async () => {
    await button('添加项目内容').click()
    await button('本地服务端').click()
  }
  await page.reload()
  await openPanel()
  await button('使用已缓存核心').click()
  await waitFor(async () => (await query('game_server')).core, 25000, 'cached core verification')
  await page.getByText('隔离命令场景', { exact: true }).click()
  receipt.measurement = await measure('phone Vanilla saved scenario partial result', async () => {
    await button('运行已保存场景').click()
    launched = true
    await button('接受并运行', page.getByRole('alertdialog')).click()
    jobId = (await waitFor(activeJob, 15000, title)).id
    const before = await waitFor(async () => {
      const state = await query('game_server')
      if (state.stage === 'error' || state.stage === 'stopped') throw Error(state.message)
      return state.lastScenario?.status === 'running' && state.lastScenario.attemptedSteps === 2
        && state.logs.some(log => log.text.includes('MODMIND_BLOCKING')) ? state : undefined
    }, 125000, 'second Java command awaiting its assertion')
    assert.deepEqual(before.lastScenario.steps.map(step => [step.command, step.passed]), [['say MODMIND_RETAIN_FIRST', true]])
    await button('取消', page.locator('.job-progress')).click()
    const stopped = await waitFor(async () => {
      const state = await job('status', { jobId })
      return state.status === 'running' ? undefined : state
    }, 15000, 'cancelled job')
    assert.equal(stopped.status, 'cancelled', JSON.stringify(stopped))
    const state = await query('game_server')
    assert.equal(state.stage, 'stopped')
    assert.equal(state.sessionId, before.sessionId)
    assert.equal(state.lastScenario.sessionId, state.sessionId)
    assert.equal(state.lastScenario.revision, saved.revision)
    assert.equal(state.lastScenario.status, 'stopped')
    assert.equal(state.lastScenario.passed, false)
    assert.equal(state.lastScenario.totalSteps, 3)
    assert.equal(state.lastScenario.attemptedSteps, 2)
    assert.deepEqual(state.lastScenario.steps, before.lastScenario.steps)
    assert.ok(state.logs.every(log => !log.text.includes('MODMIND_NEVER_SENT')))
    assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'incomplete')
    assert.ok(!(await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).includes('-Dmodmind.mobile.serverSession=' + state.sessionId))
    assert.ok(!(await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])).includes('session-' + state.sessionId))
    await button('关闭本地服务端').click()
    await openPanel()
    const summary = page.getByText('本次服务端场景已停止', { exact: true })
    await summary.click()
    await page.getByText('已回读 1/3 步', { exact: false }).waitFor()
    await page.getByText('say MODMIND_RETAIN_FIRST', { exact: true }).waitFor()
    await page.getByText('覆盖本轮专用服务端命令与日志断言。', { exact: true }).waitFor()
    await summary.evaluate(element => element.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: path.join(output, 'scenario-stopped.png'), timeout: 12000 })
    assert.deepEqual(errors, [])
    return state.lastScenario
  }, { durationMs: 160000, intervalMs: 2500, stop: cancel })
  await rpc('project', { ...scope(), operation: 'delete', confirmed: true })
  const recycled = (await rpc('recycle', { operation: 'list' })).entries.find(row => row.projectId === id)
  if (recycled) await rpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
  receipt.passed = true
} catch (error) {
  receipt.passed = false
  receipt.error = error.message
  await cancel().catch(() => {})
  throw error
} finally {
  if (attached && prior) await attached.page.evaluate(values => {
    for (const [key, value] of values) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
  }, prior).catch(() => {})
  await attached?.close().catch(() => {})
  const file = path.join(output, 'result.json')
  await fs.writeFile(file, JSON.stringify(receipt, null, 2) + '\n')
  console.log(file)
}
