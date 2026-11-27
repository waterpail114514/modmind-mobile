// Uses the existing debug APK and 19087 forward. Creates only an isolated test project.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
import yauzl from 'yauzl'
import { adb, command, measure } from './b00-device.mjs'
import { fabricFixture } from './fixtures/game-server-fabric.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc, phoneToken } from './phone-rpc.mjs'
const { outputFiles } = await build({ entryPoints: [path.resolve(import.meta.dirname, '../shared/gameServer.ts')],
  bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'error' })
const { fabricServerLibraries, fabricServerVersion, officialServerCore } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const timestamp = Date.now()
const out = path.resolve(import.meta.dirname, '../test-results/game-server-fabric-phone', String(timestamp))
const core = process.env.MODMIND_TEST_SERVER_JAR || path.resolve(import.meta.dirname, '../test-results/b00/downloads/server-1.21.1.jar')
const seed = process.argv.includes('--seed-verified-cache')
const hostProxy = process.argv.includes('--host-proxy')
const downloadCore = process.argv.includes('--download-official-core')
const expectLowHeat = process.argv.includes('--expect-low-heat')
const deployPack = process.argv.includes('--deploy-pack')
assert.ok(!(seed && hostProxy), 'Cache seeding and first-download proxy testing are separate')
assert.ok(!downloadCore || hostProxy, 'Use --host-proxy with --download-official-core')
assert.ok(!deployPack || !seed && !hostProxy && !downloadCore, 'Pack deployment reuses the existing verified core and Fabric cache')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
await fs.mkdir(out, { recursive: true })
const report = { at: new Date().toISOString(), deployPack, checks: [] }
const pass = value => { report.checks.push(value); console.log('PASS ' + value) }
let project, attached, prior
let proxy, reversePort, previousProxy, proxyUrl
const tunnels = new Set()
const proxyStats = Object.fromEntries([...new Set([officialServerCore.url, ...fabricServerLibraries.map(library => library.url)]
  .map(url => new URL(url).hostname))].map(host => [host, { connections: 0, responseBytes: 0 }]))

async function startHostProxy() {
  const settings = await phoneRpc('settings', { operation: 'read' })
  previousProxy = settings.networkProxyUrl
  proxy = createServer((_request, response) => { response.writeHead(405); response.end() })
  proxy.on('connect', (request, downstream, head) => {
    const host = Object.keys(proxyStats).find(name => request.url === name + ':443')
    if (!host) { downstream.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const stat = proxyStats[host]
    const upstream = net.connect(443, host)
    for (const socket of [upstream, downstream]) {
      tunnels.add(socket)
      socket.once('close', () => tunnels.delete(socket))
    }
    upstream.on('error', () => downstream.destroy())
    downstream.on('error', () => upstream.destroy())
    downstream.on('close', () => upstream.destroy())
    upstream.once('connect', () => {
      stat.connections++
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      downstream.pipe(upstream).pipe(downstream)
    })
    upstream.on('data', chunk => { stat.responseBytes += chunk.length })
  })
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
  const port = 'tcp:' + proxy.address().port
  await command(['reverse', '--no-rebind', port, port])
  reversePort = port
  proxyUrl = 'http://127.0.0.1:' + proxy.address().port
  assert.notEqual(previousProxy, proxyUrl, 'Generated proxy matches an existing phone setting')
  await phoneRpc('settings', { operation: 'save', revision: settings.revision, patch: { networkProxyUrl: proxyUrl } })
  report.proxy = proxyStats
}

async function closeHostProxy() {
  const errors = []
  if (reversePort) {
    try {
      const settings = await phoneRpc('settings', { operation: 'read' })
      if (settings.networkProxyUrl === proxyUrl && settings.networkProxyUrl !== previousProxy) {
        await phoneRpc('settings', { operation: 'save', revision: settings.revision, patch: { networkProxyUrl: previousProxy } })
      }
    } catch { errors.push('恢复手机代理设置失败') }
    try { await command(['reverse', '--remove', reversePort]) }
    catch { errors.push('移除本次 adb reverse 失败') }
  }
  for (const socket of tunnels) socket.destroy()
  if (proxy?.listening) {
    proxy.closeAllConnections()
    await new Promise(resolve => proxy.close(resolve))
  }
  return errors
}

async function seedFabricCache() {
  const root = 'files/home/.modmind-mobile/game-server/fabric-' + fabricServerVersion
  let written = 0
  for (const library of fabricServerLibraries) {
    assert.match(library.fileName, /^[a-z0-9+.-]+\.jar$/)
    const destination = root + '/' + library.fileName
    const existing = await command(['shell', 'run-as', 'dev.modmind', 'sha256sum', destination]).catch(() => '')
    if (existing.startsWith(library.sha256 + ' ')) continue
    assert.equal(existing, '', 'Existing Fabric cache has different bytes: ' + library.fileName)
    const response = await fetch(library.url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
    assert.ok(response.ok)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.length, library.bytes)
    assert.equal(digest(bytes), library.sha256)
    const temporary = destination + '.fixture-' + timestamp
    const script = 'umask 077; mkdir -p "' + root + '" && [ ! -e "' + destination
      + '" ] && trap "rm -f ' + temporary + '" EXIT && cat > "' + temporary + '" && sum=$(sha256sum "' + temporary
      + '") && [ "${sum%% *}" = "' + library.sha256 + '" ] && ln "' + temporary + '" "' + destination + '"'
    const result = spawnSync(adb, ['-d', 'shell', '-T', "run-as dev.modmind sh -c '" + script + "'"],
      { input: bytes, encoding: 'utf8', timeout: 20_000, windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.error?.message)
    const uploaded = await command(['shell', 'run-as', 'dev.modmind', 'sha256sum', destination])
    assert.ok(uploaded.startsWith(library.sha256 + ' '))
    written++
  }
  return written
}

async function api(pathname, params, options = {}) {
  const response = await fetch('http://127.0.0.1:19087' + pathname + '?' + new URLSearchParams(params), {
    ...options, headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(60_000)
  })
  assert.ok(response.ok, response.ok ? '' : await response.text())
  return response
}

async function readZip(bytes) {
  const zip = await new Promise((resolve, reject) => yauzl.fromBuffer(bytes, { lazyEntries: true, validateEntrySizes: true },
    (error, value) => error ? reject(error) : resolve(value)))
  const files = new Map()
  await new Promise((resolve, reject) => {
    zip.on('error', reject)
    zip.on('end', resolve)
    zip.on('entry', entry => void (async () => {
      const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (error, value) => error ? reject(error) : resolve(value)))
      const chunks = []
      await pipeline(stream, new Writable({ write(chunk, _, next) { chunks.push(chunk); next() } }))
      files.set(entry.fileName, Buffer.concat(chunks))
      zip.readEntry()
    })().catch(reject))
    zip.readEntry()
  })
  return files
}

