export const buildingLimits = { axis: 48, volume: 65536, blocks: 4096, states: 256, edits: 256, scenes: 24, importBytes: 1024 * 1024 } as const
export const buildingCaptureSize = 384
export const buildingDataVersions: Readonly<Record<string, number>> = { '1.20.1': 3465, '1.21.1': 3955 }
export const buildingBlockIdPattern = '^[a-z0-9_.-]+:[a-z0-9_./-]+$'

export type BuildingPosition = [number, number, number]
export type BuildingState = { Name: string; Properties?: Record<string, string> }
export type BuildingBlock = { pos: BuildingPosition; state: number }
export type BuildingEdit = { pos: BuildingPosition; block: BuildingState | null }
export type Building = {
  size: BuildingPosition; palette: BuildingState[]; blocks: BuildingBlock[]; dataVersion?: number
  name?: string; source?: string; format?: string
}
export type BuildingScene = {
  schemaVersion: 1; id: string; name: string; revision: number; updatedAt: number; build: Building
  sponge?: { offset: BuildingPosition; omittedFields: string[] }
  original?: { name: string; sha256: string; size: number }
}
export type BuildingSceneRow = { id: string; name: string; revision?: number; blocks?: number; error?: string }

export function buildingGridLayout([width, , depth]: BuildingPosition) {
  const cell = Math.floor(buildingCaptureSize / Math.max(width, depth))
  return { cell, left: Math.floor((buildingCaptureSize - width * cell) / 2), top: Math.floor((buildingCaptureSize - depth * cell) / 2) }
}

function colorFor(id: string) {
  let hash = 0
  for (const character of id) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) >>> 0
  return [70 + (hash & 127), 70 + ((hash >>> 8) & 127), 70 + ((hash >>> 16) & 127), 255]
}

/** Draw the same bounded layer in the viewport and in a saved PNG. */
export function buildingLayerPixels(build: Building, layer: number, edits: readonly BuildingEdit[] = []) {
  const rgba = new Uint8ClampedArray(buildingCaptureSize ** 2 * 4)
  const [width, , depth] = build.size
  const { cell, left, top } = buildingGridLayout(build.size)
  const colors = new Map(build.blocks.filter(block => block.pos[1] === layer && build.palette[block.state].Name !== 'minecraft:air')
    .map(block => [block.pos[0] + block.pos[2] * width, colorFor(build.palette[block.state].Name)]))
  for (const { pos: [x, y, z], block } of edits) {
    if (y !== layer) continue
    const index = x + z * width
    if (block && block.Name !== 'minecraft:air') colors.set(index, colorFor(block.Name))
    else colors.delete(index)
  }
  const background = [23, 27, 32, 255], grid = [53, 60, 67, 255], empty = [34, 39, 45, 255]
  for (let row = 0; row < buildingCaptureSize; row++) {
    const dy = row - top, z = Math.floor(dy / cell)
    for (let column = 0; column < buildingCaptureSize; column++) {
      const dx = column - left, x = Math.floor(dx / cell)
      const color = x < 0 || z < 0 || x >= width || z >= depth ? background
        : dx % cell === 0 || dy % cell === 0 ? grid : colors.get(x + z * width) ?? empty
      rgba.set(color, (row * buildingCaptureSize + column) * 4)
    }
  }
  return rgba
}
