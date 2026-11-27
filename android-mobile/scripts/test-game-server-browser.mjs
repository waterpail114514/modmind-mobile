import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline'
import { createRequire } from 'node:module'
import { buffer } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import yazl from 'yazl'

const mobile = path.resolve(import.meta.dirname, '..')
const repo = path.dirname(mobile)
const require = createRequire(path.join(repo, 'package.json'))
const { chromium } = require('playwright')
const observe = process.argv.includes('--observe')
const control = process.argv.includes('--control')
const isolatedBundle = observe || control
const output = path.join(mobile, 'test-results', control ? 'game-server-control-browser' : observe ? 'game-server-observation-browser' : 'game-server-browser')
const jar = process.env.MODMIND_TEST_SERVER_JAR || path.join(mobile, 'test-results/b00/downloads/server-1.21.1.jar')
const javaHome = process.env.JAVA_HOME
assert.ok(javaHome, 'Set JAVA_HOME to a Java 21 installation')
await fs.mkdir(output, { recursive: true })
const root = await fs.mkdtemp(path.join(output, 'data-'))
const dist = isolatedBundle ? path.join(root, 'bundle') : path.join(mobile, 'dist')
const runtime = path.join(dist, 'runtime')
const webRoot = path.join(dist, 'web')
const backendFile = path.join(runtime, 'server.mjs')
if (isolatedBundle) {
  const { build } = await import('vite')
  const react = (await import('@vitejs/plugin-react')).default
  await fs.mkdir(runtime, { recursive: true })
  await Promise.all([
    require('esbuild').build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: backendFile,
      bundle: true, platform: 'node', format: 'esm', external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'],
      banner: { js: `import { createRequire as __testRequire } from 'node:module'; const require = __testRequire(${JSON.stringify(import.meta.url)})` } }),
    fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs')),
    fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}'),
    build({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'warn',
      resolve: { alias: Object.fromEntries(['react', 'react-dom', 'lucide-react'].map(name => [name, path.join(repo, 'node_modules', name)])) },
      build: { outDir: webRoot, emptyOutDir: false, chunkSizeWarningLimit: 700 } })
  ])
}
const { startMobileServer } = await import(pathToFileURL(backendFile).href)
const token = 'c'.repeat(64)
const backend = await startMobileServer({ root, runtime, javaHome, gradleHome: path.join(root, 'gradle'), token, port: 20418 })
const base = 'http://127.0.0.1:20418'
const web = http.createServer(async (request, response) => {
  try {
    const relative = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
    const file = path.resolve(webRoot, relative)
    if (!file.startsWith(webRoot + path.sep)) throw Error('path')
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.html': 'text/html' }
    response.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream')
    response.end(await fs.readFile(file))
  } catch { response.writeHead(404); response.end() }
})

async function rpc(action, input, expected = 200, auth = token) {
  const response = await fetch(base + '/rpc', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': auth },
    body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(15_000)
  })
  const value = await response.json()
  assert.equal(response.status, expected, JSON.stringify(value.error))
  return value
}

