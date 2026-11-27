import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'
import { redactDiagnosticText } from '../../src/shared/redactDiagnosticText'
import type { BuildLocation } from '../src/types'

const LOG_HEAD = 48 * 1024
const LOG_TAIL = 16 * 1024
const LINE_LIMIT = 4096
const LOCATION_LIMIT = 12

export type BuildLog = {
  head: string
  tail: string
  truncated: boolean
  locations?: Omit<BuildLocation, 'editable'>[]
  locationsTruncated?: boolean
}

const lowSurrogate = (value: string | undefined) => /[\uDC00-\uDFFF]/.test(value ?? '')

export function retainBuildOutput(log: BuildLog, text: string) {
  let remaining = Math.max(0, LOG_HEAD - log.head.length)
  if (remaining && lowSurrogate(text[remaining])) remaining++
  log.head += text.slice(0, remaining)
  const tail = log.tail + text.slice(remaining)
  const drop = Math.max(0, tail.length - LOG_TAIL)
  log.truncated ||= drop > 0
  log.tail = tail.slice(drop + Number(drop > 0 && lowSurrogate(tail[drop])))
}

export function buildOutputPage(log: BuildLog, page: number) {
  const size = 8 * 1024
  const content = redactDiagnosticText(log.head + (log.truncated ? '\n… 中间日志已达到保留上限 …\n' : '') + log.tail)
    .replace(/(https?:\/\/)[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/(https?:\/\/[^\s'"<>?]+)\?[^\s'"<>]*/gi, '$1?[REDACTED]')
  const offset = page * size
  const start = offset + Number(offset > 0 && lowSurrogate(content[offset]))
  const end = offset + size + Number(lowSurrogate(content[offset + size]))
  return { content: content.slice(start, end), page, nextPage: end < content.length ? page + 1 : null, truncated: log.truncated }
}

function recordLocation(log: BuildLog, line: string, ownerRoot: string, buildRoot: string) {
  if (log.locationsTruncated) return
  const javac = /^(.+?\.java):(\d+):\s*(?:error|错误)\s*[:：]\s*(.*)$/i.exec(line)
  const mavenJava = /^\[ERROR\]\s+(.+?\.java):\[(\d+),\d+\]\s+(.*)$/.exec(line)
  const mavenPom = /^\[(?:ERROR|FATAL)\]\s+(.+?)\s+@\s+(.+?pom\.xml),\s+line\s+(\d+),\s+column\s+\d+/i.exec(line)
  const mavenRootPom = /^\[(?:ERROR|FATAL)\]\s+(.+?)\s+@\s+line\s+(\d+),\s+column\s+\d+/i.exec(line)
  const kotlin = /^e:\s+(.+?\.kt):(\d+):\d+:?\s+(.*)$/i.exec(line)
  const gradle = /^(Build file|Settings file|Script) '(.+)' line:\s*(\d+)$/i.exec(line)
  const match = javac ?? mavenJava ?? kotlin
  if (!match && !gradle && !mavenPom && !mavenRootPom) return
  let file = (match?.[1] ?? gradle?.[2] ?? mavenPom?.[2] ?? 'pom.xml').trim()
  if (file.startsWith('file:')) {
    try { file = fileURLToPath(file) } catch { return }
  }
  if (process.platform === 'win32' && /^\/[A-Za-z]:\//.test(file)) file = file.slice(1)
  const relative = path.relative(ownerRoot, path.resolve(buildRoot, file)).replaceAll('\\', '/')
  const lineNumber = Number(match?.[2] ?? gradle?.[3] ?? mavenPom?.[3] ?? mavenRootPom?.[2])
  if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative) || relative.length > 512 || /[\x00-\x1f:]/.test(relative)
    || !Number.isSafeInteger(lineNumber) || lineNumber < 1) return
  const message = redactDiagnosticText((match?.[3] ?? mavenPom?.[1] ?? mavenRootPom?.[1] ?? 'Gradle 脚本错误').replaceAll(ownerRoot, '<项目>'))
  const locations = log.locations ??= []
  if (locations.some(entry => entry.path === relative && entry.line === lineNumber)) return
  if (locations.length >= LOCATION_LIMIT) { log.locationsTruncated = true; return }
  locations.push({ path: relative, line: lineNumber, message: message.slice(0, lowSurrogate(message[256]) ? 257 : 256) })
}

export function buildOutputStream(log: BuildLog, ownerRoot: string, buildRoot: string, onPhase: (phase: string) => void, onOutput: (text: string) => void, onLine?: (line: string) => void) {
  const decoder = new StringDecoder('utf8')
  let line = '', discardLine = false
  const consume = () => {
    if (!discardLine) {
      const text = line.trimEnd()
      onLine?.(text)
      if (text.startsWith('> Task ')) onPhase(text.slice(7, 167))
      else recordLocation(log, text, ownerRoot, buildRoot)
    }
    line = ''
    discardLine = false
  }
  const append = (text: string) => {
    if (!text) return
    retainBuildOutput(log, text)
    let start = 0
    while (start < text.length) {
      const end = text.indexOf('\n', start)
      const stop = end === -1 ? text.length : end
      discardLine ||= line.length + stop - start > LINE_LIMIT
      if (!discardLine) line += text.slice(start, stop)
      if (end === -1) break
      consume()
      start = end + 1
    }
    onOutput(text)
  }
  return {
    write: (bytes: Buffer) => append(decoder.write(bytes)),
    end: () => { append(decoder.end()); consume() }
  }
}
