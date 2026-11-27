import { createHash, randomBytes } from 'node:crypto'
import type { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import manifest from '../vendor/game-protocol/manifest.json'
import type { MobileProtocolEvidence, MobileProtocolProfile, MobileProtocolReport, MobileServerObservation, MobileServerStepResult } from '../shared/gameServer'

interface ProtocolClient extends EventEmitter {
  username: string
  uuid: string
  setSocket(socket: net.Socket): void
  end(): void
  write(name: string, packet: Record<string, number | boolean>): void
}

interface ProtocolModule {
  Client: new (isServer: boolean, version: string, options: undefined, hideErrors: boolean) => ProtocolClient
  nameToMcOfflineUUID(name: string): string
  installers: ((client: ProtocolClient, options: {
    host: string; port: number; protocolVersion: number
    clientSettings: { viewDistance: number; skinParts: number; enableServerListing: boolean }
  }) => void)[]
}

const loopbackAuthUrl = 'http://127.0.0.1:1'
export function protocolAuthArguments(profile: MobileProtocolProfile) {
  const hosts = profile.protocol === 763 ? ['auth', 'account', 'session', 'services'] : ['session', 'services']
  return ['-Dminecraft.api.env=local', ...hosts.map(host => '-Dminecraft.api.' + host + '.host=' + loopbackAuthUrl)]
}

export function isLocalProtocolAuth(line: string, profile: MobileProtocolProfile) {
  const legacy = `authHost='${loopbackAuthUrl}', accountsHost='${loopbackAuthUrl}', sessionHost='${loopbackAuthUrl}', servicesHost='${loopbackAuthUrl}', name='properties'`
  const modern = `Environment[sessionHost=${loopbackAuthUrl}, servicesHost=${loopbackAuthUrl}, name=properties]`
  return line.endsWith('Environment: ' + (profile.protocol === 763 ? legacy : modern))
}

export async function prepareProtocolIdentity(profile: MobileProtocolProfile, file?: string) {
  if (!file) throw Error('当前运行包缺少协议探针')
  const bytes = await readFile(file).catch(() => { throw Error('当前运行包缺少协议探针') })
  if (bytes.length !== manifest.bytes || createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw Error('协议探针完整性校验失败')
  }
  const module: ProtocolModule = createRequire(import.meta.url)(file)
  const name = 'MMProbe_' + randomBytes(4).toString('hex')
  return { module, profile, name, uuid: module.nameToMcOfflineUUID(name) }
}

type Identity = Awaited<ReturnType<typeof prepareProtocolIdentity>>
type ConsoleRead = (command: string, signal: AbortSignal) => Promise<MobileServerStepResult>
type ObserveWorld = (player: string, signal: AbortSignal) => Promise<MobileServerObservation>

const positionLine = /has the following entity data: \[(-?[0-9.]+)d, (-?[0-9.]+)d, (-?[0-9.]+)d\]$/
const rosterLine = /There are ([01]) of a max of 1 players online:(?: (.*))?$/

export async function readProtocolEvidence(identity: Identity, port: number, consoleRead: ConsoleRead, observeWorld: ObserveWorld,
  owner: AbortSignal): Promise<MobileProtocolEvidence> {
  const signal = AbortSignal.any([owner, AbortSignal.timeout(25_000)])
  const { name, uuid, module, profile } = identity
  const evidence: { first?: number; last?: number } = {}
  const read = async (command: string, pattern: RegExp) => {
    signal.throwIfAborted()
    const receipt = await consoleRead(command, signal)
    const matches = receipt.logs.flatMap(line => {
      const found = line.stream === 'stdout' ? pattern.exec(line.text) : null
      return found ? [{ found, seq: line.seq }] : []
    })
    if (!receipt.passed || matches.length !== 1) throw Error('未取得本次协议测试的服务端回执')
    evidence.first ??= matches[0].seq
    evidence.last = matches[0].seq
    return matches[0].found
  }
  const roster = async (count: 0 | 1) => {
    const match = await read('list', rosterLine)
    if (Number(match[1]) !== count || (match[2]?.trim() ?? '') !== (count ? name : '')) throw Error('协议测试的实际在线名单不符')
  }
  const readPosition = async (): Promise<MobileProtocolReport['before']> => {
    const match = await read('data get entity ' + name + ' Pos', positionLine)
    const coordinates: MobileProtocolReport['before'] = [Number(match[1]), Number(match[2]), Number(match[3])]
    if (!coordinates.every(Number.isFinite)) throw Error('协议测试未取得有效坐标')
    return coordinates
  }

  await roster(0)
  const began = performance.now()
  const client = new module.Client(false, profile.version, undefined, true)
  client.username = name
  client.uuid = uuid
  const options = { host: '127.0.0.1', port, protocolVersion: profile.protocol, clientSettings: { viewDistance: 2, skinParts: 0, enableServerListing: false } }
  for (const install of module.installers) install(client, options)
  let login = false
  let configuration = false
  let play = false
  let dimension: string | undefined
  let hasPosition = false
  let chunk: MobileProtocolEvidence['chunk'] | undefined
  let packets = 0
  let ended = false
  let failure: unknown
  client.on('error', error => { failure = error })
  client.on('end', () => { ended = true })
  client.on('success', (packet: { username: string; uuid: string }) => { login = packet.username === name && packet.uuid === uuid })
  client.on('finish_configuration', () => { configuration = true })
  client.on('playerJoin', () => { play = true })
  client.on('login', (packet: { worldName?: string; worldState?: { name: string } }) => {
    dimension = profile.protocol === 763 ? packet.worldName : packet.worldState?.name
  })
  client.on('position', (packet: { teleportId: number }) => { hasPosition = true; client.write('teleport_confirm', { teleportId: packet.teleportId }) })
  client.on('chunk_batch_finished', () => client.write('chunk_batch_received', { chunksPerTick: 2 }))
  client.on('map_chunk', (packet: { x: number; z: number; chunkData: Buffer }) => {
    if (!chunk && Number.isInteger(packet.x) && Number.isInteger(packet.z) && Buffer.isBuffer(packet.chunkData) && packet.chunkData.length) {
      chunk = { x: packet.x, z: packet.z, bytes: packet.chunkData.length }
    }
  })
  client.on('packet', () => { packets++ })
  const socket = net.connect(port, '127.0.0.1')
  try {
    client.setSocket(socket)
    while (!login || (profile.configuration === true && !configuration) || !play || !dimension || !hasPosition || !chunk) {
      if (failure || ended) throw Error('协议连接在进入游戏并接收区块前中断')
      await delay(25, undefined, { signal })
    }
    if (profile.configuration === 'not_applicable' && configuration) throw Error('探针收到当前协议没有的配置阶段')
    if (dimension !== 'minecraft:overworld') throw Error('探针进入的实际维度与主世界不符')
    const readyMs = Math.round(performance.now() - began)
    await roster(1)
    const before = await readPosition()
    const moved = before[0] + 0.35
    client.write('position', { x: moved, y: before[1], z: before[2], onGround: false })
    let after = before
    for (let count = 0; count < 10 && after[0] === before[0]; count++) {
      await delay(50, undefined, { signal })
      after = await readPosition()
    }
    if (Math.abs(after[0] - moved) >= 0.001 || after[1] !== before[1] || after[2] !== before[2]) throw Error('服务端未读回探针发出的移动')
    await read('execute at ' + name + ' run summon minecraft:armor_stand ~1 ~ ~', /Summoned new Armor Stand$/)
    const observation = await observeWorld(name, signal)
    if (ended || failure || observation.world.dimension !== dimension || observation.players.online !== 1
      || observation.players.names[0] !== name || observation.entities.count !== 1) {
      throw Error('本轮世界、在场玩家或附近实体的回执不符')
    }
    client.end()
    // TCP close and entity removal are scheduled separately by the server.
    const afterLeave = await read('list', rosterLine)
    if (afterLeave[1] === '1') {
      await delay(200, undefined, { signal })
      await roster(0)
    } else if (afterLeave[2]?.trim()) throw Error('协议测试的退出名单不符')
    return { ...profile, login: true, play: true, chunk, packets,
      readyMs, roster: [0, 1, 0], before, after, observation, consoleSeq: { first: evidence.first!, last: evidence.last! } }
  } finally { socket.destroy() }
}
