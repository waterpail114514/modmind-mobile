import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { build, version } from 'esbuild'

// Maintainer-only regeneration. APK and runtime builds use the pinned local asset.
assert.equal(version, '0.25.12')
const destination = path.resolve(import.meta.dirname, '../vendor/game-protocol')
const temporary = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temporary, 'modmind-protocol-build-'))
const dataRevision = 'bd8b5c6048e5af9694374b83f25f5b4aade619cc'
const dataUrl = 'https://raw.githubusercontent.com/PrismarineJS/minecraft-data/' + dataRevision

async function download(url, name, algorithm, digest, maxBytes) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  assert.ok(response.ok && response.body, `${name} HTTP ${response.status}`)
  const hash = createHash(algorithm)
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    assert.ok(size <= maxBytes, `${name} exceeded its size bound`)
    hash.update(chunk)
    chunks.push(chunk)
  }
  assert.equal(hash.digest(algorithm === 'sha512' ? 'base64' : 'hex'), digest, name)
  await fs.writeFile(path.join(root, name), Buffer.concat(chunks, size))
}

try {
  await Promise.all([
    download('https://registry.npmjs.org/minecraft-protocol/-/minecraft-protocol-1.68.0.tgz', 'protocol.tgz', 'sha512', 'atAGg/fhIVqyK6voWvED5QA+4ah65PNwpoDnkHawWhVzQbwFii77KcF6OpsU/Xlbi0o9GpihHiPdORSxXEA+Ug==', 256 * 1024),
    download(dataUrl + '/data/pc/1.21.1/protocol.json', 'protocol.json', 'sha256', 'e037db1c735c82f0c919c9f89f3286e6f7055dab6ba8947048d7fb5b9ad229da', 256 * 1024),
    download(dataUrl + '/data/pc/1.20/protocol.json', 'protocol-763.json', 'sha256', '3b4fb2620f5d08927f94509ae028b475f7ef3bf2e7eb987af499d3ad632765ad', 256 * 1024),
    ...['package.json', 'package-lock.json'].map(name => fs.copyFile(path.join(destination, name), path.join(root, name)))
  ])
  await fs.mkdir(path.join(root, 'protocol'))
  execFileSync('tar', ['-xf', 'protocol.tgz', '-C', 'protocol', '--strip-components=1'], { cwd: root, timeout: 30_000 })
  const npm = process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')
  const npmCommand = process.platform === 'win32' ? process.execPath : 'npm'
  const npmArgs = process.platform === 'win32' ? [npm] : []
  execFileSync(npmCommand, [...npmArgs, 'ci', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], { cwd: root, timeout: 120_000 })
  await assert.rejects(fs.access(path.join(root, 'node_modules/minecraft-data')), { code: 'ENOENT' })
  const result = await build({
    absWorkingDir: root,
    stdin: { resolveDir: root, contents: `
      const Client = require('./protocol/src/client');
      const {nameToMcOfflineUUID} = require('./protocol/src/datatypes/uuid');
      const installers = [require('./protocol/src/client/setProtocol'), require('./protocol/src/client/play'), require('./protocol/src/client/compress'), require('./protocol/src/client/keepalive')];
      module.exports = { Client, nameToMcOfflineUUID, installers };
    ` },
    bundle: true, minify: true, write: false, metafile: true, platform: 'node',
    plugins: [{ name: 'fixed-protocols', setup(builder) {
      // This probe never writes chat or owns an account/signing key.
      builder.onResolve({ filter: /^\.\/chat$/ }, args => args.importer.endsWith(path.join('client', 'play.js'))
        ? { path: 'chat', namespace: 'fixed-protocols' } : undefined)
      builder.onLoad({ filter: /^chat$/, namespace: 'fixed-protocols' }, () => ({ contents: 'module.exports = () => {}' }))
      builder.onResolve({ filter: /^minecraft-data$/ }, args => ({ path: args.path, namespace: 'fixed-protocols' }))
      builder.onLoad({ filter: /^minecraft-data$/, namespace: 'fixed-protocols' }, () => ({ resolveDir: root, contents: `
        const legacy = {version: 763, minecraftVersion: '1.20.1', majorVersion: '1.20', releaseType: 'release'};
        const modern = {version: 767, minecraftVersion: '1.21.1', majorVersion: '1.21', releaseType: 'release'};
        const shared = ['hasBundlePacket', 'profileKeySignatureV2', 'signedChat', 'useChatSessions'];
        const onlyModern = ['chatPacketsUseNbtComponents', 'hasConfigurationState', 'seperateSignedChatCommandPacket'];
        const inputs = [
          {protocol: require('./protocol-763.json'), version: legacy, features: new Set(shared)},
          {protocol: require('./protocol.json'), version: modern, features: new Set([...shared, ...onlyModern])}
        ];
        const data = Object.fromEntries(inputs.map(({protocol, version, features}) => [version.minecraftVersion, {protocol, version, supportFeature: name => features.has(name)}]));
        module.exports = requested => Object.hasOwn(data, requested) ? data[requested] : null;
        module.exports.versionsByMinecraftVersion = {pc: Object.fromEntries(inputs.map(({version}) => [version.minecraftVersion, version]))};
      ` }))
    } }],
  })
  const packages = new Set(['protocol'])
  for (const file of Object.keys(result.metafile.inputs)) {
    const match = /^((?:node_modules\/(?:@[^/]+\/)?[^/]+)+)\//.exec(file)
    if (match) packages.add(match[1])
  }
  const notices = ['Minecraft Java protocols 763 and 767 probe', '',
    'Protocol data: https://github.com/PrismarineJS/minecraft-data/tree/' + dataRevision,
    'PrismarineJS minecraft-data declares the MIT license in the pinned README.', '',
    'Source and locked build inputs: android-mobile/scripts/prepare-game-protocol.mjs and android-mobile/vendor/game-protocol/package-lock.json.', '']
  for (const relative of [...packages].sort()) {
    const directory = path.join(root, relative)
    const metadata = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'))
    const files = (await fs.readdir(directory)).filter(name => /^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(name)).sort()
    const declaredNotice = files.length === 0 && metadata.license === 'MIT'
      ? 'This pinned release declares MIT in package.json. Release: https://www.npmjs.com/package/' + metadata.name + '/v/' + metadata.version : undefined
    assert.ok(files.length > 0 || declaredNotice, `${metadata.name} must include its license notice`)
    notices.push(`===== ${metadata.name} ${metadata.version} (${metadata.license}) =====`, '',
      ...await Promise.all(files.map(name => fs.readFile(path.join(directory, name), 'utf8'))), declaredNotice ?? '', '')
  }
  const bytes = result.outputFiles[0].contents
  const gzipBytes = gzipSync(bytes).length
  assert.ok(gzipBytes < 256 * 1024 && bytes.length < 768 * 1024)
  const probe = path.join(root, 'probe.cjs')
  await fs.writeFile(probe, bytes)
  assert.equal(typeof createRequire(import.meta.url)(probe).Client, 'function')
  await fs.copyFile(probe, path.join(destination, 'probe.cjs'))
  await fs.writeFile(path.resolve(destination, '../../licenses/Minecraft-protocol.txt'), notices.join('\n'))
  console.log(JSON.stringify({ bytes: bytes.length, gzipBytes, sha256: createHash('sha256').update(bytes).digest('hex') }))
} finally {
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temporary)
  assert.ok(path.basename(resolved).startsWith('modmind-protocol-build-'))
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 })
}
