import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { parse as parseToml } from 'smol-toml'
import yauzl from 'yauzl'
import yazl from 'yazl'

const mobile = path.resolve(import.meta.dirname, '..'), repo = path.dirname(mobile)
const javaHome = process.env.JAVA_HOME
const neoForge = process.argv.includes('--neoforge')
const forge = process.argv.includes('--forge')
const toml = forge || neoForge
const loader = neoForge ? 'neoforge' : forge ? 'forge' : 'quilt', label = neoForge ? 'NeoForge' : forge ? 'Forge' : 'Quilt'
const minecraftVersion = neoForge ? '1.21.1' : '1.20.1', javaTarget = neoForge ? 21 : 17
const loaderVersion = neoForge ? '21.1.244' : forge ? '1.20.1-47.4.0' : '0.27.1'
const gradleVersion = neoForge ? '9.2.1' : forge ? '8.12.1' : '8.9'
const namespace = `${loader}_mobile_fixture`
const cacheVariable = `MODMIND_${loader.toUpperCase()}_GRADLE_CACHE`
const dependencyCache = process.env[cacheVariable]
const baselineSha256 = process.env[`MODMIND_${loader.toUpperCase()}_DEFAULT_JAR_SHA256`]
const uiOnly = process.argv.includes('--ui-only')
const offlineOnly = process.argv.includes('--offline-only')
const preparationOnly = process.argv.includes('--preparation-only')
const offlineProxyOnly = process.argv.includes('--offline-proxy-only')
assert.ok(!offlineProxyOnly || neoForge, '--offline-proxy-only requires --neoforge')
assert.ok(javaHome && (uiOnly || dependencyCache), `Set JAVA_HOME to Java 21 and ${cacheVariable} to the ${label} dependency cache`)
// Loader-matrix fixtures may keep dependency artifacts in Gradle's shared read-only cache.
// Keep GRADLE_RO_DEP_CACHE from the caller so this run can read those artifacts without modifying them.
const output = path.join(mobile, 'test-results', `${loader}-mobile-build-host`, String(Date.now()))
const scratch = path.join(output, 'workspace')
const root = path.join(scratch, 'data'), runtime = path.join(scratch, 'runtime'), gradleHome = path.join(scratch, 'gradle')
await fs.mkdir(runtime, { recursive: true })
const token = randomBytes(32).toString('hex'), checks = [], buildResults = [], children = []
const pass = label => { checks.push(label); console.log('PASS ' + label) }
const hash = value => createHash('sha256').update(value).digest('hex')
let backend, failure
const until = async (check, ms = 60_000) => {
  const deadline = Date.now() + ms
  do { const result = await check(); if (result) return result; await delay(500) } while (Date.now() < deadline)
  throw Error('Task did not reach a final state in time')
}
const unzip = async (bytes, names) => new Promise((resolve, reject) => {
  yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
    if (error) return reject(error)
    const entries = new Map()
    zip.on('error', reject); zip.on('end', () => resolve(entries))
    zip.on('entry', entry => {
      if (entry.fileName.endsWith('/') || names && !names.includes(entry.fileName)) return zip.readEntry()
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error)
        try {
          const parts = []
          for await (const chunk of stream) parts.push(chunk)
          entries.set(entry.fileName, Buffer.concat(parts)); zip.readEntry()
        } catch (reason) { reject(reason) }
      })
    })
    zip.readEntry()
  })
})

