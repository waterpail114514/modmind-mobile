import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { createRequire } from 'node:module'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// The real local Codex executable uses only a deterministic loopback model.
// Playwright stands in for the Android WebView bridge and uses the live mobile backend.
const mobile = path.resolve(import.meta.dirname, '..')
const repo = path.dirname(mobile)
const require = createRequire(path.join(repo, 'package.json'))
const codex = process.argv[2] || process.env.MODMIND_CODEX_PATH
if (!codex) throw Error('Pass the absolute path to the Codex executable')
process.env.MODMIND_CODEX_PATH = path.resolve(codex)
delete process.env.MODMIND_MOBILE_TRANSPORT
const output = path.join(mobile, 'test-results/activity-approval')
await fs.mkdir(output, { recursive: true })
const run = await fs.mkdtemp(path.join(output, 'run-'))
const root = path.join(run, 'data')
const runtime = path.join(run, 'runtime')
await fs.mkdir(runtime)
const local = '127.0.0.1'
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, local, () => resolve(server.address().port))
})
const close = server => server && new Promise(resolve => {
  server.closeAllConnections?.()
  server.close(resolve)
})
const probe = net.createServer()
const port = await listen(probe)
await close(probe)
const token = randomBytes(32).toString('hex')
const call = async (action, input, { status = 200, credential = token } = {}) => {
  const response = await fetch(`http://${local}:${port}/rpc`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': credential },
    body: JSON.stringify({ action, input })
  })
  const data = await response.json()
  assert.equal(response.status, status, JSON.stringify(data))
  return data
}
const eventually = async (read, verify, timeout = 45000) => {
  const deadline = Date.now() + timeout
  let current
  do {
    current = await read()
    if (verify(current)) return current
    await wait(100)
  } while (Date.now() < deadline)
  throw Error('Waiting for live result timed out: ' + JSON.stringify(current).slice(-4000))
}

