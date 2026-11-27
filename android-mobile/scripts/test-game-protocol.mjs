import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

assert.ok(process.argv.includes('--accept-eula'), 'Pass --accept-eula after accepting https://www.minecraft.net/eula for the disposable test server')
const legacy = process.argv.includes('--763')
const version = legacy ? '1.20.1' : '1.21.1'
const protocolVersion = legacy ? 763 : 767
const core = process.env[legacy ? 'MODMIND_TEST_SERVER_JAR_1201' : 'MODMIND_TEST_SERVER_JAR']
  ?? path.resolve(import.meta.dirname, '../test-results/b00/downloads/server-' + version + '.jar')
const java = process.env.MODMIND_TEST_JAVA_HOME ? path.join(process.env.MODMIND_TEST_JAVA_HOME, 'bin', 'java') : 'java'
const bytes = await fs.readFile(core)
assert.equal(bytes.length, legacy ? 47791053 : 51627615)
assert.equal(createHash('sha1').update(bytes).digest('hex'), legacy ? '84194a2f286ef7c14ed7ce0090dba59902951553' : '59353fb40c36d304f2035d51e7d6e6baa98dc05c')
const temp = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temp, 'modmind-protocol-'))
const log = []

const vendor = new URL('../vendor/game-protocol/', import.meta.url)
const probeFile = fileURLToPath(new URL('probe.cjs', vendor))
const manifest = JSON.parse(await fs.readFile(new URL('manifest.json', vendor), 'utf8'))
const probeBytes = await fs.readFile(probeFile)
assert.equal(probeBytes.length, manifest.bytes)
assert.equal(createHash('sha256').update(probeBytes).digest('hex'), manifest.sha256)
console.log(JSON.stringify({ bundleBytes: probeBytes.length, gzipBytes: gzipSync(probeBytes).length }))
const probe = createRequire(import.meta.url)(probeFile)

async function until(read, label, signal, timeout = 15000) {
  const deadline = performance.now() + timeout
  while (performance.now() < deadline) {
    signal.throwIfAborted()
    const value = read()
    if (value !== undefined) return value
    await delay(25, undefined, { signal })
  }
  throw Error(`Timed out ${label}: ${log.slice(-12).join('\n')}`)
}

