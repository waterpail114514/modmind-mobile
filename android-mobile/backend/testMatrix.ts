import { promises as fs } from 'node:fs'
import path from 'node:path'
import { parseGradleProperties } from '../../src/main/existingProjectMetadata'
import { gradleDistributionSources } from '../../src/main/gradleDownload'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { fabricServerVersion, officialProjectServerCore, officialServerCore, type MobileServerState } from '../shared/gameServer'
import { mobileModTarget } from '../shared/modTargets'
import { mobilePluginTarget, officialPaperCore, type MobilePaperState } from '../shared/serverPlugin'
import type { MobileCiWorkflow, MobileTestEvidence, MobileTestMatrixState } from '../shared/testMatrix'
import type { Task } from '../src/types'
import type { MobileGameServer } from './gameServer'
import type { MobileWorkspace } from './workspace'
import { managedModBuildBlocker } from './managedModGradle'

type Workspace = Pick<MobileWorkspace, 'project' | 'taskList'>
type Project = Awaited<ReturnType<Workspace['project']>>
const localBuild = (project: Project) => project.kind === 'server-plugin' ? Boolean(mobilePluginTarget(project.loader, project.minecraftVersion))
  : project.kind === 'mod' && (project.buildSystem === 'maven' || !project.buildSystem && Boolean(mobileModTarget(project.loader, project.minecraftVersion)))
const localGameTest = (project: Project) => project.kind === 'mod' && project.loader === 'fabric' && project.minecraftVersion === officialServerCore.version
const localServer = (project: Project) => Boolean(officialProjectServerCore(project))
const localPaper = (project: Project) => project.kind === 'server-plugin' && project.loader === 'paper' && project.minecraftVersion === officialPaperCore.version

function taskReference(task: Task): MobileTestEvidence['reference'] {
  return { kind: 'gradle-task', id: task.id, startedAt: task.startedAt, endedAt: task.endedAt, module: task.module }
}

function buildEvidence(project: Project, tasks: Task[], blocker?: string): MobileTestEvidence {
  const target = 'build'
  const task = tasks.find(value => value.kind === 'build' || value.kind === undefined && !value.evidence?.projectTests && value.artifacts?.some(artifact => /\.jar$/i.test(artifact.name)))
  if (!task) {
    if (project.kind === 'modpack') return { target, status: 'not_run', detail: '此处记录整合包内自制模组的构建；整合包本身使用导出。' }
    if (blocker || !localBuild(project)) return { target, status: 'unsupported', detail: blocker ?? '此项目组合尚未接入手机构建。' }
    return { target, status: 'not_run', detail: '暂无此项目的手机构建记录。' }
  }
  const reference = taskReference(task)
  const tool = project.buildSystem === 'maven' ? 'Maven' : 'Gradle'
  if (task.status === 'running') return { target, status: 'running', detail: `正在执行 ${tool} 构建。`, reference }
  if (task.status === 'failed') return { target, status: 'failed', detail: `当次 ${tool} 构建或产物收集失败。`, reference }
  const jar = task.artifacts?.some(artifact => /\.jar$/i.test(artifact.name) && artifact.size > 0)
  if (task.status === 'completed' && task.exitCode === 0 && (jar || task.module && task.evidence?.gameVerified === false)) {
    return { target, status: 'passed', detail: task.module ? '当次模块 JAR 已构建并同步。' : `当次 ${tool} 构建成功并生成 JAR。`, reference }
  }
  return { target, status: 'incomplete', detail: '当次构建已取消、中断或缺少可确认的 JAR 记录。', reference }
}

