// Real Gradle and a transparent Maven Central CONNECT tunnel. Only the mirror gets a controlled HTTPS error.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const mobile = path.resolve(import.meta.dirname, '..'), repo = path.dirname(mobile)
const failureStatus = process.argv.includes('--unavailable') ? 503 : 404
const rejectConnect = process.argv.includes('--reject-connect')
const androidRuntime = process.argv.includes('--android-profile')
const output = path.join(mobile, 'test-results/gradle-mirror-tls-host', (rejectConnect ? '503-connect' : String(failureStatus)) + (androidRuntime ? '-android-profile' : ''))
const javaHome = process.env.JAVA_HOME
assert.ok(javaHome, 'Set JAVA_HOME to Java 21')
const mirror = 'repo.huaweicloud.com', official = 'repo.maven.apache.org'
const hashes = { pom: '7ebeceade8dada7cb17eff3e014922c39022d2a378e3e2d2461f28f016ffc7f7', jar: '2037be378980d3ba9333e97955f3b2cde392aa124d04ca73ce2eee6657199297' }
const packageName = 'annotations-26.0.2', coordinate = 'org.jetbrains:annotations:26.0.2'
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'modmind-gradle-mirror-'))
const runtime = path.join(root, 'runtime'), data = path.join(root, 'data')
const sockets = new Set(), tunnels = [], mirrorRequests = []
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve(server.address().port))
})
const close = server => server && new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) })
const sha256 = data => createHash('sha256').update(data).digest('hex')
let proxy, failingMirror, backend, outcome
const originalJavaOptions = process.env.JAVA_TOOL_OPTIONS

