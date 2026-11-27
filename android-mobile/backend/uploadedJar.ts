import { createHash } from 'node:crypto'
import { createReadStream, promises as fs, type BigIntStats } from 'node:fs'
import { strictArchiveFingerprintInfo, strictArchiveRead } from '../../src/main/archiveInspection'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { redactDiagnosticText } from '../../src/shared/redactDiagnosticText'
import { assertManagedPath } from './filePolicy'
import { jarDescriptors, maxUploadedJarEntries, uploadedJarPath, type JarComparisonSource, type JarDescriptor,
  type JarEntryChange, type UploadedJarComparison, type UploadedJarPage, type UploadedJarSource } from '../shared/uploadedJar'

const maxJarBytes = 64 * 1024 * 1024
const maxDescriptorBytes = 16 * 1024
const pageSize = 40
const comparePageBytes = 16 * 1024
const indexCache = new Map<string, { expires: number; value: Awaited<ReturnType<typeof indexJar>> }>()

const revisionOf = (stat: BigIntStats) => createHash('sha256').update([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')).digest('hex')
const conflict = () => Object.assign(Error('JAR 已变化，请重新打开附件'), { code: 'CONFLICT' })

async function indexJar(file: string, bytes: number, signal?: AbortSignal) {
  const entries = await strictArchiveFingerprintInfo(file, maxUploadedJarEntries, signal)
  const paths = new Set(entries.map(entry => entry.path))
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { end: bytes - 1, signal })) hash.update(chunk)
  return { entries, sha256: hash.digest('hex'), descriptors: jarDescriptors.filter(name => paths.has(name)),
    summary: { entries: entries.length, classEntries: entries.filter(entry => entry.path.endsWith('.class')).length,
      nestedJars: entries.filter(entry => uploadedJarPath(entry.path)).length } }
}

export async function loadJar(root: string, input: { path: string; revision?: string }, signal?: AbortSignal) {
  const relative = assertManagedPath(input.path)
  if (!uploadedJarPath(relative) || relative.includes('!/')) throw Error('请选择项目中的普通 .jar 附件')
  const target = await scopedFilePath(root, relative)
  const stat = await fs.stat(target, { bigint: true }).catch(error => {
    if (input.revision && error.code === 'ENOENT') throw conflict()
    throw error
  })
  if (!stat.isFile() || stat.size < 1 || stat.size > maxJarBytes) throw Error('JAR 预览支持不超过 64 MiB 的普通文件')
  const bytes = Number(stat.size), revision = revisionOf(stat)
  if (input.revision && input.revision !== revision) throw conflict()
  const key = target + '\0' + revision
  const cached = indexCache.get(key)
  const index = cached && cached.expires > Date.now() ? cached.value : await indexJar(target, bytes, signal)
  const source: UploadedJarSource = { path: relative, revision, bytes, sha256: index.sha256 }
  const confirm = async () => {
    const current = await fs.stat(target, { bigint: true }).catch(() => null)
    if (!current || revisionOf(current) !== revision) throw conflict()
    signal?.throwIfAborted()
    if (index !== cached?.value) {
      indexCache.set(key, { expires: Date.now() + 30_000, value: index })
      if (indexCache.size > 4) indexCache.delete(indexCache.keys().next().value!)
    }
  }
  return { target, source, index, confirm }
}

async function readDescriptor(jar: Awaited<ReturnType<typeof loadJar>>, entry: JarDescriptor, signal?: AbortSignal) {
  if (!jar.index.descriptors.includes(entry)) throw Error('所选声明文件不在此 JAR 中')
  if ((jar.index.entries.find(item => item.path === entry)?.size ?? 0) > maxDescriptorBytes) throw Error('声明文件超过 16 KiB 预览上限')
  const data = await strictArchiveRead(jar.target, entry, maxDescriptorBytes, maxUploadedJarEntries, signal)
  let text: string
  try {
    if (data.includes(0)) throw Error('Binary data')
    text = redactDiagnosticText(new TextDecoder('utf-8', { fatal: true }).decode(data))
  } catch { throw Error('声明文件不是有效的 UTF-8 文本') }
  if (Buffer.byteLength(text) > maxDescriptorBytes) throw Error('脱敏后超过 16 KiB 预览上限')
  return { path: entry, text }
}

