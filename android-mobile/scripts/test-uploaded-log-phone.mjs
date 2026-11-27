// Exclusive unlocked debug window. Requires the existing 19087 forward and matching APK.
// Pass --jar for an ordinary JAR attachment, --compare for two local JAR versions,
// or --decompile for a real Java 21 class and a confirmed Vineflower download if needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import {createServer} from 'node:http'
import {connect} from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import yazl from 'yazl'
import { command } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const time = Date.now()
const flags = process.argv.slice(2)
const compare = flags.includes('--compare')
const decompile = flags.includes('--decompile')
const hostProxy = decompile && flags.includes('--host-proxy')
const jar = compare || decompile || flags.includes('--jar')
const type = jar ? 'jar' : 'log'
const name = `mm-upload-${time.toString(36)}.${type}`
const phoneFile = '/sdcard/Download/' + name
const xmlFile = '/data/local/tmp/mm-upload-' + time + '.xml'
const screenshot = '/data/local/tmp/mm-upload-' + time + '.png'
const output = path.resolve(import.meta.dirname, '../test-results/' + (decompile ? 'jar-sources-phone' : compare ? 'jar-comparison-phone' : 'uploaded-' + type + '-phone'), String(time))
const apk = path.resolve(flags.find(value => !value.startsWith('--')) ?? path.join(import.meta.dirname, '../android/app/build/outputs/apk/debug/app-debug.apk'))
const logRows = ['[INFO] 正在加载隔离日志 🌱', '[WARN] token=native-fixture-secret', ...Array.from({ length: 4300 }, () => '[INFO] ' + 'startup details '.repeat(6)), '[ERROR] Missing mapping ExampleClass']
const manifest = 'Manifest-Version: 1.0\r\nImplementation-Title: ModMind JAR phone fixture\r\nImplementation-Version: 1.0.0\r\n\r\n'
const jarEntry = 'fixture/Needle.class'
await fs.mkdir(output, { recursive: true })
let classBytes
if (decompile) {
  const java = path.join(output, 'Needle.java')
  await fs.writeFile(java, 'package fixture; public class Needle { public String marker() { return "androidResearchMarker"; } }\n')
  execFileSync('javac', ['--release', '21', '-d', output, java], { cwd: output })
  classBytes = await fs.readFile(path.join(output, jarEntry))
}
const jarBytes = async (updated = false) => {
  const archive = new yazl.ZipFile()
  archive.addBuffer(Buffer.from(updated ? manifest.replace('1.0.0', '2.0.0') : manifest), 'META-INF/MANIFEST.MF')
  for (let index = 0; index < 45; index++) archive.addBuffer(Buffer.from(updated ? 'FIXTURE' : 'fixture'), 'entries/item-' + index.toString().padStart(2, '0') + '.txt')
  if (updated) archive.addBuffer(Buffer.from('new entry'), 'readme.txt')
  else archive.addBuffer(classBytes ?? Buffer.from('metadata-only fixture'), jarEntry)
  archive.end()
  const chunks = []
  for await (const chunk of archive.outputStream) chunks.push(chunk)
  return Buffer.concat(chunks)
}
const bytes = jar ? await jarBytes() : Buffer.from(logRows.join('\r\n'))
const checks = [], pageErrors = []
const pass = value => { checks.push(value); console.log('PASS ' + value) }
await fs.writeFile(path.join(output, name), bytes)

const app = /dev\.modmind\.mobile\.MainActivity/
const picker = /PickerActivity|documentsui/i
const focus = async () => (await command(['shell', 'dumpsys', 'window'])).split(/\r?\n/).find(line => line.includes('mCurrentFocus=')) ?? ''
const waitFocus = async pattern => {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (pattern.test(await focus())) return
    await delay(250)
  }
  throw Error('Expected native activity did not open')
}
const nodes = async () => {
  try { await command(['shell', 'uiautomator', 'dump', xmlFile], 15000) }
  catch (error) { if (error.code !== 137 || !error.stdout?.includes('dumped to: ' + xmlFile)) throw error }
  return (await command(['shell', 'cat', xmlFile])).match(/<node\b[^>]*>/g) ?? []
}
const bounds = node => node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
const nativeTap = (x, y) => command(['shell', 'input', 'tap', String(Math.round(x)), String(Math.round(y))])
const tapNode = async node => {
  const box = bounds(node)
  assert.ok(box, 'Native picker element unavailable')
  await nativeTap((box[0] + box[2]) / 2, (box[1] + box[3]) / 2)
}
const find = async (...labels) => (await nodes()).find(node => !node.includes('class="android.widget.EditText"')
  && labels.some(label => node.includes(`text="${label}"`) || node.includes(`content-desc="${label}"`)))

