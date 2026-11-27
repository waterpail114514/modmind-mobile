import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'
import { parse } from 'yaml'

const mobile = path.resolve(import.meta.dirname, '..')
const bundle = await build({ entryPoints: [path.join(mobile, 'backend/testMatrix.ts')], bundle: true, platform: 'node', format: 'esm', write: false,
  banner: { js: `import { createRequire } from 'node:module'; const require = createRequire(${JSON.stringify(import.meta.url)})` } })
const { MobileTestMatrix, describeMobileTestMatrix } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
const temporary = await fs.realpath(os.tmpdir())
const root = await fs.mkdtemp(path.join(temporary, 'modmind-test-matrix-'))
const project = { id: randomUUID(), kind: 'mod', loader: 'fabric', minecraftVersion: '1.21.1', javaVersion: 21, path: root }
const otherProject = { ...project, id: randomUUID(), loader: 'neoforge' }
const startedAt = '2026-11-09T08:00:00.000Z'
const endedAt = '2026-11-09T08:00:05.000Z'
const task = data => ({ id: randomUUID(), projectId: project.id, status: 'completed', exitCode: 0, startedAt, endedAt, artifacts: [], ...data })
const readyBanner = { stream: 'stdout', text: '[08:00:02] [Server thread/INFO]: Done (2.11s)! For help, type "help"' }
const server = { projectId: project.id, sessionId: randomUUID(), stage: 'stopped', officialCached: true, running: false, startedAt, endedAt, logs: [readyBanner] }
const buildTask = task({ kind: 'build', artifacts: [{ name: 'fixture.jar', size: 1024 }] })
const junit = task({ kind: 'project-test', evidence: { gameVerified: false, projectTests: 'passed', count: 4, failed: 0, skipped: 1 } })
const target = (matrix, name) => matrix.rows.find(row => row.target === name)

