import { createHash } from 'node:crypto'
import { createReadStream, promises as fs, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { MANAGED_DIRECTORIES } from './filePolicy'

export const buildSourceScope = 'fabric-root-v1' as const
const localMetadata = new Set(['mobile.project.json', 'modmind-transfer.json'])
const maxFiles = 2048
const maxBytes = 32 * 1024 * 1024
const changed = () => Error('项目构建输入已改变或超出校验范围')
const identity = (stat: BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** Bounded snapshot of project-local files, including custom Gradle source directories. */
export async function captureBuildSource(root: string, owner?: AbortSignal) {
  const timeout = AbortSignal.timeout(3000)
  const signal = owner ? AbortSignal.any([owner, timeout]) : timeout
  const hashes: [string, string][] = []
  const metadata: [string, string][] = []
  let bytes = 0
  async function collect(relative: string, depth: number) {
    signal.throwIfAborted()
    if (depth > 24 || metadata.length >= maxFiles) throw changed()
    const file = path.join(root, relative)
    const stat = await fs.lstat(file, { bigint: true })
    const before = identity(stat)
    metadata.push([relative, before])
    if (stat.isDirectory()) {
      const directory = await fs.opendir(file)
      for await (const child of directory) await collect(relative + '/' + child.name, depth + 1)
    } else {
      if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(maxBytes)) throw changed()
      const length = Number(stat.size)
      bytes += length
      if (bytes > maxBytes) throw changed()
      let read = 0
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(file, { end: length, signal })) {
        read += chunk.length
        hash.update(chunk)
      }
      if (read !== length) throw changed()
      hashes.push([relative, hash.digest('hex')])
    }
    if (identity(await fs.lstat(file, { bigint: true })) !== before) throw changed()
  }
  const directory = await fs.opendir(root)
  for await (const child of directory) {
    if (!MANAGED_DIRECTORIES.has(child.name) && !localMetadata.has(child.name)) await collect(child.name, 0)
  }
  if (!hashes.some(([name]) => /^build\.gradle(?:\.kts)?$/.test(name))) throw changed()
  const digest = (rows: [string, string][]) => createHash('sha256').update(JSON.stringify(rows.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest('hex')
  return { revision: digest(hashes), checkpoint: digest(metadata) }
}

export async function jarOutputIdentity(root: string, name: string) {
  const file = await scopedFilePath(root, 'build/libs/' + name)
  const stat = await fs.lstat(file, { bigint: true })
  return stat.isFile() && stat.nlink === 1n ? identity(stat) : undefined
}

export async function existingJarOutputs(root: string) {
  const output = await scopedFilePath(root, 'build/libs')
  const result = new Map<string, string>()
  let names: string[]
  try { names = await fs.readdir(output) }
  catch (error) { if (missing(error)) return result; throw error }
  if (names.length > 128) throw Error('构建输出超过校验范围')
  for (const name of names) {
    if (!name.endsWith('.jar')) continue
    const observed = await jarOutputIdentity(root, name)
    if (observed) result.set(name, observed)
  }
  return result
}