let attached, original, prior, fixture, failure, metadata, viewport, pushed = false, hadCdpForward = false
let proxy, proxyPort, previousProxy
const tunnels = new Set()
const relay = {connections:0,responseBytes:0}
async function startMavenRelay() {
  const settings = await rpc('settings', {operation:'read'})
  previousProxy = settings.networkProxyUrl
  proxy = createServer((_request,response)=>{response.writeHead(405);response.end()})
  proxy.on('connect',(request,downstream,head)=>{
    const maven = 'repo.maven.apache.org'
    if (request.url !== maven+':443') { downstream.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const upstream = connect(443,maven)
    for (const socket of [upstream,downstream]) {
      tunnels.add(socket)
      socket.once('close',()=>tunnels.delete(socket))
    }
    downstream.on('error',()=>upstream.destroy())
    downstream.on('close',()=>upstream.destroy())
    upstream.on('error',()=>downstream.destroy())
    upstream.on('data',chunk=>{relay.responseBytes+=chunk.length})
    upstream.once('connect',()=>{
      relay.connections++
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      downstream.pipe(upstream).pipe(downstream)
    })
  })
  await new Promise((resolve,reject)=>{proxy.once('error',reject);proxy.listen(0,'127.0.0.1',resolve)})
  const port = proxy.address().port
  await command(['reverse','--no-rebind','tcp:'+port,'tcp:'+port])
  proxyPort = port
  await rpc('settings',{operation:'save',revision:settings.revision,patch:{networkProxyUrl:'http://127.0.0.1:'+port}})
}
async function closeMavenRelay() {
  try {
    if (proxyPort) {
      try {
        const settings = await rpc('settings',{operation:'read'})
        if (settings.networkProxyUrl === 'http://127.0.0.1:'+proxyPort)
          await rpc('settings',{operation:'save',revision:settings.revision,patch:{networkProxyUrl:previousProxy}})
      } finally { await command(['reverse','--remove','tcp:'+proxyPort]) }
    }
  } finally {
    for (const socket of tunnels) socket.destroy()
    if (proxy?.listening) await new Promise(resolve=>proxy.close(resolve))
  }
}
try {
  const packageInfo = await command(['shell', 'dumpsys', 'package', 'dev.modmind'])
  assert.match(packageInfo, /pkgFlags=\[[^\]]*DEBUGGABLE/)
  const apkSha256 = createHash('sha256').update(await fs.readFile(apk)).digest('hex')
  const installed = (await command(['shell', 'pm', 'path', 'dev.modmind'])).match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)\r?$/m)?.[1]
  assert.ok(installed)
  assert.equal((await command(['shell', 'sha256sum', installed])).split(/\s+/)[0], apkSha256)
  metadata = { apkSha256, version: packageInfo.match(/versionName=([^\r\n]+)/)?.[1], versionCode: Number(packageInfo.match(/versionCode=(\d+)/)?.[1]),
    apiLevel: Number((await command(['shell', 'getprop', 'ro.build.version.sdk'])).trim()),
    webview: (await command(['shell', 'dumpsys', 'webviewupdate'])).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1] }
  original = (await rpc('query', { operation: 'projects' })).projects.map(project => project.id)
  for (const projectId of original) assert.ok(!(await rpc('query', { operation: 'tasks', projectId })).tasks.some(task => task.status === 'running'))
  assert.ok(!(await rpc('job', { operation: 'list' })).jobs.some(job => job.status === 'running'))
  if (hostProxy) await startMavenRelay()
  await waitFocus(app)
  hadCdpForward = /\btcp:19223\b/.test(await command(['forward', '--list']))
  attached = await phonePage()
  const { page } = attached
  const button = label => page.getByRole('button', { name: label, exact: true })
  assert.equal(await button('停止 AI').count(), 0)
  page.on('pageerror', error => pageErrors.push(error.message))
  prior = await page.evaluate(() => Object.fromEntries(['modmind.mobile.project', 'modmind.mobile.surface', 'modmind.mobile.recent-projects'].map(key => [key, localStorage.getItem(key)])))
  fixture = await rpc('create', { kind: 'mod', namespace: 'uploaded_' + type + '_' + time, name: jar ? 'JAR 附件真机验证' : '上传日志真机验证' })
  await page.evaluate(id => { localStorage.setItem('modmind.mobile.project', id); localStorage.setItem('modmind.mobile.surface', 'workspace') }, fixture.id)
  await page.reload()
  await button('当前项目').waitFor({ timeout: 30000 })
  viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio }))
  await button('添加项目内容').click()
  await button('项目文件').click()
  const fileMenu = page.getByLabel('文件列表操作')
  const enterPicker = async () => {
    await fileMenu.click()
    const trigger = button('导入文件')
    await trigger.click({ trial: true })
    const box = bounds((await nodes()).find(node => node.includes('class="android.webkit.WebView"')))
    assert.ok(box)
    const point = await trigger.evaluate(element => { const rect = element.getBoundingClientRect(); return [rect.x + rect.width / 2, rect.y + rect.height / 2, innerWidth] })
    const scale = (box[2] - box[0]) / point[2]
    await nativeTap(box[0] + point[0] * scale, box[1] + point[1] * scale)
    await waitFocus(picker)
  }
  await command(['push', path.join(output, name), phoneFile], 15000)
  pushed = true
  await enterPicker()
  await command(['shell', 'input', 'keyevent', '4'])
  await waitFocus(app)
  assert.ok(!(await rpc('query', { operation: 'files', projectId: fixture.id })).entries.some(value => value.name === name))
  await enterPicker()
  let selected = await find(name)
  if (!selected) {
    const drawer = await find('Show roots', '显示根目录', '打开导航抽屉', '显示存储位置', '文件')
    if (drawer) {
      await tapNode(drawer)
      await tapNode(await find('Downloads', 'Download', '下载'))
      selected = await find(name)
    }
  }
  if (!selected) {
    const search = (await nodes()).find(node => /actionbar_search|action_menu_search|搜索|Search/.test(node))
    if (search) {
      await tapNode(search)
      const field = (await nodes()).find(node => node.includes('class="android.widget.EditText"'))
      if (field && !field.includes('focused="true"')) await tapNode(field)
      await command(['shell', 'input', 'text', name])
      for (let attempt = 0; !selected && attempt < 3; attempt++) selected = await find(name)
    }
  }
  await tapNode(selected)
  await waitFocus(app)
  const file = page.getByRole('button', { name: new RegExp(name.replace('.', '\\.')) })
  await file.click()
  const region = page.getByRole('region', { name: jar ? 'JAR 预览' : '上传日志' })
  if (jar) {
    await region.getByText('47 个条目 · 1 个类文件 · 0 个内嵌 JAR', { exact: true }).waitFor()
    const initial = await rpc('query', { operation: 'uploaded_jar', projectId: fixture.id, path: name })
    assert.equal(initial.source.bytes, bytes.length)
    assert.equal(initial.source.sha256, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(initial.entries.length, 40)
    await button('下一页').click()
    await region.getByText(jarEntry, { exact: false }).waitFor()
    await page.getByLabel('搜索 JAR 条目').fill('NEEDLE')
    await button('查找 JAR 条目').click()
    await region.getByText(jarEntry, { exact: true }).waitFor()
    await page.getByLabel('搜索 JAR 条目').blur()
    await page.getByLabel('声明文件').selectOption('META-INF/MANIFEST.MF')
    await region.getByText(/Implementation-Title: ModMind JAR phone fixture/).waitFor()
    const descriptor = await rpc('query', { operation: 'uploaded_jar', projectId: fixture.id, path: name, entry: 'META-INF/MANIFEST.MF', revision: initial.source.revision })
    assert.equal(descriptor.descriptor.text, manifest)
    if (decompile) {
      const query = input => rpc('query', { operation: 'jar_sources', projectId: fixture.id, path: name, revision: initial.source.revision, ...input })
      const before = await query()
      assert.equal(before.cache, undefined)
      await button('查看源码').click()
      const research = page.getByRole('region', { name: 'JAR 源码研究' })
      await button(before.toolPrepared ? '反编译源码' : '准备组件并反编译').click()
      const confirmation = page.getByRole('alertdialog', { name: '生成 JAR 源码预览？' })
      await confirmation.getByRole('button', { name: '取消', exact: true }).click()
      assert.equal((await query()).cache, undefined)
      await button(before.toolPrepared ? '反编译源码' : '准备组件并反编译').click()
      await confirmation.getByRole('button', { name: before.toolPrepared ? '开始反编译' : '准备并反编译', exact: true }).click()
      const completeBy=Date.now()+125000
      while (Date.now()<completeBy && !(await button('fixture/Needle.java').count())) {
        const {jobs}=await rpc('job',{operation:'list',projectId:fixture.id})
        const job=jobs.find(value=>value.title.startsWith('反编译 JAR 源码'))
        if(job?.status==='failed')throw Error(job.error||'手机反编译失败')
        await delay(400)
      }
      await button('fixture/Needle.java').click()
      await research.getByText(/return "androidResearchMarker"/).waitFor()
      await research.getByLabel('搜索 JAR 源码').fill('androidResearchMarker')
      await button('查找源码').click()
      await research.getByRole('button', { name: /Needle\.java · / }).click()
      await research.getByText(/return "androidResearchMarker"/).waitFor()
      await research.getByText('来源与容量', { exact: true }).click()
      await research.getByText(new RegExp(before.tool.sha256)).waitFor()
      const result = await query({ query: 'androidResearchMarker' })
      assert.equal(result.source.sha256, initial.source.sha256)
      assert.equal(result.toolPrepared, true)
      assert.match(result.page.matches[0].text, /androidResearchMarker/)
      if (hostProxy&&!before.toolPrepared) assert.ok(relay.connections>0&&relay.responseBytes>=before.tool.bytes)
      await fs.writeFile(path.join(output, 'sources.json'), JSON.stringify({ before, result, ...(hostProxy?{relay}:{}) }, null, 2))
      await command(['shell', 'screencap', '-p', screenshot])
      await command(['pull', screenshot, path.join(output, 'sources.png')])
      await button('返回条目').click()
      await region.waitFor()
      pass('Android confirms and runs real Vineflower with Java 21, searches generated source, and displays both SHA-256 values')
    }
    if (compare) {
      const updated = await jarBytes(true), secondName = 'fixture-version-2.jar'
      const headers = { 'x-modmind-token': phoneToken() }
      const stage = async (input, body) => {
        const response = await fetch('http://127.0.0.1:19087/project-asset?' + new URLSearchParams(input), {
          method: 'POST', headers, body, signal: AbortSignal.timeout(15000)
        })
        assert.equal(response.status, 200, await response.clone().text())
        return response.json()
      }
      const ticket = await stage({ projectId: fixture.id, name: secondName }, updated)
      await stage({ ticket: ticket.ticket, bytes: updated.length })
      await button('比较版本').click()
      await page.getByText('选择另一个 JAR', { exact: true }).waitFor()
      await page.getByRole('button', { name: /fixture-version-2\.jar/ }).click()
      const comparison = page.getByRole('region', { name: 'JAR 版本比较' })
      await comparison.getByText('新增 1 · 移除 1 · 变更 46', { exact: true }).waitFor()
      await comparison.getByText('版本来源', { exact: true }).click()
      await comparison.getByText(/声明版本 2\.0\.0/).waitFor()
      await comparison.getByRole('button', { name: '下一页', exact: true }).click()
      await comparison.getByText(/新增 readme\.txt/).waitFor()
      const result = await rpc('query', { operation: 'compare_jars', projectId: fixture.id, path: name, otherPath: secondName })
      assert.equal(result.before.sha256, initial.source.sha256)
      assert.equal(result.after.sha256, createHash('sha256').update(updated).digest('hex'))
      assert.equal(result.runtimeCompatibility, 'not_evaluated')
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width)
      await fs.writeFile(path.join(output, 'comparison.json'), JSON.stringify(result, null, 2))
      await comparison.evaluate(element => { element.scrollTop = 0 })
      await command(['shell', 'screencap', '-p', screenshot])
      await command(['pull', screenshot, path.join(output, 'comparison.png')])
      await comparison.getByRole('button', { name: '结束比较', exact: true }).click()
      await region.getByText('47 个条目 · 0 个类文件 · 0 个内嵌 JAR', { exact: true }).waitFor()
      pass('Android selects and compares two JAR versions, opens provenance and pages structural differences')
    }
  } else {
    await page.getByText(/正在加载隔离日志/).waitFor()
    const initial = await rpc('query', { operation: 'uploaded_log', projectId: fixture.id, path: name })
    assert.equal(initial.source.bytes, bytes.length)
    assert.doesNotMatch(JSON.stringify(initial), /native-fixture-secret/)
    await button('下一段').click()
    await page.getByText('33–64 行', { exact: true }).waitFor()
    await page.getByLabel('搜索日志').fill('ExampleClass')
    await button('查找日志').click()
    await page.getByText(new RegExp(logRows.length + ' +\\[ERROR\\] Missing mapping ExampleClass')).waitFor()
    const cited = await rpc('query', { operation: 'uploaded_log', projectId: fixture.id, path: name, query: 'exampleclass', issuesOnly: true })
    assert.deepEqual(cited.rows, [{ line: logRows.length, text: logRows.at(-1), severity: 'error' }])
    await page.getByLabel('搜索日志').blur()
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), viewport.width)
  assert.deepEqual(pageErrors, [])
  await command(['shell', 'screencap', '-p', screenshot])
  await command(['pull', screenshot, path.join(output, jar ? 'manifest-result.png' : 'redacted-result.png')])
  await command(['shell', 'input', 'keyevent', '4'])
  try { await file.waitFor({ timeout: 2000 }) }
  catch (error) {
    if (!await region.isVisible()) throw error
    await command(['shell', 'input', 'keyevent', '4'])
    await file.waitFor()
  }
  pass(jar ? 'Android picker cancel/import, JAR hash, entry paging and search, manifest preview and native back'
    : 'Android picker cancel/import, redacted log paging and source-line search, and native back')
} catch (error) {
  failure = error.message
  throw error
} finally {
  if (attached) {
    if (picker.test(await focus().catch(() => ''))) await command(['shell', 'input', 'keyevent', '4']).catch(() => {})
    if (prior) {
      await attached.page.evaluate(values => Object.entries(values).forEach(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)), prior).catch(() => {})
      await attached.page.reload().catch(() => {})
    }
    await attached.close().catch(() => {})
    if (!hadCdpForward) await command(['forward', '--remove', 'tcp:19223']).catch(() => {})
  }
  if (pushed) await command(['shell', 'rm', '-f', phoneFile]).catch(() => {})
  await command(['shell', 'rm', '-f', xmlFile, screenshot]).catch(() => {})
  let cleanupError
  try { if (hostProxy) await closeMavenRelay() } catch (error) { cleanupError=error }
  if (fixture && !failure) {
    try {
      await rpc('project', { operation: 'delete', projectId: fixture.id, confirmed: true })
      const entry = (await rpc('recycle', { operation: 'list' })).entries.find(value => value.projectId === fixture.id)
      if (entry) await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
      assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(project => project.id), original)
    } catch (error) { cleanupError = error }
  }
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ ...metadata, fixture: fixture?.id, viewport, checks, pageErrors, failure, cleanupError: cleanupError?.message }, null, 2))
  if (cleanupError) throw cleanupError
}