try {
  const observed = describeMobileTestMatrix(project, [junit, buildTask], { ...server, readyAt: startedAt })
  assert.equal(observed.sourceRevisionVerified, false)
  assert.deepEqual(observed.rows.map(row => row.target), ['build', 'junit', 'gametest', 'client', 'dedicated-server'])
  assert.deepEqual(observed.rows.map(row => row.status), ['passed', 'passed', 'not_run', 'unsupported', 'observed'])
  assert.deepEqual(target(observed, 'junit').junit, { executed: 3, failed: 0, skipped: 1 })
  assert.equal(target(observed, 'build').reference.id, buildTask.id)
  assert.equal(target(observed, 'dedicated-server').reference.id, server.sessionId)
  const noSource = task({ kind: 'project-test', evidence: { gameVerified: false, projectTests: 'no_tests', count: 0, skipped: 0, failed: 0 } })
  const noSourceResult = describeMobileTestMatrix(project, [noSource, junit], server)
  assert.equal(target(noSourceResult, 'junit').status, 'incomplete')
  assert.equal(target(noSourceResult, 'build').status, 'not_run')
  assert.equal(target(noSourceResult, 'dedicated-server').status, 'incomplete')
  const skipped = task({ kind: 'project-test', evidence: { gameVerified: false, projectTests: 'passed', count: 4, skipped: 4, failed: 0 } })
  assert.equal(target(describeMobileTestMatrix(project, [skipped]), 'junit').status, 'incomplete')
  assert.equal(target(describeMobileTestMatrix(project, [{ ...junit, status: 'failed', exitCode: 1, evidence: undefined }]), 'junit').status, 'incomplete')
  const cancelled = task({ kind: 'build', status: 'cancelled', exitCode: null })
  assert.equal(target(describeMobileTestMatrix(project, [cancelled, buildTask]), 'build').status, 'incomplete')
  const wrongSession = { ...server, lastScenario: { sessionId: randomUUID(), passed: true, steps: [{ passed: true }] } }
  assert.equal(target(describeMobileTestMatrix(project, [], wrongSession), 'dedicated-server').status, 'incomplete')
  const other = describeMobileTestMatrix(otherProject, [junit, buildTask], { ...server, readyAt: startedAt })
  assert.ok(other.rows.every(row => !row.reference))
  assert.ok(other.rows.every(row => row.status === 'not_run' || row.status === 'unsupported'))
  console.log('PASS scope, isolated evidence rows, failed/cancelled/skipped cases and console-ack boundary')

  const service = new MobileTestMatrix({ async project(id) { return id === project.id ? project : otherProject }, taskList: () => ({ tasks: [junit, buildTask] }) }, {
    async state() { return { ...server, readyAt: startedAt } },
    async gameTestState() { return undefined }
  })
  assert.deepEqual(await service.state(project.id), observed)
  assert.equal((await service.workflow(project.id)).yaml, undefined)
  const wrapper = path.join(root, 'gradle', 'wrapper')
  await fs.mkdir(wrapper, { recursive: true })
  await fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper/gradle-wrapper.jar'), path.join(wrapper, 'gradle-wrapper.jar'))
  await fs.copyFile(path.join(mobile, '../vendor/gradle-wrapper/gradlew'), path.join(root, 'gradlew'))
  await fs.writeFile(path.join(root, 'build.gradle'), "plugins { id 'java' }\n// test { useJUnitPlatform() }\n")
  const properties = path.join(wrapper, 'gradle-wrapper.properties')
  await fs.writeFile(properties, 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.4-bin.zip\n')
  assert.equal((await service.workflow(project.id)).yaml, undefined)
  await fs.writeFile(properties, 'distributionUrl=https\\://services.gradle.org/distributions/gradle-8.12-bin.zip\n')
  const buildOnly = await service.workflow(project.id)
  assert.deepEqual(buildOnly.jobs, ['build'])
  assert.deepEqual(Object.keys(parse(buildOnly.yaml).jobs), ['build'])
  const mirrored = 'distributionUrl=https\\://mirrors.huaweicloud.com/gradle/gradle-9.5.1-bin.zip\n'
  await fs.writeFile(properties, mirrored)
  assert.equal((await service.workflow(project.id)).yaml, undefined)
  await fs.writeFile(properties, mirrored + 'distributionSha256Sum=' + 'b'.repeat(64) + '\n')
  assert.deepEqual((await service.workflow(project.id)).jobs, ['build'])
  await fs.writeFile(properties, mirrored.replace('mirrors.huaweicloud.com', 'example.invalid') + 'distributionSha256Sum=' + 'b'.repeat(64) + '\n')
  assert.equal((await service.workflow(project.id)).yaml, undefined)
  await fs.writeFile(properties, mirrored + 'distributionSha256Sum=' + 'b'.repeat(64) + '\n')
  const tests = path.join(root, 'src', 'test', 'java')
  await fs.mkdir(tests, { recursive: true })
  await fs.writeFile(path.join(tests, 'ProbeTest.java'), 'import org.junit.jupiter.api.Test; class ProbeTest { @Test void verifies() {} }')
  assert.deepEqual((await service.workflow(project.id)).jobs, ['build'])
  await fs.appendFile(path.join(root, 'build.gradle'), 'test { useJUnitPlatform() }\n')
  const workflow = await service.workflow(project.id)
  assert.deepEqual(workflow.jobs, ['build', 'junit'])
  assert.equal(workflow.source, 'generated-github-actions')
  assert.ok(Buffer.byteLength(workflow.yaml) < 4096)
  assert.equal((await service.workflow(otherProject.id)).yaml, undefined)
  await fs.writeFile(path.join(root, 'gradle.properties'), 'org.gradle.java.home=C:/some/private/location\n')
  assert.equal((await service.workflow(project.id)).yaml, undefined)
  assert.equal((await fs.readdir(root)).includes('.github'), false)

  const parsed = parse(workflow.yaml)
  assert.deepEqual(parsed.permissions, { contents: 'read' })
  assert.deepEqual(Object.keys(parsed.on), ['workflow_dispatch'])
  assert.deepEqual(Object.keys(parsed.jobs), ['build', 'junit'])
  for (const job of Object.values(parsed.jobs)) {
    assert.equal(job['runs-on'], 'ubuntu-24.04')
    assert.equal(job['timeout-minutes'], 30)
    assert.ok(job.steps.some(step => step.uses === 'gradle/actions/wrapper-validation@v6'))
  }
  console.log('PASS bounded CI plan, only supported declared jobs, valid YAML, no project writes')

  const check = parsed.jobs.junit.steps.find(step => step.name === 'Require executed tests').run
  const python = check.match(/^python3 - <<'PY'\n([\s\S]*?)\nPY\s*$/)?.[1]
  assert.ok(python, check)
  const run = () => {
    const result = spawnSync(process.env.MODMIND_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c', python], { cwd: root, encoding: 'utf8', windowsHide: true })
    if (result.error) throw result.error
    return result
  }
  assert.notEqual(run().status, 0)
  const reports = path.join(root, 'build', 'test-results', 'test')
  await fs.mkdir(reports, { recursive: true })
  const report = path.join(reports, 'TEST-ProbeTest.xml')
  await fs.writeFile(report, '<testsuite tests="2" skipped="2" failures="0" errors="0"/>')
  assert.notEqual(run().status, 0)
  await fs.writeFile(report, '<testsuite tests="2" skipped="1" failures="1" errors="0"/>')
  assert.notEqual(run().status, 0)
  await fs.writeFile(report, '<testsuite tests="2" skipped="1" failures="0" errors="0"/>')
  assert.equal(run().status, 0)
  console.log('PASS executed generated JUnit report gate for missing, skipped, failed and passed reports')
} finally {
  const resolved = await fs.realpath(root)
  assert.equal(path.dirname(resolved), temporary)
  assert.ok(path.basename(resolved).startsWith('modmind-test-matrix-'))
  await fs.rm(resolved, { recursive: true, force: true })
}
