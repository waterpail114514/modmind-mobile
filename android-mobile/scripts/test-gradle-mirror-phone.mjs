// Exclusive debug device. The mirror CONNECT is refused with 503 before TLS; official TLS is untouched.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yazl from 'yazl'
import { command, measure, output as samplesRoot, overBudget, sample } from './b00-device.mjs'
import { phoneConnectProxy, restorePhoneProxy } from './fixtures/phone-connect-proxy.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const app = 'dev.modmind', flags = process.argv.slice(2), timestamp = Date.now()
const apk = path.resolve(flags.find(value => !value.startsWith('--')) ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const output = path.resolve(import.meta.dirname, '../test-results/gradle-mirror-phone', String(timestamp))
const resumeFile = flags.find(value => value.startsWith('--offline-from='))?.slice('--offline-from='.length)
const resume = resumeFile ? JSON.parse(await fs.readFile(path.resolve(resumeFile), 'utf8')) : undefined
assert.ok(!resume || resume.steps.some(step => step.label === 'online-fallback' && step.task.status === 'completed'))
const official = 'repo.maven.apache.org', mirror = 'repo.huaweicloud.com'
const candidates = {
  '26.0.2-1': '9a7e1ede1b90173052c1e6ed724fb0f0ebcc88ff682d023f0c9b343e1377a7ff',
  '26.0.1': '90406e283907442ab3f3c65fb6a3b6e517482cd6f863081ea7bd2c82010dac57',
  '26.0.0': '261371224bea27fc32271a600a0ee4f0d20a02cd4bd316e073d6d42ad7f56e34'
}
const jarSha256 = '2037be378980d3ba9333e97955f3b2cde392aa124d04ca73ce2eee6657199297'
const jarSha1 = 'c7ce3cdeda3d18909368dfe5977332dfad326c6d'
const cache = 'files/home/.modmind-mobile/gradle-cache/caches/modules-2/files-2.1/org.jetbrains/annotations/'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const report = { projectId: resume?.projectId, coordinateVersion: resume?.coordinateVersion, steps: [...resume?.steps ?? []], measurements: [], cleanupErrors: [], fault: 'mirror CONNECT 503 before TLS' }
let proxy, previous
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(samplesRoot, { recursive: true })])
const request = (endpoint, options) => fetch('http://127.0.0.1:19087' + endpoint, { ...options, headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(15000) })
const cacheHash = version => command(['shell', 'run-as', app, 'sha256sum', `${cache}${version}/${jarSha1}/annotations-${version}.jar`]).then(value => value.split(/\s+/)[0], () => undefined)
const settings = () => rpc('settings', { operation: 'read' })
const log = taskId => rpc('query', { operation: 'task_log', projectId: report.projectId, taskId })
const tasks = () => rpc('query', { operation: 'tasks', projectId: report.projectId }).then(value => value.tasks)
const run = async (label, offline) => {
  const deadline = Date.now() + 180000
  for (;;) {
    const gate = await sample('MIG-005.06 ' + label + ':preflight')
    assert.ok(Number.isFinite(gate.availableDiskKiB) && Number.isFinite(gate.memAvailableKiB) && !overBudget(gate), 'OPPO resource gate')
    assert.ok(gate.temperatures.some(value => value.type === 3), 'OPPO skin temperature sensor is unavailable')
    if (gate.temperatures.every(value => value.type !== 3 || value.celsius < 39)) break
    if (Date.now() >= deadline) throw Error('OPPO surface did not cool below 39°C')
    await delay(9000)
  }
  let taskId
  try {
    report.measurements.push(await measure('MIG-005.06 ' + label, async () => {
      taskId = (await rpc('task', { operation: 'build', projectId: report.projectId, offline })).id
      for (;;) {
        const task = (await tasks()).find(value => value.id === taskId)
        assert.ok(task)
        if (task.status !== 'running') return task
        await delay(650)
      }
    }, { durationMs: 130000, intervalMs: 4000, stop: async () => {
      taskId ??= (await tasks()).find(value => value.status === 'running')?.id
      if (taskId) await rpc('task', { operation: 'cancel', projectId: report.projectId, taskId })
    } }))
  } finally {
    if (taskId) {
      const task = (await tasks()).find(value => value.id === taskId)
      report.steps.push({ label, task, log: await log(taskId) })
    }
  }
  const result = report.steps.at(-1)
  assert.equal(result.task.status, 'completed', result.log.content)
  return result
}