try {
  const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(installed)
  report.apkSha256 = (await command(['shell', 'sha256sum', installed], 20000)).trim().split(/\s+/)[0]
  report.apiLevel = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
  project = await phoneRpc('create', { name: 'Fabric 服务端真机验收', namespace: 'fabric_phone_' + timestamp, kind: 'modpack' })
  const scope = { projectId: project.id }
  const query = operation => phoneRpc('query', { ...scope, operation })
  const task = (operation, input = {}) => phoneRpc('task', { ...scope, operation, ...input })
  const projectRpc = (operation, input = {}) => phoneRpc('project', { ...scope, operation, ...input })
  let fixtureLoader
  if (deployPack) {
    const { profiles } = await query('server_profiles')
    const cached = profiles.find(row => row.profile === 'fabric')
    assert.ok(cached?.coreCached && cached.loaderCached, 'Prepare the verified core and Fabric cache before running')
    const loader = fabricServerLibraries.find(row => row.fileName === 'fabric-loader-' + fabricServerVersion + '.jar')
    const file = 'files/home/.modmind-mobile/game-server/fabric-' + fabricServerVersion + '/' + loader.fileName
    const read = spawnSync(adb, ['-d', 'exec-out', 'run-as', 'dev.modmind', 'cat', file],
      { timeout: 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true })
    assert.equal(read.status, 0, read.stderr?.toString() || read.error?.message)
    assert.equal(read.stdout.length, loader.bytes)
    assert.equal(digest(read.stdout), loader.sha256)
    fixtureLoader = path.join(out, loader.fileName)
    await fs.writeFile(fixtureLoader, read.stdout)
  }
  const jar = await fabricFixture(path.join(out, 'fixture'), fixtureLoader)
  const fixture = path.join(out, 'probe.jar')
  await jar(fixture)
  await api('/upload', { ...scope, name: 'probe.jar' }, { method: 'POST', body: await fs.readFile(fixture) })
  const pack = await projectRpc('data_pack_create', { name: 'fabric-proof' })
  const entry = await projectRpc('data_pack_entry', { root: pack.root, kind: 'function', namespace: project.namespace, entry: 'proof' })
  await projectRpc('data_pack_save', { root: pack.root, path: entry.path, baseline: entry.baseline, content: 'say MODMIND_FABRIC_DATAPACK_OK\n' })
  if (downloadCore) assert.equal((await query('game_server')).officialCached, false, 'Official shared server core already cached')
  else if (!deployPack) await api('/server-core', { ...scope, name: 'official-server.jar' }, { method: 'POST', body: createReadStream(core), duplex: 'half' })
  let { profiles: before } = await query('server_profiles')
  let fabricProfile = before.find(row => row.profile === 'fabric')
  assert.ok(fabricProfile.enabled)
  if (hostProxy) {
    assert.equal(fabricProfile.loaderBytes, fabricServerLibraries.reduce((total, library) => total + library.bytes, 0),
      'First-download test requires a cold Fabric cache')
    await startHostProxy()
  }
  if (seed && fabricProfile.loaderBytes) {
    report.seededVerifiedComponents = await seedFabricCache()
    before = (await query('server_profiles')).profiles
    fabricProfile = before.find(row => row.profile === 'fabric')
    assert.equal(fabricProfile.loaderBytes, 0)
  }
  report.initialFabricDownloadThroughApp = false

  attached = await phonePage()
  const { page } = attached
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  prior = await page.evaluate(id => {
    const previous = { project: localStorage.getItem('modmind.mobile.project'), surface: localStorage.getItem('modmind.mobile.surface') }
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
    return previous
  }, project.id)
  await page.reload()
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  await button('添加项目内容').click()
  await button('本地服务端').click()
  const cancelPreparation = async () => {
    const { jobs } = await phoneRpc('job', { operation: 'list', ...scope })
    const job = jobs.find(value => value.title === '准备本地服务端' && value.status === 'running')
    if (job) await phoneRpc('job', { operation: 'cancel', ...scope, jobId: job.id })
  }
  if (downloadCore || deployPack) {
    report[deployPack ? 'coreReuseBudget' : 'coreDownloadBudget'] = await measure(
      deployPack ? 'modmind-official-server-core-reuse' : 'modmind-official-server-core-download', async () => {
      await button(deployPack ? '使用已缓存核心' : '下载服务端核心').click()
      await page.getByText('核心来源与校验', { exact: true }).waitFor({ timeout: 110000 })
    }, { durationMs: 115000, intervalMs: 2500, stop: cancelPreparation })
    if (downloadCore) {
      const official = proxyStats[new URL(officialServerCore.url).hostname]
      assert.ok(official.connections > 0 && official.responseBytes >= officialServerCore.bytes)
      report.initialOfficialDownloadThroughApp = true
    }
  }
  const verified = await query('game_server')
  assert.equal(verified.core.source, downloadCore || deployPack ? 'official' : 'file')
  assert.equal(verified.core.bytes, officialServerCore.bytes)
  await page.getByRole('combobox', { name: /^运行配置/ }).selectOption('fabric')
  if (fabricProfile.loaderBytes) {
    report.fabricDownloadBudget = await measure('modmind-fabric-components-download', async () => {
      await button('准备 Fabric 运行组件').click()
      await button('启动本地服务端').waitFor({ timeout: 95000 })
    }, { durationMs: 100000, intervalMs: 2500, stop: cancelPreparation })
    if (hostProxy) {
      const fabric = proxyStats[new URL(fabricServerLibraries[0].url).hostname]
      assert.ok(fabric.connections > 0 && fabric.responseBytes >= fabricProfile.loaderBytes)
    }
  }
  const ready = (await query('server_profiles')).profiles.find(row => row.profile === 'fabric')
  assert.equal(ready.loaderBytes, 0)
  report.javaProfile = ready.java
  if (expectLowHeat) {
    assert.equal(ready.java.processors, 1)
    assert.equal(ready.java.compilerThreads, 1)
    assert.equal(ready.java.tieredStopAtLevel, 1)
    assert.equal(ready.java.collector, 'serial')
  }
  report.initialFabricDownloadThroughApp = !seed && fabricProfile.loaderBytes > 0
  await page.getByText('Java 配置和支持范围', { exact: true }).click()
  await page.getByText('fabric-loader-0.19.3.jar', { exact: false }).waitFor()
  await page.screenshot({ path: path.join(out, 'profile.png'), timeout: 12000 })
  await page.getByText('Java 配置和支持范围', { exact: true }).click()
  pass('真机固定 Java/Fabric profile、来源哈希、容量与组件缓存')

  await page.getByText('隔离命令场景', { exact: true }).click()
  await page.getByLabel('场景名称', { exact: true }).fill('OPPO Fabric 回归')
  await page.getByRole('combobox', { name: /^场景运行配置/ }).selectOption('fabric')
  if (deployPack) {
    await page.getByText('整合包服务端清单', { exact: true }).click()
    await button('使用当前清单').click()
    await page.getByText('已选整合包服务端清单', { exact: true }).waitFor()
  } else {
    await page.getByRole('combobox', { name: /^场景数据包/ }).selectOption(pack.root)
    await page.getByText(/场景模组 · 0 个/).click()
    await page.getByRole('checkbox', { name: /probe\.jar/ }).check()
  }
  await page.getByLabel('命令 1', { exact: true }).fill('function ' + project.namespace + ':proof')
  await page.getByLabel('预期日志，每行一条').first().fill('MODMIND_FABRIC_DATAPACK_OK')
  if (!deployPack) {
    await button('添加命令').click()
    await page.getByLabel('命令 2', { exact: true }).fill('say OPPO_FABRIC_STEP_TWO')
    await page.getByLabel('预期日志，每行一条').last().fill('OPPO_FABRIC_STEP_TWO')
  }
  await button('保存场景').click()
  await button('运行已保存场景').waitFor()
  const { scenario: saved } = await query('server_scenario_draft')
  if (deployPack) {
    const plan = await projectRpc('server_pack_deployment')
    assert.deepEqual(saved.draft.packDeployment, plan)
    assert.equal(plan.mods.length, 1)
    assert.equal(plan.mods[0].sha256, digest(await fs.readFile(fixture)))
  } else assert.equal(saved.draft.dependencies[0].sha256, digest(await fs.readFile(fixture)))
  await page.getByText('隔离命令场景', { exact: true }).click()
  await page.getByText('隔离命令场景', { exact: true }).click()
  await button('运行已保存场景').waitFor()
  if (!deployPack) assert.equal(await page.getByLabel('命令 2', { exact: true }).inputValue(), 'say OPPO_FABRIC_STEP_TWO')
  await button('运行已保存场景').click()
  await button('取消', page.getByRole('alertdialog')).click()
  assert.equal((await query('game_server')).sessionId, undefined)
  const stop = async () => {
    const state = await query('game_server')
    if (state.sessionId && ['preparing', 'starting', 'running', 'stopping'].includes(state.stage)) await task('server_stop', { sessionId: state.sessionId })
  }
  report.budget = await measure('modmind-fabric-isolated-scenario', async () => {
    await button('运行已保存场景').click()
    await button('接受并运行选中的模组', page.getByRole('alertdialog')).click()
    if (expectLowHeat) {
      const deadline = Date.now() + 24000
      do {
        const current = await query('game_server')
        if (current.sessionId) {
          const argv = (await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])).split(/\r?\n/)
            .find(line => line.includes('-Dmodmind.mobile.serverSession=' + current.sessionId))
          if (argv) {
            for (const argument of ['-XX:ActiveProcessorCount=1', '-XX:CICompilerCount=1', '-XX:TieredStopAtLevel=1', '-XX:+UseSerialGC']) {
              assert.ok(argv.includes(argument), 'Android Fabric JVM missing ' + argument)
            }
            report.androidJavaArgumentsVerified = true
            break
          }
          if (current.stage === 'error' || current.stage === 'stopped') break
        }
        await delay(400)
      } while (Date.now() < deadline)
      assert.ok(report.androidJavaArgumentsVerified, 'Android Fabric JVM arguments were not observed')
    }
    await page.getByText('本次服务端场景通过', { exact: true }).waitFor({ timeout: 145000 })
    const state = await query('game_server')
    const jobs = (await phoneRpc('job', { operation: 'list', ...scope })).jobs
    const result = jobs.find(job => job.title === '运行隔离服务端场景').result
    assert.equal(result.revision, saved.revision)
    assert.equal(result.cleaned, true)
    assert.equal(result.steps.length, deployPack ? 1 : 2)
    assert.equal(state.stage, 'stopped')
    assert.ok(state.readyAt)
    assert.ok(state.logs.some(line => line.text.includes('MODMIND_FABRIC_INITIALIZER_OK')))
    if (deployPack) {
      assert.deepEqual(result.deployedPack, state.deployedPack)
      assert.equal(result.deployedPack.revision, saved.draft.packRevision)
      assert.equal(result.deployedPack.copiedJars, 1)
      assert.equal(result.deployedPack.reusedJars, 0)
      assert.equal(result.deployedPack.copiedJarBytes, saved.draft.packDeployment.jarBytes)
      const sha = saved.draft.packDeployment.mods[0].sha256
      const cached = 'files/home/.modmind-mobile/game-server/pack-deploy/' + project.id + '/' + sha + '.jar'
      assert.ok((await command(['shell', 'run-as', 'dev.modmind', 'sha256sum', cached])).startsWith(sha + ' '))
      await page.getByText('本次整合包部署', { exact: true }).click()
    }
    const processes = await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])
    assert.ok(!processes.includes('-Dmodmind.mobile.serverSession=' + result.sessionId))
    const files = await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])
    assert.ok(!files.includes('session-' + result.sessionId))
    await page.screenshot({ path: path.join(out, 'scenario.png'), timeout: 12000 })
    return { sessionId: result.sessionId, revision: result.revision, steps: result.steps.length, ...(deployPack ? { deployedPack: result.deployedPack } : {}) }
  }, { durationMs: 155000, intervalMs: 2500, stop })
  pass(deployPack ? '真机使用整合包清单、真实 Fabric 模组和数据包回执、缓存哈希与清理'
    : '真机可编辑场景保存和重开回读、真实 Fabric 初始化与两步断言、同次清理')

  if (!deployPack) {
    await page.getByText('服务端模组清单', { exact: true }).click()
    await button('构建服务端包').click()
    report.archiveBudget = await measure('modmind-fabric-server-pack', async () => {
      await button('构建 ZIP', page.getByRole('alertdialog')).click()
      await page.getByText('已回读校验的服务端 ZIP', { exact: false }).waitFor({ timeout: 60000 })
    }, { durationMs: 65000, intervalMs: 1750, stop: async () => {
      const { jobs } = await phoneRpc('job', { operation: 'list', ...scope })
      const job = jobs.find(value => value.title === '构建服务端包' && value.status === 'running')
      if (job) await phoneRpc('job', { operation: 'cancel', ...scope, jobId: job.id })
    } })
    const { jobs } = await phoneRpc('job', { operation: 'list', ...scope })
    const result = jobs.find(job => job.title === '构建服务端包').result
    const response = await api('/artifact/' + result.artifact.id, {})
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(digest(bytes), result.artifact.sha256)
    const files = await readZip(bytes)
    assert.ok(files.has('mods/probe.jar') && files.has('runtime/lib/fabric-loader-0.19.3.jar'))
    assert.ok([...files.keys()].some(file => file.startsWith('world/datapacks/') && file.endsWith('/pack.mcmeta')))
    assert.ok(!files.has('server.jar'))
    const manifest = JSON.parse(String(files.get('modmind-server-pack.json')))
    for (const file of manifest.files) {
      assert.equal(files.get(file.path).length, file.bytes)
      assert.equal(digest(files.get(file.path)), file.sha256)
    }
    report.archive = { ...result, externalCore: manifest.externalCore, verifiedEntries: manifest.files.length }
    await page.screenshot({ path: path.join(out, 'archive.png'), timeout: 12000 })
    pass('真机构建服务端包、清单和完整 ZIP 逐条哈希回读')
  }
  assert.deepEqual(errors, [])

  await projectRpc('delete', { confirmed: true })
  const recycled = (await phoneRpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === project.id)
  if (recycled) await phoneRpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
  if (deployPack) {
    const list = await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server/pack-deploy'])
    assert.ok(!list.split(/\s+/).includes(project.id))
  }
  report.passed = true
} catch (error) {
  report.failure = error.message
  if (project) {
    const scope = { projectId: project.id }
    report.retainedFixture = project.id
    const jobs = (await phoneRpc('job', { ...scope, operation: 'list' }).catch(() => ({}))).jobs ?? []
    for (const job of jobs.filter(job => job.status === 'running')) await phoneRpc('job', { ...scope, operation: 'cancel', jobId: job.id }).catch(() => {})
    const state = await phoneRpc('query', { ...scope, operation: 'game_server' }).catch(() => undefined)
    if (state?.sessionId && ['preparing', 'starting', 'running', 'stopping'].includes(state.stage)) {
      await phoneRpc('task', { ...scope, operation: 'server_stop', sessionId: state.sessionId }).catch(() => {})
    }
    if (state) await fs.writeFile(path.join(out, 'failure-state.json'), JSON.stringify(state, null, 2))
  }
  throw error
} finally {
  if (attached && prior) await attached.page.evaluate(previous => {
    for (const [key, value] of [['modmind.mobile.project', previous.project], ['modmind.mobile.surface', previous.surface]]) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  }, prior).catch(() => {})
  await attached?.close().catch(() => {})
  const cleanup = await closeHostProxy()
  if (cleanup.length) { report.cleanup = cleanup; report.passed = false }
  await fs.writeFile(path.join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n')
  if (cleanup.length) throw Error(cleanup.join('；'))
}
