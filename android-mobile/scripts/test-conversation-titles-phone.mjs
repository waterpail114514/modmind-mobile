import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, overBudget, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc } from './phone-rpc.mjs'

if (!process.argv.includes('--use-configured-model')) throw Error('Pass --use-configured-model to authorize one test message and the automatic title request on the configured model')
process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT ||= '19087'
const stamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/conversation-titles-phone', String(stamp))
await fs.mkdir(output, { recursive: true })
const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256 = (await command(['shell', 'sha256sum', installed], 20000)).split(/\s+/)[0]
const start = await sample('conversation-title-start')
assert.ok(!overBudget(start) && start.temperatures.filter(item => item.type === 3).every(item => item.celsius < 39), 'Wait for the device to cool before the title test')
const previousForwards = await command(['forward', '--list'])
const { page, close } = await phonePage()
await page.emulateMedia({ reducedMotion: 'reduce' })
const keys = ['modmind.mobile.project', 'modmind.mobile.surface', 'modmind.mobile.active', 'modmind.mobile.messages', 'modmind.mobile.recent-projects']
const prior = await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), keys)
const initial = (await rpc('query', { operation: 'projects' })).projects.map(item => item.id)
const errors = [], checks = []
page.on('pageerror', error => errors.push(error.message))
let fixture, conversation, failure
const surface = process.argv.includes('--workspace') ? 'workspace' : 'inspiration'
const list = () => rpc('ai', { operation: 'list', projectId: fixture.id, surface })
const current = () => rpc('ai', { operation: 'read', projectId: fixture.id, conversationId: conversation.id, tail: true })

try {
  assert.equal((await rpc('account', { operation: 'status', scope: surface })).connected, true, 'Connect a test model before running this script')
  fixture = await rpc('create', { name: '会话标题真机验收', namespace: 'conversation_title_' + stamp, kind: 'mod' })
  await page.evaluate(({ id, surface }) => {
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', surface)
  }, { id: fixture.id, surface })
  await page.reload({ waitUntil: 'domcontentloaded' })
  const prompt = '为 Minecraft 村庄构思三种路灯，只回复一句话。'
  await page.getByRole('textbox', { name: 'AI 消息', exact: true }).fill(prompt)
  await page.getByRole('button', { name: '发送消息', exact: true }).click()
  const deadline = Date.now() + 150_000
  let nextSample = Date.now() + 5000
  while (Date.now() < deadline) {
    conversation = (await list()).conversations[0]
    if (conversation?.titleSource === 'ai' && !conversation.titlePending) break
    if (conversation && Date.now() > nextSample) {
      const state = await current()
      if (state.events?.some(event => event.payload?.terminal && event.payload.kind === 'error')) throw Error('Configured model failed before the title request')
      assert.ok(!overBudget(await sample('conversation-title-running')), 'Device exceeded the test budget')
      nextSample = Date.now() + 5000
    }
    await delay(1000)
  }
  assert.equal(conversation?.titleSource, 'ai', 'The actual model should create a durable title')
  await page.getByRole('button', { name: '对话历史', exact: true }).click()
  await page.getByRole('button', { name: '对话操作 ' + conversation.title, exact: true }).click()
  await page.getByRole('button', { name: '重新生成标题', exact: true }).click()
  await page.getByText('可能消耗模型额度', { exact: false }).waitFor()
  await page.screenshot({ path: path.join(output, 'regenerate-confirm.png') })
  await page.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal((await current()).title, conversation.title)
  checks.push('真机首轮模型调用后产生持久标题，历史菜单的重新生成须确认额度')
  const manual = '我选的村庄路灯标题'
  await page.getByRole('button', { name: '重命名', exact: true }).click()
  await page.getByRole('textbox', { name: '对话名称', exact: true }).fill(manual)
  await page.getByRole('button', { name: '保存名称', exact: true }).click()
  await page.getByRole('button', { name: '对话操作 ' + manual, exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '重新生成标题', exact: true }).count(), 0)
  assert.equal((await current()).titleSource, 'manual')
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByRole('button', { name: '对话历史', exact: true }).click()
  await page.getByRole('button', { name: '对话操作 ' + manual, exact: true }).waitFor()
  assert.deepEqual(errors, [])
  checks.push('手改后历史菜单保留手工标题，重载真机页面后回读')
  console.log(checks.map(check => 'PASS ' + check).join('\n'))
} catch (error) {
  failure = error.message
  throw error
} finally {
  try {
    if (fixture) {
      conversation ??= (await list()).conversations[0]
      if (conversation) {
        for (const operation of ['cancel', 'title_cancel']) await rpc('ai', { operation, projectId: fixture.id, conversationId: conversation.id })
        for (let attempt = 0; attempt < 20 && (await current()).running; attempt++) await delay(500)
      }
      await rpc('project', { operation: 'delete', projectId: fixture.id, confirmed: true })
      const recycled = (await rpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === fixture.id)
      if (recycled) await rpc('recycle', { operation: 'purge', entryId: recycled.id, confirmed: true })
      assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(item => item.id), initial)
    }
  } finally {
    try {
      await page.evaluate(values => {
        for (const [key, value] of Object.entries(values)) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
      }, prior)
      await page.reload({ waitUntil: 'domcontentloaded' })
    } finally {
      await close()
      if (!previousForwards.includes(' tcp:19223 ')) await command(['forward', '--remove', 'tcp:19223'])
      await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ apkSha256, surface, checks, errors, failure }, null, 2))
      console.log(output)
    }
  }
}
