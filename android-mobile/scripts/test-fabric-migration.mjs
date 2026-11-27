import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { verifyFabricJar } from './fixtures/fabric-version-fixture.mjs'

const javaHome = process.env.JAVA_HOME
const cacheRoot = process.env.MODMIND_MIGRATION_GRADLE_CACHE
const uiOnly = process.argv.includes('--ui-only')
assert.ok(uiOnly || javaHome && cacheRoot, 'Set JAVA_HOME to Java 21 and MODMIND_MIGRATION_GRADLE_CACHE to the host two-version Fabric build cache')
const mobile = path.resolve(import.meta.dirname, '..'), repo = path.dirname(mobile)
const scratch = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'modmind-fabric-migration-'))
const root = path.join(scratch, 'data'), runtime = path.join(scratch, 'runtime'), gradleHome = path.join(scratch, 'gradle')
const output = path.join(mobile, 'test-results', 'fabric-migration', String(Date.now()))
await Promise.all([fs.mkdir(runtime), fs.mkdir(output, { recursive: true })])
const token = randomBytes(32).toString('hex'), children = [], checks = []
const report = { checks, builds: [], isolatedBuildRoot: scratch }
const pass = message => { checks.push(message); console.log('PASS ' + message) }
let backend
const until = async (read, timeout = 120_000) => {
  const deadline = Date.now() + timeout
  do { const value = await read(); if (value) return value; await delay(300) } while (Date.now() < deadline)
  throw Error('Timed out awaiting real task state')
}
const descriptor = 'src/main/resources/fabric.mod.json'
const known = ['gradle.properties', 'build.gradle', descriptor, 'src/main/java/dev/modmind/migration_fixture/ModMindEntry.java']
const unknown = 'src/main/java/dev/modmind/migration_fixture/NewerApi.java'

async function verifyMobile(rpc, project) {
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
    await page.addInitScript(id => {
      localStorage.setItem('modmind.mobile.project', id)
      localStorage.setItem('modmind.mobile.surface', 'workspace')
      window.ModMindNative = { invoke(key, method, input) {
        window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(key, { ok: true, value }), error => window.__modmindReply(key, { ok: false, error: { message: error.message } }))
      } }
    }, project.id)
    const button = name => page.getByRole('button', { name, exact: true })
    await page.goto('http://127.0.0.1:' + web.address().port)
    await button('当前项目').tap()
    await button('管理项目 ' + project.name).tap()
    await page.getByText('版本迁移', { exact: true }).tap()
    await button('预览迁移').tap()
    await page.getByLabel('版本迁移变更').getByText(/options.release · 21 → 17/).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.getByLabel('版本迁移变更').scrollIntoViewIfNeeded()
    await page.screenshot({ path: path.join(output, 'migration-preview-320.png') })
    await button('创建迁移副本').tap()
    const dialog = page.getByRole('alertdialog', { name: '创建版本迁移副本？' })
    await dialog.getByRole('button', { name: '取消', exact: true }).tap()
    assert.equal((await rpc('query', { operation: 'projects' })).projects.length, 1)
    await button('创建迁移副本').tap()
    await dialog.getByRole('button', { name: '创建迁移副本', exact: true }).tap()
    await button('打开副本并构建').tap()
    await page.getByRole('dialog', { name: '构建记录', exact: true }).waitFor()
    await button('关闭构建记录').tap()
    await button('当前项目').getByText('1.20.1', { exact: true }).waitFor()
    await button('当前项目').tap()
    await button(project.name).tap()
    await button('当前项目').getByText('1.21.1', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser?.close()
    web.closeAllConnections()
    await new Promise(resolve => web.close(resolve))
  }
}

