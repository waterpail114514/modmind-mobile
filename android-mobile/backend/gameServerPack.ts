import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import type { ServerPackDeploymentReceipt } from '../shared/serverPack'
import { verifyBytes } from './gameServerFiles'
import type { MobileServerPack } from './serverPack'

type PackFiles = Awaited<ReturnType<MobileServerPack['deploymentFiles']>>
const projectIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const jarPattern = /^[a-f0-9]{64}\.jar$/
const listName = 'modmind-pack-mods.txt'

async function regularFile(file: string, bytes: number) {
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size !== bytes) throw Error('整合包文件缺失、已变化或不是普通文件')
}

export async function stageGameServerPack(projectId: string, files: PackFiles, cache: string, instance: string, signal: AbortSignal) {
  if (!projectIdPattern.test(projectId)) throw Error('项目标识无效')
  const { plan, jars, mutable } = files
  const disk = await fs.statfs(instance, { bigint: true })
  if (disk.bavail * disk.bsize < 4n * 1024n ** 3n + BigInt(plan.jarBytes + plan.mutableBytes)) {
    throw Error('整合包隔离部署需保留 4 GiB 加预计部署空间')
  }
  await fs.mkdir(cache, { recursive: true, mode: 0o700 })
  const directory = await scopedFilePath(cache, projectId)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const kept = new Set(jars.map(jar => jar.sha256 + '.jar'))
  if ([...kept].some(name => !jarPattern.test(name))) throw Error('整合包 JAR 哈希无效')
  const created: string[] = []
  const receipt: ServerPackDeploymentReceipt = { revision: plan.revision, mods: jars.length, copiedJars: 0, copiedJarBytes: 0,
    reusedJars: 0, reusedJarBytes: 0, mutableFiles: mutable.length, mutableBytes: plan.mutableBytes }
  try {
    // Discard stale cache before copying so repeated interruption cannot
    // accumulate one partial cache per project.
    for (const entry of await fs.readdir(cache, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (entry.isDirectory() && entry.name !== projectId && projectIdPattern.test(entry.name)) {
        await fs.rm(await scopedFilePath(cache, entry.name), { recursive: true, force: true })
      }
    }
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      signal.throwIfAborted()
      if (entry.isFile() && (jarPattern.test(entry.name) && !kept.has(entry.name)
        || entry.name.endsWith('.pending') && jarPattern.test(entry.name.slice(0, -8)))) {
        await fs.rm(await scopedFilePath(directory, entry.name), { force: true })
      }
    }
    for (const jar of jars) {
      signal.throwIfAborted()
      const name = jar.sha256 + '.jar'
      const target = await scopedFilePath(directory, name)
      const reusable = await regularFile(target, jar.bytes)
        .then(() => verifyBytes(createReadStream(target), jar, signal))
        .then(() => true, () => false)
      signal.throwIfAborted()
      if (reusable) {
        receipt.reusedJars++
        receipt.reusedJarBytes += jar.bytes
        continue
      }
      const pending = await scopedFilePath(directory, name + '.pending')
      await fs.rm(pending, { force: true })
      try {
        await regularFile(jar.file, jar.bytes)
        await verifyBytes(createReadStream(jar.file), jar, signal, pending)
        signal.throwIfAborted()
        await fs.rename(pending, target)
        created.push(target)
        if (process.platform !== 'win32') await fs.chmod(target, 0o400)
      } finally { await fs.rm(pending, { force: true }) }
      receipt.copiedJars++
      receipt.copiedJarBytes += jar.bytes
    }
    for (const file of mutable) {
      signal.throwIfAborted()
      await regularFile(file.file, file.bytes)
      const output = await scopedFilePath(instance, file.relative)
      await fs.mkdir(path.dirname(output), { recursive: true, mode: 0o700 })
      await verifyBytes(createReadStream(file.file), file, signal, output)
    }
    // Fabric's list file is relative to the fresh Java working directory.
    const list = [...kept].map(name => path.relative(instance, path.join(directory, name)).split(path.sep).join('/')).join('\n')
    if (list) await fs.writeFile(path.join(instance, listName), list + '\n', { flag: 'wx', mode: 0o600 })
    signal.throwIfAborted()
    return { receipt, argument: list ? '-Dfabric.addMods=@' + listName : undefined }
  } catch (error) {
    await Promise.allSettled(created.map(file => fs.rm(file, { force: true })))
    throw error
  }
}
