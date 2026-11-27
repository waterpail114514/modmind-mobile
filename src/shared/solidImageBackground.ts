/** Apply the Image Studio color key to an RGBA buffer in place. */
export function removeSolidImageBackground(data: Uint8Array, width: number, height: number) {
  const corners = [
    0,
    (width - 1) * 4,
    ((height - 1) * width) * 4,
    (((height - 1) * width) + width - 1) * 4
  ]
  let bestColor = [data[0], data[1], data[2]]
  let bestCount = 0
  let changedPixels = 0
  const backgroundSamples = new Map<string, { count: number; color: number[] }>()
  for (const corner of new Set(corners)) {
    if (data[corner + 3] === 0) continue
    const color = [data[corner], data[corner + 1], data[corner + 2]]
    const key = `${color[0] >> 4}:${color[1] >> 4}:${color[2] >> 4}`
    if (!backgroundSamples.has(key)) backgroundSamples.set(key, { count: 0, color })
    const sample = backgroundSamples.get(key)!
    sample.count += 1
    if (sample.count > bestCount) {
      bestCount = sample.count
      bestColor = sample.color
    }
  }

  if (!bestCount) return { changedPixels }
  for (let index = 0; index < data.length; index += 4) {
    const distance = Math.sqrt(
      (data[index] - bestColor[0]) ** 2 +
      (data[index + 1] - bestColor[1]) ** 2 +
      (data[index + 2] - bestColor[2]) ** 2
    )
    if (distance <= 42) {
      const alpha = distance <= 24 ? 0 : Math.round(((distance - 24) / 18) * data[index + 3])
      if (alpha !== data[index + 3]) changedPixels += 1
      data[index + 3] = alpha
    }
  }
  return { changedPixels, color: bestColor }
}
