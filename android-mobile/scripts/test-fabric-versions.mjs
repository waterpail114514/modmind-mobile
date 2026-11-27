import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { fabricFixtures, fabricSourceZip, verifyFabricJar } from './fixtures/fabric-version-fixture.mjs'

const mobile = path.resolve(import.meta.dirname, '..'), repo = path.dirname(mobile)
const require = createRequire(path.join(repo, 'package.json'))
const javaHome = process.env.JAVA_HOME
assert.ok(javaHome, 'Set JAVA_HOME to a Java 21 JDK')
const resumeFile = process.argv.find(value => value.startsWith('--reuse-proof='))?.slice('--reuse-proof='.length)
const profileFile = process.argv.find(value => value.startsWith('--compare-android-profile='))?.slice('--compare-android-profile='.length)
assert.ok(!resumeFile || !profileFile)
const proofFile = resumeFile || profileFile
const prior = proofFile ? JSON.parse(await fs.readFile(path.resolve(proofFile), 'utf8')) : undefined
const configuredRoot = process.env.MODMIND_FABRIC_TEST_ROOT
const requestedRoot = configuredRoot || (resumeFile && prior.isolatedBuildRoot)
const base = requestedRoot ? path.resolve(requestedRoot) : await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'modmind-fabric-versions-'))
if (resumeFile) assert.equal(base, path.resolve(prior.isolatedBuildRoot))
if (profileFile) assert.notEqual(base, path.resolve(prior.isolatedBuildRoot), 'Use a separate cache for the Android-profile build')
const run = path.join(mobile, 'test-results/fabric-versions', String(Date.now()))
const root = path.join(base, 'data'), runtime = path.join(base, 'runtime'), gradleHome = path.join(base, 'gradle')
await Promise.all([fs.mkdir(run, { recursive: true }), fs.mkdir(runtime, { recursive: true })])
if (process.platform === 'win32' && !process.env.JAVA_TOOL_OPTIONS) process.env.JAVA_TOOL_OPTIONS = '-Djdk.net.unixdomain.tmpdir=' + base.replaceAll('\\', '/')
const token = randomBytes(32).toString('hex')
const checks = [], builds = []
let backend, failure
const targets = process.argv.filter(value => value.startsWith('--target=')).map(value => value.slice(9))
if (!targets.length) targets.push(...Object.keys(fabricFixtures))
assert.ok(targets.every(version => Object.hasOwn(fabricFixtures, version)))
const host = '127.0.0.1', probe = http.createServer()
const port = await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, host, () => resolve(probe.address().port)) })
await new Promise(resolve => probe.close(resolve))
const origin = `http://${host}:${port}`
const request = (route, init, auth = token) => fetch(origin + route, { ...init, headers: { 'x-modmind-token': auth, ...init?.headers }, signal: AbortSignal.timeout(60_000) })
const call = async (action, input, expected = 200, auth = token, route = '/rpc') => {
  const response = await request(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) }, auth)
  const body = await response.json()
  assert.equal(response.status, expected, JSON.stringify(body))
  return body
}
const waitFor = async (read, max = 1200_000) => {
  const until = Date.now() + max
  let value
  do { value = await read(); if (value?.status !== 'running') return value; await delay(700) } while (Date.now() < until)
  throw Error('Task did not finish: ' + JSON.stringify(value).slice(-1500))
}
const runJob = async job => {
  const result = await waitFor(() => call('job', { operation: 'status', jobId: job.id }), 60_000)
  assert.equal(result.status, 'completed', result.error)
  return result.result
}
const upload = async bytes => {
  const response = await request('/import-project?name=standalone-fabric.zip', { method: 'POST', body: bytes })
  const result = await response.json()
  assert.ok(response.ok, JSON.stringify(result))
  return result
}
const projectTool = async projectId => {
  const session = await call('session', { projectId, readOnly: false })
  const credential = JSON.parse(await fs.readFile(session.configFile, 'utf8')).token
  const discovered = await call('feature_plugin_availability', {}, 200, credential, '/tool')
  assert.ok(discovered.tools.some(tool => tool.name === 'modmind_mobile_task'))
  return (name, input, expected = 200) => call('feature_tool_call', { tool: 'modmind_mobile_' + name, input }, expected, credential, '/tool')
}
const verifyMatrix = async (tool, version) => {
  const matrix = await tool('query', { operation: 'test_matrix' })
  assert.equal(matrix.rows.find(row => row.target === 'build').status, 'passed')
  assert.equal(matrix.rows.find(row => row.target === 'gametest').status, version !== '1.21.1' ? 'unsupported' : 'not_run')
  const forbidden = await tool('query', { operation: 'test_matrix', projectId: '97a75e8a-e9eb-41cb-b5fa-a0130ad1ce62' }, 403)
  assert.equal(forbidden.error.code, 'PROJECT_SCOPE')
}
const buildJar = async (subject, offline, version, runtimeVersion, tool) => {
  const task = tool ? await tool('task', { operation: 'build', offline }) : await call('task', { operation: 'build', projectId: subject.id, offline })
  const result = await waitFor(async () => (await call('query', { operation: 'tasks', projectId: subject.id })).tasks.find(row => row.id === task.id))
  const logs = []
  for (let page = 0; page !== null && logs.length < 9;) {
    const log = await call('query', { operation: 'task_log', projectId: subject.id, taskId: task.id, page })
    logs.push(log); page = log.nextPage
  }
  await fs.writeFile(path.join(run, task.id + '-log.json'), JSON.stringify({ version, offline, result, logs }, null, 2))
  assert.equal(result.status, 'completed', JSON.stringify(result).slice(-3500))
  assert.equal(result.exitCode, 0)
  const artifact = result.artifacts.find(value => !value.name.includes('sources') && value.name.endsWith('.jar'))
  assert.ok(artifact)
  const response = await request('/artifact/' + artifact.id)
  assert.ok(response.ok)
  const bytes = Buffer.from(await response.arrayBuffer())
  const proof = await verifyFabricJar(bytes, artifact, subject.namespace, version)
  return { proof: { projectId: subject.id, taskId: task.id, runtimeVersion, offline, ...proof }, text: logs.map(log => log.content).join('\n'), bytes, artifact }
}

