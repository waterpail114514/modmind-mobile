// Run on an isolated emulator with the debug app and androidTest APK installed.
// Usage: node scripts/test-remote-notification.mjs <adb path> <emulator serial>
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'

const [adb, serial] = process.argv.slice(2)
assert.ok(adb && /^emulator-\d+$/.test(serial), 'Specify adb and a dedicated emulator')
const shell = (...args) => execFileSync(adb, ['-s', serial, 'shell', ...args], { encoding: 'utf8', timeout: 15000 })
shell('wm', 'dismiss-keyguard')
shell('input', 'keyevent', 'KEYCODE_HOME')
const child = spawn(adb, ['-s', serial, 'shell', 'am', 'instrument', '-w', '-r',
  'dev.modmind.test/dev.modmind.mobile.RemoteJobNotificationTest'], { windowsHide: true })
let output = ''
child.stdout.on('data', chunk => { output += chunk })
child.stderr.on('data', chunk => { output += chunk })
const stopped = new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject) })
try {
  const deadline = Date.now() + 60000
  while (!output.includes('notificationReady=') && child.exitCode === null && Date.now() < deadline) await delay(200)
  assert.match(output, /notificationReady=[a-z0-9]+/)
  shell('cmd', 'statusbar', 'expand-notifications')
  let tapped = false
  for (let attempt = 0; attempt < 5 && !tapped; attempt++) {
    await delay(500)
    shell('uiautomator', 'dump', '/data/local/tmp/modmind-notification-test.xml')
    const xml = shell('cat', '/data/local/tmp/modmind-notification-test.xml')
    const row = xml.match(/<node\b[^>]*\btext="电脑任务已完成"[^>]*>/)?.[0]
    const bounds = row?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
    if (!bounds) continue
    const [, left, top, right, bottom] = bounds.map(Number)
    shell('input', 'tap', String((left + right) >> 1), String((top + bottom) >> 1))
    tapped = true
  }
  assert.ok(tapped, 'System notification was not visible')
  await stopped
  assert.match(output, /system notification, tap destination and deduplication passed/, output)
  console.log('PASS Android system shade notification, tap destination and deduplication')
} finally {
  if (child.exitCode === null) child.kill()
}