const secret = 'PRIVATE_DIAGNOSTIC_FIXTURE_DO_NOT_LEAVE_DEVICE'
const model = 'modmind-local-fixture'
const draftPath = 'docs/approval-proof.json'
const savedContent = '{"approvalProof":true}'
const approvalsPrompt = '请求写入文件，再请求联网构建。如果拒绝构建，请继续读取已保存的文件。'
const diagnosticsPrompt = '继续这次讨论，请使用项目工具核对近期诊断、分页、任务和项目范围。'
const cancelPrompt = '请发布一项即将取消的计划。'
const branchPrompt = '请在分支中读取我附带的两份文字。'
const approvalAnswer = '已保存指定文件。联网构建已拒绝，已继续读取文件。'
const diagnosticsAnswer = '已核对诊断的时间、分页、任务及项目范围。'
const branchAnswer = '已读完整文件和指定选区。'
const record = { model: 'loopback scripted Responses', native: 'real Codex app-server', mcp: 'real ModMind stdio server', ui: 'Chromium, live mobile UI and host bridge', requests: [] }
let backend, browser, web, project, other, actualJob, oldJob, otherJob, globalJob, firstPage
let providerFailure, sequence = 0
const mock = http.createServer(async (request, response) => {
  try {
    if (request.url?.endsWith('/models')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: model }] }))
      return
    }
    if (!/\/(responses|chat\/completions)$/.test(request.url || '')) {
      response.writeHead(404).end('{}')
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    if (body.stream === false) {
      const [message] = body.messages || body.input
      assert.match(message.content, /生成一个简短、具体的会话标题/)
      assert.equal(body.tools, undefined)
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(request.url.endsWith('/responses')
        ? { status: 'completed', output_text: '隔离项目验证' }
        : { choices: [{ message: { content: '隔离项目验证' } }] }))
      return
    }
    const tools = (body.tools || []).flatMap(tool => tool.type === 'namespace'
      ? (tool.tools || []).map(child => ({ ...child, namespace: tool.name })) : [tool])
    const input = body.input || []
    const start = input.findLastIndex(item => item.role === 'user' && JSON.stringify(item.content).includes('请'))
    assert.ok(start >= 0, 'the live request includes the user message')
    const diagnostic = JSON.stringify(input[start].content).includes(diagnosticsPrompt)
    const cancelPlan = JSON.stringify(input[start].content).includes(cancelPrompt)
    const branch = JSON.stringify(input[start].content).includes(branchPrompt)
    const projectTool = tools.find(tool => tool.name?.endsWith('modmind_mobile_project'))
    assert.ok(projectTool, 'project reads remain discoverable')
    if (diagnostic || branch) {
      assert.match(projectTool.description, /可用 operation：[^。]*scan/)
      assert.doesNotMatch(projectTool.description, /mkdir/)
      assert.ok(!tools.some(tool => tool.name?.endsWith('modmind_mobile_task') || tool.name?.endsWith('modmind_mobile_write')))
    }
    const outputs = input.slice(start + 1).filter(item => item.type === 'function_call_output')
    assert.ok(!JSON.stringify(outputs).includes(secret), 'private values stay out of model requests')
    assert.equal(body.model, model)
    const n = outputs.length
    if (branch) {
      const prompt = JSON.stringify(input[start].content)
      const fullInput = JSON.stringify(input)
      assert.ok(fullInput.includes(approvalAnswer))
      assert.ok(!fullInput.includes(diagnosticsAnswer))
      assert.ok(prompt.includes('整份文件保留'))
      assert.ok(prompt.includes('选中😀'))
      assert.ok(!prompt.includes('选区外文本'))
    }
    const result = index => {
      const output = outputs[index]?.output
      const value = typeof output === 'string' ? output : output
        ?.filter(item => item.type === 'input_text' || item.type === 'text')
        .map(item => item.text).filter(text => !text.startsWith('Wall time:')).join('\n')
      assert.ok(value, 'expected a real MCP function result')
      return value
    }
    const diagnosticQuery = input => ['query', { operation: 'diagnostics', ...input }]
    const planned = (fileStatus, buildStatus) => ['plan', { operation: 'update', tasks: [
      { id: 'file', title: '写入确认文件', status: fileStatus },
      { id: 'build', title: '准备联网构建', status: buildStatus }
    ] }]
    const approvalPlan = [
      planned('in_progress', 'pending'),
      ['write', { operation: 'save', path: draftPath, content: savedContent, revision: null }],
      planned('completed', 'in_progress'),
      ['task', { operation: 'build', offline: false }],
      planned('completed', 'pending'),
      ['query', { operation: 'read', path: draftPath }]
    ]
    const cancellationPlan = ['plan', { operation: 'update', tasks: [{ id: 'cancel', title: '等待下一步验证', status: 'in_progress' }] }]
    const diagnosticPlan = [
      diagnosticQuery({ hours: 1 }), diagnosticQuery({ hours: 1, page: 1 }),
      diagnosticQuery({ hours: 24, taskId: oldJob }), diagnosticQuery({ hours: 1, taskId: oldJob }),
      diagnosticQuery({ hours: 1, taskId: actualJob }), diagnosticQuery({ hours: 1, taskId: otherJob }),
      diagnosticQuery({ hours: 1, projectId: other.id }), diagnosticQuery({ hours: 2 }),
      diagnosticQuery({ hours: 1, page: 5 }), diagnosticQuery({ hours: 1, taskId: globalJob }),
      ['project', { operation: 'mkdir', path: 'docs/disabled' }]
    ]
    if (cancelPlan && n > 0) {
      assert.deepEqual(JSON.parse(result(0)).tasks, cancellationPlan[1].tasks)
      response.writeHead(200, { 'content-type': 'text/event-stream' })
      response.flushHeaders()
      return
    }
    if (!diagnostic && !cancelPlan && !branch) {
      if (n === 1 || n === 3 || n === 5) assert.deepEqual(JSON.parse(result(n - 1)).tasks, approvalPlan[n - 1][1].tasks)
      if (n === 2) assert.equal(JSON.parse(result(1)).path, draftPath)
      if (n === 4) assert.match(result(3), /操作未获允许/)
      if (n === 6) assert.equal(JSON.parse(result(5)).content, savedContent)
    } else if (n) {
      const data = n <= 5 ? JSON.parse(result(n - 1)) : undefined
      if (n === 1) {
        firstPage = data
        assert.equal(data.events.length, 20)
        assert.equal(data.nextPage, 1)
        assert.equal(Date.parse(data.to) - Date.parse(data.from), 3600000)
        assert.ok(data.events.every(event => event.at >= data.from && event.at <= data.to))
      }
      if (n === 2) {
        assert.equal(data.page, 1)
        assert.equal(data.nextPage, null)
        assert.equal(data.events.length, 8)
        assert.deepEqual([...firstPage.events, ...data.events].map(event => event.at), [...firstPage.events, ...data.events].map(event => event.at).sort())
        assert.ok(data.events.every(event => !firstPage.events.some(first => first.taskId === event.taskId && first.status === event.status)))
        assert.ok([...firstPage.events, ...data.events].every(event => ![otherJob, globalJob, oldJob].includes(event.taskId)))
      }
      if (n === 3 || n === 4 || n === 5) {
        const target = n === 5 ? actualJob : oldJob
        assert.equal(data.taskId, target)
        assert.deepEqual(data.events.map(event => [event.taskId, event.status]), n === 4 ? [] : [[target, 'started'], [target, 'completed']])
        assert.ok(data.events.every(event => Object.keys(event).every(key => ['taskId', 'kind', 'status', 'at'].includes(key))))
      }
      if (n === 6 || n === 10) assert.match(result(n - 1), /TASK_MISSING|找不到此任务/)
      if (n === 7) assert.match(result(n - 1), /PROJECT_SCOPE|不能操作其他项目/)
      if (n === 8 || n === 9) assert.match(result(n - 1), /VALIDATION|参数格式不正确|invalid/i)
      if (n === 11) assert.match(result(n - 1), /PERMISSION|用户未为本轮开放/)
    }
    const turn = branch ? [] : cancelPlan ? [cancellationPlan] : diagnostic ? diagnosticPlan : approvalPlan
    const id = ++sequence
    let item
    if (n < turn.length) {
      const [suffix, args] = turn[n]
      const tool = tools.find(entry => entry.name?.endsWith('modmind_mobile_' + suffix))
      assert.ok(tool, 'Real Codex discovered modmind_mobile_' + suffix)
      item = { type: 'function_call', id: 'function-' + id, call_id: 'call-' + id, name: tool.name,
        ...(tool.namespace ? { namespace: tool.namespace } : {}), arguments: JSON.stringify(args) }
    } else {
      item = { type: 'message', role: 'assistant', id: 'msg_' + id, phase: 'final_answer',
        content: [{ type: 'output_text', text: branch ? branchAnswer : diagnostic ? diagnosticsAnswer : approvalAnswer }] }
    }
    record.requests.push({ model: body.model, turn: branch ? 'branch' : cancelPlan ? 'cancel' : diagnostic ? 'diagnostics' : 'approval', receivedResults: n,
      discovered: tools.filter(tool => tool.name?.includes('modmind_mobile')).map(tool => tool.name),
      operation: item.arguments ? JSON.parse(item.arguments).operation : 'answer' })
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const emit = event => response.write('data: ' + JSON.stringify(event) + '\n\n')
    emit({ type: 'response.created', response: { id: 'resp-' + id, status: 'in_progress' } })
    emit({ type: 'response.output_item.done', item })
    emit({ type: 'response.completed', response: { id: 'resp-' + id, status: 'completed', output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } })
    response.end()
  } catch (error) {
    if (!providerFailure) console.error(error)
    providerFailure ||= error
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Local test assertion failed' } }))
  }
})