async function verifyMobile(rpc) {
  const { build: vite } = await import('vite'), { default: react } = await import('@vitejs/plugin-react')
  const { chromium } = await import('playwright'), webRoot = path.join(scratch, 'web')
  await vite({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'error', build: { outDir: webRoot } })
  const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }
  const web = http.createServer(async (request, response) => {
    try {
      const file = path.resolve(webRoot, new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html')
      if (!file.startsWith(webRoot + path.sep)) throw Error('Outside test build')
      response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }).end(await fs.readFile(file))
    } catch { if (!response.headersSent) response.writeHead(404); response.end() }
  })
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
  let browser
  try {
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('__androidFixture', (method, input) => method === 'rpc' ? rpc(input.action, input.input) : { connected: true, bundled: true })
    await page.addInitScript(() => {
      window.ModMindNative = { invoke(key, method, input) {
        window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(key, { ok: true, value }), error => window.__modmindReply(key, { ok: false, error: { message: error.message } }))
      } }
    })
    const button = name => page.getByRole('button', { name, exact: true })
    await page.goto('http://127.0.0.1:' + web.address().port)
    await button('新建项目').tap()
    const dialog = page.getByRole('dialog', { name: '新建项目' })
    await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill(`${label} ${minecraftVersion} 验收`)
    await dialog.getByRole('textbox', { name: '项目标识', exact: true }).fill(namespace)
    const select = dialog.getByRole('combobox', { name: 'Minecraft 版本' })
    assert.equal(await select.inputValue(), '1.21.1')
    await select.selectOption(`${loader}-${minecraftVersion}`)
    await select.focus()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.screenshot({ path: path.join(output, `${loader}-create-320.png`) })
    await button('创建项目').tap()
    await button('当前项目').getByText(minecraftVersion, { exact: true }).waitFor()
    const { projects } = await rpc('query', { operation: 'projects' })
    assert.equal(projects[0].loader, loader)
    await button('当前项目').tap()
    await button('管理项目 ' + projects[0].name).tap()
    await page.getByText('Java 运行环境', { exact: true }).tap()
    await page.getByText(`JDK 21 起 · 游戏目标 Java ${javaTarget}`, { exact: true }).waitFor()
    if (neoForge) await page.getByText('首次构建需联网准备 Minecraft 编译依赖。', { exact: false }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(output, `${loader}-java-320.png`) })
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    web.closeAllConnections()
    await new Promise(resolve => web.close(resolve))
  }
}

