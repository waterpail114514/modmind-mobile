import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { promises as fs } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import type { Document } from '../src/types'

export const SEGMENT_BYTES = 32 * 1024
const REPLACEMENT_LIMIT = 64 * 1024
const FILE_LIMIT = 4 * 1024 * 1024

// Recovery points can add hard links to this inode without editing its bytes.
const revisionOf = (stat: BigIntStats) => createHash('sha256')
  .update([stat.dev, stat.ino, stat.size, stat.mtimeNs].join(':')).digest('hex')
const conflict = () => Object.assign(Error('文件已变化，草稿已保留。请核对后重新读取。'), { code: 'CONFLICT' })

async function readBytes(file: FileHandle, start: number, size: number) {
  const buffer = Buffer.allocUnsafe(size)
  let offset = 0
  while (offset < size) {
    const { bytesRead } = await file.read(buffer, offset, size - offset, start + offset)
    if (!bytesRead) throw conflict()
    offset += bytesRead
  }
  return buffer
}

async function boundary(file: FileHandle, offset: number, size: number) {
  if (offset <= 0 || offset >= size) return Math.min(offset, size)
  const nearby = await readBytes(file, offset - 4, 5)
  let index = 4
  while (index > 0 && (nearby[index] & 0xc0) === 0x80) index--
  if (index > 0 && nearby[index] === 10 && nearby[index - 1] === 13) index--
  return offset - 4 + index
}

async function load(file: FileHandle, relative: string, index: number) {
  const stat = await file.stat({ bigint: true })
  if (!stat.isFile() || stat.size > FILE_LIMIT) throw Error('分段编辑支持不超过 4 MiB 的 UTF-8 文本')
  const bytes = Number(stat.size), count = Math.max(1, Math.ceil(bytes / SEGMENT_BYTES))
  if (index >= count) throw Error('这一段已不存在，请重新打开文件')
  const [start, end] = await Promise.all([boundary(file, index * SEGMENT_BYTES, bytes), boundary(file, (index + 1) * SEGMENT_BYTES, bytes)])
  const buffer = await readBytes(file, start, end - start)
  let content: string
  try {
    if (buffer.includes(0)) throw Error('NUL')
    content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer)
  } catch { throw Error('这一段不是有效的 UTF-8 文本') }
  const revision = revisionOf(stat)
  if (revisionOf(await file.stat({ bigint: true })) !== revision) throw conflict()
  const withoutCrLf = content.replaceAll('\r\n', '')
  const hasCrLf = withoutCrLf.length !== content.length
  const reason = /\.(?:json|bbmodel)$/i.test(relative) ? '大 JSON 和模型文件仅支持分段查看' :
    withoutCrLf.includes('\r') || hasCrLf && withoutCrLf.includes('\n') ? '混合换行的段落仅支持查看' : undefined
  const document: Document = { path: relative, content, revision, exists: true,
    segment: { index, count, bytes, eol: hasCrLf ? '\r\n' : '\n', ...(reason ? { reason } : {}) } }
  return { document, start, end, bytes, mode: Number(stat.mode & 0o777n) }
}

export async function readTextSegment(target: string, relative: string, index: number) {
  const file = await fs.open(target, 'r')
  try { return (await load(file, relative, index)).document }
  finally { await file.close() }
}

async function* chunks(file: FileHandle, start: number, end: number) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  for (let offset = start; offset < end; offset += REPLACEMENT_LIMIT) {
    const buffer = await readBytes(file, offset, Math.min(REPLACEMENT_LIMIT, end - offset))
    if (buffer.includes(0)) throw Error('文件含有二进制内容，原文件和草稿已保留')
    decoder.decode(buffer, { stream: true })
    yield buffer
  }
  decoder.decode()
}

export async function saveTextSegment(target: string, pending: string, input: { path: string; segment: number; content: string; revision: string | null }, signal?: AbortSignal) {
  if (Buffer.byteLength(input.content) > REPLACEMENT_LIMIT || input.content.includes('\0')) throw Error('每次最多保存 64 KiB 的有效文本')
  const file = await fs.open(target, 'r')
  let nextIndex: number
  try {
    // Reject a stale revision before interpreting a segment in the new layout.
    if (revisionOf(await file.stat({ bigint: true })) !== input.revision) throw conflict()
    const { document, start, end, bytes, mode } = await load(file, input.path, input.segment)
    if (document.revision !== input.revision) throw conflict()
    if (document.segment?.reason) throw Error(document.segment.reason)
    const replacement = Buffer.from(input.content)
    const nextBytes = bytes - (end - start) + replacement.length
    if (nextBytes > FILE_LIMIT) throw Error('保存后将超过 4 MiB，原文件和草稿已保留')
    nextIndex = Math.min(input.segment, Math.max(0, Math.ceil(nextBytes / SEGMENT_BYTES) - 1))
    const updated = async function* () {
      yield* chunks(file, 0, start)
      yield replacement
      yield* chunks(file, end, bytes)
    }
    await fs.rm(pending, { force: true })
    await fs.writeFile(pending, updated(), { flag: 'wx', mode, signal })
    if (revisionOf(await fs.stat(target, { bigint: true })) !== input.revision) throw conflict()
    signal?.throwIfAborted()
    await file.close()
    await fs.rename(pending, target)
  } finally {
    await file.close().catch(() => {})
    await fs.rm(pending, { force: true })
  }
  return readTextSegment(target, input.path, nextIndex)
}
