// Node 24. Run on Linux to exercise real /proc and processes. Windows runs the schema tests.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { gradleOwnerEnvironment, parseProcessIdentity, reapInterruptedBuilds } from '../backend/buildProcessRecovery.ts'
import { readRuntimeRecovery } from '../backend/runtimeRecovery.ts'

const filename = fileURLToPath(import.meta.url)
const childMode = process.argv[2] === '--owner'
const pidAlive = async pid => {
  try { return !['Z', 'X'].includes(parseProcessIdentity(await fs.readFile('/proc/' + pid + '/stat', 'utf8')).state) }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return false; throw error }
}
const sleep = ['-e', 'setInterval(() => {}, 1000)']
if (childMode) {
  const ownership = await gradleOwnerEnvironment(process.argv[3])
  assert.equal(Object.keys(ownership).length, 1)
  const children = Array.from({ length: 2 }, () => spawn(process.execPath, sleep, {
    env: { ...process.env, ...ownership }, detached: true, stdio: 'ignore'
  }))
  await Promise.all(children.map(child => once(child, 'spawn')))
  console.log(JSON.stringify(children.map(child => child.pid)))
  await new Promise(resolve => setTimeout(resolve, 60_000))
  for (const child of children) child.kill('SIGKILL')
} else {
  const now = Date.now()
  const at = (ago = 0) => now - ago
  const from = new Date(at(10_000)).toISOString()
  const to = new Date(at()).toISOString()
  const temporary = await fs.realpath(os.tmpdir())
  const root = await fs.mkdtemp(path.join(temporary, 'modmind-recovery-test-'))
  const file = path.join(root, 'runtime-recovery.json')
  try {
    assert.deepEqual(await readRuntimeRecovery(root, from, to), { available: false })
    await fs.writeFile(file, JSON.stringify({ version: 1, apiLevel: 35, systemExitHistory: true, lowMemoryKillReportSupported: false, events: [
      { startedAt: at(5000), observedAt: at(4800), appExit: { timestamp: at(4900), reason: 10, status: 9, description: 'secret' } },
      { startedAt: at(4800), observedAt: at(4600), appExit: { timestamp: at(4700), reason: 3, status: 9 } },
      { startedAt: at(4600), observedAt: at(4400), appExit: { timestamp: at(4500), reason: 2, status: 9 } },
      { startedAt: at(4400), observedAt: at(4200), appExit: { timestamp: at(4300), reason: 4, status: 0 } },
      { startedAt: at(4200), observedAt: at(4000), backendExit: { timestamp: at(4100), code: 137 }, appExit: { timestamp: at(9999), reason: 3, status: 9 } },
      { startedAt: at(4000), observedAt: at(3800), userStopAt: at(3900), backendExit: { timestamp: at(3850), code: 0 } },
      { startedAt: at(3800), observedAt: at(3600), backendStartedAt: at(3700) }
    ] }))
    const report = await readRuntimeRecovery(root, from, to)
    assert.deepEqual(report.events.map(event => event.appExit?.category ?? event.source),
      ['system-user-request', 'system-low-memory', 'signalled', 'java-crash', 'backend-exit', 'explicit-service-stop', 'unavailable'])
    assert.equal(report.events[4].backendExit.code, 137)
    assert.equal(report.events[5].backendExit.code, 0)
    assert.equal(report.lowMemoryKillReportSupported, false)
    assert.ok(!JSON.stringify(report).includes('secret'))
    assert.equal((await readRuntimeRecovery(root, new Date(at(3650)).toISOString(), to)).events.length, 1)
    await fs.writeFile(file, Buffer.alloc(8193))
    assert.deepEqual(await readRuntimeRecovery(root, from, to), { available: false })
    console.log('PASS bounded, time-scoped diagnostics distinguish supplied Android reason, raw child exit, explicit stop and unknown')
  } finally {
    const resolved = await fs.realpath(root)
    assert.equal(path.dirname(resolved), temporary)
    assert.ok(path.basename(resolved).startsWith('modmind-recovery-test-'))
    await fs.rm(resolved, { recursive: true, force: true })
  }

  if (process.platform !== 'linux') {
    const id = randomUUID()
    assert.deepEqual(await gradleOwnerEnvironment(id), {})
    assert.deepEqual((await reapInterruptedBuilds([id])).get(id), { state: 'unavailable', found: 0, reaped: 0 })
    console.log('SKIP actual Linux process restart test on ' + process.platform)
  } else {
    const id = randomUUID(), otherId = randomUUID()
    const owner = spawn(process.execPath, [filename, '--owner', id], { stdio: ['ignore', 'pipe', 'inherit'] })
    const ownerExit = once(owner, 'exit')
    const lineReader = readline.createInterface({ input: owner.stdout })
    const different = spawn(process.execPath, sleep, {
      env: { ...process.env, ...await gradleOwnerEnvironment(otherId) }, stdio: 'ignore'
    })
    let observed = []
    try {
      const lines = lineReader[Symbol.asyncIterator]()
      const line = await lines.next()
      assert.ok(line.value, 'Owner did not publish fixture child PIDs')
      const pids = JSON.parse(line.value)
      observed = await Promise.all(pids.map(async pid => ({ pid, ...parseProcessIdentity(await fs.readFile('/proc/' + pid + '/stat', 'utf8')) })))
      const whileLive = (await reapInterruptedBuilds([id])).get(id)
      assert.deepEqual(whileLive, { state: 'incomplete', found: 2, reaped: 0 })
      assert.ok((await Promise.all(pids.map(pidAlive))).every(Boolean))
      assert.ok(await pidAlive(different.pid))
      owner.kill('SIGKILL')
      assert.equal((await ownerExit)[1], 'SIGKILL')
      assert.ok((await Promise.all(pids.map(pidAlive))).every(Boolean), 'Fixture children must survive abrupt owner exit')
      const after = (await reapInterruptedBuilds([id])).get(id)
      assert.equal(after.found, 2)
      assert.equal(after.reaped, 2)
      assert.ok(['reaped', 'incomplete'].includes(after.state))
      assert.ok(!(await Promise.all(pids.map(pidAlive))).some(Boolean))
      assert.ok(await pidAlive(different.pid), 'Other task must survive scoped recovery')
      const repeated = (await reapInterruptedBuilds([id])).get(id)
      assert.equal(repeated.found, 0)
      assert.equal(repeated.reaped, 0)
      assert.ok(['none', 'incomplete'].includes(repeated.state))
      console.log('PASS real Linux SIGKILL of fixture owner, both residual processes reaped, live owner and other task protected; scan=' + after.state)
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL')
      if (different.exitCode === null && different.signalCode === null) different.kill('SIGKILL')
      lineReader.close()
      for (const { pid, startTicks } of observed) {
        const current = await fs.readFile('/proc/' + pid + '/stat', 'utf8').then(parseProcessIdentity, () => undefined)
        if (current?.startTicks === startTicks && current.state !== 'Z') {
          try { process.kill(pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
        }
      }
    }
  }
}
