// Run with exclusive access to the unlocked dev.modmind debug package and its 19087 forward.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parse as parseToml } from 'smol-toml'
import { command, measure, output as sampleRoot, overBudget, sample } from './b00-device.mjs'
import { phonePage } from './phone-page.mjs'
import { phoneRpc as rpc, phoneToken } from './phone-rpc.mjs'
import { entrySource, fabricFixtures, fabricSourceZip, fixtureSourceZip, readFixtureZip, verifyFabricJar } from './fixtures/fabric-version-fixture.mjs'
import { phoneConnectProxy, restorePhoneProxy } from './fixtures/phone-connect-proxy.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT ||= '19087'
const args = process.argv.slice(2)
const argument = name => args.find(value => value.startsWith(name + '='))?.slice(name.length + 1)
const stamp = Date.now()
const online = args.includes('--online'), setupOnly = args.includes('--setup-only')
const importFrom = argument('--import-from'), buildFrom = argument('--build-from')
const from = importFrom ?? buildFrom
assert.ok(!(importFrom && buildFrom))
assert.ok(!args.includes('--tunnel') || online && !setupOnly, '--tunnel requires an explicit --online build')
const prior = from ? JSON.parse(await fs.readFile(path.resolve(from), 'utf8')) : undefined
const managed = {
  quilt: { label: 'Quilt', version: '1.20.1', java: 17, gradle: '8.9', loaderVersion: '0.27.1', descriptor: 'quilt.mod.json', host: 'maven.quiltmc.org' },
  forge: { label: 'Forge', version: '1.20.1', java: 17, gradle: '8.12.1', loaderVersion: '1.20.1-47.4.0', descriptor: 'META-INF/mods.toml', host: 'maven.minecraftforge.net' },
  neoforge: { label: 'NeoForge', version: '1.21.1', java: 21, gradle: '9.2.1', loaderVersion: '21.1.244', descriptor: 'META-INF/neoforge.mods.toml', host: 'maven.neoforged.net' }
}
const loader = argument('--loader') ?? prior?.loader ?? 'fabric'
assert.ok(loader === 'fabric' || Object.hasOwn(managed, loader), 'Unknown loader')
const version = argument('--target') ?? prior?.version ?? managed[loader]?.version ?? '1.20.1'
const target = loader === 'fabric' ? fabricFixtures[version] : managed[loader]
assert.ok(target && (loader === 'fabric' ? Object.hasOwn(fabricFixtures, version) : target.version === version), 'Unsupported loader/version pair')
const label = target.label ?? 'Fabric'
const fixtureName = `${label} 版本验收 ${stamp}`
const output = path.resolve(import.meta.dirname, `../test-results/${loader}-versions-phone`, String(stamp))
await Promise.all([fs.mkdir(output, { recursive: true }), fs.mkdir(sampleRoot, { recursive: true })])
const report = { loader, version, online, checks: [], projects: [], measurements: [] }
const pass = message => { report.checks.push(message); console.log('PASS ' + message) }
const request = (route, init) => fetch(`http://127.0.0.1:${process.env.MODMIND_PHONE_PORT}` + route, {
  ...init, headers: { 'x-modmind-token': phoneToken() }, signal: AbortSignal.timeout(30_000)
})
const projects = () => rpc('query', { operation: 'projects' }).then(result => result.projects)
const tasks = projectId => rpc('query', { operation: 'tasks', projectId }).then(result => result.tasks)
const read = projectId => async file => (await rpc('query', { operation: 'read', projectId, path: file })).content
const fixture = project => {
  assert.match(project?.name ?? '', new RegExp(`^${label} 版本验收 \\d+$`))
  assert.match(project.namespace, new RegExp(`^${loader}_target_\\d+$`))
  assert.equal(project.kind, 'mod')
  assert.equal(project.loader, loader)
  assert.equal(project.minecraftVersion, version)
  return project
}
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const allowedHosts = ['mirrors.huaweicloud.com', 'services.gradle.org', 'downloads.gradle.org', 'github.com', 'objects.githubusercontent.com',
  'release-assets.githubusercontent.com', 'repo.spongepowered.org', 'maven.fabricmc.net', 'repo.maven.apache.org', 'repo1.maven.org',
  'plugins.gradle.org', 'plugins-artifacts.gradle.org', 'libraries.minecraft.net', 'piston-meta.mojang.com', 'piston-data.mojang.com',
  'launcher.mojang.com', 'launchermeta.mojang.com']
