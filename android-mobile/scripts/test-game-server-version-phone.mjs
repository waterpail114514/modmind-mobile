// One guarded vanilla version run on the unlocked debug APK with USB port 19087.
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
const stamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/game-server-version-phone', String(stamp))
const version = process.argv.find(arg => arg.startsWith('--target='))?.slice(9) ?? '1.20.1'
const javaMajor = version.startsWith('1.20.') ? 17 : 21
const source = process.env.MODMIND_TEST_SERVER_JAR ?? (version === '1.20.1' ? process.env.MODMIND_TEST_SERVER_JAR_1201 : undefined)
  ?? path.resolve(import.meta.dirname, '../test-results', version === '1.20.1' ? 'b00/downloads' : 'minecraft-version-upstream', `server-${version}.jar`)
const receipt = { at: new Date().toISOString(), version }
const scope = () => ({ projectId: receipt.project?.id })
const query = (operation, input = {}) => rpc('query', { operation, ...scope(), ...input })
const running = new Set(['preparing', 'starting', 'running', 'stopping'])
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])

async function waitFor(read, description, timeout = 130_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await read()
    if (value) return value
    await delay(300)
  }
  throw Error('Timed out waiting for ' + description)
}

let attached, previous, accepted = false
async function stop() {
  const state = accepted ? await waitFor(async () => {
    const current = await query('game_server')
    return current.sessionId ? current : undefined
  }, 'own session before stopping', 3500).catch(() => undefined) : undefined
  if (!state) return
  if (state.sessionId && running.has(state.stage)) await rpc('task', { operation: 'server_stop', ...scope(), sessionId: state.sessionId })
}

try {
  assert.match(await command(['shell', 'dumpsys', 'package', 'dev.modmind']), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const apk = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(apk)
  receipt.apkSha256 = (await command(['shell', 'sha256sum', apk], 20_000)).trim().split(/\s+/)[0]
  assert.match(receipt.apkSha256, /^[a-f0-9]{64}$/)
  assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
  for (const project of (await query('projects')).projects) {
    const { id: projectId } = project
    assert.ok(!(await query('tasks', { projectId })).tasks.some(task => task.status === 'running'))
    assert.ok(!running.has((await query('game_server', { projectId })).stage))
  }
  const initial = await sample(`${version} vanilla preflight`)
  assert.ok(Number.isFinite(initial.availableDiskKiB) && Number.isFinite(initial.memAvailableKiB) && !overBudget(initial), 'OPPO resource stop')
  receipt.project = await rpc('create', { name: `原版 ${version} 真机验收 ${stamp}`, namespace: 'vanilla_phone_' + stamp, kind: 'mod', minecraftVersion: receipt.version })
  assert.equal(receipt.project.minecraftVersion, receipt.version)
  const { profiles } = await query('server_profiles')
  const [vanilla, fabric] = profiles
  assert.ok(vanilla.enabled && !fabric.enabled)
  assert.equal(vanilla.core.version, receipt.version)
  assert.equal(vanilla.core.javaMajor, javaMajor)
  assert.equal(vanilla.java.major, 21)
  assert.equal((await query('server_protocol')).enabled, false)
  assert.equal((await query('server_gametest')).enabled, false)

  attached = await phonePage()
  const { page } = attached
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  previous = await page.evaluate(id => {
    const keys = ['modmind.mobile.project', 'modmind.mobile.surface']
    const old = keys.map(key => [key, localStorage.getItem(key)])
    localStorage.setItem(keys[0], id)
    localStorage.setItem(keys[1], 'workspace')
    return old
  }, receipt.project.id)
  await page.reload()
  const button = name => page.getByRole('button', { name, exact: true })
  await button('添加项目内容').click()
  await button('本地服务端').click()
  await page.getByText(`原版 ${version} · 最低 Java ${javaMajor}`, { exact: true }).waitFor()
  assert.equal(await page.getByText('本地协议测试', { exact: true }).count(), 0)
  if (vanilla.coreCached) await button('使用已缓存核心').click()
  else {
    const params = new URLSearchParams({ ...scope(), name: `server-${version}.jar` })
    const imported = await fetch('http://127.0.0.1:19087/server-core?' + params, { method: 'POST', headers: { 'x-modmind-token': phoneToken() },
      body: createReadStream(source), duplex: 'half', signal: AbortSignal.timeout(45_000) })
    assert.ok(imported.ok, await imported.text())
    await button('刷新测试状态').click()
  }
  const prepared = await waitFor(async () => (await query('game_server')).core, `verified ${version} core`, 25_000)
  assert.equal(prepared.sha256, vanilla.core.sha256)
  receipt.measurement = await measure(`phone vanilla ${version}`, async () => {
    await button('启动本地服务端').click()
    accepted = true
    try {
      const state = await waitFor(async () => {
        const state = await query('game_server')
        if (state.stage === 'error') throw Error(state.message)
        return state.stage === 'running' ? state : undefined
      }, `${version} console acknowledgement`)
      assert.equal(state.core.version, receipt.version)
      assert.ok(state.logs.some(line => line.text.includes('Starting minecraft server version ' + receipt.version)))
      const observation = await query('server_observe', { sessionId: state.sessionId })
      assert.equal(observation.version, receipt.version)
      assert.equal(observation.world.dimension, 'minecraft:overworld')
      assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'observed')
      await page.getByText('服务端已就绪', { exact: true }).waitFor()
      assert.equal(await page.getByText('会话控制', { exact: true }).count(), 0)
      await page.screenshot({ path: path.join(output, `vanilla-${version}.png`) })
      assert.deepEqual(errors, [])
      return { sessionId: state.sessionId, core: state.core, observation }
    } finally { await stop() }
  }, { durationMs: 145_000, intervalMs: 2500, stop })
  const { sessionId } = receipt.measurement.result
  assert.ok(!(await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).includes('-Dmodmind.mobile.serverSession=' + sessionId))
  assert.ok(!(await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])).includes('session-' + sessionId))
  await rpc('project', { operation: 'delete', ...scope(), confirmed: true })
  const entry = (await rpc('recycle', { operation: 'list' })).entries.find(row => row.projectId === receipt.project.id)
  if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
  receipt.passed = true
} catch (error) {
  receipt.passed = false
  receipt.error = error.message
  if (accepted) await stop().catch(() => {})
  throw error
} finally {
  if (attached && previous) await attached.page.evaluate(values => {
    for (const [key, value] of values) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
  }, previous).catch(() => {})
  await attached?.close().catch(() => {})
  const file = path.join(output, 'result.json')
  await fs.writeFile(file, JSON.stringify(receipt, null, 2) + '\n')
  console.log(file)
}
