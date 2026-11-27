// Capture the installed previous debug build, then verify final release -r retention.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
process.env.MODMIND_PACKAGE = 'dev.modmind'
const { phoneToken } = await import('./phone-rpc.mjs')
const root = path.resolve(import.meta.dirname, '../..')
const version = JSON.parse(await fs.readFile(path.join(root, 'android-mobile/package.json'), 'utf8')).version
const { versionCode } = JSON.parse(await fs.readFile(path.join(root, 'android-mobile/shared/release-build.json'), 'utf8'))
const apk = path.join(root, `release/ModMind-Mobile-${version}-arm64.apk`)
const adb = process.env.ADB || 'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const run = (args, timeout = 10000) => execFileSync(adb, args, { encoding: 'utf8', timeout })
const token = phoneToken()
const call = async (action, input) => {
  const response = await fetch('http://127.0.0.1:19087/rpc', { method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': token }, body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(15000) })
  assert.equal(response.status, 200)
  return response.json()
}
async function health(expected) {
  for (let i = 0; i < 60; i++) {
    try {
      const response = await fetch('http://127.0.0.1:19087/health', { headers: { 'x-modmind-token': token }, signal: AbortSignal.timeout(1000) })
      if (response.ok) {
        const value = await response.json()
        if (!expected || value.version === expected) return value
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw Error('Phone runtime health timed out')
}
const beforeVersion = (await health()).version
const accounts = {}
for (const scope of ['settings', 'workspace', 'inspiration']) {
  const value = await call('account', { operation: 'status', scope })
  accounts[scope] = { connected: value.connected, preferences: value.preferences, bound: value.bound }
}
const settings = await call('settings', { operation: 'read' })
const projects = (await call('query', { operation: 'projects' })).projects.map(p => p.id)
try {
  assert.ok(run(['-d', 'install', '-r', apk], 120000).includes('Success'))
  run(['-d', 'shell', 'am', 'force-stop', 'dev.modmind'])
  run(['-d', 'shell', 'am', 'start', '-W', '-n', 'dev.modmind/dev.modmind.mobile.MainActivity'])
  run(['-d', 'forward', 'tcp:19087', 'tcp:19086'])
  await health(version)
  for (const scope of ['settings', 'workspace', 'inspiration']) {
    const value = await call('account', { operation: 'status', scope })
    assert.deepEqual({ connected: value.connected, preferences: value.preferences, bound: value.bound }, accounts[scope])
  }
  assert.deepEqual(await call('settings', { operation: 'read' }), settings)
  assert.deepEqual((await call('query', { operation: 'projects' })).projects.map(p => p.id), projects)
  const update = await call('appUpdate', { operation: 'check' })
  assert.equal(update.phase, 'current')
  assert.equal(update.latestVersion, version)
  const installed = run(['-d', 'shell', 'dumpsys', 'package', 'dev.modmind'])
  assert.ok(installed.includes('versionCode=' + versionCode + ' '))
  assert.ok(!/pkgFlags=\[[^\]]*DEBUGGABLE/.test(installed))
  const result = { from: beforeVersion, version, versionCode, installedRelease: true, installationMethod: 'adb install -r', accountAndAllModelPreferencesRetained: true, settingsRetained: true, projectsRetained: projects.length, publicUpdateCheck: true, debuggable: false, sha256: createHash('sha256').update(await fs.readFile(apk)).digest('hex') }
  const output = path.join(root, 'android-mobile/test-results/app-update-final')
  await fs.mkdir(output, { recursive: true })
  await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result))
} finally {
  const installed = run(['-d', 'shell', 'dumpsys', 'package', 'dev.modmind'])
  if (/pkgFlags=\[[^\]]*DEBUGGABLE/.test(installed)) run(['-d', 'install', '-r', apk], 120000)
  for (const port of [19087, 19223]) {
    try { run(['-d', 'forward', '--remove', 'tcp:' + port]) } catch {}
  }
}
