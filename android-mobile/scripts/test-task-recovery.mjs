import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import path from 'node:path'
import { MobileAi, startMobileServer } from '../dist/runtime/server.mjs'

// Uses a fresh data root. The provider stays unconfigured and no model is called.
const mobile = path.resolve(import.meta.dirname, '..')
const output = path.join(mobile, 'test-results/task-recovery')
await fs.mkdir(output, { recursive: true })
const root = await fs.mkdtemp(path.join(output, 'data-'))
const options = { root, runtime: path.join(mobile, 'dist/runtime'), gradleHome: path.join(root, 'gradle'), token: 'd'.repeat(64), port: 20228 }
const base = 'http://127.0.0.1:' + options.port
const isInterrupted = event => event.payload.notice?.key === 'mobile-interrupted'
let backend, browser, web
const closeBackend = async () => {
  if (!backend) return
  backend.server.closeAllConnections()
  await new Promise(resolve => backend.server.close(resolve))
  backend = undefined
}
const call = async (action, input, status = 200, token = options.token) => {
  const response = await fetch(base + '/rpc', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-modmind-token': token },
    body: JSON.stringify({ action, input })
  })
  const value = await response.json()
  assert.equal(response.status, status, JSON.stringify(value))
  return value
}
try {
  backend = await startMobileServer(options)
  const project = await call('create', { name: '中断恢复验证', kind: 'mod', namespace: 'task_recovery' })
  const projectId = project.id
  const { path: projectPath } = await backend.workspace.project(projectId)
  const ai = new MobileAi(backend.workspace, {}, async () => { throw Error('Unexpected authorization') })
  const seed = async (title, terminal, steps = 1) => {
    const conversation = await ai.conversations.create(projectPath, { surface: 'workspace', title })
    const turnId = randomUUID(), runId = randomUUID()
    await ai.conversations.appendUser(projectPath, conversation.id, 0, turnId, { prompt: '核对已提交的版本记录' }, runId)
    const emit = (kind, content, terminal) => ai.conversations.appendOutput(projectPath, {
      kind, content, terminal, time: new Date().toISOString(), projectPath,
      conversationId: conversation.id, generation: 0, turnId, runId, backend: 'codex'
    })
    await Promise.all(Array.from({ length: steps }, (_, index) => emit('tool', '读取记录 ' + index, false)))
    if (terminal) await emit(terminal, terminal === 'warning' ? '已停止' : '构建说明已确认', true)
    return { conversationId: conversation.id, turnId }
  }
  const interrupted = await seed('进程中断', undefined, 30)
  const finished = await seed('已完成', 'answer')
  const cancelled = await seed('已停止', 'warning')
  const otherProject = await call('create', { name: '项目边界', kind: 'modpack', namespace: 'task_scope' })
  const scope = await backend.dispatch('session', { projectId, readOnly: false }, {
    ui: true, readOnly: false, sessionLifetime: new AbortController().signal
  })
  const expired = JSON.parse(await fs.readFile(scope.configFile, 'utf8')).token
  const read = (conversation, afterSequence = 0) => call('ai', { operation: 'read', projectId, conversationId: conversation.conversationId, afterSequence })
  const revision = (await call('query', { operation: 'read', projectId, path: 'README.md' })).revision
  await call('write', { operation: 'save', projectId, path: 'README.md', content: '已提交的项目内容', revision })
  await closeBackend()
  const startedAt = new Date().toISOString()
  await fs.writeFile(path.join(root, 'text-edit.pending'), 'unfinished replacement')
  await fs.writeFile(path.join(root, 'tasks.json'), JSON.stringify(['build', 'project-test'].map(kind => ({
    id: randomUUID(), kind, projectId, startedAt, status: 'running', phase: '正在运行', log: '', artifacts: []
  }))))
  backend = await startMobileServer(options)
  await assert.rejects(fs.stat(path.join(root, 'text-edit.pending')), { code: 'ENOENT' })
  const both = await Promise.all([read(interrupted), read(interrupted, 31)])
  assert.equal(both[0].events.filter(isInterrupted).length, 1)
  assert.equal(both[1].events.length, 1)
  assert.equal(both[0].events.at(-1).eventId, both[1].events[0].eventId)
  assert.equal(both[0].running, false)
  for (const closed of [finished, cancelled]) assert.equal((await read(closed)).events.some(isInterrupted), false)
  assert.equal((await call('query', { operation: 'read', projectId, path: 'README.md' })).content, '已提交的项目内容')
  assert.equal((await call('query', { operation: 'tasks', projectId })).tasks.filter(task => task.status === 'interrupted').length, 2)
  const blockedWrite = path.join(root, 'tasks.json.pending')
  await fs.mkdir(blockedWrite)
  try {
    await call('task', { operation: 'build', projectId, offline: false }, 400)
    assert.equal((await call('query', { operation: 'tasks', projectId })).tasks.length, 2)
    assert.equal(backend.workspace.busy, false)
  } finally {
    await fs.rmdir(blockedWrite)
  }
  console.log('PASS failed task persistence leaves existing history intact and does not start a build')
  await call('query', { operation: 'tasks' }, 401, expired)
  await closeBackend()
  backend = await startMobileServer(options)
  assert.equal((await read(interrupted)).events.at(-1).eventId, both[0].events.at(-1).eventId)
  await call('ai', { operation: 'review_interrupted', projectId, ...finished }, 400)
  await call('ai', { operation: 'review_interrupted', projectId: otherProject.id, ...interrupted }, 400)
  console.log('PASS restart preserves project edits, marks one orphaned turn, and distinguishes completed and stopped runs')

  // Inspect the same run's real scoped MCP connection without invoking any provider.
  let reviewAuthorized
  const scopeProbe = new Promise(resolve => { reviewAuthorized = resolve })
  const verifier = new MobileAi(backend.workspace, {
    execution: async () => ({ baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', model: 'fixture' })
  }, async (id, readOnly, lifetime) => {
    try {
      assert.equal(id, projectId)
      assert.equal(readOnly, true)
      const scoped = await backend.dispatch('session', { projectId: id, readOnly }, { ui: true, readOnly: false, sessionLifetime: lifetime })
      const token = JSON.parse(await fs.readFile(scoped.configFile, 'utf8')).token
      const request = async (action, input) => {
        const response = await fetch(base + '/tool', {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'x-modmind-token': token },
          body: JSON.stringify({ action, input })
        })
        return { status: response.status, data: await response.json() }
      }
      const discovery = await request('feature_plugin_availability')
      assert.ok(discovery.data.tools.some(tool => tool.name === 'modmind_mobile_query'))
      assert.ok(!discovery.data.tools.some(tool => tool.name === 'modmind_mobile_write'))
      const invoke = (tool, input) => request('feature_tool_call', { tool, input })
      const result = await invoke('modmind_mobile_query', { operation: 'read', path: 'README.md' })
      assert.equal(result.data.content, '已提交的项目内容')
      assert.equal((await invoke('modmind_mobile_write', { operation: 'save', path: 'README.md', content: 'repeat', revision: result.data.revision })).status, 403)
      assert.equal((await invoke('modmind_mobile_query', { operation: 'read', projectId: otherProject.id, path: 'README.md' })).status, 403)
      reviewAuthorized({ token })
    } catch (error) { reviewAuthorized({ error }) }
    throw Error('隔离测试已验证工具权限')
  })
  await verifier.operate({ operation: 'review_interrupted', projectId, ...interrupted })
  let scopeDeadline
  const timeout = new Promise((_, reject) => { scopeDeadline = setTimeout(() => reject(Error('Scoped review timed out')), 5000) })
  const proof = await Promise.race([scopeProbe, timeout]).finally(() => clearTimeout(scopeDeadline))
  if (proof.error) throw proof.error
  for (let retries = 0; verifier.busy && retries < 150; retries++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(verifier.busy, false)
  await call('query', { operation: 'tasks' }, 401, proof.token)
  const reviewed = await read(interrupted)
  assert.equal(reviewed.events.filter(event => event.kind === 'user').length, 2)
  assert.equal(reviewed.events.filter(isInterrupted).length, 1)
  await call('ai', { operation: 'review_interrupted', projectId, ...interrupted }, 400)
  console.log('PASS review discovers real scoped tools, rejects writes and other projects, and revokes its token')

  const uiTurn = await seed('窄屏确认', undefined)
  const append = ai.conversations.appendOutput
  ai.conversations.appendOutput = async () => { throw Error('Fixture simulates unavailable storage') }
  const history = await ai.operate({ operation: 'read', projectId, conversationId: uiTurn.conversationId })
  assert.ok(history.events.some(event => event.kind === 'user'))
  ai.conversations.appendOutput = append
  web = http.createServer(async (request, response) => {
    const relative = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html'
    const directory = path.join(mobile, 'dist/web')
    const file = path.resolve(directory, relative)
    try {
      if (!file.startsWith(directory + path.sep)) throw Error('invalid asset path')
      response.setHeader('Content-Type', { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' }[path.extname(file)] || 'application/octet-stream')
      response.end(await fs.readFile(file))
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
  const require = createRequire(path.resolve(mobile, '../package.json'))
  browser = await require('playwright').chromium.launch()
  const context = await browser.newContext({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.exposeFunction('__androidFixture', (method, input) => method === 'rpc' ? call(input.action, input.input) : { connected: true, bundled: true })
  await page.addInitScript(({ projectId, conversationId }) => {
    const key = projectId + ':workspace'
    if (!localStorage.getItem('modmind.mobile.project')) {
      localStorage.setItem('modmind.mobile.project', projectId)
      localStorage.setItem('modmind.mobile.active', JSON.stringify([{ key, id: conversationId }]))
      localStorage.setItem('modmind.mobile.messages', JSON.stringify([{ key, text: '保留这份草稿', at: Date.now() }]))
    }
    window.ModMindNative = { invoke(id, method, input) {
      void window.__androidFixture(method, JSON.parse(input)).then(
        value => window.__modmindReply(id, { ok: true, value }),
        error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
      )
    } }
  }, { projectId, conversationId: uiTurn.conversationId })
  await page.goto('http://127.0.0.1:' + web.address().port)
  const button = name => page.getByRole('button', { name, exact: true })
  const review = button('核对中断前的工作')
  await review.waitFor()
  assert.equal(await review.evaluate(el => el.getBoundingClientRect().height >= 44), true)
  assert.equal(await page.getByLabel('AI 消息').inputValue(), '保留这份草稿')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true)
  await page.screenshot({ path: path.join(output, 'interruption-light.png') })
  await review.tap()
  await page.getByRole('alertdialog').waitFor()
  await page.evaluate(() => window.__modmindBack())
  await page.getByRole('alertdialog').waitFor({ state: 'detached' })
  assert.equal((await read(uiTurn)).events.filter(event => event.kind === 'user').length, 1)
  const settings = await call('settings', { operation: 'read' })
  await call('settings', { operation: 'save', revision: settings.revision, patch: { theme: 'dark' } })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await review.tap()
  await page.getByRole('alertdialog').waitFor()
  await page.screenshot({ path: path.join(output, 'review-dark.png') })
  await button('开始只读核对').tap()
  await page.waitForFunction(() => document.querySelectorAll('.user-message').length === 2)
  assert.equal(await page.getByLabel('AI 消息').inputValue(), '保留这份草稿')
  await button('添加项目内容').tap()
  await button('构建记录').tap()
  await button('重新构建').waitFor()
  await button('重新运行项目测试').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true)
  assert.deepEqual(errors, [])
  console.log('PASS 320px touch UI, confirmation, system back, draft retention, and rebuild entries')

  const largeFile = path.join(projectPath, 'large.txt')
  await fs.writeFile(largeFile, '一行可编辑文本。\r\n'.repeat(18000))
  await button('关闭构建记录').tap()
  await button('添加项目内容').tap()
  await button('项目文件').tap()
  await page.getByRole('button', { name: /large\.txt/ }).tap()
  const editor = page.locator('.cm-content')
  await editor.waitFor()
  assert.ok((await editor.textContent()).length < 32769)
  await button('下一段').tap()
  await page.waitForFunction(() => document.querySelector('.editor-segments')?.textContent.includes('2 /'))
  await page.screenshot({ path: path.join(output, 'large-editor-dark.png') })
  await editor.fill('改动后的第一行\n第二行\n')
  await button('保存').tap()
  await page.getByText('已保存', { exact: true }).waitFor()
  assert.match(await fs.readFile(largeFile, 'utf8'), /改动后的第一行\r\n第二行\r\n/)
  await editor.fill('保留冲突草稿')
  await fs.appendFile(largeFile, '同时发生的修改\r\n')
  await button('保存').tap()
  await page.getByText(/文件已变化，草稿已保留/).waitFor()
  assert.match(await editor.textContent(), /保留冲突草稿/)
  assert.match(await fs.readFile(largeFile, 'utf8'), /同时发生的修改\r\n$/)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true)
  assert.deepEqual(errors, [])
  console.log('PASS paged editor on 320px preserves CRLF, detects concurrent saves, and keeps the draft')
} finally {
  await browser?.close()
  if (web) { web.closeAllConnections(); await new Promise(resolve => web.close(resolve)) }
  await closeBackend()
  await fs.rm(root, { recursive: true, force: true })
}
