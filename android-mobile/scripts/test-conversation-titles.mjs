import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const mobile = path.resolve(import.meta.dirname, '..')
const repo = path.dirname(mobile)
const require = createRequire(path.join(repo, 'package.json'))
const codex = process.argv[2] || process.env.MODMIND_CODEX_PATH
if (!codex) throw Error('Pass the path to the local Codex executable')
process.env.MODMIND_CODEX_PATH = path.resolve(codex)
delete process.env.MODMIND_MOBILE_TRANSPORT
const output = path.join(mobile, 'test-results/conversation-titles')
await fs.mkdir(output, { recursive: true })
const run = await fs.mkdtemp(path.join(output, 'run-'))
const runtime = path.join(run, 'runtime'), root = path.join(run, 'data')
await fs.mkdir(runtime)
const token = randomBytes(32).toString('hex')
const workspaceModel = 'local-workbench-model', inspirationModel = 'local-inspiration-model'
const firstPrompt = '帮我构思一套村庄灯笼。'
const firstAnswer = '先规划灯柱、灯笼和三种道路照明。'
const firstTitle = '村庄灯笼照明', nextTitle = '村庄夜景布置', manualTitle = '我的村庄灯光方案'
const requests = [], checks = []
let mode = 'chat', backend, browser, web, failure, providerFailure
const host = '127.0.0.1'
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, host, () => resolve(server.address().port))
})
const close = server => server && new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve) })
const waitFor = async (read, predicate) => {
  const end = Date.now() + 30_000
  let value
  do { value = await read(); if (predicate(value)) return value; await delay(100) } while (Date.now() < end)
  throw Error('Live proof timed out: ' + JSON.stringify(value).slice(-1500))
}
const provider = http.createServer(async (request, response) => {
  const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
  try {
    if (request.url?.endsWith('/models')) return json(200, { data: [workspaceModel, inspirationModel].map(id => ({ id })) })
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    assert.equal(request.headers.authorization, 'Bearer loopback-fixture')
    if (body.stream === false) {
      const messages = body.messages || body.input
      assert.equal(messages.length, 1)
      assert.equal(messages[0].role, 'user')
      assert.deepEqual(JSON.parse(messages[0].content.split('\n').at(-1)), { user: firstPrompt, answer: firstAnswer })
      assert.equal(body.model, inspirationModel)
      assert.equal(body.max_completion_tokens ?? body.max_output_tokens, 512)
      assert.equal(body.tools, undefined)
      assert.equal(body.previous_response_id, undefined)
      const record = { kind: 'title', route: request.url, model: body.model, mode }
      requests.push(record)
      if (mode === 'delay') {
        response.once('close', () => { record.aborted = !response.writableEnded })
        const timeout = setTimeout(() => json(200, { choices: [{ message: { content: '迟到的模型标题' } }] }), 7000)
        response.once('close', () => clearTimeout(timeout))
        return
      }
      if (mode === 'failed') return json(503, { error: { message: 'fixture endpoint unavailable' } })
      if (mode === 'invalid') return json(200, { choices: [{ finish_reason: 'stop', message: { content: '...' } }] })
      if (mode === 'responses' && request.url?.endsWith('/chat/completions')) return json(404, { error: { message: 'Unsupported endpoint' } })
      if (mode === 'responses') {
        assert.equal(body.store, false)
        return json(200, { status: 'completed', output_text: nextTitle })
      }
      return json(200, { choices: [{ finish_reason: 'stop', message: { content: `「${firstTitle}」` } }] })
    }
    assert.match(request.url, /\/responses$/)
    assert.equal(body.model, inspirationModel)
    assert.ok(JSON.stringify(body.input).includes(firstPrompt))
    assert.ok(JSON.stringify(body.tools).includes('modmind_mobile_query'))
    const id = `fixture-${requests.length + 1}`
    requests.push({ kind: 'turn', route: request.url, model: body.model })
    const item = { type: 'message', role: 'assistant', id: 'msg-' + id, phase: 'final_answer', content: [{ type: 'output_text', text: firstAnswer }] }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [{ type: 'response.created', response: { id, status: 'in_progress' } }, { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { id, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }]) response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.end()
  } catch (error) { providerFailure ||= error; json(400, { error: { message: 'Fixture assertion failed' } }) }
})

