import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import yazl from 'yazl'

export async function fabricFixture(directory, providedLoader, checkPack = false) {
  const loader = providedLoader ?? path.join(directory, 'fabric-loader.jar')
  await fs.mkdir(directory, { recursive: true })
  if (!providedLoader) {
    const response = await fetch('https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.19.3/fabric-loader-0.19.3.jar', { signal: AbortSignal.timeout(30_000) })
    assert.ok(response.ok)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.length, 1976502)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), '73eed8c34bbad0320a2a3cba5346351e822f74f82b3f3c060574068474132958')
    await fs.writeFile(loader, bytes)
  }
  await fs.writeFile(path.join(directory, 'Initializer.java'), `
    import net.fabricmc.api.DedicatedServerModInitializer;
    public class Initializer implements DedicatedServerModInitializer {
      public void onInitializeServer() {
        System.out.println("MODMIND_FABRIC_INITIALIZER_OK");
        ${checkPack ? `
        try {
          var config = java.nio.file.Path.of("config/probe.json");
          System.out.println("MODMIND_PACK_CONFIG=" + java.nio.file.Files.readString(config).trim());
          java.nio.file.Files.writeString(config, "runtime mutation");
          System.out.println("MODMIND_PACK_USER_WORLD_PRESENT=" + java.nio.file.Files.exists(java.nio.file.Path.of("world/should-not-copy.txt")));
        } catch (java.io.IOException failure) { throw new RuntimeException(failure); }
        ` : ''}
      }
    }
  `)
  const javac = spawnSync(process.env.MODMIND_TEST_JAVAC || 'javac', ['--release', '21', '-cp', loader, 'Initializer.java'], { cwd: directory, encoding: 'utf8' })
  assert.equal(javac.status, 0, javac.stderr || javac.error?.message)
  return async function jar(destination, minimum = '0.19.3') {
    const descriptor = { schemaVersion: 1, id: 'modmind_test', version: '1.0.0', environment: 'server',
      entrypoints: { server: ['Initializer'] }, depends: { fabricloader: '>=' + minimum, minecraft: '1.21.1' } }
    const zip = new yazl.ZipFile()
    zip.addFile(path.join(directory, 'Initializer.class'), 'Initializer.class')
    zip.addBuffer(Buffer.from(JSON.stringify(descriptor)), 'fabric.mod.json')
    zip.addBuffer(Buffer.alloc(1024), 'fixture-padding.bin', { compress: false })
    zip.end()
    await pipeline(zip.outputStream, createWriteStream(destination))
  }
}