if (target.host) allowedHosts.push(target.host)
let subject, proxy, previousSettings, taskId, webview, previousForwards, storage, pendingJob, importTicket

async function finishJob(job, label) {
  pendingJob = job.id
  for (let attempt = 0; attempt < 100; attempt++) {
    const status = await rpc('job', { operation: 'status', jobId: job.id })
    if (status.status === 'completed') { pendingJob = undefined; return status.result }
    assert.equal(status.status, 'running', status.error)
    await delay(400)
  }
  throw Error(label + ' timed out')
}

async function fetchFixtureArtifact(artifact, projectId) {
  assert.equal(artifact.projectId, projectId)
  assert.match(artifact.id, /^[a-f0-9-]{36}$/)
  assert.ok(Number.isSafeInteger(artifact.size) && artifact.size > 0 && artifact.size <= 2 * 1024 * 1024)
  const response = await request('/artifact/' + artifact.id)
  assert.ok(response.ok)
  assert.equal(Number(response.headers.get('content-length')), artifact.size)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.length, artifact.size)
  assert.equal(sha256(bytes), artifact.sha256)
  return bytes
}

async function managedSourceZip(project) {
  const job = await rpc('project', { operation: 'archive', projectId: project.id })
  const artifact = await finishJob(job, 'Source export')
  const bytes = await fetchFixtureArtifact(artifact, project.id)
  const files = ['settings.gradle', 'gradle.properties', 'build.gradle', 'gradle/wrapper/gradle-wrapper.properties',
    'gradle/wrapper/gradle-wrapper.jar', 'src/main/resources/' + target.descriptor, entrySource(project.namespace)]
  // Keep only the standalone build inputs, so import must discover the loader without transfer metadata.
  const entries = await readFixtureZip(bytes, new Set(files))
  assert.equal(entries.size, files.length)
  assert.equal(sha256(entries.get('gradle/wrapper/gradle-wrapper.jar')), '423cb469ccc0ecc31f0e4e1c309976198ccb734cdcbb7029d4bda0f18f57e8d9')
  const source = await fixtureSourceZip(`standalone-${loader}`, entries)
  report.sourceZip = { exportedArtifactId: artifact.id, bytes: source.length, sha256: sha256(source), files: Object.fromEntries(
    [...entries].map(([file, content]) => [file, sha256(content)])) }
  return source
}

async function verifyManagedJar(bytes, artifact, namespace) {
  const entryPath = `dev/modmind/${namespace}/ModMindEntry.class`
  const entries = await readFixtureZip(bytes, new Set([target.descriptor, entryPath]))
  assert.equal(entries.size, 2)
  const entry = entries.get(entryPath)
  assert.equal(entry.readUInt32BE(0), 0xcafebabe)
  const classMajor = entry.readUInt16BE(6)
  assert.equal(classMajor, target.java + 44)
  const raw = entries.get(target.descriptor).toString('utf8')
  const descriptor = loader === 'quilt' ? JSON.parse(raw).quilt_loader : parseToml(raw)
  if (loader === 'quilt') {
    assert.equal(descriptor.id, namespace)
    assert.equal(descriptor.version, '0.1.0')
    assert.ok(descriptor.entrypoints.init.includes(`dev.modmind.${namespace}.ModMindEntry`))
    const versionOf = id => descriptor.depends.find(item => item.id === id)?.versions
    assert.equal(versionOf('minecraft'), version)
    assert.equal(versionOf('quilt_loader'), '>=' + target.loaderVersion)
    assert.equal(versionOf('java'), '>=17')
    assert.equal(versionOf('quilted_fabric_api'), '*')
  } else {
    const forge = loader === 'forge'
    const loaderRange = forge ? '[47,)' : `[${target.loaderVersion},)`
    if (forge) {
      assert.equal(descriptor.modLoader, 'javafml')
      assert.equal(descriptor.loaderVersion, loaderRange)
    }
    assert.equal(descriptor.mods[0].modId, namespace)
    assert.equal(descriptor.mods[0].version, '0.1.0')
    const required = (id, range) => descriptor.dependencies[namespace].some(item => item.modId === id
      && item.versionRange === range && (forge ? item.mandatory === true : item.type === 'required'))
    assert.ok(required('minecraft', `[${version}]`))
    assert.ok(required(loader, loaderRange))
  }
  return { id: artifact.id, sha256: artifact.sha256, bytes: bytes.length, classMajor, version, javaTarget: target.java, descriptor }
}

