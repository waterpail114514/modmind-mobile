export type CuboidDimensions = [number, number, number]

function vector(value: unknown): value is CuboidDimensions {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
}

function firstCuboid(document: unknown) {
  const elements = (document as {elements?:unknown}|null)?.elements
  const cube = Array.isArray(elements) ? elements[0] : undefined
  if (cube && cube.type !== 'mesh' && vector(cube.from) && vector(cube.to)) {
    return cube as {from:CuboidDimensions;to:CuboidDimensions}
  }
}

export function modelCuboidSize(content: string): CuboidDimensions | undefined {
  try {
    const cube = firstCuboid(JSON.parse(content))
    if (cube) return [cube.to[0] - cube.from[0], cube.to[1] - cube.from[1], cube.to[2] - cube.from[2]]
  } catch {
    return undefined
  }
}

export function resizeModelCuboid(content: string, dimensions: unknown, coordinateRange?: readonly [number, number]) {
  if (!vector(dimensions) || dimensions.some(value => value <= 0 || value > 1024)) throw Error('尺寸需大于 0 且不超过 1024')
  let document:unknown
  try { document = JSON.parse(content) } catch { throw Error('模型 JSON 无效，请修正源码后重试') }
  const cube = firstCuboid(document)
  if (!cube) throw Error('此入口只能修改模型自带的第一个立方体')
  const next = cube.from.map((value, index) => value + dimensions[index]) as CuboidDimensions
  if (coordinateRange && [...cube.from, ...next].some(value => value < coordinateRange[0] || value > coordinateRange[1])) {
    throw Error(`模型坐标须在 ${coordinateRange[0]} 到 ${coordinateRange[1]} 之间`)
  }
  cube.to = next
  return JSON.stringify(document, null, 2)
}
