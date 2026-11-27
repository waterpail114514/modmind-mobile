// Run on the unlocked USB device with a matching debug APK and a live 19087 forward.
// Uses an isolated project and one uniquely named Downloads ZIP. No model requests.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import yazl from 'yazl'
import yauzl from 'yauzl'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const { phoneToken } = await import('./phone-rpc.mjs')
const { phonePage } = await import('./phone-page.mjs')
const adb = process.env.ADB || 'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const run = promisify(execFile)
const command = async (...args) => (await run(adb, ['-d', ...args], { timeout: 15000, maxBuffer: 2 * 1024 * 1024 })).stdout
const token = phoneToken()
const url = 'http://127.0.0.1:19087'
const headers = { 'x-modmind-token': token, 'content-type': 'application/json' }
const rpc = async (action, input) => {
  const response = await fetch(url + '/rpc', { method: 'POST', headers, body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(15000) })
  const value = await response.json()
  if (!response.ok) throw Error(value.error.message)
  return value
}
const waitHealth = async () => {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(url + '/health', { headers, signal: AbortSignal.timeout(1000) }).catch(() => null)
    if (response?.ok) return response.json()
    await delay(500)
  }
  throw Error('Debug runtime did not start')
}
const zip = new yazl.ZipFile()
const recipePath = 'data/mobile_backlog/recipe/demo.json'
zip.addBuffer(Buffer.from(JSON.stringify({ pack: { pack_format: 48, description: 'Isolated validation fixture' } })), 'pack.mcmeta')
zip.addBuffer(Buffer.from(JSON.stringify({ type: 'minecraft:crafting_shapeless', group: 'backlog_fixture', ingredients: [{ item: 'minecraft:dirt' }], result: { id: 'minecraft:stick', count: 1 } })), recipePath)
zip.end()
const chunks = []
for await (const chunk of zip.outputStream) chunks.push(chunk)

