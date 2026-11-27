import { gzipSync } from 'node:zlib'
import { buildingBlockIdPattern, buildingLimits, type Building, type BuildingPosition, type BuildingState } from '../shared/buildingScenes'
import { readNbtFile, TAG } from './buildingNbt.mjs'

const blockId = new RegExp(buildingBlockIdPattern)
const propertyKey = /^[a-z0-9_]{1,32}$/
const propertyValue = /^[a-z0-9_.-]{1,32}$/
const air = 'minecraft:air'
const fixedFields = new Set(['Version','DataVersion','Width','Height','Length','PaletteMax','Palette','BlockData','Offset'])
export const validBuildingInteger = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647

export function buildingStateKey(state: BuildingState) {
  const properties = Object.entries(state.Properties ?? {}).sort(([left], [right]) => left.localeCompare(right))
  return properties.length ? `${state.Name}[${properties.map(([key, value]) => `${key}=${value}`).join(',')}]` : state.Name
}

export function validateBuildingState(value: BuildingState) {
  if (!value || typeof value.Name !== 'string' || value.Name.length > 128 || !blockId.test(value.Name)) throw Error('方块 ID 无效')
  if (value.Properties !== undefined) {
    if (!value.Properties || typeof value.Properties !== 'object' || Array.isArray(value.Properties)) throw Error('方块状态属性无效')
    const properties = Object.entries(value.Properties)
    if (properties.length > 32 || properties.some(([key, entry]) => !propertyKey.test(key) || typeof entry !== 'string' || !propertyValue.test(entry))) throw Error('方块状态属性无效')
  }
  return value
}

function validateSize(size: unknown): asserts size is BuildingPosition {
  if (!Array.isArray(size) || size.length !== 3 || size.some(value => !Number.isInteger(value) || value < 1 || value > buildingLimits.axis)
    || size[0] * size[1] * size[2] > buildingLimits.volume) throw Error('建筑尺寸超过手机预览限制（每轴 48 格，总计 65,536 格）')
}

export function buildingCell(size: BuildingPosition, pos: BuildingPosition) {
  if (!Array.isArray(pos) || pos.length !== 3 || pos.some((value, axis) => !Number.isInteger(value) || value < 0 || value >= size[axis])) throw Error('方块坐标超出建筑范围')
  return pos[0] + (pos[2] + pos[1] * size[2]) * size[0]
}

export function validateBuilding(build: Building) {
  if (!build) throw Error('建筑文档内容无效')
  validateSize(build.size)
  if (!Array.isArray(build.palette) || build.palette.length > buildingLimits.states || !Array.isArray(build.blocks) || build.blocks.length > buildingLimits.blocks) throw Error('建筑超过手机预览限制（4,096 个方块，256 种状态）')
  build.palette.forEach(validateBuildingState)
  const occupied = new Set<number>()
  for (const block of build.blocks) {
    if (!block || !Number.isInteger(block.state) || !build.palette[block.state]) throw Error('方块引用了无效调色板索引')
    const cell = buildingCell(build.size, block.pos)
    if (occupied.has(cell)) throw Error('建筑含重复坐标')
    occupied.add(cell)
  }
  if (build.dataVersion !== undefined && (!validBuildingInteger(build.dataVersion) || build.dataVersion < 1)) throw Error('建筑 DataVersion 无效')
  return build
}

// Adapted from the desktop Schem v2 reader and writer. Keep the Sponge order x, z, y.
function parseState(key: string): BuildingState {
  const match = /^([^\[\]]+)(?:\[([^\[\]]+)\])?$/.exec(key)
  if (!match) throw Error('Schem 方块状态无效')
  const properties: Record<string, string> = Object.create(null)
  for (const part of match[2]?.split(',') ?? []) {
    const [name, value, extra] = part.split('=')
    if (extra !== undefined || value === undefined || Object.hasOwn(properties, name)) throw Error('Schem 方块状态无效')
    properties[name] = value
  }
  return validateBuildingState({ Name: match[1], ...(match[2] ? { Properties: properties } : {}) })
}