try {
  const providerPort = await listen(provider)
  for (const file of ['desktop-ai.json', 'gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(mobile, 'dist/runtime', file), path.join(runtime, file))
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  const bundle = path.join(runtime, 'server.mjs')
  await require('esbuild').build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile: bundle, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], logLevel: 'error' })
  const { startMobileServer } = await import(pathToFileURL(bundle))
  const probe = http.createServer()
  const port = await listen(probe)
  await close(probe)
  const options = { root, runtime, gradleHome: path.join(root, 'gradle'), token, port }
  backend = await startMobileServer(options)
  const call = async (action, input, status = 200, credential = token) => {
    const response = await fetch(`http://${host}:${backend.server.address().port}/rpc`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': credential }, body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(30_000)
    })
    const value = await response.json()
    assert.equal(response.status, status, JSON.stringify(value))
    return value
  }
  const project = await call('create', { name: '会话标题验收', namespace: 'conversation_titles', kind: 'mod' })
  const other = await call('create', { name: '项目隔离验收', namespace: 'other_titles', kind: 'mod' })
  await call('account', { operation: 'configure', baseUrl: `http://${host}:${providerPort}/v1`, apiKey: 'loopback-fixture', model: workspaceModel })
  await call('account', { operation: 'select', scope: 'inspiration', model: inspirationModel })
  const ai = (operation, input = {}, status = 200, credential = token) => call('ai', { operation, projectId: project.id, ...input }, status, credential)
  const { id: conversationId } = await ai('create', { surface: 'inspiration' })
  const titleOptions = { conversationId, confirmed: true }
  const read = () => ai('read', { conversationId })
  const row = async () => (await ai('list', { surface: 'inspiration' })).conversations.find(item => item.id === conversationId)
  await ai('send', { conversationId, content: firstPrompt })
  const auto = await waitFor(row, value => value.titleSource === 'ai' && !value.titlePending)
  assert.equal(auto.title, firstTitle)
  assert.deepEqual(requests.map(item => item.kind), ['turn', 'title'])
  checks.push('真实 Codex 和 MCP 首轮结束后自动生成标题，标题请求沿用灵感台模型且只发送首轮问答')
  await ai('title_generate', { conversationId }, 400)
  await ai('title_generate', { ...titleOptions, projectId: other.id }, 400)
  const session = await call('session', { projectId: project.id, readOnly: true })
  const scopedToken = JSON.parse(await fs.readFile(session.configFile, 'utf8')).token
  await ai('title_generate', titleOptions, 403, scopedToken)
  mode = 'responses'
  assert.equal((await ai('title_generate', titleOptions)).title, nextTitle)
  for (const scenario of ['failed', 'invalid']) {
    mode = scenario
    await ai('title_generate', titleOptions, 400)
    assert.equal((await read()).title, nextTitle)
  }
  checks.push('手动生成兼容 Responses 后备协议，失败和无效结果保留已有标题，拒绝跨项目及 MCP 发起')

  mode = 'delay'
  const interrupted = ai('title_generate', titleOptions)
  const pending = await waitFor(() => requests.at(-1), request => request.mode === 'delay')
  assert.equal((await row()).titlePending, true)
  await call('account', { operation: 'select', scope: 'inspiration', model: workspaceModel }, 400)
  assert.equal((await ai('title_cancel', { conversationId })).cancelled, true)
  assert.equal((await interrupted).status, 'cancelled')
  await waitFor(() => pending, request => request.aborted === true)
  assert.equal((await read()).title, nextTitle)

  const { build } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const webRoot = path.join(run, 'web')
  await build({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'error', build: { outDir: webRoot } })
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }
  web = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
    const file = path.resolve(webRoot, pathname)
    try {
      assert.ok(file.startsWith(webRoot + path.sep))
      response.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(await fs.readFile(file))
    } catch { response.writeHead(404).end() }
  })
  const webPort = await listen(web)
  browser = await require('playwright').chromium.launch()
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
  const pageErrors = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.exposeFunction('__modmindFixture', (method, input) => method === 'rpc' ? call(input.action, input.input) : { connected: true, bundled: true })
  await page.addInitScript(({ projectId, conversationId }) => {
    localStorage.setItem('modmind.mobile.project', projectId)
    localStorage.setItem('modmind.mobile.surface', 'inspiration')
    localStorage.setItem('modmind.mobile.active', JSON.stringify([{ key: projectId + ':inspiration', id: conversationId }]))
    window.ModMindNative = { invoke(id, method, input) {
      void window.__modmindFixture(method, JSON.parse(input)).then(
        value => window.__modmindReply(id, { ok: true, value }),
        error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
      )
    } }
  }, { projectId: project.id, conversationId })
  await page.goto(`http://${host}:${webPort}`)
  await page.getByRole('button', { name: '对话历史', exact: true }).click()
  await page.getByRole('button', { name: '对话操作 ' + nextTitle, exact: true }).click()
  const beforeConfirm = requests.length
  await page.getByRole('button', { name: '重新生成标题', exact: true }).click()
  await page.getByText('可能消耗模型额度', { exact: false }).waitFor()
  assert.equal(requests.length, beforeConfirm)
  await page.getByRole('button', { name: '生成标题', exact: true }).click()
  const stopping = page.getByRole('button', { name: '停止生成标题', exact: true })
  await stopping.waitFor()
  await waitFor(() => requests.length, count => count > beforeConfirm)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: path.join(run, 'narrow-pending-title.png') })
  await stopping.click()
  await page.getByRole('button', { name: '重新生成标题', exact: true }).waitFor()
  assert.equal((await read()).title, nextTitle)
  assert.deepEqual(pageErrors, [])
  checks.push('320 像素窄屏历史菜单确认后才发出请求，生成过程中可停止')

  const replacement = ai('title_generate', titleOptions)
  const late = await waitFor(() => requests.length > beforeConfirm + 1 ? requests.at(-1) : null, request => request?.mode === 'delay')
  await ai('rename', { conversationId, title: manualTitle })
  assert.equal((await replacement).status, 'cancelled')
  await waitFor(() => late, request => request.aborted === true)
  const manual = await read()
  assert.equal(manual.title, manualTitle)
  assert.equal(manual.titleSource, 'manual')
  await ai('title_generate', titleOptions, 400)
  checks.push('用户可取消进行中的标题请求，模型切换受任务保护，迟到结果无法覆盖手工标题')

  await close(backend.server)
  await backend.closeRuntime()
  backend = await startMobileServer(options)
  assert.equal((await read()).title, manualTitle)
  assert.equal((await read()).titleSource, 'manual')
  assert.equal(providerFailure, undefined)
  checks.push('服务重启后回读同一手工标题及其来源')
  console.log(checks.map(check => 'PASS ' + check).join('\n'))
} catch (error) {
  failure = providerFailure?.message || error.message
  throw providerFailure || error
} finally {
  await browser?.close()
  await close(web)
  await close(backend?.server)
  await backend?.closeRuntime()
  await close(provider)
  await fs.writeFile(path.join(run, 'result.json'), JSON.stringify({ checks, requests, failure }, null, 2))
  console.log(run)
}