try {
  const keytool = path.join(javaHome, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
  const certificate = path.join(root, 'mirror.crt'), key = path.join(root, 'mirror.p12'), trust = path.join(root, 'trust-cacerts')
  const password = 'temporary-mirror-fixture'
  const keygen = args => execFileSync(keytool, args, { cwd: root, stdio: 'pipe', windowsHide: true })
  keygen(['-genkeypair', '-alias', 'mirror-fixture', '-keyalg', 'RSA', '-keysize', '2048', '-storetype', 'PKCS12',
    '-keystore', key, '-storepass', password, '-dname', 'CN=' + mirror, '-ext', 'SAN=dns:' + mirror, '-validity', '2'])
  keygen(['-exportcert', '-alias', 'mirror-fixture', '-keystore', key, '-storepass', password, '-file', certificate])
  await fs.copyFile(path.join(javaHome, 'lib/security/cacerts'), trust)
  keygen(['-importcert', '-noprompt', '-alias', 'mirror-fixture', '-keystore', trust, '-storepass', 'changeit', '-file', certificate])
  process.env.JAVA_TOOL_OPTIONS = `${originalJavaOptions ?? ''} "-Djavax.net.ssl.trustStore=${trust}" -Djavax.net.ssl.trustStorePassword=changeit`
  failingMirror = https.createServer({ pfx: await fs.readFile(key), passphrase: password }, (request, response) => {
    mirrorRequests.push({ method: request.method, path: request.url, status: failureStatus, tls: request.socket.getProtocol() })
    response.writeHead(failureStatus).end('Controlled mirror fixture response')
  })
  const failurePort = await listen(failingMirror)
  proxy = http.createServer((_request, response) => response.writeHead(405).end())
  proxy.on('connect', (request, client, head) => {
    const host = request.url === `${mirror}:443` ? mirror : request.url === `${official}:443` ? official : null
    if (!host) { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    if (host === mirror && rejectConnect) {
      tunnels.push({ host, mode: 'fault-injected-connect', status: 503 })
      client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = net.connect(host === mirror ? { host: '127.0.0.1', port: failurePort } : { host, port: 443 })
    for (const socket of [client, upstream]) { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) }
    client.once('error', () => upstream.destroy())
    upstream.once('error', () => client.destroy())
    client.once('close', () => upstream.destroy())
    upstream.once('close', () => client.destroy())
    upstream.once('connect', () => {
      tunnels.push({ host, remoteAddress: upstream.remoteAddress, mode: host === mirror ? 'fault-injected-https' : 'transparent-public-tls' })
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
  })
  const proxyPort = await listen(proxy)
  const portProbe = net.createServer()
  const port = await listen(portProbe)
  await close(portProbe)
  await fs.mkdir(runtime)
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  for (const name of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', name), path.join(runtime, name))
  const serverFile = path.join(root, 'server.mjs'), token = randomBytes(32).toString('hex')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: serverFile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'] })
  const { startMobileServer } = await import(pathToFileURL(serverFile).href)
  const gradleHome = path.join(data, 'gradle')
  backend = await startMobileServer({ root: data, runtime, gradleHome, token, port, javaHome, androidRuntime })
  const rpc = async (action, input) => {
    const response = await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input }) })
    const value = await response.json()
    assert.equal(response.status, 200, JSON.stringify(value))
    return value
  }
  const { id: projectId } = await rpc('create', { kind: 'mod', name: 'Gradle TLS 回退验证', namespace: 'tls_fallback_fixture' })
  const project = (await backend.workspace.project(projectId)).path
  const properties = await fs.readFile(path.join(project, 'gradle/wrapper/gradle-wrapper.properties'), 'utf8')
  const distribution = /^distributionUrl=(.+)$/m.exec(properties)[1].replaceAll('\\:', ':').trim()
  const keyHash = BigInt('0x' + createHash('md5').update(distribution).digest('hex')).toString(36)
  const cached = path.join('wrapper/dists', path.posix.basename(distribution, '.zip'), keyHash)
  await fs.cp(path.join(process.env.MODMIND_GRADLE_TEST_HOME ?? path.join(os.homedir(), '.gradle'), cached), path.join(gradleHome, cached), { recursive: true })
  await fs.writeFile(path.join(project, 'settings.gradle'), 'rootProject.name = "tls-fallback"\n')
  await fs.writeFile(path.join(project, 'build.gradle'), `import java.lang.management.ManagementFactory
plugins { id 'java' }
sourceSets.main.java.setSrcDirs(['test-probe'])
repositories { mavenCentral { metadataSources { mavenPom(); ignoreGradleMetadataRedirection() } } }
dependencies { implementation '${coordinate}' }
assert gradle.startParameter.maxWorkerCount == ${androidRuntime ? 1 : 2}
${androidRuntime ? `
def vm = ManagementFactory.runtimeMXBean.inputArguments
assert Runtime.getRuntime().availableProcessors() == 1
assert ['-XX:ActiveProcessorCount=1', '-XX:TieredStopAtLevel=1', '-XX:CICompilerCount=1', '-XX:+UseSerialGC'].every { vm.contains(it) }
assert ManagementFactory.garbageCollectorMXBeans*.name.contains('MarkSweepCompact')
println 'MM_GRADLE_DAEMON_PROFILE workers=1 processors=1 GC=serial'
tasks.register('proveChildProfile', JavaExec) {
    classpath = sourceSets.main.runtimeClasspath
    mainClass = 'TlsProof'
    jvmArgs '-XX:+UseG1GC'
}
tasks.named('build') { dependsOn 'proveChildProfile' }
` : ''}
`)
  await fs.mkdir(path.join(project, 'test-probe'))
  await fs.writeFile(path.join(project, 'test-probe/TlsProof.java'), `import org.jetbrains.annotations.NotNull;
import java.lang.management.ManagementFactory;
public class TlsProof {
    @NotNull String proof() { return "TLS"; }
    public static void main(String[] args) {
        var input = ManagementFactory.getRuntimeMXBean().getInputArguments();
        if (!input.contains("-XX:+UseG1GC") || input.contains("-XX:+UseSerialGC")
            || ManagementFactory.getGarbageCollectorMXBeans().stream().noneMatch(gc -> gc.getName().startsWith("G1")))
            throw new IllegalStateException("Project JavaExec must retain its explicit GC choice");
        System.out.println("MM_GRADLE_CHILD_PROFILE projectGC=G1");
    }
}
`)
  const verification = Object.entries(hashes).map(([ext, hash]) => `<artifact name="${packageName}.${ext}"><sha256 value="${hash}"/></artifact>`).join('')
  await fs.writeFile(path.join(project, 'gradle/verification-metadata.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<verification-metadata><configuration><verify-metadata>true</verify-metadata><verify-signatures>false</verify-signatures></configuration>
<components><component group="org.jetbrains" name="annotations" version="26.0.2">${verification}</component></components></verification-metadata>`)
  const settings = await rpc('settings', { operation: 'read' })
  await rpc('settings', { operation: 'save', revision: settings.revision, patch: { gradleDownloadSource: 'china', networkProxyUrl: 'http://127.0.0.1:' + proxyPort } })
  const run = async offline => {
    const { id: taskId } = await rpc('task', { operation: 'build', projectId, offline })
    for (let attempt = 0; attempt < 480; attempt++) {
      const task = (await rpc('query', { operation: 'tasks', projectId })).tasks.find(task => task.id === taskId)
      if (task?.status !== 'running') return { task, log: await rpc('query', { operation: 'task_log', projectId, taskId }) }
      await delay(500)
    }
    throw Error('Isolated Gradle TLS test timed out')
  }
  const online = await run(false)
  outcome = { online, tunnels, mirrorRequests }
  assert.equal(online.task.status, 'completed', online.log.content)
  assert.deepEqual(online.task.networkFailures, [{ code: 'mirror', host: mirror }])
  assert.match(online.log.content, /repo\.huaweicloud\.com\/repository\/maven\//)
  assert.match(online.log.content, rejectConnect || failureStatus === 503 ? /status code 503/i : /Could not find org\.jetbrains:annotations:26\.0\.2/)
  assert.equal([...online.log.content.matchAll(/仅重试一次/g)].length, 1)
  assert.doesNotMatch(online.log.content, /trustStorePassword=changeit/)
  if (!rejectConnect) assert.ok(mirrorRequests.some(entry => entry.tls.startsWith('TLS') && entry.status === failureStatus && entry.path.endsWith(`${packageName}.pom`)))
  assert.deepEqual([...new Set(tunnels.map(entry => entry.host))], [mirror, official])
  assert.ok(tunnels.some(entry => entry.host === official && !['127.0.0.1', '::1'].includes(entry.remoteAddress)))
  const artifactCache = path.join(gradleHome, 'caches/modules-2/files-2.1/org.jetbrains/annotations/26.0.2')
  const jars = await Promise.all((await fs.readdir(artifactCache)).map(folder => fs.readFile(path.join(artifactCache, folder, packageName + '.jar')).catch(() => undefined)))
  assert.equal(sha256(jars.find(Boolean)), hashes.jar)
  const tunnelCount = tunnels.length
  await fs.unlink(path.join(project, 'build/libs/tls-fallback.jar'))
  const offline = await run(true)
  assert.equal(offline.task.status, 'completed', offline.log.content)
  assert.deepEqual(offline.task.networkFailures, [{ code: 'cache-missing' }])
  assert.equal(tunnels.length, tunnelCount)
  if (androidRuntime) for (const evidence of [online, offline]) {
    assert.match(evidence.log.content, /MM_GRADLE_DAEMON_PROFILE workers=1 processors=1 GC=serial/)
    assert.match(evidence.log.content, /MM_GRADLE_CHILD_PROFILE projectGC=G1/)
  }
  outcome = { ...outcome, androidRuntime, offline, coordinate, hashes, official: `https://${official}/maven2/org/jetbrains/annotations/26.0.2/`, cachedJarSha256: hashes.jar }
  console.log(`PASS real Gradle mirror ${rejectConnect ? 'CONNECT 503' : `HTTPS ${failureStatus}`}, one public Maven Central TLS fallback, Gradle SHA-256 verification, and zero-network cache reuse`)
} catch (error) {
  outcome = { ...outcome, failure: error.message, tunnels, mirrorRequests }
  throw error
} finally {
  if (originalJavaOptions === undefined) delete process.env.JAVA_TOOL_OPTIONS
  else process.env.JAVA_TOOL_OPTIONS = originalJavaOptions
  if (backend) { await backend.closeRuntime(); await close(backend.server) }
  for (const socket of sockets) socket.destroy()
  await Promise.all([close(proxy), close(failingMirror)])
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(outcome, null, 2))
  await fs.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 })
}
