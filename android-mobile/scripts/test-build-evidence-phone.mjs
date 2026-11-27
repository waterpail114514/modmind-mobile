// Run only during an exclusive window on an unlocked USB device with the new dev.modmind debug APK.
// Builds are offline and use a fresh project plus the existing app Gradle cache.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, measure, output as samplesRoot, overBudget, sample } from './b00-device.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const { phoneRpc, phoneToken } = await import('./phone-rpc.mjs')
const { phonePage } = await import('./phone-page.mjs')
const app = 'dev.modmind'
const host = 'http://127.0.0.1:19087'
const time = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/build-evidence-phone', String(time))
const temp = '/data/local/tmp/modmind-build-evidence-' + time
const downloads = '/sdcard/Download/ModMind/'
const exported = new Set()
const checks = [], measurements = [], errors = []
const resumed = process.argv.find(value => value.startsWith('--resume-project='))?.split('=')[1]
const pass = message => { checks.push(message); console.log('PASS ' + message) }
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(samplesRoot, { recursive: true })])
const request = (endpoint, timeout = 5000) => fetch(host + endpoint, { headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(timeout) })
async function health() {
  for (let attempt = 0; attempt < 35; attempt++) {
    const response = await request('/health', 1000).catch(() => null)
    if (response?.status === 401) throw Error('Debug runtime authentication failed')
    if (response?.ok) return response.json()
    await delay(500)
  }
  throw Error('Debug runtime did not become ready')
}
const packageInfo = await command(['shell', 'dumpsys', 'package', app])
assert.match(packageInfo, /pkgFlags=\[[^\]]*DEBUGGABLE/)
const apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
const webview = (await command(['shell', 'dumpsys', 'webviewupdate'])).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1]
const versionCode = Number(packageInfo.match(/versionCode=(\d+)/)?.[1])
const apk = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const apkSha256 = createHash('sha256').update(await fs.readFile(apk)).digest('hex')
const installedApk = (await command(['shell', 'pm', 'path', app])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
assert.ok(installedApk, 'Installed debug APK path unavailable')
const installedSha256 = (await command(['shell', 'sha256sum', installedApk])).split(/\s+/)[0]
assert.equal(installedSha256, apkSha256, 'Installed APK differs from the selected build')
const ready = await health()
const resources = await sample('MIG-005.08 preflight ' + time)
assert.ok(Number.isFinite(resources.availableDiskKiB) && Number.isFinite(resources.memAvailableKiB) && !overBudget(resources), 'OPPO preflight resource gate')
const before = (await phoneRpc('query', { operation: 'projects' })).projects.map(project => project.id).filter(id => id !== resumed)
const tasks = projectId => phoneRpc('query', { operation: 'tasks', projectId }).then(result => result.tasks)
for (const id of before) assert.ok(!(await tasks(id)).some(task => task.status === 'running'), 'Finish existing builds before this fixture')
assert.ok(!(await phoneRpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'), 'Finish existing jobs before this fixture')
const project = resumed ? await phoneRpc('query', { operation: 'project', projectId: resumed })
  : await phoneRpc('create', { name: '构建日志真机验证', namespace: 'evidence_phone_' + time, kind: 'mod' })
assert.match(project.namespace, /^evidence_phone_\d+$/)
const projectId = project.id
const sourcePath = 'src/main/java/dev/modmind/' + project.namespace + '/ModMindEntry.java'
let attached, prior, succeeded = false, failure

const read = file => phoneRpc('query', { operation: 'read', projectId, path: file })
const write = (file, current, content) => phoneRpc('write', { operation: 'save', projectId, path: file, revision: current.revision, content })
const log = (taskId, page = 0) => phoneRpc('query', { operation: 'task_log', projectId, taskId, page })
const build = async (label, expected) => {
  let taskId
  const result = await measure('MIG-005.08 ' + label + ' ' + time, async () => {
    taskId = (await phoneRpc('task', { operation: 'build', projectId, offline: true })).id
    for (;;) {
      const task = (await tasks(projectId)).find(value => value.id === taskId)
      assert.ok(task)
      if (task.status !== 'running') return { taskId, status: task.status, exitCode: task.exitCode, artifacts: task.artifacts }
      await delay(1000)
    }
  }, { durationMs: 180000, stop: () => taskId ? phoneRpc('task', { operation: 'cancel', projectId, taskId }) : undefined })
  measurements.push(result)
  if (result.result.status !== expected) {
    const first = await log(taskId)
    await fs.writeFile(path.join(output, label + '-unexpected-log.json'), JSON.stringify(first, null, 2))
    throw Error('Unexpected ' + label + ' status: ' + result.result.status + '; inspect isolated fixture evidence')
  }
  return result.result
}

try {
  await fs.writeFile(path.join(output, 'fixture.json'), JSON.stringify({ projectId, namespace: project.namespace }, null, 2))
  if (!resumed) {
    const gradle = await read('build.gradle')
    await write('build.gradle', gradle, gradle.content + `
tasks.named('compileJava') {
    doFirst {
        logger.lifecycle('MM_EVIDENCE_HEAD')
        (1..100).each { logger.lifecycle('p' * 800) }
    }
}
`)
  }
  const original = await read(sourcePath)
  assert.ok(original.exists)
  const recorded = resumed ? (await tasks(projectId)).find(task => task.status === 'completed') : undefined
  if (resumed) assert.ok(recorded?.artifacts?.length, 'Original build evidence required to resume')
  const successful = recorded ? { ...recorded, taskId: recorded.id } : await build('fabric-success', 'completed')
  const [artifact] = successful.artifacts
  assert.ok(artifact && artifact.name.startsWith(project.namespace) && artifact.name.endsWith('.jar'))
  pass('The app JDK and Gradle produced a real cached Fabric 1.21.1 mod JAR')
  const wrong = 'class ModMindEvidenceFailure { int value = ; }'
  const priorErrorLine = original.content.split('\n').indexOf(wrong) + 1
  const errorLine = priorErrorLine || original.content.split('\n').length + 1
  if (!priorErrorLine) {
    const cooled = await sample('MIG-005.08 cooldown ' + time)
    if (cooled.temperatures.some(value => value.type === 3 && value.celsius >= 39)) throw Error('等待设备表面温度低于 39°C 后再继续')
    await write(sourcePath, original, original.content + '\n' + wrong + '\n')
  }
  const failed = await build('fabric-compile-error', 'failed')
  const first = await log(failed.taskId)
  assert.ok(first.locations.some(location => location.path === sourcePath && location.line === errorLine && location.editable))
  assert.ok(first.truncated)
  assert.ok(first.nextPage !== null)
  let page = first, pages = 1, text = first.content
  while (page.nextPage !== null) {
    page = await log(failed.taskId, page.nextPage)
    assert.ok(page.content.length <= 8193 && page.content.isWellFormed())
    text += page.content
    pages++
  }
  assert.match(text, /MM_EVIDENCE_HEAD/)
  assert.match(text, /中间日志已达到保留上限/)
  assert.ok(pages <= 9)
  pass('The real compiler failure has a scoped Java location and bounded paged output')

  // Check unrelated work again before the intentional app-process restart.
  for (const id of [...before, projectId]) assert.ok(!(await tasks(id)).some(task => task.status === 'running'))
  assert.ok(!(await phoneRpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
  await command(['shell', 'am', 'force-stop', app])
  await command(['shell', 'am', 'start', '-n', app + '/dev.modmind.mobile.MainActivity'])
  assert.equal((await health()).version, ready.version)
  assert.deepEqual(await log(failed.taskId), first)
  const recovered = await tasks(projectId)
  assert.equal(recovered.find(task => task.id === failed.taskId).status, 'failed')
  assert.equal(recovered.find(task => task.id === successful.taskId).status, 'completed')
  assert.equal((await log(successful.taskId)).artifacts[0].state, 'available')
  const reopened = await request('/artifact/' + artifact.id)
  assert.ok(reopened.ok)
  assert.equal(createHash('sha256').update(Buffer.from(await reopened.arrayBuffer())).digest('hex'), artifact.sha256)
  pass('Cold app startup restores both terminal tasks, exact first page and the original JAR hash')

  attached = await phonePage()
  const { page: web } = attached
  web.on('pageerror', error => errors.push(error.message))
  prior = await web.evaluate(id => {
    const selection = { project: localStorage.getItem('modmind.mobile.project'), surface: localStorage.getItem('modmind.mobile.surface') }
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
    return selection
  }, projectId)
  await web.reload()
  const button = name => web.getByRole('button', { name, exact: true })
  await button('当前项目').waitFor({ timeout: 30000 })
  try { await command(['shell', 'uiautomator', 'dump', temp + '.xml']) }
  catch (error) { if (error.code !== 137 || !error.stdout?.includes('dumped to: ' + temp + '.xml')) throw error }
  const xml = await command(['shell', 'cat', temp + '.xml'])
  const node = xml.match(/<node\b[^>]*class="android.webkit.WebView"[^>]*>/)?.[0]
  const bounds = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
  assert.ok(bounds && bounds[2] > bounds[0])
  const tap = async locator => {
    await locator.scrollIntoViewIfNeeded()
    await locator.click({ trial: true })
    await web.waitForFunction(() => !document.querySelector('dialog[data-exiting="true"]') &&
      [...document.querySelectorAll('dialog[open] .sheet-surface')].every(element => {
        const transform = getComputedStyle(element).transform
        return transform === 'none' || Math.abs(new DOMMatrix(transform).m42) < 0.2
      }))
    const point = await locator.evaluate(element => {
      const box = element.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: innerWidth }
    })
    const scale = (bounds[2] - bounds[0]) / point.width
    await command(['shell', 'input', 'tap', String(Math.round(bounds[0] + point.x * scale)), String(Math.round(bounds[1] + point.y * scale))])
  }
  const screenshot = async label => {
    await command(['shell', 'screencap', '-p', temp + '.png'])
    await command(['pull', temp + '.png', path.join(output, label + '.png')])
  }
  const pull = async name => {
    assert.match(name, /^[A-Za-z0-9_.-]+\.(jar|zip)$/)
    const target = path.join(output, name)
    exported.add(name)
    await command(['pull', downloads + name, target])
    return fs.readFile(target)
  }
  const findDiagnostics = async () => (await command(['shell', 'find', downloads.slice(0, -1), '-type', 'f']).catch(() => '')).split(/\r?\n/)
    .map(line => line.slice(downloads.length)).filter(name => /^modmind-android-diagnostics-[a-f0-9-]{36}\.zip$/.test(name))
  await tap(button('添加项目内容'))
  await tap(button('构建记录'))
  const completedCard = web.locator('.task').filter({ hasText: artifact.name })
  const failedCard = web.locator('.task').filter({ hasText: '构建失败' })
  await tap(completedCard.getByRole('button', { name: '导出', exact: true }))
  await completedCard.getByText(/已导出到/).waitFor()
  assert.equal(createHash('sha256').update(await pull(artifact.name)).digest('hex'), artifact.sha256)
  await tap(failedCard.getByText('查看日志', { exact: true }))
  const location = failedCard.getByRole('button', { name: sourcePath + ':' + errorLine, exact: true })
  await location.waitFor()
  await screenshot('build-log')
  const earlierExports = new Set(await findDiagnostics())
  await tap(failedCard.getByRole('button', { name: '导出此任务诊断', exact: true }))
  await failedCard.getByText('已保存至下载/ModMind').waitFor()
  const newExports = (await findDiagnostics()).filter(name => !earlierExports.has(name))
  assert.equal(newExports.length, 1)
  const zip = await pull(newExports[0])
  assert.ok(zip.includes(Buffer.from(failed.taskId)) && !zip.includes(Buffer.from(sourcePath)))
  await tap(location)
  await web.locator('.cm-activeLine').filter({ hasText: wrong }).waitFor()
  await screenshot('error-location')
  assert.ok(await web.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  assert.deepEqual(errors, [])
  pass('Android touches export the matching JAR and task diagnostics and open the exact error line')
  succeeded = true
} catch (error) {
  failure = error.message
  throw error
} finally {
  if (attached) {
    if (prior) await attached.page.evaluate(selection => {
      for (const [key, value] of Object.entries(selection)) {
        if (value === null) localStorage.removeItem('modmind.mobile.' + key)
        else localStorage.setItem('modmind.mobile.' + key, value)
      }
    }, prior).catch(() => {})
    await attached.page.reload().catch(() => {})
    await attached.close()
  }
  if (succeeded) {
    await phoneRpc('project', { operation: 'delete', projectId, confirmed: true })
    const entry = (await phoneRpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === projectId)
    if (entry) await phoneRpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    assert.deepEqual((await phoneRpc('query', { operation: 'projects' })).projects.map(value => value.id), before)
  }
  for (const name of exported) await command(['shell', 'rm', '-f', downloads + name]).catch(() => {})
  await command(['shell', 'rm', '-f', temp + '.xml', temp + '.png']).catch(() => {})
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ version: ready.version, versionCode, apkSha256, apiLevel, webview, projectId, checks, measurements, errors, failure, succeeded, at: new Date().toISOString() }, null, 2))
}