const cooldown = async () => {
  const deadline = Date.now() + 120_000
  while (true) {
    const budget = await sample(`${label} ${version} preflight`)
    assert.ok(!overBudget(budget), 'Phone exceeds the resource budget')
    const skin = budget.temperatures.filter(item => item.type === 3)
    assert.ok(skin.length, 'No thermal sensor reading')
    if (skin.every(item => item.celsius < 39)) return
    if (Date.now() >= deadline) throw Error('Phone skin temperature did not drop below 39°C')
    await delay(8000)
  }
}

try {
  const apk = (await command(['shell', 'pm', 'path', 'dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(apk)
  assert.match(await command(['shell', 'dumpsys', 'package', 'dev.modmind']), /pkgFlags=\[[^\]]*DEBUGGABLE/)
  report.apkSha256 = (await command(['shell', 'sha256sum', apk], 20_000)).split(/\s+/)[0]
  assert.match(report.apkSha256, /^[a-f0-9]{64}$/)
  const response = await request('/health')
  assert.ok(response.ok)
  const health = await response.json()
  assert.ok(health.activity && Object.values(health.activity).every(value => !value), 'Another ModMind task is running')
  if (prior) {
    assert.ok(prior.apkSha256 === report.apkSha256 || args.includes('--allow-apk-change'))
    assert.equal(prior.loader ?? 'fabric', loader)
    assert.equal(prior.version, version)
    const existing = await projects()
    const original = fixture(existing.find(project => project.id === prior.projectId))
    report.projectId = original.id
    report.projects = [...new Set([...(prior.projects ?? []).map(id => fixture(existing.find(project => project.id === id)).id), original.id])]
    if (importFrom) {
      const bytes = loader === 'fabric' ? await fabricSourceZip(read(original.id), original.namespace) : await managedSourceZip(original)
      const uploaded = await request(`/import-project?name=${loader}-version-source.zip`, { method: 'POST', body: bytes })
      assert.ok(uploaded.ok, await uploaded.clone().text())
      const preview = await uploaded.json()
      importTicket = preview.id
      assert.equal(preview.minecraftVersion, version)
      assert.equal(preview.loader, loader)
      assert.equal(preview.namespace, original.namespace)
      if (target.loaderVersion) assert.equal(preview.loaderVersion, target.loaderVersion)
      const job = await rpc('project', { operation: 'import_start', ticket: importTicket, name: fixtureName })
      subject = fixture((await finishJob(job, 'Import')).project)
      importTicket = undefined
      report.projectId = subject.id
      report.projects.push(subject.id)
      assert.equal(subject.namespace, original.namespace)
      if (report.sourceZip) {
        const imported = read(subject.id)
        for (const [file, hash] of Object.entries(report.sourceZip.files)) {
          if (!file.startsWith('gradle/')) assert.equal(sha256(await imported(file)), hash, file)
        }
      }
      pass(`独立 Gradle ZIP 预览及导入识别 ${label} ${version}`)
    } else subject = original
  } else {
    previousForwards = await command(['forward', '--list'])
    webview = await phonePage()
    const { page } = webview
    const keys = ['modmind.mobile.project', 'modmind.mobile.surface', 'modmind.mobile.active', 'modmind.mobile.recent-projects']
    storage = await page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), keys)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.reload({ waitUntil: 'domcontentloaded' })
    const switcher = page.getByRole('button', { name: '切换项目', exact: true })
    const newProject = page.getByRole('button', { name: '新建项目', exact: true })
    if (!await newProject.isVisible()) await switcher.click()
    await newProject.click()
    const dialog = page.getByRole('dialog', { name: '新建项目', exact: true })
    await dialog.getByRole('button', { name: '模组制作', exact: true }).click()
    await dialog.getByRole('textbox', { name: '项目名称', exact: true }).fill(fixtureName)
    await dialog.getByRole('textbox', { name: '项目标识', exact: true }).fill(`${loader}_target_${stamp}`)
    const select = dialog.getByRole('combobox', { name: 'Minecraft 版本' })
    assert.equal(await select.inputValue(), '1.21.1')
    await select.selectOption(loader === 'fabric' ? version : `${loader}-${version}`)
    await select.focus()
    await page.screenshot({ path: path.join(output, 'create-version.png'), animations: 'disabled' })
    await dialog.getByRole('button', { name: '创建项目', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    subject = fixture((await projects()).find(project => project.name === fixtureName))
    report.projectId = subject.id
    report.projects.push(subject.id)
    await page.getByRole('button', { name: '当前项目', exact: true }).getByText(version, { exact: true }).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    pass(`真机版本列表默认 Fabric 1.21.1，选择后在当前项目回读 ${label} ${version}`)
    await switcher.click()
    await page.getByRole('button', { name: '管理项目 ' + subject.name, exact: true }).click()
    const manager = page.getByRole('dialog', { name: '项目管理', exact: true })
    await manager.getByText('Java 运行环境', { exact: true }).click()
    await manager.getByText(`JDK 21 起 · 游戏目标 Java ${target.java}`, { exact: true }).waitFor()
    await manager.getByText(`${version} · 最低 Java ${target.java}`, { exact: true }).waitFor()
    await page.screenshot({ path: path.join(output, 'java-roles.png') })
    await manager.getByRole('button', { name: '关闭项目管理', exact: true }).click()
  }
  report.projectId = subject.id
  report.projects = [...new Set([...report.projects, subject.id])]
  const roles = await rpc('query', { operation: 'java_roles', projectId: subject.id })
  assert.equal(roles.runtime?.source, 'bundled')
  assert.equal(roles.runtime.major, 21)
  assert.equal(roles.build?.minimumMajor, 21)
  assert.equal(roles.build?.targetMajor, target.java)
  assert.equal(roles.game?.minimumMajor, target.java)
  report.javaRoles = roles
  const source = read(subject.id)
  assert.match(await source('build.gradle'), new RegExp(`options\\.release = ${target.java}\\b`))
  if (target.api) assert.ok((await source('gradle.properties')).includes(`fabric_api_version=${target.api}`))
  if (target.loaderVersion) {
    const project = await rpc('query', { operation: 'project', projectId: subject.id })
    assert.equal(project.loaderVersion, target.loaderVersion)
    const preparation = await rpc('query', { operation: 'build_preparation', projectId: subject.id })
    assert.equal(preparation.distribution?.version, target.gradle)
    assert.equal(preparation.distribution.sha256Pinned, true)
    report.preparationBefore = preparation
  }
  if (!setupOnly) {
    await cooldown()
    if (args.includes('--tunnel')) {
      previousSettings = await rpc('settings', { operation: 'read' })
      proxy = await phoneConnectProxy({ allow: allowedHosts })
      report.traffic = proxy.traffic
      await rpc('settings', { operation: 'save', revision: previousSettings.revision, patch: { networkProxyUrl: proxy.url, gradleDownloadSource: 'official' } })
    }
    const proof = await measure(`${label} ${version} ${online ? 'online' : 'offline'}`, async () => {
      taskId = (await rpc('task', { operation: 'build', projectId: subject.id, offline: !online })).id
      for (;;) {
        const row = (await tasks(subject.id)).find(item => item.id === taskId)
        assert.ok(row)
        if (row.status !== 'running') return row
        await delay(850)
      }
    }, { durationMs: online ? 15 * 60_000 : 5 * 60_000, intervalMs: 4000, stop: async () => {
      taskId ??= (await tasks(subject.id)).find(item => item.status === 'running')?.id
      if (taskId) await rpc('task', { operation: 'cancel', projectId: subject.id, taskId })
    } })
    report.measurements.push(proof)
    const task = proof.result
    assert.equal(task.status, 'completed', task.error)
    assert.equal(task.exitCode, 0)
    assert.equal(task.offline, !online)
    const artifact = task.artifacts.find(value => !value.name.includes('sources') && value.name.endsWith('.jar'))
    assert.ok(artifact)
    const bytes = await fetchFixtureArtifact(artifact, subject.id)
    report.artifact = loader === 'fabric' ? await verifyFabricJar(bytes, artifact, subject.namespace, version)
      : await verifyManagedJar(bytes, artifact, subject.namespace)
    const matrix = await rpc('query', { operation: 'test_matrix', projectId: subject.id })
    assert.equal(matrix.rows.find(row => row.target === 'build').status, 'passed')
    if (loader !== 'fabric' || version !== '1.21.1') assert.equal(matrix.rows.find(row => row.target === 'gametest').status, 'unsupported')
    if (target.gradle) {
      report.preparationAfter = await rpc('query', { operation: 'build_preparation', projectId: subject.id })
      assert.equal(report.preparationAfter.distribution?.ready, true)
      if (loader === 'neoforge') assert.equal(report.preparationAfter.neoForge?.officialInputsCached, true)
    }
    pass(`真实 Gradle ${online ? '联网' : '离线'}构建通过，JAR 确认 Java ${target.java} 字节码、目标版本及 SHA-256`)
  }
} catch (error) {
  report.failure = error.message
  throw error
} finally {
  try {
    if (pendingJob) await rpc('job', { operation: 'cancel', jobId: pendingJob }).catch(() => undefined)
    if (importTicket) await rpc('project', { operation: 'import_discard', ticket: importTicket }).catch(() => undefined)
    if (taskId && subject) {
      const log = await rpc('query', { operation: 'task_log', projectId: subject.id, taskId }).catch(() => undefined)
      if (log) await fs.writeFile(path.join(output, taskId + '-log.json'), JSON.stringify(log, null, 2))
    }
    if (args.includes('--cleanup') && report.projects.length) {
      try {
        const deadline = Date.now() + 15_000
        while (true) {
          const health = await (await request('/health')).json()
          if (health.activity && Object.values(health.activity).every(value => !value)) break
          if (Date.now() >= deadline) throw Error('ModMind is still busy; fixture cleanup deferred')
          await delay(750)
        }
        report.cleanedProjects = []
        report.recycleEntries = []
        for (const projectId of [...report.projects].reverse()) {
          const project = fixture((await projects()).find(project => project.id === projectId))
          await rpc('project', { operation: 'delete', projectId, confirmed: true })
          const entry = (await rpc('recycle', { operation: 'list' })).entries.find(item => item.projectId === projectId)
          assert.ok(entry?.kind === 'project' && entry.projectName === project.name, 'Fixture recycle entry missing')
          report.recycleEntries.push({ projectId, entryId: entry.id, name: entry.projectName })
          await rpc('recycle', { operation: 'purge', entryId: entry.id, confirmed: true })
          report.cleanedProjects.push(projectId)
        }
      } catch (error) {
        report.cleanupFailure = error.message
        if (!report.failure) throw error
      }
    }
  } finally {
    try {
      if (proxy) {
        try { await restorePhoneProxy(proxy.url, previousSettings, 'official') }
        finally { await proxy.close() }
      }
      if (webview) {
        try {
          await webview.page.evaluate(values => {
            for (const [key, value] of Object.entries(values)) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value)
          }, storage)
          await webview.page.reload({ waitUntil: 'domcontentloaded' })
        } finally {
          await webview.close()
          if (!previousForwards.includes(' tcp:19223 ')) await command(['forward', '--remove', 'tcp:19223'])
        }
      }
    } finally {
      await fs.writeFile(path.join(output, 'result.json'), JSON.stringify(report, null, 2))
      console.log(output)
    }
  }
}
