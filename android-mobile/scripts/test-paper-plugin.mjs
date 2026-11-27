import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

assert.ok(process.argv.includes('--accept-eula'), 'Pass --accept-eula after accepting https://www.minecraft.net/eula for the disposable server')
const mobile = path.resolve(import.meta.dirname, '..')
const proof = path.join(mobile, 'test-results/game-server-host/paper')
const managedLocalApi = process.argv.includes('--managed-local-api')
const managedArtifact = managedLocalApi || process.argv.includes('--managed-artifact')
const overworld = process.argv.includes('--overworld')
const managedPrefix = managedLocalApi ? 'managed-local-api' : 'managed-project'
const runPrefix = (managedLocalApi ? 'managed-local-api-runtime' : managedArtifact ? 'managed-runtime' : 'fixture') + (overworld ? '-overworld' : '')
const paper = path.resolve(process.env.MODMIND_TEST_PAPER_CORE ?? path.join(proof, 'paper-1.21.1-133.jar'))
const api = path.resolve(process.env.MODMIND_TEST_PAPER_API ?? path.join(proof, 'paper-api.jar'))
const spigotApi = process.argv.includes('--spigot-api') ? path.resolve(process.env.MODMIND_TEST_SPIGOT_API ?? path.join(proof, 'spigot-api.jar')) : undefined
const vanilla = path.resolve(process.env.MODMIND_TEST_SERVER_JAR ?? path.join(mobile, 'test-results/b00/downloads/server-1.21.1.jar'))
const javaHome = process.env.MODMIND_TEST_JAVA_HOME
assert.ok(javaHome, 'Set MODMIND_TEST_JAVA_HOME to Java 21 or newer with javac')
const tool = name => path.join(javaHome, 'bin', name + (process.platform === 'win32' ? '.exe' : ''))
const verify = async (file, bytes, sha256) => {
  const input = await fs.readFile(file)
  assert.equal(input.length, bytes, file)
  assert.equal(createHash('sha256').update(input).digest('hex'), sha256, file)
}
await Promise.all([
  verify(paper, 49394394, '39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9'),
  verify(api, 2344886, 'b8df3e7f2739e21072a5263e41b307bd30cfa8d8f72258ce27973167f8ad07c0'),
  verify(vanilla, 51627615, 'e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb'),
  ...(spigotApi ? [verify(spigotApi, 1604974, '9e2123934c3dca1b561a4932b9e8ec33d048725759691e7dbfd649e52c197756')] : [])
])

