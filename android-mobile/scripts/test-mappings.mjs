// Uses the real workbench MCP, scoped temporary projects and upstream HTTPS.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { openConnectProxy } from './fixtures/phone-connect-proxy.mjs'

const mobile = path.resolve(import.meta.dirname, '..')
const temporary = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temporary, 'modmind-mapping-test-'))
const data = path.join(root, 'data')
const runtime = path.join(root, 'runtime')
const output = path.join(mobile, 'test-results/mappings-host')
const token = createHash('sha256').update(randomUUID()).digest('hex')
const pageClass = 'net/minecraft/world/entity/LivingEntity'
const proxyHost = 'mappings.dev'
let backend, proxy, blocked
const clients = []

async function startMcp(projectId, capabilities) {
  const { configFile } = await call('session', { projectId, readOnly: true, capabilities })
  const child = spawn(process.execPath, [path.join(runtime, 'mcp-server.mjs')], {
    env: { ...process.env, MODMIND_BRIDGE_CONFIG: configFile }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']
  })
  const closed = once(child, 'close')
  const reader = readline.createInterface({ input: child.stdout })
  const pending = new Map()
  let sequence = 0
  reader.on('line', line => { const reply = JSON.parse(line); pending.get(reply.id)?.(reply) })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => { pending.delete(id); reject(Error('MCP timeout: ' + method)) }, 60_000)
    pending.set(id, reply => {
      clearTimeout(timeout)
      pending.delete(id)
      if (reply.error) reject(Error(JSON.stringify(reply.error)))
      else resolve(reply.result)
    })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  clients.push(async () => { reader.close(); child.kill(); await closed })
  await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mapping-fixture', version: '1' } })
  const { tools } = await request('tools/list', {})
  const definition = tools.find(tool => tool.name === 'modmind_mobile_query')
  assert.equal(JSON.stringify(definition).includes('mapping_search'), !capabilities || capabilities.includes('research'))
  return input => request('tools/call', { name: 'modmind_mobile_query', arguments: input })
}

const toolText = reply => reply.content.find(part => part.type === 'text').text
const ok = reply => { assert.ok(!reply.isError, toolText(reply)); return JSON.parse(toolText(reply)) }
const deny = (reply, pattern) => { assert.equal(reply.isError, true); assert.match(toolText(reply), pattern) }
const call = async (action, input) => {
  const response = await fetch('http://127.0.0.1:' + backend.server.address().port + '/rpc', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token },
    body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(60_000)
  })
  const value = await response.json()
  assert.ok(response.ok, JSON.stringify(value))
  return value
}
const setProxy = async url => {
  const { revision } = await call('settings', { operation: 'read' })
  await call('settings', { operation: 'save', revision, patch: { networkProxyUrl: url } })
}