try {
  const providerPort = await listen(mock)
  await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
  await fs.copyFile(path.join(mobile, 'dist/runtime/desktop-ai.json'), path.join(runtime, 'desktop-ai.json'))
  for (const name of ['gradlew', 'gradle-wrapper.jar']) {
    await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', name), path.join(runtime, name))
  }
  const outfile = path.join(runtime, 'server.mjs')
  await require('esbuild').build({ entryPoints: [path.join(mobile, 'backend/server.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);" },
    external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], logLevel: 'error' })
  const { startMobileServer } = await import(pathToFileURL(outfile))
  const options = { root, runtime, gradleHome: path.join(root, 'gradle'), token, port }
  backend = await startMobileServer(options)
  project = await call('create', { name: '审批诊断验证', namespace: 'approval_fixture', kind: 'mod' })
  other = await call('create', { name: '隔离边界验证', namespace: 'approval_other', kind: 'mod' })
  const settings = await call('settings', { operation: 'read' })
  await call('settings', { operation: 'save', revision: settings.revision, patch: { approvalMode: 'manual' } })
  await call('account', { operation: 'configure', baseUrl: `http://${local}:${providerPort}/v1`, apiKey: secret, model })
  const conversation = await call('ai', { operation: 'create', projectId: project.id, surface: 'workspace' })
  await close(backend.server)
  await backend.closeRuntime()
  const oldRecord = (age, projectId) => ({ id: randomUUID(), projectId, title: secret, status: 'completed', phase: secret,
    startedAt: new Date(Date.now() - age).toISOString(), endedAt: new Date(Date.now() - age + 1).toISOString(), result: { private: secret } })
  const old = oldRecord(7200000, project.id), foreign = oldRecord(50000, other.id), unbound = oldRecord(49000)
  oldJob = old.id; otherJob = foreign.id; globalJob = unbound.id
  const fixture = [old, foreign, unbound, ...Array.from({ length: 13 }, (_, index) => oldRecord(60000 + 2000 * index, project.id))]
  await fs.writeFile(path.join(root, 'jobs.json'), JSON.stringify(fixture))
  backend = await startMobileServer(options)
  const real = await call('project', { operation: 'check', projectId: project.id })
  actualJob = real.id
  await eventually(() => call('job', { operation: 'status', projectId: project.id, jobId: real.id }), job => job.status === 'completed')
  record.diagnosticsSource = { liveCompletedProjectCheck: real.id, seededHistoricalJobs: fixture.length }
  const session = await call('session', { projectId: project.id, readOnly: true })
  const { token: reader } = JSON.parse(await fs.readFile(session.configFile, 'utf8'))
  const unauthorized = await call('account', { operation: 'status' }, { status: 403, credential: reader })
  assert.equal(unauthorized.error.code, 'PERMISSION')
  await call('settings', { operation: 'diagnostics' }, { status: 403, credential: reader })

  const { build } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const webRoot = path.join(run, 'web')
  await build({ root: mobile, configFile: false, base: './', plugins: [react()], logLevel: 'error', build: { outDir: webRoot } })
  web = http.createServer(async (request, response) => {
    const relative = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
    const file = path.resolve(webRoot, relative)
    const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }
    try {
      if (!file.startsWith(webRoot + path.sep)) throw Error('outside web root')
      response.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }).end(await fs.readFile(file))
    } catch { response.writeHead(404).end() }
  })
  const webPort = await listen(web)
  browser = await require('playwright').chromium.launch()
  const page = await browser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.exposeFunction('__androidFixture', (method, input) => method === 'rpc' ? call(input.action, input.input) : { connected: true, bundled: true })
  await page.addInitScript(({ projectId, conversationId }) => {
    localStorage.setItem('modmind.mobile.project', projectId)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
    localStorage.setItem('modmind.mobile.active', JSON.stringify([{ key: projectId + ':workspace', id: conversationId }]))
    window.ModMindNative = { invoke(id, method, input) {
      void window.__androidFixture(method, JSON.parse(input)).then(
        value => window.__modmindReply(id, { ok: true, value }),
        error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
      )
    } }
  }, { projectId: project.id, conversationId: conversation.id })
  await page.goto(`http://${local}:${webPort}`)
  const button = name => page.getByRole('button', { name, exact: true })
  const send = async prompt => {
    await page.getByLabel('AI 消息').fill(prompt)
    await button('发送消息').tap()
  }
  const pending = async () => (await call('settings', { operation: 'approvals' })).pending
  const approveCard = page.locator('.approval-card')
  const readable = () => call('query', { operation: 'read', projectId: project.id, path: draftPath })
  const readConversation = () => call('ai', { operation: 'read', projectId: project.id, conversationId: conversation.id })
  await send(approvalsPrompt)
  await approveCard.getByText(draftPath, { exact: true }).waitFor({ timeout: 45000 })
  await page.locator('.chat-turn .agent-activity-heading').first().tap()
  await page.getByRole('button', { name: /本轮计划 AI 标记 0 \/ 2 项完成/ }).tap()
  await page.getByText('进行中 · 写入确认文件\n待处理 · 准备联网构建', { exact: true }).waitFor()
  const [write] = await pending()
  assert.equal(write.projectId, project.id)
  assert.equal(write.path, draftPath)
  assert.equal((await readable()).exists, false)
  await page.screenshot({ path: path.join(run, 'approval-write.png') })
  await button('允许本次').tap()
  await approveCard.getByText('允许下载缺少的构建依赖', { exact: true }).waitFor()
  const [buildRequest] = await pending()
  assert.equal(buildRequest.projectId, project.id)
  assert.notEqual(buildRequest.id, write.id)
  assert.equal((await readable()).content, savedContent)
  await page.screenshot({ path: path.join(run, 'approval-build.png') })
  await button('拒绝').tap()
  await page.getByText(approvalAnswer, { exact: true }).waitFor()
  assert.deepEqual(await pending(), [])
  assert.deepEqual((await call('query', { operation: 'tasks', projectId: project.id })).tasks, [])
  const first = await eventually(readConversation, value => !value.running)
  assert.ok(first.native?.codex?.sessionId)
  assert.ok(!first.events.some(event => event.payload.kind === 'error' || event.payload.content?.includes('使用兼容模式')))
  assert.ok(first.events.some(event => event.payload.mobileTool?.operation === 'save' && event.payload.activity?.status === 'completed'))
  assert.ok(first.events.some(event => event.payload.mobileTool?.operation === 'read' && event.payload.activity?.status === 'completed'))
  const planEvents = first.events.filter(event => event.payload.itemId === 'turn-plan')
  assert.deepEqual(planEvents.map(event => event.payload.activity.progress.current), [0, 1, 1])
  assert.equal(new Set(planEvents.map(event => event.payload.streamId)).size, 1)
  assert.match(planEvents.at(-1).payload.activity.output, /待处理 · 准备联网构建/)
  console.log('PASS touch approval writes only the specified file, then denies network build and continues through MCP')

  await page.getByLabel('AI 消息').fill(diagnosticsPrompt)
  await button('本轮制作能力').tap()
  const capabilitySheet = page.getByRole('dialog', { name: '本轮制作能力' })
  for (const checkbox of await capabilitySheet.getByRole('checkbox').all()) await checkbox.tap()
  assert.equal(await capabilitySheet.getByRole('checkbox', { checked: true }).count(), 0)
  await page.screenshot({ path: path.join(run, 'turn-capabilities.png') })
  await capabilitySheet.getByRole('button', { name: '关闭本轮制作能力', exact: true }).tap()
  assert.equal(await page.getByLabel('AI 消息').inputValue(), diagnosticsPrompt)
  await button('发送消息').tap()
  await page.getByText(diagnosticsAnswer, { exact: true }).waitFor({ timeout: 45000 })
  const second = await eventually(readConversation, value => !value.running)
  assert.equal(second.native.codex.sessionId, first.native.codex.sessionId)
  assert.equal(second.events.filter(event => event.payload.kind === 'answer').length, 2)
  assert.ok(!second.events.some(event => event.payload.kind === 'error' || event.payload.content?.includes('使用兼容模式')))
  assert.ok(!JSON.stringify(second).includes(secret))
  await assert.rejects(fs.stat(path.join(backend.workspace.projectsRoot, project.id, 'docs/disabled')), { code: 'ENOENT' })
  assert.deepEqual(await pending(), [])

  const firstTurnId = first.events.find(event => event.kind === 'user').turnId
  const fork = await call('ai', { operation: 'fork', projectId: project.id, conversationId: conversation.id, turnId: firstTurnId, generation: first.generation })
  const saveReference = async (file, content) => {
    const saved = await call('write', { operation: 'save', projectId: project.id, path: file, content, revision: null })
    return { path: file, revision: saved.revision }
  }
  const file = await saveReference('docs/full-reference.txt', '整份文件保留')
  const selection = await saveReference('docs/selected-reference.txt', '选中😀\r\n选区外文本')
  await call('ai', { operation: 'send', projectId: project.id, conversationId: fork.id, content: branchPrompt, capabilities: [],
    references: [file, { ...selection, from: 0, to: 4 }] })
  const readFork = () => call('ai', { operation: 'read', projectId: project.id, conversationId: fork.id })
  const forked = await eventually(readFork, value => !value.running)
  assert.ok(forked.events.some(event => event.payload.content === branchAnswer))
  assert.notEqual(forked.native.codex.sessionId, second.native.codex.sessionId)
  assert.equal(forked.events.find(event => event.payload.prompt === branchPrompt).payload.references.length, 2)
  assert.equal((await readConversation()).lastSequence, second.lastSequence)
  console.log('PASS 历史分支以独立 Codex 会话继续，完整文字与指定选区实际进入请求，原对话保留')

  await send(cancelPrompt)
  const runningPlan = value => value.events.filter(event => event.payload.itemId === 'turn-plan' && event.payload.activity?.output.includes('等待下一步验证'))
  await eventually(readConversation, value => value.running && runningPlan(value).length === 1)
  await button('停止 AI').tap()
  const cancelled = await eventually(readConversation, value => !value.running)
  assert.equal(runningPlan(cancelled)[0].payload.activity.progress.current, 0)
  assert.equal(cancelled.events.filter(event => event.payload.kind === 'answer').length, 2)
  await page.reload()
  await page.getByText(approvalAnswer, { exact: true }).waitFor()
  const originalTurn = page.locator('.chat-turn').filter({ hasText: approvalsPrompt })
  for (const heading of await originalTurn.locator('.agent-activity-heading[aria-expanded="false"]').all()) await heading.tap()
  await originalTurn.getByRole('button', { name: /本轮计划 · 结果未确认 AI 标记 1 \/ 2 项完成/ }).tap()
  await page.getByText('AI 标记完成 · 写入确认文件\n待处理 · 准备联网构建', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(run, 'turn-plan-reopen.png') })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
  assert.deepEqual(errors, [])
  assert.ifError(providerFailure)
  record.passed = true
  record.viewport = { width: 320, height: 700 }
  console.log('PASS native Codex resumes the discussion and receives bounded, redacted diagnostics scoped by time, page, task and project')
} finally {
  try {
    await fs.writeFile(path.join(run, 'result.json'), JSON.stringify({ ...record, providerFailure: providerFailure?.message }, null, 2))
    console.log('Evidence: ' + run)
  } finally {
    await browser?.close()
    await close(web)
    await close(backend?.server)
    await close(mock)
  }
}
