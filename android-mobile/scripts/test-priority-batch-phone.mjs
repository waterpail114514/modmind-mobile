// Uses one isolated modpack on the unlocked debug device with a live 19087 forward.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import sharp from 'sharp'
import { ZipFile } from 'yazl'
import { command, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const base = 'http://127.0.0.1:19087'
const token = phoneToken()
const stamp = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/priority-batch-phone', String(stamp))
const result = { checks: {}, pageErrors: [] }
const only = new Set(process.argv.find(arg => arg.startsWith('--only='))?.slice(7).split(',') ?? [])
await fs.mkdir(output, { recursive: true })
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

async function send(endpoint, options) {
  const response = await fetch(base + endpoint, {
    ...options, signal: AbortSignal.timeout(20_000),
    headers: { 'x-modmind-token': token, ...options?.headers }
  })
  if (!response.ok) {
    const { error } = await response.json()
    throw Error(error?.message || 'HTTP ' + response.status)
  }
  return response
}
const rpc = async (action, input) => (await send('/rpc', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ action, input })
})).json()
const projects = async () => (await rpc('query', { operation: 'projects' })).projects.map(project => project.id)
const initial = await projects()
const keys = ['project', 'surface', 'recent-projects', 'messages', 'active'].map(key => 'modmind.mobile.' + key)
let fixture, attachment, previous

async function check(id, exercise) {
  if (only.size && !only.has(id)) return
  try {
    result.checks[id] = { passed: true, evidence: await exercise() }
    console.log('PASS ' + id)
  } catch (error) {
    result.checks[id] = { passed: false, error: String(error.message) }
    console.error('FAIL ' + id + ' ' + error.message)
  }
}
async function complete(job) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const current = await rpc('job', { operation: 'status', jobId: job.id })
    if (current.status === 'completed') return current.result
    if (current.status !== 'running') throw Error(current.error || current.phase)
    await delay(250)
  }
  throw Error('File job timed out')
}
async function zip(entries) {
  const archive = new ZipFile()
  for (const [name, contents] of Object.entries(entries)) archive.addBuffer(Buffer.from(contents), name)
  archive.end()
  return Buffer.concat(await Array.fromAsync(archive.outputStream))
}

