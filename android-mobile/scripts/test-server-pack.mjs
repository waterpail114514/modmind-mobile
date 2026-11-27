import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import yazl from 'yazl'
import yauzl from 'yauzl'
import { fabricFixture } from './fixtures/game-server-fabric.mjs'
import { openConnectProxy } from './fixtures/phone-connect-proxy.mjs'

const mobile = path.resolve(import.meta.dirname, '..')
const fabric = process.argv.includes('--fabric')
const observe = process.argv.includes('--observe')
const scenarioLifecycle = process.argv.includes('--scenario-lifecycle')
const testControl = process.argv.includes('--control')
const gameTest = process.argv.includes('--gametest')
const legacyProtocolTest = process.argv.includes('--protocol-763')
const protocolTest = legacyProtocolTest || process.argv.includes('--protocol')
const vanillaVersions = process.argv.includes('--vanilla-versions')
const deployBuild = gameTest || process.argv.includes('--deploy-build')
const deployBrowser = process.argv.includes('--deploy-browser')
const deployPack = process.argv.includes('--deploy-pack')
const paperBrowser = process.argv.includes('--paper-browser')
const spigotProject = process.argv.includes('--spigot-local-api')
const paperProject = paperBrowser || spigotProject || process.argv.includes('--paper-project')
const paperProxy = process.argv.includes('--paper-proxy')
const paperOffline = process.argv.includes('--paper-offline')
const paperRun = process.argv.includes('--paper-run')
const paperCold = process.argv.includes('--paper-cold')
const paperNegative = process.argv.includes('--paper-negative')
const paperLocalApi = spigotProject || process.argv.includes('--paper-local-api')
const paperProof = path.join(mobile, 'test-results/game-server-host/paper')
const javaHome = process.env.MODMIND_TEST_JAVA_HOME
const core = process.env.MODMIND_TEST_SERVER_JAR ?? path.join(mobile, 'test-results/b00/downloads/server-1.21.1.jar')
const core1201 = process.env.MODMIND_TEST_SERVER_JAR_1201 ?? path.join(mobile, 'test-results/b00/downloads/server-1.20.1.jar')
const protocolAsset = JSON.parse(await fs.readFile(path.join(mobile, 'vendor/game-protocol/manifest.json'), 'utf8')).asset
const bundle = await build({
  entryPoints: [path.join(mobile, 'backend/serverPack.ts')], bundle: true, platform: 'node', format: 'esm', write: false,
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)})` }
})
const { MobileServerPack } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const temporary = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temporary, 'modmind-server-pack-'))
const createdAt = new Date().toISOString()
const project = id => ({ id, path: path.join(root, id), name: 'Fixture', namespace: 'fixture', kind: 'modpack', loader: 'fabric', minecraftVersion: '1.21.1', loaderVersion: '0.19.3', createdAt })
const first = project(randomUUID())
const second = project(randomUUID())
const workspace = {
  options: { root },
  async project(id) {
    const result = [first, second].find(candidate => candidate.id === id)
    if (!result) throw Error('project does not exist')
    return result
  }
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const names = rows => rows.map(row => row.fileName).sort()

async function checkScenarioUi(project, rpc, inspect, screenshot, section = '隔离命令场景', toolLabel = '本地服务端') {
  const { build: buildWeb, preview } = await import('vite')
  const react = (await import('@vitejs/plugin-react')).default
  const require = createRequire(path.join(mobile, '../package.json'))
  const { chromium } = require('playwright')
  const webRoot = path.join(root, 'deploy-web')
  const aliases = Object.fromEntries(['react', 'react-dom', 'lucide-react']
    .map(name => [name, path.join(mobile, '../node_modules', name)]))
  await buildWeb({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'warn',
    resolve: { alias: aliases }, build: { outDir: webRoot, emptyOutDir: false, chunkSizeWarningLimit: 700 } })
  const web = await preview({ root: mobile, configFile: false, build: { outDir: webRoot },
    preview: { port: 0, host: '127.0.0.1' }, logLevel: 'warn' })
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 320, height: 716 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('__androidFixture', (method, input) => {
      if (method === 'rpc') return rpc(input.action, input.input)
      if (['connect', 'environment'].includes(method)) return { connected: true, bundled: true, version: 'fixture' }
      return {}
    })
    await page.addInitScript(id => {
      localStorage.setItem('modmind.mobile.project', id)
      localStorage.setItem('modmind.mobile.surface', 'workspace')
      window.ModMindNative = { invoke(call, method, input) {
        void window.__androidFixture(method, JSON.parse(input)).then(
          value => window.__modmindReply(call, { ok: true, value }),
          error => window.__modmindReply(call, { ok: false, error: { message: error.message } })
        )
      } }
    }, project.id)
    await page.goto('http://127.0.0.1:' + web.httpServer.address().port)
    const button = name => page.getByRole('button', { name, exact: true })
    await button('添加项目内容').click()
    await button(toolLabel).click()
    await page.getByText(section, { exact: true }).click()
    await inspect(page)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    const output = path.join(mobile, 'test-results/game-server-host')
    await fs.mkdir(output, { recursive: true })
    await page.screenshot({ path: path.join(output, screenshot) })
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    await new Promise(resolve => web.httpServer.close(resolve))
  }
}

async function readZip(file, destination, select = () => true) {
  await fs.mkdir(destination)
  const zip = await new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, validateEntrySizes: true },
    (error, value) => error ? reject(error) : resolve(value)))
  const names = []
  try {
    await new Promise((resolve, reject) => {
      zip.on('error', reject)
      zip.on('end', resolve)
      zip.on('entry', entry => void (async () => {
        if (!select(entry.fileName)) { zip.readEntry(); return }
        assert.ok(!path.isAbsolute(entry.fileName) && !entry.fileName.split('/').some(part => !part || part === '..'))
        const file = path.join(destination, entry.fileName)
        await fs.mkdir(path.dirname(file), { recursive: true })
        const stream = await new Promise((resolve, reject) => zip.openReadStream(entry, (error, value) => error ? reject(error) : resolve(value)))
        await pipeline(stream, createWriteStream(file, { flags: 'wx' }))
        names.push(entry.fileName)
        zip.readEntry()
      })().catch(reject))
      zip.readEntry()
    })
  } finally { zip.close() }
  return names
}

async function launchArchive(directory) {
  const windows = process.platform === 'win32'
  const command = windows ? 'pwsh' : 'sh'
  const args = windows ? ['-NoProfile', '-File', 'start.ps1'] : ['start.sh']
  const options = { cwd: directory, env: { ...process.env, JAVA_HOME: javaHome }, windowsHide: true }
  await fs.copyFile(core, path.join(directory, 'server.jar'))
  const refused = spawnSync(command, args, { ...options, encoding: 'utf8', timeout: 30_000 })
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr + refused.stdout, /set eula=true/)
  await fs.writeFile(path.join(directory, 'eula.txt'), 'eula=true\n')
  await fs.appendFile(path.join(directory, 'server.properties'), 'server-port=0\nlevel-type=minecraft:flat\nview-distance=2\nsimulation-distance=2\n')
  const mod = path.join(directory, 'mods', 'probe.jar')
  const bytes = await fs.readFile(mod)
  await fs.writeFile(mod, Buffer.alloc(bytes.length))
  const altered = spawnSync(command, args, { ...options, encoding: 'utf8', timeout: 30_000 })
  assert.notEqual(altered.status, 0)
  assert.match(altered.stderr + altered.stdout, /mismatch|FAILED/)
  await fs.writeFile(mod, bytes)
  const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  let stopped = false
  const capture = chunk => {
    output += String(chunk)
    if (!stopped && /Done \([\d.]+s\)! For help/.test(output)) {
      stopped = true
      child.stdin.end('stop\n')
    }
  }
  child.stdout.on('data', capture)
  child.stderr.on('data', capture)
  child.stdin.on('error', () => {})
  const timer = setTimeout(() => {
    if (windows) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 })
    else child.kill('SIGKILL')
  }, 120_000)
  try {
    const [code] = await once(child, 'close')
    assert.equal(code, 0, output)
    assert.ok(stopped, output)
    assert.match(output, /MODMIND_FABRIC_INITIALIZER_OK/)
  } finally { clearTimeout(timer) }
}

async function gameTestCompilerInput(fabricCache, gameTestCache) {
  if (process.env.MODMIND_TEST_GAMETEST_MAPPED_JAR) return process.env.MODMIND_TEST_GAMETEST_MAPPED_JAR
  const isolated = path.join(root, 'gametest-compiler')
  await fs.mkdir(isolated)
  await fs.cp(gameTestCache, path.join(isolated, 'mods'), { recursive: true })
  await fs.writeFile(path.join(isolated, 'eula.txt'), 'eula=true\n')
  await fs.writeFile(path.join(isolated, 'server.properties'), 'server-ip=127.0.0.1\nonline-mode=true\n')
  const jars = (await fs.readdir(fabricCache)).filter(name => name.endsWith('.jar')).map(name => path.join(fabricCache, name))
  const java = path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
  const result = spawnSync(java, ['-Xmx1024m', '-XX:ActiveProcessorCount=2', '-Dfabric-api.gametest', '-Dfabric.gameJarPath=' + path.resolve(core),
    '-cp', jars.join(path.delimiter), 'net.fabricmc.loader.impl.launch.server.FabricServerLauncher', 'nogui'],
  { cwd: isolated, encoding: 'utf8', windowsHide: true, timeout: 150_000 })
  assert.notEqual(result.status, 0, result.stdout)
  assert.match(String(result.stderr) + String(result.stdout), /No test functions were given/)
  return path.join(isolated, '.fabric/remappedJars/minecraft-1.21.1-0.19.3/server-intermediary.jar')
}

async function jar(file, descriptor) {
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(descriptor ? JSON.stringify(descriptor) : 'fixture'), descriptor ? 'fabric.mod.json' : 'fixture.txt', { mtime: new Date('2000-01-01') })
  zip.end()
  await pipeline(zip.outputStream, createWriteStream(file))
  const bytes = await fs.readFile(file)
  return { size: bytes.length, sha256: digest(bytes) }
}

async function fixture(project) {
  await fs.mkdir(path.join(project.path, 'mods'), { recursive: true })
  const thirdParty = [
    ['common.jar', { id: 'common', version: '1.0' }],
    ['locked.jar', null],
    ['client.jar', { id: 'client', version: '1.0', environment: 'client' }],
    ['unknown.jar', null],
    ['changed.jar', { id: 'changed', version: '1.0' }],
    ['missing.jar', { id: 'missing', version: '1.0' }]
  ]
  const mods = []
  for (const [fileName, descriptor] of thirdParty) {
    const file = path.join(project.path, 'mods', fileName)
    mods.push({ fileName, ...await jar(file, descriptor), addedAt: createdAt })
    if (fileName === 'missing.jar') await fs.rm(file)
    if (fileName === 'changed.jar') await fs.writeFile(file, Buffer.alloc(mods.at(-1).size))
  }
  const module = { name: 'Local', namespace: 'local', path: 'modules/local', side: 'server', createdAt }
  const moduleRoot = path.join(project.path, module.path)
  const output = path.join(moduleRoot, '.modmind', 'mobile-module-output')
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(moduleRoot, 'build.gradle'), '')
  const local = await jar(path.join(output, 'fixture.jar'), { id: 'local', version: '1.0', environment: 'server' })
  await fs.rename(path.join(output, 'fixture.jar'), path.join(output, local.sha256 + '.jar'))
  await fs.writeFile(path.join(output, 'current.json'), JSON.stringify({ ...local, environment: 'server' }))
  await fs.writeFile(path.join(project.path, 'modmind.pack.json'), JSON.stringify({
    version: 1, name: project.name, minecraftVersion: project.minecraftVersion, loader: project.loader, mods, modules: [module]
  }))
  const locked = mods.filter(mod => ['locked.jar', 'client.jar'].includes(mod.fileName)).map(mod => ({
    ...mod, provider: 'modrinth', projectId: mod.fileName, versionId: 'fixture', versionName: 'Fixture', side: 'server', sources: [], installedAt: createdAt
  }))
  await fs.writeFile(path.join(project.path, 'modmind.modpack.lock.json'), JSON.stringify({
    version: 1, minecraftVersion: project.minecraftVersion, loader: project.loader, generatedAt: createdAt, mods: locked
  }))
}

function startMcp(script, configFile) {
  const client = spawn(process.execPath, [script], { env: { ...process.env, MODMIND_BRIDGE_CONFIG: configFile }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  const exit = once(client, 'close')
  const reader = readline.createInterface({ input: client.stdout })
  let nextId = 0
  const pending = new Map()
  reader.on('line', line => {
    const reply = JSON.parse(line)
    pending.get(reply.id)?.(reply)
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timeout = setTimeout(() => { pending.delete(id); reject(Error('MCP timed out for ' + method)) }, 10_000)
    pending.set(id, reply => {
      clearTimeout(timeout)
      pending.delete(id)
      if (reply.error) reject(Error(JSON.stringify(reply.error)))
      else resolve(reply.result)
    })
    client.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  return {
    request,
    async close() { reader.close(); client.kill(); await exit }
  }
}

async function testMcp() {
  const runtime = path.join(root, 'mcp-runtime')
  const appRoot = path.join(root, 'mcp-app')
  await fs.mkdir(runtime)
  await fs.mkdir(appRoot)
  const script = path.join(runtime, 'mcp-server.mjs')
  const entry = path.join(runtime, 'server.mjs')
  await Promise.all([
    build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: entry, bundle: true, platform: 'node', format: 'esm',
      external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'],
      banner: { js: `import { createRequire as __testRequire } from 'node:module'; const require = __testRequire(${JSON.stringify(import.meta.url)})` } }),
    fs.copyFile(path.join(mobile, '../modmind-mcp-open-source/src/mcp-server.mjs'), script),
    ...(protocolTest ? [fs.copyFile(path.join(mobile, 'vendor/game-protocol/probe.cjs'), path.join(runtime, protocolAsset))] : []),
    paperProject ? Promise.resolve().then(() => {
      const ai = spawnSync(process.execPath, [path.join(mobile, 'scripts/prepare-desktop-ai.mjs'), runtime], { encoding: 'utf8', timeout: 30_000 })
      assert.equal(ai.status, 0, ai.stderr)
    }) : fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}'),
    ...(paperProject ? ['gradlew', 'gradle-wrapper.jar'].map(name => fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper', name), path.join(runtime, name))) : []),
    fs.writeFile(path.join(appRoot, 'preferences.json'), JSON.stringify({ approvalMode: 'manual' }))
  ])
  const { startMobileServer } = await import(pathToFileURL(entry).href)
  const listener = net.createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  const token = digest(randomUUID())
  const gradleHome = paperProject && !paperBrowser ? path.join(paperProof, paperLocalApi ? 'gradle-fixture-cache' : 'gradle-cache') : path.join(appRoot, 'gradle')
  const backend = await startMobileServer({ root: appRoot, runtime, gradleHome, token, port, javaHome })
  const clients = []
  let pluginProxy
  const rpc = async (action, input, timeout = 5000) => {
    const response = await fetch('http://127.0.0.1:' + port + '/rpc', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token },
      body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(timeout)
    })
    const payload = await response.json()
    assert.ok(response.ok, JSON.stringify(payload))
    return payload
  }
  const client = async (readOnly, projectId = first.id) => {
    const session = await rpc('session', { projectId, readOnly })
    const mcp = startMcp(script, session.configFile)
    clients.push(mcp)
    await mcp.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'server-pack-test', version: '1' } })
    const { tools } = await mcp.request('tools/list', {})
    const definition = tools.find(tool => tool.name === 'modmind_mobile_project')
    assert.match(JSON.stringify(definition?.inputSchema), /server_pack_preview/)
    assert.match(JSON.stringify(tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /ci_workflow/)
    assert.match(JSON.stringify(tools.find(tool => tool.name === 'modmind_mobile_query')?.inputSchema), /server_observe/)
    const taskTool = tools.find(tool => tool.name === 'modmind_mobile_task')
    if (readOnly) assert.equal(taskTool, undefined)
    else assert.match(JSON.stringify(taskTool?.inputSchema), /server_run_isolated/)
    return (input, domain = 'project') => mcp.request('tools/call', { name: 'modmind_mobile_' + domain, arguments: input })
  }
  const contents = reply => reply.content.find(row => row.type === 'text').text
  const success = reply => { assert.ok(!reply.isError, contents(reply)); return JSON.parse(contents(reply)) }
  const denied = (reply, code) => { assert.equal(reply.isError, true); assert.match(contents(reply), new RegExp(code)) }
  async function approved(projectId, operation, title) {
    const pending = operation()
    const deadline = Date.now() + 3000
    let approval
    while (!approval && Date.now() < deadline) {
      approval = (await rpc('settings', { operation: 'approvals' })).pending.find(item => item.projectId === projectId && item.title === title)
      if (!approval) await delay(50)
    }
    assert.ok(approval, title + ' must ask approval')
    await rpc('settings', { operation: 'decide', id: approval.id, allow: true })
    return success(await pending)
  }
  async function terminalJob(readJob) {
    const deadline = Date.now() + 155000
    while (Date.now() < deadline) {
      const state = await readJob()
      if (state.status !== 'running') return state
      await delay(200)
    }
    assert.fail('Job timed out')
  }
  async function seedGradle() {
    const url = 'https://services.gradle.org/distributions/gradle-8.12.1-bin.zip'
    const key = BigInt('0x' + createHash('md5').update(url).digest('hex')).toString(36)
    const distribution = path.join('wrapper', 'dists', 'gradle-8.12.1-bin')
    const hostCache = process.env.MODMIND_GRADLE_TEST_HOME ?? path.join(os.homedir(), '.gradle')
    const sourceCache = path.join(hostCache, distribution)
    const cachedKeys = (await fs.readdir(sourceCache)).filter(name => /^[0-9a-z]+$/.test(name))
    const installedKey = cachedKeys.includes(key) ? key : cachedKeys.length === 1 ? cachedKeys[0] : undefined
    assert.ok(installedKey, 'Prepare an installed Gradle 8.12.1 distribution')
    await fs.stat(path.join(sourceCache, installedKey, 'gradle-8.12.1-bin.zip.ok'))
    const destination = path.join(gradleHome, distribution, key)
    if (!await fs.stat(path.join(destination, 'gradle-8.12.1-bin.zip.ok')).catch(() => undefined)) {
      await fs.cp(path.join(sourceCache, installedKey), destination, { recursive: true })
    }
    return url
  }
  try {
    if (paperProject) {
      const create = loader => rpc('create', { kind: 'server-plugin', name: loader + ' fixture', namespace: 'mm_' + loader, loader, minecraftVersion: '1.21.1' })
      const paper = await create('paper')
      const spigot = await create('spigot')
      assert.equal(paper.kind, 'server-plugin')
      assert.equal(spigot.loader, 'spigot')
      if (paperBrowser) {
        await checkScenarioUi(paper, rpc, async page => {
          await page.getByText('mm_paper · API 1.21.1', { exact: true }).waitFor()
          await page.getByRole('button', { name: '检查插件依赖与源码' }).waitFor()
          await page.getByRole('button', { name: '构建插件' }).waitFor()
          await page.getByText('Paper 本地测试', { exact: true }).click()
          await page.getByText('Paper 1.21.1 · build 133 · 临时主世界', { exact: true }).waitFor()
          await page.getByText('需要下载 96.3 MiB', { exact: true }).waitFor()
          assert.equal(await page.getByRole('button', { name: '准备组件' }).isEnabled(), true)
          assert.equal(await page.getByRole('button', { name: '运行隔离测试' }).isEnabled(), false)
        }, 'paper/profile-320.png', '插件描述', '构建记录')
        console.log('PASS 320px actual browser plugin workbench opens the scoped descriptor, fixed Paper download status and disabled execution before preparation')
        return
      }
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21 or newer')
      const project = spigotProject ? spigot : paper
      const other = spigotProject ? paper : spigot
      await seedGradle()
      if (paperProxy) {
        pluginProxy = await openConnectProxy({ allow: ['repo.papermc.io', 'artifactory.papermc.io', 'repo.maven.apache.org', 'libraries.minecraft.net', 'fill-data.papermc.io', 'piston-data.mojang.com'] })
        const { revision } = await rpc('settings', { operation: 'read' })
        await rpc('settings', { operation: 'save', revision, patch: { networkProxyUrl: pluginProxy.url, gradleDownloadSource: 'official' } })
      }
      if (paperLocalApi) {
        const sourceApi = path.resolve((spigotProject ? process.env.MODMIND_TEST_SPIGOT_API : process.env.MODMIND_TEST_PAPER_API)
          ?? path.join(paperProof, project.loader + '-api.jar'))
        const sourceCore = path.resolve(process.env.MODMIND_TEST_PAPER_CORE ?? path.join(paperProof, 'paper-1.21.1-133.jar'))
        assert.equal(digest(await fs.readFile(sourceApi)), spigotProject ? '9e2123934c3dca1b561a4932b9e8ec33d048725759691e7dbfd649e52c197756'
          : 'b8df3e7f2739e21072a5263e41b307bd30cfa8d8f72258ce27973167f8ad07c0')
        assert.equal(digest(await fs.readFile(sourceCore)), '39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9')
        const extracted = path.join(root, 'paper-compile-libraries')
        const libraries = await readZip(sourceCore, extracted, name => /^META-INF\/libraries\/(?:net\/kyori\/|net\/md-5\/|org\/jetbrains\/annotations\/).+\.jar$/.test(name))
        assert.ok(libraries.length > 0)
        const paperRoot = path.join(appRoot, 'projects', project.id)
        const libs = path.join(paperRoot, 'libs')
        await fs.mkdir(libs)
        await fs.copyFile(sourceApi, path.join(libs, project.loader + '-api.jar'))
        await Promise.all(libraries.map(name => fs.copyFile(path.join(extracted, name), path.join(libs, path.basename(name)))))
        const script = path.join(paperRoot, 'build.gradle')
        const template = await fs.readFile(script, 'utf8')
        const coordinate = spigotProject ? /compileOnly 'org\.spigotmc:spigot-api:[^']+'/ : /compileOnly 'io\.papermc\.paper:paper-api:[^']+'/
        assert.match(template, coordinate)
        await fs.writeFile(script, template.replace(coordinate, "compileOnly fileTree(dir: 'libs', include: '*.jar')"))
      }
      const editor = await client(false, project.id)
      const reader = await client(true, project.id)
      const query = (operation, args = {}) => reader({ operation, ...args }, 'query').then(success)
      const description = await query('server_plugin')
      assert.equal(description.target.loader, project.loader)
      assert.equal(description.target.javaVersion, 21)
      assert.equal(description.descriptor.name, project.namespace)
      assert.equal(description.descriptor.apiVersion, '1.21.1')
      assert.ok((await reader({ operation: 'list' }, 'skills').then(success)).skills.some(skill => skill.name === 'minecraft-server-plugin-development'))
      denied(await reader({ operation: 'server_plugin', projectId: other.id }, 'query'), 'PROJECT_SCOPE')
      denied(await reader({ operation: 'build' }, 'task'), 'READ_ONLY|FEATURE_PLUGIN_UNAVAILABLE')
      const pollTask = async id => {
        const deadline = Date.now() + 260_000
        while (Date.now() < deadline) {
          const task = (await query('tasks')).tasks.find(row => row.id === id)
          if (task && task.status !== 'running') return { task, log: await query('task_log', { taskId: id }) }
          await delay(350)
        }
        assert.fail('Plugin build task timed out')
      }
      const queue = (operation, title, args = {}) => approved(project.id, () => editor({ operation, ...args }, 'task'), title)
      const oldServer = path.join(appRoot, 'existing-paper-fixture')
      await fs.mkdir(oldServer)
      await fs.writeFile(path.join(oldServer, 'world-sentinel'), 'existing instance content')
      const built = await pollTask((await queue('build', '构建项目', { offline: paperOffline || paperLocalApi })).id)
      assert.equal(built.task.status, 'completed', JSON.stringify(built))
      assert.equal(built.task.exitCode, 0)
      const artifact = built.task.artifacts.find(row => row.name.endsWith('.jar'))
      assert.ok(artifact)
      const bytes = async artifactId => {
        const result = await fetch('http://127.0.0.1:' + port + '/artifact/' + artifactId, { headers: { 'x-modmind-token': token } })
        assert.ok(result.ok, await result.clone().text())
        return Buffer.from(await result.arrayBuffer())
      }
      const jar = await bytes(artifact.id)
      const archive = await rpc('project', { operation: 'archive', projectId: project.id })
      const archiveResult = await terminalJob(() => rpc('job', { operation: 'status', jobId: archive.id }))
      assert.equal(archiveResult.status, 'completed', JSON.stringify(archiveResult))
      const zip = await bytes(archiveResult.result.id)
      const received = await fetch('http://127.0.0.1:' + port + '/import-project?name=' + project.loader + '.zip', {
        method: 'POST', headers: { 'x-modmind-token': token }, body: zip
      })
      assert.ok(received.ok, await received.clone().text())
      const ticket = (await received.json()).id
      const preview = await rpc('project', { operation: 'import_preview', ticket })
      assert.equal(preview.kind, 'server-plugin')
      assert.equal(preview.loader, project.loader)
      const imported = await rpc('project', { operation: 'import_start', ticket, name: project.loader + ' source import' })
      const importResult = await terminalJob(() => rpc('job', { operation: 'status', jobId: imported.id }))
      assert.equal(importResult.status, 'completed', JSON.stringify(importResult))
      assert.equal(importResult.result.project.kind, 'server-plugin')
      const entry = 'src/main/java/dev/modmind/' + project.namespace + '/PluginEntry.java'
      const source = await query('read', { path: entry })
      assert.ok(source.content.includes('saveDefaultConfig();'))
      const save = (content, revision) => approved(project.id, () => editor({ operation: 'save', path: entry, revision, content }, 'write'), '编辑文件')
      await save(source.content.replace('saveDefaultConfig();', 'getServer().modmindNonexistentSymbol();'), source.revision)
      const broken = await pollTask((await queue('preflight', '检查构建依赖')).id)
      assert.equal(broken.task.status, 'failed')
      assert.match(JSON.stringify(broken.log), /modmindNonexistentSymbol/)
      assert.ok(broken.log.locations.some(item => item.path === entry && item.line > 0), JSON.stringify(broken.log))
      await save(source.content, (await query('read', { path: entry })).revision)
      const preflight = await pollTask((await queue('preflight', '检查构建依赖')).id)
      assert.equal(preflight.task.status, 'completed', JSON.stringify(preflight))
      await fs.mkdir(paperProof, { recursive: true })
      const evidencePrefix = spigotProject ? 'managed-spigot-local-api' : paperLocalApi ? 'managed-local-api' : 'managed-project'
      await fs.writeFile(path.join(paperProof, evidencePrefix + '.jar'), jar)
      await fs.writeFile(path.join(paperProof, evidencePrefix + '-evidence.json'), JSON.stringify({ description, artifact, sha256: digest(jar),
        compilerLocations: broken.log.locations, preflightExitCode: preflight.task.exitCode, importKind: importResult.result.project.kind,
        dependencyMode: paperLocalApi ? 'verified upstream fixture JARs' : paperOffline ? 'existing Gradle repository cache' : 'online Gradle repositories',
        ...(pluginProxy ? { proxy: pluginProxy.traffic } : {}) }, null, 2) + '\n')
      console.log('PASS actual ModMind MCP ' + project.loader + ' project build, verified JAR, scoped skill, source re-import and locatable Java API preflight failure')
      if (paperRun) {
        assert.equal(project.loader, 'paper')
        const scope = { projectId: project.id }
        const runtimeRoot = path.join(appRoot, 'game-server')
        const runtimeQuery = () => query('server_paper')
        const initial = await runtimeQuery()
        assert.equal(initial.core.build, 133)
        assert.equal(initial.missingBytes, 101_022_009)
        assert.equal(initial.ready, false)
        const candidate = initial.artifacts.find(row => row.artifactId === artifact.id)
        assert.ok(candidate, JSON.stringify(initial))
        assert.equal(candidate.sha256, digest(jar))
        denied(await editor({ operation: 'server_prepare_paper' }, 'task'), 'PERMISSION')
        denied(await reader({ operation: 'server_paper', projectId: other.id }, 'query'), 'PROJECT_SCOPE')
        const paperFile = path.join(runtimeRoot, initial.core.fileName)
        const officialPaper = process.env.MODMIND_TEST_PAPER_CORE ?? path.join(paperProof, initial.core.fileName)
        await Promise.all([
          ...(paperCold ? [] : [fs.copyFile(officialPaper, paperFile)]),
          fs.copyFile(core, path.join(runtimeRoot, 'server-1.21.1.jar'))
        ])
        const job = jobId => terminalJob(() => editor({ operation: 'status', jobId }, 'job').then(success))
        const prepare = await rpc('task', { ...scope, operation: 'server_prepare_paper' })
        const prepared = await job(prepare.id)
        assert.equal(prepared.status, 'completed', JSON.stringify(prepared))
        assert.equal(digest(await fs.readFile(paperFile)), initial.core.sha256)
        assert.equal((await runtimeQuery()).missingBytes, 0)
        const { taskId, artifactId, sourceRevision, sha256 } = candidate
        const input = { artifact: { taskId, artifactId, sourceRevision, sha256 }, command: 'mm_paper', expect: 'mm_paper 0.1.0', acceptEula: true, trustPlugin: true }
        const run = args => queue('server_run_paper', '运行隔离 Paper 插件测试', args)
        const cleanup = async () => {
          const contents = await fs.readdir(runtimeRoot)
          assert.ok(!contents.some(name => name === 'active.json' || name.startsWith('session-') || name.startsWith('bundler-')), contents.join(','))
          assert.equal(await fs.readFile(path.join(oldServer, 'world-sentinel'), 'utf8'), 'existing instance content')
        }
        const stale = await job((await run({ ...input, artifact: { ...input.artifact, sourceRevision: 'a'.repeat(64) } })).id)
        assert.equal(stale.status, 'failed', JSON.stringify(stale))
        assert.match(stale.error, /没有匹配的成功构建产物/)
        await cleanup()
        const completed = await job((await run(input)).id)
        const state = await runtimeQuery()
        assert.equal(completed.status, 'completed', JSON.stringify({ completed, state }))
        const receipt = state.state.report
        assert.equal(receipt.artifact.sha256, sha256)
        assert.equal(receipt.command.passed, true)
        assert.match(receipt.command.logs.map(line => line.text).join('\n'), /mm_paper 0\.1\.0/)
        assert.match(receipt.coreLog.text, /Paper version 1\.21\.1-133-/)
        assert.match(receipt.enableLog.text, /Enabling mm_paper v0\.1\.0/)
        assert.equal(receipt.cleaned, true)
        assert.equal(receipt.exitCode, 0)
        const shutdownLogs = state.state.logs.map(line => line.text).join('\n')
        assert.match(shutdownLogs, /Saving chunks.*minecraft:overworld/)
        assert.doesNotMatch(shutdownLogs, /Saving chunks.*minecraft:(?:the_end|the_nether)/)
        assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'observed')
        await cleanup()
        let failedReceipt
        if (paperNegative) {
          const failed = await job((await run({ ...input, expect: 'MODMIND_EXPECTED_ABSENT' })).id)
          assert.equal(failed.status, 'failed', JSON.stringify(failed))
          failedReceipt = (await runtimeQuery()).state
          assert.equal(failedReceipt.stage, 'error')
          assert.equal(failedReceipt.report, undefined)
          assert.deepEqual(failedReceipt.attempt.missing, ['MODMIND_EXPECTED_ABSENT'])
          assert.match(failedReceipt.attempt.logs.map(line => line.text).join('\n'), /mm_paper 0\.1\.0/)
          assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'failed')
          await cleanup()
        }
        const cancelled = await run(input)
        let runningState
        let launchLog
        const cancelDeadline = Date.now() + 60_000
        while (Date.now() < cancelDeadline) {
          runningState = (await runtimeQuery()).state
          launchLog = runningState?.stage === 'starting' && runningState.logs.find(line => /Starting org\.bukkit\.craftbukkit\.Main/.test(line.text))
          if (launchLog) break
          await delay(150)
        }
        assert.ok(launchLog, JSON.stringify(runningState))
        await editor({ operation: 'cancel', jobId: cancelled.id }, 'job').then(successReply => assert.ok(!successReply.isError))
        const cancelledState = await job(cancelled.id)
        assert.equal(cancelledState.status, 'cancelled')
        const cancelledReceipt = (await runtimeQuery()).state
        assert.equal(cancelledReceipt.sessionId, runningState.sessionId)
        assert.notEqual(cancelledReceipt.sessionId, state.state.sessionId)
        assert.equal(cancelledReceipt.stage, 'stopped')
        assert.equal(cancelledReceipt.report, undefined)
        assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'incomplete')
        await cleanup()
        assert.equal((await job(completed.id)).result.report.artifact.sha256, receipt.artifact.sha256)
        await fs.writeFile(path.join(paperProof, paperCold ? 'app-runtime-cold-evidence.json' : 'app-runtime-evidence.json'), JSON.stringify({ sessionId: state.state.sessionId,
          startedAt: state.state.startedAt, endedAt: state.state.endedAt, receipt, shutdownLogs,
          ...(failedReceipt ? { failed: { sessionId: failedReceipt.sessionId, stage: failedReceipt.stage, attempt: failedReceipt.attempt } } : {}),
          cancelled: { sessionId: cancelledReceipt.sessionId, stage: cancelledReceipt.stage, launchLog },
          sourceMode: paperCold ? 'official Paper CDN download with existing Mojang cache' : 'fixed upstream cache prepared and verified',
          ...(pluginProxy ? { proxy: pluginProxy.traffic } : {}) }, null, 2) + '\n')
        console.log('PASS actual ModMind scoped Paper core, enabled selected source-bound JAR, fenced command, clean exit and cancellable isolated cleanup')
      }
      return
    }
    for (const entry of [first, second]) {
      const inApp = { ...entry, path: path.join(appRoot, 'projects', entry.id) }
      await fixture(inApp)
      await fs.writeFile(path.join(inApp.path, 'mobile.project.json'), JSON.stringify(inApp))
    }
    const read = await client(true)
    const write = await client(false)
    const change = { operation: 'remove', key: 'mod:common.jar' }
    const initial = success(await read({ operation: 'server_pack' }))
    assert.equal(initial.projectId, first.id)
    assert.equal(initial.mods.length, 3)
    const preview = success(await read({ operation: 'server_pack_preview', change }))
    assert.equal(preview.projectId, first.id)
    assert.equal(preview.after.count, 2)
    const apply = { operation: 'server_pack_apply', change, revision: preview.revision }
    denied(await read(apply), 'READ_ONLY')
    denied(await write({ ...apply, revision: 'invalid' }), 'VALIDATION')
    denied(await write({ operation: 'server_pack_preview', projectId: second.id, change }), 'PROJECT_SCOPE')
    denied(await write({ ...apply, projectId: second.id }), 'PROJECT_SCOPE')

    const mutation = write(apply)
    const deadline = Date.now() + 3000
    let approval
    while (!approval && Date.now() < deadline) {
      const { pending } = await rpc('settings', { operation: 'approvals' })
      approval = pending.find(item => item.projectId === first.id && item.path === change.key)
      if (!approval) await delay(50)
    }
    assert.ok(approval, 'MCP write needs approval under manual mode')
    assert.equal(success(await read({ operation: 'server_pack' })).mods.length, 3)
    await rpc('settings', { operation: 'decide', id: approval.id, allow: true })
    assert.equal(success(await mutation).mods.length, 2)
    assert.deepEqual(names(success(await read({ operation: 'server_pack' })).available), ['common.jar'])
    console.log('PASS actual MCP stdio discovery, scoped preview and approved apply, validation and read-only/cross-project denials')

    const mod = { ...first, id: randomUUID(), kind: 'mod', javaVersion: 21 }
    mod.path = path.join(appRoot, 'projects', mod.id)
    const wrapper = path.join(mod.path, 'gradle', 'wrapper')
    await fs.mkdir(wrapper, { recursive: true })
    await Promise.all([
      fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper/gradle-wrapper.jar'), path.join(wrapper, 'gradle-wrapper.jar')),
      fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper/gradlew'), path.join(mod.path, 'gradlew')),
      fs.writeFile(path.join(wrapper, 'gradle-wrapper.properties'), 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.12-bin.zip\n'),
      fs.writeFile(path.join(mod.path, 'build.gradle'), "plugins { id 'java' }\n"),
      fs.writeFile(path.join(mod.path, 'mobile.project.json'), JSON.stringify(mod))
    ])
    const testReader = await client(true, mod.id)
    const matrix = success(await testReader({ operation: 'test_matrix' }, 'query'))
    assert.equal(matrix.projectId, mod.id)
    assert.equal(matrix.sourceRevisionVerified, false)
    assert.deepEqual(matrix.rows.map(row => row.status), ['not_run', 'not_run', 'not_run', 'unsupported', 'not_run'])
    const workflow = success(await testReader({ operation: 'ci_workflow' }, 'query'))
    assert.deepEqual(workflow.jobs, ['build'])
    assert.match(workflow.yaml, /workflow_dispatch:/)
    assert.equal((await fs.readdir(mod.path)).includes('.github'), false)
    denied(await testReader({ operation: 'test_matrix', projectId: second.id }, 'query'), 'PROJECT_SCOPE')
    console.log('PASS actual MCP scoped read-only test matrix and generated CI text with project isolation')
    if (scenarioLifecycle) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21 or 22')
      const route = 'http://127.0.0.1:' + port + '/server-core?' + new URLSearchParams({ projectId: first.id, name: 'server.jar' })
      const imported = await fetch(route, { method: 'POST', headers: { 'x-modmind-token': token },
        body: await fs.readFile(core), signal: AbortSignal.timeout(30_000) })
      assert.ok(imported.ok, await imported.text())
      const query = async operation => success(await read({ operation }, 'query'))
      const save = (revision, steps) => approved(first.id, () => write({ operation: 'server_save_scenario', revision,
        draft: { name: '场景复跑与停止验收', profile: 'vanilla', dependencies: [], steps } }, 'task'), '保存服务端场景')
      const launch = revision => approved(first.id, () => write({ operation: 'server_run_isolated', revision, acceptEula: true }, 'task'), '运行隔离服务端场景')
      const job = id => terminalJob(() => write({ operation: 'status', jobId: id }, 'job').then(success))
      const serverRoot = path.join(appRoot, 'game-server')
      const checkpoint = () => fs.readFile(path.join(serverRoot, first.id, 'state.json'), 'utf8').then(JSON.parse)
      const say = message => ({ command: 'say ' + message, expect: [message] })
      const repeat = await save(null, [say('MODMIND_SCENARIO_FIRST'), { command: 'time query gametime', expect: ['The time is'] }, say('MODMIND_SCENARIO_LAST')])
      const completed = []
      for (let run = 0; run < 2; run++) {
        const done = await job((await launch(repeat.revision)).id)
        assert.equal(done.status, 'completed', JSON.stringify(done))
        assert.equal(done.result.revision, repeat.revision)
        assert.equal(done.result.status, 'passed')
        assert.equal(done.result.totalSteps, 3)
        assert.equal(done.result.attemptedSteps, 3)
        assert.equal(done.result.cleaned, true)
        assert.deepEqual(done.result.steps.map(step => step.passed), [true, true, true])
        assert.ok(done.result.steps.every(step => step.logs.length > 0))
        assert.equal((await query('game_server')).lastScenario.sessionId, done.result.sessionId)
        await assert.rejects(fs.lstat(path.join(serverRoot, 'session-' + done.result.sessionId)), { code: 'ENOENT' })
        completed.push(done.result)
      }
      assert.notEqual(completed[0].sessionId, completed[1].sessionId)
      assert.deepEqual(completed[0].steps.map(step => step.command), completed[1].steps.map(step => step.command))
      console.log('PASS same saved revision reruns all three real Java console assertions in two distinct cleaned sessions')

      const stop = await save(repeat.revision, [say('MODMIND_RETAIN_FIRST'),
        { command: 'say MODMIND_BLOCKING', expect: ['MODMIND_IMPOSSIBLE_ASSERTION'], timeoutMs: 10000 }, say('MODMIND_NEVER_SENT')])
      const active = await launch(stop.revision)
      const until = Date.now() + 125000
      let pending
      while (Date.now() < until) {
        const state = await query('game_server')
        if (state.lastScenario?.status === 'running' && state.lastScenario.attemptedSteps === 2 && state.logs.some(log => log.text.includes('MODMIND_BLOCKING'))) {
          pending = state
          break
        }
        await delay(100)
      }
      assert.ok(pending, 'Second real Java command did not reach its missing assertion wait')
      assert.deepEqual(pending.lastScenario.steps.map(step => [step.command, step.passed]), [['say MODMIND_RETAIN_FIRST', true]])
      assert.deepEqual((await checkpoint()).lastScenario.steps, pending.lastScenario.steps)
      const other = await client(false, second.id)
      denied(await read({ operation: 'cancel', jobId: active.id }, 'job'), 'READ_ONLY')
      denied(await other({ operation: 'cancel', jobId: active.id }, 'job'), 'PROJECT_SCOPE|NOT_FOUND|操作记录不属于当前项目')
      success(await write({ operation: 'cancel', jobId: active.id }, 'job'))
      const stopped = await job(active.id)
      assert.equal(stopped.status, 'cancelled', JSON.stringify(stopped))
      const retained = await query('game_server')
      assert.equal(retained.stage, 'stopped')
      assert.equal(retained.sessionId, pending.sessionId)
      assert.equal(retained.lastScenario.sessionId, retained.sessionId)
      assert.equal(retained.lastScenario.revision, stop.revision)
      assert.equal(retained.lastScenario.status, 'stopped')
      assert.equal(retained.lastScenario.message, '用户已取消')
      assert.equal(retained.lastScenario.passed, false)
      assert.equal(retained.lastScenario.totalSteps, 3)
      assert.equal(retained.lastScenario.attemptedSteps, 2)
      assert.deepEqual(retained.lastScenario.steps, pending.lastScenario.steps)
      assert.ok(retained.logs.some(log => log.text.includes('MODMIND_BLOCKING')))
      assert.ok(retained.logs.every(log => !log.text.includes('MODMIND_NEVER_SENT')))
      assert.deepEqual((await checkpoint()).lastScenario, retained.lastScenario)
      assert.equal((await query('test_matrix')).rows.find(row => row.target === 'dedicated-server').status, 'incomplete')
      await assert.rejects(fs.lstat(path.join(serverRoot, 'active.json')), { code: 'ENOENT' })
      await assert.rejects(fs.lstat(path.join(serverRoot, 'session-' + retained.sessionId)), { code: 'ENOENT' })
      console.log('PASS scoped MCP cancellation preserves one real receipt with an in-flight second command, never sends third, cleans Java workspace, and reports incomplete evidence')
      if (deployBrowser) await checkScenarioUi(first, rpc, async page => {
        await page.getByText('本次服务端场景已停止', { exact: true }).click()
        await page.getByText('已回读 1/3 步', { exact: false }).waitFor()
        await page.getByText('用户已取消', { exact: true }).waitFor()
        await page.getByText('say MODMIND_RETAIN_FIRST', { exact: true }).waitFor()
        await page.getByText('覆盖本轮专用服务端命令与日志断言。', { exact: true }).waitFor()
      }, 'scenario-stopped-320.png')
      if (deployBrowser) console.log('PASS 320px ModMind panel reads back the stopped result with its actual coverage boundary')
    }
    if (protocolTest) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21 or 22')
      const minecraftVersion = legacyProtocolTest ? '1.20.1' : '1.21.1'
      const testProject = legacyProtocolTest ? { ...first, id: randomUUID(), minecraftVersion, loader: 'vanilla' } : first
      if (legacyProtocolTest) {
        const inApp = { ...testProject, path: path.join(appRoot, 'projects', testProject.id) }
        await fs.mkdir(inApp.path, { recursive: true })
        await fs.writeFile(path.join(inApp.path, 'mobile.project.json'), JSON.stringify(inApp))
      }
      const scopedRead = legacyProtocolTest ? await client(true, testProject.id) : read
      const scopedWrite = legacyProtocolTest ? await client(false, testProject.id) : write
      const scope = { projectId: testProject.id }
      const route = 'http://127.0.0.1:' + port + '/server-core?' + new URLSearchParams({ ...scope, name: 'server.jar' })
      const imported = await fetch(route, { method: 'POST', headers: { 'x-modmind-token': token },
        body: await fs.readFile(legacyProtocolTest ? core1201 : core), signal: AbortSignal.timeout(30_000) })
      assert.ok(imported.ok, await imported.text())
      const request = { operation: 'server_run_protocol', acceptEula: true }
      const query = { operation: 'server_protocol' }
      denied(await scopedRead(request, 'task'), 'READ_ONLY|FEATURE_PLUGIN_UNAVAILABLE')
      denied(await scopedWrite({ operation: 'server_run_protocol' }, 'task'), 'VALIDATION')
      denied(await scopedWrite({ ...request, port: 25565 }, 'task'), 'VALIDATION')
      denied(await scopedWrite({ ...request, projectId: second.id }, 'task'), 'PROJECT_SCOPE')
      denied(await scopedRead({ ...query, projectId: second.id }, 'query'), 'PROJECT_SCOPE')
      assert.deepEqual(success(await scopedRead(query, 'query')), { enabled: true })
      const modulePath = path.join(runtime, protocolAsset)
      const verifiedProbe = await fs.readFile(modulePath)
      const tamperedProbe = Buffer.from(verifiedProbe)
      tamperedProbe[0] ^= 1
      try {
        await fs.writeFile(modulePath, tamperedProbe)
        await assert.rejects(rpc('task', { ...scope, ...request }), /协议探针完整性校验失败/)
        assert.equal(backend.gameServer.active, undefined)
      } finally { await fs.writeFile(modulePath, verifiedProbe) }
      const other = await client(true, second.id)
      const serverRoot = path.join(appRoot, 'game-server')
      const projectRoot = path.join(appRoot, 'projects', testProject.id)
      await fs.mkdir(path.join(projectRoot, 'world'))
      const userWorld = path.join(projectRoot, 'world', 'user-fixture.txt')
      await fs.writeFile(userWorld, 'original')
      const beforeNormal = success(await scopedRead({ operation: 'game_server' }, 'query'))
      const job = async id => terminalJob(() => scopedWrite({ operation: 'status', jobId: id }, 'job').then(success))
      const start = () => approved(testProject.id, () => scopedWrite(request, 'task'), '运行本地协议测试')
      const firstRun = await start()
      let state
      const deadline = Date.now() + 5000
      do {
        state = success(await scopedRead(query, 'query')).state
        if (state?.stage === 'starting') break
        await delay(50)
      } while (Date.now() < deadline)
      assert.equal(state.stage, 'starting', JSON.stringify(state))
      assert.equal(state.port, undefined)
      assert.equal(state.logs, undefined)
      const directory = path.join(serverRoot, 'session-' + state.sessionId)
      const properties = await fs.readFile(path.join(directory, 'server.properties'), 'utf8')
      assert.match(properties, /^server-ip=127\.0\.0\.1$/m)
      for (const setting of ['online-mode=false', 'white-list=true', 'enforce-whitelist=true', 'max-players=1', 'enable-rcon=false', 'enable-query=false', 'enable-status=false']) {
        assert.ok(properties.split('\n').includes(setting))
      }
      const whitelist = JSON.parse(await fs.readFile(path.join(directory, 'whitelist.json'), 'utf8'))
      assert.equal(whitelist.length, 1)
      assert.match(whitelist[0].name, /^MMProbe_[a-f0-9]{8}$/)
      const finished = await job(firstRun.id)
      assert.equal(finished.status, 'completed', JSON.stringify(finished))
      const { report } = finished.result
      assert.deepEqual(report.roster, [0, 1, 0])
      assert.equal(report.cleaned, true)
      assert.equal(report.version, minecraftVersion)
      assert.equal(report.protocol, legacyProtocolTest ? 763 : 767)
      assert.equal(report.configuration, legacyProtocolTest ? 'not_applicable' : true)
      assert.ok(report.login && report.play && report.chunk.bytes > 0)
      assert.ok(Math.abs(report.after[0] - report.before[0] - 0.35) < 0.001)
      const { observation } = report
      assert.equal(observation.projectId, testProject.id)
      assert.equal(observation.sessionId, finished.result.sessionId)
      assert.equal(observation.source, 'dedicated-server-console')
      assert.equal(observation.world.dimension, 'minecraft:overworld')
      assert.ok(Number.isInteger(observation.world.gameTimeTicks))
      assert.deepEqual(observation.players, { online: 1, max: 1, names: [whitelist[0].name] })
      assert.deepEqual(observation.entities, { center: 'protocol-player', radiusBlocks: 64, type: 'minecraft:armor_stand', count: 1, capped: false })
      assert.ok(report.consoleSeq.first < observation.firstSeq && observation.lastSeq < report.consoleSeq.last)
      assert.ok(Object.values(observation.evidence).every(line => line.seq >= observation.firstSeq && line.seq <= observation.lastSeq))
      assert.match(observation.evidence.entities.text, /Test passed, count: 1$/)
      assert.match(observation.evidence.players.text, /There are 1 of a max of 1 players online: MMProbe_/)
      assert.deepEqual(success(await scopedRead(query, 'query')).state.report, report)
      assert.deepEqual(success(await other(query, 'query')), { enabled: true })
      assert.deepEqual(success(await scopedRead({ operation: 'game_server' }, 'query')), beforeNormal)
      assert.equal(await fs.readFile(userWorld, 'utf8'), 'original')
      await assert.rejects(fs.stat(directory), { code: 'ENOENT' })
      await assert.rejects(fs.stat(path.join(serverRoot, 'active.json')), { code: 'ENOENT' })
      const internal = JSON.parse(await fs.readFile(path.join(serverRoot, testProject.id, legacyProtocolTest ? 'protocol-1.20.1.json' : 'protocol.json'), 'utf8'))
      const auth = internal.logs.find(line => line.text.includes('Environment:')).text
      assert.equal(auth.split('http://127.0.0.1:1').length - 1, legacyProtocolTest ? 4 : 2, auth)
      if (legacyProtocolTest) await assert.rejects(fs.stat(path.join(serverRoot, testProject.id, 'protocol.json')), { code: 'ENOENT' })
      console.log('PASS real Minecraft ' + minecraftVersion + ' protocol through MCP, fixed loopback auth, isolated cleanup and project permissions ' + JSON.stringify(report))
      if (deployBrowser) {
        await checkScenarioUi(testProject, rpc, async page => {
          const reportLine = page.getByText('服务端在线人数 0 → 1 → 0', { exact: true })
          await reportLine.waitFor()
          await page.getByText(legacyProtocolTest ? /1\.20\.1 · 登录与游戏状态 · 通过/ : /1\.21\.1 · 登录、配置与游戏状态 · 通过/).waitFor()
          await page.getByText('收到区块 (' + report.chunk.x + ', ' + report.chunk.z + ') · ' + report.chunk.bytes + ' B', { exact: true }).waitFor()
          await page.getByText('本轮在场观察', { exact: true }).click()
          await page.getByText(/在线玩家 1\/1 · MMProbe_/).waitFor()
          await page.getByText(/探针周围 64 格 · 已加载minecraft:armor_stand 1/).waitFor()
          await page.getByText('本次观察日志', { exact: true }).click()
          await page.getByText(/Test passed, count: 1/).waitFor()
          await page.getByRole('button', { name: '运行本地协议测试', exact: true }).click()
          await page.getByRole('alertdialog').getByRole('button', { name: '取消', exact: true }).click()
          assert.equal(success(await scopedRead(query, 'query')).state.sessionId, state.sessionId)
          await page.getByText('本轮在场观察', { exact: true }).evaluate(element => element.scrollIntoView({ block: 'start' }))
        }, (legacyProtocolTest ? 'protocol-763' : 'protocol') + '-observation-320.png', '本地协议测试')
        console.log('PASS 320px actual ModMind UI reads the real same-session world, player, entity and console evidence and cancels consent')
      }

      const cancelled = await start()
      const cancellationDeadline = Date.now() + 30_000
      while (Date.now() < cancellationDeadline && !backend.gameServer.active?.state.logs.some(line => /Starting minecraft server version|Starting Minecraft server on/.test(line.text))) await delay(100)
      assert.ok(backend.gameServer.active?.child?.pid, 'real Java must have started before cancellation')
      const live = success(await scopedRead(query, 'query')).state
      assert.notEqual(live.sessionId, finished.result.sessionId)
      assert.equal(live.report, undefined)
      await rpc('job', { operation: 'cancel', jobId: cancelled.id })
      assert.equal((await job(cancelled.id)).status, 'cancelled')
      const afterCancel = success(await scopedRead(query, 'query')).state
      assert.equal(afterCancel.report, undefined)
      assert.equal(afterCancel.stage, 'stopped')
      await assert.rejects(fs.stat(path.join(serverRoot, 'session-' + afterCancel.sessionId)), { code: 'ENOENT' })
      console.log('PASS cancellation of real Java cleared the temp directory and the previous protocol evidence')

      const normal = await rpc('task', { ...scope, operation: 'server_start', acceptEula: true })
      const normalDirectory = path.join(serverRoot, 'session-' + normal.sessionId)
      try {
        const propertiesDeadline = Date.now() + 10_000
        let normalProperties
        while (!normalProperties && Date.now() < propertiesDeadline) {
          normalProperties = await fs.readFile(path.join(normalDirectory, 'server.properties'), 'utf8').catch(() => undefined)
          if (!normalProperties) await delay(50)
        }
        assert.match(normalProperties, /^online-mode=true$/m)
      } finally { await rpc('task', { ...scope, operation: 'server_stop', sessionId: normal.sessionId }, 30_000) }
      console.log('PASS ordinary dedicated server retains online authentication')
    }
    if (vanillaVersions) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21 or 22')
      const legacyCore = core1201
      const legacyId = randomUUID()
      const legacy = { id: legacyId, name: 'Vanilla 1.20.1 Fixture', namespace: 'legacy_vanilla', kind: 'modpack', loader: 'vanilla',
        minecraftVersion: '1.20.1', createdAt, path: path.join(appRoot, 'projects', legacyId) }
      const serverRoot = path.join(appRoot, 'game-server')
      await fs.mkdir(path.join(legacy.path, 'world'), { recursive: true })
      await fs.writeFile(path.join(legacy.path, 'mobile.project.json'), JSON.stringify(legacy))
      const userWorld = path.join(legacy.path, 'world', 'user-fixture.txt')
      await fs.writeFile(userWorld, 'user world')
      const legacyReader = await client(true, legacyId)
      const legacyWriter = await client(false, legacyId)
      const profiles = async reader => (success(await reader({ operation: 'server_profiles' }, 'query'))).profiles
      const upload = async (id, file) => fetch('http://127.0.0.1:' + port + '/server-core?' + new URLSearchParams({ projectId: id, name: 'server.jar' }), {
        method: 'POST', headers: { 'x-modmind-token': token }, body: await fs.readFile(file), signal: AbortSignal.timeout(30_000)
      })
      const before = await profiles(legacyReader)
      assert.equal(before[0].enabled, true)
      assert.equal(before[0].core.version, '1.20.1')
      assert.equal(before[0].core.javaMajor, 17)
      assert.equal(before[0].java.major, 21)
      assert.equal(before[0].coreBytes, 47791053)
      assert.equal(before[1].enabled, false)
      assert.equal((await profiles(read))[0].core.version, '1.21.1')
      const mismatched = await upload(first.id, legacyCore)
      assert.equal(mismatched.ok, false, '1.20.1 JAR must not bind to a 1.21.1 project')
      assert.match(await mismatched.text(), /1\.21\.1/)
      await assert.rejects(fs.access(path.join(serverRoot, 'server-1.21.1.jar')), { code: 'ENOENT' })
      const importedLegacy = await upload(legacyId, legacyCore)
      assert.ok(importedLegacy.ok, await importedLegacy.text().catch(() => '1.20.1 upload'))
      assert.equal((await profiles(legacyReader))[0].coreCached, true)
      assert.equal((await profiles(read))[0].coreCached, false)
      const importedModern = await upload(first.id, core)
      assert.ok(importedModern.ok, await importedModern.text().catch(() => '1.21.1 upload'))
      assert.equal((await profiles(read))[0].coreCached, true)
      for (const [reader, profile] of [[legacyReader, before[0]], [read, (await profiles(read))[0]]]) {
        const { version, bytes, sha256 } = profile.core
        const cached = await fs.readFile(path.join(serverRoot, `server-${version}.jar`))
        assert.equal(cached.length, bytes)
        assert.equal(digest(cached), sha256)
        const state = success(await reader({ operation: 'game_server' }, 'query'))
        assert.equal(state.core.version, version)
        assert.equal(state.core.sha256, sha256)
      }
      assert.equal(success(await legacyReader({ operation: 'server_protocol' }, 'query')).enabled, true)
      assert.equal(success(await legacyReader({ operation: 'server_gametest' }, 'query')).enabled, false)
      if (!protocolTest) await assert.rejects(rpc('task', { projectId: legacyId, operation: 'server_run_protocol', acceptEula: true }), /缺少协议探针/)
      await assert.rejects(rpc('task', { projectId: legacyId, operation: 'server_start', acceptEula: true, profile: 'fabric' }), /需要 Minecraft 1\.21\.1/)
      const savedInput = { operation: 'server_save_scenario', revision: null,
        draft: { name: 'Vanilla readiness', profile: 'vanilla', dependencies: [], steps: [{ command: 'list' }] } }
      const savedLegacy = await rpc('task', { projectId: legacyId, ...savedInput })
      const savedModern = await rpc('task', { projectId: first.id, ...savedInput })
      assert.equal(savedLegacy.draft.minecraftVersion, '1.20.1')
      assert.equal(savedModern.draft.minecraftVersion, '1.21.1')
      assert.notEqual(savedLegacy.revision, savedModern.revision)
      assert.deepEqual(success(await legacyReader({ operation: 'server_scenario_draft' }, 'query')).scenario, savedLegacy)
      await assert.rejects(rpc('task', { projectId: legacyId, ...savedInput, revision: savedModern.revision }), /场景草稿已改变/)
      const reused = await rpc('task', { projectId: legacyId, operation: 'server_prepare_official' })
      const reusedJob = await terminalJob(() => legacyWriter({ operation: 'status', jobId: reused.id }, 'job').then(success))
      assert.equal(reusedJob.status, 'completed')
      assert.equal(reusedJob.result.core.version, '1.20.1')
      assert.equal(reusedJob.result.core.sha256, before[0].core.sha256)

      for (const [id, reader, writer, version] of [[legacyId, legacyReader, legacyWriter, '1.20.1'], [first.id, read, write, '1.21.1']]) {
        const started = await rpc('task', { projectId: id, operation: 'server_start', acceptEula: true })
        let state
        try {
          const untilReady = Date.now() + 125_000
          do {
            state = success(await reader({ operation: 'game_server' }, 'query'))
            if (state.stage !== 'running') await delay(150)
          } while (Date.now() < untilReady && ['preparing', 'starting'].includes(state.stage))
          assert.equal(state.stage, 'running', JSON.stringify(state))
          assert.equal(state.core.version, version)
          assert.ok(state.logs.some(line => line.text.includes('Starting minecraft server version ' + version)))
          const world = success(await reader({ operation: 'server_observe', sessionId: state.sessionId }, 'query'))
          assert.equal(world.version, version)
          assert.deepEqual(world.players, { online: 0, max: 1, names: [] })
          if (version === '1.20.1') await assert.rejects(rpc('task', { projectId: id, operation: 'server_control', mode: 'paused', sessionId: state.sessionId }), /暂不支持暂停及接管/)
          assert.equal(success(await reader({ operation: 'test_matrix' }, 'query')).rows.find(row => row.target === 'dedicated-server').status, 'observed')
          const scenario = await approved(id, () => writer({ operation: 'server_scenario', sessionId: state.sessionId,
            steps: [{ command: 'list', expect: ['There are 0 of a max of 1 players online'] }] }, 'task'), '执行服务端场景')
          const done = await terminalJob(() => writer({ operation: 'status', jobId: scenario.id }, 'job').then(success))
          assert.equal(done.status, 'completed', JSON.stringify(done))
          assert.equal(done.result.passed, true)
        } finally { await rpc('task', { projectId: id, operation: 'server_stop', sessionId: started.sessionId }, 30_000) }
        assert.ok((await fs.readdir(path.join(serverRoot, `bundler-${version}`, 'versions', version))).length)
        await assert.rejects(fs.access(path.join(serverRoot, 'session-' + started.sessionId)), { code: 'ENOENT' })
      }
      assert.equal(await fs.readFile(userWorld, 'utf8'), 'user world')
      assert.equal(JSON.parse(await fs.readFile(path.join(serverRoot, legacyId, 'state-1.20.1.json'), 'utf8')).core.version, '1.20.1')
      assert.equal(JSON.parse(await fs.readFile(path.join(serverRoot, first.id, 'state.json'), 'utf8')).core.version, '1.21.1')
      if (deployBrowser) await checkScenarioUi(legacy, rpc, async page => {
        await page.getByText('原版 1.20.1 · 最低 Java 17', { exact: true }).waitFor()
        assert.equal(await page.getByText('本地协议测试', { exact: true }).count(), 1)
        assert.equal(await page.getByRole('button', { name: '启动本地服务端', exact: true }).isEnabled(), true)
        const selected = page.getByRole('combobox', { name: '场景运行配置', exact: true })
        assert.equal(await selected.inputValue(), 'vanilla')
        assert.equal(await selected.locator('option[value="fabric"]').evaluate(option => option.disabled), true)
      }, 'vanilla-1201-320.png')
      console.log('PASS real official 1.20.1 and 1.21.1 Java servers, version-scoped verified caches, wrong-version denial, live observations and distinct cleanup')
    }
    if (deployBuild) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21')
      const scope = { projectId: mod.id }
      const url = await seedGradle()
      await fs.writeFile(path.join(wrapper, 'gradle-wrapper.properties'), 'distributionUrl=' + url.replace(':', '\\:') + '\n')
      const route = 'http://127.0.0.1:' + port + '/server-core?' + new URLSearchParams({ ...scope, name: 'server.jar' })
      const imported = await fetch(route, { method: 'POST', headers: { 'x-modmind-token': token },
        body: await fs.readFile(core), signal: AbortSignal.timeout(30_000) })
      assert.ok(imported.ok, await imported.text())
      const fabricCache = path.join(appRoot, 'game-server/fabric-0.19.3')
      if (process.env.MODMIND_TEST_FABRIC_CACHE) {
        await fs.cp(process.env.MODMIND_TEST_FABRIC_CACHE, fabricCache, { recursive: true })
      }
      const prep = await rpc('task', { ...scope, operation: 'server_prepare_fabric' })
      const writable = await client(false, mod.id)
      const job = jobId => terminalJob(() => writable({ operation: 'status', jobId }, 'job').then(success))
      const prepared = await job(prep.id)
      assert.equal(prepared.status, 'completed', JSON.stringify(prepared))
      const sources = path.join(mod.path, 'custom-java')
      const resources = path.join(mod.path, 'src/main/resources')
      const libs = path.join(mod.path, 'libs')
      await Promise.all([sources, resources, libs].map(directory => fs.mkdir(directory, { recursive: true })))
      await fs.copyFile(path.join(fabricCache, 'fabric-loader-0.19.3.jar'), path.join(libs, 'fabric-loader.jar'))
      const testApiName = 'fabric-gametest-api-v1-2.0.5+6fc22b9919.jar'
      if (gameTest) {
        const gameTestCache = path.join(appRoot, 'game-server/gametest-1.21.1')
        if (process.env.MODMIND_TEST_GAMETEST_CACHE) await fs.cp(process.env.MODMIND_TEST_GAMETEST_CACHE, gameTestCache, { recursive: true })
        const prepareTest = await rpc('task', { ...scope, operation: 'server_prepare_gametest' })
        const testPrepared = await job(prepareTest.id)
        assert.equal(testPrepared.status, 'completed', JSON.stringify(testPrepared))
        await fs.copyFile(await gameTestCompilerInput(fabricCache, gameTestCache), path.join(libs, 'server-intermediary.jar'))
        await fs.copyFile(path.join(gameTestCache, testApiName), path.join(libs, testApiName))
      }
      await fs.writeFile(path.join(mod.path, 'settings.gradle'), "rootProject.name = 'deployed-artifact'\n")
      await fs.writeFile(path.join(mod.path, 'build.gradle'), [
        "plugins { id 'java' }",
        "sourceSets.main.java.setSrcDirs(['custom-java'])",
        "dependencies { compileOnly files('libs/fabric-loader.jar') }",
        ...(gameTest ? [`dependencies { compileOnly files('libs/server-intermediary.jar', 'libs/${testApiName}') }`] : []),
        'tasks.withType(JavaCompile).configureEach { options.release = 21 }',
        "assert gradle.startParameter.offline",
      ].join('\n'))
      const source = path.join(sources, 'Initializer.java')
      const code = [
        'import net.fabricmc.api.DedicatedServerModInitializer;',
        'public class Initializer implements DedicatedServerModInitializer {',
        '  public void onInitializeServer() { System.out.println("MODMIND_BUILT_ARTIFACT_INITIALIZED"); }',
        '}'
      ].join('\n')
      await fs.writeFile(source, code)
      const gameTestSource = path.join(sources, 'BlockPlacementTest.java')
      const gameTestCode = failure => `
        import net.fabricmc.fabric.api.gametest.v1.FabricGameTest;
        import net.minecraft.class_2246;
        import net.minecraft.class_2338;
        import net.minecraft.class_4516;
        import net.minecraft.class_6302;
        public class BlockPlacementTest {
          @class_6302(method_35936 = FabricGameTest.EMPTY_STRUCTURE, method_35932 = 30)
          public void placeBlock(class_4516 test) {
            var position = new class_2338(2, 1, 2);
            test.method_35984(position, class_2246.field_10340);
            test.method_35972(class_2246.${failure ? 'field_10566' : 'field_10340'}, position);
            test.method_36036();
          }
        }
      `
      if (gameTest) await fs.writeFile(gameTestSource, gameTestCode(false))
      const descriptorFile = path.join(resources, 'fabric.mod.json')
      const descriptor = { schemaVersion: 1, id: mod.namespace, version: '1.0.0', environment: 'server',
        entrypoints: { server: ['Initializer'], ...(gameTest ? { 'fabric-gametest': ['BlockPlacementTest'] } : {}) },
        depends: { minecraft: '1.21.1', fabricloader: '>=0.19.3', java: '>=21' } }
      await fs.writeFile(descriptorFile, JSON.stringify(descriptor))
      const query = (operation, input = {}) => testReader({ operation, ...input }, 'query').then(success)
      async function realBuild() {
        const queued = await rpc('task', { ...scope, operation: 'build', offline: true })
        const end = Date.now() + (gameTest ? 155_000 : 90_000)
        while (Date.now() < end) {
          const task = (await query('tasks')).tasks.find(item => item.id === queued.id)
          if (task?.status !== 'running') {
            assert.equal(task?.status, 'completed', JSON.stringify({ task, log: await query('task_log', { taskId: queued.id }) }))
            assert.equal(task.exitCode, 0)
            return task
          }
          await delay(250)
        }
        assert.fail('Real offline Gradle build timed out')
      }
      const built = await realBuild()
      assert.equal(built.artifacts.length, 1)
      assert.deepEqual(built.buildSource.artifactIds, [built.artifacts[0].id])
      const { artifacts: [candidate] } = await query('server_build_artifacts')
      assert.equal(candidate.taskId, built.id)
      assert.equal(candidate.artifactId, built.artifacts[0].id)
      assert.equal(candidate.sourceRevision, built.buildSource.revision)
      assert.equal(candidate.sha256, built.artifacts[0].sha256)
      assert.equal(candidate.side, 'server')
      assert.equal(candidate.modId, mod.namespace)
      const { taskId, artifactId, sourceRevision, sha256 } = candidate
      const draft = { name: '当前 Gradle 产物', profile: 'fabric', dependencies: [],
        buildArtifact: { taskId, artifactId, sourceRevision, sha256 }, steps: [{ command: 'list', expect: ['players online'] }] }
      const save = { operation: 'server_save_scenario', revision: null, draft }
      denied(await testReader(save, 'task'), 'FEATURE_PLUGIN_UNAVAILABLE')
      denied(await writable({ ...save, projectId: second.id }, 'task'), 'PROJECT_SCOPE')
      denied(await writable({ ...save, draft: { ...draft, buildArtifact: { ...draft.buildArtifact, sha256: 'bad' } } }, 'task'), 'VALIDATION')
      denied(await read({ operation: 'server_build_artifacts', projectId: mod.id }, 'query'), 'PROJECT_SCOPE')
      const saved = await approved(mod.id, () => writable(save, 'task'), '保存服务端场景')
      assert.deepEqual(saved.draft.buildArtifact, candidate)
      if (gameTest) {
        const queryTest = () => query('server_gametest')
        assert.deepEqual(await queryTest(), { enabled: true, bytes: 0 })
        denied(await read({ operation: 'server_gametest', projectId: mod.id }, 'query'), 'PROJECT_SCOPE')
        const execute = revision => ({ operation: 'server_run_gametest', revision, acceptEula: true, trustDependencies: true })
        const run = execute(saved.revision)
        denied(await testReader(run, 'task'), 'FEATURE_PLUGIN_UNAVAILABLE')
        denied(await writable({ ...run, trustDependencies: undefined }, 'task'), 'VALIDATION')
        assert.deepEqual(candidate.gameTestClasses, ['BlockPlacementTest'])
        async function runTest(input, expected) {
          const started = await approved(mod.id, () => writable(input, 'task'), '运行 Fabric GameTest')
          const result = await job(started.id)
          const { state } = await queryTest()
          assert.equal(result.status, 'completed', JSON.stringify({ result, state }))
          const { cases, ...counts } = result.result.report
          assert.deepEqual(counts, { status: expected, executed: 1, failed: Number(expected === 'failed'), projectTests: 1 })
          assert.deepEqual(cases.map(({ name, passed }) => ({ name, passed })),
            [{ name: 'blockplacementtest.placeblock', passed: expected === 'passed' }])
          if (expected === 'failed') assert.match(cases[0].failure, /Expected Dirt, got Stone/)
          assert.deepEqual(state.gameTest.report, result.result.report)
          const rows = (await query('test_matrix')).rows
          assert.equal(rows.find(row => row.target === 'gametest').status, expected)
          assert.equal(rows.find(row => row.target === 'dedicated-server').status, 'not_run')
          assert.equal(rows.find(row => row.target === 'client').status, 'unsupported')
          assert.deepEqual((await fs.readdir(path.join(appRoot, 'game-server'))).filter(name => name.startsWith('session-')), [])
          return result.result
        }
        const passed = await runTest(run, 'passed')
        if (deployBrowser) {
          await checkScenarioUi(mod, rpc, async page => {
            await page.getByText('Fabric GameTest', { exact: true }).click()
            const button = page.getByRole('button', { name: '运行 GameTest', exact: true })
            await button.waitFor()
            assert.equal(await button.isEnabled(), true)
            const summary = page.getByText('Fabric GameTest 已通过', { exact: true })
            await summary.waitFor()
            await summary.scrollIntoViewIfNeeded()
          }, 'fabric-gametest-320.png')
          console.log('PASS 320px GameTest entry and real local report readback')
        }
        await fs.writeFile(gameTestSource, gameTestCode(true))
        const stale = await approved(mod.id, () => writable(run, 'task'), '运行 Fabric GameTest')
        assert.match(JSON.stringify(await job(stale.id)), /构建输入已改变/)
        assert.equal((await queryTest()).state.gameTest.report, undefined)
        await realBuild()
        const { artifacts: [red] } = await query('server_build_artifacts')
        assert.notEqual(red.sourceRevision, sourceRevision)
        const next = await approved(mod.id, () => writable({ ...save, revision: saved.revision,
          draft: { ...draft, buildArtifact: { taskId: red.taskId, artifactId: red.artifactId, sourceRevision: red.sourceRevision, sha256: red.sha256 } } }, 'task'), '保存服务端场景')
        const failed = await runTest(execute(next.revision), 'failed')
        assert.notEqual(failed.sessionId, passed.sessionId)
        assert.match((await queryTest()).state.logs.map(line => line.text).join('\n'), /Expected Dirt, got Stone/)
        console.log('PASS actual project-built Fabric GameTest passes stone assertion and fails dirt assertion with distinct runtime reports, stale/read-only/cross-project denial and isolated cleanup')
        const cancelling = await approved(mod.id, () => writable(execute(next.revision), 'task'), '运行 Fabric GameTest')
        const deadline = Date.now() + 45_000
        while (Date.now() < deadline) {
          const { state } = await queryTest()
          if (state.stage === 'starting' && state.logs.some(line => line.text.includes('Loading Minecraft 1.21.1'))) break
          assert.equal(state.endedAt, undefined, JSON.stringify(state))
          await delay(150)
        }
        assert.ok(Date.now() < deadline, 'GameTest Java process did not start')
        await rpc('job', { ...scope, operation: 'cancel', jobId: cancelling.id })
        assert.equal((await job(cancelling.id)).status, 'cancelled')
        const cancelled = (await queryTest()).state
        assert.ok(cancelled.endedAt && !cancelled.gameTest.report)
        assert.equal((await query('test_matrix')).rows.find(row => row.target === 'gametest').status, 'incomplete')
        assert.deepEqual((await fs.readdir(path.join(appRoot, 'game-server'))).filter(name => name.startsWith('session-')), [])
        console.log('PASS cancellation after actual Java startup removes the temporary world and does not replay an older report')
      } else {
      if (deployBrowser) {
        await checkScenarioUi(mod, rpc, async page => {
          const picker = page.getByRole('combobox', { name: '项目构建产物', exact: true })
          await picker.getByRole('option', { name: candidate.fileName + ' · 服务端' }).waitFor({ state: 'attached' })
          assert.equal(await picker.inputValue(), candidate.artifactId)
          await picker.scrollIntoViewIfNeeded()
        }, 'deployed-build-320.png')
        console.log('PASS 320px ModMind UI reads back the actual approved server-side Gradle artifact')
      }
      const run = { operation: 'server_run_isolated', revision: saved.revision, acceptEula: true, trustDependencies: true }
      await assert.rejects(rpc('task', { ...scope, ...run, trustDependencies: undefined }), /确认|信任/)
      const started = await approved(mod.id, () => writable(run, 'task'), '运行隔离服务端场景')
      const isolated = await job(started.id)
      assert.equal(isolated.status, 'completed', JSON.stringify(isolated))
      assert.equal(isolated.result.passed, true)
      assert.equal(isolated.result.cleaned, true)
      assert.deepEqual(isolated.result.deployedBuild, candidate)
      const state = await query('game_server')
      assert.equal(state.stage, 'stopped')
      assert.ok(state.logs.some(line => line.text.includes('MODMIND_BUILT_ARTIFACT_INITIALIZED')))
      console.log('PASS real offline Gradle build, scoped MCP selection/approval and Java 21 Fabric initialization of the verified built JAR')

      const cached = path.join(appRoot, 'artifacts', artifactId, candidate.fileName)
      const bytes = await fs.readFile(cached)
      const sessions = path.join(appRoot, 'game-server')
      const failedDeployment = async pattern => {
        const rejected = await approved(mod.id, () => writable(run, 'task'), '运行隔离服务端场景')
        const finished = await job(rejected.id)
        assert.equal(finished.status, 'failed', JSON.stringify(finished))
        assert.match(JSON.stringify(finished), pattern)
        const after = await query('game_server')
        assert.equal(after.stage, 'error')
        assert.equal(after.running, false)
        assert.equal(after.deployedBuild, undefined)
        assert.deepEqual((await fs.readdir(sessions)).filter(name => name.startsWith('session-')), [])
        assert.equal((await query('server_scenario_draft')).scenario.revision, saved.revision)
      }
      await fs.appendFile(source, '\n// revision changed')
      assert.deepEqual((await query('server_build_artifacts')).artifacts, [])
      await failedDeployment(/构建输入已改变/)
      await fs.writeFile(source, code)
      const corrupted = Buffer.from(bytes)
      corrupted[0] ^= 1
      await fs.writeFile(cached, corrupted)
      try {
        assert.deepEqual((await query('server_build_artifacts')).artifacts, [])
        await failedDeployment(/SHA-256|哈希/)
      } finally { await fs.writeFile(cached, bytes) }
      await fs.writeFile(descriptorFile, JSON.stringify({ ...descriptor, environment: 'client' }))
      const clientBuild = await realBuild()
      assert.deepEqual(clientBuild.buildSource.artifactIds, [clientBuild.artifacts[0].id])
      const deniedClient = await query('server_build_artifacts')
      assert.deepEqual(deniedClient.artifacts, [])
      assert.match(deniedClient.message, /服务端或双端/)
      assert.equal(digest(await fs.readFile(cached)), sha256)
      console.log('PASS stale custom source, same-size changed JAR and client-only JAR blocked, saved draft and original artifact retained, test directories removed')
      }
    }
    if (observe || testControl) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21')
      const route = 'http://127.0.0.1:' + port + '/server-core?' + new URLSearchParams({ projectId: first.id, name: 'server.jar' })
      const imported = await fetch(route, { method: 'POST', headers: { 'x-modmind-token': token },
        body: await fs.readFile(core), signal: AbortSignal.timeout(30000) })
      assert.ok(imported.ok, await imported.text())
      const scope = { projectId: first.id }
      const started = await rpc('task', { ...scope, operation: 'server_start', acceptEula: true })
      const deadline = Date.now() + 130000
      let current
      do {
        current = success(await read({ operation: 'game_server' }, 'query'))
        if (!current.running) await delay(200)
      } while (Date.now() < deadline && ['preparing', 'starting'].includes(current.stage))
      assert.equal(current.stage, 'running', JSON.stringify(current))
      const input = { operation: 'server_observe', sessionId: started.sessionId, entityType: 'minecraft:armor_stand' }
      denied(await read({ operation: 'server_observe' }, 'query'), 'VALIDATION')
      denied(await read({ ...input, entityType: 'minecraft:armor_stand]~' }, 'query'), 'VALIDATION')
      denied(await read({ ...input, projectId: second.id }, 'query'), 'PROJECT_SCOPE')
      const other = await client(true, second.id)
      denied(await other(input, 'query'), '当前项目')
      const baseline = success(await read(input, 'query'))
      assert.equal(baseline.source, 'dedicated-server-console')
      assert.equal(baseline.entities.count, 0)
      assert.deepEqual(baseline.players, { online: 0, max: 1, names: [] })
      if (testControl) {
        const control = { operation: 'server_control', sessionId: started.sessionId }
        denied(await write({ ...control, mode: 'paused' }, 'task'), 'PERMISSION')
        denied(await write({ ...control, projectId: second.id, mode: 'human' }, 'task'), 'PROJECT_SCOPE')
        await assert.rejects(rpc('task', { ...scope, ...control, sessionId: randomUUID(), mode: 'paused' }), /会话已变更/)
        const waiting = await approved(first.id, () => write({ operation: 'server_scenario', sessionId: started.sessionId,
          steps: [{ command: 'say MODMIND_CONTROL_IN_FLIGHT', expect: ['NEVER_READY_FOR_CONTROL_TEST'], timeoutMs: 10000 },
            { command: 'say MODMIND_CONTROL_NEXT_STEP' }] }, 'task'), '执行服务端场景')
        const end = Date.now() + 3000
        let active
        while (!active && Date.now() < end) {
          active = success(await read({ operation: 'game_server' }, 'query')).logs.find(log => log.text.includes('MODMIND_CONTROL_IN_FLIGHT'))
          if (!active) await delay(50)
        }
        assert.ok(active, 'The real console must have received the first action before pausing')
        const paused = await rpc('task', { ...scope, ...control, mode: 'paused' })
        assert.equal(paused.sessionId, started.sessionId)
        assert.equal(paused.mode, 'paused')
        assert.equal(paused.ticks, 'frozen')
        assert.ok(paused.evidence.seq > active.seq)
        assert.match(paused.evidence.text, /The game is frozen$/)
        const stoppedAutomation = await terminalJob(() => write({ operation: 'status', jobId: waiting.id }, 'job').then(success))
        assert.equal(stoppedAutomation.status, 'failed')
        assert.match(stoppedAutomation.error, /工作台场景已停止/)
        const current = success(await read({ operation: 'game_server' }, 'query'))
        assert.deepEqual(current.control, paused)
        assert.ok(!current.logs.some(log => log.text.includes('MODMIND_CONTROL_NEXT_STEP')))
        const frozenBefore = success(await read(input, 'query')).world.gameTimeTicks
        await delay(600)
        assert.equal(success(await read(input, 'query')).world.gameTimeTicks, frozenBefore)
        const command = { operation: 'server_command', sessionId: started.sessionId, command: 'list', expect: ['players online'] }
        denied(await write(command, 'task'), '工作台命令已暂停')
        const human = await rpc('task', { ...scope, ...control, mode: 'human' })
        assert.equal(human.mode, 'human')
        assert.equal(human.ticks, 'running')
        assert.ok(human.evidence.seq > paused.evidence.seq)
        denied(await write(command, 'task'), '工作台命令已暂停')
        assert.ok((await rpc('task', { ...scope, ...command })).passed)
        await delay(600)
        assert.ok(success(await read(input, 'query')).world.gameTimeTicks > frozenBefore)
        const shared = await rpc('task', { ...scope, ...control, mode: 'shared' })
        assert.equal(shared.mode, 'shared')
        assert.equal(shared.ticks, 'running')
        assert.ok((await approved(first.id, () => write(command, 'task'), '执行服务端命令')).passed)
        console.log('PASS real world ticks freeze and resume, exclusive user takeover cancels in-flight MCP scenario before its next command, same session remains observable')
      }
      const spawned = await rpc('task', { ...scope, operation: 'server_command', sessionId: started.sessionId,
        command: 'summon minecraft:armor_stand ~ ~ ~ {Marker:1b,NoGravity:1b,Tags:["modmind_mcp_observe"]}', expect: ['Summoned new Armor Stand'] })
      assert.ok(spawned.passed, JSON.stringify(spawned))
      const proof = success(await read(input, 'query'))
      assert.equal(proof.entities.count, 1)
      assert.ok(proof.firstSeq > spawned.lastSeq)
      assert.deepEqual(success(await read({ operation: 'game_server' }, 'query')).lastObservation, proof)
      const stopped = await rpc('task', { ...scope, operation: 'server_stop', sessionId: started.sessionId })
      assert.equal(stopped.stage, 'stopped')
      denied(await read(input, 'query'), '会话已变更')
      if (testControl) await assert.rejects(rpc('task', { ...scope, operation: 'server_control', sessionId: started.sessionId, mode: 'paused' }), /会话已变更/)
      assert.deepEqual(success(await read({ operation: 'game_server' }, 'query')).lastObservation, proof)
      console.log('PASS real MCP read-only discovery and live world/player/entity observations, explicit source, fresh sequence, cross-project and stopped-session denial')
    }
    if (fabric || deployPack) {
      assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21')
      const project = await rpc('create', { name: 'Fabric actual MCP', namespace: 'fabric_mcp', kind: 'modpack' })
      const writable = await client(false, project.id)
      const readonly = await client(true, project.id)
      const scope = { projectId: project.id }
      const query = operation => readonly({ operation }, 'query').then(success)
      const api = async (pathname, params, options = {}) => {
        const result = await fetch('http://127.0.0.1:' + port + pathname + '?' + new URLSearchParams(params), {
          ...options, headers: { 'x-modmind-token': token }, signal: AbortSignal.timeout(60_000)
        })
        assert.ok(result.ok, result.ok ? '' : await result.text())
        return result
      }
      async function waitJob(jobId) {
        const state = await terminalJob(() => writable({ operation: 'status', jobId }, 'job').then(success))
        assert.equal(state.status, 'completed', JSON.stringify(state))
        return state.result
      }
      const { profiles } = await query('server_profiles')
      assert.ok(profiles.find(profile => profile.profile === 'fabric').loaderBytes > 4_000_000)
      assert.equal(profiles.find(profile => profile.profile === 'fabric').loader.libraries.length, 8)
      assert.deepEqual(await query('server_scenario_draft'), { scenario: null })
      await api('/server-core', { ...scope, name: 'server.jar' }, { method: 'POST', body: await fs.readFile(core) })
      const fabricCache = path.join(appRoot, 'game-server/fabric-0.19.3')
      if (process.env.MODMIND_TEST_FABRIC_CACHE) {
        await fs.cp(process.env.MODMIND_TEST_FABRIC_CACHE, fabricCache, { recursive: true })
      }
      const prep = await rpc('task', { ...scope, operation: 'server_prepare_fabric' })
      await waitJob(prep.id)
      const jar = await fabricFixture(path.join(root, 'mcp-fixture'), path.join(fabricCache, 'fabric-loader-0.19.3.jar'), deployPack && !fabric)
      const probe = path.join(root, 'probe.jar')
      await jar(probe)
      const projectRoot = path.join(appRoot, 'projects', project.id)
      const probeBytes = await fs.readFile(probe)
      const packManifest = path.join(projectRoot, 'modmind.pack.json')
      const pack = JSON.parse(await fs.readFile(packManifest, 'utf8'))
      await fs.mkdir(path.join(projectRoot, 'mods'), { recursive: true })
      await fs.writeFile(path.join(projectRoot, 'mods', 'probe.jar'), probeBytes)
      pack.mods = [{ fileName: 'probe.jar', sha256: digest(probeBytes), size: probeBytes.length, addedAt: createdAt }]
      await fs.writeFile(packManifest, JSON.stringify(pack))
      if (deployPack && !fabric) {
        const config = path.join(projectRoot, 'overrides/config/probe.json')
        const scriptFile = path.join(projectRoot, 'overrides/kubejs/server_scripts/test.js')
        const data = path.join(projectRoot, 'overrides/datapacks/incremental')
        const userWorld = path.join(projectRoot, 'world/should-not-copy.txt')
        const fn = path.join(data, 'data/pack_test/function/probe.mcfunction')
        await Promise.all([config, scriptFile, fn, userWorld].map(file => fs.mkdir(path.dirname(file), { recursive: true })))
        await Promise.all([fs.writeFile(config, '{"profile":"one"}'), fs.writeFile(scriptFile, '// fixture only\n'),
          fs.writeFile(path.join(data, 'pack.mcmeta'), '{"pack":{"pack_format":48,"description":"Isolated pack"}}\n'),
          fs.writeFile(fn, 'say MODMIND_INCREMENTAL_DATA_PACK\n'), fs.writeFile(userWorld, 'user world fixture')])
        const addJar = async (fileName, id, version, environment) => {
          const file = path.join(projectRoot, 'mods', fileName)
          const zip = new yazl.ZipFile()
          zip.addBuffer(Buffer.from(JSON.stringify({ schemaVersion: 1, id, version, environment,
            depends: { minecraft: '1.21.1' } })), 'fabric.mod.json')
          zip.end()
          await pipeline(zip.outputStream, createWriteStream(file))
          const bytes = await fs.readFile(file)
          pack.mods = [...pack.mods.filter(mod => mod.fileName !== fileName),
            { fileName, sha256: digest(bytes), size: bytes.length, addedAt: createdAt }]
          await fs.writeFile(packManifest, JSON.stringify(pack))
        }
        await addJar('secondary.jar', 'pack_secondary', '1.0.0', 'server')
        await addJar('client.jar', 'pack_client', '1.0.0', 'client')
        const plan = () => readonly({ operation: 'server_pack_deployment' }).then(success)
        const cache = path.join(appRoot, 'game-server', 'pack-deploy', project.id)
        const runDraft = revision => ({ operation: 'server_run_isolated', revision, acceptEula: true, trustDependencies: true })
        const prepareDraft = (packRevision, revision = null) => ({
          operation: 'server_save_scenario', revision,
          draft: { name: '整合包增量部署', profile: 'fabric', dependencies: [], packRevision,
            steps: [{ command: 'function pack_test:probe', expect: ['MODMIND_INCREMENTAL_DATA_PACK'] }] }
        })
        async function execute(saved) {
          const run = runDraft(saved.revision)
          const job = await approved(project.id, () => writable(run, 'task'), '运行隔离服务端场景')
          const result = await waitJob(job.id)
          const state = await query('game_server')
          assert.ok(result.passed && result.cleaned)
          assert.equal(state.stage, 'stopped')
          assert.equal(result.deployedPack.revision, saved.draft.packRevision)
          assert.deepEqual(state.deployedPack, result.deployedPack)
          assert.equal((await fs.readdir(path.dirname(path.dirname(cache)))).some(name => name.startsWith('session-')), false)
          return { receipt: result.deployedPack, logs: state.logs.map(line => line.text).join('\n') }
        }
        const initial = await plan()
        assert.deepEqual(names(initial.mods), ['probe.jar', 'secondary.jar'])
        assert.equal(initial.mutableFiles, 5) // includes the default ModMind config README
        denied(await readonly({ operation: 'server_pack_deployment', projectId: first.id }), 'PROJECT_SCOPE')
        denied(await readonly(prepareDraft(initial.revision), 'task'), 'FEATURE_PLUGIN_UNAVAILABLE')
        denied(await writable(prepareDraft('invalid'), 'task'), 'VALIDATION')
        const saved = await approved(project.id, () => writable(prepareDraft(initial.revision), 'task'), '保存服务端场景')
        assert.deepEqual(saved.draft.packDeployment, initial)
        if (deployBrowser) {
          await checkScenarioUi(project, rpc, async page => {
            await page.getByText('已选整合包服务端清单', { exact: true }).click()
            await page.getByText(/^2 个模组.*5 个配置、脚本或数据包文件$/).waitFor()
            await page.getByRole('button', { name: '改用手选依赖', exact: true }).scrollIntoViewIfNeeded()
            assert.equal(await page.getByRole('combobox', { name: '场景数据包', exact: true }).count(), 0)
          }, 'deployed-pack-320.png')
          console.log('PASS 320px ModMind UI shows the approved two-JAR plan and disallows duplicate manual selection')
        }
        await assert.rejects(rpc('task', { ...scope, ...runDraft(saved.revision), trustDependencies: undefined }), /确认信任/)
        const firstRun = await execute(saved)
        assert.equal(firstRun.receipt.copiedJars, 2)
        assert.equal(firstRun.receipt.reusedJars, 0)
        assert.match(firstRun.logs, /MODMIND_PACK_CONFIG=\{"profile":"one"\}/)
        assert.match(firstRun.logs, /MODMIND_PACK_USER_WORLD_PRESENT=false/)
        assert.match(firstRun.logs, /pack_secondary 1\.0\.0/)
        assert.doesNotMatch(firstRun.logs, /pack_client/)
        assert.equal(await fs.readFile(config, 'utf8'), '{"profile":"one"}')
        assert.equal(await fs.readFile(userWorld, 'utf8'), 'user world fixture')

        const repeat = await execute(saved)
        assert.equal(repeat.receipt.copiedJars, 0)
        assert.equal(repeat.receipt.reusedJars, 2)
        assert.match(repeat.logs, /MODMIND_PACK_CONFIG=\{"profile":"one"\}/)
        await fs.writeFile(config, '{"profile":"two"}')
        const configRevision = await plan()
        assert.equal(configRevision.manifestRevision, initial.manifestRevision)
        assert.notEqual(configRevision.revision, initial.revision)
        const stale = await approved(project.id, () => writable(runDraft(saved.revision), 'task'), '运行隔离服务端场景')
        const failed = await terminalJob(() => writable({ operation: 'status', jobId: stale.id }, 'job').then(success))
        assert.equal(failed.status, 'failed')
        assert.match(failed.error, /整合包部署清单已变化/)
        assert.equal((await query('game_server')).readyAt, undefined)
        assert.deepEqual((await fs.readdir(cache)).sort(), initial.mods.map(mod => mod.sha256 + '.jar').sort())
        await addJar('secondary.jar', 'pack_secondary', '1.0.1', 'server')
        const changed = await plan()
        const updated = await approved(project.id, () => writable(prepareDraft(changed.revision, saved.revision), 'task'), '保存服务端场景')
        const last = await execute(updated)
        assert.equal(last.receipt.copiedJars, 1)
        assert.equal(last.receipt.reusedJars, 1)
        assert.match(last.logs, /pack_secondary 1\.0\.1/)
        assert.match(last.logs, /MODMIND_PACK_CONFIG=\{"profile":"two"\}/)
        assert.deepEqual((await fs.readdir(cache)).sort(), changed.mods.map(mod => mod.sha256 + '.jar').sort())
        assert.equal(await fs.readFile(config, 'utf8'), '{"profile":"two"}')
        assert.equal(await fs.readFile(userWorld, 'utf8'), 'user world fixture')
        assert.equal(await fs.readFile(scriptFile, 'utf8'), '// fixture only\n')
        assert.equal(digest(await fs.readFile(path.join(projectRoot, 'mods/probe.jar'))), initial.mods[0].sha256)
        await rpc('project', { ...scope, operation: 'delete', confirmed: true })
        const recycled = (await rpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === project.id)
        assert.ok(recycled)
        await rpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
        await assert.rejects(fs.lstat(cache), { code: 'ENOENT' })
        console.log('PASS three real Fabric runs: cold two JARs, warm zero copies, changed JAR only; verified pack datapack/config, client exclusion, stale rejection and untouched user world')
        return
      }
      const draft = { name: 'MCP 隔离场景', profile: 'fabric', dependencies: [{ path: 'mods/probe.jar' }],
        steps: [{ command: 'say MCP_FABRIC_ROUNDTRIP', expect: ['MCP_FABRIC_ROUNDTRIP'] }] }
      const save = { operation: 'server_save_scenario', revision: null, draft }
      denied(await readonly(save, 'task'), 'FEATURE_PLUGIN_UNAVAILABLE')
      denied(await writable({ ...save, projectId: second.id }, 'task'), 'PROJECT_SCOPE')
      denied(await writable({ ...save, revision: 'bad' }, 'task'), 'VALIDATION')
      const saved = await approved(project.id, () => writable(save, 'task'), '保存服务端场景')
      assert.deepEqual(await query('server_scenario_draft'), { scenario: saved })
      const run = { operation: 'server_run_isolated', revision: saved.revision, acceptEula: true, trustDependencies: true }
      denied(await writable({ ...run, revision: '0'.repeat(64) }, 'task'), 'CONFLICT')
      const start = await approved(project.id, () => writable(run, 'task'), '运行隔离服务端场景')
      const isolated = await waitJob(start.id).catch(async error=>{
        console.error((await query('game_server')).logs.map(line=>line.text).join('\n'))
        throw error
      })
      assert.equal(isolated.passed, true)
      assert.equal(isolated.cleaned, true)
      const state = await query('game_server')
      assert.equal(state.sessionId, isolated.sessionId)
      assert.equal(state.stage, 'stopped')
      assert.ok(state.logs.some(line => line.text.includes('MODMIND_FABRIC_INITIALIZER_OK')))
      console.log('PASS real MCP Fabric profile, saved draft revision, user approval, Java commands and cleanup')

      await fs.mkdir(path.join(projectRoot, 'overrides/config'), { recursive: true })
      await fs.writeFile(path.join(projectRoot, 'overrides/config', 'probe.json'), '{"tested":true}\n')
      const overlays = {
        'server-overrides/config/probe.json':'{"tested":"server"}\n',
        'client-overrides/config/probe.json':'{"tested":"client"}\n',
        'overrides/config/client-only.json':'{"clientOnly":true}\n',
        'overrides/kubejs/client_scripts/only.js':'// client-only fixture\n',
        'overrides/kubejs/server_scripts/always.js':'// server fixture\n'
      }
      for (const [relative,contents] of Object.entries(overlays)) {
        const target = path.join(projectRoot,relative)
        await fs.mkdir(path.dirname(target),{recursive:true})
        await fs.writeFile(target,contents)
      }
      await fs.writeFile(path.join(projectRoot,'modmind.pack-content.json'),JSON.stringify({version:1,items:[
        {path:'config/client-only.json',kind:'config',scope:'client',delivery:'embedded',addedAt:'2026-11-09'}
      ]}))
      const firstEstimate = success(await readonly({ operation: 'server_pack_export_estimate' }))
      await fs.writeFile(path.join(projectRoot,'server-overrides/config/probe.json'),'{"tested":"newver"}\n')
      const estimate = success(await readonly({ operation: 'server_pack_export_estimate' }))
      assert.notEqual(estimate.revision,firstEstimate.revision)
      assert.equal(estimate.configBytes,firstEstimate.configBytes)
      assert.ok(estimate.modBytes > 0 && estimate.configBytes > 0 && estimate.archivePeakBytes > estimate.runtimeBytes)
      const build = { operation: 'server_pack_export', revision: estimate.revision }
      denied(await readonly(build), 'READ_ONLY')
      denied(await writable({ ...build, projectId: second.id }), 'PROJECT_SCOPE')
      const stale = await approved(project.id, () => writable({...build,revision:firstEstimate.revision}), '构建服务端包')
      await assert.rejects(waitJob(stale.id), /服务端清单已变化/)
      const exported = await approved(project.id, () => writable(build), '构建服务端包')
      const result = await waitJob(exported.id)
      const response = await api('/artifact/' + result.artifact.id, {})
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(digest(bytes), result.artifact.sha256)
      const file = path.join(root, 'export.zip')
      await fs.writeFile(file, bytes)
      const extracted = path.join(root, 'exported-server')
      const exportedNames = await readZip(file, extracted)
      const manifest = JSON.parse(await fs.readFile(path.join(extracted, 'modmind-server-pack.json'), 'utf8'))
      assert.ok(!exportedNames.includes('server.jar'))
      assert.ok(exportedNames.includes('mods/probe.jar') && exportedNames.includes('config/probe.json'))
      assert.equal(await fs.readFile(path.join(extracted,'config/probe.json'),'utf8'),'{"tested":"newver"}\n')
      assert.ok(exportedNames.includes('kubejs/server_scripts/always.js'))
      assert.ok(!exportedNames.some(name=>name.includes('client-only')||name.includes('client_scripts')||name.startsWith('client-overrides/')))
      assert.equal(manifest.revision, estimate.revision)
      assert.equal(manifest.externalCore.bytes, 51627615)
      for (const row of manifest.files) {
        const actual = await fs.readFile(path.join(extracted, row.path))
        assert.equal(actual.length, row.bytes)
        assert.equal(digest(actual), row.sha256)
      }
      await fs.writeFile(path.join(extracted, 'config/probe.json'), '{"tested":false}\n')
      await launchArchive(extracted)
      console.log('PASS real MCP export, artifact and all ZIP hashes, EULA and corrupt file refusal, extracted Fabric Java server ready')
    }
  } finally {
    await Promise.all(clients.map(client => client.close()))
    try { await backend.closeRuntime() }
    finally {
      await pluginProxy?.close()
      await new Promise(resolve => backend.server.close(resolve))
    }
  }
}

try {
  await Promise.all([fixture(first), fixture(second)])
  const service = new MobileServerPack(workspace)
  const initial = await service.state(first.id)
  assert.deepEqual(names(initial.mods), ['common.jar', 'locked.jar', 'modmind-local-local.jar'])
  assert.deepEqual(names(initial.skipped), ['changed.jar', 'client.jar', 'missing.jar', 'unknown.jar'])
  assert.ok(initial.mods.every(row => row.size > 0 && /^[a-f0-9]{64}$/.test(row.sha256)))
  assert.equal(initial.mods.find(row => row.fileName === 'locked.jar').side, 'server')
  assert.equal(initial.skipped.find(row => row.fileName === 'client.jar').side, 'client')
  await assert.rejects(service.preview(first.id, { operation: 'add', key: 'mod:client.jar' }), /没有该可用/)
  await assert.rejects(service.preview(first.id, { operation: 'add', key: '../locked.jar' }), /没有该可用/)
  console.log('PASS actual JAR hashes, provider and Fabric side metadata, excluded client, unknown, changed and missing entries')

  const remove = { operation: 'remove', key: 'mod:common.jar' }
  const preview = await service.preview(first.id, remove)
  assert.equal(preview.projectId, first.id)
  assert.deepEqual(preview.before, { included: true, count: 3 })
  assert.deepEqual(preview.after, { included: false, count: 2 })
  assert.equal((await service.state(first.id)).revision, preview.revision)
  await assert.rejects(service.apply(second.id, { ...remove, revision: preview.revision }), { code: 'CONFLICT' })
  const results = await Promise.allSettled([service.apply(first.id, { ...remove, revision: preview.revision }), service.apply(first.id, { ...remove, revision: preview.revision })])
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT')
  const resumed = new MobileServerPack(workspace)
  const removed = await resumed.state(first.id)
  assert.deepEqual(names(removed.available), ['common.jar'])
  assert.equal(removed.lastChange.included, false)
  assert.deepEqual(names((await resumed.state(second.id)).mods), names(initial.mods))
  console.log('PASS side-specific preview, cross-project and concurrent revision rejection, persisted readback')

  const add = { operation: 'add', key: remove.key }
  const addPreview = await resumed.preview(first.id, add)
  assert.deepEqual(addPreview.after, { included: true, count: 3 })
  const added = await resumed.apply(first.id, { ...add, revision: addPreview.revision })
  assert.deepEqual(names(added.mods), names(initial.mods))
  assert.notEqual(added.revision, initial.revision)
  const undo = { operation: 'restore', key: remove.key }
  const undoPreview = await resumed.preview(first.id, undo)
  const restored = await resumed.apply(first.id, { ...undo, revision: undoPreview.revision })
  assert.deepEqual(names(restored.available), ['common.jar'])
  assert.equal(restored.lastChange, undefined)
  const actual = await fs.readFile(path.join(first.path, 'mods', 'common.jar'))
  assert.equal(digest(actual), preview.mod.sha256)
  const locked = path.join(first.path, 'mods', 'locked.jar')
  const oldLocked = await fs.readFile(locked)
  const lockedChange = { operation: 'remove', key: 'mod:locked.jar' }
  const stale = await resumed.preview(first.id, lockedChange)
  await fs.writeFile(locked, Buffer.alloc(oldLocked.length))
  await assert.rejects(resumed.apply(first.id, { ...lockedChange, revision: stale.revision }), { code: 'CONFLICT' })
  assert.ok((await resumed.state(first.id)).skipped.some(row => row.fileName === 'locked.jar'))
  await fs.writeFile(locked, oldLocked)
  await resumed.clearProject(first.id)
  assert.deepEqual(names((await resumed.state(first.id)).mods), names(initial.mods))
  console.log('PASS add, undo and purge of project membership while retaining original JAR bytes')
  await testMcp()
} catch (error) {
  console.error(error)
  throw error
} finally {
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temporary)
  assert.ok(path.basename(resolved).startsWith('modmind-server-pack-'))
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
}
