// Real mobile UI and local services. The native and remote link boundary uses isolated fixtures.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { startMobileServer } from '../dist/runtime/server.mjs'

const mobile = path.resolve(import.meta.dirname, '..')
const { chromium } = createRequire(path.join(mobile, '../package.json'))('playwright')
const output = path.join(mobile, 'test-results', 'link-browser')
await fs.mkdir(output, { recursive: true })
const root = await fs.mkdtemp(path.join(output, 'local-'))
const token = 'a'.repeat(64)
const backend = await startMobileServer({ root, token, port: 20348, runtime: path.join(mobile, 'dist/runtime'), gradleHome: path.join(root, 'gradle') })
const localApi = 'http://127.0.0.1:20348'
async function rpc(action, input) {
  const response = await fetch(localApi + '/rpc', {
    method: 'POST', headers: { 'x-modmind-token': token, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, input })
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.error.message)
  return value
}
const local = await rpc('create', { kind: 'modpack', name: '手机联动测试工程', namespace: 'mobile_link_fixture' })
const webRoot = path.join(mobile, 'dist/web')
const web = http.createServer(async (request, response) => {
  const file = path.join(webRoot, new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html')
  if (!file.startsWith(webRoot + path.sep)) { response.writeHead(404).end(); return }
  const bytes = await fs.readFile(file).catch(() => null)
  if (!bytes) { response.writeHead(404).end(); return }
  response.setHeader('Content-Type', { '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp' }[path.extname(file)] ?? 'text/html')
  response.end(bytes)
})
await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 320, height: 716 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 })
const errors = [], opened = [], submitted = [], checks = []
page.on('pageerror', error => errors.push(error.message))
const enrollment = { userCode: 'ABCD123456', verificationUri: 'https://ether-studio.top/auth/link', intervalSeconds: 5, expiresAt: '2030-01-01T00:00:00Z' }
const identity = { accountId: 'fixture-account', deviceId: 'mobile-fixture', lastJob: '', lastOrder: '' }
const incoming = { pairingId: 'fixture-pairing', sourceDeviceId: 'desktop-fixture', targetDeviceId: identity.deviceId, purpose: 'workbench', state: 'pending' }
let failedProjectPage = false
let firstProjectPages = 0
let recoveredPairing
let pairingAttempts = 0
const desktop = { id: 'desktop-fixture', platform: 'desktop', name: '测试电脑', online: true }
const offline = { id: 'offline-fixture', platform: 'desktop', name: '离线电脑', online: false }
const project = { projectId: 'fixture-project', name: '电脑工程', kind: 'modpack', revision: 'sha256-fixture' }
const conversation = { conversationId: 'fixture-conversation', title: '电脑对话' }
const secondConversation = { conversationId: 'fixture-second-conversation', title: '电脑旧对话' }
const archivedConversation = { conversationId: 'fixture-archived-conversation', title: '已归档的电脑对话', archived: true }
const inspiration = { conversationId: 'fixture-inspiration', title: '电脑灵感', surface: 'inspiration' }
const newInspiration = { conversationId: 'fixture-new-inspiration', title: '灵感复测', surface: 'inspiration' }
const newProjectId = 'new-fixture-project'
const newConversation = { conversationId: 'fixture-new-conversation', title: '新对话' }
const jobs = new Map()
let pendingNotice
let state = {}, approved = false, resultAccepted = false, order, desktopArchive
let balanceCents = '300', priceReads = 0, historyReads = 0, quoteRequests = 0
let storageCents = 10000, pricesUnavailable = false
const savedVersions = new Map()
let ideaFinished = false
let initiated, transferred, reply, mode = 'complete'
const localName = local.name
const handoffPair = { ...incoming, pairingId: 'fixture-handoff', purpose: 'handoff', state: 'confirmed' }
const okay = data => ({ success: true, data })
const note = message => { checks.push(message); console.log('PASS ' + message) }

