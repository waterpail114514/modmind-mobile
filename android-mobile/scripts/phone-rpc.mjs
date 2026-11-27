import { execFileSync } from 'node:child_process'
const adb = process.env.ADB || 'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const tokens = new Map()
export function phoneToken() {
  const pkg = process.env.MODMIND_PACKAGE || 'dev.modmind.mobile.pilot'
  if (tokens.has(pkg)) return tokens.get(pkg)
  const prefs = pkg === 'dev.modmind' ? 'mobile.MainActivity.xml' : 'dev.modmind.mobile.MainActivity.xml'
  let text
  try {
    text = execFileSync(adb, ['-d', 'shell', 'run-as', pkg, 'cat', 'shared_prefs/' + prefs], { encoding: 'utf8', timeout: 15000 })
  } catch {
    throw Error('Could not read the debug phone runtime credential over USB')
  }
  const token = text.match(/name="runtimeToken">([a-f0-9]{64})</)?.[1]
  if (!token) throw Error('Missing phone runtime credentials')
  tokens.set(pkg, token)
  return token
}
export async function phoneRpc(action, input) {
  const response = await fetch('http://127.0.0.1:' + (process.env.MODMIND_PHONE_PORT || '19085') + '/rpc', { method: 'POST', headers: { 'x-modmind-token': phoneToken(), 'content-type': 'application/json' }, body: JSON.stringify({ action, input }), signal: AbortSignal.timeout(15000) })
  if (response.status === 401) tokens.delete(process.env.MODMIND_PACKAGE || 'dev.modmind.mobile.pilot')
  const value = await response.json(); if (!response.ok) throw Error(JSON.stringify(value)); return value
}
if (process.argv[1]?.endsWith('phone-rpc.mjs')) console.log(JSON.stringify(await phoneRpc(process.argv[2], JSON.parse(process.argv[3] || '{}')), null, 2))