function junitEvidence(project: Project, tasks: Task[], blocker?: string): MobileTestEvidence {
  const target = 'junit'
  const task = tasks.find(value => value.kind === 'project-test' || value.kind === undefined && value.evidence?.projectTests !== undefined)
  if (!task) return !blocker && localBuild(project)
    ? { target, status: 'not_run', detail: '暂无此项目的 Gradle Test 报告。' }
    : { target, status: 'unsupported', detail: blocker ?? '此项目组合尚未接入手机 JUnit 任务。' }
  const reference = taskReference(task)
  if (task.status === 'running') return { target, status: 'running', detail: '正在执行 Gradle Test。', reference }
  const { count, skipped, failed, projectTests } = task.evidence ?? {}
  if (Number.isSafeInteger(count) && Number.isSafeInteger(skipped) && Number.isSafeInteger(failed)
      && count! >= 0 && skipped! >= 0 && failed! >= 0 && skipped! + failed! <= count!) {
    const junit = { executed: count! - skipped!, failed: failed!, skipped: skipped! }
    if (junit.failed > 0 && task.status === 'failed' && projectTests === 'failed') {
      return { target, status: 'failed', detail: `报告有 ${junit.failed} 项测试失败。`, reference, junit }
    }
    if (junit.executed > 0 && junit.failed === 0 && task.status === 'completed' && task.exitCode === 0 && projectTests === 'passed') {
      return { target, status: 'passed', detail: `报告确认执行并通过 ${junit.executed} 项测试。`, reference, junit }
    }
    if (!junit.executed) return { target, status: 'incomplete', detail: '当次未确认有实际执行的测试。', reference, junit }
  }
  return { target, status: 'incomplete', detail: '当次 Gradle Test 结束或失败，缺少可确认的测试报告。', reference }
}

function serverEvidence(project: Project, state: MobileServerState): MobileTestEvidence {
  const target = 'dedicated-server'
  if (!localServer(project)) return { target, status: 'unsupported', detail: '当前项目没有对应的受管专用服务端。' }
  if (!state.sessionId || !state.startedAt) return { target, status: 'not_run', detail: '此项目暂无本地专用服务端会话。' }
  const reference: MobileTestEvidence['reference'] = { kind: 'server-session', id: state.sessionId, startedAt: state.startedAt, endedAt: state.endedAt }
  const scenario = state.lastScenario?.sessionId === state.sessionId && (state.lastScenario.status || state.lastScenario.steps.length) ? state.lastScenario : undefined
  if (state.stage === 'error') return { target, status: 'failed', detail: '当次专用服务端会话报错，详情见会话日志。', reference }
  if (state.stage === 'interrupted') return { target, status: 'incomplete', detail: '当次专用服务端会话已中断。', reference }
  if (scenario?.status === 'running') return { target, status: 'running', detail: '正在执行服务端命令场景。', reference }
  if (scenario?.status === 'stopped' || scenario?.status === 'interrupted') return { target, status: 'incomplete',
    detail: '当次场景已停止或中断，保留了 ' + scenario.steps.length + ' 步控制台回执。', reference }
  if (scenario) return scenario.passed
    ? { target, status: 'observed', detail: `原版服务端回读了当次场景的 ${scenario.steps.length} 步命令，断言范围见会话。`, reference }
    : { target, status: 'failed', detail: '当次原版服务端场景的命令回执或日志断言未通过。', reference }
  if (state.readyAt || state.stage === 'running' && state.running) {
    return { target, status: 'observed', detail: '原版服务端已回读控制台就绪；此会话未取得场景命令证据。', reference }
  }
  if (['preparing', 'starting', 'stopping'].includes(state.stage)) return { target, status: 'running', detail: state.message, reference }
  return { target, status: 'incomplete', detail: '当次会话已结束，未取得服务端就绪证据。', reference }
}

function gameTestEvidence(project: Project, state?: MobileServerState): MobileTestEvidence {
  const target = 'gametest'
  if (!localGameTest(project) || project.loaderVersion && project.loaderVersion !== fabricServerVersion) {
    return { target, status: 'unsupported', detail: 'GameTest 需要 Fabric 1.21.1 模组和当前手机受管 Loader。' }
  }
  if (state?.projectId !== project.id || !state.gameTest || !state.sessionId || !state.startedAt) {
    return { target, status: 'not_run', detail: '暂无项目 GameTest 报告。可在本地测试中选择声明 GameTest 的当前构建。' }
  }
  const reference: MobileTestEvidence['reference'] = { kind: 'game-test-session', id: state.sessionId, startedAt: state.startedAt, endedAt: state.endedAt }
  if (!state.endedAt && ['preparing', 'starting', 'stopping'].includes(state.stage)) return { target, status: 'running', detail: state.message, reference }
  const gameTest = state.gameTest.report
  return { target, status: gameTest?.status ?? 'incomplete', detail: gameTest?.projectTests
    ? `${gameTest.projectTests} 项项目 GameTest，共执行 ${gameTest.executed} 项，失败 ${gameTest.failed} 项。`
    : state.message, reference, gameTest }
}

