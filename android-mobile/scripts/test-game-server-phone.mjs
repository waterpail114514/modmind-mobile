// Uses the unlocked USB phone, installed dev.modmind debug APK, and 19087 forward.
import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { command, measure } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const timestamp = Date.now()
const folder = path.resolve(import.meta.dirname, '../test-results/game-server-phone', String(timestamp))
const name = `mmgs-${timestamp.toString(36)}.jar`
const download = '/sdcard/Download/' + name
const dump = '/data/local/tmp/modmind-game-server-' + timestamp + '.xml'
const source = process.env.MODMIND_TEST_SERVER_JAR || path.resolve(import.meta.dirname, '../test-results/b00/downloads/server-1.21.1.jar')
const nativePicker = !process.argv.includes('--upload-direct')
const resumed = process.argv.find(value => value.startsWith('--resume-project='))?.split('=')[1]
const interrupt = process.argv.includes('--interrupt')
const observe = process.argv.includes('--observe')
const control = process.argv.includes('--control')
const checks = []
let attached, prior, project, failure, started, restarted, testWorld, budget, interrupted, observation, controlProof, device
const pass = result => { checks.push(result); console.log('PASS ' + result) }
await fs.mkdir(folder, { recursive: true })

async function focus(pattern, attempts = 20) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const output = await command(['shell', 'dumpsys', 'window'])
    if (pattern.test(output.split(/\r?\n/).find(line => line.includes('mCurrentFocus=')) || '')) return
    await delay(250)
  }
  throw Error('Android 活动未切换到 ' + pattern)
}

async function nodes() {
  try { await command(['shell', 'uiautomator', 'dump', dump]) }
  catch (error) { if (error.code !== 137 || !error.stdout?.includes(dump)) throw error }
  return (await command(['shell', 'cat', dump])).match(/<node\b[^>]*>/g) || []
}

function label(entries, labels) {
  return entries.find(node => !node.includes('class="android.widget.EditText"') && labels.some(value => node.includes(`text="${value}"`) || node.includes(`content-desc="${value}"`)))
}

function fixtureFile(entries) {
  return label(entries, [name]) || entries.find(node => node.includes('file_list_item_title') && node.includes(name))
}

async function tapNode(node) {
  const box = node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
  assert.ok(box, 'Android 文件选择器未找到目标控件')
  await command(['shell', 'input', 'tap', String(Math.round((box[0] + box[2]) / 2)), String(Math.round((box[1] + box[3]) / 2))])
}

