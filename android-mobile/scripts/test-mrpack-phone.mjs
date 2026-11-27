// Device-side import and export. Stages a fixture through the app's native upload route.
import assert from 'node:assert/strict'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { buffer } from 'node:stream/consumers'
import { Transform } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { open as openZip } from 'yauzl'
import { command } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc, phoneToken } from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const time = Date.now()
const output = path.resolve(import.meta.dirname, '../test-results/mrpack-phone', String(time))
const fixtureOption = process.argv.find(arg=>arg.startsWith('--fixture-dir='))
const fixtures = fixtureOption ? path.resolve(fixtureOption.slice('--fixture-dir='.length)) : path.resolve(import.meta.dirname, '../test-results/mrpack-phone-fixtures')
const base = 'http://127.0.0.1:19087'
const key = 'modmind.mobile.import'
const checks = []
const staged = new Set()
const exports = new Set()
const published = new Set()
let attached, prior, failure
let proxy, previousProxy, reversed = false
let proxyConnections = 0, proxyResponseBytes = 0
let throttle = false
const interrupt = process.argv.includes('--interrupt')
const modes = process.argv.includes('--modes')
const tunnels = new Set()
await fs.mkdir(output, { recursive: true })
const pass = value => { checks.push(value); console.log('PASS ' + value) }

async function importFixture(file) {
  const response = await fetch(base + '/import-project?name=' + encodeURIComponent(file), {
    method: 'POST', headers: { 'x-modmind-token': phoneToken() }, body: createReadStream(path.join(fixtures, file)),
    duplex: 'half', signal: AbortSignal.timeout(15000)
  })
  const value = await response.json()
  assert.equal(response.status, 200, JSON.stringify(value.error))
  staged.add(value.id)
  return value
}

function packEntry(file, name) {
  return new Promise((resolve, reject) => {
    openZip(file, { lazyEntries: true }, (error, archive) => {
      if (error) return reject(error)
      archive.on('error', reject)
      archive.on('end', () => resolve(undefined))
      archive.on('entry', entry => {
        if (entry.fileName !== name) return archive.readEntry()
        archive.openReadStream(entry, async (error, stream) => {
          if (error) return reject(error)
          try { resolve(await buffer(stream)) } catch (error) { reject(error) }
          finally { archive.close() }
        })
      })
      archive.readEntry()
    })
  })
}
const packIndex = async file => JSON.parse((await packEntry(file,'modrinth.index.json')).toString('utf8'))