const root = await fs.realpath(os.tmpdir())
const temporary = await fs.mkdtemp(path.join(root, 'modmind-paper-proof-'))
const lines = []
try {
  const source = await build({ absWorkingDir: mobile, stdin: { resolveDir: mobile, contents: `
    export { pluginTemplateFiles } from '../feature-plugins/studio-server-plugin/src/main/pluginTemplates'
    export { archiveEntries, archiveRead } from '../src/main/archiveInspection'
    export { inspectPluginJar } from '../src/main/serverPluginService'
    export { verifyMobilePluginArtifact } from './backend/serverPlugin'
  ` }, platform: 'node', format: 'esm', bundle: true, write: false, external: ['electron'],
  banner: { js: `import {createRequire as testRequire} from 'node:module'; const require = testRequire(${JSON.stringify(import.meta.url)})` } })
  const { pluginTemplateFiles, archiveEntries, archiveRead, inspectPluginJar, verifyMobilePluginArtifact } = await import('data:text/javascript;base64,' + Buffer.from(source.outputFiles[0].text).toString('base64'))
  const project = path.join(temporary, 'project')
  const classes = path.join(project, 'classes')
  const compileInputs = path.join(project, 'api')
  const serverRoot = path.join(temporary, 'instance')
  await Promise.all([classes, compileInputs, path.join(serverRoot, 'plugins'), path.join(serverRoot, 'cache')].map(directory => fs.mkdir(directory, { recursive: true })))
  const profile = { kind: 'server-plugin', loader: 'paper', javaVersion: 21, minecraftVersion: '1.21.1',
    name: 'ModMind Paper fixture', namespace: 'mm_paper', path: project }
  const template = pluginTemplateFiles(profile)
  const entryName = Object.keys(template).find(file => file.endsWith('/PluginEntry.java'))
  const entry = path.join(project, entryName)
  await fs.mkdir(path.dirname(entry), { recursive: true })
  await fs.writeFile(entry, template[entryName])
  const apiFiles = (await archiveEntries(paper)).filter(file => /^META-INF\/libraries\/(?:net\/kyori\/|net\/md-5\/|org\/jetbrains\/annotations\/).+\.jar$/.test(file))
  assert.ok(apiFiles.some(file => file.includes('/adventure-api/4.17.0/')))
  await Promise.all(apiFiles.map(async file => fs.writeFile(path.join(compileInputs, path.basename(file)), await archiveRead(paper, file))))
  const compile = (file, compileApi = api, output = classes) => execFileSync(tool('javac'), ['-J-Duser.language=en', '-J-Duser.country=US', '--release', '21', '-encoding', 'UTF-8', '-cp', `${compileApi}${path.delimiter}${compileInputs}${path.sep}*`, '-d', output, file],
    { cwd: project, timeout: 20_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  compile(entry)
  const pluginDescriptor = template['src/main/resources/plugin.yml'].replace('${version}', '0.1.0')
  await fs.mkdir(path.join(project, 'src/main/resources'), { recursive: true })
  await fs.writeFile(path.join(project, 'src/main/resources/plugin.yml'), template['src/main/resources/plugin.yml'])
  await fs.writeFile(path.join(classes, 'plugin.yml'), pluginDescriptor)
  await fs.writeFile(path.join(classes, 'config.yml'), template['src/main/resources/config.yml'])
  await fs.mkdir(path.join(classes, 'META-INF'))
  for (const name of ['LICENSE-template.txt', 'LICENSE-template-GPL.txt', 'TEMPLATE-NOTICE.md']) await fs.writeFile(path.join(classes, 'META-INF', name), template[name])
  const outputJar = managedArtifact ? path.join(proof, managedPrefix + '.jar') : path.join(project, 'mm_paper-0.1.0.jar')
  if (!managedArtifact) execFileSync(tool('jar'), ['--create', '--file', outputJar, '-C', classes, '.'], { timeout: 20_000 })
  const descriptor = await inspectPluginJar(outputJar)
  assert.deepEqual(await verifyMobilePluginArtifact(profile, outputJar), descriptor)
  assert.equal(descriptor.name, 'mm_paper')
  assert.equal(descriptor.apiVersion, '1.21.1')
  assert.deepEqual(descriptor.commands, ['mm_paper'])
  const artifactSha256 = createHash('sha256').update(await fs.readFile(outputJar)).digest('hex')
  if (managedArtifact) {
    const { sha256 } = JSON.parse(await fs.readFile(path.join(proof, managedPrefix + '-evidence.json'), 'utf8'))
    assert.equal(artifactSha256, sha256, 'Managed build artifact changed before deployment')
  }
  const entryClass = path.join(classes, descriptor.main.replaceAll('.', '/') + '.class')
  const tooNew = await fs.readFile(entryClass)
  tooNew.writeUInt16BE(66, 6)
  await fs.writeFile(entryClass, tooNew)
  const incompatible = path.join(project, 'java-22-plugin.jar')
  execFileSync(tool('jar'), ['--create', '--file', incompatible, '-C', classes, '.'], { timeout: 20_000 })
  await assert.rejects(verifyMobilePluginArtifact(profile, incompatible), /入口类无法在 Java 21 中加载/)
  const broken = template[entryName].replace('saveDefaultConfig();', 'getServer().modmindNonexistentSymbol();')
  await fs.writeFile(entry, broken)
  let diagnostic
  assert.throws(() => compile(entry), error => {
    diagnostic = String(error.stderr)
    return /PluginEntry\.java:\d+: error: cannot find symbol/.test(diagnostic) && diagnostic.includes('method modmindNonexistentSymbol()')
  })
  console.log('PASS real Paper API compiles the desktop starter, identifies JAR descriptor and reports the missing symbol with source location')
  let spigotCompile
  if (spigotApi) {
    const profile = { kind: 'server-plugin', loader: 'spigot', javaVersion: 21, minecraftVersion: '1.21.1',
      name: 'ModMind Spigot fixture', namespace: 'mm_spigot', path: path.join(temporary, 'spigot') }
    const template = pluginTemplateFiles(profile)
    const source = Object.keys(template).find(file => file.endsWith('/PluginEntry.java'))
    const entry = path.join(profile.path, source)
    const output = path.join(profile.path, 'classes')
    const resources = path.join(profile.path, 'src/main/resources')
    await Promise.all([path.dirname(entry), output, resources].map(directory => fs.mkdir(directory, { recursive: true })))
    await fs.writeFile(entry, template[source])
    await fs.writeFile(path.join(resources, 'plugin.yml'), template['src/main/resources/plugin.yml'])
    await fs.writeFile(path.join(output, 'plugin.yml'), template['src/main/resources/plugin.yml'].replace('${version}', '0.1.0'))
    compile(entry, spigotApi, output)
    const jar = path.join(profile.path, 'spigot-fixture.jar')
    execFileSync(tool('jar'), ['--create', '--file', jar, '-C', output, '.'], { timeout: 20_000 })
    const descriptor = await verifyMobilePluginArtifact(profile, jar)
    assert.equal(descriptor.name, 'mm_spigot')
    assert.equal(descriptor.apiVersion, '1.21.1')
    spigotCompile = { api: '1.21.1-R0.1-20241022.152140-54', descriptor,
      artifactSha256: createHash('sha256').update(await fs.readFile(jar)).digest('hex') }
    console.log('PASS actual Spigot 1.21.1 API compiler and verified Java 21 Bukkit plugin JAR')
  }

  const listener = net.createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  listener.close()
  await once(listener, 'close')
  await Promise.all([
    fs.copyFile(vanilla, path.join(serverRoot, 'cache', 'mojang_1.21.1.jar')),
    fs.copyFile(outputJar, path.join(serverRoot, 'plugins', path.basename(outputJar))),
    fs.writeFile(path.join(serverRoot, 'eula.txt'), 'eula=true\n'),
    ...(overworld ? [fs.writeFile(path.join(serverRoot, 'bukkit.yml'), 'settings:\n  allow-end: false\n')] : []),
    fs.writeFile(path.join(serverRoot, 'server.properties'), ['server-ip=127.0.0.1', 'server-port=' + port, 'online-mode=true',
      'max-players=1', 'enable-rcon=false', 'enable-query=false', 'enable-status=false', 'view-distance=2', 'simulation-distance=3',
      'white-list=true', 'enforce-whitelist=true', ...(overworld ? ['allow-nether=false'] : []),
      'spawn-animals=false', 'spawn-monsters=false', 'spawn-npcs=false', 'generate-structures=false', 'level-type=minecraft\\:flat',
      'generator-settings=' + JSON.stringify({ biome: 'minecraft:plains', layers: [{ block: 'minecraft:bedrock', height: 1 },
        { block: 'minecraft:dirt', height: 2 }, { block: 'minecraft:grass_block', height: 1 }] }), ''].join('\n'))
  ])
  const selector = process.platform === 'win32' ? ['-Djava.nio.channels.spi.SelectorProvider=sun.nio.ch.WindowsSelectorProvider',
    `-Djdk.net.unixdomain.tmpdir=${process.env.MODMIND_TEST_JAVA_SOCKET_TMP ?? root}`] : []
  const started = Date.now()
  const server = spawn(tool('java'), [...selector, '-Xmx1024m', '-XX:ActiveProcessorCount=2', '-Dfile.encoding=UTF-8',
    '-jar', paper, 'nogui'], { cwd: serverRoot, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = once(server, 'exit')
  exited.catch(() => {})
  for (const stream of [server.stdout, server.stderr]) readline.createInterface({ input: stream }).on('line', line => lines.push(line))
  server.stdin.on('error', () => {})
  const wait = async (find, duration) => {
    const deadline = Date.now() + duration
    while (Date.now() < deadline && server.exitCode === null && server.signalCode === null) {
      const match = find()
      if (match) return match
      await delay(50)
    }
    throw Error(lines.slice(-24).join('\n') || 'Paper fixture did not respond')
  }
  try {
    await wait(() => lines.find(line => /Done \(/.test(line)), 120_000)
    const startupMs = Date.now() - started
    assert.ok(lines.some(line => /Paper version 1\.21\.1-133/.test(line)), lines.slice(0, 40).join('\n'))
    const enabled = lines.find(line => /\[mm_paper\] Enabled 0\.1\.0$/.test(line))
    assert.ok(enabled, lines.slice(-20).join('\n'))
    const from = lines.length
    server.stdin.write('mm_paper:mm_paper\nminecraft:say MODMIND_PAPER_FENCE\n')
    await wait(() => lines.slice(from).find(line => line.includes('MODMIND_PAPER_FENCE')), 10_000)
    const command = lines.slice(from).find(line => /mm_paper 0\.1\.0$/.test(line))
    assert.ok(command, lines.slice(from).join('\n'))
    server.stdin.write('minecraft:stop\n')
    const timeout = setTimeout(() => server.kill(), 15_000)
    try { assert.deepEqual(await exited, [0, null]) }
    finally { clearTimeout(timeout) }
    assert.ok(lines.some(line => /\[mm_paper\] Disabled 0\.1\.0$/.test(line)))
    if (overworld) assert.ok(!lines.some(line => /Preparing start region for dimension minecraft:(?:the_end|the_nether)/.test(line)))
    await fs.writeFile(path.join(proof, runPrefix + '-evidence.json'), JSON.stringify({ paper: '1.21.1-133', descriptor, artifactSha256,
      compiler: diagnostic.trim().split(/\r?\n/).slice(0, 5), startupMs, overworld, enabled, command, exited: 0, spigotCompile }, null, 2) + '\n')
    console.log('PASS real isolated Paper 1.21.1 enables the built plugin, executes its status command, and disables cleanly')
  } finally {
    if (server.exitCode === null && server.signalCode === null) { server.kill(); await exited.catch(() => {}) }
  }
} finally {
  await fs.writeFile(path.join(proof, runPrefix + '-java.log'), lines.join('\n') + '\n')
  const resolved = await fs.realpath(temporary)
  assert.equal(path.dirname(resolved), root)
  assert.ok(path.basename(resolved).startsWith('modmind-paper-proof-'))
  await fs.rm(resolved, { recursive: true, force: true, maxRetries: 5 })
}
