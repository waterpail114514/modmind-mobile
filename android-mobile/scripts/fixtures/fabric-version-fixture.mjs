import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import yazl from 'yazl'

export const fabricFixtures = {
  '1.20.1': { java: 17, classMajor: 61, api: '0.92.11+1.20.1' },
  '1.21.1': { java: 21, classMajor: 65 },
  '1.20.4': { java: 17, classMajor: 61, api: '0.97.3+1.20.4' },
  '1.21.4': { java: 21, classMajor: 65, api: '0.119.4+1.21.4' },
  '1.21.11': { java: 21, classMajor: 65, api: '0.141.6+1.21.11' }
}
export const loader = '0.19.3'
export const entrySource = namespace => `src/main/java/dev/modmind/${namespace}/ModMindEntry.java`
export const descriptorPath = 'src/main/resources/fabric.mod.json'

export async function fabricSourceZip(read, namespace, changes = {}) {
  const files = new Map()
  for (const relative of ['settings.gradle', 'gradle.properties', 'build.gradle', descriptorPath, entrySource(namespace)]) {
    files.set(relative, Buffer.from(changes[relative] ?? await read(relative)))
  }
  return fixtureSourceZip('standalone-fabric', files)
}

export async function fixtureSourceZip(root, files) {
  const archive = new yazl.ZipFile(), parts = []
  for (const [relative, content] of files) archive.addBuffer(content, root + '/' + relative)
  archive.end()
  await pipeline(archive.outputStream, new Writable({ write(chunk, _, callback) { parts.push(chunk); callback() } }))
  return Buffer.concat(parts)
}

export function readFixtureZip(bytes, wanted) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, jar) => {
      if (error) return reject(error)
      const entries = new Map()
      jar.on('error', reject)
      jar.on('end', () => resolve(entries))
      jar.on('entry', entry => {
        if (!wanted.has(entry.fileName)) return jar.readEntry()
        if (entry.uncompressedSize > 1024 * 1024 || entries.has(entry.fileName)) {
          jar.close()
          return reject(Error('Invalid fixture ZIP entry: ' + entry.fileName))
        }
        jar.openReadStream(entry, (error, input) => {
          if (error) return reject(error)
          const chunks = []
          input.on('error', reject)
          input.on('data', chunk => chunks.push(chunk))
          input.on('end', () => { entries.set(entry.fileName, Buffer.concat(chunks)); jar.readEntry() })
        })
      })
      jar.readEntry()
    })
  })
}

export async function verifyFabricJar(bytes, artifact, namespace, version, { requireApi = Boolean(fabricFixtures[version].api) } = {}) {
  assert.equal(bytes.length, artifact.size)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  assert.equal(sha256, artifact.sha256)
  const wanted = new Set(['fabric.mod.json', `dev/modmind/${namespace}/ModMindEntry.class`])
  const entries = await readFixtureZip(bytes, wanted)
  const descriptor = JSON.parse(entries.get('fabric.mod.json').toString('utf8'))
  const entry = entries.get(`dev/modmind/${namespace}/ModMindEntry.class`)
  assert.equal(entry.readUInt32BE(0), 0xcafebabe)
  const classMajor = entry.readUInt16BE(6), target = fabricFixtures[version]
  assert.equal(classMajor, target.classMajor)
  assert.equal(descriptor.id, namespace)
  assert.equal(descriptor.depends.minecraft, version)
  assert.equal(descriptor.depends.java, '>=' + target.java)
  assert.equal(descriptor.depends.fabricloader, '>=' + loader)
  if (requireApi) assert.equal(descriptor.depends['fabric-api'], '*')
  return { id: artifact.id, sha256, bytes: bytes.length, classMajor, version, javaTarget: target.java, descriptor }
}