async function checkBrowser(projectId, olderProjectId) {
  const { build: buildWeb, preview } = await import('vite')
  const react = (await import('@vitejs/plugin-react')).default
  const { chromium } = createRequire(path.join(mobile, '../package.json'))('playwright')
  const webRoot = path.join(root, 'web')
  const alias = Object.fromEntries(['react', 'react-dom', 'lucide-react'].map(name => [name, path.join(mobile, '../node_modules', name)]))
  await buildWeb({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'warn', resolve: { alias },
    build: { outDir: webRoot, chunkSizeWarningLimit: 700 } })
  const web = await preview({ root: mobile, configFile: false, build: { outDir: webRoot }, preview: { port: 0, host: '127.0.0.1' }, logLevel: 'warn' })
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport: { width: 320, height: 716 }, isMobile: true, hasTouch: true })
    const errors = []
    const links = []
    let rejectLinks = false
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('__androidFixture', (method, input) => {
      if (method === 'rpc') return call(input.action, input.input)
      if (method === 'openUrl') {
        links.push(input.url)
        if (rejectLinks) throw Error('无法打开外部链接')
      }
      return { connected: true, bundled: true, version: 'fixture' }
    })
    await page.addInitScript(id => {
      localStorage.setItem('modmind.mobile.project', new URLSearchParams(location.search).get('fixtureProject') || id)
      localStorage.setItem('modmind.mobile.surface', 'workspace')
      window.ModMindNative = { invoke(call, method, input) {
        void window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(call, { ok: true, value }),
          error => window.__modmindReply(call, { ok: false, error: { message: error.message } }))
      } }
    }, projectId)
    const url = 'http://127.0.0.1:' + web.httpServer.address().port
    const button = name => page.getByRole('button', { name, exact: true })
    const openMappings = async () => {
      await button('添加项目内容').click()
      await button('项目文件').click()
      await page.getByLabel('文件列表操作').click()
      await button('映射查询').click()
    }
    await page.goto(url)
    await openMappings()
    await button('Fabric 文档 · 1.21.1').click()
    await button('查看 mappings.dev 来源').click()
    await page.screenshot({ path: path.join(output, 'navigation-320.png') })
    await page.getByLabel('类名', { exact: true }).fill('LivingEntity')
    await button('查找类').click()
    await button(pageClass.replaceAll('/', '.')).click()
    await page.getByLabel('成员名或签名').fill('getHealth')
    await page.getByLabel('成员类型').selectOption('method')
    await button('查找成员').click()
    await page.getByText('getHealth()', { exact: true }).first().waitFor()
    await button('查看 mappings.dev 来源').click()
    rejectLinks = true
    await button('Fabric 文档 · 1.21.1').click()
    await page.getByRole('alert').getByText('无法打开外部链接', { exact: true }).waitFor()
    assert.ok(await page.getByText('getHealth()', { exact: true }).first().isVisible())
    await page.getByLabel('成员名或签名').fill('DATA_HEALTH_ID')
    await page.getByLabel('成员类型').selectOption('field')
    await button('查找成员').click()
    await page.getByText('DATA_HEALTH_ID', { exact: true }).first().waitFor()
    rejectLinks = false
    await button('查看 mappings.dev 来源').click()
    await page.getByRole('alert').getByText('无法打开外部链接', { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    await page.screenshot({ path: path.join(output, 'members-320.png') })
    await button('返回文件').click()
    await page.getByLabel('文件列表操作').waitFor()
    await page.goto(`${url}?fixtureProject=${olderProjectId}`)
    await openMappings()
    await button('Fabric 文档 · 通用入口').click()
    await button('查看 mappings.dev 来源').click()
    assert.deepEqual(links, [
      'https://docs.fabricmc.net/1.21.1/', 'https://mappings.dev/1.21.1/index.html',
      `https://mappings.dev/1.21.1/${pageClass}.html`, 'https://docs.fabricmc.net/1.21.1/',
      `https://mappings.dev/1.21.1/${pageClass}.html`, 'https://docs.fabricmc.net/', 'https://mappings.dev/1.20.1/index.html'
    ])
    assert.deepEqual(errors, [])
    console.log('PASS real 320px browser workbench, exact/generic upstream links and continued cached use after link failure')
    return { width: 320, links, cacheUsableAfterLinkFailure: true }
  } finally { await browser?.close(); await new Promise(resolve => web.httpServer.close(resolve)) }
}