try {
  if (process.argv.includes('--host-proxy')) {
    const settings = await phoneRpc('settings', { operation: 'read' })
    previousProxy = settings.networkProxyUrl
    proxy = http.createServer((request, response) => { response.writeHead(405); response.end() })
    proxy.on('connect', (request, downstream, head) => {
      if (request.url !== 'cdn.modrinth.com:443') return downstream.end('HTTP/1.1 403 Forbidden\r\n\r\n')
      proxyConnections++
      const upstream = net.connect(443, 'cdn.modrinth.com')
      for (const socket of [upstream, downstream]) {
        tunnels.add(socket)
        socket.on('close', () => tunnels.delete(socket))
      }
      upstream.on('error', () => downstream.destroy())
      downstream.on('error', () => upstream.destroy())
      downstream.on('close', () => upstream.destroy())
      upstream.once('connect', () => {
        downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        const paced = new Transform({ transform(chunk, _, done) {
          if (throttle) setTimeout(() => done(null, chunk), 120)
          else done(null, chunk)
        } })
        downstream.pipe(upstream).pipe(paced).pipe(downstream)
      })
      upstream.on('data', chunk => { proxyResponseBytes += chunk.length })
    })
    await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(19180, '127.0.0.1', resolve) })
    await command(['reverse', '--no-rebind', 'tcp:19180', 'tcp:19180'])
    reversed = true
    await phoneRpc('settings', { operation: 'save', revision: settings.revision, patch: { networkProxyUrl: 'http://127.0.0.1:19180' } })
  }
  attached = await phonePage()
  let { page } = attached
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  prior = await page.evaluate(key => ({ project: localStorage.getItem('modmind.mobile.project'), surface: localStorage.getItem('modmind.mobile.surface'), draft: localStorage.getItem(key) }), key)
  assert.equal(prior.draft, null, 'Finish the existing import draft before device testing')
  const original = (await phoneRpc('query', { operation: 'projects' })).projects.map(project => project.id)
  const button = label => page.getByRole('button', { name: label, exact: true })
  const toggle = () => page.getByRole('checkbox', { name: /联网获取/ })
  const open = async (file, name, online = true) => {
    const transfer = await importFixture(file)
    await page.evaluate(({ key, ticket, name }) => {
      localStorage.setItem(key, JSON.stringify({ ticket, name }))
      localStorage.setItem('modmind.mobile.surface', 'workspace')
    }, { key, ticket: transfer.id, name })
    await page.reload()
    await button('导入并打开').waitFor()
    if (online) assert.equal(await toggle().isChecked(), false)
    else assert.equal(await toggle().count(), 0)
    return transfer.id
  }

  const bad = await open('modmind-online-bad-sha.mrpack', '坏哈希验收 ' + time)
  await toggle().check()
  await button('导入并打开').click()
  const invalid = page.getByRole('alert')
  await invalid.waitFor({ timeout: 75000 })
  assert.match(await invalid.textContent(), /哈希|校验/)
  assert.ok(!(await phoneRpc('query', { operation: 'projects' })).projects.some(project => project.id === bad))
  await page.reload()
  await button('导入并打开').waitFor()
  assert.equal(await toggle().isChecked(), true)
  await button('关闭导入项目').click()
  await button('导入并打开').waitFor({ state: 'detached' })
  staged.delete(bad)
  pass('OPPO 坏哈希样本未发布项目，WebView 重载后仍保留联网选择')

  const good = await open('modmind-online-valid.mrpack', '联网物化验收 ' + time)
  await toggle().check()
  throttle = interrupt
  await button('导入并打开').click()
  if (interrupt) {
    assert.ok(reversed, 'The controlled interruption uses --host-proxy')
    assert.match(good, /^[a-f0-9-]{36}$/)
    await page.waitForFunction(key => Boolean(JSON.parse(localStorage.getItem(key) || '{}').jobId), key)
    const jobId = await page.evaluate(key => JSON.parse(localStorage.getItem(key)).jobId, key)
    const partial = 'files/home/.modmind-mobile/transfers/' + good + '/downloads'
    let observedBytes = 0
    for (let attempt = 0; attempt < 24 && observedBytes === 0; attempt++) {
      const listing = await command(['shell', 'run-as', 'dev.modmind', 'ls', '-l', partial]).catch(() => '')
      const file = listing.split(/\r?\n/).find(line => line.includes('.partial-') && !line.endsWith('.json'))
      observedBytes = Number(file?.trim().split(/\s+/)[4] || 0)
      if (!observedBytes) await delay(250)
    }
    assert.ok(observedBytes > 0 && observedBytes < 2452735)
    assert.equal((await phoneRpc('job', { operation: 'status', jobId })).status, 'running')
    await command(['shell', 'am', 'force-stop', 'dev.modmind'])
    await attached.close().catch(() => {})
    attached = undefined
    throttle = false
    await command(['shell', 'am', 'start', '-n', 'dev.modmind/dev.modmind.mobile.MainActivity'])
    for (let attempt = 0; attempt < 30 && !attached; attempt++) {
      attached = await phonePage().catch(() => undefined)
      if (!attached) await delay(500)
    }
    assert.ok(attached, 'Reopened debug WebView')
    page = attached.page
    page.on('pageerror', error => errors.push(error.message))
    await button('导入并打开').waitFor({ timeout: 30000 })
    assert.equal((await phoneRpc('job', { operation: 'status', jobId })).status, 'interrupted')
    assert.ok(await toggle().isChecked())
    await button('导入并打开').click()
    await page.getByRole('alert').filter({ hasText: /中断/ }).waitFor({ state: 'hidden' })
    pass(`OPPO 在下载 ${observedBytes} 字节时强制结束，冷启恢复同一导入和联网选项`)
  }
  const outcome = await Promise.race([
    page.getByLabel('导入项目名称').waitFor({ state: 'detached', timeout: 75000 }).then(() => 'imported'),
    page.getByRole('alert').waitFor({ timeout: 75000 }).then(() => 'failed')
  ])
  if (outcome === 'failed') throw Error(await page.getByRole('alert').textContent())
  const current = (await phoneRpc('query', { operation: 'projects' })).projects.find(project => project.id === good)
  assert.ok(current, 'Verified import must publish the same project id')
  published.add(good)
  staged.delete(good)
  const scope = { projectId: good }
  const manifest = await phoneRpc('query', { ...scope, operation: 'pack' })
  const receipt = (await phoneRpc('job', { operation: 'list' })).jobs.find(job => job.result?.project?.id === good)
  assert.equal(receipt?.result?.unresolvedDependencies, 0)
  assert.equal(manifest.source.unresolvedDependencies ?? 0, 0)
  assert.ok(manifest.mods.some(mod => mod.fileName.includes('fabric-api')))
  pass('OPPO 联网导入真实 Fabric API，并核对项目清单和缺项数')

  await button('添加项目内容').click()
  await button('本地服务端').click()
  await page.locator('summary').getByText('服务端模组清单', { exact: true }).click()
  const selection = page.getByRole('region', { name: '服务端模组清单' })
  await selection.getByText('服务端模组 · 1', { exact: true }).waitFor()
  const originalSelection = await phoneRpc('project', { ...scope, operation: 'server_pack' })
  assert.equal(originalSelection.mods.length, 1)
  await button('移出 ' + originalSelection.mods[0].fileName).click()
  await page.getByRole('alertdialog').getByRole('button', { name: '移出', exact: true }).click()
  await selection.getByText('服务端模组 · 0', { exact: true }).waitFor()
  await button('撤销上次变更').click()
  await page.getByRole('alertdialog').getByRole('button', { name: '撤销', exact: true }).click()
  await selection.getByText('服务端模组 · 1', { exact: true }).waitFor()
  const restored = await phoneRpc('project', { ...scope, operation: 'server_pack' })
  assert.deepEqual(restored.mods, originalSelection.mods)
  await page.screenshot({ path: path.join(output, 'manifest.png'), timeout: 10000 })
  await button('关闭本地服务端').click()
  pass('OPPO 核对真实模组侧别与哈希，预览移出后撤销恢复同一 JAR')

  await button('添加项目内容').click()
  await button('导出整合包').click()
  const version = page.getByLabel('导出版本')
  const summary = page.getByLabel('整合包简介')
  await version.fill('bad')
  await button('生成整合包').click()
  await page.getByRole('alert').filter({ hasText: /版本/ }).waitFor()
  assert.equal(await version.inputValue(), 'bad')
  await version.fill('1.4.2')
  await summary.fill('OPPO 验证版 1.4.2')
  await button('生成整合包').click()
  await page.waitForFunction(() => document.querySelector('[aria-label="整合包导出"] input')?.value === '1.4.3')
  const records = (await phoneRpc('query', { ...scope, operation: 'pack_exports' })).artifacts
  const record = records.find(artifact => artifact.release.version === '1.4.2')
  assert.ok(record && /^[-\w.]+\.mrpack$/.test(record.name))
  const panel = page.getByRole('region', { name: '整合包导出' })
  await panel.getByRole('button', { name: '导出', exact: true }).click()
  await panel.getByText(/已导出到/).waitFor()
  const destination = path.join(output, record.name)
  exports.add(record.name)
  await command(['pull', '/sdcard/Download/ModMind/' + record.name, destination])
  const index = await packIndex(destination)
  assert.equal(index.versionId, '1.4.2')
  assert.equal(index.summary, 'OPPO 验证版 1.4.2')
  assert.equal(createHash('sha256').update(await fs.readFile(destination)).digest('hex'), record.sha256)
  await page.screenshot({ path: path.join(output, 'export.png'), timeout: 10000 })
  assert.deepEqual(errors, [])
  pass('OPPO 导出版本仅成功后推进，实际保存 ZIP 的版本、简介和 SHA-256 匹配')

  if (modes) {
    const jar = manifest.mods.find(mod=>mod.fileName.includes('fabric-api')).fileName
    assert.equal(index.files.length,0)
    const bundledBytes = await packEntry(destination,'overrides/mods/'+jar)
    assert.ok(bundledBytes)
    const format = page.getByLabel('打包方式')
    await format.selectOption('download')
    await button('生成整合包').click()
    await page.waitForFunction(() => document.querySelector('[aria-label="整合包导出"] input')?.value === '1.4.4')
    const linked=(await phoneRpc('query',{...scope,operation:'pack_exports'})).artifacts.find(artifact=>artifact.release.version==='1.4.3')
    assert.equal(linked.release.mode,'download')
    assert.equal(linked.release.report.linked,1)
    assert.match(linked.name,/^[-\w.]+\.mrpack$/)
    const card=panel.locator('.artifact-result').filter({hasText:linked.name})
    await card.getByRole('button',{name:'导出',exact:true}).click();await card.getByText(/已导出到/).waitFor()
    const linkedPath=path.join(output,linked.name)
    exports.add(linked.name)
    await command(['pull','/sdcard/Download/ModMind/'+linked.name,linkedPath])
    const linkedIndex=await packIndex(linkedPath)
    const item=linkedIndex.files.find(file=>file.path==='mods/'+jar)
    assert.equal(item.fileSize,bundledBytes.length)
    for (const algorithm of ['sha1','sha512']) assert.equal(item.hashes[algorithm],createHash(algorithm).update(bundledBytes).digest('hex'))
    assert.equal(await packEntry(linkedPath,'overrides/mods/'+jar),undefined)
    assert.equal((await packEntry(linkedPath,'client-overrides/config/client-fixture.txt')).toString(),'client only')
    assert.equal((await packEntry(linkedPath,'server-overrides/config/server-fixture.txt')).toString(),'server only')
    const linkedDetails = panel.locator('details').filter({hasText: '打包明细 · 1 个链接'})
    await linkedDetails.locator('summary').click()
    await linkedDetails.getByText(/请在分发前确认以下内嵌文件的许可/).waitFor()
    await page.screenshot({path:path.join(output,'export-modes.png'),timeout:10000})
    await button('关闭导出整合包').click()
    pass('OPPO 完整包包含 JAR，下载链接包保留相同 SHA-1、SHA-512 和侧别内嵌文件')

    const local=await open('modmind-local-sides.mrpack','本地侧别验收 '+time,false)
    await button('导入并打开').click();await page.getByLabel('导入项目名称').waitFor({state:'detached',timeout:30000})
    published.add(local);staged.delete(local)
    const localScope={projectId:local}
    const [localProject,localManifest]=await Promise.all([phoneRpc('query',{...localScope,operation:'project'}),phoneRpc('query',{...localScope,operation:'pack'})])
    assert.equal(localProject.loader,'fabric');assert.equal(localProject.loaderVersion,'0.19.3');assert.equal(localProject.minecraftVersion,'1.21.1')
    assert.equal(localManifest.source.unresolvedDependencies??0,0)
    const fixture=path.join(fixtures,'modmind-local-sides.mrpack')
    const expected=await packEntry(fixture,'overrides/mods/modmind-common-fixture.jar')
    assert.equal(localManifest.mods.find(mod=>mod.fileName==='modmind-common-fixture.jar').sha256,createHash('sha256').update(expected).digest('hex'))
    for (const side of ['client','server']) {
      const layer=side+'-overrides/mods',file='modmind-'+side+'-fixture.jar'
      const listing=await phoneRpc('query',{...localScope,operation:'files',path:layer})
      assert.ok(listing.entries.some(entry=>entry.name===file))
      const actual=await command(['shell','run-as','dev.modmind','sha256sum','files/home/.modmind-mobile/projects/'+local+'/'+layer+'/'+file])
      assert.equal(actual.trim().split(/\s+/)[0],createHash('sha256').update(await packEntry(fixture,layer+'/'+file)).digest('hex'))
    }
    const compatibility=await phoneRpc('project',{...localScope,operation:'check'})
    let report
    for(let attempt=0;attempt<40;attempt++){
      report=await phoneRpc('job',{...localScope,operation:'status',jobId:compatibility.id})
      if(report.status!=='running')break
      await delay(250)
    }
    assert.equal(report.status,'completed',report.error)
    const checks=report.result.checks
    assert.ok(checks.some(check=>check.id==='duplicate:client:fixture_common'&&check.status==='failed'))
    assert.ok(!checks.some(check=>check.id==='duplicate:server:fixture_common'))
    assert.ok(checks.some(check=>check.id==='depends:client:client-overrides/mods/modmind-client-fixture.jar:minecraft'&&check.status==='failed'))
    assert.ok(checks.some(check=>check.id==='breaks:server:server-overrides/mods/modmind-server-fixture.jar:fixture_common'&&check.status==='failed'))
    assert.equal(report.result.gameVerified,false)
    await phoneRpc('project',{...localScope,operation:'delete',confirmed:true})
    const localEntry=(await phoneRpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===local)
    if (localEntry) await phoneRpc('recycle',{operation:'purge',entryId:localEntry.id,confirmed:true})
    published.delete(local)
    pass('OPPO 本地 mrpack 三层 JAR 哈希与项目元数据一致，静态检查区分侧别、重复 ID、版本和冲突')
  }

  await phoneRpc('project', { ...scope, operation: 'delete', confirmed: true })
  const entry = (await phoneRpc('recycle', { operation: 'list' })).entries.find(entry => entry.projectId === good)
  if (entry) await phoneRpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
  published.delete(good)
  assert.deepEqual((await phoneRpc('query', { operation: 'projects' })).projects.map(project => project.id), original)
} catch (error) {
  failure = error.message
  throw error
} finally {
  if (attached && prior?.draft === null) await attached.page.evaluate(({ prior, key }) => {
    for (const [name, value] of [['modmind.mobile.project', prior.project], ['modmind.mobile.surface', prior.surface], [key, prior.draft]]) {
      if (value === null) localStorage.removeItem(name)
      else localStorage.setItem(name, value)
    }
  }, { prior, key }).catch(() => {})
  for (const ticket of staged) {
    await phoneRpc('project', { operation: 'import_discard', ticket }).catch(() => {})
    if (await phoneRpc('query', { operation: 'project', projectId: ticket }).catch(() => null)) published.add(ticket)
  }
  for (const file of exports) await command(['shell', 'rm', '-f', '/sdcard/Download/ModMind/' + file]).catch(() => {})
  if (reversed) {
    const settings = await phoneRpc('settings', { operation: 'read' })
    await phoneRpc('settings', { operation: 'save', revision: settings.revision, patch: { networkProxyUrl: previousProxy } })
    await command(['reverse', '--remove', 'tcp:19180'])
  }
  for (const socket of tunnels) socket.destroy()
  if (proxy) await new Promise(resolve => proxy.close(resolve))
  await attached?.close().catch(() => {})
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify({ at: new Date().toISOString(), viaHostProxy: reversed, proxyConnections, proxyResponseBytes, checks, failure, retainedFixtures: [...published] }, null, 2))
}