function paperEvidence(state: MobilePaperState['state']): MobileTestEvidence {
  const target = 'dedicated-server'
  if (!state?.sessionId || !state.startedAt) return { target, status: 'not_run', detail: '暂无此项目的 Paper 隔离测试记录。' }
  const reference: MobileTestEvidence['reference'] = { kind: 'server-session', id: state.sessionId, startedAt: state.startedAt, endedAt: state.endedAt }
  if (state.report?.cleaned && state.report.command.passed) return { target, status: 'observed', reference,
    detail: `Paper ${officialPaperCore.version} build ${officialPaperCore.build} 实际启用构建 ${state.report.artifact.sha256.slice(0, 12)} 并回读了所选命令。` }
  return { target, status: state.stage === 'error' ? 'failed' : state.endedAt || state.stage === 'interrupted' ? 'incomplete' : 'running',
    detail: state.message, reference }
}

export function describeMobileTestMatrix(project: Project, taskRows: Task[], state?: MobileServerState, gameTest?: MobileServerState, blocker?: string,
  paper?: MobilePaperState['state']): MobileTestMatrixState {
  const tasks = taskRows.filter(task => task.projectId === project.id)
  const sameServer = state?.projectId === project.id ? state : undefined
  return { projectId: project.id, source: 'mobile-local-history', sourceRevisionVerified: false, rows: [
    buildEvidence(project, tasks, blocker), junitEvidence(project, tasks, blocker),
    gameTestEvidence(project, gameTest),
    { target: 'client', status: 'unsupported', detail: '手机尚无绑定此项目的真实客户端运行与交互证据。' },
    localPaper(project) ? paperEvidence(paper) : serverEvidence(project, sameServer ?? { projectId: project.id, stage: 'idle', officialCached: false, running: false, message: '', logs: [] })
  ] }
}

async function fileIn(root: string, relative: string, maximum: number) {
  const file = await scopedFilePath(root, relative)
  const stat = await fs.lstat(file).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
  if (!stat) return undefined
  if (!stat.isFile() || stat.size > maximum) throw Error('配置文件超出核验范围：' + relative)
  return stat.size > 0 ? file : undefined
}

async function textIn(root: string, relative: string) {
  const file = await fileIn(root, relative, 256 * 1024)
  return file ? fs.readFile(file, 'utf8') : undefined
}