async function verifyProbe({ Client, nameToMcOfflineUUID, installers }) {
  const fixtureName = 'MMProbe_' + randomBytes(4).toString('hex')
  const listener = net.createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  listener.close()
  await once(listener, 'close')
  const world = await fs.mkdtemp(path.join(root, 'isolated-'))
  await fs.writeFile(path.join(world, 'eula.txt'), 'eula=true\n')
  await fs.writeFile(path.join(world, 'whitelist.json'), JSON.stringify([{ uuid: nameToMcOfflineUUID(fixtureName), name: fixtureName }]))
  await fs.writeFile(path.join(world, 'server.properties'), [
    'server-ip=127.0.0.1', `server-port=${port}`, 'online-mode=false', 'enforce-secure-profile=false',
    'white-list=true', 'enforce-whitelist=true', 'max-players=1', 'enable-rcon=false', 'enable-query=false', 'enable-status=false',
    'view-distance=2', 'simulation-distance=3', 'spawn-protection=0', 'generate-structures=false', 'level-type=minecraft\\:flat', 'gamemode=creative', '',
  ].join('\n'))
  const selector = process.platform === 'win32' ? [
    '-Djava.nio.channels.spi.SelectorProvider=sun.nio.ch.WindowsSelectorProvider',
    `-Djdk.net.unixdomain.tmpdir=${process.env.MODMIND_TEST_JAVA_SOCKET_TMP ?? temp}`,
  ] : []
  const server = spawn(java, [...selector,
    '-Dminecraft.api.env=local', '-Dminecraft.api.session.host=http://127.0.0.1:1', '-Dminecraft.api.services.host=http://127.0.0.1:1',
    ...(legacy ? ['-Dminecraft.api.auth.host=http://127.0.0.1:1', '-Dminecraft.api.account.host=http://127.0.0.1:1'] : []),
    '-Xms256m', '-Xmx1200m', '-XX:ActiveProcessorCount=2', '-jar', path.resolve(core), 'nogui'], { cwd: world, windowsHide: true })
  const exit = once(server, 'exit')
  const stopped = new AbortController()
  exit.then(([code]) => stopped.abort(Error(`Java exited ${code}: ${log.slice(-40).join('\n')}`)), error => stopped.abort(error))
  for (const stream of [server.stdout, server.stderr]) readline.createInterface({ input: stream }).on('line', line => log.push(line))
  server.stdin.on('error', () => {})
  const wait = (read, label, timeout) => until(read, label, stopped.signal, timeout)
  let client
  try {
    await wait(() => log.find(line => /Done \(/.test(line)), 'server startup', 120000)
    const environment = log.find(line => line.includes('Environment:'))
    assert.ok(environment, log.slice(0, 15).join('\n'))
    assert.equal(environment.split('http://127.0.0.1:1').length - 1, legacy ? 4 : 2, environment)
    assert.ok(!environment.includes('https://'), environment)
    const command = (text, match) => {
      const offset = log.length
      server.stdin.write(`${text}\n`)
      return wait(() => log.slice(offset).find(line => match.test(line)), text)
    }
    const empty = /There are 0 of a max of 1 players online/
    await command('list', empty)
    const start = performance.now()
    client = new Client(false, version, undefined, true)
    client.username = fixtureName
    client.uuid = nameToMcOfflineUUID(fixtureName)
    const options = { host: '127.0.0.1', port, protocolVersion, clientSettings: { viewDistance: 2, skinParts: 0, enableServerListing: false } }
    for (const install of installers) install(client, options)
    const observed = { login: false, configuration: false, position: false, chunk: null, packets: 0, joined: false, world: null, error: null }
    client.on('error', error => { observed.error = error })
    client.on('success', packet => { observed.login = packet.username === fixtureName && packet.uuid === client.uuid })
    client.on('finish_configuration', () => { observed.configuration = true })
    client.on('login', packet => { observed.world = legacy ? packet.worldName : packet.worldState.name })
    client.on('position', packet => { observed.position = true; client.write('teleport_confirm', { teleportId: packet.teleportId }) })
    client.on('chunk_batch_finished', () => client.write('chunk_batch_received', { chunksPerTick: 2 }))
    client.on('map_chunk', packet => {
      if (!observed.chunk && Number.isInteger(packet.x) && Number.isInteger(packet.z) && Buffer.isBuffer(packet.chunkData) && packet.chunkData.length) {
        observed.chunk = { x: packet.x, z: packet.z, bytes: packet.chunkData.length }
      }
    })
    client.on('playerJoin', () => { observed.joined = true })
    client.on('packet', () => { observed.packets++ })
    client.setSocket(net.connect(port, '127.0.0.1'))
    await wait(() => {
      if (observed.error) throw observed.error
      if (observed.login && observed.joined && observed.position && observed.chunk && observed.world && (legacy || observed.configuration)) return true
    }, 'PLAY, position and chunk')
    const playReadyMs = Math.round(performance.now() - start)
    assert.equal(client.state, 'play')
    assert.equal(observed.configuration, !legacy)
    assert.equal(observed.world, 'minecraft:overworld')
    await command('list', new RegExp(`There are 1 of a max of 1 players online: ${fixtureName}`))
    const readPos = async () => {
      const line = await command(`data get entity ${fixtureName} Pos`, /has the following entity data:/)
      const match = line.match(/\[(-?[0-9.]+)d, (-?[0-9.]+)d, (-?[0-9.]+)d\]/)
      assert.ok(match, line)
      return match.slice(1).map(Number)
    }
    const before = await readPos()
    const moveX = before[0] + 0.35
    client.write('position', { x: moveX, y: before[1], z: before[2], onGround: false })
    let after = before
    for (let count = 0; count < 10 && after[0] === before[0]; count++) {
      await delay(50)
      after = await readPos()
    }
    assert.ok(Math.abs(after[0] - moveX) < 0.001, `Before ${before}, after ${after}, expected ${moveX}`)
    client.end()
    await wait(() => log.find(line => line.includes(`${fixtureName} left the game`)), 'server-observed leave')
    await command('list', empty)
    console.log(JSON.stringify({ result: 'PASS', version, protocol: protocolVersion, login: observed.login,
      configuration: legacy ? 'not_applicable' : true, play: observed.joined, world: observed.world, playReadyMs,
      packets: observed.packets, chunk: observed.chunk, roster: [0, 1, 0], before, after, environment }))
  } finally {
    client?.socket?.destroy()
    if (server.exitCode === null && server.pid) {
      server.stdin.write('stop\n')
      const fallback = setTimeout(() => server.kill(), 12000)
      try { await exit } finally { clearTimeout(fallback) }
    }
  }
}

try {
  await verifyProbe(probe)
} finally {
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temp)
  assert.ok(path.basename(resolved).startsWith('modmind-protocol-'))
  await fs.rm(resolved, { recursive: true, force: true })
}