export async function uploadedJarPage(root: string, input: { path: string; revision?: string; offset?: number; query?: string; entry?: JarDescriptor }, signal?: AbortSignal): Promise<UploadedJarPage> {
  const offset = input.offset ?? 0
  if ((offset > 0 || input.entry) && !input.revision) throw conflict()
  const jar = await loadJar(root, input, signal)
  const descriptor = input.entry ? await readDescriptor(jar, input.entry, signal) : undefined
  await jar.confirm()
  const { index, source } = jar
  const search = input.query?.trim().toLowerCase()
  const matching = search ? index.entries.filter(entry => entry.path.toLowerCase().includes(search)) : index.entries
  return { source, summary: index.summary, descriptors: index.descriptors,
    offset, nextOffset: offset + pageSize < matching.length ? offset + pageSize : null, entries: matching.slice(offset, offset + pageSize), ...(descriptor ? { descriptor } : {}) }
}

export async function comparisonSource(jar: Awaited<ReturnType<typeof loadJar>>, signal?: AbortSignal): Promise<JarComparisonSource> {
  for (const descriptor of ['fabric.mod.json', 'quilt.mod.json', 'velocity-plugin.json', 'META-INF/MANIFEST.MF'] as const) {
    if (!jar.index.descriptors.includes(descriptor)) continue
    try {
      const { text } = await readDescriptor(jar, descriptor, signal)
      let version: unknown
      if (descriptor === 'META-INF/MANIFEST.MF') {
        const main = text.replace(/\r\n?/g, '\n').split('\n\n', 1)[0].replace(/\n /g, '')
        version = /^Implementation-Version: (.+)$/im.exec(main)?.[1]
      } else {
        const manifest = JSON.parse(text)
        version = descriptor === 'quilt.mod.json' ? manifest?.quilt_loader?.version : manifest?.version
      }
      if (typeof version === 'string' && /^[A-Za-z0-9][\w.+-]{0,79}$/.test(version)) {
        return { ...jar.source, declaredVersion: { value: version, descriptor } }
      }
    } catch { signal?.throwIfAborted() }
  }
  return jar.source
}

export async function compareUploadedJars(root: string, input: { path: string; otherPath: string; revision?: string; otherRevision?: string; offset?: number }, signal?: AbortSignal): Promise<UploadedJarComparison> {
  const offset = input.offset ?? 0
  if (offset && (!input.revision || !input.otherRevision)) throw conflict()
  const left = await loadJar(root, input, signal)
  const right = await loadJar(root, { path: input.otherPath, revision: input.otherRevision }, signal)
  if (left.source.revision === right.source.revision) throw Error('请选择另一个 JAR 文件')
  for (const jar of [left, right]) {
    if (jar.index.entries.some(entry => entry.size > maxJarBytes) || jar.index.entries.reduce((size, entry) => size + entry.size, 0) > 1024 ** 3) {
      throw Error('JAR 的条目声明解压大小超过比较上限')
    }
  }
  const leftEntries = new Map(left.index.entries.map(entry => [entry.path, { size: entry.size, crc32: entry.crc32 }]))
  const rightEntries = new Map(right.index.entries.map(entry => [entry.path, { size: entry.size, crc32: entry.crc32 }]))
  const paths = [...new Set([...leftEntries.keys(), ...rightEntries.keys()])].sort()
  const summary = { added: 0, removed: 0, changed: 0, unchanged: 0, affectedBytesBefore: 0, affectedBytesAfter: 0 }
  const entries: JarEntryChange[] = []
  let totalChanges = 0, responseBytes = 2
  let nextOffset: number | null = null
  // Desktop research also classifies matching paths by uncompressed size and CRC32.
  for (const path of paths) {
    const before = leftEntries.get(path), after = rightEntries.get(path)
    const change = !before ? 'added' : !after ? 'removed' : before.size === after.size && before.crc32 === after.crc32 ? 'unchanged' : 'changed'
    summary[change]++
    if (change === 'unchanged') continue
    summary.affectedBytesBefore += before?.size ?? 0
    summary.affectedBytesAfter += after?.size ?? 0
    const position = totalChanges++
    if (position < offset || nextOffset !== null) continue
    const entry: JarEntryChange = { path, change, ...(before ? { before } : {}), ...(after ? { after } : {}) }
    responseBytes += Buffer.byteLength(JSON.stringify(entry)) + Number(entries.length > 0)
    if (entries.length >= pageSize || responseBytes > comparePageBytes) { nextOffset = position; continue }
    entries.push(entry)
  }
  const before = await comparisonSource(left, signal)
  const after = await comparisonSource(right, signal)
  await Promise.all([left.confirm(), right.confirm()])
  return { before, after, summary, method: 'zip-entry-crc32-size', runtimeCompatibility: 'not_evaluated', offset, nextOffset, entries }
}
