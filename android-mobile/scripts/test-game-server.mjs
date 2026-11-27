import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import fs from 'node:fs/promises'
import { createServer } from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { fabricFixture } from './fixtures/game-server-fabric.mjs'

const mobile = path.resolve(import.meta.dirname, '..')
const core = process.env.MODMIND_TEST_SERVER_JAR ?? path.join(mobile, 'test-results/b00/downloads/server-1.21.1.jar')
const javaHome = process.env.MODMIND_TEST_JAVA_HOME
const fabric = process.argv.includes('--fabric')
const androidProfile = process.argv.includes('--android-profile')
assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to a local Java 21 installation')
assert.match(spawnSync(path.join(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'), ['-version'], { encoding: 'utf8' }).stderr ?? '', /version "21[."]/)

const temporary = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temporary, 'modmind-game-server-'))
const outfile = path.join(root, 'server-test.mjs')
await build({ stdin: { contents: 'export { MobileGameServer } from "./gameServer"; export { MobileTestMatrix } from "./testMatrix"; export { httpTransport, setNetworkProxy } from "../../src/main/networkRequest";', resolveDir: path.join(mobile, 'backend') },
  bundle: true, platform: 'node', format: 'esm', outfile, external: ['electron'],
  banner: { js: `import { createRequire as __testRequire } from 'node:module'; const require = __testRequire(${JSON.stringify(import.meta.url)})` } })
const { MobileGameServer, MobileTestMatrix, httpTransport, setNetworkProxy } = await import(pathToFileURL(outfile).href)
const project = id => ({ id, path: path.join(root, id), minecraftVersion: '1.21.1', loader: 'fabric' })
const first = project(randomUUID())
const second = project(randomUUID())
const workspace = {
  options: { root, javaHome },
  taskList: () => ({ tasks: [] }),
  async project(id) {
    const candidate = [first, second].find(entry => entry.id === id)
    if (!candidate) throw Error('project does not exist')
    return candidate
  }
}
let available = true
let enoughStorage = true
const service = new MobileGameServer(workspace, {
  ...(androidProfile ? { androidRuntime: true } : {}),
  canStart: () => available,
  checkResources: async () => { if (!enoughStorage) throw Error('fixture resource limit') }
})
const matrix = new MobileTestMatrix(workspace, service)
const serverEvidence = async id => (await matrix.state(id)).rows.find(row => row.target === 'dedicated-server')
const report = value => console.log('PASS ' + value)
const eula = { acceptEula: true }
const waitFor = async (id, stage) => {
  const deadline = Date.now() + 130_000
  do {
    const state = await service.state(id)
    if (state.stage === stage) return state
    assert.notEqual(state.stage, 'error', state.message + '\n' + state.logs.slice(-12).map(entry => entry.text).join('\n'))
    await delay(100)
  } while (Date.now() < deadline)
  assert.fail('Timed out waiting for ' + stage)
}
const canConnect = port => new Promise(resolve => {
  const socket = net.connect(port, '127.0.0.1')
  const finish = value => { socket.destroy(); resolve(value) }
  socket.once('connect', () => finish(true))
  socket.once('error', () => finish(false))
  socket.setTimeout(1500, () => finish(false))
})

async function exerciseFabric() {
  const profile = () => service.profiles(first.id).then(values => values.find(value => value.profile === 'fabric'))
  const preparation = await profile()
  assert.ok(preparation.loaderBytes > 4_000_000)
  assert.equal(preparation.java.processors, androidProfile ? 1 : 2)
  assert.equal(preparation.java.compilerThreads, androidProfile ? 1 : undefined)
  const proxy = createServer()
  const sockets = new Set()
  let tunnels = 0
  proxy.on('connect', (request, client, head) => {
    if (request.url !== 'maven.fabricmc.net:443') { client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const upstream = net.connect(443, 'maven.fabricmc.net')
    sockets.add(client)
    sockets.add(upstream)
    client.on('error', () => upstream.destroy())
    upstream.on('error', () => client.destroy())
    upstream.once('connect', () => {
      tunnels++
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  setNetworkProxy('http://127.0.0.1:' + proxy.address().port)
  try { await service.prepareFabric(first.id) }
  finally {
    setNetworkProxy('')
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => proxy.close(resolve))
  }
  assert.ok(tunnels > 0)
  report('all fixed Fabric Maven components downloaded with SHA-256 through real configured CONNECT proxy')
  assert.equal((await profile()).loaderBytes, 0)
  const cache = path.join(root, 'game-server', 'fabric-0.19.3')
  const loader = path.join(cache, 'fabric-loader-0.19.3.jar')
  const fixture = path.join(root, 'fabric-fixture')
  const mods = path.join(first.path, 'mods')
  await fs.mkdir(mods)
  const mod = path.join(mods, 'fixture.jar')
  const jar = await fabricFixture(fixture, loader)
  await jar(mod)
  const original = await fs.readFile(mod)
  const draft = { name: 'Fabric proof', profile: 'fabric', dataPack: 'pack', dependencies: [{ path: 'mods/fixture.jar' }], steps: [
    { command: 'scoreboard players get #fixture modmind', expect: ['#fixture has 42 [modmind]'] },
    { command: 'say MODMIND_FABRIC_COMMAND_OK', expect: ['MODMIND_FABRIC_COMMAND_OK'] }
  ] }
  const save = (revision, value = draft) => service.saveScenario(first.id, { revision, draft: value })
  const saved = await save(null)
  assert.equal(saved.draft.dependencies[0].sha256, createHash('sha256').update(original).digest('hex'))
  assert.match(saved.draft.dataPackSha256, /^[a-f0-9]{64}$/)
  assert.deepEqual(await service.scenarioDraft(first.id), saved)
  assert.equal(await service.scenarioDraft(second.id), null)
  await assert.rejects(save(null), /草稿已改变/)
  await assert.rejects(save(saved.revision, { ...draft, dependencies: [{ path: '../mods/fixture.jar' }] }), /不能移动/)
  await assert.rejects(service.reserveIsolated(first.id, { ...eula, revision: saved.revision }), /信任/)
  const reserve = (revision = saved.revision) => service.reserveIsolated(first.id, { ...eula, revision, trustDependencies: true })
  const run = async (revision, signal = AbortSignal.timeout(150000)) => (await reserve(revision)).complete(signal, () => {})
  await fs.writeFile(mod, Buffer.alloc(original.length))
  await assert.rejects(run(), /依赖 JAR 校验失败/)
  assert.equal(service.busy, false)
  await fs.writeFile(mod, original)
  const mcmeta = path.join(first.path, 'pack', 'pack.mcmeta')
  const originalMeta = await fs.readFile(mcmeta)
  await fs.appendFile(mcmeta, '\n')
  await assert.rejects(run(), /数据包已改变/)
  await fs.writeFile(mcmeta, originalMeta)
  const network = httpTransport.request
  httpTransport.request = () => { throw Error('cached profile should not download anything') }
  try {
    const started = await reserve()
    assert.equal((await service.state(first.id)).profile, 'fabric')
    await assert.rejects(service.reserveIsolated(first.id, { ...eula, revision: saved.revision, trustDependencies: true }), /已有服务端/)
    const completed = await started.complete(AbortSignal.timeout(150000), () => {})
    assert.equal(completed.revision, saved.revision)
    assert.equal(completed.cleaned, true)
    assert.equal(completed.passed, true, JSON.stringify(completed))
    assert.equal(completed.steps.length, 2)
    const stopped = await service.state(first.id)
    assert.equal(stopped.stage, 'stopped')
    assert.ok(stopped.readyAt)
    console.log(JSON.stringify({ fabricStartMs: Date.parse(stopped.readyAt) - Date.parse(stopped.startedAt), java: preparation.java }))
    assert.ok(stopped.logs.some(line => line.text.includes('MODMIND_FABRIC_INITIALIZER_OK')), stopped.logs.map(line => line.text).join('\n'))
    assert.equal(await canConnect(stopped.port), false)
    await assert.rejects(fs.stat(path.join(root, 'game-server', 'session-' + started.sessionId)), { code: 'ENOENT' })
    report('real Fabric 0.19.3 Java 21 initializer, pinned cache offline, isolated data pack and fenced steps')
    await jar(mod, '999.0.0')
    const incompatible = await save(saved.revision)
    await assert.rejects(run(incompatible.revision), /就绪前退出/)
    const failure = await service.state(first.id)
    assert.match(failure.logs.map(line => line.text).join('\n'), /999\.0\.0/)
    assert.equal(failure.readyAt, undefined)
    const controller = new AbortController()
    const cancel = await reserve(incompatible.revision)
    controller.abort(Error('cancelled'))
    await assert.rejects(cancel.complete(controller.signal, () => {}), /aborted|cancelled/)
    assert.equal(service.busy, false)
    await assert.rejects(fs.stat(path.join(root, 'game-server', 'session-' + cancel.sessionId)), { code: 'ENOENT' })
    report('stale scenarios and changed files refused, impossible Fabric dependency and cancellation clean only own instance')
  } finally { httpTransport.request = network }
}

try {
  await Promise.all([fs.mkdir(first.path), fs.mkdir(second.path)])
  await service.initialize()
  const network = httpTransport.request
  try {
    const controller = new AbortController()
    let entered
    const requested = new Promise(resolve => { entered = resolve })
    httpTransport.request = (_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      entered()
    })
    const aborted = service.prepareOfficial(first.id, controller.signal)
    await requested
    controller.abort(Error('fixture explicit abort'))
    await assert.rejects(aborted, /fixture explicit abort/)
    assert.ok(!await fs.stat(path.join(root, 'game-server', 'server-1.21.1.jar.pending')).then(() => true, () => false))
    httpTransport.request = async () => { throw Object.assign(Error('resolver private text'), { code: 'ENOTFOUND' }) }
    await assert.rejects(service.prepareOfficial(first.id), /域名解析失败/)
    httpTransport.request = async (url, options) => {
      assert.match(url, /^https:\/\/piston-data\.mojang\.com\//)
      await assert.rejects(async () => options.validateUrl(new URL('https://redirect.invalid/server.jar'), new URL(url)), /重定向/)
      return { ok: true, statusCode: 200, headers: { get: () => null }, body: createReadStream(core) }
    }
    assert.equal((await service.prepareOfficial(first.id)).core.source, 'official')
  } finally { httpTransport.request = network }
  report('official transport bound to pinned HTTPS, cancellation and sanitized DNS failure, exact verified stream')
  await fs.copyFile(core, path.join(first.path, 'server.jar'))
  await fs.writeFile(path.join(first.path, 'wrong.jar'), 'bad JAR')
  assert.throws(() => service.prepare(first.id, { file: '../server.jar' }))
  await assert.rejects(service.prepare(second.id, { file: 'server.jar' }), /ENOENT/)
  await assert.rejects(service.prepare(first.id, { file: 'wrong.jar' }), /核心文件不完整/)
  const uploaded = await service.importCore(second.id, { name: 'official-server.jar', stream: createReadStream(core) })
  assert.equal(uploaded.core.fileName, 'official-server.jar')
  assert.deepEqual(await fs.readdir(second.path), [])
  const invalidBytes = function* () {
    const chunk = Buffer.alloc(1024 * 1024)
    for (let remaining = uploaded.core.bytes; remaining > 0; remaining -= chunk.length) yield chunk.subarray(0, remaining)
  }
  await assert.rejects(service.importCore(second.id, { name: 'another.jar', stream: Readable.from(invalidBytes()) }), /校验失败/)
  assert.equal((await service.state(second.id)).core.fileName, 'official-server.jar')
  const verified = await service.prepare(first.id, { file: 'server.jar' })
  assert.equal(verified.core.source, 'file')
  assert.equal(verified.core.bytes, 51_627_615)
  httpTransport.request = () => { throw Error('verified cache must be usable without another download') }
  try { assert.equal((await service.prepareOfficial(second.id)).core.source, 'official') }
  finally { httpTransport.request = network }
  report('streamed and project-scoped core imports, hash and size checks, verified cache reuse')

  await assert.rejects(service.start(first.id, { acceptEula: false }), /EULA/)
  available = false
  await assert.rejects(service.start(first.id, eula), /构建/)
  available = true
  enoughStorage = false
  const failed = await service.start(first.id, eula)
  const failure = await waitFor(first.id, 'error')
  assert.equal(failure.sessionId, failed.sessionId)
  assert.match(failure.message, /fixture resource limit/)
  await service.stop(first.id, failed.sessionId)
  assert.ok((await service.state(first.id)).endedAt)
  enoughStorage = true
  report('EULA and heavy-job gate, durable resource refusal')

  const pack = path.join(first.path, 'pack')
  const functions = path.join(pack, 'data', 'fixture', 'function')
  const tags = path.join(pack, 'data', 'minecraft', 'tags', 'function')
  await fs.mkdir(functions, { recursive: true })
  await fs.mkdir(tags, { recursive: true })
  await fs.writeFile(path.join(pack, 'pack.mcmeta'), JSON.stringify({ pack: { pack_format: 48, description: 'ModMind dedicated server test' } }))
  await fs.writeFile(path.join(functions, 'load.mcfunction'), 'scoreboard objectives add modmind dummy\nscoreboard players set #fixture modmind 42\n')
  await fs.writeFile(path.join(tags, 'load.json'), JSON.stringify({ values: ['fixture:load'] }))
  const accepted = await service.start(first.id, { ...eula, dataPack: 'pack' })
  assert.equal(accepted.stage, 'preparing')
  const state = await waitFor(first.id, 'running')
  assert.equal(state.address, '127.0.0.1:' + state.port)
  assert.equal(state.sessionId, accepted.sessionId)
  assert.equal(state.dataPack, 'pack')
  assert.ok(state.readyAt)
  assert.ok(await canConnect(state.port))
  assert.equal((await serverEvidence(first.id)).status, 'observed')
  assert.equal((await serverEvidence(second.id)).status, 'not_run')
  const isolated = await service.state(second.id)
  assert.equal(isolated.stage, 'idle')
  assert.equal(isolated.sessionId, undefined)
  await assert.rejects(service.start(second.id, eula), /已有服务端/)
  await assert.rejects(service.stop(second.id, state.sessionId), /当前项目/)
  await assert.rejects(service.command(first.id, { sessionId: randomUUID(), command: 'list' }), /会话已变更/)
  await assert.rejects(service.clearProject(first.id), /先结束/)
  await service.clearProject(second.id)
  assert.equal((await service.state(second.id)).core, undefined)
  assert.equal((await service.state(first.id)).core.sha256, verified.core.sha256)
  report('real Java 21 readiness, reachable loopback, project and session isolation')

  const observationScope = { sessionId: state.sessionId, entityType: 'minecraft:armor_stand' }
  await assert.rejects(service.observeWorld(second.id, observationScope), /当前项目/)
  await assert.rejects(service.observeWorld(first.id, { ...observationScope, sessionId: randomUUID() }), /会话已变更/)
  await assert.rejects(service.observeWorld(first.id, { ...observationScope, entityType: 'minecraft:pig]\nsay injected' }), /实体 ID/)
  await assert.rejects(service.observeWorld(first.id, observationScope, AbortSignal.abort(Error('observation cancelled'))), /observation cancelled/)
  const controller = new AbortController()
  const cancelled = assert.rejects(service.observeWorld(first.id, observationScope, controller.signal),
    error => (error.cause ?? error).message === 'in-flight observation cancelled')
  await Promise.all([cancelled, (async () => {
    const deadline = Date.now() + 3000
    try {
      do {
        const logs = (await service.state(first.id)).logs
        if (logs.some(line => /Found no elements matching MODMIND_.+_BEGIN$/.test(line.text))) {
          await assert.rejects(service.observeWorld(first.id, observationScope), /正在执行/)
          return
        }
        await delay(5)
      } while (Date.now() < deadline)
      assert.fail('The real server did not acknowledge the observation start')
    } finally { controller.abort(Error('in-flight observation cancelled')) }
  })()])
  const before = await service.observeWorld(first.id, observationScope)
  assert.equal(before.source, 'dedicated-server-console')
  assert.equal(before.world.dimension, 'minecraft:overworld')
  assert.equal(before.world.difficulty, 'easy')
  assert.deepEqual(before.players, { online: 0, max: 1, names: [] })
  assert.equal(before.entities.count, 0)
  const summon = await service.command(first.id, { sessionId: state.sessionId, command: 'summon minecraft:armor_stand ~ ~ ~ {Marker:1b,NoGravity:1b,Tags:["modmind_observe"]}', expect: ['Summoned new Armor Stand'] })
  assert.ok(summon.passed, JSON.stringify(summon))
  const after = await service.observeWorld(first.id, observationScope)
  assert.equal(after.entities.count, 1, JSON.stringify(after.evidence.entities))
  assert.equal(after.entities.radiusBlocks, 64)
  assert.equal(after.entities.type, 'minecraft:armor_stand')
  assert.ok(after.world.gameTimeTicks >= before.world.gameTimeTicks)
  assert.ok(after.firstSeq > summon.lastSeq && after.firstSeq > before.lastSeq)
  assert.ok(Object.values(after.evidence).every(line => line.seq >= after.firstSeq && line.seq < after.lastSeq))
  const observed = await service.state(first.id)
  assert.deepEqual(observed.lastObservation, after)
  assert.deepEqual(observed.lastScenario.steps[0], summon)
  assert.ok(observed.logs.filter(line => line.seq >= after.firstSeq && line.seq <= after.lastSeq)
    .filter(line => line.text.includes('MODMIND_')).every(line => line.text.includes('Found no elements matching')))
  report('real dedicated world time, empty roster and live armor stand change, private readback fenced to the current session')

  const result = await service.scenario(first.id, { sessionId: state.sessionId, steps: [
    { command: 'scoreboard players get #fixture modmind', expect: ['#fixture has 42 [modmind]'] },
    { command: 'scoreboard players add #fixture modmind 1', expect: ['now 43'] },
    { command: 'scoreboard players get #fixture modmind', expect: ['#fixture has 43 [modmind]'] }
  ] })
  assert.equal(result.passed, true, JSON.stringify(result))
  assert.ok(result.steps.every((step, index) => index === 0 || step.firstSeq > result.steps[index - 1].lastSeq))
  const rejected = await service.command(first.id, { command: 'modmind_this_is_an_invalid_command' })
  assert.equal(rejected.passed, false)
  const missing = await service.command(first.id, { command: 'list', expect: ['fixture_assertion_absent'], timeoutMs: 500 })
  assert.deepEqual(missing.missing, ['fixture_assertion_absent'])
  assert.equal(missing.passed, false)
  report('real data-pack load, fenced scenario, command refusal and assertion timeout')

  const stopped = await service.stop(first.id, state.sessionId)
  assert.equal(stopped.stage, 'stopped')
  assert.ok(stopped.endedAt)
  assert.equal((await serverEvidence(first.id)).reference.id, state.sessionId)
  assert.ok(stopped.readyAt)
  assert.deepEqual(stopped.lastObservation, after)
  assert.equal(await canConnect(state.port), false)
  await assert.rejects(fs.stat(path.join(root, 'game-server', 'session-' + state.sessionId)), { code: 'ENOENT' })
  const restarted = await service.restart(first.id, { ...eula, sessionId: state.sessionId, dataPack: 'pack' })
  assert.notEqual(restarted.sessionId, state.sessionId)
  await assert.rejects(service.stop(first.id, state.sessionId), /已变更/)
  const fresh = await waitFor(first.id, 'running')
  assert.equal(fresh.lastObservation, undefined)
  const counter = await service.command(first.id, { command: 'scoreboard players get #fixture modmind', expect: ['#fixture has 42 [modmind]'] })
  assert.equal(counter.passed, true, JSON.stringify(counter))
  if (fabric) {
    await service.stop(first.id, fresh.sessionId)
    await exerciseFabric()
  }
  await service.dispose()
  assert.equal(await canConnect(fresh.port), false)
  await assert.rejects(service.start(first.id, eula), /正在关闭/)
  report('graceful stop, isolated restart, stale stop refusal and shutdown cleanup')
} finally {
  await service.dispose()
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temporary)
  assert.ok(path.basename(resolved).startsWith('modmind-game-server-'))
  await fs.rm(resolved, { recursive: true, force: true })
}
