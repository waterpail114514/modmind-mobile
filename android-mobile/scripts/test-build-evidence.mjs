import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import yazl from 'yazl'

// Isolated service and data. The test JDK runs javac without any network or Gradle cache.
const mobile = path.resolve(import.meta.dirname, '..')
const temp = await fs.realpath(os.tmpdir())
const fixture = await fs.mkdtemp(path.join(temp, 'modmind-build-evidence-'))
const root = path.join(fixture, 'data')
const token = randomBytes(32).toString('hex')
let backend
let proxy
const closeBackend = async () => {
  if (!backend) return
  backend.server.closeAllConnections()
  await new Promise(resolve => backend.server.close(resolve))
  backend = undefined
}
try {
  const javaSettings = process.env.JAVA_HOME ? '' : spawnSync('java', ['-XshowSettings:properties', '-version'], { encoding: 'utf8' }).stderr
  const javaHome = process.env.JAVA_HOME || /^\s*java.home = (.+)$/m.exec(javaSettings ?? '')?.[1]?.trim()
  assert.ok(javaHome, 'Set JAVA_HOME to a JDK with javac and jar')
  const jdk = (name, args) => execFileSync(path.join(javaHome, 'bin', process.platform === 'win32' ? name + '.exe' : name), args, { cwd: fixture })
  const source = path.join(fixture, 'GradleMain.java')
  const wrapper = path.join(fixture, 'wrapper.jar')
  await fs.writeFile(source, `
package org.gradle.launcher;
import java.nio.file.*;
import javax.tools.ToolProvider;

public class GradleMain {
  public static void main(String[] args) throws Exception {
    if (Files.exists(Path.of("network.flag"))) {
      boolean mirror = java.util.Arrays.asList(args).contains("--init-script");
      String host = mirror ? "repo.huaweicloud.com" : "repo.maven.apache.org";
      String url = "http://" + host + "/fixture.pom?privateSignature=build-secret";
      int status = ((java.net.HttpURLConnection) java.net.URI.create(url).toURL().openConnection()).getResponseCode();
      if (status != 200) {
        System.err.println("Could not GET '" + url + "'. Received status code " + status + " from server");
        System.exit(1);
      }
      Files.createDirectories(Path.of("build/libs"));
      Files.copy(Path.of("gradle/wrapper/gradle-wrapper.jar"), Path.of("build/libs/fixture.jar"), StandardCopyOption.REPLACE_EXISTING);
      return;
    }
    System.out.println("> Task :compileJava");
    System.out.print("a".repeat(8170) + "\\uD83C\\uDF31" + "\\n");
    System.out.print("HEAD\\n" + "p".repeat(55000) + "\\n");
    if (Files.exists(Path.of("Broken.java"))) {
      int code = ToolProvider.getSystemJavaCompiler().run(null, null, System.err,
          Path.of("Broken.java").toAbsolutePath().toString());
      for (int i = 0; i < 15; i++) System.err.println("Script 'build.gradle' line: " + (i + 1));
      System.err.println("Script '../sibling.gradle' line: 7");
      System.err.print("q".repeat(17000) + "\\nTAIL\\n");
      System.exit(code);
    }
    Files.createDirectories(Path.of("build/libs"));
    Files.copy(Path.of("gradle/wrapper/gradle-wrapper.jar"), Path.of("build/libs/fixture.jar"), StandardCopyOption.REPLACE_EXISTING);
    System.out.println("BUILD SUCCESSFUL");
  }
}
`)
  jdk('javac', ['-encoding', 'UTF-8', '-d', fixture, source])
  jdk('jar', ['--create', '--file', wrapper, '--main-class', 'org.gradle.launcher.GradleMain', 'org'])
  const bundle = path.join(fixture, 'server.mjs')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" },
    external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], logLevel: 'warning' })
  const { startMobileServer } = await import(pathToFileURL(bundle).href)
  const listener = net.createServer()
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve) })
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  const base = 'http://127.0.0.1:' + port
  const runtime = path.join(fixture, 'runtime')
  await fs.mkdir(runtime)
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  for (const name of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper', name), path.join(runtime, name))
  const options = { root, runtime, gradleHome: path.join(root, 'gradle'), javaHome, token, port }
  const request = async (endpoint, action, input, expected = 200, scopedToken = token) => {
    const response = await fetch(base + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-modmind-token': scopedToken }, body: JSON.stringify({ action, input }) })
    const value = await response.json()
    assert.equal(response.status, expected, JSON.stringify(value))
    return value
  }
  const rpc = (action, input, expected) => request('/rpc', action, input, expected)
  backend = await startMobileServer(options)
  const { id: projectId } = await rpc('create', { name: '构建证据验证', kind: 'mod', namespace: 'evidence_fixture' })
  const { id: otherProject } = await rpc('create', { name: '项目边界验证', kind: 'mod', namespace: 'evidence_other' })
  const { path: projectPath } = await backend.workspace.project(projectId)
  const inspect = async (request = rpc) => {
    const job = await request('project', { operation: 'check', projectId })
    for (let attempts = 0; attempts < 125; attempts++) {
      const value = await request('job', { operation: 'status', jobId: job.id })
      if (value.status === 'completed') return value.result.checks
      assert.equal(value.status, 'running', JSON.stringify(value))
      await delay(40)
    }
    throw Error('Preflight fixture timed out')
  }
  const gradlePath = 'gradle.properties'
  const readGradle = () => rpc('query', { operation: 'read', projectId, path: gradlePath })
  const writeGradle = (revision, content) => rpc('write', { operation: 'save', projectId, path: gradlePath, revision, content })
  const originalGradle = await readGradle()
  await writeGradle(originalGradle.revision, originalGradle.content.replace('minecraft_version=1.21.1', 'minecraft_version=1.21.2')
    .replace(/^loader_version=.*$/m, 'loader_version=') + '\norg.gradle.java.home=C\\:\\DesktopJdk\n')
  const issues = await inspect()
  for (const id of ['gradle-minecraft-version', 'gradle-java-home', 'gradle-dependency:net.fabricmc:fabric-loader']) {
    assert.ok(issues.some(check => check.id === id && ['warning', 'failed'].includes(check.status) && check.path === gradlePath), JSON.stringify(issues))
  }
  await writeGradle((await readGradle()).revision, originalGradle.content)
  const repaired = await inspect()
  assert.ok(!repaired.some(check => ['gradle-minecraft-version', 'gradle-java-home', 'gradle-dependency:net.fabricmc:fabric-loader'].includes(check.id)))
  assert.ok(repaired.some(check => check.id === 'gradle-resolution' && check.status === 'not_run'))
  console.log('PASS Fabric preflight locates editable dependency and Java configuration and rechecks the repair')

  const saveSettings = async patch => rpc('settings', { operation: 'save', patch, revision: (await rpc('settings', { operation: 'read' })).revision })
  const buildTask = (offline, expected, id = projectId) => rpc('task', { operation: 'build', projectId: id, offline }, expected)
  const waitTask = async (task, attempts = 250) => {
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (!backend.workspace.busy) return (await rpc('query', { operation: 'tasks', projectId: task.projectId })).tasks.find(value => value.id === task.id)
      await delay(40)
    }
    await rpc('task', { operation: 'cancel', projectId: task.projectId, taskId: task.id })
    throw Error('Build fixture timed out')
  }
  const wrapperPath = path.join(projectPath, 'gradle/wrapper/gradle-wrapper.jar')
  const proxyHits = []
  let rejectAll = false, stall, distributionResponse, mavenResponse
  proxy = http.createServer((incoming, response) => {
    if (incoming.url === '/gradle-8.99.0-bin.zip') return distributionResponse(incoming, response)
    if (incoming.url.startsWith('/maven/')) return mavenResponse(incoming, response)
    const { hostname } = new URL(incoming.url)
    proxyHits.push(hostname)
    if (stall) return stall()
    response.writeHead(rejectAll ? 407 : hostname === 'repo.huaweicloud.com' ? 503 : 200).end()
  })
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
  const proxyAddress = `127.0.0.1:${proxy.address().port}`
  await saveSettings({ networkProxyUrl: `http://${proxyAddress}`, gradleDownloadSource: 'china' })
  assert.equal((await buildTask(true, 400)).error.code, 'GRADLE_CACHE_MISSING')
  assert.equal(proxyHits.length, 0)
  assert.equal(backend.workspace.busy, false)
  assert.deepEqual((await rpc('query', { operation: 'tasks', projectId })).tasks, [])
  await saveSettings({ networkProxyUrl: `https://${proxyAddress}` })
  assert.equal((await buildTask(false, 400)).error.code, 'GRADLE_PROXY')
  await saveSettings({ networkProxyUrl: `http://${proxyAddress}` })
  await fs.copyFile(wrapper, wrapperPath)
  const networkFlag = path.join(projectPath, 'network.flag')
  await fs.writeFile(networkFlag, '')
  const recovered = await waitTask(await buildTask(false))
  let persistedNetworkSample = recovered
  assert.equal(recovered.status, 'completed', JSON.stringify(recovered))
  assert.deepEqual(proxyHits.splice(0), ['repo.huaweicloud.com', 'repo.maven.apache.org'])
  assert.deepEqual(recovered.networkFailures, [{ code: 'mirror', host: 'repo.huaweicloud.com' }])
  const fallbackLog = await rpc('query', { operation: 'task_log', projectId, taskId: recovered.id })
  assert.match(fallbackLog.content, /仅重试一次/)
  assert.doesNotMatch(fallbackLog.content, /build-secret|privateSignature/)
  rejectAll = true
  const rejectedProxy = await waitTask(await buildTask(false))
  assert.deepEqual(rejectedProxy.networkFailures, [{ code: 'proxy', host: 'repo.huaweicloud.com' }])
  assert.deepEqual(proxyHits.splice(0), ['repo.huaweicloud.com'])
  const pendingRequest = new Promise(resolve => { stall = resolve })
  const cancelled = await buildTask(false)
  await Promise.race([pendingRequest, delay(5000).then(() => { throw Error('Proxy did not receive the cancellation probe') })])
  assert.equal((await rpc('task', { operation: 'cancel', projectId, taskId: cancelled.id })).status, 'cancelled')
  assert.equal((await waitTask(cancelled)).status, 'cancelled')
  assert.deepEqual(proxyHits.splice(0), ['repo.huaweicloud.com'])
  stall = undefined
  await fs.unlink(networkFlag)
  await fs.unlink(path.join(projectPath, 'build/libs/fixture.jar'))
  await fs.copyFile(path.join(runtime, 'gradle-wrapper.jar'), wrapperPath)
  await saveSettings({ networkProxyUrl: '', gradleDownloadSource: 'official' })
  console.log('PASS cold offline rejection, JVM HTTP proxy forwarding and cancellation, bounded repository retry and redacted logs')

  const testDistribution = new yazl.ZipFile()
  for (const directory of ['gradle-8.99.0', 'gradle-8.99.0/lib', 'gradle-8.99.0/bin']) testDistribution.addEmptyDirectory(directory)
  testDistribution.addBuffer(await fs.readFile(wrapper), 'gradle-8.99.0/lib/gradle-launcher-8.99.0.jar')
  testDistribution.addBuffer(Buffer.from('# fixture'), 'gradle-8.99.0/bin/gradle', { mode: 0o100755 })
  testDistribution.end()
  const distributionBytes = Buffer.concat(await Array.fromAsync(testDistribution.outputStream))
  const distributionSha256 = createHash('sha256').update(distributionBytes).digest('hex')
  const coldProject = (await backend.workspace.project(otherProject)).path
  await fs.writeFile(path.join(coldProject, 'gradle/wrapper/gradle-wrapper.properties'),
    `distributionUrl=http://${proxyAddress}/gradle-8.99.0-bin.zip\ndistributionSha256Sum=${distributionSha256}\n`)
  let distributionRequests = 0
  const readPreparation = project => rpc('query', { operation: 'build_preparation', projectId: project })
  assert.deepEqual(await readPreparation(otherProject), { distribution: { version: '8.99.0', variant: 'bin', host: '127.0.0.1', sha256Pinned: true, ready: false }, dependencyDownloadBytes: null })
  const partialRequest = new Promise(resolve => {
    distributionResponse = (_request, response) => {
      distributionRequests++
      response.writeHead(200, { 'Content-Length': distributionBytes.length }).write(distributionBytes.subarray(0, 32))
      resolve()
    }
  })
  assert.equal((await buildTask(true, 400, otherProject)).error.code, 'GRADLE_CACHE_MISSING')
  assert.equal(distributionRequests, 0)
  const partial = await buildTask(false, 200, otherProject)
  await Promise.race([partialRequest, delay(5000).then(() => { throw Error('Gradle Wrapper did not start the isolated download') })])
  await rpc('task', { operation: 'cancel', projectId: otherProject, taskId: partial.id })
  assert.equal((await waitTask(partial)).status, 'cancelled')
  assert.equal((await buildTask(true, 400, otherProject)).error.code, 'GRADLE_CACHE_MISSING')
  assert.equal(distributionRequests, 1)
  distributionResponse = (_request, response) => {
    distributionRequests++
    response.writeHead(200, { 'Content-Length': distributionBytes.length }).end(distributionBytes)
  }
  const prepared = await waitTask(await buildTask(false, 200, otherProject))
  assert.equal(prepared.status, 'completed', (await rpc('query', { operation: 'task_log', projectId: otherProject, taskId: prepared.id })).content)
  assert.equal((await readPreparation(otherProject)).distribution.ready, true)
  assert.equal((await waitTask(await buildTask(true, 200, otherProject))).status, 'completed')
  assert.equal(distributionRequests, 2)
  console.log('PASS real Wrapper partial-download cancellation, SHA-256 checked retry and zero-request cached offline execution')

  const uploadedName = 'fixture-debug.log'
  const logHead = ['[INFO] 准备中 🌱', 'token:', '', 'multiline-test-secret', '-----BEGIN PRIVATE KEY-----', 'pem-test-secret', '-----END PRIVATE KEY-----', 'signed URL https://evidence.invalid/?sig=query-test-secret', 'x'.repeat(5000)]
  const padding = Array.from({ length: 4200 }, () => '[INFO] normal startup output ' + 'x'.repeat(70))
  const errorLine = logHead.length + padding.length + 1
  const uploadedBytes = Buffer.from([...logHead, ...padding, '[ERROR] 映射缺失: ExampleClass', '[WARN] 部分资源未准备'].join('\r\n'))
  const uploadAsset = async (name, bytes, directory = '') => {
    const headers = { 'x-modmind-token': token }
    const begin = await fetch(base + '/project-asset?' + new URLSearchParams({ projectId, name, directory }), { method: 'POST', body: bytes, headers })
    const staged = await begin.json()
    assert.equal(begin.status, 200, JSON.stringify(staged))
    const commit = await fetch(base + '/project-asset?' + new URLSearchParams({ ticket: staged.ticket, bytes: bytes.length }), { method: 'POST', headers })
    assert.equal(commit.status, 200, await commit.text())
  }
  await uploadAsset(uploadedName, uploadedBytes)
  const uploadPage = input => rpc('query', { operation: 'uploaded_log', projectId, path: uploadedName, ...input })
  const firstUpload = await uploadPage()
  assert.equal(firstUpload.source.bytes, uploadedBytes.length)
  assert.equal(firstUpload.rows.length, 32)
  assert.equal(firstUpload.rows[0].text, logHead[0])
  assert.ok(firstUpload.rows.find(row => row.line === 9).omitted)
  assert.doesNotMatch(JSON.stringify(firstUpload), /multiline-test-secret|pem-test-secret|query-test-secret/)
  const foundUpload = await uploadPage({ query: 'exampleclass', issuesOnly: true })
  assert.deepEqual(foundUpload.rows, [{ line: errorLine, severity: 'error', text: '[ERROR] 映射缺失: ExampleClass' }])
  assert.equal((await uploadPage({ startLine: firstUpload.nextLine, revision: firstUpload.source.revision })).rows[0].line, firstUpload.nextLine)
  const crashName = 'crash-sensitive.txt'
  await uploadAsset(crashName, Buffer.from('password=hidden-crash-probe'))
  assert.equal((await rpc('query', { operation: 'read', projectId, path: crashName }, 400)).error.code, 'FILE_TYPE')
  assert.deepEqual((await rpc('project', { operation: 'search', projectId, query: 'hidden-crash-probe', content: true })).matches, [])
  console.log('PASS Android file staging endpoint, bounded log pagination, Unicode line citation and redacted search')

  const zipBytes = async entries => {
    const zip = new yazl.ZipFile()
    for (const [name, value] of entries) zip.addBuffer(Buffer.from(value), name)
    zip.end()
    return Buffer.concat(await Array.fromAsync(zip.outputStream))
  }
  const jarName = 'fixture-research.jar'
  const manifest = JSON.stringify({ id: 'archive_fixture', version: '1.2.3', token: 'descriptor-fixture-secret' }, null, 2)
  const fixtureClass = await fs.readFile(path.join(fixture, 'org/gradle/launcher/GradleMain.class'))
  const jarBytes = await zipBytes([
    ['fabric.mod.json', manifest], ['example/GradleMain.class', fixtureClass],
    ['META-INF/jars/nested.jar', await fs.readFile(wrapper)], ...Array.from({ length: 42 }, (_, index) => [`assets/fixture/item-${index}.txt`, 'resource'])
  ])
  await uploadAsset(jarName, jarBytes)
  const jarPage = (input = {}, expected) => rpc('query', { operation: 'uploaded_jar', projectId, path: jarName, ...input }, expected)
  const firstJar = await jarPage()
  assert.equal(firstJar.source.sha256, createHash('sha256').update(jarBytes).digest('hex'))
  assert.deepEqual(firstJar.summary, { entries: 45, classEntries: 1, nestedJars: 1 })
  assert.deepEqual(firstJar.descriptors, ['fabric.mod.json'])
  assert.equal(firstJar.entries.length, 40)
  assert.equal((await jarPage({ offset: firstJar.nextOffset, revision: firstJar.source.revision })).entries.length, 5)
  assert.deepEqual((await jarPage({ query: 'GradleMain' })).entries.map(entry => entry.path), ['example/GradleMain.class'])
  const declared = await jarPage({ entry: 'fabric.mod.json', revision: firstJar.source.revision })
  assert.equal(declared.descriptor.path, 'fabric.mod.json')
  assert.match(declared.descriptor.text, /archive_fixture/)
  assert.doesNotMatch(declared.descriptor.text, /descriptor-fixture-secret/)
  assert.equal((await jarPage({ entry: 'example/GradleMain.class', revision: firstJar.source.revision }, 400)).error.code, 'VALIDATION')
  const corruptJar = 'invalid-research.jar'
  await uploadAsset(corruptJar, Buffer.from('invalid jar'))
  await jarPage({ path: corruptJar }, 400)
  assert.equal((await rpc('query', { operation: 'asset', projectId, path: corruptJar })).size, 11)
  const largeDescriptor = 'large-descriptor.jar'
  await uploadAsset(largeDescriptor, await zipBytes([['fabric.mod.json', ' '.repeat(16 * 1024 + 1)]]))
  const largeJar = await jarPage({ path: largeDescriptor })
  assert.match((await jarPage({ path: largeDescriptor, entry: 'fabric.mod.json', revision: largeJar.source.revision }, 400)).error.message, /16 KiB/)
  console.log('PASS staged JAR provenance and paged entries, bounded descriptor and invalid JAR retention')

  const jarVersion = 'fixture-version-2.jar', otherPath = 'versions/' + jarVersion
  const updatedJar = await zipBytes([
    ['META-INF/MANIFEST.MF', 'Manifest-Version: 1.0\r\nImplementation-Version: 2.0.\r\n 0\r\n\r\nName: extra.txt\r\nImplementation-Version: 99\r\n'],
    ['example/GradleMain.class', fixtureClass], ['extra.txt', 'added'],
    ...Array.from({ length: 42 }, (_, index) => [`assets/fixture/item-${index}.txt`, index ? 'RESOURCE' : 'resource'])
  ])
  await rpc('project', { operation: 'mkdir', projectId, path: 'versions' })
  await uploadAsset(jarVersion, updatedJar, 'versions')
  const compareArgs = { operation: 'compare_jars', path: jarName, otherPath }
  const compareJars = (input = {}, expected) => rpc('query', { projectId, ...compareArgs, ...input }, expected)
  const comparison = await compareJars()
  assert.equal(comparison.before.sha256, firstJar.source.sha256)
  assert.equal(comparison.after.sha256, createHash('sha256').update(updatedJar).digest('hex'))
  assert.deepEqual(comparison.before.declaredVersion, { value: '1.2.3', descriptor: 'fabric.mod.json' })
  assert.deepEqual(comparison.after.declaredVersion, { value: '2.0.0', descriptor: 'META-INF/MANIFEST.MF' })
  assert.equal(comparison.runtimeCompatibility, 'not_evaluated')
  assert.deepEqual(comparison.summary, {
    added: 2, removed: 2, changed: 41, unchanged: 2,
    affectedBytesBefore: 41 * 8 + Buffer.byteLength(manifest) + (await fs.stat(wrapper)).size,
    affectedBytesAfter: 41 * 8 + 5 + Buffer.byteLength('Manifest-Version: 1.0\r\nImplementation-Version: 2.0.\r\n 0\r\n\r\nName: extra.txt\r\nImplementation-Version: 99\r\n')
  })
  assert.equal(comparison.entries.length, 40)
  const equalLength = comparison.entries.find(entry => entry.path.endsWith('/item-1.txt'))
  assert.equal(equalLength.change, 'changed')
  assert.equal(equalLength.before.size, equalLength.after.size)
  assert.notEqual(equalLength.before.crc32, equalLength.after.crc32)
  const comparisonPage = { offset: comparison.nextOffset, revision: comparison.before.revision, otherRevision: comparison.after.revision }
  const secondComparison = await compareJars(comparisonPage)
  assert.equal(secondComparison.entries.length, 5)
  assert.equal(secondComparison.nextOffset, null)
  assert.equal(new Set([...comparison.entries, ...secondComparison.entries].map(entry => entry.path)).size, 45)
  assert.equal((await compareJars({ offset: 40 }, 409)).error.code, 'CONFLICT')
  assert.equal((await compareJars({ otherPath: jarName }, 400)).error.code, 'FAILED')
  assert.equal((await compareJars({ otherPath: '../outside.jar' }, 400)).error.code, 'FAILED')
  assert.equal((await compareJars({ otherPath: corruptJar }, 400)).error.code, 'FAILED')
  assert.equal((await rpc('query', { operation: 'asset', projectId, path: corruptJar })).size, 11)
  const longPathsJar = 'long-paths.jar'
  await uploadAsset(longPathsJar, await zipBytes(Array.from({ length: 45 }, (_, index) =>
    ['A/' + '长'.repeat(180) + '/' + '路'.repeat(170) + index + '.txt', 'fixture'])))
  const longPaths = await compareJars({ otherPath: longPathsJar })
  assert.ok(longPaths.entries.length > 0 && longPaths.entries.length < 40)
  assert.equal(longPaths.nextOffset, longPaths.entries.length)
  assert.ok(Buffer.byteLength(JSON.stringify(longPaths.entries)) <= 16 * 1024)
  console.log('PASS JAR comparison classifies entry changes, binds both sources and byte counts, and retains invalid input')

  const realGradle = process.argv.includes('--gradle')
  const realCachedBuild = process.argv.includes('--network-gradle')
  if (realGradle || realCachedBuild) {
    const noCache = await rpc('task', { operation: 'preflight', projectId }, 400)
    assert.equal(noCache.error.code, 'GRADLE_CACHE_MISSING')
    const wrapperProperties = await fs.readFile(path.join(projectPath, 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')
    const url = /^distributionUrl=(.+)$/m.exec(wrapperProperties)[1].replaceAll('\\:', ':').trim()
    const distribution = path.posix.basename(url, '.zip')
    const key = BigInt('0x' + createHash('md5').update(url).digest('hex')).toString(36)
    const cached = path.join('wrapper', 'dists', distribution, key)
    const hostCache = process.env.MODMIND_GRADLE_TEST_HOME ?? path.join(os.homedir(), '.gradle')
    await fs.cp(path.join(hostCache, cached), path.join(options.gradleHome, cached), { recursive: true })
  }

  if (realCachedBuild) {
    const buildFile = path.join(projectPath, 'build.gradle')
    const settingsFile = path.join(projectPath, 'settings.gradle')
    const [originalBuild, originalSettings] = await Promise.all([fs.readFile(buildFile), fs.readFile(settingsFile)])
    await fs.writeFile(settingsFile, `
pluginManagement {
    repositories { gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositories { mavenCentral() }
}
assert pluginManagement.repositories.collect { it.url.toString() } == ['https://maven.aliyun.com/repository/gradle-plugin/']
assert dependencyResolutionManagement.repositories.collect { it.url.toString() } == ['https://repo.huaweicloud.com/repository/maven/']
rootProject.name = 'offline-fixture'
`)
    await fs.writeFile(buildFile, `
plugins { id 'java' }
sourceSets.main.java.setSrcDirs(['network-test-src'])
repositories {
    mavenCentral()
    maven { url 'https://example.invalid/custom' }
    maven {
        name 'protectedCentral'
        url 'https://repo.maven.apache.org/maven2'
        credentials { username = 'test'; password = 'test' }
    }
}
assert gradle.startParameter.offline
assert repositories.collect { it.url.toString() } == [
    'https://repo.huaweicloud.com/repository/maven/', 'https://example.invalid/custom', 'https://repo.maven.apache.org/maven2'
]
`)
    const testSource = path.join(projectPath, 'network-test-src')
    await fs.mkdir(testSource)
    await fs.writeFile(path.join(testSource, 'OfflineFixture.java'), 'public class OfflineFixture {}\n')
    await saveSettings({ gradleDownloadSource: 'china', networkProxyUrl: `http://${proxyAddress}` })
    const builtOffline = await waitTask(await buildTask(true), 4500)
    const actualLog = await rpc('query', { operation: 'task_log', projectId, taskId: builtOffline.id })
    assert.equal(builtOffline.status, 'completed', actualLog.content)
    assert.deepEqual(proxyHits, [])
    assert.equal(builtOffline.artifacts.length, 1)
    await fs.unlink(path.join(projectPath, 'build/libs/offline-fixture.jar'))
    await saveSettings({ gradleDownloadSource: 'official', networkProxyUrl: '' })
    console.log('PASS real cached offline Gradle build, canonical mirrors and unchanged custom and credentialed repositories')

    const mavenHits = []
    const artifact = await fs.readFile(wrapper)
    const coordinates = 'fixture:resume:1.0'
    await fs.writeFile(settingsFile, 'rootProject.name = "network-recovery"\n')
    await fs.writeFile(buildFile, `plugins { id 'java' }
sourceSets.main.java.setSrcDirs(['network-test-src'])
repositories { maven { url = uri('http://${proxyAddress}/maven'); allowInsecureProtocol = true } }
dependencies { implementation '${coordinates}' }
`)
    await fs.writeFile(path.join(testSource, 'OfflineFixture.java'), 'import org.gradle.launcher.GradleMain; public class OfflineFixture { GradleMain value; }\n')
    const pom = Buffer.from('<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion><groupId>fixture</groupId><artifactId>resume</artifactId><version>1.0</version></project>')
    let breakTransfer = true, requestStarted
    const artifactRequest = new Promise(resolve => { requestStarted = resolve })
    mavenResponse = (incoming, response) => {
      mavenHits.push({ method: incoming.method, path: incoming.url })
      const body = incoming.url.endsWith('.pom') ? pom : incoming.url.endsWith('.jar') ? artifact : null
      if (!body) { response.writeHead(404).end(); return }
      response.writeHead(200, { 'Content-Length': body.length })
      if (incoming.method === 'HEAD') { response.end(); return }
      if (incoming.url.endsWith('.jar') && breakTransfer) { response.write(body.subarray(0, 32)); requestStarted(); return }
      response.end(body)
    }
    const cold = await waitTask(await buildTask(true), 4500)
    assert.equal(cold.status, 'failed')
    assert.deepEqual(cold.networkFailures, [{ code: 'cache-missing' }])
    // The extra real Gradle runs may evict the earliest task from the 16-entry history.
    persistedNetworkSample = cold
    assert.deepEqual(mavenHits, [])
    const interrupted = await buildTask(false)
    await Promise.race([artifactRequest, delay(60_000, null, { ref: false }).then(() => { throw Error('Real Gradle did not start Maven JAR download') })])
    await rpc('task', { operation: 'cancel', projectId, taskId: interrupted.id })
    assert.equal((await waitTask(interrupted)).offline, false)
    for (let attempt = 0; backend.workspace.busy && attempt < 150; attempt++) await delay(40)
    assert.equal(backend.workspace.busy, false)
    const hitsBefore = mavenHits.length
    const incomplete = await waitTask(await buildTask(true), 4500)
    assert.equal(incomplete.status, 'failed')
    assert.equal(mavenHits.length, hitsBefore)
    breakTransfer = false
    const repaired = await waitTask(await buildTask(false), 4500)
    const repairedLog = await rpc('query', { operation: 'task_log', projectId, taskId: repaired.id })
    assert.equal(repaired.status, 'completed', repairedLog.content)
    assert.ok(mavenHits.slice(hitsBefore).some(hit => hit.path.endsWith('.jar') && hit.method === 'GET'))
    const cachedArtifact = path.join(options.gradleHome, 'caches/modules-2/files-2.1/fixture/resume/1.0', createHash('sha1').update(artifact).digest('hex'), 'resume-1.0.jar')
    assert.equal(createHash('sha256').update(await fs.readFile(cachedArtifact)).digest('hex'), createHash('sha256').update(artifact).digest('hex'))
    const total = mavenHits.length
    await fs.unlink(path.join(projectPath, 'build/libs/network-recovery.jar'))
    const readyOffline = await waitTask(await buildTask(true), 4500)
    assert.equal(readyOffline.status, 'completed')
    assert.equal(mavenHits.length, total)
    await fs.unlink(path.join(projectPath, 'build/libs/network-recovery.jar'))
    const recoveryOutput = path.join(mobile, 'test-results', 'build-network-recovery-host')
    await fs.mkdir(recoveryOutput, { recursive: true })
    await fs.writeFile(path.join(recoveryOutput, 'result.json'), JSON.stringify({ coordinates, preparation: await readPreparation(projectId), cold, interrupted: (await rpc('query', { operation: 'tasks', projectId })).tasks.find(task => task.id === interrupted.id), incomplete, repaired, readyOffline, mavenHits, verifiedArtifactSha256: createHash('sha256').update(artifact).digest('hex') }, null, 2))
    await Promise.all([fs.writeFile(buildFile, originalBuild), fs.writeFile(settingsFile, originalSettings)])
    console.log('PASS real Gradle Maven dependency cold offline rejection, partial transfer cancellation, validated online completion and cached offline rebuild')
  }

  if (realGradle) {

    const scriptPath = 'build.gradle'
    const readScript = () => rpc('query', { operation: 'read', projectId, path: scriptPath })
    const writeScript = (revision, content) => rpc('write', { operation: 'save', projectId, path: scriptPath, revision, content })
    const initial = await readScript()
    const dependency = 'plugins { id "java" }\nrepositories { maven { url = uri("repository") } }\ndependencies {\n  implementation "evidence:parent:1.0"\n  // implementation "evidence:absent:1.0"\n  implementation "evidence:absent:1.0"\n  runtimeOnly "evidence:launch-only:1.0"\n  testRuntimeOnly "evidence:unused-test:1.0"\n}\n'
    const publish = async (name, transitive = '') => {
      const directory = path.join(projectPath, 'repository/evidence', name, '1.0')
      await fs.mkdir(directory, { recursive: true })
      await fs.copyFile(wrapper, path.join(directory, name + '-1.0.jar'))
      const dependencies = transitive ? '<dependencies><dependency><groupId>evidence</groupId><artifactId>' + transitive
        + '</artifactId><version>1.0</version></dependency></dependencies>' : ''
      await fs.writeFile(path.join(directory, name + '-1.0.pom'), '<project><modelVersion>4.0.0</modelVersion><groupId>evidence</groupId><artifactId>'
        + name + '</artifactId><version>1.0</version>' + dependencies + '</project>')
    }
    await publish('parent', 'transitively-absent')
    await publish('available')
    await writeScript(initial.revision, dependency)
    const grant = async readOnly => {
      const scope = await backend.dispatch('session', { projectId, readOnly }, { ui: true, readOnly: false, sessionLifetime: new AbortController().signal })
      return JSON.parse(await fs.readFile(scope.configFile, 'utf8')).token
    }
    const readonlyToken = await grant(true), writeToken = await grant(false)
    const tool = (auth, input, expected = 200) => request('/tool', 'feature_tool_call', { tool: 'modmind_mobile_task', input }, expected, auth)
    assert.equal((await tool(readonlyToken, { operation: 'preflight' }, 403)).error.code, 'READ_ONLY')
    assert.equal((await tool(writeToken, { operation: 'preflight', projectId: otherProject }, 403)).error.code, 'PROJECT_SCOPE')
    const discovery = await request('/tool', 'feature_plugin_availability', {}, 200, writeToken)
    assert.ok(discovery.tools.find(tool => tool.name === 'modmind_mobile_task').inputSchema.properties.operation.enum.includes('preflight'))
    const checkDependencies = async () => {
      const task = await tool(writeToken, { operation: 'preflight' })
      assert.equal(task.kind, 'dependency-preflight')
      for (let attempts = 0; attempts < 1900; attempts++) {
        if (!backend.workspace.busy) return (await rpc('query', { operation: 'tasks', projectId })).tasks.find(value => value.id === task.id)
        await delay(100)
      }
      await rpc('task', { operation: 'cancel', projectId, taskId: task.id })
      for (let attempts = 0; backend.workspace.busy && attempts < 100; attempts++) await delay(100)
      throw Error('Real Gradle preflight timed out')
    }
    const rejected = await checkDependencies()
    const failure = await rpc('query', { operation: 'task_log', projectId, taskId: rejected.id })
    assert.equal(rejected.status, 'failed', failure.content)
    assert.match(rejected.error, /^无法解析 evidence:absent:1\.0、evidence:transitively-absent:1\.0/, failure.content)
    assert.match(failure.content, /MODMIND_UNRESOLVED_COORDINATE=direct=evidence:absent:1\.0/)
    assert.match(failure.content, /MODMIND_UNRESOLVED_COORDINATE=graph=evidence:transitively-absent:1\.0/)
    assert.deepEqual(failure.locations.filter(value => value.path === 'build.gradle').map(value => [value.line, value.editable]), [[6, true]])
    await writeScript((await readScript()).revision, dependency.replace('  implementation "evidence:absent:1.0"', '  implementation "evidence:available:1.0"'))
    const stillRejected = await checkDependencies()
    const stillFailingLog = await rpc('query', { operation: 'task_log', projectId, taskId: stillRejected.id })
    assert.equal(stillRejected.status, 'failed', stillFailingLog.content)
    assert.match(stillRejected.error, /^无法解析 evidence:transitively-absent:1\.0/)
    assert.ok(!stillFailingLog.locations.some(value => value.editable))
    await publish('transitively-absent')
    const checked = await checkDependencies()
    const checkedLog = await rpc('query', { operation: 'task_log', projectId, taskId: checked.id })
    assert.equal(checked.status, 'completed', checkedLog.content)
    assert.equal(checked.evidence.dependencyConfigurations, 2)
    assert.deepEqual(checked.artifacts, [])
    await writeScript((await readScript()).revision, initial.content)
    const evidence = path.join(mobile, 'test-results/build-preflight-host', String(Date.now()))
    await fs.mkdir(evidence, { recursive: true })
    await fs.writeFile(path.join(evidence, 'result.json'), JSON.stringify({
      fixture: 'Gradle 9.5.1 Java project and a local Maven repository, with an isolated cache',
      projectId, rejected: { task: rejected, log: failure },
      afterDirectRepair: { task: stillRejected, log: stillFailingLog },
      afterAllRepairs: { task: checked, log: checkedLog }
    }, null, 2))
    console.log('Evidence: ' + evidence)
    console.log('PASS real cached Gradle via scoped MCP prioritizes a direct missing declaration, fails for the remaining transitive dependency, then rechecks the repaired project')
  }
  const brokenFile = path.join(projectPath, 'Broken.java')
  await fs.copyFile(wrapper, path.join(projectPath, 'gradle/wrapper/gradle-wrapper.jar'))
  await fs.writeFile(brokenFile, 'class Broken {\n  int missing = ;\n}\n')
  const run = async onStarted => {
    const task = await rpc('task', { operation: 'build', projectId, offline: false })
    await onStarted?.()
    for (let attempts = 0; attempts < 250; attempts++) {
      if (!backend.workspace.busy) return (await rpc('query', { operation: 'tasks', projectId })).tasks.find(value => value.id === task.id)
      await delay(40)
    }
    throw Error('Build fixture timed out')
  }
  const failed = await run()
  assert.equal(failed.status, 'failed', JSON.stringify(failed))
  const log = (taskId, page = 0) => rpc('query', { operation: 'task_log', projectId, taskId, page })
  const failedPage = await log(failed.id)
  assert.equal(failedPage.availability, 'saved')
  assert.equal(failedPage.truncated, true)
  assert.equal(failedPage.locationsTruncated, true)
  assert.equal(failedPage.locations.length, 12)
  assert.ok(failedPage.locations.some(location => location.path === 'Broken.java' && location.line === 2 && location.editable && location.message), JSON.stringify(failedPage.locations))
  assert.ok(failedPage.locations.every(location => !location.path.startsWith('..') && !path.isAbsolute(location.path)))
  let cursor = failedPage, raw = ''
  for (;;) {
    assert.ok(cursor.content.length <= 8193)
    assert.ok(cursor.content.isWellFormed())
    raw += cursor.content
    if (cursor.nextPage === null) break
    cursor = await log(failed.id, cursor.nextPage)
  }
  assert.match(raw, /HEAD/)
  assert.match(raw, /TAIL/)
  assert.match(raw, /中间日志已达到保留上限/)
  assert.doesNotMatch(raw, /Broken\.java/)

  if (process.argv.includes('--ui')) {
    const { build: buildWeb } = await import('vite')
    const react = (await import('@vitejs/plugin-react')).default
    const { chromium } = await import('playwright')
    const webRoot = path.join(fixture, 'web')
    await buildWeb({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'error', build: { outDir: webRoot } })
    const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png' }
    const web = http.createServer(async (request, response) => {
      const relative = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
      const file = path.resolve(webRoot, relative)
      if (!file.startsWith(webRoot + path.sep)) { response.writeHead(404).end(); return }
      try {
        const content = await fs.readFile(file)
        response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }).end(content)
      } catch { response.writeHead(404).end() }
    })
    await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
    let browser
    try {
      browser = await chromium.launch()
      const errors = []
      const openProject = async (id, action = '构建记录') => {
        const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
        page.on('pageerror', error => errors.push(error.message))
        await page.exposeFunction('__androidFixture', (method, input) => method === 'rpc' ? rpc(input.action, input.input) : { connected: true, bundled: true })
        await page.addInitScript(project => {
          localStorage.setItem('modmind.mobile.project', project)
          window.ModMindNative = { invoke(id, method, input) {
            void window.__androidFixture(method, JSON.parse(input)).then(
              value => window.__modmindReply(id, { ok: true, value }),
              error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
            )
          } }
        }, id)
        await page.goto('http://127.0.0.1:' + web.address().port)
        if (action) {
          await page.getByRole('button', { name: '添加项目内容', exact: true }).tap()
          await page.getByRole('button', { name: action, exact: true }).tap()
        }
        return page
      }
      const page = await openProject(projectId)
      const button = name => page.getByRole('button', { name, exact: true })
      const coldUi = await rpc('create', { name: '初次构建准备验证', kind: 'mod', namespace: 'cold_build_ui' })
      const coldUiRoot = (await backend.workspace.project(coldUi.id)).path
      await fs.writeFile(path.join(coldUiRoot, 'gradle/wrapper/gradle-wrapper.properties'), `distributionUrl=http://${proxyAddress}/gradle-8.99.1-bin.zip\n`)
      const coldPage = await openProject(coldUi.id)
      await coldPage.getByRole('button', { name: '构建模组', exact: true }).tap()
      const confirmation = coldPage.getByRole('alertdialog', { name: '准备构建环境？' })
      await confirmation.getByText(/需要从 127\.0\.0\.1 下载 Gradle 8\.99\.1/).waitFor()
      assert.equal(await coldPage.evaluate(() => document.documentElement.scrollWidth), 320)
      const recoveryUi = path.join(mobile, 'test-results', 'build-network-recovery-host')
      await fs.mkdir(recoveryUi, { recursive: true })
      await coldPage.screenshot({ path: path.join(recoveryUi, 'prepare-320.png') })
      await confirmation.getByRole('button', { name: '取消', exact: true }).tap()
      assert.deepEqual((await rpc('query', { operation: 'tasks', projectId: coldUi.id })).tasks, [])
      await coldPage.close()
      await fs.copyFile(wrapper, path.join(coldUiRoot, 'gradle/wrapper/gradle-wrapper.jar'))
      await fs.writeFile(path.join(coldUiRoot, 'network.flag'), '')
      const beforeNetwork = await rpc('settings', { operation: 'read' })
      await saveSettings({ networkProxyUrl: `http://${proxyAddress}`, gradleDownloadSource: 'official' })
      rejectAll = true
      const networkFailure = await waitTask(await buildTask(false, 200, coldUi.id))
      rejectAll = false
      await saveSettings({ networkProxyUrl: beforeNetwork.networkProxyUrl, gradleDownloadSource: beforeNetwork.gradleDownloadSource })
      assert.equal(networkFailure.networkFailures[0].code, 'proxy')
      const retryPage = await openProject(coldUi.id)
      await retryPage.getByRole('button', { name: '联网重试构建', exact: true }).tap()
      const retryConfirmation = retryPage.getByRole('alertdialog', { name: '联网重试构建任务？' })
      await retryConfirmation.getByText(/Gradle 8\.99\.1/).waitFor()
      await retryPage.screenshot({ path: path.join(recoveryUi, 'retry-320.png') })
      await retryConfirmation.getByRole('button', { name: '取消', exact: true }).tap()
      assert.equal((await rpc('query', { operation: 'tasks', projectId: coldUi.id })).tasks.length, 1)
      assert.equal(await retryPage.getByLabel('离线构建').isChecked(), beforeNetwork.offlineBuild)
      await retryPage.close()
      if (!realGradle && !realCachedBuild) {
        await button('检查构建依赖').tap()
        await page.getByText(/此工程固定的 Gradle 分发尚未缓存/).waitFor()
      }
      await page.locator('.task').filter({ hasText: '构建未完成，请查看日志并修改后重试' }).getByText('查看日志', { exact: true }).tap()
      const location = button('Broken.java:2')
      await location.waitFor()
      assert.ok(await location.evaluate(node => node.getBoundingClientRect().height >= 44))
      await button('下一页').tap()
      await page.getByText('第 2 页', { exact: true }).waitFor()
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
      await location.tap()
      await page.locator('.cm-activeLine').filter({ hasText: 'int missing = ;' }).waitFor()
      const pack = await rpc('create', { name: '补入模块界面验证', kind: 'modpack', namespace: 'module_ui_pack' })
      const packRoot = (await backend.workspace.project(pack.id)).path
      const manifestPath = path.join(packRoot, 'modmind.pack.json')
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'))
      const missingModule = { name: '缺失源码', namespace: 'evidence_fixture', path: 'modules/evidence_fixture', side: 'server', createdAt: new Date().toISOString() }
      await fs.writeFile(manifestPath, JSON.stringify({ ...manifest, modules: [missingModule] }))
      const packPage = await openProject(pack.id, '导出整合包')
      await packPage.getByRole('button', { name: '补入源码', exact: true }).tap()
      const sourcePicker = packPage.getByLabel('本机模组项目', { exact: true })
      await sourcePicker.locator(`option[value="${projectId}"]`).waitFor({ state: 'attached' })
      assert.equal(await sourcePicker.locator('option').count(), 2)
      assert.equal(await packPage.getByLabel('运行侧别', { exact: true }).inputValue(), 'server')
      await sourcePicker.selectOption(projectId)
      await packPage.getByRole('button', { name: '复制源码', exact: true }).tap()
      await packPage.getByRole('button', { name: '源码', exact: true }).waitFor()
      const repairedModule = (await rpc('query', { operation: 'modules', projectId: pack.id })).modules[0]
      assert.equal(repairedModule.state, 'source')
      assert.equal(repairedModule.side, 'server')
      assert.equal(await packPage.evaluate(() => document.documentElement.scrollWidth), 320)
      const settingsPage = await openProject(projectId, null)
      await settingsPage.getByRole('button', { name: '切换项目', exact: true }).tap()
      await settingsPage.getByRole('button', { name: '设置', exact: true }).tap()
      await settingsPage.getByRole('button', { name: '开发与构建', exact: true }).tap()
      await settingsPage.getByLabel('Gradle 依赖仓库', { exact: true }).selectOption('china')
      await settingsPage.getByRole('status').filter({ hasText: '已保存' }).waitFor()
      assert.equal((await rpc('settings', { operation: 'read' })).gradleDownloadSource, 'china')
      assert.equal(await settingsPage.evaluate(() => document.documentElement.scrollWidth), 320)
      await saveSettings({ gradleDownloadSource: 'official' })
      const uploadedPage = await openProject(projectId, '项目文件')
      await uploadedPage.getByRole('button', { name: /fixture-debug\.log/ }).tap()
      await uploadedPage.getByText(/准备中/).waitFor()
      await uploadedPage.getByRole('button', { name: '下一段', exact: true }).tap()
      await uploadedPage.getByText('33–64 行', { exact: true }).waitFor()
      await uploadedPage.getByLabel('搜索日志').fill('ExampleClass')
      await uploadedPage.getByRole('button', { name: '查找日志', exact: true }).tap()
      await uploadedPage.getByText(`${errorLine}  [ERROR] 映射缺失: ExampleClass`, { exact: true }).waitFor()
      assert.equal(await uploadedPage.evaluate(() => document.documentElement.scrollWidth), 320)
      await uploadedPage.getByRole('button', { name: '返回文件列表', exact: true }).tap()
      await uploadedPage.getByRole('button', { name: /fixture-debug\.log/ }).waitFor()
      await uploadedPage.getByRole('button', { name: /fixture-research\.jar/ }).tap()
      const jarPreview = uploadedPage.getByRole('region', { name: 'JAR 预览' })
      await jarPreview.getByText(/45 个条目/).waitFor()
      await jarPreview.getByRole('button', { name: '下一页', exact: true }).tap()
      await jarPreview.getByText(/item-41\.txt/).waitFor()
      await jarPreview.getByLabel('声明文件').selectOption('fabric.mod.json')
      await jarPreview.getByText(/archive_fixture/).waitFor()
      assert.doesNotMatch(await jarPreview.innerText(), /descriptor-fixture-secret/)
      await jarPreview.getByLabel('搜索 JAR 条目').fill('GradleMain')
      await jarPreview.getByRole('button', { name: '查找 JAR 条目', exact: true }).tap()
      await jarPreview.getByText('example/GradleMain.class', { exact: true }).waitFor()
      await jarPreview.getByRole('button', { name: '比较版本', exact: true }).tap()
      await uploadedPage.getByText('选择另一个 JAR', { exact: true }).waitFor()
      assert.equal(await uploadedPage.getByRole('button', { name: /fixture-debug\.log/ }).count(), 0)
      await uploadedPage.getByRole('button', { name: 'versions', exact: true }).tap()
      await uploadedPage.getByRole('button', { name: /fixture-version-2\.jar/ }).tap()
      const comparisonView = uploadedPage.getByRole('region', { name: 'JAR 版本比较' })
      await comparisonView.getByText('新增 2 · 移除 2 · 变更 41', { exact: true }).waitFor()
      await comparisonView.getByText('版本来源', { exact: true }).tap()
      await comparisonView.getByText(/声明版本 2\.0\.0/).waitFor()
      await comparisonView.getByText(new RegExp(comparison.before.sha256)).waitFor()
      await comparisonView.getByRole('button', { name: '下一页', exact: true }).tap()
      await comparisonView.getByText(/移除 fabric\.mod\.json/).waitFor()
      const jarOutput = path.join(mobile, 'test-results/jar-comparison-host')
      await fs.mkdir(jarOutput, { recursive: true })
      await comparisonView.evaluate(element => { element.scrollTop = 0 })
      await uploadedPage.screenshot({ path: path.join(jarOutput, 'comparison-320.png') })
      await fs.writeFile(path.join(jarOutput, 'comparison.json'), JSON.stringify({ comparison, secondComparison, viewport: 320 }, null, 2))
      await comparisonView.getByRole('button', { name: '结束比较', exact: true }).tap()
      await uploadedPage.getByRole('region', { name: 'JAR 预览' }).waitFor()
      assert.equal(await uploadedPage.evaluate(() => document.documentElement.scrollWidth), 320)
      assert.deepEqual(errors, [])
      console.log('PASS 320px touch preflight, task log navigation, module repair, Gradle source setting and uploaded log and JAR preview/comparison')
    } finally {
      await browser?.close()
      web.closeAllConnections()
      await new Promise(resolve => web.close(resolve))
    }
  }

  await fs.rename(brokenFile, path.join(projectPath, 'Moved.java'))
  const completed = await run()
  assert.equal(completed.status, 'completed', JSON.stringify(completed))
  const [artifact] = completed.artifacts
  assert.ok(artifact)
  await closeBackend()

  const taskFile = path.join(root, 'tasks.json')
  const tasks = JSON.parse(await fs.readFile(taskFile, 'utf8'))
  const legacy = { ...failed, id: randomUUID(), log: '较早版本的内联日志' }
  const missing = { ...failed, id: randomUUID() }
  const corrupt = { ...failed, id: randomUUID() }
  await fs.writeFile(taskFile, JSON.stringify([...tasks, legacy, missing, corrupt]))
  await fs.writeFile(path.join(root, 'build-logs', corrupt.id + '.json'), 'invalid snapshot')
  backend = await startMobileServer(options)
  assert.equal((await log(failed.id)).locations.find(location => location.path === 'Broken.java').editable, false)
  assert.deepEqual((await log(completed.id)).artifacts, [{ id: artifact.id, name: artifact.name, state: 'available' }])
  assert.equal((await log(legacy.id)).content, legacy.log)
  assert.equal((await log(missing.id)).availability, 'missing')
  assert.equal((await log(corrupt.id)).availability, 'unavailable')
  const getArtifact = (id, suffix = '', scope = token) => fetch(base + '/artifact/' + id + suffix, { headers: { 'x-modmind-token': scope } })
  const reopened = await getArtifact(artifact.id)
  assert.equal(reopened.status, 200)
  assert.equal(createHash('sha256').update(Buffer.from(await reopened.arrayBuffer())).digest('hex'), artifact.sha256)

  const scope = await backend.dispatch('session', { projectId, readOnly: true }, { ui: true, readOnly: false, sessionLifetime: new AbortController().signal })
  const scopedToken = JSON.parse(await fs.readFile(scope.configFile, 'utf8')).token
  const tool = (action, input, expected) => request('/tool', action, input, expected, scopedToken)
  const availableTools = (await tool('feature_plugin_availability')).tools.map(value => value.name)
  assert.ok(availableTools.includes('modmind_mobile_query') && availableTools.includes('modmind_mobile_project'))
  const scopedCall = (name, input, expected) => tool('feature_tool_call', { tool: 'modmind_mobile_' + name, input }, expected)
  assert.ok((await inspect(scopedCall)).some(check => check.id === 'gradle-resolution' && check.status === 'not_run'))
  assert.equal((await scopedCall('project', { operation: 'check', projectId: otherProject }, 403)).error.code, 'PROJECT_SCOPE')
  const invoke = (input, expected) => tool('feature_tool_call', { tool: 'modmind_mobile_query', input }, expected)
  assert.deepEqual(await invoke({ operation: 'task_log', taskId: completed.id }), await log(completed.id))
  assert.ok((await tool('feature_plugin_availability')).tools.find(value => value.name === 'modmind_mobile_query').inputSchema.properties.operation.enum.includes('uploaded_log'))
  assert.deepEqual(await invoke({ operation: 'uploaded_log', path: uploadedName, query: 'ExampleClass', issuesOnly: true }), foundUpload)
  assert.equal((await invoke({ operation: 'uploaded_log', projectId: otherProject, path: uploadedName }, 403)).error.code, 'PROJECT_SCOPE')
  assert.equal((await invoke({ operation: 'uploaded_log', path: '../fixture-debug.log' }, 400)).error.code, 'FAILED')
  await fs.appendFile(path.join(projectPath, uploadedName), '\r\n[INFO] changed')
  assert.equal((await invoke({ operation: 'uploaded_log', path: uploadedName, revision: firstUpload.source.revision, startLine: 33 }, 409)).error.code, 'CONFLICT')
  assert.deepEqual(await invoke({ operation: 'uploaded_jar', path: jarName, query: 'GradleMain' }), await jarPage({ query: 'GradleMain' }))
  assert.equal((await invoke({ operation: 'uploaded_jar', path: jarName, projectId: otherProject }, 403)).error.code, 'PROJECT_SCOPE')
  assert.deepEqual(await invoke(compareArgs), comparison)
  assert.equal((await invoke({ ...compareArgs, projectId: otherProject }, 403)).error.code, 'PROJECT_SCOPE')
  await fs.writeFile(path.join(projectPath, jarName), jarBytes)
  assert.equal((await invoke({ operation: 'uploaded_jar', path: jarName, entry: 'fabric.mod.json', revision: firstJar.source.revision }, 409)).error.code, 'CONFLICT')
  assert.equal((await invoke({ ...compareArgs, ...comparisonPage }, 409)).error.code, 'CONFLICT')
  assert.deepEqual((await invoke({ operation: 'tasks' })).tasks.find(task => task.id === persistedNetworkSample.id)?.networkFailures, persistedNetworkSample.networkFailures)
  assert.doesNotMatch((await invoke({ operation: 'task_log', taskId: persistedNetworkSample.id })).content, /build-secret|privateSignature/)
  assert.equal((await invoke({ operation: 'task_log', projectId: otherProject, taskId: completed.id }, 403)).error.code, 'PROJECT_SCOPE')
  assert.equal((await invoke({ operation: 'task_log', taskId: completed.id, page: 9 }, 400)).error.code, 'VALIDATION')
  const timeline = await invoke({ operation: 'diagnostics', taskId: failed.id, hours: 168 })
  assert.ok(timeline.events.every(event => event.taskId === failed.id))
  assert.ok(timeline.events.some(event => event.status === 'failed'))
  const diagnostic = await rpc('settings', { operation: 'diagnostics', projectId, taskId: failed.id, hours: 168 })
  const archive = Buffer.from(await (await getArtifact(diagnostic.id)).arrayBuffer())
  assert.ok(archive.includes(Buffer.from(failed.id)))
  assert.ok(!archive.includes(Buffer.from('Broken.java')))

  const artifactDirectory = path.join(root, 'artifacts', artifact.id)
  await fs.appendFile(path.join(artifactDirectory, artifact.name), 'changed')
  assert.equal((await log(completed.id)).artifacts[0].state, 'unavailable')
  assert.equal((await (await getArtifact(artifact.id, '?metadata=1')).json()).error.code, 'ARTIFACT_UNAVAILABLE')
  const expired = new Date(Date.now() - 8 * 86400000)
  await fs.utimes(artifactDirectory, expired, expired)
  assert.equal((await log(completed.id)).artifacts[0].state, 'expired')
  assert.equal((await (await getArtifact(artifact.id, '?metadata=1')).json()).error.code, 'ARTIFACT_EXPIRED')

  await fs.rename(path.join(projectPath, 'Moved.java'), brokenFile)
  const blockedWrite = path.join(root, 'tasks.json.pending')
  const interrupted = await run(() => fs.mkdir(blockedWrite))
  assert.equal(interrupted.status, 'failed')
  assert.equal((await log(interrupted.id)).availability, 'saved')
  await fs.rmdir(blockedWrite)
  await closeBackend()
  backend = await startMobileServer(options)
  assert.equal((await rpc('query', { operation: 'tasks', projectId })).tasks.find(task => task.id === interrupted.id).status, 'interrupted')
  assert.equal((await log(interrupted.id)).availability, 'saved')
  console.log('PASS bounded javac evidence and Unicode pages, restart and artifact retention, task diagnostics and scoped MCP')
} finally {
  await closeBackend()
  if (proxy) {
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
  }
  assert.equal(path.dirname(path.resolve(fixture)), temp)
  assert.ok(path.basename(fixture).startsWith('modmind-build-evidence-'))
  await fs.rm(fixture, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