try {
  const distribution = `wrapper/dists/gradle-${gradleVersion}-bin`
  const cachePaths = ['caches/modules-2', `caches/${neoForge ? 'neoformruntime' : forge ? 'forge_gradle' : 'quilt-loom'}`]
  const caches = uiOnly ? [] : [[path.join(process.env.MODMIND_GRADLE_DIST_HOME || (neoForge ? dependencyCache : path.join(os.homedir(), '.gradle')), distribution), distribution],
    ...cachePaths.map(relative => [path.join(dependencyCache, relative), relative])]
  for (const [from, relative] of caches) {
    const destination = path.join(gradleHome, relative)
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.cp(from, destination, { recursive: true, preserveTimestamps: true, filter: file => !/\.(?:lock|lck|part)$/i.test(file) })
  }
  for (const file of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', file), path.join(runtime, file))
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  const probe = net.createServer()
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve))
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const server = path.join(runtime, 'server.mjs')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: server, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'] })
  const { startMobileServer } = await import(pathToFileURL(server))
  backend = await startMobileServer({ root, runtime, gradleHome, javaHome, token, port, androidRuntime: true })
  const request = (route, options) => fetch('http://127.0.0.1:' + port + route, { ...options, headers: { 'x-modmind-token': token, ...options?.headers }, signal: AbortSignal.timeout(60_000) })
  const rpc = async (action, input, status = 200) => {
    const response = await request('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  const mcp = async projectId => {
    const session = await rpc('session', { projectId, readOnly: false })
    const child = spawn(process.execPath, [path.join(runtime, 'mcp-server.mjs')], { env: { ...process.env, MODMIND_BRIDGE_CONFIG: session.configFile }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    children.push(child)
    let next = 0
    const pending = new Map()
    readline.createInterface({ input: child.stdout }).on('line', line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply) })
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error('MCP timed out')) }, 60_000)
      pending.set(id, reply => { clearTimeout(timer); pending.delete(id); reply.error ? reject(Error(reply.error.message)) : resolve(reply.result) })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
    await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: `mobile-${loader}-proof`, version: '1' } })
    assert.ok((await send('tools/list', {})).tools.find(tool => tool.name === 'modmind_mobile_task').description.includes(`${label} ${minecraftVersion}`))
    return async (tool, input) => {
      const result = await send('tools/call', { name: 'modmind_mobile_' + tool, arguments: input })
      assert.ok(!result.isError, JSON.stringify(result))
      return JSON.parse(result.content[0].text)
    }
  }
  const settings = await rpc('settings', { operation: 'read' })
  await rpc('settings', { operation: 'save', revision: settings.revision, patch: { approvalMode: 'managed', gradleDownloadSource: 'official' } })
  if (uiOnly) {
    await verifyMobile(rpc)
    pass(`320px Chromium 新建 ${label} ${minecraftVersion}，Java 配置回读构建 21 和目标 ${javaTarget}`)
  } else {
    const jarDescriptor = neoForge ? 'META-INF/neoforge.mods.toml' : forge ? 'META-INF/mods.toml' : 'quilt.mod.json'
    const descriptor = `src/main/resources/${jarDescriptor}`, source = `src/main/java/dev/modmind/${namespace}/ModMindEntry.java`
    const options = { name: `${label} ${minecraftVersion} 验收`, namespace, kind: 'mod', loader }
    const generated = await rpc('create', options)
    assert.equal(generated.minecraftVersion, minecraftVersion)
    assert.equal(generated.loader, loader)
    assert.equal((await rpc('create', { ...options, minecraftVersion: neoForge ? '1.20.1' : '1.21.1' }, 400)).error.code, 'BUILD_TARGET')
    assert.equal((await rpc('create', { ...options, kind: 'modpack' }, 400)).error.code, 'BUILD_TARGET')
    const read = (projectId, relative) => rpc('query', { operation: 'read', projectId, path: relative })
    const properties = await read(generated.id, 'gradle.properties')
    await rpc('write', { operation: 'save', projectId: generated.id, path: 'gradle.properties', revision: properties.revision, content: properties.content.replace('org.gradle.caching=true', 'org.gradle.caching=false') })
    const inputFiles = ['build.gradle', 'settings.gradle', 'gradle.properties', descriptor, source]
    const wrapper = 'gradle/wrapper/gradle-wrapper.properties'
    const original = Object.fromEntries(await Promise.all(inputFiles.map(async file => [file, (await read(generated.id, file)).content])))
    original[wrapper] = await fs.readFile(path.join(root, 'projects', generated.id, wrapper), 'utf8')
    assert.ok(original['build.gradle'].includes(`options.release = ${javaTarget}`))
    if (neoForge) assert.match(original['build.gradle'], /toolchain\.languageVersion = JavaLanguageVersion\.of\(21\)/)
    else assert.doesNotMatch(original['build.gradle'], /toolchain\.languageVersion/)
    const importZip = async (original, suffix) => {
      const zip = new yazl.ZipFile()
      for (const [relative, content] of Object.entries(original)) zip.addBuffer(Buffer.from(content), `${loader}-project/` + relative)
      zip.end()
      const parts = []
      for await (const chunk of zip.outputStream) parts.push(chunk)
      const response = await request(`/import-project?name=${loader}-project.zip`, { method: 'POST', body: Buffer.concat(parts) })
      const preview = await response.json()
      assert.ok(response.ok, JSON.stringify(preview))
      assert.equal(preview.loaderVersion, loaderVersion)
      assert.equal(preview.minecraftVersion, minecraftVersion)
      assert.equal(preview.loader, loader)
      const job = await rpc('project', { operation: 'import_start', ticket: preview.id, name: `${label} ZIP ${suffix}` })
      const complete = await until(async () => { const state = await rpc('job', { operation: 'status', jobId: job.id }); return state.status !== 'running' && state })
      assert.equal(complete.status, 'completed', JSON.stringify(complete))
      const project = complete.result.project
      for (const [relative, content] of Object.entries(original)) {
        assert.equal(hash(await fs.readFile(path.join(root, 'projects', project.id, relative))), hash(content), relative)
      }
      return project
    }
    const imported = await importZip(original, 'JDK21')
    const olderBuild = neoForge ? original['build.gradle'].replace('JavaLanguageVersion.of(21)', 'JavaLanguageVersion.of(17)')
      : original['build.gradle'].replace('java {\n', 'java {\n    toolchain.languageVersion = JavaLanguageVersion.of(17)\n')
    const older = await importZip({ ...original, 'build.gradle': olderBuild }, 'JDK17')
    const rejected = await rpc('task', { operation: 'build', projectId: older.id, offline: true }, 400)
    assert.equal(rejected.error.code, 'BUILD_TOOLCHAIN')
    const unsupported = neoForge ? '自定义 NeoForge' : '固定使用 JDK 17'
    assert.ok(rejected.error.message.includes(unsupported))
    const olderMatrix = await rpc('query', { operation: 'test_matrix', projectId: older.id })
    assert.equal(olderMatrix.rows.find(row => row.target === 'build').status, 'unsupported')
    assert.equal((await rpc('query', { operation: 'tasks', projectId: older.id })).tasks.length, 0)
    const roles = await rpc('query', { operation: 'java_roles', projectId: imported.id })
    assert.equal(roles.runtime.major, 21)
    assert.equal(roles.build.minimumMajor, 21)
    assert.equal(roles.build.targetMajor, javaTarget)
    assert.deepEqual(roles.build.preparation.distribution, { version: gradleVersion, variant: 'bin', host: 'mirrors.huaweicloud.com', sha256Pinned: true, ready: true })
    const cachedMinecraftFile = path.join(gradleHome, `caches/neoformruntime/artifacts/minecraft_${minecraftVersion}_client_mappings.txt`)
    const heldMinecraftFile = cachedMinecraftFile + '.hold'
    if (neoForge) {
      assert.equal(roles.build.preparation.neoForge.officialInputsCached, true)
      await fs.rename(cachedMinecraftFile, heldMinecraftFile)
      try {
        const cold = await rpc('query', { operation: 'build_preparation', projectId: generated.id })
        assert.equal(cold.neoForge.officialInputsCached, false)
        const result = await rpc('task', { operation: 'build', projectId: generated.id, offline: true }, 400)
        assert.equal(result.error.code, 'NEOFORGE_CACHE_MISSING')
        assert.equal((await rpc('query', { operation: 'tasks', projectId: generated.id })).tasks.length, 0)
      } finally { await fs.rename(heldMinecraftFile, cachedMinecraftFile) }
      pass('NeoForge 冷离线返回编译依赖提示，未启动构建')
    }
    for (const [project, targetStatus] of [[generated, 'passed'], [older, 'warning']]) {
      const job = await rpc('project', { operation: 'check', projectId: project.id })
      const checked = await until(async () => { const value = await rpc('job', { operation: 'status', jobId: job.id }); return value.status !== 'running' && value })
      assert.equal(checked.status, 'completed', JSON.stringify(checked))
      const target = checked.result.checks.find(check => check.id === 'target')
      assert.equal(target.status, targetStatus)
      assert.ok(target.detail.includes(targetStatus === 'passed' ? `${label} ${minecraftVersion}` : unsupported))
    }
    pass('受管新建、可构建 ZIP 和固定 JDK 17 ZIP 的静态检查已验证，导入源文件字节一致')

    for (const [project, offline] of preparationOnly || offlineProxyOnly ? [] : [[generated, offlineOnly], [imported, true]]) {
      const tool = await mcp(project.id)
      const task = await tool('task', { operation: 'build', offline })
      const ended = await until(async () => (await rpc('query', { operation: 'tasks', projectId: project.id })).tasks.find(value => value.id === task.id && value.status !== 'running'), 600_000)
      const log = await tool('query', { operation: 'task_log', taskId: task.id })
      await fs.writeFile(path.join(output, task.id + '-log.json'), JSON.stringify({ ended, log }, null, 2))
      assert.equal(ended.status, 'completed', log.content)
      assert.match(log.content, /> Task :compileJava\s*\r?\n/)
      if (neoForge) {
        assert.match(log.content, /> Task :createMinecraftArtifacts\s*\r?\n/)
        assert.match(log.content, /(?:REUSE Used cache of|DONE +Completed) recompile/)
      } else if (forge) assert.match(log.content, /> Task :reobfJar\s*\r?\n/)
      else {
        assert.match(log.content, /Quilt Loom: 1\.7\.4/)
        assert.doesNotMatch(log.content, /:remapping sources/)
      }
      const artifact = ended.artifacts.find(value => value.name.endsWith('.jar'))
      assert.ok(artifact)
      const response = await request('/artifact/' + artifact.id)
      assert.ok(response.ok)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(hash(bytes), artifact.sha256)
      if (baselineSha256) assert.equal(artifact.sha256, baselineSha256)
      const entry = `dev/modmind/${namespace}/ModMindEntry.class`
      const archive = await unzip(bytes, toml ? undefined : [jarDescriptor, entry])
      const rawManifest = archive.get(jarDescriptor).toString('utf8')
      const manifest = toml ? parseToml(rawManifest) : JSON.parse(rawManifest).quilt_loader
      const classMajor = archive.get(entry).readUInt16BE(6)
      assert.equal(classMajor, javaTarget + 44)
      if (toml) {
        if (forge) {
          assert.equal(manifest.modLoader, 'javafml')
          assert.equal(manifest.loaderVersion, '[47,)')
        }
        assert.equal(manifest.mods[0].modId, namespace)
        assert.equal(manifest.mods[0].version, '0.1.0')
        const deps = manifest.dependencies[namespace]
        assert.equal(deps.find(item => item.modId === 'minecraft').versionRange, `[${minecraftVersion}]`)
        if (neoForge) assert.equal(deps.find(item => item.modId === 'neoforge').versionRange, `[${loaderVersion},)`)
      } else {
        assert.equal(manifest.id, namespace)
        assert.equal(manifest.version, '0.1.0')
        assert.ok(manifest.entrypoints.init.includes(entry.replaceAll('/', '.').replace(/\.class$/, '')))
        assert.equal(manifest.depends.find(item => item.id === 'minecraft').versions, minecraftVersion)
      }
      const matrix = await tool('query', { operation: 'test_matrix' })
      assert.equal(matrix.rows.find(row => row.target === 'build').status, 'passed')
      assert.equal(matrix.rows.find(row => row.target === 'gametest').status, 'unsupported')
      const fileHashes = toml ? Object.fromEntries([...archive].map(([name, content]) => [name, hash(content)])) : undefined
      buildResults.push({ offline, taskId: task.id, artifact, classMajor, manifest, fileHashes, buildJava: roles.runtime.version })
      pass(`真实 ${label} Gradle ${gradleVersion} ${project.id === imported.id ? 'ZIP 导入' : '受管新建'}${offline ? '离线' : '联网模式'}构建与 MCP 回读`)
    }
    if (buildResults.length) {
      // Forge-family builds may preserve ZIP times, so compare every payload by name.
      if (toml) assert.deepEqual(buildResults[0].fileHashes, buildResults[1].fileHashes)
      else assert.equal(buildResults[0].artifact.sha256, buildResults[1].artifact.sha256)
    }
    if (offlineProxyOnly) {
      const tool = await mcp(generated.id)
      const task = await tool('task', { operation: 'build', offline: true })
      // Simulate cache eviction after the admission check and before NeoFormRuntime reads the file.
      await fs.rename(cachedMinecraftFile, heldMinecraftFile)
      try {
        const ended = await until(async () => (await rpc('query', { operation: 'tasks', projectId: generated.id })).tasks.find(value => value.id === task.id && value.status !== 'running'), 180_000)
        const log = await tool('query', { operation: 'task_log', taskId: task.id })
        await fs.writeFile(path.join(output, task.id + '-log.json'), JSON.stringify({ ended, log }, null, 2))
        assert.equal(ended.status, 'failed')
        assert.equal(ended.artifacts.length, 0)
        assert.match(ended.error, /NeoForge 离线依赖未准备完整/)
        assert.match(log.content, /403/)
        pass('NeoFormRuntime 在离线任务中尝试补缺时收到本机 403，无产物发布')
      } finally { await fs.rename(heldMinecraftFile, cachedMinecraftFile) }
    }
  }
} catch (error) {
  failure = error.message
  throw error
} finally {
  for (const child of children) child.kill()
  await backend?.closeRuntime()
  if (backend) await new Promise(resolve => { backend.server.closeAllConnections(); backend.server.close(resolve) })
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ checks, buildResults, baselineSha256, failure, isolatedBuildRoot: scratch }, null, 2))
  console.log(output)
}
