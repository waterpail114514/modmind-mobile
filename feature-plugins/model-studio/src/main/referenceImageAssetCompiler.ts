import sharp from 'sharp'
import type {
  ReferenceImageAnalysis,
  ReferenceImageAssetCandidate,
  ReferenceImageAssetProgram
} from "../../../../src/shared/advancedAsset"
import {analyzeReferencePixels,compileReferenceProfile,nearestPowerOfTwo} from './referenceImageProfile'

const MAX_REFERENCE_BYTES = 8 * 1024 * 1024

export async function compileReferenceImageAsset(input: unknown): Promise<ReferenceImageAssetCandidate> {
  const request = normalizeReferenceRequest(input)
  const buffer = decodeImageDataUrl(request.image.dataUrl)
  const analysis = await analyzeReferenceImage(buffer, request)
  const textureSize = Math.max(16, Math.min(1024, request.model?.textureWidth ?? nearestPowerOfTwo(analysis.width)))
  const textureHeight = Math.max(16, Math.min(1024, request.model?.textureHeight ?? nearestPowerOfTwo(analysis.height)))
  const texturePng = await sharp(buffer).rotate().resize(textureSize, textureHeight, {fit: 'contain', background: '#00000000', kernel: 'nearest'}).png().toBuffer()
  const textureDataUrl = `data:image/png;base64,${texturePng.toString('base64')}`
  return compileReferenceProfile(request,analysis,textureSize,textureHeight,textureDataUrl)
}

export async function analyzeReferenceImage(buffer: Buffer, request?: ReferenceImageAssetProgram): Promise<ReferenceImageAnalysis> {
  const image = sharp(buffer, {limitInputPixels: 16_777_216}).rotate().ensureAlpha()
  const metadata = await image.metadata()
  if (!metadata.width || !metadata.height) throw new Error('Reference image dimensions are unavailable')
  const scale = Math.min(1, 256 / Math.max(metadata.width, metadata.height))
  const prepared = scale < 1 ? image.resize(Math.max(1, Math.round(metadata.width * scale)), Math.max(1, Math.round(metadata.height * scale)), {fit: 'fill'}) : image
  const {data, info} = await prepared.raw().toBuffer({resolveWithObject: true})
  return analyzeReferencePixels(data,info,{width:metadata.width,height:metadata.height},scale,request)
}

function normalizeReferenceRequest(input: unknown): ReferenceImageAssetProgram {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Reference image asset request must be an object')
  const request = structuredClone(input) as ReferenceImageAssetProgram
  if (request.version !== 1) throw new Error('Unsupported reference image asset version')
  if (!request.metadata || typeof request.metadata.name !== 'string' || !request.metadata.name.trim()) throw new Error('Reference image metadata.name is required')
  if (!request.image || typeof request.image.dataUrl !== 'string') throw new Error('Reference image dataUrl is required')
  if (request.image.depth !== undefined && (!Number.isFinite(request.image.depth) || request.image.depth <= 0 || request.image.depth > 256)) throw new Error('Reference image depth must be greater than 0 and at most 256')
  return request
}

function decodeImageDataUrl(dataUrl: string): Buffer {
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!match) throw new Error('Reference image must be a PNG, JPEG, or WebP data URL')
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length || buffer.length > MAX_REFERENCE_BYTES) throw new Error('Reference image size is invalid')
  return buffer
}