try {
  const runtimeVersion = execFileSync(path.join(javaHome, 'bin', process.platform === 'win32' ? 'javac.exe' : 'javac'), ['-version'], { encoding: 'utf8' }).trim()
  assert.match(runtimeVersion, /^javac 21[.\s]/)
  for (const file of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', file), path.join(runtime, file))
  await fs.copyFile(path.join(mobile, 'dist/runtime/desktop-ai.json'), path.join(runtime, 'desktop-ai.json'))
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  const cached = path.join(process.env.MODMIND_GRADLE_TEST_HOME ?? path.join(os.homedir(), '.gradle'), 'wrapper/dists/gradle-9.5.1-bin')
  if (await fs.stat(cached).catch(() => false)) await fs.cp(cached, path.join(gradleHome, 'wrapper/dists/gradle-9.5.1-bin'), { recursive: true, force: false, filter: file => !file.endsWith('.lck') })
  if (profileFile) {
    const cachedInputs = ['modules-2', 'fabric-loom/mojang_versions_manifest.json', 'fabric-loom/minecraftMaven', ...targets.map(version => 'fabric-loom/' + version)]
    for (const relative of cachedInputs) {
      const source = path.join(prior.isolatedBuildRoot, 'gradle/caches', relative)
      const destination = path.join(gradleHome, 'caches', relative)
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.cp(source, destination, { recursive: true, force: false, filter: file => !/\.(?:lck|lock|part)$/i.test(file) })
    }
  }
  const bundle = path.join(runtime, 'server.mjs')
  await require('esbuild').build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], logLevel: 'error' })
  const { startMobileServer } = await import(pathToFileURL(bundle))
  backend = await startMobileServer({ root, runtime, gradleHome, token, port, javaHome, androidRuntime: Boolean(profileFile) })
  const settings = await call('settings', { operation: 'read' })
  await call('settings', { operation: 'save', revision: settings.revision, patch: { gradleDownloadSource: 'official' } })
  await call('create', { name: '超出白名单', namespace: 'future_test', kind: 'mod', minecraftVersion: '1.16.5' }, 400)
  const pack = await call('create', { name: '整合包版本核验', namespace: 'older_pack', kind: 'modpack', minecraftVersion: '1.20.4' })
  assert.equal(pack.minecraftVersion, '1.20.4')

  for (const version of targets) {
    const namespace = 'fabric_target_' + version.replaceAll('.', '_'), target = fabricFixtures[version]
    const completed = prior?.builds.filter(build => build.version === version) ?? []
    if (profileFile) {
      const expected = completed.find(build => build.offline)
      assert.ok(expected, 'A default-profile build receipt is required')
      const subject = await call('create', { name: `Fabric ${version} 验收`, namespace, kind: 'mod', minecraftVersion: version })
      const update = async (file, transform) => {
        const document = await call('query', { operation: 'read', projectId: subject.id, path: file })
        const content = transform(document.content)
        await call('write', { operation: 'save', projectId: subject.id, path: file, revision: document.revision, content })
        return content
      }
      await update('gradle.properties', content => {
        assert.match(content, /^org\.gradle\.caching=true\s*$/m)
        return content.replace('org.gradle.caching=true', 'org.gradle.caching=false')
      })
      const fixture = await update('build.gradle', content => content + `\nif (!Boolean.getBoolean('fabric.loom.ci')) throw new GradleException('Loom CI flag missing')\nprintln 'MODMIND_LOOM_CI_TRUE'\n`)
      const { proof, text, bytes, artifact } = await buildJar(subject, true, version, runtimeVersion)
      assert.match(text, /MODMIND_LOOM_CI_TRUE/)
      assert.match(text, /> Task :compileJava\s*\r?\n/)
      assert.doesNotMatch(text, /:remapping sources/)
      assert.equal(proof.sha256, expected.sha256)
      assert.match(expected.id, /^[a-f0-9-]{36}$/)
      assert.equal(path.basename(artifact.name), artifact.name)
      assert.ok(bytes.equals(await fs.readFile(path.join(prior.isolatedBuildRoot, 'data', 'artifacts', expected.id, artifact.name))))
      assert.equal((await call('query', { operation: 'read', projectId: subject.id, path: 'build.gradle' })).content, fixture)
      builds.push({ ...proof, profile: 'android', defaultSha256: expected.sha256, defaultArtifactId: expected.id, equalBytes: true })
      checks.push(`${version} Android 构建参数经真实 Gradle 回读，重新编译产物与默认参数逐字节一致`)
      console.log('PASS ' + checks.at(-1))
      continue
    }
    if (completed.length === 2 && completed.some(build => build.offline) && completed.some(build => !build.offline)) {
      for (const build of completed) {
        const project = await call('query', { operation: 'project', projectId: build.projectId })
        assert.equal(project.namespace, namespace)
        assert.equal(project.minecraftVersion, version)
        const { tasks } = await call('query', { operation: 'tasks', projectId: project.id })
        const task = tasks.find(item => item.id === build.taskId)
        assert.equal(task?.status, 'completed')
        assert.equal(task.offline, build.offline)
        const artifact = task.artifacts.find(item => item.id === build.id)
        assert.equal(artifact?.sha256, build.sha256)
        const response = await request('/artifact/' + artifact.id)
        assert.ok(response.ok)
        const proof = await verifyFabricJar(Buffer.from(await response.arrayBuffer()), artifact, namespace, version)
        builds.push({ ...build, ...proof })
      }
      await verifyMatrix(await projectTool(completed.find(build => build.offline).projectId), version)
      const check = `${version} 两次真实 Gradle 构建的 JAR 在重启后核验成功，MCP 回读及版本边界通过`
      checks.push(check)
      console.log('PASS ' + check)
      continue
    }
    const project = await call('create', { name: `Fabric ${version} 验收`, namespace, kind: 'mod', ...(version !== '1.21.1' ? { minecraftVersion: version } : {}) })
    const read = async file => (await call('query', { operation: 'read', projectId: project.id, path: file })).content
    assert.equal(project.minecraftVersion, version)
    assert.match(await read('build.gradle'), new RegExp(`options\\.release = ${target.java}\\b`))
    if (target.api) assert.ok((await read('gradle.properties')).includes(`fabric_api_version=${target.api}`))
    const report = await runJob(await call('project', { operation: 'check', projectId: project.id }))
    assert.match(report.checks.find(check => check.id === 'target').detail, new RegExp(`JDK 21 / 目标 Java ${target.java}`))
    const preview = await upload(await fabricSourceZip(read, namespace))
    assert.equal(preview.minecraftVersion, version)
    assert.equal(preview.loader, 'fabric')
    const { project: imported } = await runJob(await call('project', { operation: 'import_start', ticket: preview.id }))
    assert.equal(imported.minecraftVersion, version)
    const conflicting = await upload(await fabricSourceZip(read, namespace, { 'build.gradle': (await read('build.gradle')) + '\ndependencies { minecraft "com.mojang:minecraft:1.19.4" }\n' }))
    assert.equal(conflicting.minecraftVersion, '未指定')
    assert.ok(conflicting.warnings.some(warning => warning.includes('不同的 Minecraft 版本')))
    const { project: editable } = await runJob(await call('project', { operation: 'import_start', ticket: conflicting.id }))
    assert.equal((await call('task', { operation: 'build', projectId: editable.id, offline: true }, 400)).error.code, 'BUILD_TARGET')
    console.log(`PASS ${version} 创建与独立 ZIP 导入，识别冲突版本并拒绝构建`)

    const tool = await projectTool(imported.id)
    for (const [subject, offline] of [[project, false], [imported, true]]) {
      console.log(`BUILD ${version} ${offline ? '导入 / 离线' : '新建 / 联网'}`)
      builds.push((await buildJar(subject, offline, version, runtimeVersion, offline ? tool : undefined)).proof)
    }
    await verifyMatrix(tool, version)
    checks.push(`${version} 创建、导入、真实 Gradle 联网/离线、Java ${target.java} 字节码与 MCP 证据回读`)
  }
  console.log(checks.map(check => 'PASS ' + check).join('\n'))
} catch (error) {
  failure = error.message
  throw error
} finally {
  await backend?.closeRuntime()
  if (backend) await new Promise(resolve => { backend.server.closeAllConnections(); backend.server.close(resolve) })
  await fs.writeFile(path.join(run, 'result.json'), JSON.stringify({ checks, builds, failure, isolatedBuildRoot: base }, null, 2))
  console.log(run, base)
}