await page.exposeFunction('__linkFixture', async (method, input) => {
  if (method === 'remoteNoticeTap') {
    if (input.consumed && input.consumed === pendingNotice?.jobId) pendingNotice = undefined
    return pendingNotice ?? {}
  }
  if (method === 'rpc') return rpc(input.action, input.input)
  if (method === 'connect') return { connected: true, bundled: true }
  if (method === 'openUrl') { opened.push(input.url); return {} }
  if (method !== 'link') return {}
  if (input.operation === 'status') return okay(state)
  if (input.operation === 'login') { state = { loginPending: true, authorizationUri: 'https://ether-studio.top/auth/link?flow=fixture' }; return okay(state) }
  if (input.operation === 'begin') { state = { enrollment }; return okay(state) }
  if (input.operation === 'copyEnrollmentCode') { assert.equal(state.enrollment?.userCode, enrollment.userCode); return okay({}) }
  if (input.operation === 'exchange') { if (opened.includes(enrollment.verificationUri)) state = identity; return okay(state) }
  if (input.operation === 'confirmPair') { assert.equal(input.id, incoming.pairingId); incoming.state = 'confirmed'; return okay(incoming) }
  if (input.operation === 'pair') {
    assert.equal(input.id, desktop.id); assert.equal(input.purpose, 'workbench')
    pairingAttempts++
    recoveredPairing = { pairingId: 'concurrent-pairing', sourceDeviceId: identity.deviceId, targetDeviceId: desktop.id, purpose: 'workbench', state: 'confirmed' }
    return { success: false, error: { code: 'PAIRING_EXISTS', message: '已有待确认或有效的配对，请查询配对列表', retryable: false } }
  }
  if (input.operation === 'uploadBundle') {
    assert.equal(input.id, initiated.sessionId)
    const upload = await fetch(localApi + '/artifact/' + input.artifactId, { headers: { 'x-modmind-token': token } })
    assert.equal(upload.status, 200)
    desktopArchive = await upload.arrayBuffer()
    transferred = { transferId: 'fixture-send', state: 'applied', appliedAt: new Date().toISOString() }
    return okay(transferred)
  }
  if (input.operation === 'acceptBundle') { assert.equal(input.id, reply.sessionId); reply.state = 'ready'; return okay(reply) }
  if (input.operation === 'stopProjectTransfer') return okay({})
  if (input.operation === 'projectTransferProgress') return okay({ done: 450, total: 900 })
  if (input.operation === 'saveBundle') {
    assert.ok(['private', 'backup'].includes(input.kind)); assert.match(input.recoveryKey, /^[A-Za-z0-9_-]{43}$/)
    assert.match(input.artifactId, /^[a-f0-9-]{36}$/)
    const version = { versionId: 'fixture-' + input.kind, label: input.label, state: 'ready', recoveryKey: input.recoveryKey, artifactId: input.artifactId }
    savedVersions.set(input.kind, version)
    return okay(version)
  }
  if (input.operation === 'restoreBundle' || input.operation === 'downloadBundle') {
    const saved = [...savedVersions.values()].find(item => item.versionId === input.id)
    if (input.operation === 'downloadBundle') assert.equal(input.transferId, 'fixture-receive')
    else assert.equal(input.recoveryKey, saved?.recoveryKey)
    const zip = input.operation === 'downloadBundle' ? desktopArchive : await fetch(localApi + '/artifact/' + saved.artifactId, { headers: { 'x-modmind-token': token } }).then(response => response.arrayBuffer())
    const response = await fetch(localApi + '/import-project?name=fixture.zip', { method: 'POST', headers: { 'x-modmind-token': token }, body: zip })
    assert.equal(response.status, 200)
    const preview = await response.json()
    return okay({ ...preview, ...(input.operation === 'downloadBundle' ? { linkTransferId: 'fixture-receive' } : {}) })
  }
  if (input.operation === 'downloadResult') {
    assert.equal(input.transferId, 'result-transfer')
    assert.equal(input.sourceDeviceId, desktop.id)
    assert.equal(input.projectId, project.projectId)
    return okay({ name: 'fixture.jar' })
  }
  if (input.operation === 'acceptResult') {
    assert.deepEqual(input, { operation: 'acceptResult', id: 'result-session', sourceDeviceId: desktop.id, projectId: project.projectId })
    resultAccepted = true
    return okay({ id: 'result-session', status: 'ready' })
  }
  const url = new URL(input.path, 'https://fixture.invalid')
  const route = url.pathname
  if (route === '/policy') return okay({ enabled: true, nativeLogin: { enabled: true }, newSessions: true, workbench: { enabled: true }, ros: { enabled: true }, storage: { enabled: true, ordersEnabled: true } })
  if (route === '/account') return okay({ username: '隔离账号', balanceCents })
  if (route === '/devices') return okay({ devices: [desktop, offline] })
  if (route === '/workbench/computers') return okay({ computers: [desktop, offline] })
  if (route === '/pairings') return okay({ items: [incoming, handoffPair, ...(recoveredPairing ? [recoveredPairing] : [])] })
  if (route === '/sessions' && input.method === 'POST') {
    initiated = { ...input.body, sessionId: 'fixture-request', state: mode === 'cancel' ? 'offered' : 'ready' }
    if (input.body.capabilities.formats.includes('modmind.project-pull.v1')) {
      reply = { sessionId: 'fixture-reply', projectId: project.projectId, sourceDeviceId: desktop.id, targetDeviceId: identity.deviceId,
        state: 'offered', sourceCapabilities: { formats: ['modmind.project-zip.v1', 'r.' + createHash('sha256').update(initiated.sessionId).digest('hex').slice(0, 20)] } }
    }
    return okay(initiated)
  }
  if (route === '/sessions/fixture-request') return okay(initiated)
  if (route === '/sessions/fixture-request/cancel') { initiated.state = 'cancelled'; return okay(initiated) }
  if (route === '/sessions') return okay({ items: reply ? [reply] : [] })
  if (route === '/transfers/fixture-send') return okay(transferred)
  if (route === '/transfers') {
    const transfer = { transferId: 'fixture-receive', sessionId: reply.sessionId, projectId: reply.projectId,
      sourceDeviceId: reply.sourceDeviceId, targetDeviceId: reply.targetDeviceId, state: 'uploaded' }
    return okay({ items: [{ ...transfer, projectId: 'different-project' }, transfer] })
  }
  if (route === '/storage/versions') {
    const version = savedVersions.get(url.searchParams.get('kind'))
    return okay({ items: version ? [{ versionId: version.versionId, label: version.label, state: version.state }] : [] })
  }
  if (route === '/transfers/fixture-receive/receipts') { assert.deepEqual(input.body, { status: 'applied' }); return okay({}) }
  if (route === '/workbench/executors/desktop-fixture') return okay({ executor: { online: true, capabilities: { operations: ['list_projects', 'list_conversations', 'get_history', 'continue_conversation', 'build'] } } })
  if (route === '/workbench/jobs' && input.method === 'POST') {
    assert.equal(input.body.targetDeviceId, desktop.id)
    assert.ok(input.key.length >= 16)
    const data = input.body, id = 'job-' + (jobs.size + 1)
    if (data.operation === 'list_projects' && data.title === 'catalog-v2') {
      if (!data.cursor) firstProjectPages++
      if (data.cursor && !failedProjectPage) {
        failedProjectPage = true
        return { success: false, error: { code: 'NETWORK_ERROR', message: '测试目录连接中断' } }
      }
    }
    submitted.push(data)
    const completedGreeting = [...jobs.values()].find(job => job.operation === 'continue_conversation' && job.projectId === newProjectId)
    const turnId = completedGreeting && 'turn-link-' + completedGreeting.jobId
    const ideaJob = [...jobs.values()].find(job => job.operation === 'continue_conversation' && job.conversationId === newInspiration.conversationId)
    const query = data.operation === 'list_projects' && data.instruction ? JSON.parse(data.instruction) : undefined
    const result = query?.query === 'creation_options' ? { platforms: [{ value: 'fabric', title: 'Fabric' }, { value: 'forge', title: 'Forge' }],
      loader: query.loader || 'fabric', defaultVersion: '1.21.1', versions: [{ value: '1.21.1', title: '1.21.1' },
        { value: '26.3', title: '26.3' }, { value: '1.7.9', title: '1.7.9 · Ornithe（实验）' }] }
      : data.operation === 'list_projects' ? (data.cursor ? { projects: [{ ...project, projectId: 'second-project', name: '下一页工程' }] } : { projects: [project], nextCursor: 'more-projects' })
      : data.operation === 'list_conversations' && data.instruction === '分页验证' ? {
          conversations: [{ conversationId: data.cursor ? 'query-two' : 'query-one', title: data.cursor ? '分页验证旧对话' : '分页验证新对话' }],
          nextCursor: data.cursor ? null : 'chat:query-one' }
      : data.operation === 'list_conversations' ? { conversations: data.projectId === newProjectId ? (turnId ? [newConversation] : [])
        : [inspiration, archivedConversation, conversation, secondConversation, ...(ideaJob ? [newInspiration] : [])] }
      : data.operation === 'get_history' && data.title === 'message-body-v2' ? {
          content: '，这是全文结尾', nextOffset: null, offset: Number(data.instruction.split(':')[0]), bodyHash: 'a'.repeat(64)
        }
      : data.operation === 'get_history' ? { messages: data.projectId === newProjectId ? (turnId ? [
        { role: 'user', content: '你好', turnId }, { role: 'assistant', content: '**你好，来自测试电脑**', turnId }
      ] : []) : data.conversationId === inspiration.conversationId ? [{ role: 'assistant', content: '**灵感笔记**' }]
        : data.conversationId === secondConversation.conversationId ? [{ role: 'assistant', content: '**手动选中的旧对话**' }]
        : data.conversationId === newInspiration.conversationId ? (ideaJob ? [
          { role: 'user', content: ideaJob.instruction, turnId: 'turn-link-' + ideaJob.jobId },
          ...(ideaFinished ? [{ role: 'assistant', content: '**电脑灵感台已回复**', turnId: 'turn-link-' + ideaJob.jobId }] : [])
        ] : [])
        : data.cursor === 'older-1' ? [] : data.cursor === 'older-2' ? [{ role: 'assistant', content: '**更早的回复**', truncated: true, bodyCursor: 'fixture-body', bodyHash: 'a'.repeat(64) }]
          : [{ role: 'assistant', content: '**来自电脑的历史消息**' }],
        nextCursor: data.conversationId === conversation.conversationId ? (data.cursor === 'older-1' ? 'older-2' : !data.cursor ? 'older-1' : null)
          : data.conversationId === newInspiration.conversationId && ideaJob && !data.cursor ? 'older-inspiration' : null }
      : data.operation === 'create_conversation' ? { conversation: data.instruction === 'inspiration' ? newInspiration : newConversation }
      : data.operation === 'continue_conversation' ? (data.projectId === newProjectId
        ? { conversation: newConversation, answer: '**你好，来自测试电脑**', revision: project.revision }
        : data.conversationId === newInspiration.conversationId
          ? { conversation: newInspiration, answer: '**电脑灵感台已回复**', revision: project.revision }
          : { conversation, answer: '电脑已继续这条对话', revision: project.revision })
      : data.operation === 'create_project' ? { project: { ...project, projectId: newProjectId, name: data.title } }
      : {}
    const state = data.operation === 'build' || data.operation === 'continue_conversation' && data.conversationId === newInspiration.conversationId ? 'running' : 'succeeded'
    jobs.set(id, { jobId: id, ...data, state, result })
    identity.lastJob = id
    return okay({ job: jobs.get(id) })
  }
  const jobRoute = /^\/workbench\/jobs\/([^/]+)(?:\/(events|approval|cancel))?$/.exec(route)
  if (jobRoute) {
    const job = jobs.get(jobRoute[1])
    assert.ok(job)
    const activeIdea = job.operation === 'continue_conversation' && job.conversationId === newInspiration.conversationId
    if (activeIdea && ideaFinished) job.state = 'succeeded'
    if (jobRoute[2] === 'approval') {
      assert.deepEqual(input.body, { approvalId: 'approval-fixture', approved: true })
      approved = true
      return okay({})
    }
    if (jobRoute[2] === 'events') {
      const after = Number(url.searchParams.get('after'))
      const events = job.operation === 'build' ? [
        { sequence: 1, type: 'log', message: '实际构建日志' },
        { sequence: 2, type: 'approval_required', message: '允许继续构建？', data: { approvalId: 'approval-fixture' } },
        ...(approved ? [{ sequence: 3, type: 'artifact', message: '请在手机接受产物交接', data: { name: 'fixture.jar', transport: 'ros',
          status: 'awaiting_acceptance', sessionId: 'result-session' } }] : []),
        ...(resultAccepted ? [{ sequence: 4, type: 'artifact', data: { name: 'fixture.jar', transport: 'ros', sessionId: 'result-session',
          transferId: 'result-transfer', sizeBytes: 1024, sha256: 'a'.repeat(64) } }] : [])
      ] : activeIdea && !ideaFinished ? [] : [{ sequence: 1, type: 'succeeded', data: job.result }]
      return okay({ items: events.filter(item => item.sequence > after).map(({ sequence, ...event }) => ({ sequence, type: event.type, data: event })) })
    }
    const { jobId, state, targetDeviceId, operation, result, ...request } = job
    return okay({ job: { jobId, state, targetDeviceId, operation, result, request } })
  }
  if (route === '/storage/spaces') return okay({ spaces: [{ id: 'fixture-space', kind: 'private', confirmedBytes: 8 * 1024 ** 2,
    storageLimitBytes: 200 * 1024 ** 2, remainingDownloadBytes: 16 * 1024 ** 2, expiresAt: '2030-11-27T12:00:00Z', retrieveUntil: '2030-12-04T12:00:00Z' }] })
  if (route === '/storage/prices') {
    assert.equal(input.method, 'GET')
    priceReads++
    if (pricesUnavailable) throw new Error('Pricing offline')
    return okay({ baseCents: 490, storageCents, trafficCents: 490 })
  }
  if (route === '/storage/orders' && input.method === 'GET') {
    historyReads++
    return okay({ items: order ? [order] : [] })
  }
  if (route === '/storage/orders' && input.method === 'POST') {
    quoteRequests++
    assert.deepEqual(input.body, { kind: 'private', basePeriods: 0, storageSteps: 1, downloadSteps: 0 })
    order = { orderId: 'fixture-order', kind: 'private', state: 'quoted', priceCents: String(storageCents), storageLimitBytes: '419430400',
      downloadLimitBytes: '2147483648', quoteExpiresAt: new Date(Date.now() + 600_000).toISOString(), confirmPath: '/auth/storage?orderId=fixture-order' }
    identity.lastOrder = order.orderId
    return okay({ order })
  }
  if (route === '/storage/orders/fixture-order') return okay({ order })
  throw new Error('Unexpected link route: ' + route)
})

