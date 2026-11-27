// Read-only account/cloud probes plus two deliberately invalid callback intents.
// Requires a debug APK; uses the installed account without logout or model calls.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const { phoneRpc, phoneToken } = await import('./phone-rpc.mjs')
const { phonePage } = await import('./phone-page.mjs')
const run = promisify(execFile)
const adb = process.env.ADB || 'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const command = (...args) => run(adb, ['-d', ...args], { timeout: 10000 })
async function health() {
  const token = phoneToken()
  for (let i = 0; i < 30; i++) {
    try { const r = await fetch('http://127.0.0.1:19087/health', { headers: { 'x-modmind-token': token }, signal: AbortSignal.timeout(1000) }); if (r.ok) return await r.json() } catch {}
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw Error('Phone runtime not ready')
}
async function native(page, input) {
  return page.evaluate(input => new Promise((resolve, reject) => {
    const id = crypto.randomUUID(), previous = window.__modmindReply
    const timer = setTimeout(() => { window.__modmindReply = previous; reject(Error('Native timeout')) }, 30000)
    window.__modmindReply = (reply, packet) => {
      if (reply !== id) { previous?.(reply, packet); return }
      clearTimeout(timer); window.__modmindReply = previous
      if (packet.ok) resolve(packet.value); else reject(Error(packet.error?.message || 'Native failure'))
    }
    window.ModMindNative.invoke(id, 'link', JSON.stringify(input))
  }), input)
}
async function snapshot() {
  const scopes = {}
  for (const scope of ['settings', 'workspace', 'inspiration']) {
    const s = await phoneRpc('account', { operation: 'status', scope })
    assert.equal(s.executionBusy, false, 'Finish the active AI task before restarting')
    scopes[scope] = { connected: s.connected, custom: s.custom, username: s.username, preferences: s.preferences, bound: s.bound }
  }
  const connection = await phonePage()
  try {
    const status = await native(connection.page, { operation: 'status' })
    assert.equal(status.success, true); assert.ok(status.data.deviceId)
    const spaces = await native(connection.page, { operation: 'request', method: 'GET', path: '/storage/spaces' })
    assert.equal(spaces.success, true)
    return { scopes, device: status.data.deviceId, account: status.data.accountId,
      spaces: (spaces.data.spaces || spaces.data.items).map(item => item.id || item.spaceId).sort(),
      projects: (await phoneRpc('query', { operation: 'projects' })).projects.map(p => p.id).sort() }
  } finally { await connection.close() }
}
await health()
const before = await snapshot()
const callback = "'top.ether-studio.modmind:/link/callback?code=invalid-code-0123456789&state=invalid-state-0123456789&flow=invalid-flow'"
await command('shell', 'am', 'force-stop', 'dev.modmind')
await command('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', callback)
await health()
assert.deepEqual(await snapshot(), before)
await command('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', callback)
assert.deepEqual(await snapshot(), before)
const result = { version: (await health()).version, loggedInWithoutReauthentication: true, coldInvalidCallbackRetainedLogin: true,
  repeatedInvalidCallbackRetainedLogin: true, sameDeviceAndAccount: true, allModelScopesRetained: true,
  cloudSpacesRead: before.spaces.length, projectCountRetained: before.projects.length, at: new Date().toISOString() }
await fs.mkdir(new URL('../test-results/native-login/', import.meta.url), { recursive: true })
await fs.writeFile(new URL('../test-results/native-login/phone-retention.json', import.meta.url), JSON.stringify(result, null, 2))
console.log(JSON.stringify(result))