export function readBuildingSchem(buffer: Buffer) {
  const { value: root } = readNbtFile(buffer)
  if (root.Version !== 2) throw Error('请选择 Sponge Schem v2 建筑文件')
  const size = [root.Width, root.Height, root.Length]
  validateSize(size)
  if (!validBuildingInteger(root.DataVersion) || root.DataVersion < 1) throw Error('Schem 缺少有效的 DataVersion')
  if (!root.Palette || typeof root.Palette !== 'object' || Object.getPrototypeOf(root.Palette) !== null || !Buffer.isBuffer(root.BlockData)) throw Error('Schem 缺少调色板或方块数据')
  const entries = Object.entries(root.Palette)
  if (!entries.length || entries.length > buildingLimits.states) throw Error('Schem 调色板超过 256 种状态或为空')
  const palette: BuildingState[] = []
  const byValue = new Map<number, number>()
  for (const [name, value] of entries) {
    if (!validBuildingInteger(value) || value < 0 || byValue.has(value)
      || root.PaletteMax !== undefined && (!validBuildingInteger(root.PaletteMax) || value >= root.PaletteMax)) throw Error('Schem 调色板索引无效')
    byValue.set(value, palette.length)
    palette.push(parseState(name))
  }
  const [width, height, depth] = size
  const blocks: Building['blocks'] = []
  let position = 0
  for (let y = 0; y < height; y++) for (let z = 0; z < depth; z++) for (let x = 0; x < width; x++) {
    let index = 0, shift = 0, byte: number
    do {
      if (position >= root.BlockData.length || shift >= 35) throw Error('Schem 方块数据不完整或 VarInt 无效')
      byte = root.BlockData[position++]
      index += (byte & 127) * (2 ** shift)
      shift += 7
    } while ((byte & 128) !== 0)
    const state = byValue.get(index)
    if (state === undefined) throw Error('Schem 方块引用了无效调色板索引')
    if (buildingStateKey(palette[state]) === air) continue
    if (blocks.length >= buildingLimits.blocks) throw Error('Schem 超过 4,096 个方块')
    blocks.push({ pos: [x, y, z], state })
  }
  if (position !== root.BlockData.length) throw Error('Schem 方块数据含多余字节')
  const offset: BuildingPosition = [0, 0, 0]
  if (root.Offset !== undefined) {
    if (!(root.Offset instanceof Int32Array) || root.Offset.length !== 3) throw Error('Schem 偏移坐标无效')
    for (let axis = 0; axis < 3; axis++) offset[axis] = root.Offset[axis]
  }
  const omittedFields = Object.keys(root).filter(key => !fixedFields.has(key) && !(Array.isArray(root[key]) && root[key].length === 0))
  return { build: { size, palette, blocks, dataVersion: root.DataVersion, format: '.schem' }, sponge: { offset, omittedFields } }
}

export function writeBuildingSchem(build: Building, offset: BuildingPosition) {
  validateBuilding(build)
  if (build.dataVersion === undefined) throw Error('建筑缺少 DataVersion，无法导出 Schem')
  const [width, height, depth] = build.size
  const volume = width * height * depth
  const cells = new Uint16Array(volume)
  const hasEmpty = build.blocks.length !== volume
  const palette = new Map<string, number>(hasEmpty ? [[air, 0]] : [])
  for (const block of build.blocks) {
    const name = buildingStateKey(build.palette[block.state])
    if (!palette.has(name)) palette.set(name, palette.size)
    cells[buildingCell(build.size, block.pos)] = palette.get(name)!
  }
  if (palette.size > buildingLimits.states) throw Error('建筑调色板含空气后超过 256 种状态')
  const data: number[] = []
  for (let value of cells) {
    while (value > 127) { data.push((value & 127) | 128); value >>>= 7 }
    data.push(value)
  }
  const parts: Buffer[] = []
  const string = (value: string) => {
    const bytes = Buffer.from(value)
    const length = Buffer.alloc(2); length.writeUInt16BE(bytes.length)
    parts.push(length, bytes)
  }
  const header = (type: number, key: string) => { parts.push(Buffer.from([type])); string(key) }
  const intBytes = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeInt32BE(value); parts.push(bytes) }
  const int = (key: string, value: number) => { header(TAG.INT, key); intBytes(value) }
  header(TAG.COMPOUND, 'Schematic')
  int('Version', 2); int('DataVersion', build.dataVersion)
  for (const [key, value] of [['Width', width], ['Height', height], ['Length', depth]] as const) {
    header(TAG.SHORT, key); const bytes = Buffer.alloc(2); bytes.writeInt16BE(value); parts.push(bytes)
  }
  int('PaletteMax', palette.size)
  header(TAG.COMPOUND, 'Palette')
  for (const [key, index] of palette) int(key, index)
  parts.push(Buffer.from([TAG.END]))
  header(TAG.BYTE_ARRAY, 'BlockData'); intBytes(data.length); parts.push(Buffer.from(data))
  header(TAG.INT_ARRAY, 'Offset'); intBytes(3); offset.forEach(intBytes)
  parts.push(Buffer.from([TAG.END]))
  return gzipSync(Buffer.concat(parts))
}