const time = Date.now()
const name = 'mm-pack-' + time.toString(36) + '.zip'
const phoneZip = '/sdcard/Download/' + name
const output = path.resolve(import.meta.dirname, '../test-results/backlog-phone', String(time))
await fs.mkdir(output, { recursive: true })
await fs.writeFile(path.join(output, name), Buffer.concat(chunks))
const health = await waitHealth()
const packageInfo = await command('shell', 'dumpsys', 'package', 'dev.modmind')
assert.match(packageInfo, /pkgFlags=\[[^\]]*DEBUGGABLE/)
const versionCode = Number(packageInfo.match(/versionCode=(\d+)/)?.[1])
const webview = (await command('shell', 'dumpsys', 'webviewupdate')).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1]
const apiLevel = Number((await command('shell', 'getprop', 'ro.build.version.sdk')).trim())
const apkPath = path.resolve(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk')
const apkSha256 = createHash('sha256').update(await fs.readFile(apkPath)).digest('hex')
const original = (await rpc('query', { operation: 'projects' })).projects.map(project => project.id)
const fixture = await rpc('create', { name: '手机待办验收', namespace: 'mobile_backlog_' + time, kind: 'modpack' })
const projectId = fixture.id
const checks = [], errors = []
const pass = message => { checks.push(message); console.log('PASS ' + message) }
let page, close, prior, failure, pushed = false, viewport, webviewBounds, exportedFile, exportedDataPack
const button = name => page.getByRole('button', { name, exact: true })
const tap = async locator => {
  await locator.scrollIntoViewIfNeeded()
  await locator.click({ trial: true })
  await page.waitForFunction(() => [...document.querySelectorAll('dialog[open] .sheet-surface')].every(element => {
    const transform = getComputedStyle(element).transform
    return transform === 'none' || Math.abs(new DOMMatrix(transform).m42) < 0.2
  }))
  const point = await locator.evaluate(element => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: innerWidth }
  })
  const scale = (webviewBounds[2] - webviewBounds[0]) / point.width
  await command('shell', 'input', 'tap', String(Math.round(webviewBounds[0] + point.x * scale)), String(Math.round(webviewBounds[1] + point.y * scale)))
}
const open = async name => {
  await tap(button('添加项目内容'))
  await tap(button(name))
}
const attach = async () => {
  await waitForFocus(/dev\.modmind\.mobile\.MainActivity/)
  const attached = await phonePage()
  page = attached.page
  close = attached.close
  page.on('pageerror', error => errors.push(error.message))
  await button('当前项目').waitFor({ timeout: 30000 })
  const node = (await readNodes()).find(value => value.includes('class="android.webkit.WebView"'))
  webviewBounds = bounds(node)
  assert.ok(webviewBounds, 'Could not locate the Android WebView')
}
const xmlFile = '/data/local/tmp/modmind-backlog-' + time + '.xml'
async function readNodes() {
  try { await command('shell', 'uiautomator', 'dump', xmlFile) }
  catch (error) {
    if (error.code !== 137 || !error.stdout?.includes('dumped to: ' + xmlFile)) throw error
  }
  const xml = await command('shell', 'cat', xmlFile)
  return xml.match(/<node\b[^>]*>/g) ?? []
}
async function pickerNode(labels) {
  return (await readNodes()).find(node => !node.includes('class="android.widget.EditText"') &&
    labels.some(label => node.includes('text="' + label + '"') || node.includes('content-desc="' + label + '"')))
}
const bounds = node => node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
async function tapNode(node) {
  const box = bounds(node)
  assert.ok(box, 'Native file picker element was not available')
  await command('shell', 'input', 'tap', String(Math.round((box[0] + box[2]) / 2)), String(Math.round((box[1] + box[3]) / 2)))
}
async function waitForFocus(pattern) {
  let focus = ''
  for (let attempt = 0; attempt < 20; attempt++) {
    focus = (await command('shell', 'dumpsys', 'window')).split(/\r?\n/).find(line => line.includes('mCurrentFocus=')) ?? ''
    if (pattern.test(focus)) return
    await delay(250)
  }
  throw Error('Unexpected activity focus. ' + focus.trim())
}
async function verifyDataPackPicker() {
  await command('push', path.join(output, name), phoneZip)
  pushed = true
  await open('数据包')
  const picker = button('导入数据包 ZIP')
  const enter = async () => {
    await tap(picker)
    await waitForFocus(/PickerActivity|documentsui/i)
  }
  await enter()
  await command('shell', 'input', 'keyevent', '4')
  await waitForFocus(/dev\.modmind\.mobile\.MainActivity/)
  await picker.click({ trial: true })
  assert.deepEqual((await rpc('project', { operation: 'data_packs', projectId })).packs, [])
  await enter()
  let zipNode = await pickerNode([name])
  if (!zipNode) {
    const navigation = await pickerNode(['Show roots', '显示根目录', '打开导航抽屉', '显示存储位置', '文件'])
    await tapNode(navigation)
    await tapNode(await pickerNode(['Downloads', 'Download', '下载']))
    zipNode = await pickerNode([name])
    if (!zipNode) {
      const search = (await readNodes()).find(node => node.includes('resource-id="com.coloros.filemanager:id/actionbar_search"'))
      if (search) {
        await tapNode(search)
        const field = (await readNodes()).find(node => node.includes('class="android.widget.EditText"'))
        if (field && !field.includes('focused="true"')) await tapNode(field)
        await command('shell', 'input', 'text', name)
        for (let attempt = 0; !zipNode && attempt < 3; attempt++) zipNode = await pickerNode([name])
      }
    }
  }
  await tapNode(zipNode)
  await waitForFocus(/dev\.modmind\.mobile\.MainActivity/)
  await page.getByText('已通过静态校验 · 1 个条目', { exact: true }).waitFor()
  await button('mobile_backlog:recipe/demo').click()
  await page.getByLabel('产物数量').fill('3')
  await button('保存').click()
  await page.getByText('已保存', { exact: true }).waitFor()
  const pack = (await rpc('project', { operation: 'data_packs', projectId })).packs[0]
  const edited = await rpc('project', { operation: 'data_pack_read', projectId, root: pack.root, path: recipePath })
  assert.equal(JSON.parse(edited.content).result.count, 3)
  assert.equal(JSON.parse(edited.content).group, 'backlog_fixture')
  pass('Android 系统选择器取消及导入 ZIP 后，可编辑配方并回读真实文件及原字段')

  await button('删除条目').click()
  await page.getByRole('alertdialog').getByRole('button', {name: '删除条目', exact: true}).click()
  await page.getByText('暂无数据条目', {exact: true}).waitFor()
  assert.deepEqual((await rpc('project', {operation: 'data_pack_entries', projectId, root: pack.root})).entries, [])
  await page.locator('summary').getByText('数据包历史', {exact: true}).click()
  const records = (await rpc('project', {operation: 'data_pack_history', projectId, root: pack.root})).entries
  assert.equal(records.length, 2)
  assert.ok(records.every(record => record.baseline === null && record.path === recipePath))
  await button('恢复此版本').first().waitFor()
  await page.screenshot({path: path.join(output, 'data-pack-history.png'), timeout: 10000})
  await button('恢复此版本').first().click()
  await button('恢复版本').click()
  await page.getByLabel('产物数量').waitFor()
  const restored = await rpc('project', {operation: 'data_pack_read', projectId, root: pack.root, path: recipePath})
  assert.equal(restored.content, edited.content)
  assert.equal(restored.baseline, edited.baseline)
  await button('返回条目').click()
  pass('手机删除数据包条目并从同一历史恢复，回读原文件哈希和内容')

  await button('生成 ZIP').click()
  const artifact = page.locator('[data-artifact-id]').filter({hasText: '数据包 ZIP'})
  await artifact.waitFor()
  const artifactId = await artifact.getAttribute('data-artifact-id')
  const response = await fetch(url + '/artifact/' + artifactId, {headers, signal: AbortSignal.timeout(10000)})
  assert.equal(response.status, 200)
  const archive = Buffer.from(await response.arrayBuffer())
  const archiveName = await artifact.locator('strong').innerText()
  assert.match(archiveName, /^[A-Za-z0-9_.-]{1,180}\.zip$/)
  const target = '/sdcard/Download/ModMind/' + archiveName
  assert.equal((await command('shell', 'test -e ' + target + ' && echo present || echo absent')).trim(), 'absent')
  await artifact.getByRole('button', {name: '导出', exact: true}).click()
  await artifact.getByRole('status').filter({hasText: '已导出到'}).waitFor()
  exportedDataPack = target
  const pulled = path.join(output, 'exported-data-pack.zip')
  await command('pull', exportedDataPack, pulled)
  const nativeArchive = await fs.readFile(pulled)
  assert.deepEqual(nativeArchive, archive)
  const files = await readZip(nativeArchive)
  assert.deepEqual([...files.keys()].sort(), ['pack.mcmeta', recipePath].sort())
  assert.equal(JSON.parse(files.get('pack.mcmeta')).pack.pack_format, 48)
  assert.equal(files.get(recipePath), edited.content)
  await fs.writeFile(path.join(output, 'data-pack-sha256.txt'), createHash('sha256').update(nativeArchive).digest('hex') + '\n')
  pass('Android 独立数据包原生导出与运行时 ZIP 一致，回读元数据、配方及 SHA-256')

  await page.locator('summary').getByText('新建数据包', {exact: true}).click()
  await page.getByLabel('数据包名称').fill('new_fixture')
  await button('创建数据包').click()
  await page.waitForFunction(() => document.querySelector('.data-packs select')?.value === 'overrides/datapacks/new_fixture')
  const created = (await rpc('project', {operation: 'data_packs', projectId})).packs.find(value => value.name === 'new_fixture')
  assert.equal(created.root, 'overrides/datapacks/new_fixture')
  assert.equal(JSON.parse((await rpc('query', {operation: 'read', projectId, path: created.root + '/pack.mcmeta'})).content).pack.pack_format, 48)
  await assert.rejects(rpc('project', {operation: 'data_pack_create', projectId, name: 'new_fixture'}), /同名/)
  pass('手机新建数据包可回读真实根目录与目标格式，并拒绝同名创建')
  if (process.argv.includes('--pack-forms')) await verifyDataPackForms(created.root)
  await tap(button('关闭数据包'))
}
async function verifyDataPackForms(root) {
  const prefix = 'data/mobile_backlog/'
  const create = async (kind, name) => {
    const form = page.locator('details').filter({has: page.locator('summary').getByText('添加条目', {exact: true})})
    if (!await form.evaluate(element => element.open)) await form.locator('summary').click()
    await form.locator('select').selectOption(kind)
    await form.getByLabel('命名空间').fill('mobile_backlog')
    await form.getByLabel('条目标识').fill(name)
    await button('创建条目').click()
  }
  await create('item-tag', 'toolkit')
  const tags = page.getByLabel('标签条目（每行一条）')
  await tags.fill('invalid id')
  await button('保存').click()
  await page.getByRole('alert').filter({hasText: '/values/0'}).first().waitFor()
  assert.equal(await tags.inputValue(), 'invalid id')
  await tags.fill('minecraft:stick\nfixture_mod:tool')
  await page.getByLabel('覆盖同名标签').check()
  await button('保存').click()
  await page.getByText('已保存', {exact: true}).waitFor()
  const tag = await rpc('project', {operation: 'data_pack_read', projectId, root, path: prefix + 'tags/item/toolkit.json'})
  assert.deepEqual(JSON.parse(tag.content), {replace: true, values: ['minecraft:stick', 'fixture_mod:tool']})
  assert.match(tag.validation.warnings.join('\n'), /fixture_mod:tool/)
  await button('返回条目').click()
  pass('物品标签按目标版本目录写入、拒绝非法引用并保留草稿，未知模组引用明确显示')

  await create('loot-block', 'test_loot')
  await page.getByLabel('掉落物 ID').fill('minecraft:dirt')
  await page.getByLabel('抽取次数').fill('2')
  await button('保存').click()
  await page.getByText('已保存', {exact: true}).waitFor()
  const lootPath = prefix + 'loot_table/blocks/test_loot.json'
  const loot = await rpc('project', {operation: 'data_pack_read', projectId, root, path: lootPath})
  const value = JSON.parse(loot.content)
  assert.equal(value.pools[0].entries[0].name, 'minecraft:dirt')
  assert.equal(value.pools[0].rolls, 2)
  assert.deepEqual(value.pools[0].conditions, [{condition: 'minecraft:survives_explosion'}])
  await button('返回条目').click()
  const invalidPath = root + '/' + prefix + 'recipes/legacy.json'
  const saved = await rpc('write', {
    operation: 'save', projectId, path: invalidPath, revision: null,
    content: JSON.stringify({type: 'minecraft:crafting_shapeless', ingredients: [{item: 'minecraft:stick'}], result: {id: 'minecraft:dirt'}})
  })
  await button('校验').click()
  await page.getByText('发现错误 · 3 个条目', {exact: true}).waitFor()
  await page.getByText(new RegExp('recipes/legacy.json.*1.21.1.*recipe/')).waitFor()
  await rpc('project', {operation: 'remove_file', projectId, path: invalidPath, revision: saved.revision, confirmed: true})
  await button('校验').click()
  await page.getByText('有待游戏验证的内容 · 2 个条目', {exact: true}).waitFor()
  await page.getByText(/tags\/item\/toolkit\.json.*fixture_mod:tool/).waitFor()
  await page.screenshot({path: path.join(output, 'data-pack-validation.png'), timeout: 10000})
  pass('简单掉落保留原条件，版本路径错误可定位，修复后明确区分静态规则和游戏待验证项')
}
const readZip = bytes => new Promise((resolve, reject) => {
  yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, archive) => {
    if (error) return reject(error)
    const files = new Map()
    archive.once('error', reject)
    archive.once('end', () => resolve(files))
    archive.on('entry', entry => {
      archive.openReadStream(entry, (reason, stream) => {
        if (reason) { archive.close(); return reject(reason) }
        const parts = []
        stream.on('data', part => parts.push(part))
        stream.once('error', reject)
        stream.once('end', () => {
          files.set(entry.fileName, Buffer.concat(parts).toString())
          archive.readEntry()
        })
      })
    })
    archive.readEntry()
  })
})
try {
  await attach()
  prior = await page.evaluate(() => ({
    project: localStorage.getItem('modmind.mobile.project'), surface: localStorage.getItem('modmind.mobile.surface'),
    recent: localStorage.getItem('modmind.mobile.recent-projects')
  }))
  await page.evaluate(id => {
    localStorage.setItem('modmind.mobile.project', id)
    localStorage.setItem('modmind.mobile.surface', 'workspace')
  }, projectId)
  await page.reload()
  viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))
  await open('原版物品')
  await page.context().setOffline(true)
  try {
    const search = page.getByLabel('搜索原版物品')
    await search.fill('minecraft:iron_sword')
    await page.getByText('剑 · 堆叠 1 · 耐久 250', { exact: true }).waitFor()
    await page.getByLabel('物品类型').selectOption('armor')
    await page.getByText('没有匹配的物品', {exact: true}).waitFor()
    await page.getByLabel('物品类型').selectOption('')
    await search.fill('minecraft:mace')
    await page.getByText('minecraft:mace', {exact: true}).waitFor()
    await page.getByLabel('原版目录版本').selectOption('1.20.1')
    await page.getByText('没有匹配的物品', {exact: true}).waitFor()
    assert.equal((await rpc('query', {operation: 'item_catalog', projectId, version: '1.14.4'})).supported, false)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width)
    await page.screenshot({ path: path.join(output, 'catalog.png'), timeout: 10000 })
  } finally { await page.context().setOffline(false) }
  await command('shell', 'input', 'keyevent', '4')
  await button('关闭原版物品').waitFor({ state: 'detached' })
  pass('WebView 离线时原版目录可按版本、ID 和类型查找，缺版本明确，并接受系统返回')

  if (!process.argv.includes('--without-picker')) await verifyDataPackPicker()
  else if (process.argv.includes('--pack-forms')) {
    const created=await rpc('project',{operation:'data_pack_create',projectId,name:'new_fixture'})
    await open('数据包')
    await verifyDataPackForms(created.root)
    await button('关闭数据包').click()
  }

  const searchPath = 'backlog-search.txt'
  const body = Array.from({ length: 70 }, (_, i) => i === 56 ? 'backlog-marker' : 'line ' + i).join('\n')
  const originalText = await rpc('write', { operation: 'save', projectId, path: searchPath, content: body, revision: null })
  await open('项目文件')
  await page.getByLabel('筛选已载入文件').fill('backlog-marker')
  await button('搜索项目内容').click()
  const found = page.getByRole('button', { name: /backlog-search\.txt:57/ })
  await found.waitFor()
  await rpc('write', { operation: 'save', projectId, path: searchPath, content: 'new first line\n' + body, revision: originalText.revision })
  await found.click()
  await page.locator('.cm-activeLine').getByText('backlog-marker', { exact: true }).waitFor()
  assert.equal(await page.locator('.cm-activeLineGutter').textContent(), '58')
  await page.locator('.cm-content').press('Control+Home')
  await page.keyboard.insertText('local draft\n')
  await tap(button('关闭项目文件'))
  await button('保留草稿并离开').click()
  await open('项目文件')
  await page.getByLabel('筛选已载入文件').fill('backlog-marker')
  await button('搜索项目内容').click()
  await page.getByRole('button', {name: /backlog-search\.txt:58/}).click()
  await page.locator('.cm-activeLine').getByText('backlog-marker', {exact: true}).waitFor()
  assert.equal(await page.locator('.cm-activeLineGutter').textContent(), '59')
  assert.equal((await rpc('query', {operation: 'read', projectId, path: searchPath})).content, 'new first line\n' + body)
  await tap(button('关闭项目文件'))
  await button('保留草稿并离开').click()
  pass('搜索后行号变化时跳到当前匹配，重新打开恢复草稿并按草稿定位')

  if (process.argv.includes('--rename-project')) {
    await tap(button('当前项目'))
    await tap(button('整合包'))
    await tap(button('管理项目 手机待办验收'))
    await button('重命名项目').click()
    await page.getByLabel('项目显示名').fill('手机验收已改名')
    await button('保存名称').click()
    await page.getByText('显示名已保存', { exact: true }).waitFor()
    const saved = await rpc('query', { operation: 'project', projectId })
    assert.equal(saved.name, '手机验收已改名')
    assert.equal(saved.namespace, fixture.namespace)
    await page.getByText(fixture.namespace, {exact: true}).waitFor()
    assert.equal((await rpc('query', { operation: 'read', projectId, path: searchPath })).content, 'new first line\n' + body)
    await tap(button('关闭项目管理'))
    pass('手机项目管理修改显示名后，命名空间和已有源码保持原值')
  }

  if (process.argv.includes('--project-records')) {
    const currentName = (await rpc('query', {operation:'project',projectId})).name
    const waitJob = async id => {
      for (let attempt=0;attempt<60;attempt++) {
        const job=await rpc('job',{operation:'status',jobId:id})
        if (job.status==='completed') return job.result
        assert.equal(job.status,'running',job.error)
        await delay(100)
      }
      throw Error('Snapshot job did not finish')
    }
    for (const label of ['批删保留','跨页甲','跨页乙']) {
      const job=await rpc('project',{operation:'snapshot',projectId,label})
      await waitJob(job.id)
    }
    await button('当前项目').click()
    await page.locator('.project-row').filter({hasText: currentName}).click()
    await button('当前项目').click()
    await button('最近').click()
    await button('管理项目 '+currentName).click()
    const search = page.getByLabel('搜索恢复点')
    await search.fill('批删保留')
    await page.getByRole('checkbox',{name:/选择恢复点 批删保留/}).check()
    await search.fill('')
    await button('下一页').click()
    await page.getByRole('checkbox',{name:/选择恢复点 批删保留/}).waitFor()
    await page.getByRole('checkbox',{name:/选择恢复点 批删保留/}).uncheck()
    await button('上一页').click()
    await page.getByRole('checkbox',{name:/选择恢复点 跨页甲/}).check()
    await page.getByRole('checkbox',{name:/选择恢复点 跨页乙/}).check()
    await button('移除所选 · 2').click()
    await page.getByRole('alertdialog').getByRole('button',{name:'移除所选恢复点',exact:true}).click()
    await page.getByText('已移除 2 个恢复点',{exact:true}).waitFor()
    const points=(await rpc('project',{operation:'snapshots',projectId})).points
    assert.deepEqual(points.map(value=>value.label),['批删保留'])
    assert.equal((await rpc('query',{operation:'read',projectId,path:searchPath})).content,'new first line\n'+body)
    await page.screenshot({path:path.join(output,'snapshot-batch.png'),timeout:10000})
    pass('OPPO 搜索、翻页并批量移除恢复点，回读保留项和原项目内容')
    await button('从最近移除').click()
    await page.getByText('已从最近移除',{exact:true}).waitFor()
    await button('关闭项目管理').click()
    await button('当前项目').click()
    assert.equal(await page.locator('.project-row').filter({hasText:currentName}).count(),0)
    await page.reload()
    await button('当前项目').click()
    await button('最近').click()
    assert.equal(await page.locator('.project-row').filter({hasText:currentName}).count(),0)
    await button('最近').click()
    await page.getByLabel('搜索项目').fill(currentName)
    await page.locator('.project-row').filter({hasText:currentName}).click()
    assert.equal((await rpc('query',{operation:'project',projectId})).id,projectId)
    pass('从最近移除跨重启保留，可从完整项目列表搜索并重新打开同一工程')
  }

  const thread = await rpc('ai', { operation: 'create', projectId, surface: 'workspace' })
  await tap(button('对话历史'))
  await tap(page.getByRole('button', { name: /^对话操作 / }))
  await tap(button('重命名'))
  await page.getByLabel('对话名称').fill('真机历史')
  await tap(button('保存名称'))
  await tap(button('对话操作 真机历史'))
  await tap(button('置顶'))
  await page.getByLabel('已置顶', { exact: true }).waitFor()
  await tap(button('对话操作 真机历史'))
  await tap(button('归档'))
  await page.getByText('还没有对话', { exact: true }).waitFor()
  await close()
  await command('shell', 'am', 'force-stop', 'dev.modmind')
  await command('shell', 'am', 'start', '-n', 'dev.modmind/dev.modmind.mobile.MainActivity')
  await waitHealth()
  await attach()
  await tap(button('对话历史'))
  await tap(button('已归档'))
  await page.getByLabel('搜索对话').fill('真机历')
  await page.getByLabel('已置顶', {exact: true}).waitFor()
  await tap(button('对话操作 真机历史'))
  await tap(button('恢复对话'))
  await tap(button('最近'))
  await button('对话操作 真机历史').waitFor()
  await page.getByLabel('已置顶', {exact: true}).waitFor()
  const archivedRestored = (await rpc('ai', {operation: 'list', projectId, surface: 'workspace'})).conversations.find(value => value.id === thread.id)
  assert.equal(archivedRestored.title, '真机历史')
  assert.equal(archivedRestored.pinned, true)
  assert.equal(Boolean(archivedRestored.archived), false)
  await tap(button('关闭对话'))
  pass('真机进程重启后仍可按改名找到归档会话并恢复')
  if (process.argv.includes('--conversation-edges')) {
    const other = await rpc('ai', {operation: 'create', projectId, surface: 'workspace'})
    await assert.rejects(rpc('ai', {operation: 'rename', projectId, conversationId: other.id, title: '   '}), /对话名称/)
    await assert.rejects(rpc('ai', {operation: 'rename', projectId, conversationId: other.id, title: ' 真机历史 '}), /同名/)
    assert.equal((await rpc('ai', {operation: 'list', projectId, surface: 'workspace'})).conversations.filter(value => value.title === '真机历史').length, 1)
    pass('空白名称与同工作台重复名称被拒绝，旧对话标题保留')
  }

  const diagnostic = await rpc('settings', { operation: 'diagnostics', hours: 1 })
  const response = await fetch(url + '/artifact/' + diagnostic.id, { headers, signal: AbortSignal.timeout(10000) })
  const zipBytes = Buffer.from(await response.arrayBuffer())
  assert.equal(createHash('sha256').update(zipBytes).digest('hex'), diagnostic.sha256)
  const diagnosticFiles = await readZip(zipBytes)
  assert.deepEqual([...diagnosticFiles.keys()], ['diagnostics.json'])
  const report = JSON.parse(diagnosticFiles.get('diagnostics.json'))
  assert.equal(report.appExitHistory.apiLevel, apiLevel)
  assert.equal(report.appExitHistory.available, apiLevel >= 30)
  assert.ok(report.appExitHistory.records.length > 0)
  assert.ok(!JSON.stringify(report).includes(token))
  await fs.writeFile(path.join(output, 'diagnostic.zip'), zipBytes)
  pass('真机诊断 ZIP 哈希匹配，回读到系统进程退出证据')
  assert.match(diagnostic.name, /^[A-Za-z0-9_.-]{1,180}\.zip$/)
  const expectedFile = '/sdcard/Download/ModMind/' + diagnostic.name
  assert.equal((await command('shell', 'test -e ' + expectedFile + ' && echo present || echo absent')).trim(), 'absent')
  const exported = await page.evaluate(artifactId => new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID()
    const originalReply = window.__modmindReply
    const timer = setTimeout(() => {
      window.__modmindReply = originalReply
      reject(Error('Native diagnostic export timed out'))
    }, 15000)
    window.__modmindReply = (id, packet) => {
      if (id !== requestId) return originalReply(id, packet)
      clearTimeout(timer)
      window.__modmindReply = originalReply
      if (packet.ok) resolve(packet.value)
      else reject(Error(packet.error.message))
    }
    window.ModMindNative.invoke(requestId, 'export', JSON.stringify({ artifactId }))
  }), diagnostic.id)
  assert.equal(exported.name, diagnostic.name)
  exportedFile = expectedFile
  await command('pull', exportedFile, path.join(output, 'exported-diagnostic.zip'))
  assert.deepEqual(await fs.readFile(path.join(output, 'exported-diagnostic.zip')), zipBytes)
  pass('Android 下载目录导出的诊断 ZIP 与运行时产物逐字节相同')
  assert.deepEqual(errors, [])
} catch (error) {
  failure = String(error.message)
  throw error
} finally {
  if (pushed) await command('shell', 'rm', '-f', phoneZip).catch(() => {})
  if (exportedFile) await command('shell', 'rm', '-f', exportedFile).catch(() => {})
  if (exportedDataPack) await command('shell', 'rm', '-f', exportedDataPack).catch(() => {})
  await command('shell', 'rm', '-f', xmlFile).catch(() => {})
  if (page && prior) {
    await page.evaluate(({ prior, id }) => {
      for (const [key, value] of [['modmind.mobile.project', prior.project], ['modmind.mobile.surface', prior.surface], ['modmind.mobile.recent-projects', prior.recent]]) {
        if (value === null) localStorage.removeItem(key)
        else localStorage.setItem(key, value)
      }
      for (const key of ['modmind.mobile.active', 'modmind.mobile.messages', 'modmind.mobile.drafts']) {
        const entries = JSON.parse(localStorage.getItem(key) || '[]')
        localStorage.setItem(key, JSON.stringify(entries.filter(entry => entry.projectId !== id && !entry.key?.startsWith(id + ':'))))
      }
    }, { prior, id: projectId }).catch(() => {})
  }
  if (!failure) {
    await rpc('project', { operation: 'delete', projectId, confirmed: true })
    const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === projectId)
    if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
    assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(project => project.id), original)
  }
  await close?.().catch(() => {})
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({
    version: health.version, versionCode, apkSha256, apiLevel, webview, viewport, checks, errors, failure,
    at: new Date().toISOString(), pickerSkipped: process.argv.includes('--without-picker'),
    ...(failure ? { retainedFixture: projectId } : {})
  }, null, 2))
}