try {
  const inputs = uiOnly ? [] : ['wrapper/dists/gradle-9.5.1-bin', 'caches/modules-2', 'caches/fabric-loom']
  for (const relative of inputs) {
    const destination = path.join(gradleHome, relative)
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.cp(path.join(cacheRoot, relative), destination, { recursive: true, filter: file => !/\.(?:lock|lck|part)$/i.test(file) })
  }
  for (const file of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', file), path.join(runtime, file))
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  const portProbe = net.createServer()
  await new Promise(resolve => portProbe.listen(0, '127.0.0.1', resolve))
  const port = portProbe.address().port
  await new Promise(resolve => portProbe.close(resolve))
  const server = path.join(scratch, 'server.mjs')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: server, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'] })
  const { startMobileServer } = await import(pathToFileURL(server))
  backend = await startMobileServer({ root, runtime, gradleHome, token, port, javaHome })
  const request = (route, options) => fetch('http://127.0.0.1:' + port + route, { ...options, headers: { 'x-modmind-token': token, ...options?.headers }, signal: AbortSignal.timeout(60_000) })
  const rpc = async (action, input, expected = 200) => {
    const response = await request('/rpc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) })
    const result = await response.json()
    assert.equal(response.status, expected, JSON.stringify(result))
    return result
  }
  const setting = await rpc('settings', { operation: 'read' })
  await rpc('settings', { operation: 'save', revision: setting.revision, patch: { approvalMode: 'managed', gradleDownloadSource: 'official' } })
  const mcp = async (projectId, readOnly = false) => {
    const session = await rpc('session', { projectId, readOnly })
    const child = spawn(process.execPath, [path.join(runtime, 'mcp-server.mjs')], { env: { ...process.env, MODMIND_BRIDGE_CONFIG: session.configFile }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    children.push(child)
    let id = 0
    const pending = new Map()
    readline.createInterface({ input: child.stdout }).on('line', line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply) })
    const send = (method, params) => new Promise((resolve, reject) => {
      const index = ++id, timer = setTimeout(() => { pending.delete(index); reject(Error('MCP timeout: ' + method)) }, 60_000)
      pending.set(index, reply => { clearTimeout(timer); pending.delete(index); reply.error ? reject(Error(reply.error.message)) : resolve(reply.result) })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: index, method, params }) + '\n')
    })
    await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'fabric-migration-proof', version: '1' } })
    return { tools: (await send('tools/list', {})).tools, call: (name, args) => send('tools/call', { name: 'modmind_mobile_' + name, arguments: args }) }
  }
  const readResult = (reply, successful = true) => {
    assert.equal(!reply.isError, successful, JSON.stringify(reply))
    return JSON.parse(reply.content[0].text)
  }
  const projectCount = async () => (await rpc('query', { operation: 'projects' })).projects.length
  const files = (projectId, relative) => rpc('query', { operation: 'read', projectId, path: relative })
  const replace = async (projectId, relative, update) => {
    const document = await files(projectId, relative)
    const content = update(document.content)
    await rpc('write', { operation: 'save', projectId, path: relative, revision: document.revision, content })
    return content
  }
  const terminal = id => until(async () => {
    const job = await rpc('job', { operation: 'status', jobId: id })
    return job.status !== 'running' && job
  })
  const project = await rpc('create', { name: '迁移验证', namespace: 'migration_fixture', kind: 'mod' })
  if (uiOnly) {
    await verifyMobile(rpc, project)
    pass('320px Chromium 预览、确认取消、创建副本、打开构建和切回原项目')
  } else {
    const readOriginal = async () => Promise.all([...known, unknown].map(file => files(project.id, file).then(document => document.content)))
    const writer = await mcp(project.id)
    const reader = await mcp(project.id, true)
    assert.match(JSON.stringify(writer.tools.find(tool => tool.name === 'modmind_mobile_project')), /fabric_migration_apply/)
    await replace(project.id, known[0], content => content.replace('org.gradle.caching=true', 'org.gradle.caching=false'))
    await replace(project.id, descriptor, content => content.replace('"java": ">=21"', '"java": ">=21",\n    "fixture_dependent": "*"'))
    const incompatible = 'package dev.modmind.migration_fixture;\nimport net.minecraft.world.item.component.BundleContents;\nfinal class NewerApi { BundleContents proof; }\n'
    await rpc('write', { operation: 'save', projectId: project.id, path: unknown, revision: null, content: incompatible })
    const original = await readOriginal()
    const previewInput = { operation: 'fabric_migration_preview', target: '1.20.1' }
    const preview = readResult(await reader.call('project', previewInput))
    assert.equal(preview.verification, 'build_required')
    assert.equal(preview.javaFiles, 2)
    assert.equal(preview.changes.length, 5)
    assert.deepEqual(preview.blockers, [])
    const input = { operation: 'fabric_migration_apply', target: '1.20.1', revision: preview.revision, confirmed: true }
    const other = await rpc('create', { name: '独立项目', namespace: 'migration_other', kind: 'mod' })
    assert.equal((await writer.call('project', { ...previewInput, projectId: other.id })).isError, true)
    assert.equal((await reader.call('project', input)).isError, true)
    const { confirmed, ...unconfirmed } = input
    assert.equal((await writer.call('project', unconfirmed)).isError, true)
    const decide = async allow => {
      const result = writer.call('project', input)
      const approval = await until(async () => (await rpc('settings', { operation: 'approvals' })).pending.find(item => item.projectId === project.id))
      assert.match(approval.detail, /1\.20\.1.*保留原项目/)
      await rpc('settings', { operation: 'decide', id: approval.id, allow })
      return result
    }
    const count = await projectCount()
    assert.equal((await decide(false)).isError, true)
    assert.equal(await projectCount(), count)
    await replace(project.id, unknown, content => content + '// preview became stale\n')
    const stale = await terminal(readResult(await decide(true)).id)
    assert.equal(stale.status, 'failed')
    assert.match(stale.error, /重新预览/)
    assert.equal(await projectCount(), count)
    await replace(project.id, unknown, () => incompatible)
    assert.equal(readResult(await writer.call('project', previewInput)).revision, preview.revision)
    const completed = await terminal(readResult(await decide(true)).id)
    assert.equal(completed.status, 'completed', JSON.stringify(completed))
    const copy = completed.result.project
    assert.equal(completed.result.sourceProjectId, project.id)
    assert.equal(copy.minecraftVersion, '1.20.1')
    assert.notEqual(copy.id, project.id)
    assert.deepEqual(await readOriginal(), original)
    assert.equal((await files(copy.id, unknown)).content, incompatible)
    assert.equal(JSON.parse((await files(copy.id, descriptor)).content).depends.fixture_dependent, '*')
    pass('MCP 发现、只读与跨项目边界、确认拒绝、过期预览和正式批准，原项目逐字保留')

    const buildCopy = async (targetProject, expected, { offline = true, requireApi = false } = {}) => {
      const targetClient = await mcp(targetProject.id)
      const task = readResult(await targetClient.call('task', { operation: 'build', offline }))
      const ended = await until(async () => (await rpc('query', { operation: 'tasks', projectId: targetProject.id })).tasks.find(row => row.id === task.id && row.status !== 'running'), 600_000)
      const log = await rpc('query', { operation: 'task_log', projectId: targetProject.id, taskId: task.id })
      await fs.writeFile(path.join(output, task.id + '-log.json'), JSON.stringify({ task: ended, log }, null, 2))
      assert.equal(ended.status, expected, log.content)
      if (expected === 'failed') {
        assert.match(log.content, /BundleContents|package net\.minecraft\.world\.item\.component does not exist/)
        assert.ok(log.locations.some(location => location.path === unknown && location.line === 2))
        assert.deepEqual(ended.artifacts, [])
        report.builds.push({ taskId: task.id, target: targetProject.minecraftVersion, expected, diagnostic: 'BundleContents unavailable' })
        return
      }
      assert.match(log.content, /> Task :compileJava\s*\r?\n/)
      const artifact = ended.artifacts.find(item => item.name.endsWith('.jar'))
      const response = await request('/artifact/' + artifact.id)
      assert.ok(response.ok)
      const proof = await verifyFabricJar(Buffer.from(await response.arrayBuffer()), artifact, targetProject.namespace, targetProject.minecraftVersion, { requireApi })
      report.builds.push({ taskId: task.id, offline, ...proof })
    }
    await buildCopy(copy, 'failed')
    await replace(copy.id, unknown, () => 'package dev.modmind.migration_fixture;\nfinal class NewerApi {}\n')
    await buildCopy(copy, 'completed')
    const back = await rpc('project', { operation: 'fabric_migration_preview', projectId: copy.id, target: '1.21.1' })
    const restored = await terminal((await rpc('project', { operation: 'fabric_migration_apply', projectId: copy.id, target: back.target, revision: back.revision, confirmed: true })).id)
    assert.equal(restored.status, 'completed', JSON.stringify(restored))
    await buildCopy(restored.result.project, 'completed')
    assert.deepEqual(await readOriginal(), original)
    pass('真实 Gradle 检出未迁移 Minecraft API，修正副本后两方向真实构建成功')

    const apiProject = await rpc('create', { name: 'Fabric API 测试', namespace: 'migration_with_api', kind: 'mod', minecraftVersion: '1.20.1' })
    await replace(apiProject.id, 'gradle.properties', content => content.replace('org.gradle.caching=true', 'org.gradle.caching=false'))
    const apiInput = { operation: 'fabric_migration_preview', projectId: apiProject.id, target: '1.21.1' }
    const apiPreview = await rpc('project', apiInput)
    assert.deepEqual(apiPreview.changes.find(item => item.setting === 'fabric_api_version'), {
      path: 'gradle.properties', setting: 'fabric_api_version', before: '0.92.11+1.20.1', after: '0.116.15+1.21.1'
    })
    const withApi = await terminal((await rpc('project', { ...apiInput, operation: 'fabric_migration_apply', revision: apiPreview.revision, confirmed: true })).id)
    assert.equal(withApi.status, 'completed', JSON.stringify(withApi))
    assert.match((await files(withApi.result.project.id, 'gradle.properties')).content, /fabric_api_version=0\.116\.15\+1\.21\.1/)
    await replace(apiProject.id, 'build.gradle', content => content + '\ndependencies { modImplementation("dev.fixture:unknown:1.0") }\n')
    const blocked = await rpc('project', apiInput)
    assert.equal(blocked.revision, null)
    assert.match(blocked.blockers[0], /自定义/)
    assert.equal((await rpc('project', { ...apiInput, target: '1.20.4' }, 400)).error.code, 'VALIDATION')
    pass('Fabric API 固定版本迁移，自定义 Gradle 及未支持目标拒绝应用')
    if (process.argv.includes('--with-api')) {
      await buildCopy(withApi.result.project, 'completed', { offline: false, requireApi: true })
      pass('实际从官方仓库解析迁移后的 Fabric API 并编译 1.21.1 JAR')
    }
  }
} catch (error) {
  report.failure = error.message
  throw error
} finally {
  for (const child of children) child.kill()
  await backend?.closeRuntime()
  if (backend) await new Promise(resolve => { backend.server.closeAllConnections(); backend.server.close(resolve) })
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2))
  console.log(output)
}
