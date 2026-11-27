// Exercises the shipped mobile MCP, project files, artifact bytes, and optional narrow UI.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { PNG } from 'pngjs'
import { readNbtFile } from '../backend/buildingNbt.mjs'

const repo = path.resolve(import.meta.dirname, '../..'), temp = path.resolve(os.tmpdir())
const root = await fs.mkdtemp(path.join(temp, 'modmind-buildings-')), token = 'e'.repeat(64)
const listen = server => new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
const close = server => new Promise(resolve => server.close(resolve))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const i4 = value => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); return bytes }
const i2 = value => { const bytes = Buffer.alloc(2); bytes.writeInt16BE(value); return bytes }
const string = value => Buffer.concat([i2(Buffer.byteLength(value)), Buffer.from(value)])
const tag = (type, name, ...values) => Buffer.concat([Buffer.from([type]), string(name), ...values])
const end = Buffer.from([0])
const source = 'mobile-test.schem'
const stairs = { Name: 'minecraft:oak_stairs', Properties: { facing: 'east', half: 'bottom' } }
const fixture = (version = 2, width = 3) => gzipSync(tag(10, 'Schematic',
  tag(3, 'Version', i4(version)), tag(3, 'DataVersion', i4(3955)),
  tag(2, 'Width', i2(width)), tag(2, 'Height', i2(2)), tag(2, 'Length', i2(2)),
  tag(3, 'PaletteMax', i4(130)),
  tag(10, 'Palette', tag(3, 'minecraft:air', i4(0)), tag(3, 'minecraft:oak_stairs[half=bottom,facing=east]', i4(129)), tag(3, 'demo:decor', i4(127)), end),
  tag(7, 'BlockData', i4(13), Buffer.from([0, 129, 1, 0, 0, 0, 0, 0, 0, 0, 0, 127, 0])),
  tag(11, 'Offset', i4(3), i4(-4), i4(2), i4(7)), tag(10, 'Metadata', tag(8, 'Author', string('Mobile fixture')), end), end))