function mcpClient(configFile) {
  const child = spawn(process.execPath, [path.join(runtime, 'mcp-server.mjs')], {
    env: { ...process.env, MODMIND_BRIDGE_CONFIG: configFile }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true
  })
  let sequence = 0
  const pending = new Map()
  const reader = readline.createInterface({ input: child.stdout })
  reader.on('line', line => {
    const value = JSON.parse(line)
    pending.get(value.id)?.(value)
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(Error('MCP timeout ' + method)) }, 15_000)
    pending.set(id, value => { clearTimeout(timer); pending.delete(id); resolve(value.result) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  return { request, close: () => { reader.close(); child.kill() } }
}

let browser, mcp
try {
  const project = await rpc('create', { name: '服务端验证', namespace: 'server_ui', kind: 'modpack' })
  const scope = { projectId: project.id }
  const state = () => rpc('query', { ...scope, operation: 'game_server' })
  const task = (operation, input = {}, status = 200) => rpc('task', { ...scope, operation, ...input }, status)
  const readSession = await rpc('session', { ...scope, readOnly: true })
  const readToken = JSON.parse(await fs.readFile(readSession.configFile, 'utf8')).token
  assert.equal((await rpc('task', { ...scope, operation: 'server_start', acceptEula: true }, 403, readToken)).error.code, 'READ_ONLY')
  const deniedUpload = await fetch(base + '/server-core?projectId=' + project.id, {
    method: 'POST', headers: { 'x-modmind-token': readToken }, body: 'ignored'
  })
  assert.equal(deniedUpload.status, 403)
  const writeSession = await rpc('session', { ...scope, readOnly: false })
  mcp = mcpClient(writeSession.configFile)
  await mcp.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'game-server', version: '1' } })
  const tools = (await mcp.request('tools/list', {})).tools
  assert.match(JSON.stringify(tools.find(tool => tool.name === 'modmind_mobile_task').inputSchema), /server_scenario/)
  const tool = (name, args) => mcp.request('tools/call', { name: 'modmind_mobile_' + name, arguments: args })
  const readTool = async () => JSON.parse((await tool('query', { operation: 'game_server' })).content[0].text)
  assert.equal((await readTool()).stage, 'idle')
  await task('server_start', { acceptEula: false }, 400)
  const bytes = await fs.readFile(jar)
  const upload = body => fetch(base + `/server-core?projectId=${project.id}&name=official-test.jar`, {
    method: 'POST', headers: { 'x-modmind-token': token }, body, signal: AbortSignal.timeout(30_000)
  })
  const invalid = Buffer.from(bytes)
  invalid[64] ^= 1
  const rejected = await upload(invalid)
  assert.equal(rejected.status, 400)
  assert.match((await rejected.json()).error.message, /校验/)
  assert.equal((await state()).core, undefined)

  await new Promise(resolve => web.listen(20419, '127.0.0.1', resolve))
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 320, height: 716 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12_000)
  await page.exposeFunction('__androidFixture', async (method, input) => {
    if (method === 'rpc') return rpc(input.action, input.input)
    if (['connect', 'environment'].includes(method)) return { connected: true, bundled: true, version: 'fixture' }
    if (method === 'pickServerCore') {
      assert.equal(input.projectId, project.id)
      const response = await upload(bytes)
      const value = await response.json()
      assert.equal(response.status, 200, JSON.stringify(value.error))
      return value
    }
    return {}
  })
  await page.addInitScript(() => {
    window.ModMindNative = { invoke(id, method, input) {
      void window.__androidFixture(method, JSON.parse(input)).then(
        value => window.__modmindReply(id, { ok: true, value }),
        error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
      )
    } }
  })
  const button = name => page.getByRole('button', { name, exact: true })
  await page.goto('http://127.0.0.1:20419')
  await button('添加项目内容').click()
  await button('本地服务端').click()
  await button('导入原版核心').click()
  await button('启动本地服务端').waitFor()
  assert.equal((await state()).core.source, 'file')
  assert.ok(!(await fs.readdir((await backend.workspace.project(project.id)).path)).includes('official-test.jar'))
  const viaMcp = tool('task', { operation: 'server_start', acceptEula: true })
  let pending
  for (let i = 0; i < 20 && !pending; i++) {
    pending = (await rpc('settings', { operation: 'approvals' })).pending[0]
    if (!pending) await delay(100)
  }
  assert.ok(pending, 'EULA confirmation is required for MCP')
  await rpc('settings', { operation: 'decide', id: pending.id, allow: false })
  assert.equal((await viaMcp).isError, true)
  assert.equal((await state()).sessionId, undefined)
  await button('启动本地服务端').click()
  await page.getByText('服务端已就绪', { exact: true }).waitFor({ timeout: 125_000 })
  const first = await readTool()
  assert.equal(first.running, true)
  assert.match(first.address, /^127\.0\.0\.1:\d+$/)
  const other = await rpc('create', { name: '会话隔离验证', namespace: 'server_other', kind: 'modpack' })
  const cross = await tool('query', { projectId: other.id, operation: 'game_server' })
  assert.equal(cross.isError, true)
  assert.equal((await task('build', {}, 400)).error.code, 'TASK_BUSY')
  assert.equal((await rpc('project', { ...scope, operation: 'archive' }, 400)).error.code, 'TASK_BUSY')
  assert.equal((await rpc('settings', { operation: 'clear_cache', target: 'gameServer', confirmed: true }, 400)).error.code, 'TASK_BUSY')

  if (control) {
    await page.getByText('会话控制', { exact: true }).click()
    await button('暂停世界').click()
    await page.getByText('世界已暂停', { exact: true }).waitFor()
    const paused = (await state()).control
    assert.equal(paused.sessionId, first.sessionId)
    assert.equal(paused.ticks, 'frozen')
    await button('关闭本地服务端').click()
    await button('添加项目内容').click()
    await button('本地服务端').click()
    await page.getByText('世界已暂停', { exact: true }).click()
    assert.deepEqual((await state()).control, paused)
    await button('接管并恢复世界').click()
    await page.getByText('你已接管命令', { exact: true }).waitFor()
    const taken = (await state()).control
    assert.equal(taken.sessionId, first.sessionId)
    assert.equal(taken.ticks, 'running')
    assert.ok(taken.evidence.seq > paused.evidence.seq)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
    await page.screenshot({ path: path.join(output, 'takeover-320.png') })
    await button('交回工作台').click()
    await page.getByText('会话控制', { exact: true }).waitFor()
    assert.equal((await state()).control.mode, 'shared')
    console.log('PASS 320px UI paused the real world, reopened the same paused instance, took over and handed back command control')
  }

  await page.getByLabel('服务端命令', { exact: true }).fill('say BrowserMcpProof')
  await page.getByLabel('预期日志（可选）').fill('BrowserMcpProof')
  await button('执行命令').click()
  await page.getByText('本次服务端场景通过', { exact: true }).waitFor()
  assert.equal((await readTool()).lastScenario.sessionId, first.sessionId)
  const failure = await tool('task', { operation: 'server_scenario', sessionId: first.sessionId, steps: [{ command: 'list', expect: ['BrowserMcpProof'], timeoutMs: 1000 }] })
  assert.equal(Boolean(failure.isError), false, JSON.stringify(failure))
  await page.getByText('本次服务端场景未通过', { exact: true }).waitFor()
  await page.getByText('本次服务端场景未通过', { exact: true }).click()
  await page.getByText('缺少日志内容 BrowserMcpProof', { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.screenshot({ path: path.join(output, 'console-320.png') })
  let observation
  if (observe) {
    await page.getByText('观察服务端世界', { exact: true }).click()
    await button('读取当前世界').click()
    await page.getByText('在线玩家 0/1', { exact: true }).waitFor()
    const before = (await state()).lastObservation
    const spawn = await task('server_command', { sessionId: first.sessionId,
      command: 'summon minecraft:armor_stand ~ ~ ~ {Marker:1b,NoGravity:1b}', expect: ['Summoned new Armor Stand'] })
    assert.ok(spawn.passed)
    await button('读取当前世界').click()
    await page.getByText('控制台执行点周围 64 格 · 已加载非玩家实体 ' + (before.entities.count + 1), { exact: true }).waitFor()
    await page.getByText('本次观察日志', { exact: true }).click()
    observation = (await state()).lastObservation
    assert.equal(observation.sessionId, first.sessionId)
    assert.ok(observation.firstSeq > spawn.lastSeq)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
    await page.screenshot({ path: path.join(output, 'observation-320.png') })
    console.log('PASS 320px observation UI refreshes actual dedicated server entities, evidence and player roster')
  }
  await button('重启').click()
  await page.getByRole('alertdialog').getByRole('button', { name: '重启', exact: true }).click()
  await page.getByText('服务端已就绪', { exact: true }).waitFor({ state: 'hidden' })
  await page.getByText('服务端已就绪', { exact: true }).waitFor({ timeout: 125_000 })
  const second = await state()
  assert.notEqual(second.sessionId, first.sessionId)
  assert.equal(second.lastScenario, undefined)
  if (control) assert.equal(second.control, undefined)
  if (observe) {
    assert.equal(second.lastObservation, undefined)
    assert.equal((await rpc('query', { ...scope, operation: 'server_observe', sessionId: first.sessionId }, 400)).error.code, 'FAILED')
  }
  await task('server_command', { command: 'say stale', sessionId: first.sessionId }, 400)
  await button('停止').click()
  await page.getByText('服务端已停止', { exact: true }).waitFor({ timeout: 30_000 })
  assert.equal((await state()).running, false)
  assert.equal((await fs.readdir(path.join(root, 'game-server'))).some(name => name.startsWith('session-')), false)

  const archive = new yazl.ZipFile()
  archive.addBuffer(Buffer.from(JSON.stringify({ schemaVersion: 1, id: 'ui_server_fixture', version: '1.0.0', environment: 'server' })), 'fabric.mod.json')
  archive.addBuffer(Buffer.alloc(2048), 'fixture.bin', { compress: false })
  archive.end()
  const installed = await fetch(base + `/upload?projectId=${project.id}&name=server-fixture.jar`, {
    method: 'POST', headers: { 'x-modmind-token': token }, body: await buffer(archive.outputStream)
  })
  assert.equal(installed.status, 200, JSON.stringify(await installed.json()))
  await page.locator('summary').getByText('服务端模组清单', { exact: true }).click()
  const manifest = page.getByRole('region', { name: '服务端模组清单' })
  await manifest.getByText('服务端模组 · 1', { exact: true }).waitFor()
  await button('移出 server-fixture.jar').click()
  await page.getByRole('alertdialog').getByRole('button', { name: '移出', exact: true }).click()
  await manifest.getByText('服务端模组 · 0', { exact: true }).waitFor()
  await button('撤销上次变更').click()
  await page.getByRole('alertdialog').getByRole('button', { name: '撤销', exact: true }).click()
  await manifest.getByText('服务端模组 · 1', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'manifest-320.png') })
  const storage = () => rpc('settings', { operation: 'storage' }).then(result => result.entries.find(entry => entry.id === 'gameServer').bytes)
  assert.ok(await storage() > bytes.length)
  await rpc('settings', { operation: 'clear_cache', target: 'gameServer', confirmed: true })
  assert.equal(await storage(), 0)
  assert.equal((await state()).officialCached, false)
  assert.equal((await state()).sessionId, second.sessionId)
  assert.deepEqual(errors, [])
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ passed: true, at: new Date().toISOString(), viewport: 320, server: 'Minecraft Java 1.21.1', observation, sessionIds: [first.sessionId, second.sessionId] }, null, 2))
  console.log('PASS bounded core import, UI EULA and lifecycle, current-log assertions, scope and process serialization through real MCP and Minecraft')
} finally {
  mcp?.close()
  await browser?.close()
  await backend.gameServer.dispose()
  await Promise.all([new Promise(resolve => backend.server.close(resolve)), new Promise(resolve => web.close(resolve))])
}
