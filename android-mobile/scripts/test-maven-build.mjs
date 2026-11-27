// Real Maven with a fresh application cache and the normal project import, task and artifact APIs.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import yazl from 'yazl'
import { openConnectProxy } from './fixtures/phone-connect-proxy.mjs'

const mobile = path.resolve(import.meta.dirname, '..')
const javaHome = process.env.JAVA_HOME
assert.ok(javaHome, 'Set JAVA_HOME to Java 21')
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'modmind-maven-'))
const testProxy = process.argv.includes('--proxy')
const evidence = path.join(mobile, 'test-results', testProxy ? 'maven-build-proxy-host' : 'maven-build-host')
const data = path.join(root, 'data'), runtime = path.join(root, 'runtime')
const token = randomBytes(32).toString('hex')
const portProbe = net.createServer()
await new Promise((resolve, reject) => { portProbe.once('error', reject); portProbe.listen(0, '127.0.0.1', resolve) })
const port = portProbe.address().port
await new Promise(resolve => portProbe.close(resolve))
const base = `http://127.0.0.1:${port}`
const request = async (endpoint, action, input, status = 200, credential = token) => {
  const response = await fetch(base + endpoint, { method: 'POST', headers: { 'x-modmind-token': credential, 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) })
  const value = await response.json()
  assert.equal(response.status, status, JSON.stringify(value))
  return value
}
const rpc = (action, input, status) => request('/rpc', action, input, status)
const zip = async files => {
  const archive = new yazl.ZipFile()
  for (const [name, data] of Object.entries(files)) archive.addBuffer(Buffer.from(data), name)
  archive.end()
  const chunks = []
  for await (const chunk of archive.outputStream) chunks.push(chunk)
  return Buffer.concat(chunks)
}
const upload = async (name, files) => {
  const response = await fetch(`${base}/import-project?name=${name}`, { method: 'POST', headers: { 'x-modmind-token': token }, body: await zip(files) })
  const value = await response.json()
  assert.equal(response.status, 200, JSON.stringify(value))
  return value
}
const completeJob = async job => {
  for (let i = 0; i < 250; i++) {
    const state = await rpc('job', { operation: 'status', jobId: job.id })
    if (state.status === 'completed') return state.result
    assert.equal(state.status, 'running', JSON.stringify(state))
    await delay(40)
  }
  throw Error('Job timed out')
}
const pom = `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>dev.modmind.fixture</groupId>
  <artifactId>maven-fixture</artifactId>
  <version>1.0.0</version>
  <properties><maven.compiler.release>21</maven.compiler.release><project.build.sourceEncoding>UTF-8</project.build.sourceEncoding></properties>
  <dependencies>
    <dependency><groupId>junit</groupId><artifactId>junit</artifactId><version>4.13.2</version><scope>test</scope></dependency>
  </dependencies>
</project>`
const javaPath = 'src/main/java/Fixture.java'
const java = 'public class Fixture {\n  public static int value() { return 7; }\n}\n'
const testPath = 'src/test/java/FixtureTest.java'
const junit = `import org.junit.Test;
import static org.junit.Assert.assertEquals;
public class FixtureTest {
  @Test public void exercise() throws Exception {
    assertEquals(7, Fixture.value());
  }
}`
let backend, proxy
const results = {}
const closeBackend = async () => {
  if (!backend) return
  await backend.workspace.shutdownBuilds()
  backend.server.closeAllConnections()
  await new Promise(resolve => backend.server.close(resolve))
  backend = undefined
}
try {
  await fs.mkdir(runtime)
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  const serverFile = path.join(root, 'server.mjs')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: serverFile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'] })
  const { startMobileServer } = await import(pathToFileURL(serverFile).href)
  const options = { root: data, runtime, gradleHome: path.join(data, 'gradle'), token, port, javaHome, androidRuntime: true }
  backend = await startMobileServer(options)
  const preview = await upload('maven.zip', { 'Fixture/pom.xml': pom, [`Fixture/${javaPath}`]: java, [`Fixture/${testPath}`]: junit, 'Fixture/target/old.jar': 'stale input' })
  assert.equal(preview.buildSystem, 'maven')
  assert.equal(preview.skipped, 1)
  const { project } = await completeJob(await rpc('project', { operation: 'import_start', ticket: preview.id }))
  const projectId = project.id
  assert.equal(project.buildSystem, 'maven')
  assert.equal(project.minecraftVersion, '未指定')
  const ant = await upload('ant.zip', { 'build.xml': '<project name="ant-fixture"/>' })
  const { project: antProject } = await completeJob(await rpc('project', { operation: 'import_start', ticket: ant.id }))
  assert.equal(antProject.buildSystem, 'ant')
  const antReport = await completeJob(await rpc('project', { operation: 'check', projectId: antProject.id }))
  assert.match(antReport.checks.find(item => item.id === 'target').detail, /ant/i)
  const denied = await rpc('query', { operation: 'build_preparation', projectId: antProject.id }, 400)
  assert.equal(denied.error.code, 'BUILD_TARGET')

  const scopedToken = async readOnly => {
    const session = await backend.dispatch('session', { projectId, readOnly }, { ui: true, readOnly: false, sessionLifetime: new AbortController().signal })
    return JSON.parse(await fs.readFile(session.configFile, 'utf8')).token
  }
  const writer = await scopedToken(false), reader = await scopedToken(true)
  const tool = (credential, name, input, status = 200) => request('/tool', 'feature_tool_call', { tool: `modmind_mobile_${name}`, input }, status, credential)
  const catalog = await request('/tool', 'feature_plugin_availability', {}, 200, writer)
  assert.match(catalog.tools.find(value => value.name === 'modmind_mobile_task').description, /Maven 项目支持单项目 JAR/)
  assert.equal((await tool(reader, 'task', { operation: 'preflight' }, 403)).error.code, 'READ_ONLY')
  assert.equal((await tool(writer, 'task', { operation: 'preflight', projectId: antProject.id }, 403)).error.code, 'PROJECT_SCOPE')
  const preparation = await tool(writer, 'query', { operation: 'build_preparation' })
  assert.equal(preparation.maven.ready, false)
  assert.equal(preparation.maven.bytes, 9_395_475)
  assert.match(preparation.maven.sha512, /^[a-f0-9]{128}$/)
  const read = file => rpc('query', { operation: 'read', projectId, path: file })
  const write = async (file, content) => rpc('write', { operation: 'save', projectId, path: file, content, revision: (await read(file)).revision })
  const log = task => rpc('query', { operation: 'task_log', projectId, taskId: task.id, page: 0 })
  const waitTask = async task => {
    for (let attempt = 0; attempt < 2600; attempt++) {
      if (!backend.workspace.busy) {
        const result = (await rpc('query', { operation: 'tasks', projectId })).tasks.find(value => value.id === task.id)
        return { result, log: await log(task) }
      }
      await delay(100)
    }
    throw Error('Maven task timed out')
  }
  const start = (operation, offline) => rpc('task', { operation, projectId, ...(offline === undefined ? {} : { offline }) })
  await write('pom.xml', '<project>\n</invalid>')
  const malformed = await completeJob(await rpc('project', { operation: 'check', projectId }))
  assert.ok(malformed.checks.some(item => item.id === 'maven-pom' && item.status === 'failed' && item.path === 'pom.xml' && /第 2 行/.test(item.detail)), JSON.stringify(malformed.checks))
  const undeclared = pom.replace(/  <dependencies>[\s\S]*?<\/dependencies>\n/, '  <!-- dependency declaration fixture -->\n')
  await write('pom.xml', undeclared)
  const coordinate = { coordinate: 'junit:junit:4.13.2', scope: 'test' }
  const plan = await tool(reader, 'query', { operation: 'maven_dependency_preview', ...coordinate })
  assert.equal(plan.status, 'add')
  assert.equal(plan.resolution, 'pending_build')
  assert.ok(plan.repositories.some(repository => repository.id === 'central'))
  const apply = (revision, status) => rpc('write', { operation: 'maven_dependency_add', projectId, ...coordinate, revision, confirmed: true }, status)
  const declared = await apply(plan.revision)
  assert.equal(declared.changed, true)
  assert.equal(declared.status, 'declared')
  const written = await read('pom.xml')
  assert.match(written.content, /<!-- dependency declaration fixture -->/)
  assert.match(written.content, /<artifactId>junit<\/artifactId>/)
  assert.equal((await apply(declared.revision)).changed, false)
  assert.match((await apply(plan.revision, 400)).error.message, /重新预览/)
  results.dependency = { coordinate: declared.coordinate, revision: declared.revision, resolvedByTest: false }
  if (testProxy) {
    proxy = await openConnectProxy({ allow: ['repo.maven.apache.org'] })
    const settings = await rpc('settings', { operation: 'read' })
    await rpc('settings', { operation: 'save', revision: settings.revision, patch: { networkProxyUrl: proxy.url } })
  }
  const cold = await waitTask(await start('build', true))
  assert.equal(cold.result.status, 'failed')
  assert.match(cold.result.error, /Maven 分发尚未缓存/)
  assert.equal((await tool(writer, 'query', { operation: 'build_preparation' })).maven.ready, false)
  const online = await waitTask(await start('build', false))
  assert.equal(online.result.status, 'completed', online.result.error + '\n' + online.log.content)
  assert.match(online.log.content, /Maven 3\.9\.16 已通过 SHA-512 校验/)
  assert.match(online.log.content, /BUILD SUCCESS/)
  const artifact = online.result.artifacts[0]
  assert.ok(artifact.name === 'maven-fixture-1.0.0.jar' && artifact.size > 0)
  const downloaded = await fetch(`${base}/artifact/${artifact.id}`, { headers: { 'x-modmind-token': token } })
  assert.equal(downloaded.status, 200)
  const bytes = Buffer.from(await downloaded.arrayBuffer())
  assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256)
  const copied = path.join(root, 'downloaded.jar')
  await fs.writeFile(copied, bytes)
  const jar = path.join(javaHome, 'bin', process.platform === 'win32' ? 'jar.exe' : 'jar')
  assert.match(execFileSync(jar, ['tf', copied], { encoding: 'utf8' }), /^Fixture\.class$/m)
  assert.equal((await tool(writer, 'query', { operation: 'build_preparation' })).maven.ready, true)
  if (proxy) {
    const official = proxy.traffic['repo.maven.apache.org']
    assert.ok(official.bytes >= preparation.maven.bytes, 'The distribution did not travel through the configured tunnel')
    const marker = path.join(data, 'maven/repository/org/sonatype/oss/oss-parent/5/oss-parent-5.pom')
    await assert.rejects(fs.access(marker), { code: 'ENOENT' })
    const count = official.attempts
    const parent = '<parent><groupId>org.sonatype.oss</groupId><artifactId>oss-parent</artifactId><version>5</version><relativePath/></parent>'
    await write('pom.xml', pom.replace('<groupId>dev.modmind.fixture</groupId>', parent + '<groupId>dev.modmind.fixture</groupId>'))
    const routed = await waitTask(await start('build', false))
    assert.equal(routed.result.status, 'completed', routed.result.error + '\n' + routed.log.content)
    assert.ok(official.attempts > count, 'Maven Resolver skipped the app-configured HTTP proxy')
    assert.match(await fs.readFile(marker, 'utf8'), /<artifactId>oss-parent<\/artifactId>/)
    await write('pom.xml', pom)
    results.proxy = { routed, official, resolverTunnels: official.attempts - count }
    console.log('PASS a previously uncached Maven parent POM came through public TLS after the distribution was already installed')
  }
  const files = await rpc('query', { operation: 'files', projectId })
  assert.ok(!files.entries.some(entry => entry.name === 'gradle' || entry.name === 'target'))
  const offline = await waitTask(await start('build', true))
  assert.equal(offline.result.status, 'completed', offline.result.error + '\n' + offline.log.content)
  const test = await waitTask(await start('test', true))
  assert.equal(test.result.evidence?.count, 1, test.result.error + '\n' + test.log.content)
  results.dependency.resolvedByTest = true
  console.log('PASS verified first download, real Maven compile/package, artifact bytes, cached offline package and JUnit')

  await write('pom.xml', pom.replace('<version>4.13.2</version>', ''))
  const invalidModel = await waitTask(await tool(writer, 'task', { operation: 'preflight' }))
  assert.equal(invalidModel.result.status, 'failed', invalidModel.log.content)
  assert.ok(invalidModel.log.locations.some(item => item.path === 'pom.xml' && item.line === 8 && item.editable), JSON.stringify(invalidModel.log))
  await write('pom.xml', pom)
  const repaired = await waitTask(await tool(writer, 'task', { operation: 'preflight' }))
  assert.equal(repaired.result.status, 'completed', repaired.log.content)
  await write(javaPath, java.replace('return 7;', 'return missing;'))
  const badJava = await waitTask(await start('build', true))
  assert.equal(badJava.result.status, 'failed', badJava.log.content)
  assert.ok(badJava.log.locations.some(item => item.path === javaPath && item.line === 2 && item.editable), JSON.stringify(badJava.log))
  assert.deepEqual(badJava.result.artifacts, [])
  await write(javaPath, java)
  await write(testPath, junit.replace('assertEquals(7, Fixture.value());', 'java.nio.file.Files.writeString(java.nio.file.Path.of("target", "cancel.marker"), "started"); Thread.sleep(60000);'))
  const sleeping = await start('test', true)
  const projectPath = (await backend.workspace.project(projectId)).path
  for (let i = 0; i < 300; i++) {
    if (await fs.access(path.join(projectPath, 'target', 'cancel.marker')).then(() => true, () => false)) break
    await delay(100)
    assert.ok(backend.workspace.busy, (await log(sleeping)).content)
  }
  await fs.access(path.join(projectPath, 'target', 'cancel.marker'))
  assert.equal((await rpc('task', { operation: 'cancel', projectId, taskId: sleeping.id })).status, 'cancelled')
  const cancelled = await waitTask(sleeping)
  assert.equal(cancelled.result.status, 'cancelled')
  assert.deepEqual(cancelled.result.artifacts, [])
  console.log('PASS real Maven model and compiler source locations, saved repair, process-tree cancellation')

  await closeBackend()
  backend = await startMobileServer(options)
  assert.deepEqual((await log(badJava.result)).locations, badJava.log.locations)
  const reopened = await log(online.result)
  assert.equal(reopened.artifacts[0].state, 'available')
  assert.equal((await log(cancelled.result)).running, false)
  const cache = (await rpc('settings', { operation: 'storage' })).entries.find(entry => entry.id === 'maven')
  assert.ok(cache.bytes > preparation.maven.bytes)
  const cleared = await rpc('settings', { operation: 'clear_cache', target: 'maven', confirmed: true })
  assert.equal(cleared.bytesRemaining, 0)
  assert.equal((await rpc('query', { operation: 'build_preparation', projectId })).maven.ready, false)
  assert.equal((await log(online.result)).artifacts[0].state, 'available')
  Object.assign(results, { preparation, antReport, malformed: malformed.checks, cold, online, offline, test, invalidModel, repaired, badJava, cancelled, reopened, cache, cleared })
  console.log('PASS persisted diagnostics and artifact across backend restart')
} finally {
  await closeBackend()
  await proxy?.close()
  await fs.rm(root, { recursive: true, force: true })
}
await fs.mkdir(evidence, { recursive: true })
await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify(results, null, 2))
