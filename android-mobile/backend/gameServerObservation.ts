import type { MobileServerLog, MobileServerObservation } from '../shared/gameServer'

export const observedEntityType = '^minecraft:[a-z0-9_]{1,48}$'
const typePattern = new RegExp(observedEntityType)
const radiusBlocks = 64
const maxEntities = 100
const response = /^\[[^\]]+\] \[Server thread\/INFO\]: (.*)$/

export function observationCommands(type?: string, player?: string) {
  if (type !== undefined && (typeof type !== 'string' || !typePattern.test(type) || type === 'minecraft:player')) {
    throw Error('请选择原版非玩家实体 ID')
  }
  if (player !== undefined && !/^[a-zA-Z0-9_]{1,16}$/.test(player)) throw Error('观察玩家名称无效')
  return [
    'time query gametime',
    'difficulty',
    'list',
    (player ? 'execute at ' + player : 'execute in minecraft:overworld') + ' if entity @e[type=' + (type ?? '!minecraft:player')
      + ',distance=..' + radiusBlocks + ',limit=' + (maxEntities + 1) + ']'
  ]
}

function readReply(logs: MobileServerLog[], pattern: RegExp, label: string) {
  const matches = logs.flatMap(log => {
    const match = log.stream === 'stdout' ? response.exec(log.text)?.[1].match(pattern) : undefined
    return match ? [{ log, match }] : []
  })
  if (matches.length !== 1) throw Error('未确认本次服务端' + label + '回执')
  return matches[0]
}

export function observationFacts(logs: MobileServerLog[][], type?: string, center: MobileServerObservation['entities']['center'] = 'server-console'):
Pick<MobileServerObservation, 'world' | 'players' | 'entities' | 'evidence'> {
  const gameTime = readReply(logs[0], /^The time is (\d{1,10})$/, '世界时间')
  const difficulty = readReply(logs[1], /^The difficulty is (peaceful|easy|normal|hard)$/i, '世界难度')
  const players = readReply(logs[2], /^There are (\d{1,5}) of a max of (\d{1,5}) players online:\s*(.*)$/, '在线玩家')
  const entities = readReply(logs[3], /^(?:Test passed, count: (\d{1,3})|Test failed)$/, '附近实体')
  const online = Number(players.match[1])
  const max = Number(players.match[2])
  const names = players.match[3] ? players.match[3].split(', ') : []
  const count = Number(entities.match[1] ?? 0)
  const gameTimeTicks = Number(gameTime.match[1])
  if (gameTimeTicks > 2_147_483_647 || online > max || names.length !== online
    || names.some(name => !/^[a-zA-Z0-9_]{1,16}$/.test(name)) || count > maxEntities + 1) {
    throw Error('本次服务端观察回执超出支持范围')
  }
  return {
    world: { dimension: 'minecraft:overworld', gameTimeTicks, difficulty: difficulty.match[1].toLowerCase() as MobileServerObservation['world']['difficulty'] },
    players: { online, max, names },
    entities: { center, radiusBlocks, type, count: Math.min(count, maxEntities), capped: count > maxEntities },
    evidence: { gameTime: gameTime.log, difficulty: difficulty.log, players: players.log, entities: entities.log }
  }
}
