// Exclusive unlocked dev.modmind debug window. Use --preflight or --modules to split the workload.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'
import { command, measure, output as sampleRoot, overBudget, sample } from './b00-device.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const { phoneRpc: rpc, phoneToken } = await import('./phone-rpc.mjs')
const flags = process.argv.slice(2)
const selected = flags.filter(value => ['--preflight', '--modules'].includes(value))
const resumeFile = flags.find(value=>value.startsWith('--resume-modules='))?.slice('--resume-modules='.length)
const resume = resumeFile ? JSON.parse(await fs.readFile(path.resolve(resumeFile),'utf8')) : undefined
if(resume){
  assert.deepEqual(selected,['--modules'])
  assert.equal(resume.succeeded,false)
  assert.equal(resume.created.length,3)
  assert.ok(resume.created.every(id=>/^[0-9a-f-]{36}$/.test(id)))
}
const runPreflight = !selected.length || selected.includes('--preflight')
const runModules = !selected.length || selected.includes('--modules')
const apk = path.resolve(flags.find(value => !value.startsWith('--')) ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const time = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/b02-phone', String(time))
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])
const checks = [], measurements = [], created = []
const pass = message => { checks.push(message); console.log('PASS ' + message) }
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const apkSha256 = hash(await fs.readFile(apk))
const packageInfo = await command(['shell', 'dumpsys', 'package', 'dev.modmind'])
assert.match(packageInfo, /pkgFlags=\[[^\]]*DEBUGGABLE/)
const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
assert.ok(installed)
assert.equal((await command(['shell', 'sha256sum', installed])).split(/\s+/)[0], apkSha256)
const request = (endpoint, options) => fetch('http://127.0.0.1:19087' + endpoint, {
  ...options, headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(30000)
})
const ready = await request('/health')
assert.ok(ready.ok)
const health = await ready.json()
const apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
const webview = (await command(['shell', 'dumpsys', 'webviewupdate'])).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1]
const versionCode = Number(packageInfo.match(/versionCode=(\d+)/)?.[1])
const before = (await rpc('query', { operation: 'projects' })).projects.map(value => value.id).filter(id=>!resume?.created.includes(id))
const tasks = projectId => rpc('query', { operation: 'tasks', projectId }).then(result => result.tasks)
for (const projectId of before) assert.ok(!(await tasks(projectId)).some(task => task.status === 'running'))
assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
const gate = await sample('B02 acceptance preflight ' + time)
assert.ok(Number.isFinite(gate.availableDiskKiB) && Number.isFinite(gate.memAvailableKiB) && !overBudget(gate), 'OPPO resource gate')
const create = async (kind, namespace, name) => {
  const project = await rpc('create', { kind, namespace, name })
  created.push(project.id)
  return project
}
const read = (projectId, file) => rpc('query', { operation: 'read', projectId, path: file })
const save = (projectId, file, revision, content) => rpc('write', { operation: 'save', projectId, path: file, revision, content })
const taskLog = (projectId, taskId, page = 0) => rpc('query', { operation: 'task_log', projectId, taskId, page })
const captureTask = async (projectId, task) => {
  const pages = []
  let page = 0
  while (page !== null && pages.length < 9) {
    const log = await taskLog(projectId, task.id, page)
    pages.push(log)
    page = log.nextPage
  }
  await fs.writeFile(path.join(output, task.id + '-log.json'), JSON.stringify({ task, pages }, null, 2))
  return pages[0]
}
const modules = projectId => rpc('query', { operation: 'modules', projectId }).then(value => value.modules)
const done = async job => {
  for (let i = 0; i < 200; i++) {
    const value = await rpc('job', { operation: 'status', jobId: job.id })
    if (value.status === 'completed') return value.result
    assert.equal(value.status, 'running', value.error)
    await delay(250)
  }
  await rpc('job', { operation: 'cancel', jobId: job.id })
  throw Error('Phone file task timed out')
}
const run = async (projectId, operation, expected, module) => {
  let taskId
  const summary = await measure('B02 ' + operation + ' ' + (module ?? '') + ' ' + time, async () => {
    const task = await rpc('task', { operation, projectId, ...(module ? { module } : {}), ...(operation === 'build' ? { offline: true } : {}) })
    taskId = task.id
    for (;;) {
      const current = (await tasks(projectId)).find(value => value.id === taskId)
      assert.ok(current)
      if (current.status !== 'running') return current
      await delay(1000)
    }
  }, { durationMs: 180000, stop: () => taskId ? rpc('task', { operation: 'cancel', projectId, taskId }) : undefined })
  const { id, status, evidence, networkFailures } = summary.result
  measurements.push({ ...summary, result: { id, status, evidence, networkFailures } })
  if (status !== expected) {
    await captureTask(projectId, summary.result)
    throw Error(`${operation} ended in ${status}; inspect the isolated fixture log`)
  }
  return summary.result
}
const getArtifact = async artifact => {
  const response = await request('/artifact/' + artifact.id)
  assert.ok(response.ok)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(hash(bytes), artifact.sha256)
  return bytes
}
const unzip = bytes => new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, archive) => {
  if (error) { reject(error); return }
  const files = new Map()
  archive.once('error', reject)
  archive.once('end', () => resolve(files))
  archive.on('entry', entry => {
    if (entry.fileName.endsWith('/')) { archive.readEntry(); return }
    archive.openReadStream(entry, async (reason, stream) => {
      if (reason) { reject(reason); return }
      try {
        const chunks = []
        await pipeline(stream,new Writable({write(chunk,_,next){chunks.push(chunk);next()}}))
        files.set(entry.fileName, Buffer.concat(chunks))
        archive.readEntry()
      } catch (failure) { reject(failure) }
    })
  })
  archive.readEntry()
}))

