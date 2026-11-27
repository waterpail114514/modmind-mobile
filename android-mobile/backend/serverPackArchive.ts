import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Writable, type Readable } from 'node:stream'
import yauzl from 'yauzl'
import yazl from 'yazl'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { MODPACK_CONTENT_INVENTORY_FILE, readStoredInventory } from '../../src/main/modpackContentMetadata'
import type { ProjectInfo } from '../../src/shared/types'
import { fabricProfileSource, fabricServerLibraries, fabricServerVersion, officialServerCore, serverJavaProfile } from '../shared/gameServer'

export const serverPackMaxBytes = 128 * 1024 * 1024
const maxConfigBytes = 32 * 1024 * 1024
const manifestName = 'modmind-server-pack.json'
const archiveDate = new Date('2000-01-01T00:00:00Z')
export type ServerPackFile = { relative: string; file: string; bytes: number; sha256?: string }

function portableName(relative: string) {
  if (Buffer.byteLength(relative) > 400 || relative.split('/').some(part =>
    !part || /[<>:"|?*\\\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw Error('服务端包内文件名不兼容 Windows：' + relative)
  }
  return relative
}

async function streamHash(stream: Readable, expected: number, signal: AbortSignal) {
  const hash = createHash('sha256')
  let bytes = 0
  await pipeline(stream, new Writable({
    write(chunk: Buffer, _encoding, done) {
      bytes += chunk.length
      if (bytes > expected) return done(Error('服务端包文件在读取时变大'))
      hash.update(chunk)
      done()
    }
  }), { signal })
  if (bytes !== expected) throw Error('服务端包文件大小不匹配')
  return hash.digest('hex')
}

export async function serverPackConfigs(project: ProjectInfo, signal: AbortSignal) {
  const projectRoot = project.path
  await scopedFilePath(projectRoot, MODPACK_CONTENT_INVENTORY_FILE)
  const inventory = await readStoredInventory(project)
  const clientFiles = new Set(inventory.items.filter(item => item.scope === 'client').map(item => item.path.toLowerCase()))
  const files: ServerPackFile[] = []
  const overlaid = new Map<string, ServerPackFile>()
  let bytes = 0
  let entries = 0
  async function scan(relative: string, output: string, depth: number, serverLayer = false) {
    signal.throwIfAborted()
    const logical = relative.replace(/^(?:overrides|server-overrides)\//, '').toLowerCase()
    if (/^kubejs\/(?:client_scripts|assets)(?:\/|$)/.test(logical) || !serverLayer && clientFiles.has(logical)) return
    if (depth > 24 || ++entries > 1500) throw Error('服务端配置目录超过文件数或深度上限')
    const file = await scopedFilePath(projectRoot, portableName(relative))
    const stat = await fs.lstat(file).catch(error => { if (error.code === 'ENOENT' && depth === 0) return undefined; throw error })
    if (!stat) return
    if (stat.isDirectory()) {
      const directory = await fs.opendir(file)
      for await (const entry of directory) await scan(relative + '/' + entry.name, output + '/' + entry.name, depth + 1, serverLayer)
      return
    }
    if (depth === 0 || !stat.isFile() || stat.nlink !== 1 || (bytes += stat.size) > maxConfigBytes) {
      throw Error('服务端配置需要普通文件，合计不超过 32 MiB')
    }
    const row = { relative: portableName(output), file, bytes: stat.size }
    if (serverLayer) {
      const key = row.relative.toLowerCase()
      if (overlaid.has(key)) throw Error('服务端专用配置路径冲突：' + row.relative)
      overlaid.set(key, row)
    } else files.push(row)
  }
  for (const root of ['config', 'defaultconfigs', 'kubejs']) {
    await scan(root, root, 0)
    await scan('overrides/' + root, root, 0)
    await scan('server-overrides/' + root, root, 0, true)
  }
  await scan('overrides/datapacks', 'world/datapacks', 0)
  await scan('server-overrides/datapacks', 'world/datapacks', 0, true)
  const result = files.filter(file => {
    const override = overlaid.get(file.relative.toLowerCase())
    if (override && override.relative !== file.relative) throw Error('覆盖层仅大小写不同：' + file.relative)
    return !override
  }).concat([...overlaid.values()])
  return { files: result, bytes: result.reduce((sum, file) => sum + file.bytes, 0) }
}

const coreCheck = officialServerCore.sha256 + '  server.jar'
const javaArguments = ['-Xms' + serverJavaProfile.minHeapMiB + 'm', '-Xmx' + serverJavaProfile.maxHeapMiB + 'm',
  '-XX:ActiveProcessorCount=' + serverJavaProfile.processors, '-Dfile.encoding=UTF-8', '-Dfabric.gameJarPath=server.jar',
  '-cp', 'runtime/lib/*', 'net.fabricmc.loader.impl.launch.server.FabricServerLauncher', 'nogui'].map(argument => "'" + argument + "'")
const startShell = `#!/bin/sh
set -eu
cd "$(dirname "$0")"
java_bin=java
if [ -n "${'${JAVA_HOME:-}'}" ]; then java_bin="$JAVA_HOME/bin/java"; fi
"$java_bin" -version 2>&1 | grep -Eq 'version "21([."]|$)' || { echo 'Java 21 is required'; exit 1; }
grep -Eq '^eula=true[[:space:]]*$' eula.txt || { echo 'Review the Minecraft EULA and set eula=true to continue'; exit 1; }
check_hashes() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum -c "$1"; else shasum -a 256 -c "$1"; fi
}
check_hashes checksums.sha256
if [ ! -f server.jar ]; then
  curl --fail --proto '=https' --max-time 180 --max-filesize ${officialServerCore.bytes} '${officialServerCore.url}' -o server.jar.pending
  if ! printf '%s\\n' '${officialServerCore.sha256}  server.jar.pending' | check_hashes -; then rm -f server.jar.pending; exit 1; fi
  mv server.jar.pending server.jar
fi
printf '%s\\n' '${coreCheck}' | check_hashes -
exec "$java_bin" ${javaArguments.join(' ')}
`
const startWindows = `$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$javaBin = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin/java.exe' } else { 'java.exe' }
$javaVersion = (& $javaBin -version 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0 -or $javaVersion -notmatch 'version "21([."]|$)') { throw 'Java 21 is required' }
if (!(Select-String -LiteralPath 'eula.txt' -Pattern '^eula=true\\s*$' -Quiet)) { throw 'Review the Minecraft EULA and set eula=true to continue' }
function Test-PackFile($file, $hash) {
  if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $hash) { throw "Hash mismatch for $file" }
}
foreach ($line in Get-Content -LiteralPath 'checksums.sha256' -Encoding UTF8) {
  Test-PackFile $line.Substring(66) $line.Substring(0, 64)
}
if (!(Test-Path -LiteralPath 'server.jar' -PathType Leaf)) {
  & curl.exe --fail --proto '=https' --max-time 180 --max-filesize ${officialServerCore.bytes} '${officialServerCore.url}' -o 'server.jar.pending'
  if ($LASTEXITCODE -ne 0) { throw 'Official core download failed' }
  try { Test-PackFile 'server.jar.pending' '${officialServerCore.sha256}' }
  catch { Remove-Item -LiteralPath 'server.jar.pending' -Force; throw }
  Move-Item -LiteralPath 'server.jar.pending' -Destination 'server.jar'
}
Test-PackFile 'server.jar' '${officialServerCore.sha256}'
$javaArguments = @(${javaArguments.join(', ')})
& $javaBin @javaArguments
exit $LASTEXITCODE
`

function readZip(file: string) {
  return new Promise<yauzl.ZipFile>((resolve, reject) => yauzl.open(file, { lazyEntries: true, validateEntrySizes: true },
    (error, zip) => error || !zip ? reject(error ?? Error('无法回读服务端包')) : resolve(zip)))
}

async function verifyArchive(file: string, expected: Map<string, { bytes: number; sha256: string }>, signal: AbortSignal) {
  const zip = await readZip(file)
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on('error', reject)
      zip.on('end', resolve)
      zip.on('entry', (entry: yauzl.Entry) => {
        void (async () => {
          signal.throwIfAborted()
          const record = expected.get(entry.fileName)
          if (!record || record.bytes !== entry.uncompressedSize) throw Error('服务端包回读条目不匹配')
          const stream = await new Promise<Readable>((resolveStream, rejectStream) =>
            zip.openReadStream(entry, (error, value) => error || !value ? rejectStream(error) : resolveStream(value)))
          if (await streamHash(stream, record.bytes, signal) !== record.sha256) throw Error('服务端包条目哈希回读失败：' + entry.fileName)
          expected.delete(entry.fileName)
          zip.readEntry()
        })().catch(reject)
      })
      zip.readEntry()
    })
    if (expected.size) throw Error('服务端包回读缺少文件')
  } finally { zip.close() }
}

