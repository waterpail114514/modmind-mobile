// Requires the isolated staged preview.16/code24 debug fixture with the new updater.
// Downloads the real signed preview.17 release; keeps all business data intact.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const { phoneRpc } = await import('./phone-rpc.mjs')
const { phonePage } = await import('./phone-page.mjs')
const out = new URL('../test-results/app-update-phone/', import.meta.url)
await fs.mkdir(out, { recursive: true })
const { page, close } = await phonePage()
async function wait(phase) {
  for (let i = 0; i < 240; i++) {
    const state = await phoneRpc('appUpdate', { operation: 'status' })
    if (state.phase === phase) return state
    if (state.phase === 'error') throw Error(state.message)
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  throw Error('Timed out waiting for ' + phase)
}
try {
  const check = await phoneRpc('appUpdate', { operation: 'check' })
  assert.equal(check.currentVersion, '1.0.0-preview.16')
  assert.equal(check.phase, 'available')
  await page.locator('.app-update-notice').getByRole('button', { name: '下载更新' }).click()
  await wait('downloading')
  await page.getByRole('progressbar', { name: '应用更新下载进度' }).waitFor()
  await page.screenshot({ path: fileURLToPath(new URL('downloading.png', out)) })
  await page.locator('.app-update-notice').getByRole('button', { name: '取消' }).click()
  await wait('available')
  await page.locator('.app-update-notice').getByRole('button', { name: '下载更新' }).click()
  const ready = await wait('downloaded')
  assert.equal(ready.downloadedBytes, ready.totalBytes)
  await page.locator('.app-update-notice').getByRole('button', { name: '安装更新' }).waitFor()
  await page.screenshot({ path: fileURLToPath(new URL('downloaded.png', out)) })
  await fs.writeFile(new URL('download.json', out), JSON.stringify({ ...ready, cancelledAndResumed: true, realDevice: true }, null, 2))
  console.log(JSON.stringify({ ...ready, cancelledAndResumed: true }))
} finally { await close() }