async function declaredJUnit(root: string, script: string, signal?: AbortSignal) {
  const code = script.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')
  if (!/\buseJUnit(?:Platform)?\s*[({]|['"](?:junit:junit|org\.junit(?:\.jupiter|\.platform)?):/.test(code)) return false
  const directories = [await scopedFilePath(root, 'src/test')]
  let inspected = 0
  while (directories.length) {
    signal?.throwIfAborted()
    const directory = await fs.opendir(directories.pop()!).catch(error => { if (error.code === 'ENOENT') return undefined; throw error })
    if (!directory) continue
    for await (const entry of directory) {
      if (++inspected > 1024) return false
      if (entry.isDirectory()) directories.push(path.join(directory.path, entry.name))
      else if (entry.isFile() && /\.(?:java|kt|groovy)$/i.test(entry.name)) return true
    }
  }
  return false
}

const gradleSetup = `      - uses: actions/checkout@v6
        with:
          persist-credentials: false
      - uses: actions/setup-java@v5
        with:
          distribution: temurin
          java-version: '21'
      - uses: gradle/actions/wrapper-validation@v6
`
const ciHeader = `name: ModMind verification
on:
  workflow_dispatch:
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
${gradleSetup}      - name: Assemble mod JAR
        run: bash ./gradlew assemble --no-daemon --console=plain
      - uses: actions/upload-artifact@v7
        with:
          name: mod-jar
          path: build/libs/*.jar
          retention-days: 7
          if-no-files-found: error
`
const ciJunit = `  junit:
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    steps:
${gradleSetup}      - name: Run Gradle Test
        run: bash ./gradlew cleanTest test --no-daemon --rerun-tasks --console=plain
      - name: Require executed tests
        shell: bash
        run: |
          python3 - <<'PY'
          from itertools import islice
          from pathlib import Path
          from xml.etree import ElementTree

          reports = list(islice(Path('build/test-results/test').glob('TEST-*.xml'), 201))
          if not reports or len(reports) > 200:
              raise SystemExit('Missing or oversized JUnit report set')
          executed = 0
          for report in reports:
              if report.stat().st_size > 512 * 1024:
                  raise SystemExit('JUnit report exceeds 512 KiB')
              suite = ElementTree.parse(report).getroot()
              if suite.tag != 'testsuite' or int(suite.attrib.get('failures', 0)) or int(suite.attrib.get('errors', 0)):
                  raise SystemExit('Unexpected or failed JUnit report')
              tests = int(suite.attrib['tests'])
              skipped = int(suite.attrib.get('skipped', 0))
              if not 0 <= skipped <= tests:
                  raise SystemExit('Invalid JUnit test counts')
              executed += tests - skipped
          if executed < 1:
              raise SystemExit('JUnit reports contain no executed tests')
          PY
      - uses: actions/upload-artifact@v7
        if: always()
        with:
          name: junit-xml
          path: build/test-results/test/TEST-*.xml
          retention-days: 7
          if-no-files-found: error
`

export class MobileTestMatrix {
  constructor(private readonly workspace: Workspace, private readonly server: Pick<MobileGameServer, 'state' | 'gameTestState'> & Partial<Pick<MobileGameServer, 'paperRunState'>>) {}

  async state(projectId: string) {
    const project = await this.workspace.project(projectId)
    const [state, gameTest, blocker, paper] = await Promise.all([localServer(project) ? this.server.state(projectId) : undefined,
      localGameTest(project) ? this.server.gameTestState(projectId) : undefined,
      project.kind === 'mod' && ['quilt', 'forge', 'neoforge'].includes(project.loader) && !project.buildSystem ? managedModBuildBlocker(project) : undefined,
      localPaper(project) ? this.server.paperRunState?.(projectId) : undefined])
    return describeMobileTestMatrix(project, this.workspace.taskList(projectId).tasks, state, gameTest, blocker, paper)
  }

  async workflow(projectId: string, signal?: AbortSignal): Promise<MobileCiWorkflow> {
    const project = await this.workspace.project(projectId)
    const result: MobileCiWorkflow = { projectId, source: 'generated-github-actions', file: '.github/workflows/modmind-verify.yml',
      runner: 'ubuntu-24.04', jobs: [], notes: [] }
    if (!localGameTest(project) || project.javaVersion !== undefined && project.javaVersion !== 21) {
      result.notes.push('只为 Fabric 1.21.1 模组项目的 Java 21 Gradle Wrapper 生成此模板。')
      return result
    }
    signal?.throwIfAborted()
    const root = project.path
    const [wrapper, launcher, jar, script, settings] = await Promise.all([
      textIn(root, 'gradle/wrapper/gradle-wrapper.properties'), fileIn(root, 'gradlew', 256 * 1024),
      fileIn(root, 'gradle/wrapper/gradle-wrapper.jar', 1024 * 1024),
      textIn(root, 'build.gradle').then(text => text ?? textIn(root, 'build.gradle.kts')), textIn(root, 'gradle.properties')
    ])
    const wrapperProperties = parseGradleProperties(wrapper ?? '')
    const distribution = wrapperProperties.distributionUrl?.replaceAll('\\:', ':')
    const version = distribution?.match(/\/gradle-((\d+)\.(\d+)(?:\.\d+)?)-(bin|all)\.zip$/)
    const supported = version && (distribution === `https://downloads.gradle.org/distributions/gradle-${version[1]}-${version[4]}.zip`
      || gradleDistributionSources(version[1], /^[a-f0-9]{64}$/i.test(wrapperProperties.distributionSha256Sum ?? '') ? 'auto' : 'official', version[4] as 'bin' | 'all')
        .some(source => source.url === distribution))
    if (!launcher || !jar || !script?.trim() || !supported || !version || Number(version[2]) < 8 || Number(version[2]) === 8 && Number(version[3]) < 5
      || parseGradleProperties(settings ?? '')['org.gradle.java.home']) {
      result.notes.push('需要完整的 Gradle Wrapper、兼容 Java 21 的官方发行版或带 SHA-256 的内置镜像，以及可移植的 Java 设置。')
      return result
    }
    result.jobs.push('build')
    if (await declaredJUnit(root, script, signal)) result.jobs.push('junit')
    else result.notes.push('项目未声明可识别的根目录 JUnit 测试，本模板只生成构建任务。')
    signal?.throwIfAborted()
    result.yaml = ciHeader + (result.jobs.includes('junit') ? ciJunit : '')
    result.notes.push('GitHub Actions 手动运行模板。GameTest、客户端和服务端各自需要独立的运行环境与证据。')
    return result
  }
}
