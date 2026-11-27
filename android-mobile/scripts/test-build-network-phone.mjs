// Exclusive debug-device window. Reuses the app's cached Gradle distribution and b00 stop limits.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yazl from 'yazl'
import { command, measure, output as samplesRoot, overBudget, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const time = Date.now(), app = 'dev.modmind', host = 'http://127.0.0.1:19087'
const out = path.resolve(import.meta.dirname, '../test-results/build-network-recovery-phone', String(time))
const apk = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const namespace = 'network_recovery_' + time, coordinate = 'fixture:transport-' + time + ':1.0'
const artifactName = `transport-${time}-1.0.jar`
const sha = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex')
const checks = [], measurements = [], hits = [], phases = []
const pass = text => { checks.push(text); console.log('PASS ' + text) }
await Promise.all([fs.mkdir(out, { recursive: true }), fs.mkdir(samplesRoot, { recursive: true })])
const source = path.join(out, 'TransportProbe.java')
await fs.writeFile(source, 'package fixture; public class TransportProbe { public static String marker() { return "maven-fixture"; } }\n')
execFileSync('javac', ['--release', '17', '-d', out, source], { cwd: out })
const zip = new yazl.ZipFile()
zip.addFile(path.join(out, 'fixture/TransportProbe.class'), 'fixture/TransportProbe.class')
zip.end()
const jar = Buffer.concat(await Array.fromAsync(zip.outputStream))
const pom = Buffer.from(`<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>transport-${time}</artifactId><version>1.0</version></project>`)
const cacheJar = `files/home/.modmind-mobile/gradle-cache/caches/modules-2/files-2.1/fixture/transport-${time}/1.0/${sha(jar, 'sha1')}/${artifactName}`

let mode = 'stall', partial, settlePartial
const maven = http.createServer((request, response) => {
  hits.push({ mode, method: request.method, path: request.url })
  if (mode === 'offline') { response.writeHead(503).end(); return }
  const suffix = request.url?.split('/').at(-1)
  const data = suffix === artifactName ? jar : suffix === artifactName.replace(/\.jar$/, '.pom') ? pom : undefined
  if (!data) { response.writeHead(404).end(); return }
  response.writeHead(200, { 'Content-Length': data.length })
  if (request.method === 'HEAD') { response.end(); return }
  if (mode === 'stall' && data === jar) { response.write(jar.subarray(0, 32)); settlePartial?.(); return }
  response.end(data)
})
await new Promise((resolve, reject) => { maven.once('error', reject); maven.listen(0, '127.0.0.1', resolve) })
const port = maven.address().port
const cacheHash = () => command(['shell', 'run-as', app, 'sha256sum', cacheJar]).then(value => value.split(/\s+/)[0], () => null)
const ready = () => fetch(host + '/health', { headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(5000) }).then(async response => {
  assert.ok(response.ok, 'Open the matching debug app with its existing 19087 forward')
  return response.json()
})
let projectId, existing, attached, prior, failure, readyInfo, apkSha256, reverse = false, hadCdpForward = false
const tasks = projectId => rpc('query', { operation: 'tasks', projectId }).then(value => value.tasks)
const cool = async label => {
  const deadline = Date.now() + 120_000
  for (;;) {
    const state = await sample('MIG-005.07 ' + label)
    assert.ok(Number.isFinite(state.availableDiskKiB) && Number.isFinite(state.memAvailableKiB) && !overBudget(state), 'OPPO preflight resource gate')
    if (state.temperatures.every(value => value.type !== 3 || value.celsius < 39)) return
    if (Date.now() >= deadline) throw Error('OPPO surface did not cool below 39°C')
    await delay(9000)
  }
}
const run = async (label, start, expected, onRunning) => {
  await cool(label)
  let taskId, interrupted = false
  const controller = new AbortController()
  const cancellation = () => taskId ? rpc('task', { operation: 'cancel', projectId, taskId }) : undefined
  const result = await measure('MIG-005.07 ' + label, async () => {
    taskId = (await start(controller.signal)).id
    if (controller.signal.aborted) await cancellation()
    if (onRunning) void onRunning().then(() => {
      if (!interrupted) return cancellation()
    }).catch(() => undefined)
    for (;;) {
      const current = (await tasks(projectId)).find(task => task.id === taskId)
      assert.ok(current)
      if (current.status !== 'running') { interrupted = true; return current }
      await delay(650)
    }
  }, { durationMs: 130_000, stop: async () => {
    interrupted = true
    controller.abort(Error('B00 stopped the isolated build'))
    if (!taskId) taskId = (await tasks(projectId)).find(task => task.status === 'running')?.id
    await cancellation()
  } })
  measurements.push(result)
  const log = await rpc('query', { operation: 'task_log', projectId, taskId })
  phases.push({ label, task: result.result, log })
  assert.equal(result.result.status, expected, log.content)
  return result.result
}

try {
  const info = await command(['shell', 'dumpsys', 'package', app])
  assert.match(info, /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const installed = (await command(['shell', 'pm', 'path', app])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
  assert.ok(installed)
  apkSha256 = sha(await fs.readFile(apk))
  assert.equal((await command(['shell', 'sha256sum', installed])).split(/\s+/)[0], apkSha256)
  readyInfo = await ready()
  await cool('initial')
  existing = (await rpc('query', { operation: 'projects' })).projects.map(project => project.id)
  for (const id of existing) assert.ok(!(await tasks(id)).some(task => task.status === 'running'))
  assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
  assert.equal((await rpc('settings', { operation: 'read' })).networkProxyUrl, '', 'Use the exclusive direct-network test setup')
  assert.ok(!(await command(['reverse', '--list'])).includes('tcp:' + port + ' '), 'ADB reverse port is already used')
  await command(['reverse', 'tcp:' + port, 'tcp:' + port]); reverse = true
  projectId = (await rpc('create', { name: 'Gradle 下载恢复真机验证', namespace, kind: 'mod' })).id
  const preparation = await rpc('query', { operation: 'build_preparation', projectId })
  assert.equal(preparation.distribution?.ready, true, 'This light device fixture requires the existing Gradle distribution cache')
  const write = async (path, content) => {
    const value = await rpc('query', { operation: 'read', projectId, path })
    assert.ok(value.exists)
    await rpc('write', { operation: 'save', projectId, path, revision: value.revision, content })
  }
  await write('settings.gradle', `rootProject.name = '${namespace}'\n`)
  await write('build.gradle', `plugins { id 'java' }
repositories { maven { url = uri('http://127.0.0.1:${port}/maven'); allowInsecureProtocol = true } }
dependencies { implementation '${coordinate}' }
`)
  await write('src/main/java/dev/modmind/' + namespace + '/ModMindEntry.java', 'package dev.modmind.' + namespace + '; public final class ModMindEntry { fixture.TransportProbe value; }\n')
  const build = offline => rpc('task', { operation: 'build', projectId, offline })
  const cold = await run('cold-offline', () => build(true), 'failed')
  assert.ok(cold.networkFailures?.length && cold.networkFailures.every(failure => failure.code === 'cache-missing'))
  assert.equal(hits.length, 0)
  pass('Real device Gradle rejects a new dependency offline without making a request')

  partial = new Promise(resolve => { settlePartial = resolve })
  const interrupted = await run('partial-cancel', () => build(false), 'cancelled', () => partial)
  assert.ok(hits.some(hit => hit.mode === 'stall' && hit.method === 'GET' && hit.path.endsWith(artifactName)))
  assert.equal(await cacheHash(), null)
  pass('Real device Gradle received a partial JAR; cancellation left no validated cache file')

  mode = 'complete'
  const recovering = async signal => {
    hadCdpForward = /\btcp:19223\b/.test(await command(['forward', '--list']))
    attached = await phonePage()
    const { page } = attached
    const keys = ['modmind.mobile.project', 'modmind.mobile.surface', 'modmind.mobile.recent-projects']
    prior = await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), keys)
    await page.evaluate(id => { localStorage.setItem('modmind.mobile.project', id); localStorage.setItem('modmind.mobile.surface', 'workspace') }, projectId)
    await page.reload()
    const button = name => page.getByRole('button', { name, exact: true })
    await button('添加项目内容').click()
    await button('构建记录').click()
    await button('联网重试构建').click()
    const dialog = page.getByRole('alertdialog', { name: '联网重试构建任务？' })
    await dialog.getByText(/复用已准备的 Gradle/).waitFor()
    await page.screenshot({ path: path.join(out, 'retry.png') })
    signal.throwIfAborted()
    await dialog.getByRole('button', { name: '联网重试', exact: true }).click()
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = (await tasks(projectId))[0]
      if (current && current.id !== interrupted.id) return current
      signal.throwIfAborted()
      await delay(300)
    }
    throw Error('The recovery button did not submit a new build')
  }
  const recovered = await run('online-recovery', recovering, 'completed')
  assert.equal(recovered.offline, false)
  assert.equal(await cacheHash(), sha(jar))
  const n = hits.length
  mode = 'offline'
  const completed = await run('cached-offline', () => build(true), 'completed')
  assert.equal(hits.length, n)
  const receipt = completed.artifacts[0]
  assert.ok(receipt)
  const response = await fetch(host + '/artifact/' + receipt.id, { headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(15000) })
  assert.ok(response.ok)
  assert.equal(sha(Buffer.from(await response.arrayBuffer())), receipt.sha256)
  pass('WebView online retry completed the dependency and cached offline Gradle produced a verified JAR without another request')
} catch (error) {
  failure = error.message
  throw error
} finally {
  if (attached) {
    if (prior) await attached.page.evaluate(values => Object.entries(values).forEach(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)), prior).catch(() => {})
    await attached.page.reload().catch(() => {})
    await attached.close().catch(() => {})
    if (!hadCdpForward) await command(['forward', '--remove', 'tcp:19223']).catch(() => {})
  }
  if (projectId && !failure) {
    try {
      await rpc('project', { operation: 'delete', projectId, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === projectId)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
      assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(project => project.id), existing)
    } catch (error) { failure = 'Fixture cleanup: ' + error.message }
  }
  if (reverse) await command(['reverse', '--remove', 'tcp:' + port]).catch(() => {})
  maven.closeAllConnections()
  await new Promise(resolve => maven.close(resolve))
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ apkSha256, version: readyInfo?.version, projectId, coordinate, dependencySha256: sha(jar), checks, measurements, phases, hits, failure }, null, 2))
  if (failure?.startsWith('Fixture cleanup:')) throw Error(failure)
}