await page.addInitScript(localProjectId => {
  localStorage.setItem('modmind.mobile.project', localProjectId)
  window.ModMindNative = { invoke(id, method, input) {
    void window.__linkFixture(method, JSON.parse(input)).then(
      value => window.__modmindReply(id, { ok: true, value }),
      error => window.__modmindReply(id, { ok: false, error: { message: error.message } })
    )
  } }
}, local.id)

const button = name => page.getByRole('button', { name, exact: true })
try {
  await page.goto('http://127.0.0.1:' + web.address().port)
  await button('切换项目').click()
  await button('设置').click()
  await button('设备联动').click()
  const desktopGuide = page.getByRole('dialog',{name:'设备联动'}).locator('details.link-desktop-guide')
  await desktopGuide.locator('summary').scrollIntoViewIfNeeded()
  const tapGuide=async()=>{
    const label=desktopGuide.locator('strong'),rect=await label.boundingBox()
    assert.ok(rect)
    await page.touchscreen.tap(rect.x+Math.min(24,rect.width/2),rect.y+rect.height/2)
  }
  await tapGuide()
  await desktopGuide.getByText(/开启「允许同账号设备远程连接」/).waitFor()
  await desktopGuide.getByText(/用和手机相同的账号确认授权/).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.screenshot({ path: path.join(output, 'desktop-guide-320.png') })
  await tapGuide()
  await button('开启云服务').click()
  await page.getByText('等待浏览器授权', { exact: true }).waitFor()
  assert.deepEqual(opened, ['https://ether-studio.top/auth/link?flow=fixture'])
  assert.equal(await page.getByText(enrollment.userCode, { exact: true }).count(), 0)
  await page.screenshot({ path: path.join(output, 'native-login-320.png') })
  state = identity
  await page.evaluate(() => window.dispatchEvent(new Event('modmind-link-change')))
  await page.getByText(/远程工作台.*已配对/).waitFor({ state: 'attached' })
  assert.equal(incoming.state, 'confirmed')
  note('Cloud login opens the system browser without a registration code and resumes on the native callback')
  await button('关闭设备联动').click()
  await button('切换项目').click()
  await button('继续同步电脑项目').waitFor()
  await page.getByRole('dialog', { name: '项目' }).getByRole('button', { name: /电脑工程.*测试电脑/ }).waitFor()
  await button('继续同步电脑项目').click()
  await page.getByRole('button', { name: /^下一页工程/ }).waitFor()
  assert.equal(firstProjectPages, 1)
  note('failed second project page preserves visible projects and resumes from its cursor at 320 px')
  await page.getByRole('dialog', { name: '项目' }).getByRole('button', { name: /电脑工程.*测试电脑/ }).click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^来自电脑的历史消息$/ }).waitFor()
  assert.equal(await button('工作台').getAttribute('aria-pressed'), 'true')
  await button('灵感台').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^灵感笔记$/ }).waitFor()
  await button('新建对话').click()
  await page.getByLabel('AI 消息').fill('灵感复测')
  await button('发送消息').click()
  await page.locator('.user-message').filter({ hasText: /^灵感复测$/ }).waitFor()
  assert.ok(submitted.some(item => item.operation === 'create_conversation' && item.instruction === 'inspiration'))
  assert.ok(submitted.some(item => item.operation === 'continue_conversation' && item.conversationId === newInspiration.conversationId))
  await button('工作台').click()
  await button('灵感台').click()
  await page.locator('.user-message').filter({ hasText: /^灵感复测$/ }).waitFor()
  await button('更早的消息').waitFor()
  await page.getByRole('status').getByText('电脑已接单').waitFor()
  assert.equal(await page.locator('.user-message').filter({ hasText: /^灵感复测$/ }).count(), 1)
  ideaFinished = true
  await page.locator('.reply-markdown strong').filter({ hasText: /^电脑灵感台已回复$/ }).waitFor()
  await button('工作台').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^来自电脑的历史消息$/ }).waitFor()
  await button('更早的消息').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^更早的回复$/ }).waitFor()
  assert.deepEqual(submitted.filter(item => item.operation === 'get_history' && item.cursor).map(item => item.cursor), ['older-1', 'older-2'])
  await button('展开全文').click()
  await page.getByText('，这是全文结尾', { exact: false }).last().waitFor()
  assert.ok(submitted.some(item => item.title === 'message-body-v2' && item.cursor === 'fixture-body'))
  await button('对话历史').click()
  const history = page.getByRole('dialog', { name: '对话历史' })
  await history.getByRole('button', { name: '电脑对话', exact: true }).waitFor()
  assert.equal(await history.getByRole('button', { name: '已归档的电脑对话', exact: true }).count(), 0)
  await history.locator('input').fill('分页验证')
  await history.getByRole('button', { name: '分页验证新对话', exact: true }).waitFor()
  await button('加载更多对话').click()
  await history.getByRole('button', { name: '分页验证旧对话', exact: true }).waitFor()
  await history.getByRole('button', { name: '分页验证新对话', exact: true }).waitFor()
  await history.locator('input').fill('')
  await history.getByRole('button', { name: '电脑对话', exact: true }).waitFor()
  note('conversation search and loading the next page retain results from both pages')
  const historyBox = await history.boundingBox()
  assert.equal(historyBox.x + historyBox.width, page.viewportSize().width)
  assert.equal(historyBox.height, page.viewportSize().height)
  await button('关闭对话历史').click()
  await history.waitFor({ state: 'detached' })
  await page.getByLabel('AI 消息').fill('继续校对这个项目')
  await button('发送消息').click()
  await page.getByText('电脑已继续这条对话').waitFor()
  assert.deepEqual(submitted.at(-1), { targetDeviceId: desktop.id, operation: 'continue_conversation', instruction: '继续校对这个项目', projectId: project.projectId, revision: project.revision, conversationId: conversation.conversationId })
  await button('灵感台').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^电脑灵感台已回复$/ }).waitFor()
  assert.equal(await page.locator('.user-message').filter({ hasText: /^灵感复测$/ }).count(), 1)
  await button('工作台').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^来自电脑的历史消息$/ }).waitFor()
  await page.getByText('电脑已继续这条对话').waitFor()
  await button('对话历史').click()
  await history.getByRole('button', { name: '电脑旧对话', exact: true }).click()
  const secondHistory = page.locator('.reply-markdown strong').filter({ hasText: /^手动选中的旧对话$/ })
  await secondHistory.waitFor()
  await button('灵感台').click()
  await button('切换项目').click()
  await page.getByRole('dialog', { name: '项目' }).getByRole('button', { name: /电脑工程.*测试电脑/ }).click()
  await secondHistory.waitFor()
  assert.equal(await button('工作台').getAttribute('aria-pressed'), 'true')
  note('opening a desktop project starts on Workbench, both modes open their first available conversation, and manual selections are restored')
  await button('项目操作').click()
  await button('构建').click()
  await page.getByRole('status').getByText('实际构建日志').waitFor()
  await button('同意').click()
  await button('接受产物').click()
  await page.getByText('fixture.jar', { exact: true }).waitFor()
  await button('保存到手机').click()
  await button('已保存到 下载/ModMind').waitFor()
  assert.equal(submitted.at(-1).revision, project.revision)
  await page.screenshot({ path: path.join(output, 'workbench-320.png') })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  note('versioned build, approval, ordered events and artifact display at 320 px')
  const noticeJob = [...jobs.values()].find(job => job.operation === 'continue_conversation' && job.conversationId === newInspiration.conversationId)
  assert.ok(noticeJob)
  pendingNotice = { owner: identity.deviceId, jobId: noticeJob.jobId, deviceId: desktop.id, projectId: project.projectId,
    surface: 'inspiration', conversationId: newInspiration.conversationId }
  await page.evaluate(() => window.dispatchEvent(new Event('modmind-remote-tap')))
  await page.locator('.reply-markdown strong').filter({ hasText: /^电脑灵感台已回复$/ }).waitFor()
  assert.equal(pendingNotice, undefined)
  note('a native notification destination opens its paired computer, project and completed inspiration conversation')
  await button('切换项目').click()
  await button('新建项目').click()
  const createDialog = page.getByRole('dialog', { name: '新建项目' })
  const createBox = await createDialog.boundingBox()
  assert.ok(createBox.y > 0)
  assert.equal(createBox.y + createBox.height, page.viewportSize().height)
  await page.getByLabel('创建位置').selectOption(desktop.id)
  await page.getByRole('option', { name: '26.3', exact: true }).waitFor({ state: 'attached' })
  await page.getByLabel('Minecraft 版本', { exact: true }).selectOption('26.3')
  assert.equal(await page.getByLabel('目标平台', { exact: true }).inputValue(), 'fabric')
  assert.equal(await page.getByRole('option', { name: '离线电脑' }).count(), 0)
  await page.getByLabel('项目名称', { exact: true }).fill('在电脑上新建')
  await page.getByLabel('项目标识', { exact: true }).fill('desktop_new')
  await page.screenshot({ path: path.join(output, 'create-device-320.png') })
  incoming.state = 'expired'
  await button('创建项目').click()
  await page.getByRole('button', { name: /在电脑上新建.*测试电脑/ }).waitFor()
  await page.getByRole('dialog', { name: '新建项目' }).waitFor({ state: 'hidden' })
  assert.equal(JSON.parse(submitted.find(item => item.operation === 'create_project').instruction).namespace, 'desktop_new')
  assert.equal(JSON.parse(submitted.find(item => item.operation === 'create_project').instruction).minecraftVersion, '26.3')
  assert.equal(pairingAttempts, 1)
  assert.equal(await page.getByText(/已有待确认或有效的配对/).count(), 0)
  assert.equal((await rpc('query', { operation: 'projects' })).projects.length, 1)
  await page.getByRole('heading', { name: '今天想做点什么？', exact: true }).waitFor()
  assert.equal(await page.locator('.chat-empty img[alt="ModMind"]').count(), 1)
  await page.getByLabel('AI 消息').fill('你好')
  await button('发送消息').click()
  await page.locator('.reply-markdown strong').filter({ hasText: /^你好，来自测试电脑$/ }).waitFor()
  const newMessage = submitted.find(item => item.operation === 'continue_conversation' && item.projectId === newProjectId)
  assert.equal(newMessage.instruction, '你好')
  assert.equal(newMessage.conversationId, newConversation.conversationId)
  await button('新建对话').click()
  await button('对话历史').click()
  await page.getByRole('dialog', { name: '对话历史' }).getByRole('button', { name: '新对话', exact: true }).click()
  const viewport = page.getByLabel('电脑对话内容')
  await viewport.locator(':scope > .assistant-message .reply-markdown strong').filter({ hasText: /^你好，来自测试电脑$/ }).waitFor()
  assert.equal(await viewport.getByText('你好，来自测试电脑', { exact: true }).count(), 1)
  assert.equal(await viewport.getByText('你好', { exact: true }).count(), 1)
  await page.getByRole('dialog', { name: '对话历史' }).waitFor({ state: 'hidden' })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.screenshot({ path: path.join(output, 'remote-project-320.png') })
  note('new project shows only online desktop names, opens its chat without creating a local project, and receives the first reply')
  await button('切换项目').click()
  await button('设置').click()
  await button('云空间').click()
  await page.getByRole('heading', { name: '云空间', exact: true }).waitFor()
  await page.getByText('16 MiB', { exact: true }).waitFor()
  await page.getByText('◈3.00', { exact: true }).waitFor()
  assert.equal(priceReads, 0)
  assert.equal(historyReads, 0)
  assert.equal(quoteRequests, 0)
  assert.equal(await page.getByRole('dialog', { name: '确认扣费' }).count(), 0)
  const usage = page.getByRole('progressbar', { name: '已用容量' })
  assert.equal(await usage.evaluate(element => element.value / element.max), 0.04)
  const wallet = page.getByRole('region', { name: '站内余额' })
  assert.ok((await wallet.boundingBox()).height < 85)
  await page.screenshot({ path: path.join(output, 'storage-overview-320.png'), animations: 'disabled' })
  await button('续期与扩容').click()
  const specs = page.getByRole('dialog', { name: '选择空间规格' })
  await specs.waitFor()
  assert.equal(quoteRequests, 0)
  const downloadSteps = specs.getByRole('spinbutton', { name: /^补充下载额度/ })
  await downloadSteps.fill('11')
  assert.equal(await downloadSteps.evaluate(input => input.validity.rangeOverflow), true)
  await downloadSteps.fill('10')
  assert.equal(await downloadSteps.evaluate(input => input.checkValidity()), true)
  assert.equal(await button('增加补充下载额度').isDisabled(), true)
  await downloadSteps.fill('0')
  assert.equal(await page.getByText(/^扣除 ◈/).count(), 0)
  await page.getByText('200 MiB / ◈100.00', { exact: true }).waitFor()
  assert.equal(priceReads, 1)
  await button('关闭选择空间规格').click()
  storageCents = 1000
  pricesUnavailable = true
  await button('续期与扩容').click()
  await button('重新读取单价').waitFor()
  assert.equal(priceReads, 2)
  assert.equal(await page.getByText('200 MiB / ◈100.00', { exact: true }).count(), 0)
  assert.equal(await button('确认规格').count(), 0)
  pricesUnavailable = false
  await button('重新读取单价').click()
  await page.getByText('200 MiB / ◈10.00', { exact: true }).waitFor()
  assert.equal(priceReads, 3)
  await button('增加扩容').click()
  assert.equal(await page.getByRole('spinbutton', { name: /^扩容/ }).inputValue(), '1')
  await button('减少扩容').click()
  assert.equal(await page.getByRole('spinbutton', { name: /^扩容/ }).inputValue(), '0')
  const backupOption = button('托管备份')
  await backupOption.click()
  assert.equal(await backupOption.getAttribute('aria-pressed'), 'true')
  assert.equal(await button('减少基础期').isDisabled(), true)
  const basePeriod = page.getByRole('spinbutton', { name: /^基础期/ })
  await basePeriod.fill('0')
  assert.equal(await basePeriod.getAttribute('min'), '1')
  assert.equal(await button('确认规格').isDisabled(), true)
  await basePeriod.fill('1')
  await button('私有空间').click()
  assert.equal(await basePeriod.getAttribute('min'), '0')
  await button('减少基础期').click()
  await button('增加扩容').click()
  await page.screenshot({ path: path.join(output, 'storage-spec-320.png'), animations: 'disabled' })
  await button('确认规格').click()
  const checkout = page.getByRole('dialog', { name: '确认扣费' })
  await checkout.waitFor()
  await specs.waitFor({ state: 'hidden' })
  await page.getByText('扣除 ◈10.00', { exact: true }).waitFor()
  await page.getByRole('region', { name: '当前报价' }).getByText('400 MiB', { exact: true }).waitFor()
  await page.getByRole('region', { name: '当前报价' }).getByText('2 GiB', { exact: true }).waitFor()
  await page.getByText('站内额度不足，充值后再确认。', { exact: true }).waitFor()
  assert.equal(await button('到官网确认').count(), 0)
  await checkout.getByRole('button', { name: '充值额度' }).click()
  balanceCents = '2000'
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await checkout.getByText('◈20.00', { exact: true }).waitFor()
  await page.screenshot({ path: path.join(output, 'storage-320.png'), animations: 'disabled' })
  await checkout.getByRole('button', { name: '到官网确认' }).click()
  assert.deepEqual(opened, ['https://ether-studio.top/auth/link?flow=fixture', 'https://ether-studio.top/redeem', 'https://ether-studio.top/auth/storage?orderId=fixture-order'])
  assert.equal(quoteRequests, 1)
  assert.equal(historyReads, 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  order.state = 'confirmed'
  const purchaseHistory = page.waitForFunction(() => document.querySelector('.cloud-history[open] .cloud-history-row'))
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await checkout.waitFor({ state: 'hidden' })
  await button('续期与扩容').waitFor()
  await page.getByText('购买记录', { exact: true }).click()
  await purchaseHistory
  await page.getByText('已支付', { exact: true }).waitFor()
  assert.equal(await button('到官网确认').count(), 0)
  order.state = 'quoted'
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  const settings = await rpc('settings', { operation: 'read' })
  await rpc('settings', { operation: 'save', patch: { theme: 'dark' }, revision: settings.revision })
  await page.reload()
  await button('切换项目').click()
  await button('设置').click()
  await button('云空间').click()
  await page.getByRole('progressbar', { name: '已用容量' }).waitFor()
  await button('续期与扩容').waitFor()
  assert.equal(await checkout.count(), 0)
  assert.equal(await page.getByText(/^扣除 ◈/).count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth))
  await page.screenshot({ path: path.join(output, 'storage-dark-320.png'), animations: 'disabled' })
  await page.getByText('购买记录', { exact: true }).click()
  await button('查看报价').click()
  await checkout.waitFor()
  assert.equal(await page.evaluate(() => window.__modmindBack?.()), true)
  await specs.waitFor()
  assert.equal(await specs.getByRole('spinbutton', { name: /^基础期/ }).inputValue(), '1')
  await button('关闭选择空间规格').click()
  await checkout.waitFor({ state: 'hidden' })
  assert.equal(quoteRequests, 1)
  note('cloud overview hides old quotes; specs and checkout are separate sheets with explicit history recovery and browser return refresh')
  await button('返回设置').click()
  await button('设备联动').click()
  const devicesDialog = page.getByRole('dialog', { name: '设备联动' })
  await devicesDialog.waitFor()
  assert.equal(await devicesDialog.getByRole('button', { name: '云空间', exact: true }).count(), 0)
  await button('工程交接包').click()
  await button('生成交接包').click()
  await button('工程备份').click()
  await button('生成恢复密钥').click()
  await page.getByLabel('版本名称').fill('测试备份')
  await button('保存加密版本').click()
  await button('已保存密钥').click()
  await button('恢复为本机副本').click()
  await button('导入并打开').waitFor()
  await button('关闭导入项目').click()
  await button('切换项目').click()
  await button('设置').click()
  await button('设备联动').click()
  await button('工程交接包').click()
  await button('生成交接包').click()
  await button('私有工程').click()
  await button('生成恢复密钥').click()
  await page.getByLabel('版本名称').fill('测试私有版本')
  await button('保存加密版本').click()
  await button('已保存密钥').click()
  await button('恢复为本机副本').click()
  await button('导入并打开').waitFor()
  await button('关闭导入项目').click()
  await button('切换项目').click()
  await button('整合包').click()
  await button('管理项目 ' + localName).click()
  await button('将该项目转到电脑').click()
  let transferSheet = page.getByRole('dialog', { name: '将该项目转到电脑' })
  await transferSheet.getByText('项目已传输').waitFor()
  await transferSheet.getByRole('button', { name: '完成' }).click()
  await button('切换项目').click()
  await button('将该项目转到手机 电脑工程').click()
  transferSheet = page.getByRole('dialog', { name: '将该项目转到手机' })
  await transferSheet.getByText('项目已传输').waitFor()
  assert.equal((await rpc('query', { operation: 'projects' })).projects.length, 2)
  await transferSheet.getByRole('button', { name: '完成' }).click()
  mode = 'cancel'
  await button('切换项目').click()
  await button('管理项目 ' + localName).first().click()
  await button('将该项目转到电脑').click()
  transferSheet = page.getByRole('dialog', { name: '将该项目转到电脑' })
  await transferSheet.getByText('正在等待电脑接收').waitFor()
  await transferSheet.screenshot({ path: path.join(output, 'transfer-active-320.png') })
  await transferSheet.getByRole('button', { name: '取消传输' }).click()
  await transferSheet.getByText('项目传输已取消').waitFor()
  await transferSheet.locator('.project-transfer[data-state="cancelled"] .project-transfer-marker').waitFor()
  await transferSheet.screenshot({ path: path.join(output, 'transfer-cancelled-320.png') })
  await transferSheet.getByRole('button', { name: '完成' }).click()
  note('one-click transfer in both directions and cancellation reuse a real ZIP at 320 px')
  desktop.online = false
  await page.reload()
  await button('切换项目').click().catch(async error => {
    throw new Error(JSON.stringify({ errors, dialogs: await page.getByRole('dialog').allTextContents(), body: (await page.locator('body').innerText()).slice(0, 300) }), { cause: error })
  })
  await button('新建项目').click()
  assert.equal(await page.getByLabel('创建位置').count(), 0)
  note('with no online computer the local project form has no device chooser')
  assert.deepEqual(errors, [])
  await fs.writeFile(path.join(output, 'checks.json'), JSON.stringify({ checks, errors, viewport: '320x716', scope: 'real UI, simulated Android link API', at: new Date().toISOString() }, null, 2))
} finally {
  await browser.close()
  backend.server.closeAllConnections()
  web.closeAllConnections()
  await Promise.all([new Promise(resolve => backend.server.close(resolve)), new Promise(resolve => web.close(resolve))])
}
