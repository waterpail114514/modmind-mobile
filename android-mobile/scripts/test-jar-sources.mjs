import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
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

// JARs contain our own fixture sources. JAVA_HOME points to the real Java 21 runtime.
const javaHome = process.env.JAVA_HOME
assert.ok(javaHome, 'Set JAVA_HOME to Java 21; javac and jar can be supplied from PATH')
const mobile = path.resolve(import.meta.dirname, '..'), repo = path.dirname(mobile)
const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'modmind-jar-sources-'))
const data = path.join(root, 'data'), runtime = path.join(root, 'runtime')
const output = path.join(mobile, 'test-results', 'jar-sources-host')
const token = randomBytes(32).toString('hex'), children = []
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
let backend, web, browser
try {
  const listener = net.createServer()
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const port = listener.address().port
  await new Promise(resolve => listener.close(resolve))
  await fs.mkdir(runtime)
  await fs.writeFile(path.join(runtime, 'desktop-ai.json'), '{}')
  for (const file of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', file), path.join(runtime, file))
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  const serverFile = path.join(root, 'server.mjs')
  await build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: serverFile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'] })
  const { startMobileServer } = await import(pathToFileURL(serverFile).href)
  const options = { root: data, runtime, gradleHome: path.join(data, 'gradle'), token, port, javaHome }
  backend = await startMobileServer(options)
  const rpc = async (action, input, expected = 200) => {
    const response = await fetch('http://127.0.0.1:' + port + '/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input }) })
    const value = await response.json()
    assert.equal(response.status, expected, JSON.stringify(value))
    return value
  }
  const { id: projectId } = await rpc('create', { name: 'JAR 源码验证', kind: 'modpack', namespace: 'jar_source_fixture' })
  const { id: otherId } = await rpc('create', { name: '另一个项目', kind: 'modpack', namespace: 'jar_other_fixture' })
  const project = (await backend.workspace.project(projectId)).path
  const javaFixture = async (file, name, count = 1) => {
    const fixture = await fs.mkdtemp(path.join(root, 'java-'))
    const classes = path.join(fixture, 'classes')
    const source = path.join(fixture, `${name}.java`)
    const bodies = Array.from({ length: count }, (_, i) => {
      const methods = Array.from({ length: count > 1 ? 32 : 1 }, (_, n) => `public String proof${n}() { return "bounded research marker ${i}/${n}"; }`).join('\n')
      return `class ${count > 1 ? name + i : name} { ${methods} }`
    })
    await fs.writeFile(source, 'package fixtures;\n' + bodies.join('\n'))
    execFileSync('javac', ['--release', '21', '-d', classes, source], { cwd: fixture })
    if (name === 'Research') await fs.writeFile(path.join(classes, 'fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id: 'research_fixture', version: '1.0.0' }))
    execFileSync('jar', ['--create', '--file', path.join(project, file), '-C', classes, '.'], { cwd: fixture })
    const { source: attachment } = await rpc('query', { operation: 'uploaded_jar', projectId, path: file })
    return { path: file, revision: attachment.revision, sha256: attachment.sha256 }
  }
  const fixture = await javaFixture('research.jar', 'Research')
  const cancellation = await javaFixture('cancel.jar', 'Cancel', 220)
  const jarInput = ({ path, revision }) => ({ path, revision })
  const query = (input = {}) => rpc('query', { operation: 'jar_sources', projectId, ...jarInput(fixture), ...input })
  const submit = (attachment, allowDownload) => rpc('task', { operation: 'decompile_jar', projectId, ...jarInput(attachment), ...(allowDownload ? { allowDownload: true } : {}) })
  const status = id => rpc('job', { operation: 'status', projectId, jobId: id })
  const wait = async (check, limit = 60_000) => {
    const until = Date.now() + limit
    do { const result = await check(); if (result) return result; await delay(30) } while (Date.now() < until)
    throw Error('Fixture condition did not complete')
  }
  const terminal = id => wait(async () => { const job = await status(id); return job.status !== 'running' && job })

  const initial = await query()
  assert.equal(initial.toolPrepared, false)
  assert.equal(initial.source.sha256, sha(await fs.readFile(path.join(project, 'research.jar'))))
  assert.equal(initial.page, undefined)
  const deniedDownload = await terminal((await submit(fixture)).id)
  assert.equal(deniedDownload.status, 'failed')
  assert.match(deniedDownload.error, /确认准备 Vineflower/)
  const toolRoot = path.join(data, 'jar-research-v' + initial.tool.version)
  assert.deepEqual(await fs.readdir(path.join(toolRoot, 'scratch')), [])

  const openMcp = async readOnly => {
    const session = await rpc('session', { projectId, readOnly })
    const mcp = spawn(process.execPath, [path.join(runtime, 'mcp-server.mjs')], { env: { ...process.env, MODMIND_BRIDGE_CONFIG: session.configFile }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
    children.push(mcp)
    let index = 0
    const pending = new Map()
    readline.createInterface({ input: mcp.stdout }).on('line', line => { const result = JSON.parse(line); pending.get(result.id)?.(result) })
    const send = (method, params) => new Promise((resolve, reject) => {
      const id = ++index, timer = setTimeout(() => { pending.delete(id); reject(Error('MCP timed out')) }, 12_000)
      pending.set(id, result => { clearTimeout(timer); pending.delete(id); resolve(result.result) })
      mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
    await send('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'jar-sources-proof', version: '1' } })
    return { tools: (await send('tools/list', {})).tools, call: (tool, args) => send('tools/call', { name: 'modmind_mobile_' + tool, arguments: args }) }
  }
  const mcp = await openMcp(false)
  assert.match(JSON.stringify(mcp.tools.find(tool => tool.name === 'modmind_mobile_task')), /decompile_jar/)
  const approve = async allow => {
    const pending = mcp.call('task', { operation: 'decompile_jar', ...jarInput(fixture), allowDownload: true })
    const approval = await wait(async () => (await rpc('settings', { operation: 'approvals' })).pending[0])
    assert.match(JSON.stringify(approval), /Maven Central/)
    await rpc('settings', { operation: 'decide', id: approval.id, allow })
    return pending
  }
  assert.equal((await approve(false)).isError, true)
  const accepted = await approve(true)
  assert.ok(!accepted.isError, JSON.stringify(accepted))
  const complete = await terminal(JSON.parse(accepted.content[0].text).id)
  assert.equal(complete.status, 'completed', JSON.stringify(complete))
  assert.equal(sha(await fs.readFile(path.join(toolRoot, 'vineflower.jar'))), initial.tool.sha256)
  assert.deepEqual(await fs.readdir(path.join(toolRoot, 'scratch')), [])
  assert.equal((await terminal((await submit(fixture)).id)).result.reused, true)

  const reader = await openMcp(true)
  assert.ok(!reader.tools.some(tool => tool.name === 'modmind_mobile_task'))
  assert.match(JSON.stringify(reader.tools.find(tool => tool.name === 'modmind_mobile_query')), /jar_sources/)
  const read = async input => {
    const result = await reader.call('query', { operation: 'jar_sources', ...jarInput(fixture), ...input })
    assert.ok(!result.isError, JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  const files = await read({})
  assert.deepEqual(files.page.files.map(file => file.path), ['fixtures/Research.java'])
  const matches = await read({ query: 'bounded research marker' })
  assert.match(matches.page.matches[0].text, /bounded research marker/)
  const text = await read({ entry: matches.page.matches[0].path, startLine: matches.page.matches[0].line })
  assert.equal(text.page.lines[0].text, matches.page.matches[0].text)
  assert.equal((await reader.call('query', { operation: 'jar_sources', ...jarInput(fixture), projectId: otherId })).isError, true)
  assert.equal((await reader.call('query', { operation: 'jar_sources', ...jarInput(fixture), entry: '../secret.java' })).isError, true)

  const adoptInput = { operation: 'jar_adopt_sources', ...fixture, termsVersion: files.adoption.termsVersion, confirmed: true }
  assert.match(files.adoption.terms, /反编译源码使用条款/)
  assert.equal((await reader.call('task', adoptInput)).isError, true)
  assert.equal((await mcp.call('task', { ...adoptInput, projectId: otherId })).isError, true)
  const adoptPending = mcp.call('task', adoptInput)
  const adoptApproval = await wait(async () => (await rpc('settings', { operation: 'approvals' })).pending[0])
  assert.match(JSON.stringify(adoptApproval), new RegExp(fixture.sha256))
  await rpc('settings', { operation: 'decide', id: adoptApproval.id, allow: true })
  const adoptedReply = await adoptPending
  assert.ok(!adoptedReply.isError, JSON.stringify(adoptedReply))
  const adopted = await terminal(JSON.parse(adoptedReply.content[0].text).id)
  assert.equal(adopted.status, 'completed', JSON.stringify(adopted))
  const { project: created, sourceProjectId, buildReady, provenancePath } = adopted.result
  assert.equal(sourceProjectId, projectId)
  assert.equal(buildReady, false)
  assert.notEqual(created.id, projectId)
  const editable = 'src/main/java/fixtures/Research.java'
  const beforeEdit = await rpc('query', { operation: 'read', projectId: created.id, path: editable })
  assert.match(beforeEdit.content, /bounded research marker/)
  await rpc('write', { operation: 'save', projectId: created.id, path: editable, content: beforeEdit.content + '\n// editable', revision: beforeEdit.revision })
  assert.match((await rpc('query', { operation: 'read', projectId: created.id, path: editable })).content, /\/\/ editable/)
  const adoptedRoot = (await backend.workspace.project(created.id)).path
  const provenance = JSON.parse(await fs.readFile(path.join(adoptedRoot, provenancePath), 'utf8'))
  const acknowledgement = JSON.parse(await fs.readFile(path.join(adoptedRoot, '.modmind/decompile-terms-acknowledgement.json'), 'utf8'))
  assert.equal(provenance.sourceSha256, fixture.sha256)
  assert.equal(acknowledgement.origin, 'ai-action')
  assert.equal(acknowledgement.termsVersion, files.adoption.termsVersion)
  assert.equal(sha(await fs.readFile(path.join(project, fixture.path))), fixture.sha256)
  await assert.rejects(fs.access(path.join(adoptedRoot, 'build.gradle')), { code: 'ENOENT' })

  const moduleJob=await rpc('task',{...adoptInput,asModule:true,projectId});const moduleResult=await terminal(moduleJob.id);assert.equal(moduleResult.status,'completed',JSON.stringify(moduleResult));const adoptedModule=moduleResult.result.module;assert.ok(adoptedModule.path.startsWith('modules/source_'));assert.match(await fs.readFile(path.join(project,adoptedModule.path,'src/main/java/fixtures/Research.java'),'utf8'),/bounded research marker/);assert.equal(sha(await fs.readFile(path.join(project,fixture.path))),fixture.sha256);
  const running = await submit(cancellation)
  await wait(async () => (await status(running.id)).phase === '反编译 Java 类', 10_000)
  await rpc('job', { operation: 'cancel', projectId, jobId: running.id })
  const cancelled = await terminal(running.id)
  assert.equal(cancelled.status, 'cancelled', JSON.stringify(cancelled))
  assert.deepEqual(await fs.readdir(path.join(toolRoot, 'scratch')), [])
  assert.equal((await query(jarInput(cancellation))).cache, undefined)
  assert.equal((await query()).cache.files, 1)

  const oldZip = path.join(toolRoot, 'cache', `${projectId}-${initial.source.sha256}.zip`)
  const old = new Date(Date.now() - 8 * 86_400_000)
  await fs.utimes(oldZip, old, old)
  assert.equal((await query()).cache, undefined)
  assert.equal((await terminal((await submit(fixture)).id)).result.reused, false)
  await fs.mkdir(path.join(toolRoot, 'scratch', 'interrupted'))
  await backend.closeRuntime()
  backend.server.closeAllConnections()
  await new Promise(resolve => backend.server.close(resolve))
  backend = await startMobileServer(options)
  assert.equal((await query()).cache.files, 1)
  await assert.rejects(fs.access(path.join(toolRoot, 'scratch', 'interrupted')), { code: 'ENOENT' })
  await rpc('query', { operation: 'jar_sources', projectId, ...jarInput(fixture), revision: '0'.repeat(64) }, 409)

  await fs.mkdir(output, { recursive: true })
  if (process.argv.includes('--ui')) {
    const { build: vite } = await import('vite'), react = (await import('@vitejs/plugin-react')).default
    const { chromium } = await import('playwright'), webRoot = path.join(root, 'web')
    await vite({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'error', build: { outDir: webRoot } })
    const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' }
    web = http.createServer(async (request, response) => {
      const file = path.resolve(webRoot, new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html')
      if (!file.startsWith(webRoot + path.sep)) { response.writeHead(404).end(); return }
      try { response.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' }).end(await fs.readFile(file)) }
      catch { response.end() }
    })
    await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.exposeFunction('__androidFixture', (method, input) => method === 'rpc' ? rpc(input.action, input.input) : { connected: true, bundled: true })
    await page.addInitScript(id => {
      localStorage.setItem('modmind.mobile.project', id)
      window.ModMindNative = { invoke(key, method, input) {
        window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(key, { ok: true, value }), error => window.__modmindReply(key, { ok: false, error: { message: error.message } }))
      } }
    }, projectId)
    await page.goto('http://127.0.0.1:' + web.address().port)
    const button = name => page.getByRole('button', { name, exact: typeof name === 'string' })
    await button('添加项目内容').tap()
    await button('项目文件').tap()
    await button(/cancel\.jar/).tap()
    await button('查看源码').tap()
    await button('反编译源码').tap()
    await page.getByRole('alertdialog', { name: '生成 JAR 源码预览？' }).getByRole('button', { name: '取消', exact: true }).tap()
    assert.equal((await query(jarInput(cancellation))).cache, undefined)
    await button('返回条目').tap()
    await button('返回文件列表').tap()
    await button(/research\.jar/).tap()
    await button('查看源码').tap()
    await button('fixtures/Research.java').tap()
    await page.getByText(/return "bounded research marker/).waitFor()
    await page.getByLabel('搜索 JAR 源码').fill('bounded research marker')
    await button('查找源码').tap()
    await button(/Research\.java · /).tap()
    await page.getByText('来源与容量', { exact: true }).tap()
    await page.getByText(new RegExp(initial.tool.sha256)).waitFor()
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    assert.deepEqual(errors, [])
    await page.screenshot({ path: path.join(output, 'provenance-320.png') })
    await page.getByText('来源与容量', { exact: true }).tap()
    await page.screenshot({ path: path.join(output, 'sources-320.png') })
  }
  await rpc('project', { operation: 'delete', projectId, confirmed: true })
  const { entries } = await rpc('recycle', { operation: 'list' })
  const removed = entries.find(item => item.projectId === projectId)
  assert.ok(removed)
  await rpc('recycle', { operation: 'purge', entryId: removed.id, confirmed: true })
  await assert.rejects(fs.access(oldZip), { code: 'ENOENT' })
  await fs.writeFile(path.join(output, 'proof.json'), JSON.stringify({ initial, complete, cancelled, files, matches, text, adopted, provenance, acknowledgement, coldRestart: true, realDownload: true, realStdioMcp: true, viewport: process.argv.includes('--ui') ? 320 : null }, null, 2))
  console.log('PASS pinned Vineflower download, Java 21, MCP approval and scope, editable independent source adoption, real cancellation, expiry and restart')
} finally {
  await browser?.close()
  if (web) { web.closeAllConnections(); await new Promise(resolve => web.close(resolve)) }
  for (const child of children) child.kill()
  if (backend) {
    await backend.closeRuntime()
    backend.server.closeAllConnections()
    await new Promise(resolve => backend.server.close(resolve))
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}