let succeeded = false, failure
try {
  if (runPreflight) {
    const project = await create('mod', 'b02_preflight_' + time, '构建预检真机验证')
    const original = await read(project.id, 'build.gradle')
    const incorrect = original.content + '\ndependencies { implementation "dev.modmind.fixture:missing:1.0" }\n'
    await save(project.id, 'build.gradle', original.revision, incorrect)
    const rejected = await run(project.id, 'preflight', 'failed')
    const rejectedLog = await captureTask(project.id, rejected)
    const declarationLine = incorrect.split('\n').findIndex(line => line.includes('dev.modmind.fixture:missing:1.0')) + 1
    assert.match(rejected.error, /^无法解析 dev\.modmind\.fixture:missing:1\.0/)
    assert.ok(rejectedLog.locations.some(value => value.path === 'build.gradle' && value.line === declarationLine && value.editable))
    await save(project.id, 'build.gradle', (await read(project.id, 'build.gradle')).revision, original.content)
    assert.equal((await read(project.id, 'build.gradle')).revision, original.revision)
    const repaired = await run(project.id, 'preflight', 'completed')
    await captureTask(project.id, repaired)
    assert.ok(repaired.evidence.dependencyConfigurations > 0)
    assert.deepEqual(repaired.artifacts, [])
    pass('The app Gradle resolves Fabric classpaths, locates a missing Maven declaration, and rechecks the same repaired project')
  }
  if (runModules) {
    let portable,missing,pack
    if(resume){
      [portable,missing,pack]=await Promise.all(resume.created.map(projectId=>rpc('query',{operation:'project',projectId})))
      const previousTime=portable.namespace.match(/^b02_portable_(\d+)$/)?.[1]
      assert.ok(previousTime&&portable.kind==='mod')
      assert.equal(missing.kind,'mod')
      assert.equal(missing.namespace,'b02_missing_'+previousTime)
      assert.equal(pack.kind,'modpack')
      assert.equal(pack.namespace,'b02_linked_'+previousTime)
      assert.deepEqual([portable.id,missing.id,pack.id],resume.created)
      created.push(...resume.created)
      const status=await modules(pack.id)
      assert.equal(status.find(value=>value.namespace===portable.namespace).state,'built')
      assert.notEqual(status.find(value=>value.namespace===missing.namespace).state,'unavailable')
      const relative=`src/main/java/dev/modmind/${portable.namespace}/ModMindEntry.java`
      const local=await read(portable.id,relative)
      assert.ok(local.exists)
      assert.equal((await read(pack.id,`modules/${portable.namespace}/${relative}`)).content,local.content)
    }else{
      portable = await create('mod', 'b02_portable_' + time, '随包迁移模块')
      missing = await create('mod', 'b02_missing_' + time, '缺少源码的模块')
      const sourceArchive = await done(await rpc('project', { operation: 'archive', projectId: portable.id }))
      const source = await unzip(await getArtifact(sourceArchive))
      const desktop = new yazl.ZipFile()
      const packNamespace = 'b02_linked_' + time
      desktop.addBuffer(Buffer.from(JSON.stringify({ kind: 'modpack', name: '桌面关联模块迁移', namespace: packNamespace, loader: 'fabric', minecraftVersion: '1.21.1' })), 'desktop-pack/modmind.project.json')
      desktop.addBuffer(Buffer.from(JSON.stringify({ modules: [portable, missing].map((mod, index) => ({
      name: mod.name, namespace: mod.namespace, path: 'C:/desktop/' + mod.namespace, linked: true, side: index === 0 ? 'client' : 'server'
      })) })), 'desktop-pack/modmind.pack.json')
      for (const [name, bytes] of source) if (name !== 'modmind-transfer.json') desktop.addBuffer(bytes, `desktop-pack/modules/${portable.namespace}/${name}`)
      desktop.end()
      const chunks = []
      for await (const chunk of desktop.outputStream) chunks.push(chunk)
      const upload = await request('/import-project?name=b02-desktop-linked.zip', { method: 'POST', body: Buffer.concat(chunks) })
      assert.ok(upload.ok, await upload.clone().text())
      const transfer = await upload.json()
      assert.ok(transfer.warnings.some(value => value.includes('1 个自制模块缺少项目内源码')))
      const committed=await done(await rpc('project',{operation:'import_start',ticket:transfer.id}))
      pack=committed.project
      created.push(pack.id)
      const initial = await modules(pack.id)
      assert.equal(initial.find(value => value.namespace === missing.namespace).state, 'unavailable')
      const relative = `src/main/java/dev/modmind/${portable.namespace}/ModMindEntry.java`
      assert.equal((await read(pack.id, `modules/${portable.namespace}/${relative}`)).content, source.get(relative).toString('utf8'))
      await done(await rpc('project', { operation: 'module_import', projectId: pack.id, sourceProjectId: missing.id, side: 'server' }))
    }
    for (const mod of resume?[missing]:[portable,missing]) await run(pack.id, 'build', 'completed', mod.namespace)
    const published = await modules(pack.id)
    assert.ok(published.every(value => value.state === 'built' && value.path === 'modules/' + value.namespace && !value.linked))
    const artifact = await rpc('write', { operation: 'export', projectId: pack.id })
    const entries = await unzip(await getArtifact(artifact))
    for (const [mod, side] of [[portable, 'client'], [missing, 'server']]) {
      const name = 'modmind-local-' + mod.namespace + '.jar'
      assert.equal(hash(entries.get(`${side}-overrides/mods/${name}`)), published.find(value => value.namespace === mod.namespace).sha256)
      assert.ok(!entries.has('overrides/mods/' + name))
    }
    const createdModule = await rpc('project', { operation: 'module_create', projectId: pack.id, name: '手机新建模块', namespace: 'b02_created_' + time, side: 'both' })
    assert.ok((await read(pack.id, createdModule.path + '/build.gradle')).exists)
    pass('Android imports desktop-linked source, repairs a missing module, builds both modules and exports each verified JAR to its declared side')
  }
  succeeded = true
} catch (error) {
  failure = error.message
  throw error
} finally {
  if (succeeded) {
    for (const projectId of created.reverse()) {
      await rpc('project', { operation: 'delete', projectId, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === projectId)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    }
    assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(value => value.id), before)
  }
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ version: health.version, versionCode, apiLevel, webview, apkSha256, created, checks, measurements, succeeded, failure, resumeFile, at: new Date().toISOString() }, null, 2))
}
