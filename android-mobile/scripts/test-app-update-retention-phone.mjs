// Run after the real system installer completed preview.16 fixture -> preview.17 release.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const out = new URL('../test-results/app-update-phone/', import.meta.url)
const token = (await fs.readFile(new URL('runtime-token.private', out), 'utf8')).trim()
const baseline = JSON.parse(await fs.readFile(new URL('baseline.private.json', out), 'utf8'))
let ready = false
for (let i = 0; i < 40; i++) {
  try {
    const response = await fetch('http://127.0.0.1:19087/health', { headers: { 'x-modmind-token': token }, signal: AbortSignal.timeout(1000) })
    if (response.ok && (await response.json()).version === '1.0.0-preview.17') { ready = true; break }
  } catch {}
  await new Promise(resolve => setTimeout(resolve, 500))
}
assert.ok(ready, 'Release runtime should become healthy')
const rpc = async (action, input) => {
  const r = await fetch('http://127.0.0.1:19087/rpc', { method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(15000) })
  assert.equal(r.status, 200)
  return r.json()
}
for (const scope of ['settings', 'workspace', 'inspiration']) {
  const state = await rpc('account', { operation: 'status', scope })
  // An unbound AI scope inherits the global account preferences.
  const expected = scope === 'settings' ? [baseline.workspace, baseline.inspiration].find(value => value.bound === false) : baseline[scope]
  assert.ok(expected)
  assert.deepEqual({ connected: state.connected, preferences: state.preferences, bound: state.bound }, expected)
}
assert.deepEqual((await rpc('query', { operation: 'projects' })).projects.map(p => p.id), baseline.projects)
assert.deepEqual(await rpc('settings', { operation: 'read' }), baseline.settings)
const current = await rpc('appUpdate', { operation: 'check' })
assert.equal(current.phase, 'current')
assert.equal(current.currentVersion, '1.0.0-preview.17')
const adb = process.env.ADB || 'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const run = args => execFileSync(adb, args, { encoding: 'utf8', timeout: 10000 })
const info = run(['-d', 'shell', 'dumpsys', 'package', 'dev.modmind'])
assert.ok(info.includes('versionCode=25 '))
assert.ok(!/pkgFlags=\[[^\]]*DEBUGGABLE/.test(info))
const bytes = await fs.readFile(new URL('../../release/ModMind-Mobile-1.0.0-preview.17-arm64.apk', import.meta.url))
const result = { version: current.currentVersion, versionCode: 25, installedBySystemUpdater: true, debuggable: false, accountAndModelPreferencesRetained: true, settingsRetained: true, projectsRetained: baseline.projects.length, sha256: createHash('sha256').update(bytes).digest('hex'), verifiedAt: new Date().toISOString() }
await fs.writeFile(new URL('retention.json', out), JSON.stringify(result, null, 2))
// The native test restores the source-install switch through Android Settings.
for (const port of [19087, 19223]) run(['-d', 'forward', '--remove', 'tcp:' + port])
run(['-d', 'shell', 'rm', '-f', '/data/local/tmp/modmind-update-window.xml'])
await fs.rm(new URL('runtime-token.private', out))
await fs.rm(new URL('baseline.private.json', out))
console.log(JSON.stringify(result))