try {
  const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim()
  assert.match(installed, /^package:\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk$/)
  result.apkSha256 = (await command(['shell', 'sha256sum', installed.slice(8)], 20_000)).trim().split(/\s+/)[0]
  result.api = Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim())
  result.webview = (await command(['shell', 'dumpsys', 'webviewupdate'])).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1]
  fixture = await rpc('create', { name: '本轮手机回归', namespace: 'priority_fixture_' + stamp, kind: 'modpack' })
  const projectId = fixture.id
  const project = (operation, args = {}) => rpc('project', { projectId, operation, ...args })
  const query = (operation, args = {}) => rpc('query', { projectId, operation, ...args })
  const write = (path, content, revision = null) => rpc('write', { operation: 'save', projectId, path, content, revision })
  const artifact = async id => Buffer.from(await (await send('/artifact/' + id)).arrayBuffer())
  const upload = async (file, bytes) => {
    const options = { projectId, directory: path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file), name: path.posix.basename(file) }
    const { ticket } = await (await send('/project-asset?' + new URLSearchParams(options), { method: 'POST', body: bytes })).json()
    return (await send('/project-asset?' + new URLSearchParams({ ticket, bytes: String(bytes.length) }), { method: 'POST' })).json()
  }

  attachment = await phonePage()
  const { page } = attachment
  await page.emulateMedia({ reducedMotion: 'reduce' })
  page.on('pageerror', error => result.pageErrors.push(error.message))
  previous = await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), keys)
  await page.evaluate(id => {
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
  }, projectId)
  const button = name => page.getByRole('button', { name, exact: true })
  const openFiles = async () => {
    await page.reload()
    await button('添加项目内容').click()
    await button('项目文件').click()
  }
  const category = async name => {
    await openFiles()
    await page.getByLabel('文件列表操作', { exact: true }).click()
    await button('分类浏览').click()
    await page.getByLabel('内容分类', { exact: true }).selectOption(name)
  }
  const screenshot = async name => {
    await page.screenshot({ path: path.join(output, name + '.png') })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }

  await check('MIG-044.07', async () => {
    await page.reload()
    const message = page.getByRole('textbox', { name: 'AI 消息', exact: true })
    await message.click()
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'AI 消息')
    const keyboardShown = async () => /mInputShown=true/.test(await command(['shell', 'dumpsys', 'input_method']))
    for (let attempt = 0; attempt < 12 && !(await keyboardShown()); attempt++) await delay(250)
    assert.ok(await keyboardShown(), 'Android did not show the input method')
    const viewport = await page.evaluate(() => [innerWidth, innerHeight])
    await command(['shell', 'input', 'keyevent', '4'])
    for (let attempt = 0; attempt < 12 && await keyboardShown(); attempt++) await delay(250)
    assert.ok(!(await keyboardShown()), 'System Back did not dismiss the input method')
    await button('添加项目内容').click()
    await button('项目文件').click()
    await command(['shell', 'input', 'keyevent', '4'])
    await page.getByRole('dialog', { name: '项目文件' }).waitFor({ state: 'hidden' })
    const resources = await sample('priority-app-baseline')
    await screenshot('phone-baseline')
    return {
      viewport, api: result.api, webview: result.webview,
      abi: (await command(['shell', 'getprop', 'ro.product.cpu.abi'])).trim(),
      pssKiB: resources.totalPssKiB, memAvailableKiB: resources.memAvailableKiB, diskAvailableKiB: resources.availableDiskKiB
    }
  })

  let mappingReady = false
  await check('MIG-024.06', async () => {
    await openFiles()
    await page.getByLabel('文件列表操作', { exact: true }).click()
    await button('映射查询').click()
    const settled = page.locator('.mapping-panel[aria-busy="false"]')
    await page.getByLabel('类名', { exact: true }).fill('LivingEntity')
    await button('查找类').click()
    await settled.waitFor()
    if (await button('联网下载类索引').isVisible()) await button('联网下载类索引').click()
    const className = 'net.minecraft.world.entity.LivingEntity'
    await button(className).click({ timeout: 25_000 })
    await settled.waitFor()
    if (await button('联网下载此类映射').isVisible()) await button('联网下载此类映射').click()
    await button('查找成员').waitFor()
    await page.getByLabel('成员名或签名', { exact: true }).fill('getHealth')
    await page.getByRole('combobox', { name: /^成员类型/ }).selectOption('method')
    await button('查找成员').click({ timeout: 25_000 })
    await page.locator('.mapping-list').getByText('getHealth()', { exact: true }).first().waitFor()
    await screenshot('mapping-members')
    mappingReady = true
    const result = await query('mapping_members', { className: className.replaceAll('.', '/'), query: 'getHealth', kind: 'method' })
    assert.equal(result.status, 'ready')
    assert.equal(result.cached, true)
    return { source: result.source, version: result.version, matches: result.total }
  })
  await check('MIG-024.07', async () => {
    assert.ok(mappingReady, 'Run the mapping lookup before testing source links')
    const launched = []
    for (const name of ['查看 mappings.dev 来源', 'Fabric 文档 · 1.21.1']) {
      try {
        await button(name).click()
        let activity
        for (let attempt = 0; attempt < 16; attempt++) {
          activity = (await command(['shell', 'dumpsys', 'activity', 'activities'])).match(/topResumedActivity=ActivityRecord\{[^\n]*?\su\d+\s+([^\s}]+)/)?.[1]
          if (activity && !activity.startsWith('dev.modmind/')) break
          await delay(250)
        }
        assert.ok(activity && !activity.startsWith('dev.modmind/'), 'Android did not open the source link')
        launched.push({ name, activity })
      } finally {
        await command(['shell', 'am', 'start', '-n', 'dev.modmind/dev.modmind.mobile.MainActivity'])
      }
    }
    return launched
  })

  await check('MIG-022.06', async () => {
    const image = sharp({ create: { width: 1200, height: 448, channels: 3, background: '#105090' } })
    await upload('fixture.jpg', await image.clone().jpeg().toBuffer())
    await upload('fixture.webp', await image.clone().webp().toBuffer())
    await upload('broken.jpg', Buffer.from('invalid JPEG'))
    const large = sharp({ create: { width: 4097, height: 4097, channels: 3, background: '#253f48' } })
    await upload('large.webp', await large.webp().toBuffer())
    await openFiles()
    const row = file => page.getByRole('button', { name: new RegExp('^' + file + '\\b') })
    for (const file of ['broken.jpg', 'large.webp', 'fixture.jpg', 'fixture.webp']) {
      await row(file).click()
      if (file === 'broken.jpg') await page.getByText('无法读取这张图片', { exact: true }).waitFor()
      else if (file === 'large.webp') await page.getByText('图片像素超过预览范围', { exact: true }).waitFor()
      else {
        const image = page.getByRole('img', { name: file, exact: true })
        await image.waitFor()
        assert.deepEqual(await image.evaluate(img => [img.naturalWidth, img.naturalHeight]), [300, 112])
      }
      if (file === 'fixture.webp') await screenshot('webp')
      await button('返回文件列表').click()
    }
    return { source: [1200, 448], decoded: [300, 112], invalidAndOverPixelBudgetRejected: true }
  })

  await check('MIG-016.08', async () => {
    const pack = await project('data_pack_create', { name: 'priority-data' })
    const namespace = 'priority_data'
    const args = { root: pack.root, namespace, entry: 'checks/stone' }
    await assert.rejects(project('data_pack_entry', { ...args, kind: 'advancement', namespace: '..' }), /资源 ID|路径/)
    const advancement = await project('data_pack_entry', { ...args, kind: 'advancement' })
    const read = path => project('data_pack_read', { root: pack.root, path })
    assert.match(advancement.path, /\/advancement\/checks\/stone\.json$/)
    assert.deepEqual(JSON.parse(advancement.content).requirements, [['obtain']])
    await assert.rejects(project('data_pack_save', { root: pack.root, path: advancement.path, baseline: advancement.baseline, content: '{"criteria":{},"requirements":[["missing"]]}' }), /criteria|requirements/)
    assert.equal((await read(advancement.path)).baseline, advancement.baseline)
    const json = await project('data_pack_entry', { ...args, kind: 'json', entry: 'generic' })
    assert.deepEqual(JSON.parse((await read(json.path)).content), {})
    const resource = await project('resource_pack_create', { name: 'priority-language' })
    const file = { packId: resource.id, path: 'assets/' + namespace + '/lang/zh_cn.json' }
    const invalid = await project('resource_pack_save', { ...file, baseline: null, content: '{"item.priority_data.stone":5}' })
    const validate = () => project('resource_pack_validate', { packId: file.packId }).then(complete)
    assert.equal((await validate()).issues.find(issue => issue.path === file.path)?.severity, 'error')
    const old = await project('resource_pack_read', file)
    const content = JSON.stringify({ 'item.priority_data.stone': '石头' }) + '\n'
    await project('resource_pack_save', { ...file, baseline: old.baseline, content })
    assert.ok(invalid.historyId)
    assert.equal((await validate()).success, true)
    assert.equal((await project('resource_pack_read', file)).text, content)
    return { advancement: advancement.path, resource: file.path, generic: json.path, format: resource.packFormat }
  })

  await check('MIG-015.05', async () => {
    const config = 'overrides/config/priority-fixture.toml'
    const contents = 'keep = true\n'
    await write(config, contents)
    const before = await query('read', { path: config })
    await category('config')
    await page.getByText('版本迁移', { exact: true }).click()
    await page.getByLabel('迁移目标').selectOption('fabric/1.20.1')
    await button('预览影响').click()
    await page.getByText('世界降级有损，世界存档默认排除。', { exact: true }).waitFor()
    assert.equal((await query('read', { path: config })).revision, before.revision)
    const quilt = await project('modpack_migration_preview', { migrationTarget: 'quilt/1.20.1' })
    assert.equal(quilt.loaderChanged, true)
    await screenshot('migration')
    return { targets: ['fabric/1.20.1', 'quilt/1.20.1'], configUnchanged: true }
  })

  await check('MIG-018.04', async () => {
    const source = 'priority-shader.zip'
    const stage = 'shaders/basic.vsh'
    const bytes = await zip({ [stage]: '#version 150\nvoid main() { gl_Position = vec4(0.0); }\n' })
    await upload(source, bytes)
    await category('shaderpacks')
    await page.getByText('从项目文件导入', { exact: true }).click()
    await page.getByLabel('光影 ZIP 项目相对路径').fill(source)
    await button('添加到光影包').click()
    const section = page.getByLabel('光影 ZIP 检查')
    await section.getByText('项目文件 ' + source, { exact: true }).waitFor()
    await section.getByText('归档条目与 SHA-256', { exact: true }).click()
    await section.getByText(hash(bytes), { exact: true }).waitFor()
    await button('准备原 ZIP').click()
    const id = await page.locator('[data-artifact-id]').filter({ hasText: '光影包 ZIP' }).getAttribute('data-artifact-id')
    assert.deepEqual(await artifact(id), bytes)
    await screenshot('shader')
    return { source, stage, sha256: hash(bytes) }
  })

  await check('MIG-018.05', async () => {
    const image = color => sharp({ create: { width: 2, height: 2, channels: 4, background: color } }).png().toBuffer()
    const initial = await image('#102030'), next = await image('#506070')
    const file = 'overrides/config/fancymenu/priority.png', source = 'replacement.png'
    await project('mkdir', { path: 'overrides/config/fancymenu' })
    await upload(file, initial)
    await upload(source, next)
    await category('ui')
    await page.getByRole('button').filter({ hasText: file }).click()
    await page.getByText('替换或恢复图片', { exact: true }).click()
    await page.getByLabel('替换图片的项目相对路径').fill(source)
    await button('替换界面图片').click()
    await page.getByRole('alertdialog', { name: '替换界面图片？' }).getByRole('button', { name: '替换图片' }).click()
    await page.getByText('已替换图片', { exact: true }).waitFor()
    const updated = await project('ui_asset_inspect', { path: file })
    assert.equal(updated.sha256, hash(next))
    const backup = updated.versions.find(version => version.sha256 === hash(initial))
    await page.getByLabel('界面图片恢复点').selectOption(backup.id)
    await button('恢复所选图片').click()
    await page.getByRole('alertdialog', { name: '恢复界面图片？' }).getByRole('button', { name: '恢复图片' }).click()
    await page.getByText('已恢复图片', { exact: true }).waitFor()
    await button('准备原文件').click()
    const id = await page.locator('[data-artifact-id]').filter({ hasText: '界面资源' }).getAttribute('data-artifact-id')
    assert.deepEqual(await artifact(id), initial)
    await screenshot('ui-asset')
    return { replaced: hash(next), restored: hash(initial) }
  })

  await check('MIG-045.05', async () => {
    const namespace = 'priority_module', name = '待办样本模块'
    const source = await project('module_create', { namespace, name, side: 'server' })
    const original = await query('read', { path: source.path + '/build.gradle' })
    await page.reload()
    await button('添加项目内容').click()
    await button('导出整合包').click()
    await button('预览移除 ' + name).click()
    const preview = page.getByLabel('模块移除预览', { exact: true })
    await preview.getByText(/保留源码/).waitFor()
    await preview.getByRole('button', { name: '移除关联', exact: true }).click()
    const confirm = page.getByRole('alertdialog', { name: '移除模块关联？' })
    await confirm.getByRole('button', { name: '取消', exact: true }).click()
    assert.ok((await query('modules')).modules.some(item => item.namespace === namespace))
    await preview.getByRole('button', { name: '移除关联', exact: true }).click()
    await confirm.getByRole('button', { name: '确认移除', exact: true }).click()
    await page.getByText('已移除模块关联', { exact: true }).waitFor()
    assert.ok(!(await query('modules')).modules.some(item => item.namespace === namespace))
    await button('撤销上次移除 · ' + name).click()
    await page.getByLabel('模块恢复预览', { exact: true }).getByRole('button', { name: '恢复关联', exact: true }).click()
    await page.getByRole('alertdialog', { name: '恢复模块关联？' }).getByRole('button', { name: '确认恢复', exact: true }).click()
    await page.getByText('已恢复模块关联', { exact: true }).waitFor()
    assert.equal((await query('modules')).modules.find(item => item.namespace === namespace)?.side, 'server')
    assert.equal((await query('read', { path: original.path })).revision, original.revision)
    await screenshot('module-restore')
    return { source: original.path, revision: original.revision, side: 'server' }
  })

  await check('MIG-018.08', async () => {
    const file = 'server-overrides/config/modmind-probe.json'
    const server = '{"side":"server"}\n', update = '{"side":"update"}\n'
    const defaults = await project('server_pack_export_estimate')
    await write('overrides/config/modmind-probe.json', '{"side":"common"}\n')
    await write('client-overrides/config/modmind-probe.json', '{"side":"client"}\n')
    const saved = await write(file, server)
    const estimate = await project('server_pack_export_estimate')
    assert.ok(!estimate.unavailable)
    assert.equal(estimate.configBytes - defaults.configBytes, Buffer.byteLength(server))
    const changed = await write(file, update, saved.revision)
    assert.equal((await query('read', { path: file })).content, update)
    const next = await project('server_pack_export_estimate')
    assert.notEqual(next.revision, estimate.revision)
    assert.equal(next.configBytes, estimate.configBytes)
    const stale = await project('server_pack_export', { revision: estimate.revision })
    await assert.rejects(() => complete(stale), /服务端清单已变化/)
    await write(file, server, changed.revision)
    assert.equal((await project('server_pack_export_estimate')).revision, estimate.revision)
    return { source: file, configBytes: estimate.configBytes, revision: estimate.revision, staleRejected: true }
  })
} finally {
  try {
    if (previous && attachment) {
      await attachment.page.evaluate(values => {
        for (const [key, value] of Object.entries(values)) {
          if (value === null) localStorage.removeItem(key)
          else localStorage.setItem(key, value)
        }
      }, previous)
      await attachment.page.reload()
    }
    if (fixture) {
      await rpc('project', { operation: 'delete', projectId: fixture.id, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === fixture.id)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
      assert.deepEqual(await projects(), initial)
    }
  } finally {
    await attachment?.close()
    await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2))
    console.log(path.join(output, 'result.json'))
  }
}
assert.deepEqual(result.pageErrors, [])
assert.ok(Object.values(result.checks).every(check => check.passed), 'One or more acceptance checks failed')
