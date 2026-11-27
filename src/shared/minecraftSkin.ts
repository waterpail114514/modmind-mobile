export type SkinModel = 'slim' | 'classic'
export type SkinValidationError = { code: string; message: string; xy?: [number, number]; rgba?: number[] }
export type SkinValidation = { passed: boolean; model: SkinModel; width?: number; height?: number; basePixels?: number; outerPixels?: number; errors: SkinValidationError[]; gameRuntimeVerified: false }
function rectPixels(box: readonly number[]): Array<[number, number]> {
  const [x, y, w, h] = box
  const pixels: Array<[number, number]> = []
  for (let dy = 0; dy < h; dy++) for (let dx = 0; dx < w; dx++) pixels.push([x + dx, y + dy])
  return pixels
}
export function skinParts(model: SkinModel): Array<[number, number, number, number, number, number, number]> {
  const arm = model === 'slim' ? 3 : 4
  return [
    [0, 0, 8, 8, 8, 32, 0], [16, 16, 8, 4, 12, 0, 16], [40, 16, arm, 4, 12, 0, 16], [32, 48, arm, 4, 12, 16, 0], [0, 16, 4, 4, 12, 0, 16], [16, 48, 4, 4, 12, -16, 0]
  ]
}
export function uvMasks(model: SkinModel): { base: Set<string>; outer: Set<string> } {
  const base = new Set<string>(), outer = new Set<string>()
  for (const [x, y, w, d, h, dx, dy] of skinParts(model)) {
    const boxes = [[x + d, y, w, d], [x + d + w, y, w, d], [x, y + d, d, h], [x + d, y + d, w, h], [x + d + w, y + d, d, h], [x + 2 * d + w, y + d, w, h]] as const
    for (const box of boxes) for (const [px, py] of rectPixels(box)) base.add(`${px},${py}`)
    for (const box of boxes) for (const [px, py] of rectPixels([box[0] + dx, box[1] + dy, box[2], box[3]])) outer.add(`${px},${py}`)
  }
  return { base, outer }
}
export function validateSkinPixels(data: Uint8Array | Uint8ClampedArray, model: SkinModel): SkinValidation {
  if (data.length !== 64 * 64 * 4) throw Error('皮肤需要 64×64 RGBA 像素')
  const errors: SkinValidationError[] = []
  const {base, outer} = uvMasks(model)
  const used = new Set([...base,...outer])
  pixels: for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const index = (y * 64 + x) * 4; const rgba = [data[index], data[index + 1], data[index + 2], data[index + 3]]; const key = `${x},${y}`
    if (base.has(key) && rgba[3] !== 255) errors.push({ code: 'base_alpha', message: '基础层必须完全不透明', xy: [x, y], rgba })
    else if (!used.has(key) && rgba[3] !== 0) errors.push({ code: 'unused_uv', message: '无效 UV 区域必须透明', xy: [x, y], rgba })
    else if (outer.has(key) && rgba[3] !== 0 && rgba[3] !== 255) errors.push({ code: 'undeclared_alpha', message: '外层只允许 0 或 255 Alpha', xy: [x, y], rgba })
    if (errors.length >= 256) break pixels
  }
  return { passed: errors.length === 0, model, width: 64, height: 64, basePixels: base.size, outerPixels: outer.size, errors, gameRuntimeVerified: false }
}