async function verifyBrowser(project, rpc, getArtifact) {
  const { build: buildWeb } = await import('vite'), { default: react } = await import('@vitejs/plugin-react'), { chromium } = await import('playwright')
  const webRoot = path.join(root, 'web')
  await buildWeb({ root: path.join(repo, 'android-mobile'), configFile: false, base: './', plugins: [react()], logLevel: 'error',
    resolve: { alias: { react: path.join(repo, 'node_modules/react'), 'react-dom': path.join(repo, 'node_modules/react-dom'), 'lucide-react': path.join(repo, 'node_modules/lucide-react') } }, build: { outDir: webRoot } })
  const web = http.createServer(async (request, response) => {
    try {
      const relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).slice(1) || 'index.html'
      const file = path.resolve(webRoot, relative)
      if (!file.startsWith(webRoot + path.sep)) throw Error('Outside test build')
      response.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html')
      response.end(await fs.readFile(file))
    } catch { response.writeHead(404); response.end() }
  })
  await listen(web)
  let browser, page
  try {
    browser = await chromium.launch({ headless: true })
    page = await browser.newPage({ viewport: { width: 320, height: 740 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
    page.setDefaultTimeout(12_000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    let captured
    await page.exposeFunction('__androidFixture', async (method, input) => {
      if (method === 'rpc') {
        const result = await rpc(input.action, input.input)
        if (input.input.operation === 'building_capture') captured = result.artifact
        return result
      }
      if (method === 'environment' || method === 'connect') return { connected: true, bundled: true, version: 'fixture' }
      if (method === 'pickAsset') return { path: source }
      throw Error(`Unsupported Android fixture method ${method}`)
    })
    await page.addInitScript(id => {
      localStorage.setItem('modmind.mobile.project', id)
      localStorage.setItem('modmind.mobile.surface', 'workspace')
      window.ModMindNative = { invoke(request, method, input) {
        void window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(request, { ok: true, value }), error => window.__modmindReply(request, { ok: false, error: { message: error.message } }))
      } }
    }, project.id)
    const button = name => page.getByRole('button', { name, exact: true })
    const summary = label => page.locator('summary').getByText(label, { exact: true })
    await page.goto(`http://127.0.0.1:${web.address().port}`)
    await button('添加项目内容').click()
    await summary('更多工具').click()
    await button('建筑场景').click()
    await button('导入 Schem v2').click()
    await page.getByText('mobile-test', { exact: true }).waitFor()
    await page.getByLabel('建筑图层', { exact: true }).selectOption('1')
    await summary('方块物品栏').click()
    await page.getByLabel('搜索方块', { exact: true }).fill('minecraft:stone')
    await button('石头').click()
    await button('查看方块来源').click()
    const icon = page.getByRole('region', { name: '物品参照', exact: true }).getByRole('img', { name: '石头', exact: true })
    await icon.waitFor()
    assert.equal(await icon.evaluate(async element => { await element.decode(); return element.naturalWidth }), 32)
    await summary('方块物品栏').click()
    const canvas = page.getByLabel('建筑俯视图层', { exact: true })
    const bounds = await canvas.boundingBox()
    assert.ok(bounds && bounds.width <= 320)
    await canvas.tap({ position: { x: bounds.width / 6, y: bounds.height * 0.35 } })
    await button('返回建筑').click()
    await button('继续编辑').click()
    await button('保存建筑（1）').click()
    await page.getByText('已保存', { exact: true }).waitFor()
    const current = await rpc('project', { operation: 'building_scenes', projectId: project.id })
    const scene = (await rpc('project', { operation: 'building_scene', projectId: project.id, sceneId: current.items[0].id })).scene
    assert.ok(scene.build.blocks.some(block => block.pos.join(',') === '0,1,0' && scene.build.palette[block.state].Name === 'minecraft:stone'))
    await summary('导出与捕获').click()
    await button('生成 Schem').click()
    await page.getByRole('alertdialog', { name: '导出转换后的建筑？', exact: true }).waitFor()
    await button('取消').click()
    await button('捕获当前图层').click()
    await page.locator('[data-artifact-id]').waitFor()
    const image = PNG.sync.read(await getArtifact(captured))
    const pixels = await canvas.evaluate(element => Array.from(element.getContext('2d').getImageData(0, 0, 384, 384).data))
    assert.deepEqual(image.data, Buffer.from(pixels))
    await button('3D 体块示意').click();await page.locator('.model-canvas canvas').waitFor();await button('捕获当前视角').click();await page.locator('[data-artifact-id]').filter({hasText:'场景 PNG'}).waitFor();const capture3d=PNG.sync.read(await getArtifact(captured));assert.equal(capture3d.width,384);assert.ok(capture3d.data.some(v=>v>0));await fs.writeFile(path.join(repo,'android-mobile/test-results/buildings-browser/camera.png'),PNG.sync.write(capture3d));await page.locator('.model-canvas').scrollIntoViewIfNeeded();await page.screenshot({path:path.join(repo,'android-mobile/test-results/buildings-browser/scene-3d-320.png')});await button('图层编辑').click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    assert.deepEqual(errors, [])
    const output = path.join(repo, 'android-mobile/test-results/buildings-browser')
    await fs.mkdir(output, { recursive: true })
    await canvas.evaluate(element => element.scrollIntoView({ block: 'center' }))
    await page.screenshot({ path: path.join(output, 'scene-320.png') })
    console.log('PASS 320px scene import, catalog placement, cancelled discard, saved block, loss confirmation, and viewport pixels equal PNG')
  } catch (error) {
    if (page) console.error(await page.locator('.context-sheet').innerText({ timeout: 1000 }).catch(() => ''))
    throw error
  } finally { await browser?.close(); web.closeAllConnections(); await close(web) }
}

try {
  const moduleFile = path.join(root, 'mobile.mjs')
  await build({ absWorkingDir: repo, entryPoints: ['android-mobile/backend/server.ts'], outfile: moduleFile, bundle: true, platform: 'node', format: 'esm', target: 'node22',
    external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" } })
  const { startMobileServer } = await import(pathToFileURL(moduleFile).href)
  await fs.writeFile(path.join(root, 'desktop-ai.json'), '{}')
  for (const name of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', name), path.join(root, name))
  const probe = net.createServer(); await listen(probe); const port = probe.address().port; await close(probe)
  const { server, workspace, closeRuntime } = await startMobileServer({ root, runtime: root, gradleHome: path.join(root, 'gradle'), port, token })
  let client, reader, lines, seq = 0
  try {
    const base = `http://127.0.0.1:${port}`, headers = { 'x-modmind-token': token, 'content-type': 'application/json' }
    const rpc = async (action, input) => {
      const response = await fetch(base + '/rpc', { method: 'POST', headers, body: JSON.stringify({ action, input }) })
      const result = await response.json()
      if (!response.ok) throw Error(result.error?.message ?? JSON.stringify(result))
      return result
    }
    const getArtifact = async artifact => {
      const response = await fetch(`${base}/artifact/${artifact.id}`, { headers })
      assert.equal(response.status, 200)
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(sha(bytes), artifact.sha256)
      assert.equal(bytes.length, artifact.size)
      return bytes
    }
    const project = await rpc('create', { name: 'Building round trip', namespace: 'scene_test', kind: 'mod' })
    const other = await rpc('create', { name: 'Building UI', namespace: 'scene_ui', kind: 'mod' })
    const folder = (await workspace.project(project.id)).path
    for (const target of [project, other]) {
      const payload = fixture()
      const stage = await fetch(`${base}/project-asset?${new URLSearchParams({ projectId: target.id, name: source })}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/octet-stream' }, body: payload })
      assert.equal(stage.status, 200)
      const { ticket } = await stage.json()
      const finish = await fetch(`${base}/project-asset?${new URLSearchParams({ ticket, bytes: String(payload.length) })}`, { method: 'POST', headers })
      assert.equal(finish.status, 200)
      assert.equal((await finish.json()).path, source)
    }
    const iconFolder = path.join((await workspace.project(other.id)).path, 'src/main/resources/assets/minecraft/textures/item')
    await fs.mkdir(iconFolder, { recursive: true })
    const icon = new PNG({ width: 32, height: 32 })
    icon.data.fill(197)
    await fs.writeFile(path.join(iconFolder, 'stone.png'), PNG.sync.write(icon))
    await fs.writeFile(path.join(folder, 'unsupported.schem'), fixture(3))
    await fs.writeFile(path.join(folder, 'large.schem'), fixture(2, 49))
    const call = async (method, params) => {
      const id = ++seq
      client.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
      const line = await Promise.race([lines.next(), wait(6000, undefined, { ref: false }).then(() => { throw Error('MCP response timeout') })])
      assert.equal(line.done, false)
      const result = JSON.parse(line.value)
      assert.equal(result.id, id); assert.ok(!result.error, JSON.stringify(result.error))
      return result.result
    }
    const connect = async (readOnly, capabilities) => {
      const { configFile } = await rpc('session', { projectId: project.id, readOnly, ...(capabilities ? { capabilities } : {}) })
      reader?.close(); client?.stdin.end(); client?.kill()
      client = spawn(process.execPath, [path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs')], { env: { ...process.env, MODMIND_BRIDGE_CONFIG: configFile }, stdio: ['pipe','pipe','ignore'] })
      reader = createInterface({ input: client.stdout }); lines = reader[Symbol.asyncIterator]()
      await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'mobile-building-verification', version: '1' } })
    }
    const tool = async (operation, input = {}, rejected) => {
      const result = await call('tools/call', { name: 'modmind_mobile_project', arguments: { operation, ...input } })
      const body = result.content[0].text
      if (rejected) { assert.ok(result.isError, body); assert.match(body, rejected); return }
      assert.ok(!result.isError, body); return JSON.parse(body)
    }
    await connect(false)
    const discovered = (await call('tools/list', {})).tools.find(value => value.name === 'modmind_mobile_project')
    for (const suffix of ['scenes','scene','create','import','edit','restore','capture','export']) assert.ok(discovered.inputSchema.properties.operation.enum.includes(`building_${suffix}`))
    const blank = (await tool('building_create', { name: 'Blank' })).scene
    assert.equal(blank.build.dataVersion, 3955)
    assert.equal(blank.build.blocks.length, 0)
    await tool('building_import', { path: '../mobile-test.schem' }, /位置|Unsafe/)
    await tool('building_import', { path: 'unsupported.schem' }, /Schem v2/)
    await tool('building_import', { path: 'large.schem' }, /48/)
    assert.equal((await tool('building_scenes')).items.length, 1)
    const loaded = (await tool('building_import', { path: source })).scene
    assert.deepEqual(loaded.sponge, { offset: [-4,2,7], omittedFields: ['Metadata'] })
    assert.equal(loaded.original.sha256, sha(fixture()))
    assert.deepEqual(loaded.build.blocks.map(block => block.pos), [[1,0,0],[1,1,1]])
    assert.deepEqual(loaded.build.palette[loaded.build.blocks[0].state], stairs)
    const id = loaded.id, sceneId = { sceneId: id }
    const get = () => tool('building_scene', sceneId).then(result => result.scene)
    const file = path.join(folder, 'structures', `${id}.modmind.json`)
    const initial = await fs.readFile(file)
    assert.equal(JSON.parse(initial).build.original.dataBase64, fixture().toString('base64'))
    await tool('building_scene', { ...sceneId, projectId: other.id }, /PROJECT_SCOPE/)
    await tool('building_edit', { ...sceneId, revision: 1, edits: [{ pos: [3,0,0], block: stairs }] }, /超出/)
    assert.deepEqual(await fs.readFile(file), initial)
    const edit = { pos: [2,1,1], block: { Name: 'demo:lantern', Properties: { hanging: 'true' } } }
    const updated = (await tool('building_edit', { ...sceneId, revision: 1, edits: [edit] })).scene
    assert.equal(updated.revision, 2)
    assert.deepEqual(await get(), updated)
    assert.deepEqual(await fs.readFile(file + '.bak'), initial)
    await tool('building_capture', { ...sceneId, revision: 1, layer: 0 }, /版本已变化/)
    await tool('building_capture', { ...sceneId, revision: 2, layer: 2 }, /超出/)
    const png = await tool('building_capture', { ...sceneId, revision: 2, layer: 1 })
    assert.deepEqual([png.sceneId, png.revision, png.layer, png.gameVerified], [id, 2, 1, false])
    const image = PNG.sync.read(await getArtifact(png.artifact))
    assert.deepEqual([image.width, image.height], [384, 384])
    assert.notDeepEqual(image.data.subarray((220 * 384 + 320) * 4, (220 * 384 + 320) * 4 + 4), Buffer.from([34,39,45,255]))
    await tool('building_export', { ...sceneId, revision: 2, format: 'schem' }, /Metadata/)
    const original = await tool('building_export', { ...sceneId, revision: 2, format: 'original' })
    assert.deepEqual(await getArtifact(original.artifact), fixture())
    const exported = await tool('building_export', { ...sceneId, revision: 2, format: 'schem', confirmedLoss: true })
    const bytes = await getArtifact(exported.artifact), decoded = readNbtFile(bytes).value
    assert.equal(decoded.DataVersion, 3955)
    assert.deepEqual([...decoded.Offset], [-4,2,7])
    assert.ok(Object.hasOwn(decoded.Palette, 'minecraft:oak_stairs[facing=east,half=bottom]'))
    assert.ok(Object.hasOwn(decoded.Palette, 'demo:lantern[hanging=true]'))
    assert.equal(decoded.Metadata, undefined)
    await fs.writeFile(path.join(folder, 'round-trip.schem'), bytes)
    const roundTrip = (await tool('building_import', { path: 'round-trip.schem' })).scene
    assert.deepEqual(roundTrip.build.blocks.map(block => [block.pos, roundTrip.build.palette[block.state]]), updated.build.blocks.map(block => [block.pos, updated.build.palette[block.state]]))
    await tool('building_restore', { ...sceneId, revision: 2 }, /VALIDATION/)
    assert.equal((await tool('building_restore', { ...sceneId, revision: 2, confirmed: true })).scene.revision, 3)
    assert.equal((await get()).build.blocks.length, 2)
    await connect(true)
    assert.equal((await get()).revision, 3)
    await tool('building_edit', { ...sceneId, revision: 3, edits: [edit] }, /READ_ONLY/)
    await connect(false, ['files'])
    assert.ok(!(await call('tools/list', {})).tools.find(value => value.name === 'modmind_mobile_project').inputSchema.properties.operation.enum.includes('building_edit'))
    await tool('building_scene', sceneId, /PERMISSION/)
    console.log('PASS shipped MCP Schem v2 import, exact origin, block properties, loss approval, PNG, recovery, and project and capability boundaries')
    if (process.argv.includes('--browser')) await verifyBrowser(other, rpc, getArtifact)
  } finally {
    reader?.close(); client?.stdin.end(); client?.kill()
    server.closeAllConnections(); await close(server); await closeRuntime()
  }
} finally {
  if (path.dirname(root) !== temp || !path.basename(root).startsWith('modmind-buildings-')) throw Error('Unsafe fixture cleanup')
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 })
}