try {
  if (observe || control) {
    const apk = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
    assert.ok(apk)
    const apkSha256 = (await command(['shell', 'sha256sum', apk], 20000)).trim().split(/\s+/)[0]
    assert.match(apkSha256, /^[a-f0-9]{64}$/)
    device = { apkSha256, apiLevel: Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim()) }
  }
  const original = (await phoneRpc('query', { operation: 'projects' })).projects.map(project => project.id).filter(id => id !== resumed)
  if (resumed) {
    const fixture = await phoneRpc('query', { operation: 'project', projectId: resumed })
    assert.match(fixture.namespace, /^server_phone_\d+$/)
    project = fixture
  } else project = await phoneRpc('create', { name: '服务端真机验收', namespace: `server_phone_${timestamp}`, kind: 'modpack' })
  const scope = { projectId: project.id }
  const state = () => phoneRpc('query', { ...scope, operation: 'game_server' })
  const task = (operation, input) => phoneRpc('task', { ...scope, operation, ...input })
  const pack = resumed ? (await phoneRpc('project', { ...scope, operation: 'data_packs' })).packs.find(pack => pack.name === 'server-proof')
    : await phoneRpc('project', { ...scope, operation: 'data_pack_create', name: 'server-proof' })
  assert.ok(pack)
  if (!resumed) {
    const file = await phoneRpc('project', { ...scope, operation: 'data_pack_entry', root: pack.root, kind: 'function', namespace: project.namespace, entry: 'proof' })
    await phoneRpc('project', { ...scope, operation: 'data_pack_save', root: pack.root, path: file.path, baseline: file.baseline, content: 'say ModMindPhoneDataPack\n' })
  }

  attached = await phonePage()
  const { page } = attached
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  prior = await page.evaluate(id => {
    const previous = { project: localStorage.getItem('modmind.mobile.project'), surface: localStorage.getItem('modmind.mobile.surface') }
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
    return previous
  }, project.id)
  await page.reload()
  const button = name => page.getByRole('button', { name, exact: true })
  await button('添加项目内容').click()
  await button('本地服务端').click()
  const pick = button('导入原版核心')
  if (resumed) assert.equal((await state()).core.source, 'file')
  else if (nativePicker) {
    await command(['push', source, download], 60000)
    await command(['shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE', '-d', 'file://' + download])
    await pick.click()
    await focus(/PickerActivity|documentsui/i)
    const cancel = async () => {
      await command(['shell', 'input', 'keyevent', '4'])
      await focus(/dev\.modmind\.mobile\.MainActivity/, 5)
    }
    await cancel().catch(cancel)
    assert.equal((await state()).core, undefined)
    await pick.click()
    await focus(/PickerActivity|documentsui/i)
    let entries = await nodes()
    let selected = fixtureFile(entries)
    if (!selected) {
      const navigation = label(entries, ['Show roots', '显示根目录', '打开导航抽屉', '显示存储位置', '文件'])
      if (navigation) { await tapNode(navigation); entries = await nodes() }
      const downloads = label(entries, ['Downloads', 'Download', '下载'])
      if (downloads) { await tapNode(downloads); entries = await nodes() }
      selected = fixtureFile(entries)
      const search = entries.find(node => /actionbar_search|menu_search/.test(node))
      if (!selected && search) {
        await tapNode(search)
        const field = (await nodes()).find(node => node.includes('class="android.widget.EditText"'))
        if (field && !field.includes('focused="true"')) await tapNode(field)
        await command(['shell', 'input', 'text', name])
        for (let attempt = 0; attempt < 3 && !selected; attempt++) selected = fixtureFile(await nodes())
      }
    }
    await tapNode(selected)
    await focus(/dev\.modmind\.mobile\.MainActivity/)
  } else {
    const response = await fetch(`http://127.0.0.1:19087/server-core?projectId=${project.id}&name=${name}`, {
      method: 'POST', headers: { 'x-modmind-token': phoneToken() }, body: createReadStream(source), duplex: 'half', signal: AbortSignal.timeout(45000)
    })
    assert.equal(response.status, 200, JSON.stringify(await response.json()))
  }
  await button('启动本地服务端').waitFor({ timeout: 45000 })
  assert.equal((await state()).core.source, 'file')
  pass(resumed ? '回读已验证的原版核心' : nativePicker ? 'OPPO 系统选择器取消及导入原版核心' : 'OPPO 通过本机服务导入原版核心')
  await page.getByLabel('测试数据包').selectOption(pack.root)
  const runScenario = async (text, expected, failed = false) => {
    await page.getByLabel('服务端命令', { exact: true }).fill(text)
    await page.getByLabel('预期日志（可选）').fill(expected)
    await button('执行命令').click()
    await page.getByText(failed ? '本次服务端场景未通过' : '本次服务端场景通过', { exact: true }).waitFor({ timeout: 18000 })
    const result = (await state()).lastScenario
    assert.equal(result.passed, !failed)
    return result
  }
  const stop = async () => {
    const current = await state()
    if (current.sessionId && ['preparing', 'starting', 'running', 'stopping'].includes(current.stage)) await task('server_stop', { sessionId: current.sessionId })
  }
  budget = await measure('modmind-java-server-ui', async () => {
    await button('启动本地服务端').click()
    await page.getByText('服务端已就绪', { exact: true }).waitFor({ timeout: 125000 })
    started = await state()
    assert.equal(started.dataPack, pack.root)
    assert.match(started.address, /^127\.0\.0\.1:\d+$/)
    testWorld = await runScenario('function ' + project.namespace + ':proof', 'ModMindPhoneDataPack')
    assert.equal(testWorld.sessionId, started.sessionId)
    await runScenario('list', 'ModMindPhoneDataPack', true)
    if (control) {
      await page.getByText('会话控制', { exact: true }).click()
      await button('暂停世界').click()
      await page.getByText('世界已暂停', { exact: true }).waitFor({ timeout: 15000 })
      const paused = (await state()).control
      assert.equal(paused.sessionId, started.sessionId)
      assert.equal(paused.ticks, 'frozen')
      await button('关闭本地服务端').click()
      await button('添加项目内容').click()
      await button('本地服务端').click()
      await page.getByText('世界已暂停', { exact: true }).click()
      assert.deepEqual((await state()).control, paused)
      await button('接管并恢复世界').click()
      await page.getByText('你已接管命令', { exact: true }).waitFor({ timeout: 15000 })
      const human = (await state()).control
      assert.equal(human.sessionId, started.sessionId)
      assert.equal(human.ticks, 'running')
      assert.ok(human.evidence.seq > paused.evidence.seq)
      assert.ok(await page.locator('.game-server').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1))
      await page.screenshot({ path: path.join(folder, 'session-control.png'), timeout: 10000 })
      await button('交回工作台').click()
      await page.getByText('会话控制', { exact: true }).waitFor({ timeout: 15000 })
      const shared = (await state()).control
      assert.equal(shared.mode, 'shared')
      assert.equal(shared.sessionId, started.sessionId)
      device.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      controlProof = { paused, human, shared }
      pass('OPPO 暂停真实世界、重开连接同一实例、接管及交回命令')
    }
    if (observe) {
      const observationPanel = page.getByText('观察服务端世界', { exact: true })
      await observationPanel.click()
      await button('读取当前世界').click()
      await page.getByText('在线玩家 0/1', { exact: true }).waitFor({ timeout: 18000 })
      const before = (await state()).lastObservation
      assert.equal(before.sessionId, started.sessionId)
      assert.equal(before.world.dimension, 'minecraft:overworld')
      const spawned = await task('server_command', { sessionId: started.sessionId,
        command: 'summon minecraft:armor_stand ~ ~ ~ {Marker:1b,NoGravity:1b,Tags:["modmind_observe"]}',
        expect: ['Summoned new Armor Stand'], timeoutMs: 10000 })
      assert.ok(spawned.passed, JSON.stringify(spawned))
      await button('读取当前世界').click()
      await page.getByText('控制台执行点周围 64 格 · 已加载非玩家实体 ' + (before.entities.count + 1), { exact: true }).waitFor({ timeout: 18000 })
      const after = (await state()).lastObservation
      assert.equal(after.entities.count, before.entities.count + 1)
      assert.ok(after.firstSeq > spawned.lastSeq && after.firstSeq > before.lastSeq)
      assert.ok(Object.values(after.evidence).every(line => line.seq >= after.firstSeq && line.seq < after.lastSeq))
      await page.getByText('本次观察日志', { exact: true }).click()
      await page.getByText('#' + after.evidence.entities.seq + ' ', { exact: false }).waitFor()
      const fits = await page.locator('.game-server').evaluate(panel => panel.scrollWidth <= panel.clientWidth + 1)
      assert.ok(fits)
      await page.screenshot({ path: path.join(folder, 'observation.png'), timeout: 10000 })
      device.viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
      observation = { before, after }
      pass('OPPO 真实世界时间、在线玩家数量、实体变化及本次日志序号')
    }
    await page.screenshot({ path: path.join(folder, 'console.png'), timeout: 10000 })
    if (!control) {
      await button('重启').click()
      await page.getByRole('alertdialog').getByRole('button', { name: '重启', exact: true }).click()
      await page.getByText('服务端已就绪', { exact: true }).waitFor({ state: 'hidden' })
      await page.getByText('服务端已就绪', { exact: true }).waitFor({ timeout: 125000 })
      restarted = await state()
      assert.notEqual(restarted.sessionId, started.sessionId)
      assert.equal(restarted.lastScenario, undefined)
      if (observe) {
        assert.equal(restarted.lastObservation, undefined)
        await assert.rejects(phoneRpc('query', { ...scope, operation: 'server_observe', sessionId: started.sessionId }), /会话已变更/)
      }
      assert.equal(restarted.dataPack, pack.root)
      await assert.rejects(task('server_command', { sessionId: started.sessionId, command: 'say stale-session' }))
    }
    await button('停止').click()
    await page.getByText('服务端已停止', { exact: true }).waitFor({ timeout: 30000 })
    assert.equal((await state()).running, false)
    if (control) await assert.rejects(task('server_control', { sessionId: started.sessionId, mode: 'paused' }), /会话已变更/)
  }, { durationMs: 250000, intervalMs: 2500, stop })
  assert.ok(budget.samples >= 3 && budget.peakPssKiB > 0)
  assert.deepEqual(errors, [])
  pass('OPPO 原版 Java 1.21.1 实际启动、执行数据包函数、拒绝旧日志断言' + (control ? '、停止' : '、重启与停止'))

  if (interrupt) {
    const next = await task('server_start', { acceptEula: true })
    const deadline = Date.now() + 125000
    let current
    do { current = await state(); if (current.stage !== 'running') await delay(600) }
    while (['preparing', 'starting'].includes(current.stage) && Date.now() < deadline)
    assert.equal(current.stage, 'running', current.message)
    assert.equal(current.sessionId, next.sessionId)
    assert.equal((await phoneRpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'), false)
    await attached.close()
    attached = undefined
    await command(['shell', 'am', 'force-stop', 'dev.modmind'])
    await command(['shell', 'am', 'start', '-n', 'dev.modmind/dev.modmind.mobile.MainActivity'])
    for (let attempt = 0; attempt < 30; attempt++) {
      interrupted = await state().catch(() => undefined)
      if (interrupted) break
      await delay(600)
    }
    assert.equal(interrupted?.sessionId, next.sessionId)
    assert.equal(interrupted?.stage, 'interrupted')
    const processList = await command(['shell', 'ps', '-A', '-o', 'PID,ARGS'])
    assert.ok(!processList.includes('-Dmodmind.mobile.serverSession=' + next.sessionId))
    const files = await command(['shell', 'run-as', 'dev.modmind', 'ls', 'files/home/.modmind-mobile/game-server'])
    assert.ok(!files.includes('session-' + next.sessionId))
    attached = await phonePage()
    pass('OPPO 强制结束应用后，冷启动恢复中断标记并清理本轮进程和世界')
  }
  await phoneRpc('project', { ...scope, operation: 'delete', confirmed: true })
  const entry = (await phoneRpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === project.id)
  if (entry) await phoneRpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
  assert.deepEqual((await phoneRpc('query', { operation: 'projects' })).projects.map(project => project.id), original)
} catch (error) {
  failure = error.message
  if (project) {
    const state = await phoneRpc('query', { projectId: project.id, operation: 'game_server' }).catch(() => null)
    if (state?.sessionId) await phoneRpc('task', { projectId: project.id, operation: 'server_stop', sessionId: state.sessionId }).catch(() => {})
    if (state) await fs.writeFile(path.join(folder, 'failure-state.json'), JSON.stringify(state, null, 2))
  }
  throw error
} finally {
  if (attached && prior) await attached.page.evaluate(previous => {
    for (const [key, value] of [['modmind.mobile.project', previous.project], ['modmind.mobile.surface', previous.surface]]) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  }, prior).catch(() => {})
  await attached?.close().catch(() => {})
  await command(['shell', 'rm', '-f', download, dump]).catch(() => {})
  await fs.writeFile(path.join(folder, 'result.json'), JSON.stringify({
    at: new Date().toISOString(), passed: !failure, nativePicker: nativePicker && !resumed, resumed, checks, budget, testWorld, observation, control: controlProof, device, failure,
    ...(interrupted ? { interrupted: { sessionId: interrupted.sessionId, stage: interrupted.stage } } : {}),
    sessionIds: [started?.sessionId, restarted?.sessionId].filter(Boolean), ...(failure ? { retainedFixture: project?.id } : {})
  }, null, 2))
}
