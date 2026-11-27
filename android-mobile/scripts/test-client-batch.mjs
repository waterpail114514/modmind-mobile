import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import yazl from 'yazl'
import yauzl from 'yauzl'
const { startMobileServer } = await import(process.env.MODMIND_MOBILE_TEST_SERVER
  ? pathToFileURL(path.resolve(process.env.MODMIND_MOBILE_TEST_SERVER)).href : '../dist/runtime/server.mjs')

const mobile = path.resolve(import.meta.dirname, '..')
const results = path.join(mobile, 'test-results/client-batch')
await fs.mkdir(results, { recursive: true })
const root = await fs.mkdtemp(path.join(results, 'data-'))
// Java writes version properties to stderr even when it succeeds.
const toolHome = process.env.MODMIND_TEST_JAVA_HOME ?? spawnSync('java', ['-XshowSettings:properties', '-version'], {
  encoding: 'utf8', windowsHide: true
}).stderr?.match(/^\s*java.home\s*=\s*(.+)$/m)?.[1]?.trim()
assert.ok(toolHome, 'Set MODMIND_TEST_JAVA_HOME to a local JDK')
const javaTool = name => path.join(toolHome, 'bin', process.platform === 'win32' ? name + '.exe' : name)
const source = path.join(root, 'GradleMain.java')
const wrapper = path.join(root, 'fixture-wrapper.jar')
await fs.writeFile(source, `package org.gradle.launcher;
import java.nio.file.*;
public class GradleMain {
  public static void main(String[] args) throws Exception {
    System.out.println("first-log-page");
    if (Files.exists(Path.of("fail.flag"))) {
      for (int i = 0; i < 4000; i++) System.out.println("long fixture log " + i + " 数据 😀");
      System.err.println("No cached version is available for offline mode");
      System.exit(1);
    }
    if (Files.exists(Path.of("wait.flag"))) Thread.sleep(20000);
    Files.createDirectories(Path.of("build/libs"));
    Files.copy(Path.of("fixture-mod.jar"), Path.of("build/libs/local.jar"), StandardCopyOption.REPLACE_EXISTING);
  }
}`)
execFileSync(javaTool('javac'), ['--release', '17', '-encoding', 'UTF-8', '-d', root, source], { windowsHide: true })
execFileSync(javaTool('jar'), ['--create', '--file', wrapper, '--main-class', 'org.gradle.launcher.GradleMain', '-C', root, 'org'], { windowsHide: true })

const options = { root, runtime: path.join(mobile, 'dist/runtime'), gradleHome: path.join(root, 'gradle'), token: '5'.repeat(64), port: 20318, javaHome: toolHome }
let backend, mcp
const checks = []
const pass = name => { checks.push(name); console.log('PASS ' + name) }
const rpc = async (action, input, status = 200, token = options.token) => {
  const response = await fetch('http://127.0.0.1:' + options.port + '/rpc', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input })
  })
  const value = await response.json()
  assert.equal(response.status, status, JSON.stringify(value))
  return value
}
async function close() {
  if (!backend) return
  backend.server.closeAllConnections()
  await new Promise(resolve => backend.server.close(resolve))
  backend = undefined
}
async function zip(entries) {
  const archive = new yazl.ZipFile()
  for (const [name, value] of Object.entries(entries)) archive.addBuffer(Buffer.from(value), name)
  archive.end()
  const chunks = []
  for await (const bytes of archive.outputStream) chunks.push(bytes)
  return Buffer.concat(chunks)
}
async function zipRead(file, expected) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true }, (error, archive) => {
    if (error) return reject(error)
    archive.once('error', reject)
    archive.once('end', () => resolve(null))
    archive.on('entry', entry => {
      if (entry.fileName !== expected) { archive.readEntry(); return }
      archive.openReadStream(entry, (reason, stream) => {
        if (reason) { archive.close(); reject(reason); return }
        const chunks = []
        stream.on('data', bytes => chunks.push(bytes))
        stream.once('end', () => { archive.close(); resolve(Buffer.concat(chunks)) })
        stream.once('error', failure => { archive.close(); reject(failure) })
      })
    })
    archive.readEntry()
  }))
}
async function done(job, expectedFailure) {
  for (let i = 0; i < 250; i++) {
    const value = await rpc('job', { operation: 'status', jobId: job.id })
    if (expectedFailure && value.status === 'failed') {
      assert.match(value.error, expectedFailure)
      return
    }
    if (value.status === 'completed') {
      assert.equal(expectedFailure, undefined, 'job unexpectedly succeeded')
      return value.result
    }
    assert.equal(value.status, 'running', value.error)
    await delay(30)
  }
  throw Error('Job timeout')
}
async function waitTask(projectId, taskId) {
  for (let i = 0; i < 200; i++) {
    const value = (await rpc('query', { operation: 'tasks', projectId })).tasks.find(task => task.id === taskId)
    if (value?.status !== 'running' && !backend.workspace.busy) return value
    await delay(50)
  }
  throw Error('Task timeout')
}