try {
  assert.match(await command(['shell', 'dumpsys', 'package', app]), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const installed = (await command(['shell', 'pm', 'path', app])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
  assert.ok(installed)
  report.apkSha256 = digest(await fs.readFile(apk))
  assert.equal((await command(['shell', 'sha256sum', installed])).split(/\s+/)[0], report.apkSha256)
  const health = await request('/health'); assert.ok(health.ok)
  const state = await health.json()
  report.version = state.version
  assert.ok(state.activity && Object.values(state.activity).every(value => !value), 'An unrelated ModMind task is running')
  if (resume) {
    assert.equal(resume.apkSha256, report.apkSha256)
    assert.ok(Object.hasOwn(candidates, report.coordinateVersion))
    const project = (await rpc('query', { operation: 'projects' })).projects.find(value => value.id === report.projectId)
    assert.match(project?.name ?? '', /^Gradle-TLS-\d+$/)
  } else {
    for (const version of Object.keys(candidates)) if (!await cacheHash(version)) { report.coordinateVersion = version; break }
    assert.ok(report.coordinateVersion, 'All pinned test artifacts are cached. Preserve the existing cache and use another fixture version')
    const version = report.coordinateVersion, base = `annotations-${version}`
    const archive = new yazl.ZipFile()
    const add = (name, text) => archive.addBuffer(Buffer.from(text), name)
    add('modmind.project.json', JSON.stringify({ kind: 'mod', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'gradle_tls_' + timestamp }))
    add('settings.gradle', `rootProject.name = 'gradle-tls-${timestamp}'\n`)
    add('build.gradle', `plugins { id 'java' }\nrepositories { mavenCentral { metadataSources { mavenPom(); ignoreGradleMetadataRedirection() } } }\ndependencies { implementation 'org.jetbrains:annotations:${version}' }\n`)
    add('src/main/java/TlsProof.java', 'import org.jetbrains.annotations.NotNull; public class TlsProof { @NotNull String proof() { return "TLS"; } }\n')
    add('gradle/verification-metadata.xml', `<verification-metadata><configuration><verify-metadata>true</verify-metadata><verify-signatures>false</verify-signatures></configuration><components><component group="org.jetbrains" name="annotations" version="${version}"><artifact name="${base}.pom"><sha256 value="${candidates[version]}"/></artifact><artifact name="${base}.jar"><sha256 value="${jarSha256}"/></artifact></component></components></verification-metadata>`)
    archive.end()
    const upload = await request(`/import-project?name=Gradle-TLS-${timestamp}.zip`, { method: 'POST', body: Buffer.concat(await Array.fromAsync(archive.outputStream)) })
    assert.ok(upload.ok, await upload.clone().text())
    const imported = await rpc('project', { operation: 'import_start', ticket: (await upload.json()).id })
    for (let attempt = 0; attempt < 70; attempt++) {
      const job = await rpc('job', { operation: 'status', jobId: imported.id })
      if (job.status === 'completed') { report.projectId = job.result.project.id; break }
      assert.equal(job.status, 'running', JSON.stringify(job)); await delay(400)
    }
    assert.ok(report.projectId)
  }
  const prep = await rpc('query', { operation: 'build_preparation', projectId: report.projectId })
  assert.equal(prep.distribution?.ready, true, 'Prepare the existing Gradle distribution cache before this test')
  previous = await settings()
  proxy = await phoneConnectProxy({ allow: [official], reject: [mirror] })
  report.traffic = proxy.traffic
  await rpc('settings', { operation: 'save', revision: previous.revision, patch: { networkProxyUrl: proxy.url, gradleDownloadSource: 'china' } })
  if (!resume) {
    const online = await run('online-fallback', false)
    assert.deepEqual(online.task.networkFailures, [{ code: 'mirror', host: mirror }])
    assert.equal([...online.log.content.matchAll(/仅重试一次/g)].length, 1)
    assert.match(online.log.content, /repo\.huaweicloud\.com\/repository\/maven\//)
    assert.ok(proxy.traffic[mirror].rejected > 0 && proxy.traffic[official].bytes > 0)
    assert.equal(await cacheHash(report.coordinateVersion), jarSha256)
    console.log('PASS Android Gradle logged the refused mirror, retried once and verified the artifact from public Maven Central TLS')
  }
  if (!flags.includes('--online-only')) {
    const initialAttempts = Object.values(proxy.traffic).map(value => value.attempts)
    const offline = await run('offline-cache', true)
    assert.equal(offline.task.offline, true)
    assert.deepEqual(Object.values(proxy.traffic).map(value => value.attempts), initialAttempts)
    assert.equal(await cacheHash(report.coordinateVersion), jarSha256)
    const artifact = offline.task.artifacts[0]
    assert.ok(artifact)
    const response = await request('/artifact/' + artifact.id)
    assert.ok(response.ok)
    assert.equal(digest(Buffer.from(await response.arrayBuffer())), artifact.sha256)
    console.log('PASS cached Android Gradle rebuilt offline with no new proxy requests and a verifiable project JAR')
  }
} catch (error) {
  report.failure = error.message
  throw error
} finally {
  if (proxy) {
    await restorePhoneProxy(proxy.url, previous, 'china').catch(error => report.cleanupErrors.push(error.message))
    await proxy.close().catch(error => report.cleanupErrors.push(error.message))
  }
  if (flags.includes('--cleanup') && report.projectId && !report.failure && !report.cleanupErrors.length) {
    try {
      await rpc('project', { operation: 'delete', projectId: report.projectId, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === report.projectId)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    } catch (error) { report.cleanupErrors.push(error.message) }
  }
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log('Evidence: ' + output)
  if (!report.failure && report.cleanupErrors.length) throw Error(report.cleanupErrors.join('\n'))
}
