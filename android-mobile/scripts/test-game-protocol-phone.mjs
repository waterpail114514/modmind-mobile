// Runs one UI-driven test on the unlocked debug APK with existing USB port 19087.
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
const output = path.resolve(import.meta.dirname, '../test-results/game-protocol-phone', String(stamp))
const title = '运行本地协议测试'
const minecraftVersion = process.argv.includes('--763') ? '1.20.1' : '1.21.1'
const receipt = { at: new Date().toISOString() }
const scope = () => ({ projectId: receipt.project?.id })
const query = (operation, input = {}) => rpc('query', { operation, ...scope(), ...input })
const jobs = async () => (await rpc('job', { operation: 'list', ...scope() })).jobs
const running = new Set(['preparing', 'starting', 'running', 'stopping'])
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])

async function waitFor(check, timeout, description) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await check()
    if (value) return value
    await delay(350)
  }
  throw Error('Timed out waiting for ' + description)
}

let attached, prior, jobId, clicked, known
const findJob = async () => (await jobs()).find(row => row.title === title && !known.includes(row.id))
const cancel = async () => {
  if (!jobId && clicked) jobId = (await waitFor(findJob, 3500, title).catch(() => undefined))?.id
  if (jobId) await rpc('job', { operation: 'cancel', jobId, ...scope() })
}

try {
  assert.match(await command(['shell', 'dumpsys', 'package', 'dev.modmind']), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const apk = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(apk)
  receipt.apkSha256 = (await command(['shell', 'sha256sum', apk], 20_000)).trim().split(/\s+/)[0]
  assert.match(receipt.apkSha256, /^[a-f0-9]{64}$/)
  receipt.apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
  receipt.network = {
    airplane: (await command(['shell', 'settings', 'get', 'global', 'airplane_mode_on'])).trim() === '1',
    wifiOff: (await command(['shell', 'settings', 'get', 'global', 'wifi_on'])).trim() === '0'
  }
  if (process.argv.includes('--expect-airplane')) assert.ok(receipt.network.airplane && receipt.network.wifiOff, 'Turn on airplane mode and turn off Wi-Fi before this optional check')
  assert.ok(!(await jobs()).some(job => job.status === 'running'), 'Finish the other phone job first')
  for (const project of (await query('projects')).projects) {
    const { id: projectId, minecraftVersion } = project
    assert.ok(!(await query('tasks', { projectId })).tasks.some(task => task.status === 'running'), 'Finish the existing build first')
    if (['1.20.1', '1.21.1'].includes(minecraftVersion)) assert.ok(!running.has((await query('game_server', { projectId })).stage), 'Stop the existing server first')
  }
  const preflight = await sample('phone protocol preflight')
  assert.ok(Number.isFinite(preflight.availableDiskKiB) && Number.isFinite(preflight.memAvailableKiB) && !overBudget(preflight), 'OPPO resource stop')
  const namespace = 'protocol_phone_' + stamp
  const kind = minecraftVersion === '1.20.1' ? 'mod' : 'modpack'
  const { id } = await rpc('create', { kind, minecraftVersion, namespace, name: '本地协议测试验收 ' + stamp })
  receipt.project = { id, namespace, minecraftVersion }
  assert.equal((await query('server_protocol')).enabled, true)
  assert.equal((await query('game_server')).officialCached, true, 'Prepare the shared verified core first')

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
  }, id)
  await page.reload()
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  await button('添加项目内容').click()
  await button('本地服务端').click()
  await button('使用已缓存核心').click()
  await waitFor(async () => (await query('game_server')).core, 25_000, 'verified cached core binding')
  await page.getByText('本地协议测试', { exact: true }).click()
  const before = await query('game_server')
  await button(title).click()
  await button('取消', page.getByRole('alertdialog')).click()
  assert.equal((await query('server_protocol')).state, undefined)
  known = (await jobs()).map(job => job.id)
  receipt.measurement = await measure('phone real ' + minecraftVersion + ' loopback protocol', async () => {
    await button(title).click()
    clicked = true
    await button('接受并运行', page.getByRole('alertdialog')).click()
    jobId = (await waitFor(findJob, 15_000, title)).id
    const done = await waitFor(async () => {
      const job = await rpc('job', { operation: 'status', jobId, ...scope() })
      return job.status === 'running' ? undefined : job
    }, 165_000, 'protocol completion')
    const { state } = await query('server_protocol')
    assert.equal(done.status, 'completed', JSON.stringify({ done, state }))
    const { report, sessionId } = done.result
    assert.deepEqual(state.report, report)
    assert.equal(state.sessionId, sessionId)
    assert.equal(report.version, minecraftVersion)
    assert.equal(report.protocol, minecraftVersion === '1.20.1' ? 763 : 767)
    assert.equal(report.configuration, minecraftVersion === '1.20.1' ? 'not_applicable' : true)
    assert.ok(report.login && report.play && report.chunk.bytes > 0 && report.cleaned)
    assert.ok(Math.abs(report.after[0] - report.before[0] - 0.35) < 0.001)
    assert.deepEqual(report.roster, [0, 1, 0])
    const { observation } = report
    assert.equal(observation.sessionId, sessionId)
    assert.equal(observation.projectId, id)
    assert.equal(observation.world.dimension, 'minecraft:overworld')
    assert.ok(Number.isInteger(observation.world.gameTimeTicks))
    assert.equal(observation.players.online, 1)
    assert.match(observation.players.names[0], /^MMProbe_[a-f0-9]{8}$/)
    assert.deepEqual(observation.entities, { center: 'protocol-player', radiusBlocks: 64, type: 'minecraft:armor_stand', count: 1, capped: false })
    assert.ok(report.consoleSeq.first < observation.firstSeq && observation.lastSeq < report.consoleSeq.last)
    assert.match(observation.evidence.entities.text, /Test passed, count: 1$/)
    assert.deepEqual(await query('game_server'), before)
    assert.equal((await query('test_matrix')).rows.find(row => row.target === 'client').status, 'unsupported')
    assert.ok(!(await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).includes('-Dmodmind.mobile.serverSession=' + sessionId))
    assert.ok(!(await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])).includes('session-' + sessionId))
    const visible = page.getByText('服务端在线人数 0 → 1 → 0', { exact: true })
    await visible.waitFor({ timeout: 15_000 })
    const observed = page.getByText('本轮在场观察', { exact: true })
    await observed.click()
    await page.getByText(/在线玩家 1\/1 · MMProbe_/).waitFor()
    await page.getByText('本次观察日志', { exact: true }).click()
    await page.getByText(/Test passed, count: 1/).waitFor()
    await observed.evaluate(element => element.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: path.join(output, 'protocol.png'), timeout: 12_000 })
    assert.deepEqual(errors, [])
    return done.result
  }, { durationMs: 175_000, intervalMs: 2500, stop: cancel })
  receipt.result = receipt.measurement.result
  await rpc('project', { operation: 'delete', ...scope(), confirmed: true })
  const recycled = (await rpc('recycle', { operation: 'list' })).entries.find(row => row.projectId === id)
  if (recycled) await rpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
  receipt.passed = true
} catch (error) {
  receipt.passed = false
  receipt.error = error.message
  if (clicked) await cancel().catch(() => {})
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
