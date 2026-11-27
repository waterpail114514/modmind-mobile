import sharp from 'sharp'
import type { PerfectPixelOptions } from '../../../../src/shared/imageStudio'
import { runPerfectPixel } from '../../../../src/shared/perfectPixel'

export async function runEmbeddedPerfectPixel(source: Buffer, options?: PerfectPixelOptions): Promise<Buffer> {
  const raw = await sharp(source).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const channels = raw.info.channels === 4 ? 4 : 3
  const result = runPerfectPixel({ data: raw.data, width: raw.info.width, height: raw.info.height, channels }, options)
  return sharp(result.data, { raw: { width: result.width, height: result.height, channels } }).png().toBuffer()
}
