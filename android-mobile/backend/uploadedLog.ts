import { createHash } from 'node:crypto'
import { promises as fs, type BigIntStats } from 'node:fs'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { redactDiagnosticText } from '../../src/shared/redactDiagnosticText'
import { assertManagedPath } from './filePolicy'
import { maxUploadedLogBytes, uploadedLogPath, type UploadedLogPage } from '../shared/uploadedLog'

const readSize = 64 * 1024
const lineLimit = 4 * 1024
const pageBytes = 16 * 1024
const scanBudget = 2 * 1024 * 1024
const maxRows = 32

const revisionOf = (stat: BigIntStats) => createHash('sha256')
  .update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')).digest('hex')
const conflict = () => Object.assign(Error('日志文件已变化，请从第一段重新读取'), { code: 'CONFLICT' })

export async function uploadedLogPage(root: string, input: { path: string; startLine?: number; revision?: string; query?: string; issuesOnly?: boolean }, signal?: AbortSignal): Promise<UploadedLogPage> {
  const relative = assertManagedPath(input.path)
  if (!uploadedLogPath(relative)) throw Error('请选择 .log 或 crash-*.txt 日志')
  const target = await scopedFilePath(root, relative)
  const file = await fs.open(target, 'r')
  try {
    const stat = await file.stat({ bigint: true })
    if (!stat.isFile() || stat.size > maxUploadedLogBytes) throw Error('日志预览支持不超过 16 MiB 的普通 UTF-8 文件')
    const bytes = Number(stat.size), revision = revisionOf(stat)
    const startLine = input.startLine ?? 1
    if ((startLine > 1 && !input.revision) || (input.revision && input.revision !== revision)) throw conflict()
    const result: UploadedLogPage = { source: { path: relative, revision, bytes }, startLine, scannedTo: startLine - 1, nextLine: null, rows: [] }
    const query = input.query?.trim().toLowerCase()
    const chunk = Buffer.alloc(readSize), line = Buffer.alloc(lineLimit)
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    let pending = 0, oversized = false, lineNumber = 0, shownBytes = 0, scannedBytes = 0
    let privateKey = false, secretNextLine = false

    const consume = () => {
      lineNumber++
      let text = ''
      if (!oversized) {
        try { text = decoder.decode(line.subarray(0, pending)).replace(/\r$/, '') }
        catch { throw Error(`第 ${lineNumber} 行不是有效的 UTF-8 文本`) }
      }
      const marker = oversized ? line.subarray(0, pending).toString('latin1') : text
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(marker)) privateKey = true
      const secret = privateKey || secretNextLine
      if (/-----END [A-Z ]*PRIVATE KEY-----/.test(marker)) privateKey = false
      secretNextLine = secretNextLine && !marker.trim()
        || /(?:password|authorization|token|secret|api[-_ ]?key|credential)["']?\s*[:=]\s*$/i.test(marker)
      if (lineNumber < startLine) return true
      if (scannedBytes >= scanBudget || result.rows.length >= maxRows) return false
      scannedBytes += pending + 1
      const severity = /(?:\b(?:ERROR|FATAL)\b|\b(?:Exception|Caused by)\b|[\w.]+Exception\b)/i.test(text) ? 'error'
        : /\b(?:WARN|WARNING)\b/i.test(text) ? 'warning' : 'info'
      const safeText = oversized ? '此行超过 4 KiB，已略过' : secret ? '[REDACTED]' : redactDiagnosticText(text)
        .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
        .replace(/(https?:\/\/[^\s'"<>?]+)\?[^\s'"<>]*/gi, '$1?[REDACTED]')
      if ((!input.issuesOnly || severity !== 'info') && (!query || (!oversized && safeText.toLowerCase().includes(query)))) {
        const size = Buffer.byteLength(safeText)
        if (shownBytes + size > pageBytes) return false
        shownBytes += size
        result.rows.push({ line: lineNumber, text: safeText, severity, ...(oversized ? { omitted: true } : {}) })
      }
      result.scannedTo = lineNumber
      return true
    }

    scan: for (let position = 0; position < bytes;) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, bytes - position), position)
      if (!bytesRead) throw conflict()
      position += bytesRead
      const data = chunk.subarray(0, bytesRead)
      if (data.includes(0)) throw Error('日志含有二进制内容')
      for (let offset = 0; offset < bytesRead;) {
        const newline = data.indexOf(10, offset)
        const end = newline < 0 ? bytesRead : newline
        const count = Math.min(end - offset, lineLimit - pending)
        data.copy(line, pending, offset, offset + count)
        pending += count
        oversized ||= count < end - offset
        if (newline < 0) break
        if (!consume()) { result.nextLine = lineNumber; break scan }
        pending = 0
        oversized = false
        offset = newline + 1
      }
    }
    if (result.nextLine === null && (pending || oversized) && !consume()) result.nextLine = lineNumber
    const current = await fs.stat(target, { bigint: true }).catch(() => null)
    if (!current || revisionOf(current) !== revision || revisionOf(await file.stat({ bigint: true })) !== revision) throw conflict()
    signal?.throwIfAborted()
    return result
  } finally { await file.close() }
}