try {
  backend = await startMobileServer(options)
  const pack = await rpc('create', { kind: 'modpack', namespace: 'batch_pack', name: '批次测试整合包' })
  const mod = await rpc('create', { kind: 'mod', namespace: 'batch_mod', name: '批次测试模组' })
  const projectId = pack.id
  const { path: packRoot } = await backend.workspace.project(projectId)
  const { path: modRoot } = await backend.workspace.project(mod.id)
  const session = await rpc('session', { projectId, readOnly: true })
  const readToken = JSON.parse(await fs.readFile(session.configFile, 'utf8')).token
  await rpc('project', { operation: 'module_create', projectId, name: '禁止', namespace: 'denied', side: 'both' }, 403, readToken)
  await done(await rpc('project', { operation: 'module_import', projectId, sourceProjectId: mod.id, side: 'client' }))
  const module = 'batch_mod', moduleRoot = path.join(packRoot, 'modules', module)
  await fs.stat(path.join(moduleRoot, 'src/main/resources/fabric.mod.json'))
  await rpc('project', { operation: 'module_create', projectId, name: '冲突', namespace: module, side: 'both' }, 400)
  await fs.copyFile(wrapper, path.join(moduleRoot, 'gradle/wrapper/gradle-wrapper.jar'))
  const properties = await fs.readFile(path.join(moduleRoot, 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')
  const url = /^distributionUrl=(.+)$/m.exec(properties)[1].replaceAll('\\:', ':').trim()
  const distribution = path.posix.basename(url, '.zip')
  const version = /^gradle-(.+)-(?:bin|all)$/.exec(distribution)[1]
  const key = BigInt('0x' + createHash('md5').update(url).digest('hex')).toString(36)
  const cache = path.join(options.gradleHome, 'wrapper/dists', distribution, key)
  const launcher = path.join(cache, 'gradle-' + version, 'lib', `gradle-launcher-${version}.jar`)
  await fs.mkdir(path.dirname(launcher), { recursive: true })
  await fs.copyFile(wrapper, launcher)
  await fs.writeFile(path.join(cache, `${distribution}.zip.ok`), '')
  const jar = await zip({ 'fabric.mod.json': JSON.stringify({
    id: module, version: '1.0.0', environment: 'client', depends: { minecraft: '~1.21.1' }
  }) })
  await fs.writeFile(path.join(moduleRoot, 'fixture-mod.jar'), jar)
  const success = await rpc('task', { operation: 'build', projectId, module, offline: false })
  assert.equal((await waitTask(projectId, success.id)).status, 'completed')
  const { modules } = await rpc('query', { operation: 'modules', projectId }, 200, readToken)
  assert.equal(modules[0].sha256, createHash('sha256').update(jar).digest('hex'))
  await rpc('project', { operation: 'module_side', projectId, namespace: module, side: 'server' })
  await rpc('write', { operation: 'export', projectId }, 400)
  await rpc('project', { operation: 'module_side', projectId, namespace: module, side: 'client' })
  const packArtifact = await rpc('write', { operation: 'export', projectId })
  const exported = (await backend.workspace.artifactFile(packArtifact.id, projectId)).file
  assert.deepEqual(await zipRead(exported, 'client-overrides/mods/modmind-local-batch_mod.jar'), jar)
  assert.equal(await zipRead(exported, 'overrides/mods/modmind-local-batch_mod.jar'), null)
  pass('local module sources copy, publish a verified JAR, enforce side, and export in the correct MRPack directory')

  await fs.writeFile(path.join(moduleRoot, 'fail.flag'), '')
  const failure = await rpc('task', { operation: 'build', projectId, module })
  const failed = await waitTask(projectId, failure.id)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /缺少离线构建依赖/)
  assert.equal('log' in failed, false)
  const readLog = page => rpc('query', { operation: 'task_log', projectId, taskId: failure.id, page })
  assert.match((await readLog(0)).content, /first-log-page/)
  let page = await readLog(0)
  let log = page.content
  while (page.nextPage !== null) { page = await readLog(page.nextPage); log += page.content }
  assert.ok(page.truncated)
  assert.match(log, /No cached version/)
  await rpc('query', { operation: 'task_log', projectId: mod.id, taskId: failure.id }, 400)
  await fs.unlink(path.join(moduleRoot, 'fail.flag'))
  await fs.writeFile(path.join(moduleRoot, 'wait.flag'), '')
  const cancelled = await rpc('task', { operation: 'build', projectId, module, offline: false })
  await rpc('task', { operation: 'cancel', projectId, taskId: cancelled.id })
  assert.equal((await waitTask(projectId, cancelled.id)).status, 'cancelled')
  await fs.unlink(path.join(moduleRoot, 'wait.flag'))
  await close()
  backend = await startMobileServer(options)
  assert.deepEqual(await readLog(page.page), page)
  assert.equal((await rpc('query', { operation: 'modules', projectId })).modules[0].sha256, modules[0].sha256)
  const afterFailure = await rpc('write', { operation: 'export', projectId })
  assert.deepEqual(await zipRead((await backend.workspace.artifactFile(afterFailure.id)).file, 'client-overrides/mods/modmind-local-batch_mod.jar'), jar)
  pass('paged logs retain the start and failure after restart, and failure/cancellation keep the last published module')

  let releaseLock, lockAcquired
  const held = new Promise(resolve => { releaseLock = resolve })
  const entered = new Promise(resolve => { lockAcquired = resolve })
  const mutation = backend.workspace.addModule(projectId, { name: '同步前取消探针', namespace: 'cancel_probe', side: 'both' }, async () => {
    lockAcquired()
    await held
    throw Error('Fixture releases project lock')
  }).catch(error => assert.match(error.message, /Fixture releases project lock/))
  await entered
  try {
    const replacement = await zip({ 'fabric.mod.json': JSON.stringify({ id: module, version: '2.0.0', environment: 'client', depends: { minecraft: '~1.21.1' } }) })
    await fs.writeFile(path.join(moduleRoot, 'fixture-mod.jar'), replacement)
    const cancelling = await rpc('task', { operation: 'build', projectId, module })
    let validating = false
    for (let i = 0; i < 200 && !validating; i++) {
      validating = (await rpc('query', { operation: 'tasks', projectId })).tasks.some(value => value.id === cancelling.id && value.phase === '正在校验模块产物')
      if (!validating) await delay(30)
    }
    assert.ok(validating, 'Wait until Gradle has exited and publication is still pending')
    assert.equal((await rpc('task', { operation: 'cancel', projectId, taskId: cancelling.id })).status, 'cancelled')
    releaseLock()
    await mutation
    assert.equal((await waitTask(projectId, cancelling.id)).status, 'cancelled')
    assert.equal((await rpc('query', { operation: 'modules', projectId })).modules[0].sha256, modules[0].sha256)
    pass('cancelling during post-Gradle validation preserves the previous verified module')
  } finally {
    releaseLock()
    await mutation
  }

  const diagnostic = await rpc('settings', { operation: 'diagnostics', projectId, taskId: failure.id, hours: 1 })
  const diagnosticZip = (await backend.workspace.artifactFile(diagnostic.id)).file
  const diagnosticReport = await zipRead(diagnosticZip, 'diagnostics.json')
  assert.ok(diagnostic.size < 64 * 1024 && diagnosticReport)
  const timeline = JSON.parse(diagnosticReport.toString())
  assert.equal(timeline.taskId, failure.id)
  assert.equal(Date.parse(timeline.to) - Date.parse(timeline.from), 3600000)
  assert.deepEqual(timeline.events.map(event => event.status), ['started', 'failed'])
  assert.equal(timeline.events[1].exitCode, 1)
  assert.ok(timeline.events.every(event => event.taskId === failure.id))
  for (const privateValue of [options.token, root, projectId, 'No cached version', 'workspacePrompt']) {
    assert.ok(!diagnosticReport.includes(privateValue))
  }
  const diagnosticResponse = await fetch('http://127.0.0.1:' + options.port + '/artifact/' + diagnostic.id, {
    headers: { 'x-modmind-token': options.token }
  })
  assert.equal(diagnosticResponse.headers.get('content-type'), 'application/zip')
  assert.equal(createHash('sha256').update(Buffer.from(await diagnosticResponse.arrayBuffer())).digest('hex'), diagnostic.sha256)
  await rpc('settings', { operation: 'diagnostics', projectId: mod.id, taskId: failure.id, hours: 1 }, 400)
  await rpc('settings', { operation: 'diagnostics', hours: 1000000 }, 400)
  await rpc('query', { operation: 'diagnostics', projectId, taskId: failure.id }, 200, readToken)
  await rpc('query', { operation: 'diagnostics', projectId: mod.id }, 403, readToken)
  assert.deepEqual(await fs.readdir(path.join(root, 'diagnostics')), [])
  pass('task-scoped diagnostic ZIP round-trips with a bounded timeline, verified hash, and no raw logs, paths, or credentials')

  const sourceArchive = await done(await rpc('project', { operation: 'archive', projectId }))
  const archivePath = (await backend.workspace.artifactFile(sourceArchive.id)).file
  assert.equal(await zipRead(archivePath, 'modules/batch_mod/fixture-mod.jar') instanceof Buffer, true)
  const transfer = await backend.projectFiles.receive(createReadStream(archivePath), 'portable.zip')
  const copy = (await done(await rpc('project', { operation: 'import_start', ticket: transfer.id }))).project
  assert.equal((await rpc('query', { operation: 'modules', projectId: copy.id })).modules[0].state, 'source')
  pass('source ZIP round trips the owned module association without packaging Gradle caches or build output')

  const desktopPath = path.join(root, 'desktop-linked.zip')
  const desktopModuleSource = 'class PortableSource {}\n'
  await fs.writeFile(desktopPath, await zip({
    'desktop-pack/modmind.project.json': JSON.stringify({ name: '桌面归档', namespace: 'desktop_linked', kind: 'modpack', loader: 'fabric', minecraftVersion: '1.21.1' }),
    'desktop-pack/modmind.pack.json': JSON.stringify({ modules: [
      { namespace: 'portable_module', name: '带源码模块', path: 'C:/projects/portable_module', linked: true, side: 'client' },
      { namespace: 'batch_mod', name: '缺源码模块', path: 'D:/projects/batch_mod', linked: true, side: 'server' }
    ] }),
    'desktop-pack/modules/portable_module/build.gradle': 'plugins { id "java" }\n',
    'desktop-pack/modules/portable_module/src/main/java/PortableSource.java': desktopModuleSource
  }))
  const desktopTransfer = await backend.projectFiles.receive(createReadStream(desktopPath), 'desktop-linked.zip')
  assert.ok(desktopTransfer.warnings.some(value => value.includes('1 个自制模块缺少项目内源码')))
  const { project: migrated } = await done(await rpc('project', { operation: 'import_start', ticket: desktopTransfer.id }))
  const moduleState = () => rpc('query', { operation: 'modules', projectId: migrated.id }).then(value => value.modules)
  assert.deepEqual((await moduleState()).map(({ path, side, state }) => ({ path, side, state })), [
    { path: 'modules/portable_module', side: 'client', state: 'source' }, { path: 'modules/batch_mod', side: 'server', state: 'unavailable' }
  ])
  const portableSource = await rpc('query', { operation: 'read', projectId: migrated.id, path: 'modules/portable_module/src/main/java/PortableSource.java' })
  assert.equal(portableSource.content, desktopModuleSource)
  await done(await rpc('project', { operation: 'module_import', projectId: migrated.id, sourceProjectId: mod.id, side: 'server' }))
  assert.ok((await moduleState()).every(value => !value.linked && value.state === 'source'))
  assert.equal((await moduleState()).find(value => value.namespace === 'batch_mod').side, 'server')
  const migratedRoot = (await backend.workspace.project(migrated.id)).path
  const restoredModule = path.join(migratedRoot, 'modules', module)
  await fs.copyFile(wrapper, path.join(restoredModule, 'gradle/wrapper/gradle-wrapper.jar'))
  const serverJar = await zip({ 'fabric.mod.json': JSON.stringify({ id: module, version: '2.0.0', environment: 'server', depends: { minecraft: '1.21.1' } }) })
  await fs.writeFile(path.join(restoredModule, 'fixture-mod.jar'), serverJar)
  const restored = await rpc('task', { operation: 'build', projectId: migrated.id, module })
  assert.equal((await waitTask(migrated.id, restored.id)).status, 'completed')
  assert.equal((await moduleState()).find(value => value.namespace === module).sha256, createHash('sha256').update(serverJar).digest('hex'))
  const created = await rpc('project', { operation: 'module_create', projectId: migrated.id, name: '新建双端模块', namespace: 'fresh_module', side: 'both' })
  assert.equal(created.path, 'modules/fresh_module')
  assert.ok((await rpc('query', { operation: 'read', projectId: migrated.id, path: `${created.path}/build.gradle` })).exists)
  pass('desktop-linked archive restores portable source and side, locates missing source, and repairs the matching module')

  const textPath = 'reference.txt'
  const saved = await rpc('write', { operation: 'save', projectId, path: textPath, revision: null, content: 'first\r\n选中😀\r\nlast' })
  const reference = { path: textPath, revision: saved.revision, from: 6, to: 10 }
  const preview = await rpc('query', { operation: 'text_reference', projectId, ...reference }, 200, readToken)
  assert.equal(preview.preview, '选中😀')
  assert.equal(preview.firstLine, 2)
  await rpc('query', { operation: 'text_reference', projectId, ...reference, to: 9 }, 400)
  await rpc('write', { operation: 'save', projectId, path: textPath, revision: saved.revision, content: 'updated' })
  const conversation = await rpc('ai', { operation: 'create', projectId, surface: 'workspace' })
  await rpc('ai', { operation: 'send', projectId, conversationId: conversation.id, content: '看看引用', references: [reference] }, 409)
  assert.equal((await rpc('ai', { operation: 'read', projectId, conversationId: conversation.id })).events.length, 0)
  await fs.writeFile(path.join(modRoot, 'invalid.txt'), Buffer.from([255]))
  const invalid = await rpc('query', { operation: 'read', projectId: mod.id, path: 'invalid.txt' })
  await rpc('query', { operation: 'text_reference', projectId: mod.id, path: invalid.path, revision: invalid.revision }, 400)
  pass('reference preview handles CRLF and Unicode, rejects stale revisions and invalid UTF-8 before a model request')

  const dataPack = await rpc('project', { operation: 'data_pack_create', projectId, name: 'local_pack' })
  const entry = await rpc('project', { operation: 'data_pack_entry', projectId, root: dataPack.root, kind: 'recipe-shapeless', namespace: 'batch_pack', entry: 'local_recipe' })
  assert.match(entry.projectPath, /^overrides\/datapacks\/local_pack\/data\/batch_pack\/recipe\//)
  await rpc('project', { operation: 'data_pack_entry', projectId, root: dataPack.root, kind: 'recipe-shapeless', namespace: 'batch_pack', entry: 'local_recipe' }, 400)
  const report = await done(await rpc('project', { operation: 'data_pack_validate', projectId, root: dataPack.root }))
  assert.equal(report.valid, true)
  await rpc('project', { operation: 'data_pack_create', projectId, name: 'local_pack' }, 400)
  const legacyDirectory = entry.path.replace('/recipe/', '/recipes/')
  const misplaced = path.join(packRoot, dataPack.root, legacyDirectory)
  await fs.mkdir(path.dirname(misplaced), { recursive: true })
  await fs.writeFile(misplaced, entry.content)
  const versionReport = await done(await rpc('project', { operation: 'data_pack_validate', projectId, root: dataPack.root }))
  assert.equal(versionReport.valid, false)
  assert.ok(versionReport.errors.some(error => error.startsWith(legacyDirectory) && error.includes('1.21.1')))
  await fs.unlink(misplaced)
  const dataArtifact = await done(await rpc('project', { operation: 'data_pack_export', projectId, root: dataPack.root }))
  const file = (await backend.workspace.artifactFile(dataArtifact.id)).file
  assert.ok(await zipRead(file, 'pack.mcmeta'))
  assert.equal((await zipRead(file, entry.path)).toString(), entry.content)
  pass('the versioned recipe is created in the real project, validated, and exported as a standalone data pack')

  const dataZip = await fs.readFile(file)
  const upload = async (params, body, status = 200) => {
    const response = await fetch('http://127.0.0.1:' + options.port + '/project-asset?' + new URLSearchParams(params), {
      method: 'POST', headers: { 'x-modmind-token': options.token }, body
    })
    const value = await response.json()
    assert.equal(response.status, status, JSON.stringify(value))
    return value
  }
  const stagePack = body => upload({ projectId, dataPack: '1', name: 'from-picker.zip' }, body)
  const consumePack = (ticket, size, status) => upload({ ticket, bytes: String(size) }, undefined, status)
  const incomplete = await stagePack(dataZip)
  await consumePack(incomplete.ticket, dataZip.length - 1, 400)
  await consumePack(incomplete.ticket, dataZip.length, 400)
  const invalidPack = await zip({ 'pack.mcmeta': '{}', [entry.path]: entry.content })
  const bad = await stagePack(invalidPack)
  await consumePack(bad.ticket, invalidPack.length, 400)
  const damaged = Buffer.from(dataZip)
  const centralDirectory = damaged.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  assert.ok(centralDirectory >= 0)
  damaged[centralDirectory + 16] ^= 1
  const corrupted = await stagePack(damaged)
  assert.match((await consumePack(corrupted.ticket, damaged.length, 400)).error.message, /校验失败/)
  assert.equal((await rpc('project', { operation: 'data_packs', projectId })).packs.length, 1)
  const stagedPack = await stagePack(dataZip)
  const imported = await consumePack(stagedPack.ticket, dataZip.length)
  assert.equal(imported.root, 'overrides/datapacks/from-picker')
  assert.deepEqual(imported.validation, { valid: true, checkedFiles: 1, errors: [], warnings: [], truncated: false })
  assert.equal(await fs.readFile(path.join(packRoot, imported.root, entry.path), 'utf8'), entry.content)
  assert.equal((await done(await rpc('project', { operation: 'data_pack_validate', projectId, root: imported.root }))).valid, true)
  assert.deepEqual(await fs.readdir(path.join(root, 'asset-import')), [])
  const unresolvedZip = await zip({
    'pack.mcmeta': (await zipRead(file, 'pack.mcmeta')).toString(),
    [entry.path]: entry.content.replace('minecraft:cobblestone', 'fixture_mod:unknown_block')
  })
  const pendingUnresolved = await stagePack(unresolvedZip)
  const unresolvedPack = await consumePack(pendingUnresolved.ticket, unresolvedZip.length)
  assert.equal(unresolvedPack.validation.valid, true)
  assert.match(unresolvedPack.validation.warnings[0], /fixture_mod:unknown_block/)
  await fs.writeFile(path.join(packRoot, 'portable-data.zip'), dataZip)
  await rpc('project', { operation: 'data_pack_import', projectId, path: 'portable-data.zip' }, 403, readToken)
  await done(await rpc('project', { operation: 'data_pack_import', projectId, path: '../portable-data.zip' }), /此位置/)
  pass('picker stages a bounded ZIP, rejects incomplete or corrupted input, and publishes an editable copy atomically')

  const writeSession = await rpc('session', { projectId, readOnly: false })
  mcp = spawn(process.execPath, [path.join(options.runtime, 'mcp-server.mjs')], {
    env: { ...process.env, MODMIND_BRIDGE_CONFIG: writeSession.configFile }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  })
  let index = 0
  const pending = new Map()
  readline.createInterface({ input: mcp.stdout }).on('line', line => {
    const response = JSON.parse(line)
    pending.get(response.id)?.(response)
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++index
    const timeout = setTimeout(() => reject(Error('MCP timeout')), 8000)
    pending.set(id, result => { clearTimeout(timeout); pending.delete(id); resolve(result) })
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'client-batch', version: '1' } })
  const discovery = await request('tools/list', {})
  assert.match(JSON.stringify(discovery.result.tools.find(tool => tool.name === 'modmind_mobile_project')?.inputSchema), /data_pack_import/)
  const unpack = await request('tools/call', { name: 'modmind_mobile_project', arguments: { operation: 'data_pack_import', path: 'portable-data.zip' } })
  assert.equal(Boolean(unpack.result.isError), false, JSON.stringify(unpack.result))
  const unpacked = await done(JSON.parse(unpack.result.content[0].text))
  assert.equal(await fs.readFile(path.join(packRoot, unpacked.root, entry.path), 'utf8'), entry.content)
  assert.deepEqual(await fs.readFile(path.join(packRoot, 'portable-data.zip')), dataZip)
  const packCall = async (operation, extra = {}) => (await request('tools/call', { name: 'modmind_mobile_project', arguments: { operation, root: unpacked.root, path: entry.path, ...extra } })).result
  const recipe = await packCall('data_pack_read')
  assert.ok(!recipe.isError)
  const original = JSON.parse(recipe.content[0].text)
  const content = JSON.stringify({ ...JSON.parse(original.content), group: 'mcp_fixture' })
  const savedRecipe = await packCall('data_pack_save', { baseline: original.baseline, content })
  assert.ok(!savedRecipe.isError, JSON.stringify(savedRecipe))
  assert.equal(await fs.readFile(path.join(packRoot, unpacked.root, entry.path), 'utf8'), content)
  const stale = await packCall('data_pack_save', { baseline: original.baseline, content: original.content })
  assert.ok(stale.isError)
  const historyCall = async (operation, extra = {}, root = unpacked.root) => (await request('tools/call', {
    name: 'modmind_mobile_project', arguments: { operation, root, ...extra }
  })).result
  const history = await historyCall('data_pack_history')
  assert.ok(!history.isError)
  const [previous] = JSON.parse(history.content[0].text).entries
  assert.equal(previous.path, entry.path)
  assert.equal(previous.baseline, JSON.parse(savedRecipe.content[0].text).baseline)
  assert.ok((await packCall('data_pack_remove', { baseline: original.baseline, confirmed: true })).isError)
  assert.ok((await historyCall('data_pack_restore', { historyId: previous.id, baseline: previous.baseline, confirmed: true }, dataPack.root)).isError)
  assert.ok(!(await packCall('data_pack_remove', { baseline: previous.baseline, confirmed: true })).isError)
  await assert.rejects(fs.access(path.join(packRoot, unpacked.root, entry.path)), { code: 'ENOENT' })
  assert.ok((await historyCall('data_pack_restore', { historyId: previous.id, baseline: previous.baseline, confirmed: true })).isError)
  assert.ok(!(await historyCall('data_pack_restore', { historyId: previous.id, baseline: null, confirmed: true })).isError)
  assert.equal(await fs.readFile(path.join(packRoot, unpacked.root, entry.path), 'utf8'), original.content)
  await rpc('project', { operation: 'data_pack_remove', projectId, root: unpacked.root, path: entry.path, baseline: original.baseline, confirmed: true }, 403, readToken)
  await rpc('project', { operation: 'data_pack_save', projectId, root: unpacked.root, path: entry.path, baseline: original.baseline, content }, 403, readToken)
  for (const [name, args, key] of [
    ['modmind_mobile_query', { operation: 'task_log', taskId: failure.id }, 'content'],
    ['modmind_mobile_query', { operation: 'modules' }, 'modules'],
    ['modmind_mobile_project', { operation: 'data_pack_entries', root: dataPack.root }, 'entries']
  ]) {
    const response = await request('tools/call', { name, arguments: args })
    assert.ok(!response.result.isError && key in JSON.parse(response.result.content[0].text))
  }
  pass('real MCP discovers data pack import, editing, deletion and recovery, and rejects stale revisions, wrong packs and read-only writes')
  const diagnostics = await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'diagnostics', taskId: failure.id } })
  assert.equal(Boolean(diagnostics.result.isError), false)
  assert.deepEqual(JSON.parse(diagnostics.result.content[0].text).events, timeline.events)
  const wrongProject = await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'diagnostics', projectId: mod.id } })
  assert.ok(wrongProject.result.isError)
  pass('actual MCP query reads structured task diagnostics and refuses a different project')
  const buildPreparation = args => request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'build_preparation', module, ...args } })
  assert.match(JSON.stringify(discovery.result.tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /build_preparation/)
  const preparation = (await buildPreparation({})).result
  assert.ok(!preparation.isError, JSON.stringify(preparation))
  assert.equal(JSON.parse(preparation.content[0].text).distribution.ready, true)
  assert.equal((await buildPreparation({ projectId: mod.id })).result.isError, true)
  pass('actual MCP discovers module build preparation, reads cached distribution and enforces project scope')
  const uploaded = 'mcp-fixture.log'
  await fs.writeFile(path.join(packRoot, uploaded), '[INFO] 运行中\n[WARN] token=upload-secret\n[ERROR] 缺少映射 ExampleClass\n')
  assert.match(JSON.stringify(discovery.result.tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /uploaded_log/)
  const queryUploaded = async arguments_ => (await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'uploaded_log', path: uploaded, ...arguments_ } })).result
  const readUploaded = await queryUploaded({ issuesOnly: true })
  assert.equal(Boolean(readUploaded.isError), false)
  const uploadEvidence = JSON.parse(readUploaded.content[0].text)
  assert.deepEqual(uploadEvidence.rows.map(row => [row.line, row.severity]), [[2, 'warning'], [3, 'error']])
  assert.doesNotMatch(JSON.stringify(uploadEvidence), /upload-secret/)
  assert.ok((await queryUploaded({ projectId: mod.id })).isError)
  pass('actual MCP discovers and reads uploaded logs by source line while redacting credentials')
  const uploadedJar = 'mcp-fixture.jar'
  await fs.writeFile(path.join(packRoot, uploadedJar), jar)
  assert.match(JSON.stringify(discovery.result.tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /uploaded_jar/)
  const queryJar = async extra => (await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'uploaded_jar', path: uploadedJar, ...extra } })).result
  const jarResult = await queryJar({})
  assert.equal(Boolean(jarResult.isError), false)
  const jarEvidence = JSON.parse(jarResult.content[0].text)
  assert.equal(jarEvidence.source.sha256, createHash('sha256').update(jar).digest('hex'))
  const descriptorResult = await queryJar({ revision: jarEvidence.source.revision, entry: 'fabric.mod.json' })
  assert.equal(JSON.parse(JSON.parse(descriptorResult.content[0].text).descriptor.text).id, module)
  assert.ok((await queryJar({ projectId: mod.id })).isError)
  pass('actual MCP discovers a JAR attachment, checks its hash and reads its declared metadata by revision')
  const updatedName = 'mcp-version-2.jar'
  const updated = await zip({ 'fabric.mod.json': JSON.stringify({ id: module, version: '2.0.0' }), 'version.txt': 'second version' })
  await fs.writeFile(path.join(packRoot, updatedName), updated)
  assert.match(JSON.stringify(discovery.result.tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /compare_jars/)
  const compareJar = async extra => (await request('tools/call', { name: 'modmind_mobile_query', arguments: {
    operation: 'compare_jars', path: uploadedJar, otherPath: updatedName, ...extra
  } })).result
  const compared = await compareJar({})
  assert.ok(!compared.isError, JSON.stringify(compared))
  const difference = JSON.parse(compared.content[0].text)
  assert.equal(difference.before.sha256, jarEvidence.source.sha256)
  assert.equal(difference.after.sha256, createHash('sha256').update(updated).digest('hex'))
  assert.equal(difference.after.declaredVersion.value, '2.0.0')
  assert.equal(difference.runtimeCompatibility, 'not_evaluated')
  assert.ok(difference.entries.some(entry => entry.path === 'version.txt' && entry.change === 'added'))
  assert.ok((await compareJar({ projectId: mod.id })).isError)
  assert.ok((await compareJar({ otherPath: '../outside.jar' })).isError)
  assert.ok((await compareJar({ otherRevision: '0'.repeat(64) })).isError)
  pass('actual read-only MCP compares two project JAR versions, binds both hashes and rejects stale or out-of-scope sources')
  const catalogCall = async extra => {
    const response = await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'item_catalog', ...extra } })
    assert.ok(!response.result.isError, JSON.stringify(response.result))
    return JSON.parse(response.result.content[0].text)
  }
  const sword = await catalogCall({ query: 'minecraft:iron_sword', kind: 'sword' })
  assert.equal(sword.version, '1.21.1')
  assert.deepEqual(sword.items.map(item => [item.id, item.stackSize, item.maxDurability]), [['iron_sword', 1, 250]])
  assert.equal((await catalogCall({ query: '铁剑', version: '1.20.1' })).items[0].id, 'iron_sword')
  assert.equal((await catalogCall({ query: 'mace', version: '1.20.1' })).total, 0)
  assert.ok((await catalogCall({ query: 'mace' })).items.some(item => item.id === 'mace'))
  const unsupported = await catalogCall({ version: '1.19.4' })
  assert.equal(unsupported.supported, false)
  const firstPage = await catalogCall({})
  const secondPage = await catalogCall({ offset: firstPage.nextOffset })
  assert.equal(firstPage.items.length, 40)
  assert.equal(secondPage.items.length, 40)
  assert.ok(!secondPage.items.some(item => firstPage.items.some(first => first.id === item.id)))
  pass('actual MCP reads bounded offline vanilla catalogs, distinguishes versions, and searches by type, localized name, or ID')
  await fs.writeFile(path.join(results, 'checks.json'), JSON.stringify({ checks, at: new Date().toISOString() }, null, 2))
} finally {
  mcp?.kill()
  await close()
}
