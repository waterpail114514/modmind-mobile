// Real built UI/backend; substitute Android transport and update progress only.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const root = path.resolve(import.meta.dirname, '../..')
const mobile = path.join(root, 'android-mobile')
const { chromium } = createRequire(path.join(root, 'package.json'))('playwright')
const { startMobileServer } = await import('../dist/runtime/server.mjs')
const output = path.join(mobile, 'test-results/app-update-layout')
await fs.mkdir(output, { recursive: true })
const data = await fs.mkdtemp(path.join(output, 'data-'))
const token = 'f'.repeat(64), port = 20196
const backend = await startMobileServer({ root: data, runtime: path.join(mobile, 'dist/runtime'), gradleHome: data + '/gradle', token, port })
const rpc = async (action, input) => {
  const response = await fetch(`http://127.0.0.1:${port}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input }) })
  const value = await response.json()
  if (!response.ok) throw Error(value.error?.message || 'RPC failed')
  return value
}
await rpc('create', { name: '更新提示布局验证', namespace: 'update_layout_fixture', kind: 'modpack' })
const assets = path.join(mobile, 'dist/web')
const web = http.createServer(async (req, res) => {
  try {
    const relative = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1) || 'index.html'
    const file = path.resolve(assets, relative)
    assert.ok(file.startsWith(assets + path.sep))
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.png') ? 'image/png' : 'text/html')
    res.end(await fs.readFile(file))
  } catch { res.writeHead(404); res.end() }
})
await new Promise(resolve => web.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true })
let state = { phase: 'available', currentVersion: '1.0.0-preview.17', latestVersion: '1.0.0-preview.18' }
try {
  const context = await browser.newContext({ viewport: { width: 360, height: 764 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  await page.exposeFunction('__androidFixture', async (method, input) => {
    if (method === 'rpc') {
      if (input.action === 'appUpdate') return state
      return rpc(input.action, input.input)
    }
    return { connected: true, bundled: true, version: '1.0.0-preview.18' }
  })
  await page.addInitScript(() => {
    window.ModMindNative = { invoke(id, method, input) {
      window.__androidFixture(method, JSON.parse(input)).then(value => window.__modmindReply(id, { ok: true, value }), error => window.__modmindReply(id, { ok: false, error: { message: error.message } }))
    } }
  })
  await page.goto(`http://127.0.0.1:${web.address().port}`)
  await page.locator('.composer textarea').waitFor()
  const checks = []
  for (const width of [320, 360]) {
    await page.setViewportSize({ width, height: 764 })
    for (const phase of ['available', 'downloading', 'downloaded']) {
      state = { ...state, phase, totalBytes: 100, downloadedBytes: 42 }
      await page.locator('.app-update-notice').getByRole('button', { name: phase === 'available' ? '下载更新' : phase === 'downloaded' ? '安装更新' : '检查更新' }).waitFor()
      const notice = await page.locator('.app-update-notice').boundingBox()
      const composer = await page.locator('.composer').boundingBox()
      const textarea = await page.locator('.composer textarea').boundingBox()
      assert.ok(notice.y + notice.height <= composer.y, 'Update banner must not overlap the composer')
      assert.ok(textarea.x >= 0 && textarea.x + textarea.width <= width && textarea.y + textarea.height <= 764, 'Draft field must stay visible')
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.screenshot({ path: path.join(output, `${width}-${phase}.png`) })
      checks.push({ width, phase, inputUnobscured: true })
    }
  }
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(checks, null, 2))
  console.log(JSON.stringify(checks))
} finally {
  await browser.close()
  await new Promise(resolve => web.close(resolve))
  await backend.closeRuntime()
  await new Promise(resolve => backend.server.close(resolve))
}