try {
  await Promise.all([fs.mkdir(data), fs.mkdir(runtime), fs.mkdir(output, { recursive: true })])
  const entry = path.join(runtime, 'server.mjs')
  await Promise.all([
    build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: entry, bundle: true, platform: 'node', format: 'esm',
      external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'],
      banner: { js: `import { createRequire as testRequire } from 'node:module'; const require = testRequire(${JSON.stringify(import.meta.url)})` } }),
    fs.copyFile(path.join(mobile, '../modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs')),
    ...['gradlew', 'gradle-wrapper.jar'].map(name => fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper', name), path.join(runtime, name))),
    fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  ])
  const { startMobileServer } = await import(pathToFileURL(entry).href)
  const reservation = net.createServer().listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const { port } = reservation.address()
  await new Promise(resolve => reservation.close(resolve))
  const start = () => startMobileServer({ root: data, runtime, gradleHome: path.join(data, 'gradle'), token, port })
  backend = await start()
  proxy = await openConnectProxy({ allow: [proxyHost] })
  blocked = await openConnectProxy({ allow: [], reject: [proxyHost] })
  await setProxy(proxy.url)
  const create = (name, minecraftVersion) => call('create', { name, namespace: name, kind: 'mod', loader: 'fabric', minecraftVersion })
  const projects = await Promise.all([create('mapping_old', '1.20.1'), create('mapping_new', '1.21.1')])
  const [old, current] = await Promise.all(projects.map(project => startMcp(project.id)))
  const limited = await startMcp(projects[1].id, ['files'])
  const importedId = randomUUID()
  const imported = path.join(data, 'projects', importedId)
  await fs.mkdir(imported)
  await fs.writeFile(path.join(imported, 'mobile.project.json'), JSON.stringify({ ...projects[1], id: importedId, minecraftVersion: '1.19.4' }))
  const unsupported = await startMcp(importedId)
  const classInput = { operation: 'mapping_search', query: 'Entity' }
  const memberInput = { operation: 'mapping_members', className: pageClass, kind: 'method' }
  deny(await limited(classInput), /PERMISSION|CAPABILITY/)
  deny(await current({ ...classInput, projectId: projects[0].id }), /PROJECT_SCOPE/)
  deny(await current({ ...classInput, version: '1.20.1' }), /VALIDATION/)
  const unavailable = ok(await unsupported({ ...classInput, allowNetwork: true }))
  assert.deepEqual(unavailable.supportedVersions, ['1.20.1', '1.20.4', '1.21.1', '1.21.4', '1.21.11'])
  assert.equal(unavailable.status, 'unsupported')
  assert.equal(unavailable.version, '1.19.4')
  assert.equal(ok(await current(classInput)).status, 'cache_missing')
  assert.equal(proxy.traffic[proxyHost].attempts, 0)
  await fs.access(path.join(data, 'mappings')).then(() => assert.fail('Offline lookup created a cache'), error => assert.equal(error.code, 'ENOENT'))
  const reports = []
  const extended = await Promise.all(['1.20.4', '1.21.4', '1.21.11'].map(version => create('mapping_' + version.replaceAll('.', '_'), version)))
  const expanded = await Promise.all(extended.map(project => startMcp(project.id)))
  projects.push(...extended)
  for (const [index, query] of [old, current, ...expanded].entries()) {
    const version = projects[index].minecraftVersion
    const first = ok(await query({ ...classInput, allowNetwork: true }))
    assert.equal(first.version, version)
    assert.equal(first.cached, false)
    assert.equal(first.source, `https://mappings.dev/${version}/index.html`)
    assert.ok(first.total > 20 && first.namespaces.includes('Yarn'))
    const next = ok(await query({ ...classInput, offset: first.nextOffset, revision: first.revision }))
    assert.equal(next.cached, true)
    assert.equal(next.total, first.total)
    assert.ok(!next.items.some(item => first.items.some(previous => previous.pagePath === item.pagePath)))
    deny(await query({ ...classInput, offset: next.offset, revision: 'a'.repeat(64) }), /映射来源已变更/)
    const entity = ok(await query({ ...classInput, query: 'LivingEntity' })).items.find(item => item.pagePath === pageClass)
    assert.equal(entity.names.Mojang, pageClass)
    assert.equal(ok(await query(memberInput)).missing, 'class')
    const methods = ok(await query({ ...memberInput, className: entity.names.Intermediary, allowNetwork: true }))
    assert.equal(methods.source, `https://mappings.dev/${version}/${pageClass}.html`)
    assert.ok(methods.total > 20 && methods.items.every(item => item.kind === 'method'))
    const methodsNext = ok(await query({ ...memberInput, offset: methods.nextOffset, revision: methods.revision }))
    assert.equal(methodsNext.offset, 20)
    assert.ok(methodsNext.items.every(item => item.kind === 'method'))
    const matches = ok(await query({ ...memberInput, query: 'getHealth' })).items
    assert.ok(matches.some(item => item.names.Mojang === 'getHealth()'))
    const fields = ok(await query({ ...memberInput, kind: 'field', query: 'DATA_HEALTH_ID' })).items
    assert.ok(fields.some(item => item.kind === 'field' && item.names.Mojang === 'DATA_HEALTH_ID'))
    assert.equal(ok(await query({ ...memberInput, className: 'no.such.Class' })).status, 'not_found')
    reports.push({ version, classIndex: first.revision, classCount: first.total, classPage: methods.revision,
      methodCount: methods.total, source: methods.source, names: entity.names, methods: matches, fields })
  }
  assert.notEqual(reports[0].classIndex, reports[1].classIndex)
  assert.notEqual(reports[0].classPage, reports[1].classPage)
  // Undici can reuse one CONNECT tunnel for multiple requests to the same host.
  assert.ok(proxy.traffic[proxyHost].connected >= 1 && proxy.traffic[proxyHost].bytes > 100_000)
  console.log('PASS actual upstream class and member pages for all five project versions')
  const cache = path.join(data, 'mappings')
  const bytes = 1024 * 1024
  const payload = Buffer.alloc(bytes)
  const filler = Array.from({ length: 12 }, (_, index) => `1.21.1-class-${index.toString(16).padStart(64, '0')}.html`)
  for (const name of filler) {
    const file = path.join(cache, name)
    await fs.writeFile(file, payload, { flag: 'wx' })
    await fs.utimes(file, 1000, 1000)
  }
  const nested = ok(await current({ operation: 'mapping_members', className: 'net.minecraft.world.entity.Entity$RemovalReason', allowNetwork: true }))
  assert.equal(nested.status, 'ready')
  assert.match(nested.source, /Entity\$RemovalReason\.html$/)
  const cacheFiles = await fs.readdir(cache)
  assert.ok(cacheFiles.includes('1.20.1-index.js') && cacheFiles.includes('1.21.1-index.js'))
  const capacityBytes = (await Promise.all(cacheFiles.map(async name => (await fs.stat(path.join(cache, name))).size))).reduce((sum, size) => sum + size, 0)
  const evictedFixtureRows = filler.filter(name => !cacheFiles.includes(name)).length
  assert.ok(capacityBytes <= 12 * bytes && evictedFixtureRows > 0)
  await setProxy(blocked.url)
  await Promise.all(clients.splice(0).map(close => close()))
  await backend.closeRuntime()
  await new Promise(resolve => backend.server.close(resolve))
  backend = await start()
  const offline = await startMcp(projects[1].id)
  assert.equal(ok(await offline(classInput)).cached, true)
  assert.equal(ok(await offline(memberInput)).cached, true)
  assert.equal(blocked.traffic[proxyHost].attempts, 0)
  const digest = text => createHash('sha256').update(text).digest('hex')
  const wrongPage = path.join(cache, `1.21.1-class-${digest('net/minecraft/world/entity/Entity')}.html`)
  await fs.copyFile(path.join(cache, `1.21.1-class-${digest(pageClass)}.html`), wrongPage)
  const wrongBefore = await fs.readFile(wrongPage)
  const entityInput = { ...memberInput, className: 'net.minecraft.world.entity.Entity' }
  assert.equal(ok(await offline(entityInput)).status, 'cache_missing')
  assert.equal(blocked.traffic[proxyHost].attempts, 0)
  const before = (await fs.readdir(cache)).sort()
  deny(await offline({ ...entityInput, allowNetwork: true }), /下载|proxy|Proxy/i)
  assert.deepEqual((await fs.readdir(cache)).sort(), before)
  assert.deepEqual(await fs.readFile(wrongPage), wrongBefore)
  const countAfterFailure = blocked.traffic[proxyHost].attempts
  assert.ok(countAfterFailure >= 1)
  const browser = process.argv.includes('--browser') ? await checkBrowser(projects[1].id, projects[0].id) : null
  assert.equal(blocked.traffic[proxyHost].attempts, countAfterFailure)
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ versions: reports, upstream: proxy.traffic, offlineConnections: 0, capacityBytes, evictedFixtureRows,
    blockedDownloadAttempts: countAfterFailure, cachedFiles: before.length, browser }, null, 2) + '\n')
  console.log('PASS all five exact versions via scoped MCP, revision-bound class/member pagination, disk readback with no egress and clean failed fetch')
} finally {
  await Promise.allSettled(clients.splice(0).map(close => close()))
  if (backend) {
    await backend.closeRuntime()
    await new Promise(resolve => backend.server.close(resolve))
  }
  await Promise.all([proxy?.close(), blocked?.close()])
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temporary)
  assert.ok(path.basename(resolved).startsWith('modmind-mapping-test-'))
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 })
}