export async function writeServerPackArchive(destination: string, files: ServerPackFile[], loaderFiles: string[],
  input: { revision: string; projectName: string }, signal: AbortSignal) {
  const sources = [...files, ...fabricServerLibraries.map((library, index) => ({
    file: loaderFiles[index], relative: 'runtime/lib/' + library.fileName, bytes: library.bytes, sha256: library.sha256
  }))].sort((a, b) => a.relative < b.relative ? -1 : a.relative === b.relative ? 0 : 1)
  if (sources.reduce((total, source) => total + source.bytes, 0) > serverPackMaxBytes) throw Error('服务端包原始内容超过 128 MiB')
  const paths = new Set<string>()
  const payload: { path: string; bytes: number; sha256: string }[] = []
  for (const source of sources) {
    signal.throwIfAborted()
    const relative = portableName(source.relative)
    if (paths.has(relative.toLowerCase())) throw Error('服务端包文件名冲突：' + relative)
    paths.add(relative.toLowerCase())
    const hash = source.sha256 ?? await streamHash(createReadStream(source.file), source.bytes, signal)
    payload.push({ path: relative, bytes: source.bytes, sha256: hash })
  }
  const buffers = new Map([
    ['checksums.sha256', payload.filter(entry => entry.path.startsWith('mods/') || entry.path.startsWith('runtime/lib/'))
      .map(entry => entry.sha256 + '  ' + entry.path).join('\n') + '\n'],
    ['eula.txt', '# https://www.minecraft.net/en-us/eula\neula=false\n'],
    ['server.properties', 'server-ip=127.0.0.1\nonline-mode=true\nenable-rcon=false\n'],
    ['start.sh', startShell],
    ['start.ps1', startWindows],
    ['README.txt', 'ModMind Minecraft 1.21.1 / Fabric 0.19.3\nJava 21 is required. Read the Minecraft EULA before setting eula=true in eula.txt.\nRun start.ps1 in PowerShell 7 or sh start.sh on Linux/macOS.\nThe official Minecraft server.jar is verified and downloaded separately as needed.\nThe server listens on loopback by default.\n']
  ])
  const manifest = {
    format: 'modmind-server-pack', version: 1, ...input, minecraft: officialServerCore.version, fabric: fabricServerVersion,
    java: serverJavaProfile, profileSource: fabricProfileSource, externalCore: officialServerCore,
    files: [...payload, ...Array.from(buffers, ([file, text]) => ({ path: file, bytes: Buffer.byteLength(text),
      sha256: createHash('sha256').update(text).digest('hex') }))]
  }
  const manifestText = JSON.stringify(manifest, null, 2) + '\n'
  buffers.set(manifestName, manifestText)
  const zip = new yazl.ZipFile()
  const output = zip.outputStream as Readable
  zip.on('error', error => output.destroy(error))
  const writing = pipeline(output, createWriteStream(destination, { flags: 'wx' }), { signal })
  try {
    for (const source of sources) zip.addFile(source.file, source.relative, { compress: false, mtime: archiveDate })
    for (const [file, content] of buffers) zip.addBuffer(Buffer.from(content), file, { mtime: archiveDate })
    zip.end()
    await writing
  } catch (error) {
    output.destroy()
    await writing.catch(() => {})
    throw error
  }
  const expected = new Map(manifest.files.map(entry => [entry.path, entry]))
  expected.set(manifestName, { path: manifestName, bytes: Buffer.byteLength(manifestText),
    sha256: createHash('sha256').update(manifestText).digest('hex') })
  await verifyArchive(destination, expected, signal)
  return { files: manifest.files.length, revision: input.revision }
}
