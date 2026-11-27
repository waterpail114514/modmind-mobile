import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { modTemplateFiles } from '../../feature-plugins/studio-mod/src/main/modTemplates'
import { defaultMobileFabricVersion, mobileFabricTarget, mobileFabricVersions } from '../shared/fabricTargets'
import { mobileJava17ModVersion, mobileManagedModTarget, mobileModTarget, mobileNeoForgeVersion, mobileQuiltTarget } from '../shared/modTargets'
import { managedModBuildBlocker, mobileManagedModTemplate } from './managedModGradle'
import { verifyMobileForgeStyleArtifact } from './forgeBuild'
import { neoForgeInputsCached, openNeoForgeOfflineProxy } from './neoForgePreparation'
import { verifyMobileQuiltArtifact } from './quiltBuild'
import { javaVersionForMinecraft } from '../../src/main/loaderCompatibility'
import { isJavaLoader } from '../../src/shared/projectPlatform'
import { createModpackManifest, writeModpackManifest, readModpackManifest, addModpackFiles, removeModpackFile, modpackExportMode, writeModrinthPackArchive, MODPACK_MANIFEST, type ModpackArchiveReport } from '../../src/main/modpackService'
import {strictArchiveFingerprintInfo} from '../../src/main/archiveInspection'
import {modpackModsRoot} from '../../src/main/modpackPaths'
import { installContentTransaction } from '../../src/main/contentInstallTransaction'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { spawnManaged, stopProcessTree, terminateProcessTree } from '../../src/main/processTree'
import { serializeProjectMutation, withProjectMutation } from '../../src/main/projectMutation'
import {EDITABLE_TEXT, MANAGED_DIRECTORIES} from './filePolicy'
import {MobileRecycleBin} from './recycleBin'
import {readTextSegment, saveTextSegment} from './largeText'
import { modpackOverridesRoot } from '../../src/main/modpackPaths'
import { validateProjectNameInput } from '../../src/shared/projectName'
import { DECOMPILE_ACKNOWLEDGEMENT_FILE } from '../../src/shared/decompileModuleExport'
import type { ModpackImportSource, ModpackLocalModule, ModpackModuleSide, ProjectInfo } from '../../src/shared/types'
import type { Artifact, Document, PackExportArtifact, PackExportState, Project, Task, TaskLogPage, TextReferenceInput } from '../src/types'
import { MODULE_LIMIT, modulePath, moduleProject, portableModules, publishedModule, publishModule, resolvePublishedModule } from './packModules'
import { lastModuleRemoval } from './moduleAssociations'
import { buildOutputPage, buildOutputStream, retainBuildOutput, type BuildLog } from './buildEvidence'
import { cachedGradleLauncher, dependencyDeclarations, gradleBuildPreparation, gradlePreflightMarker, gradlePreflightTask, gradleResolutionCoordinates, writeGradlePreflightScript } from './gradlePreflight'
import { gradleCanonicalRepository, gradleMirrorScript, gradleNetworkFailure, gradleNetworkTimeouts, gradleProxyArguments } from './gradleNetwork'
import { initialPackVersion, packReleaseVersion, readPackExportHistory, recordPackExport, type PackExportInput } from './packExports'
import { isMrpackDownloadUrl, readMrpackLinks } from './mrpack'
import { uploadedLogPath } from '../shared/uploadedLog'
import { gradleOwnerEnvironment, reapInterruptedBuilds } from './buildProcessRecovery'
import { buildSourceScope, captureBuildSource, existingJarOutputs, jarOutputIdentity } from './buildSourceRevision'
import { androidJavaThermalArguments, androidJavaThermalProfile } from '../shared/androidJavaThermal'
import { mavenBuildPreparation, mavenJarOutputs, mavenLauncher, mavenPom, projectBuildSystem } from './mavenBuild'
import { mobilePluginTarget, mobilePluginVersion, mobileVelocityVersion } from '../shared/serverPlugin'
import { mobileAddonTarget } from '../shared/addonTargets'
import { bedrockTemplateFiles, neteaseTemplateFiles } from '../../feature-plugins/studio-mod/src/main/addonTemplates'
import { mobilePluginTemplate, readMobilePluginDescriptor, verifyMobilePluginArtifact } from './serverPlugin'

const TEXT_LIMIT = 256 * 1024
const TASK_LIMIT = 16
const ARTIFACT_TTL = 7 * 86400000
const LOG_FILE_LIMIT = 416 * 1024 // UTF-16 units may take six bytes each when JSON escaped.
type ModuleState = ModpackLocalModule & { state: 'source' | 'built' | 'unavailable'; sha256?: string; detail?: string }
const HIDDEN = MANAGED_DIRECTORIES
const TEXT = EDITABLE_TEXT
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export class WorkspaceError extends Error { constructor(public code: string, message: string) { super(message) } }
const fail = (code: string, message: string): never => { throw new WorkspaceError(code, message) }
const safeId = (value: string) => /^[a-f0-9-]{36}$/.test(value) || fail('PROJECT_SCOPE', '项目标识无效')
const safeFile = (relative: string) => {
  if (relative.replaceAll('\\', '/') === 'mobile.project.json') fail('FILE_TYPE', '应用项目索引由宿主管理，不能作为文本修改')
  if (uploadedLogPath(relative.replaceAll('\\', '/'))) fail('FILE_TYPE', '日志请使用 uploaded_log 分段脱敏读取')
  if (!TEXT.test(relative) || relative.split(/[\\/]/).some(part => HIDDEN.has(part)) || /^gradle\//.test(relative)) fail('FILE_TYPE', '此位置不支持文本编辑')
}

export interface MobileOptions { root: string; runtime: string; gradleHome: string; javaHome?: string; downloadRoot?: string; androidRuntime?: boolean }
export class MobileWorkspace {
  reserveBuild?:(projectId:string)=>Promise<()=>void>
  get busy(){return this.buildStarting||this.children.size>0||this.preparing.size>0}
  buildPreferences=()=>({buildMemoryMb:1024,networkProxyUrl:'',gradleDownloadSource:'auto',offlineBuild:true})
  onBuildResult?:(status:'completed'|'failed')=>void
  readonly projectsRoot: string
  readonly artifactsRoot: string
  readonly recycle: MobileRecycleBin
  private readonly textPending: string
  private tasks = new Map<string, Task>()
  private children = new Map<string, ChildProcess>()
  private moduleCancellation = new Map<string, AbortController>()
  private preparing = new Map<string, { controller: AbortController; operation: Promise<void> }>()
  private buildStarting = false
  private closing = false
  private closingBuilds?: Promise<void>
  private persistTail: Promise<unknown> = Promise.resolve()
  private taskWrites = new Map<string, NodeJS.Timeout>()
  private buildLogs = new Map<string, BuildLog>()
  private readonly logRoot: string

  constructor(readonly options: MobileOptions) {
    this.projectsRoot = path.join(options.root, 'projects')
    this.artifactsRoot = path.join(options.root, 'artifacts')
    this.recycle = new MobileRecycleBin(this.projectsRoot, options.root)
    this.textPending = path.join(options.root, 'text-edit.pending')
    this.logRoot = path.join(options.root, 'build-logs')
  }
  async initialize() {
    await fs.mkdir(this.projectsRoot, { recursive: true })
    await fs.mkdir(this.artifactsRoot, { recursive: true })
    await fs.rm(this.textPending, { force: true })
    await this.recycle.initialize()
    const shaderpackRecycles=(await this.recycle.info()).entries.filter(entry=>entry.shaderpack?.item)
    if(shaderpackRecycles.length)await (await import('./packShaders')).reconcileShaderpackRecycles(this,shaderpackRecycles)
    const old: Task[] = await fs.readFile(path.join(this.options.root, 'tasks.json'), 'utf8').then(JSON.parse).catch(() => [])
    const previous = old.slice(-TASK_LIMIT)
    const processRecovery = await reapInterruptedBuilds(previous.filter(task => task.processTracked).map(task => task.id))
    let changed = false
    for (const task of previous) {
      const observed = processRecovery.get(task.id)
      if (task.status === 'running') {
        Object.assign(task, { status: 'interrupted', phase: '任务已中断，可重新执行', endedAt: new Date().toISOString(),
          processRecovery: observed ?? { state: 'unavailable', found: 0, reaped: 0 } })
        changed = true
      } else if (observed?.found) {
        task.processRecovery = observed
        changed = true
      }
      this.tasks.set(task.id, task)
    }
    await fs.mkdir(this.logRoot, { recursive: true })
    for (const name of await fs.readdir(this.logRoot)) {
      if (/^[a-f0-9-]{36}\.json(?:\.pending)?$/.test(name) && !this.tasks.has(name.slice(0, -5))) await fs.rm(path.join(this.logRoot, name), { force: true })
    }
    if (changed) {
      await this.persist().catch(error => {
        // Keep the in-memory recovery state available when storage is exhausted.
        if (error.code !== 'ENOSPC' && error.code !== 'EDQUOT') throw error
      })
    }
  }
  private persist(logId?: string) {
    const snapshot = JSON.stringify([...this.tasks.values()].slice(-TASK_LIMIT), null, 2)
    const log = logId && this.buildLogs.get(logId)
    const logSnapshot = log && JSON.stringify(log)
    this.persistTail = this.persistTail.catch(() => {}).then(async () => {
      if (logId && logSnapshot) {
        const target = path.join(this.logRoot, logId + '.json')
        await fs.writeFile(target + '.pending', logSnapshot)
        await fs.rename(target + '.pending', target)
      }
      const file = path.join(this.options.root, 'tasks.json')
      await fs.writeFile(file + '.pending', snapshot)
      await fs.rename(file + '.pending', file)
    })
    return this.persistTail
  }
  private directory(id: string) { safeId(id); return scopedFilePath(this.projectsRoot, id) }
  async project(id: string): Promise<Project & ProjectInfo> {
    const directory = await this.directory(id)
    const value = await fs.readFile(path.join(directory, 'mobile.project.json'), 'utf8').then(JSON.parse).catch(() => fail('PROJECT_MISSING', '找不到项目，请重新选择'))
    if (value.id !== id || !['mod', 'modpack', 'server-plugin'].includes(value.kind)) fail('PROJECT_SCOPE', '项目不属于安卓试验工作台')
    return { ...value, path: directory }
  }
  private publicProject(project: Project & ProjectInfo): Project { return { id: project.id, name: project.name, namespace: project.namespace, kind: project.kind as Project['kind'], loader: project.loader, minecraftVersion: project.minecraftVersion, createdAt: project.createdAt, ...(project.mobileDraft?{mobileDraft:true}:{}), ...(project.buildSystem ? {buildSystem:project.buildSystem} : {}) } }
  async list(kind?: string) {
    const entries = (await fs.readdir(this.projectsRoot, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).slice(0, 256)
    const projects: Project[] = []
    for (const entry of entries) {
      if (!/^[a-f0-9-]{36}$/.test(entry.name)) continue
      try { const project = await this.project(entry.name); if (!kind || project.kind === kind) projects.push(this.publicProject(project)) } catch { /* A broken project must not hide other projects. */ }
    }
    return { projects: projects.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) }
  }
  async create(input: { name: string; kind: Project['kind']; namespace: string; minecraftVersion?: string; loader?: string;draft?:boolean }, sources?: {
    staging: string; seed(directory: string, project: Project & ProjectInfo): Promise<void>; signal: AbortSignal
  }) {
    if (!['mod', 'modpack', 'server-plugin'].includes(input.kind)) fail('STUDIO_UNSUPPORTED', '项目类型无效')
    if (!/^[a-z][a-z0-9_]{1,47}$/.test(input.namespace)) fail('NAMESPACE', '标识使用小写字母、数字和下划线，以字母开头')
    const plugin = input.kind === 'server-plugin'
    const loader = input.loader ?? (plugin ? 'paper' : 'fabric')
    const minecraftVersion = input.minecraftVersion ?? (plugin ? (loader === 'velocity' ? mobileVelocityVersion : mobilePluginVersion) : loader === 'neoforge' ? mobileNeoForgeVersion
      : loader === 'quilt' || loader === 'forge' ? mobileJava17ModVersion : defaultMobileFabricVersion)
    const addon = input.kind === 'mod' ? mobileAddonTarget(loader, minecraftVersion) : undefined
    const target = plugin ? mobilePluginTarget(loader, minecraftVersion) : addon
      ? { loaderVersion: addon.loaderVersion, apiVersion: addon.apiVersion, javaVersion: addon.javaVersion }
      : mobileModTarget(loader, minecraftVersion)
    if (!target) fail('BUILD_TARGET', '请选择此项目类型支持的 Minecraft 版本')
    if ((await this.list()).projects.length >= 256) fail('PROJECT_LIMIT', '试验版最多管理 256 个项目')
    const id = randomUUID(), directory = path.join(this.projectsRoot, id)
    const project = { id, path: directory, name: validateProjectNameInput(input.name), namespace: input.namespace, kind: input.kind, loader, minecraftVersion, ...target, createdAt: new Date().toISOString(),...(input.draft?{mobileDraft:true}:{}) } as Project & ProjectInfo
    const working = sources?.staging ?? directory
    await fs.mkdir(working)
    try {
      if (sources) {
        await sources.seed(working, { ...project, path: working })
        await fs.writeFile(path.join(working, 'modmind.project.json'), JSON.stringify(project, null, 2))
      } else if(input.draft){
        // Conversations are stored outside the project tree and keep the same project identity.
      } else if (project.kind !== 'modpack') {
        await this.seedMod(project)
      } else {
        await fs.mkdir(path.join(directory, 'mods'))
        const overrides = modpackOverridesRoot(project)
        for (const folder of ['config', 'resourcepacks', 'datapacks']) await fs.mkdir(path.join(overrides, folder), { recursive: true })
        await fs.writeFile(path.join(directory, 'modmind.project.json'), JSON.stringify(project, null, 2))
        await writeModpackManifest(project, createModpackManifest(project))
        await fs.writeFile(path.join(overrides, 'config', 'README.txt'), '整合包配置文件放在这里。\n')
      }
      await fs.writeFile(path.join(working, 'mobile.project.json'), JSON.stringify(project, null, 2))
      if (sources) {
        sources.signal.throwIfAborted()
        await fs.rename(working, directory)
      }
      return this.publicProject(project)
    } catch (error) { await fs.rm(working, { recursive: true, force: true }); throw error }
  }
  private async seedMod(project: ProjectInfo) {
    const addon = mobileAddonTarget(project.loader, project.minecraftVersion)
    const files = project.kind === 'server-plugin' ? mobilePluginTemplate(project)
      : addon ? (addon.loader === 'bedrock' ? bedrockTemplateFiles(project, true) : neteaseTemplateFiles(project, true))
      : mobileManagedModTarget(project.loader, project.minecraftVersion) ? mobileManagedModTemplate(project) : modTemplateFiles(project)
    for (const [relative, content] of Object.entries(files)) {
      const file = await scopedFilePath(project.path, relative)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, content)
    }
    if (addon) return
    for (const [source, destination] of [['gradlew', 'gradlew'], ['gradle-wrapper.jar', 'gradle/wrapper/gradle-wrapper.jar']]) {
      await fs.copyFile(path.join(this.options.runtime, source), path.join(project.path, destination))
    }
    await fs.chmod(path.join(project.path, 'gradlew'), 0o700)
    const properties = path.join(project.path, 'gradle.properties')
    const text = await fs.readFile(properties, 'utf8')
    await fs.writeFile(properties, text.replace('org.gradle.parallel=true', 'org.gradle.parallel=false') + '\norg.gradle.workers.max=2\norg.gradle.daemon=false\norg.gradle.vfs.watch=false\n')
  }
  async seedTemplate(project:ProjectInfo){
    if(project.kind!=='modpack')await this.seedMod(project)
    else{for(const folder of ['mods','overrides/config','overrides/resourcepacks','overrides/datapacks'])await fs.mkdir(path.join(project.path,folder),{recursive:true});await writeModpackManifest(project,createModpackManifest(project))}
    await fs.writeFile(path.join(project.path,'modmind.project.json'),JSON.stringify(project,null,2))
  }
  async adopt(staging:string,input:{name:string;kind:Project['kind'];namespace:string;loader:string;loaderVersion?:string;apiVersion?:string;minecraftVersion:string;buildSystem?:Project['buildSystem'];source?:ModpackImportSource},signal:AbortSignal){
    const id=path.basename(path.dirname(staging));safeId(id)
    const directory=path.resolve(this.options.root,'transfers',id,'content')
    if(path.resolve(staging)!==directory)throw new WorkspaceError('PROJECT_SCOPE','导入暂存位置无效')
    if((await this.list()).projects.length>=256)throw Error('最多管理 256 个项目')
    const alternative = input.kind!=='modpack' && input.buildSystem && await projectBuildSystem(staging)===input.buildSystem
    const extraPlatforms = alternative ? ['paper','spigot','folia','velocity',input.buildSystem] : []
    const plugin = input.kind === 'server-plugin' ? mobilePluginTarget(input.loader, input.minecraftVersion) : undefined
    const addon = input.kind === 'mod' ? mobileAddonTarget(input.loader, input.minecraftVersion) : undefined
    if(!['mod','modpack','server-plugin'].includes(input.kind)||!(plugin||['fabric','quilt','forge','neoforge','bedrock','netease-pc','netease-mobile',...extraPlatforms].includes(input.loader))||!(/^\d[\w.+-]{0,39}$/.test(input.minecraftVersion)||input.kind==='mod'&&input.minecraftVersion==='未指定')||!/^[a-z][a-z0-9_]{1,47}$/.test(input.namespace))throw Error('项目描述中的平台、版本或标识无效')
    if (input.kind === 'server-plugin') {
      if (!plugin || !['gradle', 'maven'].includes(await projectBuildSystem(staging) ?? '')) throw Error('请选择已适配的 Paper、Spigot 或 Folia Gradle / Maven 插件工程')
      await readMobilePluginDescriptor({ ...input, path: directory })
    }
    const destination=await this.directory(id)
    const target = mobileFabricTarget(input.loader, input.minecraftVersion)
      ?? (input.loader === 'forge' || input.loader === 'neoforge' ? mobileManagedModTarget(input.loader, input.minecraftVersion) : undefined)
    const javaVersion = plugin?.javaVersion ?? addon?.javaVersion ?? (isJavaLoader(input.loader) && input.minecraftVersion !== '未指定' ? javaVersionForMinecraft(input.minecraftVersion) : 21)
    const project={id,path:directory,name:validateProjectNameInput(input.name),namespace:input.namespace,kind:input.kind,loader:input.loader,minecraftVersion:input.minecraftVersion,loaderVersion:input.loaderVersion??plugin?.loaderVersion??addon?.loaderVersion??target?.loaderVersion,apiVersion:input.apiVersion??plugin?.apiVersion??addon?.apiVersion,javaVersion,createdAt:new Date().toISOString(),...(alternative?{buildSystem:input.buildSystem}:{})} as Project & ProjectInfo
    try{
      if(project.kind!=='modpack'&&!alternative&&!addon){
        const wrapper=path.join(directory,'gradle/wrapper');await fs.mkdir(wrapper,{recursive:true})
        if(!await fs.stat(path.join(wrapper,'gradle-wrapper.jar')).catch(()=>null))await fs.copyFile(path.join(this.options.runtime,'gradle-wrapper.jar'),path.join(wrapper,'gradle-wrapper.jar'))
        if(!await fs.stat(path.join(wrapper,'gradle-wrapper.properties')).catch(()=>null)&&(target||plugin))await fs.writeFile(path.join(wrapper,'gradle-wrapper.properties'),(plugin ? mobilePluginTemplate(project) : modTemplateFiles(project))['gradle/wrapper/gradle-wrapper.properties'])
      }else if(project.kind==='modpack'){
        const oldManifest=path.join(directory,'modmind.pack.json')
        const previous = await fs.stat(oldManifest).catch(() => null)
        let modules: ModpackLocalModule[] = []
        if (previous) {
          if (!previous.isFile() || previous.size > 1024 * 1024) throw Error('整合包清单超过 1 MiB 或格式无效')
          const old = JSON.parse(await fs.readFile(oldManifest, 'utf8'))
          modules = portableModules(old.modules)
          // Keep the source manifest with normalized module locations.
          if (!await fs.stat(path.join(directory, 'modmind.desktop-pack.json')).catch(() => null)) {
            await fs.writeFile(path.join(directory, 'modmind.desktop-pack.json'), JSON.stringify({ ...old, modules }))
          }
        }
        await fs.mkdir(path.join(directory,'mods'),{recursive:true});await fs.mkdir(path.join(directory,'overrides'),{recursive:true})
        for(const folder of ['config','defaultconfigs','kubejs','scripts','resourcepacks','datapacks','patchouli_books','paxi','openloader']){
          const source=path.join(directory,folder),target=path.join(directory,'overrides',folder)
          if(await fs.stat(source).catch(()=>null)){if(await fs.stat(target).catch(()=>null))throw Error('根目录与 overrides 同时包含 '+folder+'，请整理归档后导入');await fs.rename(source,target)}
        }
        const mods = path.join(directory, 'mods')
        const embeddedMods = path.join(directory, 'overrides', 'mods')
        const names = new Set((await fs.readdir(mods)).map(name => name.toLowerCase()))
        const embedded = await fs.readdir(embeddedMods, { withFileTypes: true }).catch(error => {
          if (error.code === 'ENOENT') return []
          throw error
        })
        for (const entry of embedded) {
          if (!entry.isFile() || !/\.jar$/i.test(entry.name)) continue
          const key = entry.name.toLowerCase()
          if (names.has(key)) throw Error('mods 与 overrides/mods 含同名模组：' + entry.name)
          await fs.rename(path.join(embeddedMods, entry.name), path.join(mods, entry.name))
          names.add(key)
        }
        await writeModpackManifest(project,{ ...createModpackManifest(project), modules, source:input.source })
        const jars = (await fs.readdir(mods, { withFileTypes: true }))
          .filter(entry => entry.isFile() && /\.jar$/i.test(entry.name))
          .map(entry => path.join(mods, entry.name))
        if (jars.length) await addModpackFiles(project,jars)
      }
      const metadata=JSON.stringify({...project,path:destination},null,2)
      await fs.writeFile(path.join(directory,'modmind.project.json'),metadata)
      await fs.writeFile(path.join(directory,'mobile.project.json'),metadata)
      signal.throwIfAborted()
      await fs.rename(directory,destination)
      return this.publicProject(project)
    }catch(e){await fs.rm(directory,{recursive:true,force:true});throw e}
  }
  async rename(id: string, name: string) {
    const root = await this.directory(id)
    const displayName = validateProjectNameInput(name)
    return withProjectMutation(root, async () => {
      const project = await this.project(id)
      const names = ['mobile.project.json', 'modmind.project.json']
      if (project.kind === 'modpack') {
        await this.managedPack(project)
        names.push(MODPACK_MANIFEST)
      }
      const folder = await fs.mkdtemp(path.join(this.options.root, 'rename-'))
      try {
        const entries = []
        for (const fileName of names) {
          const destination = await scopedFilePath(root, fileName)
          const source = path.join(folder, fileName)
          const stat = await fs.stat(destination).catch(error => {
            if (fileName === 'modmind.project.json' && error.code === 'ENOENT') return null
            throw error
          })
          if (stat && (!stat.isFile() || stat.size > 4 * 1024 * 1024)) throw Error('项目元数据过大或格式无效')
          const stored = stat ? JSON.parse(await fs.readFile(destination, 'utf8')) : project
          if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw Error('项目元数据格式无效')
          await fs.writeFile(source, JSON.stringify({ ...stored, name: displayName }, null, 2))
          entries.push({ source, destination })
        }
        return await installContentTransaction(root, entries, async () => this.publicProject({ ...project, name: displayName }))
      } finally {
        await fs.rm(folder, { recursive: true, force: true })
      }
    })
  }
  async delete(id:string){const project=await this.project(id);return withProjectMutation(project.path,async()=>{if(this.busy)throw Error('请先停止构建');return {...await this.recycle.take(id,id,'project',project.name),id}})}
  async files(id: string, relative = '', offset = 0) {
    const project = await this.project(id)
    const directory = relative ? await scopedFilePath(project.path, relative) : project.path
    const entries = (await fs.readdir(directory, { withFileTypes: true })).filter(entry => !entry.isSymbolicLink() && !HIDDEN.has(entry.name) && entry.name !== 'mobile.project.json'
      && (relative || project.buildSystem !== 'maven' || entry.name !== 'target'))
      .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
    const page = await Promise.all(entries.slice(offset, offset + 100).map(async entry => {
      const stat = await fs.stat(path.join(directory, entry.name))
      return { name: entry.name, path: relative ? relative + '/' + entry.name : entry.name, directory: entry.isDirectory(), size: stat.size }
    }))
    return { entries: page, nextOffset: offset + 100 < entries.length ? offset + 100 : null, total: entries.length }
  }
  async read(id: string, relative: string, segment?: number, strict = false): Promise<Document> {
    safeFile(relative)
    const project = await this.project(id), file = await scopedFilePath(project.path, relative)
    const stat = await fs.stat(file).catch(() => null)
    if (!stat) return { path: relative, content: '', revision: null, exists: false }
    if (stat.isFile() && segment !== undefined && (stat.size > TEXT_LIMIT || segment > 0)) return readTextSegment(file, relative, segment)
    if (!stat.isFile() || stat.size > TEXT_LIMIT) fail('FILE_LIMIT', '完整读取上限为 256 KiB，请按段打开')
    const handle = await fs.open(file, 'r')
    let bytes: Buffer
    try {
      const { size } = await handle.stat()
      if (size > TEXT_LIMIT) fail('FILE_LIMIT', '完整读取上限为 256 KiB，请按段打开')
      const buffer = Buffer.alloc(size + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      if (bytesRead !== size) fail('CONFLICT', '文件读取期间发生变化，请重新打开')
      bytes = buffer.subarray(0, bytesRead)
    } finally { await handle.close() }
    if (bytes.includes(0)) fail('FILE_TYPE', '此文件不是可编辑文本')
    let content: string
    try { content = strict ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) : bytes.toString('utf8') }
    catch { return fail('FILE_TYPE', '仅支持引用有效的 UTF-8 文本') }
    return { path: relative, content, revision: hash(bytes), exists: true }
  }
  async textReference(id: string, input: TextReferenceInput) {
    const doc = await this.read(id, input.path, input.segment, true)
    if (!doc.exists || doc.revision !== input.revision || doc.segment?.index !== input.segment) {
      return fail('CONFLICT', '引用文件已变化，请重新打开并加入引用：' + input.path)
    }
    const normalized = doc.content.replace(/\r\n?/g, '\n')
    let content = doc.content, firstLine: number | undefined, lastLine: number | undefined
    if (input.from !== undefined || input.to !== undefined) {
      const { from, to } = input
      if (from === undefined || to === undefined || to <= from || to > normalized.length
        || /[\uDC00-\uDFFF]/.test(normalized[from] ?? '') || /[\uDC00-\uDFFF]/.test(normalized[to] ?? '')) {
        return fail('FILE_RANGE', '选区已变化，请重新选择')
      }
      content = normalized.slice(from, to)
      firstLine = normalized.slice(0, from).split('\n').length
      lastLine = firstLine + content.replace(/\n$/, '').split('\n').length - 1
    }
    const bytes = Buffer.byteLength(content)
    if (!bytes || bytes > 32 * 1024) return fail('FILE_LIMIT', '单个引用需为 1 B 至 32 KiB，请缩小选区')
    const preview = content.slice(0, 800)
    return { reference: { ...input, bytes, preview: preview.length < content.length ? preview + '…' : preview, firstLine, lastLine }, content }
  }
  private saveOwned = serializeProjectMutation(async (project: Project & ProjectInfo, input: { path: string; content: string; revision: string | null; restore?: boolean }) => {
    safeFile(input.path)
    if (Buffer.byteLength(input.content) > TEXT_LIMIT) fail('FILE_LIMIT', '文本编辑上限为 256 KiB')
    const file = await scopedFilePath(project.path, input.path)
    const old = await this.read(project.id, input.path)
    if (old.revision !== input.revision) fail('CONFLICT', '文件已被其他操作修改。草稿已保留，请重新读取后比较')
    if (/\.(?:json|bbmodel)$/i.test(input.path)) { try { JSON.parse(input.content) } catch { fail('INVALID_JSON', 'JSON 格式有误，请修正后保存') } }
    const history = path.join(project.path, '.mobile-history')
    await fs.mkdir(history, { recursive: true })
    if (old.exists) await fs.writeFile(path.join(history, hash(input.path) + '.json'), JSON.stringify(old))
    const histories = await fs.readdir(history)
    if (histories.length > 32) {
      const sorted = await Promise.all(histories.map(async name => ({ name, time: (await fs.stat(path.join(history, name))).mtimeMs })))
      for (const oldEntry of sorted.sort((a, b) => a.time - b.time).slice(0, histories.length - 32)) await fs.unlink(path.join(history, oldEntry.name))
    }
    await fs.mkdir(path.dirname(file), { recursive: true })
    const target = await scopedFilePath(project.path, input.path), pending = target + '.pending-' + randomUUID()
    try { await fs.writeFile(pending, input.content, { flag: 'wx' }); await fs.rename(pending, target) }
    finally { await fs.rm(pending, { force: true }) }
    return this.read(project.id, input.path)
  })
  async save(id: string, input: { path: string; content: string; revision: string | null }) { return this.saveOwned(await this.project(id), input) }
  async saveSegment(id: string, input: { path: string; segment: number; content: string; revision: string | null }, signal?: AbortSignal) {
    safeFile(input.path)
    const project = await this.project(id)
    return withProjectMutation(project.path, async () => {
      const file = await scopedFilePath(project.path, input.path)
      return withProjectMutation(this.textPending, () => saveTextSegment(file, this.textPending, input, signal))
    })
  }
  async restore(id: string, relative: string, revision: string | null, expectedPreviousRevision?:string) {
    const project = await this.project(id); safeFile(relative)
    const old = await fs.readFile(path.join(project.path, '.mobile-history', hash(relative) + '.json'), 'utf8').then(JSON.parse).catch(() => fail('NO_HISTORY', '此文件还没有可恢复的保存记录'))
    if(expectedPreviousRevision&&(old.revision!==expectedPreviousRevision||typeof old.content!=='string'||hash(old.content)!==expectedPreviousRevision))fail('CONFLICT','上次保存已变化，请从项目文件检查恢复记录')
    return this.saveOwned(project, { path: relative, content: old.content, revision })
  }
  async importMod(id: string, fileName: string, bytes: Buffer, expectedSha256?:string) {
    const project = await this.project(id)
    if (project.kind !== 'modpack') fail('STUDIO_UNSUPPORTED', '仅整合包项目支持导入模组 JAR')
    if(expectedSha256!==undefined&&(!/^[a-f\d]{64}$/i.test(expectedSha256)||createHash('sha256').update(bytes).digest('hex')!==expectedSha256.toLowerCase())){
      fail('IMPORT_HASH','所选 JAR 与发布者的 SHA-256 不符，请重新选择')
    }
    const manifest=await this.managedPack(project)
    if (!/^[^/\\\0\r\n]+\.jar$/i.test(fileName) || bytes.length > 64 * 1024 * 1024) fail('IMPORT_LIMIT', '请选择不超过 64 MiB 的 JAR 文件')
    const temporary = path.join(this.options.root, 'import-' + randomUUID() + '.jar')
    await fs.writeFile(temporary, bytes)
    const namedDirectory = path.join(this.options.root, 'import-' + randomUUID())
    try {
      await fs.mkdir(namedDirectory); const namedFile = path.join(namedDirectory, fileName); await fs.rename(temporary, namedFile)
      if(expectedSha256!==undefined){
        const archive=await strictArchiveFingerprintInfo(namedFile,20000)
        if(!archive.some(entry=>['fabric.mod.json','quilt.mod.json','META-INF/mods.toml','META-INF/neoforge.mods.toml','mcmod.info'].includes(entry.path)))throw Error('JAR 中缺少模组描述文件')
        const modsRoot=modpackModsRoot(project,manifest)
        const occupied=(await fs.readdir(modsRoot).catch(e=>{if(e.code==='ENOENT')return [] as string[];throw e})).find(name=>name.toLowerCase()===fileName.toLowerCase())
        if(occupied){
          const previous=await scopedFilePath(project.path,path.relative(project.path,path.join(modsRoot,occupied)).split(path.sep).join('/'))
          if(occupied!==fileName||hash(await fs.readFile(previous))!==expectedSha256.toLowerCase())throw Error('已有同名模组，请先处理原文件')
        }
      }
      return await addModpackFiles(project, [namedFile])
    } finally {
      await fs.rm(temporary, { force: true })
      await fs.rm(namedDirectory, { force: true, recursive: true, maxRetries:5, retryDelay:100 })
    }
  }
  private async managedPack(project: Project & ProjectInfo) {
    const manifest = await readModpackManifest(project)
    if (manifest.source && manifest.source.layout !== 'workspace') fail('PACK_SCOPE', '安卓试验版暂不支持其他实例布局，请使用当前项目内的 mods 和 overrides')
    return manifest
  }
  async modules(id: string) {
    const pack = await this.project(id)
    return withProjectMutation(pack.path,async()=>{
      const manifest = await this.managedPack(pack)
      const lastRemoval=await lastModuleRemoval(pack)
      const modules=await Promise.all(manifest.modules.slice(0, MODULE_LIMIT).map(async (module): Promise<ModuleState> => {
        const row = { ...module, path: modulePath(module.namespace) }
        let source: ProjectInfo
        try {
          source = await moduleProject(pack, module)
        } catch (error) {
          return { ...row, state: 'unavailable', detail: (error as Error).message }
        }
        try {
          const output = await publishedModule(source, module)
          if (output && output.environment !== '*' && output.environment !== (module.side ?? 'both')) {
            return { ...row, state: 'source', detail: '运行侧别与已同步产物不同，请重新构建' }
          }
          return { ...row, state: output ? 'built' : 'source', sha256: output?.sha256 }
        } catch (error) {
          return { ...row, state: 'source', detail: (error as Error).message }
        }
      }))
      return {modules,limit:MODULE_LIMIT,...(lastRemoval&&!manifest.modules.some(module=>module.namespace===lastRemoval.namespace)?{lastRemoval}:{})}
    })
  }
  async addModule(id: string, input: { name: string; namespace: string; side: ModpackModuleSide },
    prepare?: (stage: string, pack: ProjectInfo) => Promise<ProjectInfo>) {
    const pack = await this.project(id)
    const namespace = input.namespace
    if (!/^[a-z][a-z0-9_]{1,47}$/.test(namespace)) throw Error('自制模组标识无效')
    return withProjectMutation(pack.path, async () => {
      if (this.busy) throw Error('请等待当前构建结束')
      const manifest = await this.managedPack(pack)
      if (pack.loader !== 'fabric' || pack.minecraftVersion !== '1.21.1') throw Error('当前手机支持制作 Fabric 1.21.1 自制模块')
      const existing = manifest.modules.find(module => module.namespace === namespace)
      if (!existing && manifest.modules.length >= MODULE_LIMIT) throw Error('每个整合包最多管理 16 个自制模组')
      const relative = modulePath(namespace)
      const target = await scopedFilePath(pack.path, relative)
      if (await fs.stat(target).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error })) {
        throw Error('模块源码路径已存在：' + relative)
      }
      const stageRoot = await scopedFilePath(pack.path, '.modmind')
      await fs.mkdir(stageRoot, { recursive: true })
      for (const name of await fs.readdir(stageRoot)) {
        if (/^mobile-module-stage-[a-f0-9-]{36}$/.test(name)) await fs.rm(path.join(stageRoot, name), { recursive: true, force: true })
      }
      const stage = path.join(stageRoot, 'mobile-module-stage-' + randomUUID())
      await fs.mkdir(stage)
      let committed = false
      try {
        const name = validateProjectNameInput(input.name)
        const prepared = prepare ? await prepare(stage, pack) : { ...pack, kind: 'mod' as const, path: stage, name, namespace }
        if (!prepare) await this.seedMod(prepared)
        const { path: _localPath, ...metadata } = prepared
        await fs.writeFile(path.join(stage, 'modmind.project.json'), JSON.stringify({ ...metadata, name, namespace, kind: 'mod' }))
        const module = { name, namespace, path: relative, side: input.side, createdAt: existing?.createdAt ?? new Date().toISOString() }
        await fs.mkdir(path.dirname(target), { recursive: true })
        try {
          await writeModpackManifest(pack, { ...manifest, modules: [...manifest.modules.filter(row => row !== existing), module] })
          await fs.rename(stage, target)
          committed = true
        } finally { if (!committed) await writeModpackManifest(pack, manifest) }
        return module
      } finally { await fs.rm(stage, { recursive: true, force: true }) }
    })
  }
  async setModuleSide(id: string, namespace: string, side: ModpackModuleSide) {
    const pack = await this.project(id)
    return withProjectMutation(pack.path, async () => {
      if (this.busy) throw Error('请等待当前构建结束')
      const manifest = await this.managedPack(pack)
      const existing = manifest.modules.find(module => module.namespace === namespace)
      if (!existing) throw Error('找不到自制模组')
      const updated = { ...existing, side }
      await writeModpackManifest(pack, { ...manifest, modules: manifest.modules.map(module => module === existing ? updated : module) })
      return updated
    })
  }
  async removeMod(id: string, fileName: string) {
    const project = await this.project(id)
    if (project.kind !== 'modpack') fail('STUDIO_UNSUPPORTED', '仅整合包项目支持移出模组')
    const manifest = await this.managedPack(project)
    if (!manifest.mods.some(mod => mod.fileName === fileName)) fail('MOD_MISSING', '此模组已不在当前整合包，请刷新文件列表')
    await scopedFilePath(project.path, 'mods/' + fileName)
    return removeModpackFile(project, fileName)
  }
  async pack(id: string) { return this.managedPack(await this.project(id)) }
  async artifact(projectId: string, file: string, move=false): Promise<Artifact> {
    if(projectId==='application')await scopedFilePath(path.join(this.options.root,'diagnostics'),path.relative(path.join(this.options.root,'diagnostics'),file).replaceAll('\\','/'))
    else {const project = await this.project(projectId);await scopedFilePath(project.path, path.relative(project.path, file).replaceAll('\\', '/'))}
    const previous = (await fs.readdir(this.artifactsRoot, { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && /^[a-f0-9-]{36}$/.test(entry.name))
    const ages = await Promise.all(previous.map(async entry => ({ id: entry.name, modified: (await fs.stat(path.join(this.artifactsRoot, entry.name))).mtimeMs })))
    for (const old of ages.sort((a, b) => b.modified - a.modified).filter((value, index) => index >= 31 || Date.now() - value.modified > ARTIFACT_TTL)) await fs.rm(await scopedFilePath(this.artifactsRoot, old.id), { recursive: true, force: true })
    const id = randomUUID(), directory = path.join(this.artifactsRoot, id)
    await fs.mkdir(directory)
    const destination = path.join(directory, path.basename(file))
    if (move) {
      try { await fs.rename(file, destination) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
        await fs.copyFile(file, destination)
        await fs.unlink(file)
      }
    } else await fs.copyFile(file, destination)
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(destination)) digest.update(chunk)
    const artifact = { id, projectId, name: path.basename(file), size: (await fs.stat(destination)).size, sha256: digest.digest('hex') }
    await fs.writeFile(path.join(directory, 'artifact.json'), JSON.stringify(artifact))
    return artifact
  }
  async artifactFile(id: string, projectId?: string) {
    safeId(id)
    const directory = await scopedFilePath(this.artifactsRoot, id)
    const entry = await fs.stat(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; return null })
    if (!entry || Date.now() - entry.mtimeMs > ARTIFACT_TTL) return fail('ARTIFACT_EXPIRED', '产物已过期或清理，请重新生成')
    const manifest = await scopedFilePath(directory, 'artifact.json')
    const artifact: Artifact | null = await fs.readFile(manifest, 'utf8').then(JSON.parse).catch(() => null)
    if (!artifact || typeof artifact.name !== 'string' || !artifact.name || /[/\\\x00-\x1f:]/.test(artifact.name)) return fail('ARTIFACT_UNAVAILABLE', '产物记录不可用，请重新生成')
    if (artifact.id !== id || projectId && artifact.projectId !== projectId) fail('PROJECT_SCOPE', '产物不属于当前项目')
    const file = await scopedFilePath(directory, artifact.name)
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || stat.size !== artifact.size) return fail('ARTIFACT_UNAVAILABLE', '产物文件缺失或已变化，请重新生成')
    return { artifact, file }
  }
  async discardLinkArchive(projectId: string, id: string) {
    const { artifact, file } = await this.artifactFile(id, projectId)
    if (!artifact.name.endsWith('-handoff.zip')) fail('ARTIFACT_UNAVAILABLE', '产物不是工程交接包')
    await fs.rm(path.dirname(file), { recursive: true, force: true })
    return { removed: true }
  }
  async packExports(id: string): Promise<PackExportState> {
    const project = await this.project(id)
    if (project.kind !== 'modpack') fail('STUDIO_UNSUPPORTED', '当前项目不是整合包')
    const {entries} = await readPackExportHistory(project.path)
    const artifacts = await Promise.all(entries.map(async receipt => {
      try {
        const {artifact} = await this.artifactFile(receipt.id,id)
        return artifact.sha256 === receipt.sha256 ? receipt : null
      } catch (error) {
        if (error instanceof WorkspaceError && ['ARTIFACT_EXPIRED','ARTIFACT_UNAVAILABLE'].includes(error.code)) return null
        throw error
      }
    }))
    return {version:entries[0]?.release.nextVersion??initialPackVersion,summary:entries[0]?.release.summary??'',mode:entries[0]?.release.mode??'bundled',artifacts:artifacts.filter((entry):entry is PackExportArtifact=>Boolean(entry))}
  }
  async exportPack(id: string, input: PackExportInput = {}): Promise<PackExportArtifact> {
    const project = await this.project(id)
    if (project.kind !== 'modpack') fail('STUDIO_UNSUPPORTED', '当前项目不是整合包')
    return withProjectMutation(project.path, async () => {
      const history = await readPackExportHistory(project.path)
      const latest = history.entries[0]
      const summary = (input.summary ?? latest?.release.summary ?? '').trim() || `ModMind modpack for Minecraft ${project.minecraftVersion}`
      const mode = modpackExportMode(input.mode ?? latest?.release.mode)
      if (summary.length > 500) throw Error('整合包简介最多 500 个字符')
      if (input.requestId !== undefined) {
        safeId(input.requestId)
        const retry = history.entries.find(entry=>entry.release.requestId===input.requestId)
        if (retry) {
          if (input.version !== undefined && retry.release.version !== input.version.trim() || input.summary !== undefined && retry.release.summary !== summary || input.mode !== undefined && (retry.release.mode??'bundled') !== mode) {
            throw Error('重试参数与已生成的产物不一致')
          }
          const {artifact} = await this.artifactFile(retry.id,id)
          if (artifact.sha256 !== retry.sha256) throw Error('历史产物已变化，请生成新版本')
          return retry
        }
      }
      const version = packReleaseVersion(input.version ?? latest?.release.nextVersion ?? initialPackVersion,latest?.release.version)
      if (this.busy) throw Error('请等待当前构建结束')
      const manifest = await this.managedPack(project)
      if (manifest.modules.some(module => module.linked)) fail('PACK_SCOPE', '请将桌面关联模块的源码导入当前项目后再导出')
      const target = await scopedFilePath(project.path, 'exports/'+project.namespace+'-'+version.version+(mode==='download'?'-download':'')+'.mrpack')
      const verifiedLinks = manifest.source?.format==='modrinth' && !manifest.source.unresolvedDependencies ? await readMrpackLinks(project.path) : undefined
      let report:ModpackArchiveReport|undefined
      await writeModrinthPackArchive(project, target, { version: version.version, summary, mode, resolveModuleArtifact: resolvePublishedModule,
        verifiedLinks, allowDownloadUrl:isMrpackDownloadUrl, onReport:value=>{report=value} })
      const artifact = await this.artifact(id, target, true)
      const receipt = {...artifact, release:{...version,summary,mode,report,requestId:input.requestId??randomUUID(),exportedAt:new Date().toISOString()}}
      try { await recordPackExport(history.file,history.entries,receipt) }
      catch (error) {
        await fs.rm(path.join(this.artifactsRoot,artifact.id),{recursive:true,force:true}).catch(()=>undefined)
        throw error
      }
      return receipt
    })
  }
  private taskSummary({log: _log, processTracked: _tracked, ...task}: Task) { return task }
  taskList(projectId?: string) { return { tasks: [...this.tasks.values()].filter(task => !projectId || task.projectId === projectId).reverse().map(task => this.taskSummary(task)), limit: TASK_LIMIT } }
  async taskLog(projectId: string, taskId: string, page: number): Promise<TaskLogPage> {
    safeId(taskId)
    const task = this.tasks.get(taskId)
    if (!task || task.projectId !== projectId) return fail('TASK_MISSING', '此项目中没有这条任务记录，较早的记录会被自动清理')
    let log = this.buildLogs.get(taskId)
    let availability: TaskLogPage['availability'] = 'missing'
    if (!log) {
      try {
        const file = await scopedFilePath(this.logRoot, taskId + '.json')
        if ((await fs.stat(file)).size > LOG_FILE_LIMIT) throw Error('日志记录超过上限')
        const saved: BuildLog = JSON.parse(await fs.readFile(file, 'utf8'))
        if (typeof saved.head !== 'string' || typeof saved.tail !== 'string' || typeof saved.truncated !== 'boolean'
          || (saved.locations !== undefined && (!Array.isArray(saved.locations) || saved.locations.some(location =>
            typeof location?.path !== 'string' || !Number.isSafeInteger(location.line) || typeof location.message !== 'string')))) throw Error('日志记录无效')
        log = { head: '', tail: '', truncated: saved.truncated, locations: saved.locations?.slice(0, 12), locationsTruncated: saved.locationsTruncated === true }
        retainBuildOutput(log, saved.head + saved.tail)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') availability = 'unavailable'
      }
    }
    if (!log && typeof task.log === 'string') {
      log = { head: '', tail: '', truncated: task.log.length >= 32 * 1024 }
      retainBuildOutput(log, task.log)
    }
    if (log) availability = log.head || log.tail ? 'saved' : 'empty'
    const ownerRoot = await this.directory(projectId)
    const [locations, artifacts] = await Promise.all([
      Promise.all((log?.locations ?? []).map(async location => {
        let editable = false
        try {
          safeFile(location.path)
          const stat = await fs.stat(await scopedFilePath(ownerRoot, location.path))
          editable = stat.isFile() && stat.size <= TEXT_LIMIT
        } catch { /* The source may have been moved, deleted or replaced. */ }
        return { path: location.path, line: location.line, message: location.message, editable }
      })),
      Promise.all(task.artifacts.map(async ({ id, name }) => {
        let state: TaskLogPage['artifacts'][number]['state'] = 'available'
        try { await this.artifactFile(id, projectId) }
        catch (error) { state = error instanceof WorkspaceError && error.code === 'ARTIFACT_EXPIRED' ? 'expired' : 'unavailable' }
        return { id, name, state }
      }))
    ])
    return { ...buildOutputPage(log ?? { head: '', tail: '', truncated: false }, page), availability, locations,
      locationsTruncated: log?.locationsTruncated ?? false, artifacts, running: task.status === 'running' }
  }
  private async buildTarget(id: string, namespace?: string) {
    const owner = await this.project(id)
    if(owner.mobileDraft)throw Error('请先在项目管理中初始化工程，再构建')
    let module: ModpackLocalModule | undefined
    let project: ProjectInfo = owner
    if (namespace) {
      module = (await this.managedPack(owner)).modules.find(entry => entry.namespace === namespace)
      if (!module) throw Error('找不到自制模组')
      project = await moduleProject(owner, module)
    }
    if (project.kind === 'modpack') fail('STUDIO_UNSUPPORTED', '整合包项目请使用导出整合包')
    const plugin = project.kind === 'server-plugin' ? mobilePluginTarget(project.loader, project.minecraftVersion) : undefined
    const system = module ? 'gradle' : await projectBuildSystem(project.path)
    if (!system && !module && await fs.stat(path.join(project.path, DECOMPILE_ACKNOWLEDGEMENT_FILE)).then(stat => stat.isFile(), () => false)) {
      fail('BUILD_TARGET', '此工程目前只有反编译源码。请补齐构建配置、依赖及映射后再构建。')
    }
    if (module && (project.loader !== 'fabric' || project.minecraftVersion !== defaultMobileFabricVersion)) fail('BUILD_TARGET', '当前整合包自制模块支持 Fabric ' + defaultMobileFabricVersion)
    if (project.kind === 'server-plugin' && !plugin || system!=='maven'&&(system!=='gradle'||!(plugin||mobileModTarget(project.loader, project.minecraftVersion)))) {
      fail('BUILD_TARGET', system && system !== 'gradle' ? `已识别 ${system}，当前可编辑并静态预检` : `当前手机 Gradle 构建支持 Fabric ${mobileFabricVersions.join(' / ')}、受管 Quilt 和 Forge ${mobileJava17ModVersion}、NeoForge ${mobileNeoForgeVersion}`)
    }
    if (system === 'gradle' && mobileManagedModTarget(project.loader, project.minecraftVersion)) {
      const blocker = await managedModBuildBlocker(project)
      if (blocker) fail('BUILD_TOOLCHAIN', blocker)
    }
    return { owner, project, module, plugin, maven: system === 'maven' }
  }
  async buildPreparation(id: string, namespace?: string) {
    const { project, maven } = await this.buildTarget(id, namespace)
    if (maven) return mavenBuildPreparation(this.options.root)
    const preparation = await gradleBuildPreparation(project.path, this.options.gradleHome)
    return project.loader === 'neoforge' ? { ...preparation, neoForge: { officialInputsCached: await neoForgeInputsCached(this.options.gradleHome) } } : preparation
  }
  async build(id: string, offline: boolean|undefined = undefined, command:'build'|'test'|'preflight'='build', namespace?: string) {
    const { owner, project, module, plugin, maven } = await this.buildTarget(id, namespace)
    if (plugin) await readMobilePluginDescriptor(project)
    if (module?.side === 'unknown' && command !== 'preflight') throw Error('请先设置模块运行侧别')
    if (this.closing) fail('TASK_BUSY', '本地环境正在停止')
    if (this.busy) fail('TASK_BUSY', '已有构建任务正在运行，请先完成或取消')
    this.buildStarting = true
    let resourceRelease:(()=>void)|undefined,resourceTransferred=false
    let neoOffline: Awaited<ReturnType<typeof openNeoForgeOfflineProxy>> | undefined
    let neoOfflineTransferred = false
    try {
    resourceRelease=await this.reserveBuild?.(id)
    const preferences = this.buildPreferences()
    const useOffline = command === 'preflight' || (offline ?? preferences.offlineBuild)
    const neoForge = !maven && project.loader === 'neoforge'
    const launcher = !maven && useOffline ? await cachedGradleLauncher(project.path, this.options.gradleHome) : undefined
    if (!maven && useOffline && !launcher) return fail('GRADLE_CACHE_MISSING', command === 'preflight'
      ? '此工程固定的 Gradle 分发尚未缓存。请先联机构建准备分发与依赖，再检查'
      : '此工程固定的 Gradle 分发尚未缓存。请关闭「离线构建」并联网准备，之后可重试离线构建')
    if (neoForge && useOffline) {
      if (!await neoForgeInputsCached(this.options.gradleHome)) return fail('NEOFORGE_CACHE_MISSING', 'NeoForge 缺少 Minecraft 编译依赖。请先关闭「离线构建」，联网准备依赖后再试。')
      neoOffline = await openNeoForgeOfflineProxy()
    }
    let proxyArguments: string[] = []
    if (!maven && !useOffline) {
      try { proxyArguments = gradleProxyArguments(preferences.networkProxyUrl) }
      catch (error) { return fail('GRADLE_PROXY', error instanceof Error ? error.message : '请在设置检查 Gradle 代理') }
    }
    const mirror = !maven && preferences.gradleDownloadSource !== 'official' ? await gradleMirrorScript(this.options.root) : undefined
    let launch = ['-jar', 'gradle/wrapper/gradle-wrapper.jar', command]
    if (!maven && command === 'preflight') {
      const script = await writeGradlePreflightScript(this.options.root)
      launch = ['-classpath', launcher!, 'org.gradle.launcher.GradleMain', gradlePreflightTask, ...(plugin ? ['compileJava'] : []), '--init-script', script, '--no-configuration-cache']
    }
    else if (launcher) launch = ['-classpath', launcher, 'org.gradle.launcher.GradleMain', command]
    if (module && !useOffline) {
      const jar = await scopedFilePath(project.path, 'gradle/wrapper/gradle-wrapper.jar')
      if (!await fs.stat(jar).then(stat => stat.isFile(), () => false)) {
        if (!await fs.stat(await scopedFilePath(project.path, 'gradle/wrapper/gradle-wrapper.properties')).then(stat => stat.isFile(), () => false)) {
          throw Error('模块缺少 Gradle Wrapper 配置，请补齐源码后重新导入')
        }
        await fs.copyFile(path.join(this.options.runtime, 'gradle-wrapper.jar'), jar)
      }
    }
    const kind = command === 'preflight' ? 'dependency-preflight' : command === 'test' ? 'project-test' : 'build'
    const phase = command === 'preflight' ? '正在检查构建依赖' : command === 'test' ? '正在执行项目测试' : '正在构建'
    const sourceBefore = !maven && !module && !mobileManagedModTarget(project.loader, project.minecraftVersion) && command === 'build'
      ? await withProjectMutation(project.path, () => captureBuildSource(project.path)).catch(() => undefined) : undefined
    const jarsBefore = sourceBefore ? await existingJarOutputs(project.path).catch(() => undefined) : undefined
    const mavenBefore = maven && command === 'build' ? await mavenJarOutputs(project.path) : undefined
    const taskId = randomUUID()
    const ownership = await gradleOwnerEnvironment(taskId).catch(() => ({}))
    const task: Task = { id: taskId, projectId: id, kind, ...(module?{module:module.namespace}:{}), status: 'running',
      phase, startedAt: new Date().toISOString(), artifacts: [], offline: useOffline, processTracked: Object.keys(ownership).length > 0 }
    this.tasks.set(task.id, task)
    try { await this.persist() }
    catch (error) { this.tasks.delete(task.id); throw error }
    while (this.tasks.size > TASK_LIMIT) {
      const oldest = [...this.tasks.values()].find(value => value.status !== 'running')
      if (!oldest) break
      this.tasks.delete(oldest.id)
      this.buildLogs.delete(oldest.id)
      if (/^[a-f0-9-]{36}$/.test(oldest.id)) await fs.rm(path.join(this.logRoot, oldest.id + '.json'), { force: true }).catch(() => {})
    }
    const javaHome = this.options.javaHome || process.env.JAVA_HOME || path.join(process.env.PREFIX || '/data/data/com.termux/files/usr', 'lib/jvm/java-21-openjdk')
    const androidRuntime = this.options.androidRuntime ?? (process.platform === 'android' || process.env.MODMIND_MOBILE_BOOT === '1')
    const thermalOptions = androidRuntime ? androidJavaThermalArguments : []
    const daemonOptions = ['-Xmx'+preferences.buildMemoryMb+'m', '-Dfile.encoding=UTF-8', ...thermalOptions].join(' ')
    const workers = androidRuntime ? androidJavaThermalProfile.processors : 2
    // Invoke the official wrapper JAR directly: Android's toybox xargs does not
    // implement the quoted-argument handling expected by the desktop shell file.
    const publication = module && command === 'build' ? new AbortController() : undefined
    if (publication) this.moduleCancellation.set(task.id, publication)
    const log: BuildLog = { head: '', tail: '', truncated: false }
    this.buildLogs.set(task.id, log)
    const scheduleWrite = () => {
      if (!this.taskWrites.has(task.id)) this.taskWrites.set(task.id, setTimeout(() => {
        this.taskWrites.delete(task.id)
        void this.persist(task.id).catch(() => {})
      }, 1000))
    }
    let retried = false
    const preflightCoordinates = !maven && command === 'preflight' ? gradleResolutionCoordinates() : undefined
    const preparation = maven ? new AbortController() : undefined
    const timeoutMinutes = command === 'preflight' ? 3 : 20
    const timer = setTimeout(() => {
      task.error = neoForge && !useOffline
        ? `NeoForge 任务超过 ${timeoutMinutes} 分钟，已停止。已写入的依赖缓存可在设备冷却后继续使用。`
        : `任务超过 ${timeoutMinutes} 分钟，已停止。可检查日志后重试`
      preparation?.abort()
      this.stopChild(task.id)
    }, timeoutMinutes * 60 * 1000)
    const startAttempt = (useMirror: boolean) => {
      if (this.closing) {
        task.status = 'interrupted'
        task.phase = '本地环境已停止，任务可重新执行'
        void finish(null, '', undefined)
        return
      }
      // Maven's Jansi contains glibc binaries. With plain piped output, skip loading them on Android.
      const arguments_ = maven ? ['-Dfile.encoding=UTF-8', '-Xmx'+preferences.buildMemoryMb+'m', '-Djansi.mode=strip',
        ...(androidRuntime ? ['-Dlibrary.jansi.name=modmind-jansi-disabled'] : []), ...thermalOptions, ...launch] : [
        '-Dfile.encoding=UTF-8', '-Xmx64m', '-Xms64m', ...thermalOptions, '-Dorg.gradle.appname=gradlew', '-Dorg.gradle.jvmargs='+daemonOptions,
        ...proxyArguments, ...launch,
        // Fabric and Quilt Loom CI skip downloading and remapping dependency source archives.
        ...(androidRuntime && (project.loader === 'fabric' || mobileQuiltTarget(project.loader, project.minecraftVersion)) ? ['-Dfabric.loom.ci=true'] : []),
        ...(useMirror && mirror ? ['--init-script', mirror] : []),
        ...(command==='test'?['--rerun-tasks']:[]), '--no-daemon', '--console=plain', '--max-workers='+workers, ...(useOffline ? ['--offline'] : [])
      ]
      const neoOptions = neoForge ? [...thermalOptions, ...(neoOffline?.javaOptions ?? [])] : []
      const child = spawnManaged(path.join(javaHome, 'bin/java'), arguments_, {
        cwd: project.path, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...ownership, JAVA_HOME: javaHome, GRADLE_USER_HOME: this.options.gradleHome,
          JAVA_TOOL_OPTIONS: (process.env.JAVA_TOOL_OPTIONS || '') + ' -Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8 -Djava.awt.headless=true'
            + gradleNetworkTimeouts + (neoOptions.length ? ' ' + neoOptions.join(' ') : '') }
      })
      this.children.set(task.id, child)
      neoOfflineTransferred = Boolean(neoOffline)
      const attemptLog: BuildLog = { head: '', tail: '', truncated: false }
      for (const stream of [child.stdout!, child.stderr!]) {
        const output = buildOutputStream(log, owner.path, project.path, phase => {
          if (task.status === 'running' && command !== 'preflight') task.phase = neoForge && phase.startsWith(':createMinecraftArtifacts')
            ? '正在准备 NeoForge 的 Minecraft 编译依赖' : phase
        }, text => { retainBuildOutput(attemptLog, text); scheduleWrite() }, preflightCoordinates?.record)
        stream.on('data', output.write)
        stream.once('end', output.end)
      }
      child.once('error', error => { task.error = error.message })
      child.once('close', code => {
        const diagnostic = attemptLog.head + (attemptLog.truncated ? '\n' : '') + attemptLog.tail
        if (code !== 0 && neoOffline?.blocked() && task.status === 'running') task.error ||= 'NeoForge 离线依赖未准备完整。请联网构建准备缓存后再试。'
        const failure = code !== 0 && !task.error && task.status === 'running' ? gradleNetworkFailure(diagnostic, useOffline) : undefined
        if (failure) (task.networkFailures ??= []).push(failure)
        const retry = failure && mirror && !retried && (failure.code === 'cache-missing'
          || (useMirror ? failure.code === 'mirror' : failure.code === 'repository' && gradleCanonicalRepository(failure.host)))
        if (retry) {
          retried = true
          task.phase = useMirror ? '正在使用项目仓库重试' : '正在使用镜像仓库重试'
          retainBuildOutput(log, `\n${failure.host ? failure.host + ' · ' : ''}${task.phase}（仅重试一次）\n`)
          scheduleWrite()
          startAttempt(!useMirror)
          return
        }
        void finish(code, diagnostic, failure)
      })
    }
    const finish = async (code: number | null, diagnostic: string, failure: ReturnType<typeof gradleNetworkFailure>) => {
      clearTimeout(timer)
      task.exitCode = code
      try {
        if (task.status === 'cancelled' || task.status === 'interrupted') return
        if (maven && command === 'preflight') {
          task.phase = code === 0 ? plugin ? '插件依赖与 Java 编译通过' : 'Maven POM 预检通过' : plugin ? '插件依赖或 Java 编译失败' : 'Maven POM 预检失败'
          task.status = code === 0 ? 'completed' : 'failed'
          if (code !== 0) task.error ||= plugin ? '请查看 Maven 日志中的依赖或 Java 源码错误' : '请查看 Maven 模型日志，修正 POM 后重试'
        }
        else if (command === 'preflight') {
          const checked = Number(new RegExp(`^${gradlePreflightMarker}(\\d+)$`, 'm').exec(diagnostic)?.[1])
          const passed = code === 0 && Number.isInteger(checked) && checked >= 1 && checked <= 96
          if (passed) task.evidence = { gameVerified: false, dependencyConfigurations: checked }
          else {
            const missing = preflightCoordinates!.ordered(log.head + (log.truncated ? '\n' : '') + log.tail)
            const declarations = await dependencyDeclarations(project.path, missing).catch(() => new Map<string, { file: string; line: number }>())
            if (task.status !== 'running') return
            const located = missing.filter(coordinate => declarations.has(coordinate))
            const ordered = [...located, ...missing.filter(coordinate => !declarations.has(coordinate))]
            const summary = ordered.slice(0, 3).join('、') + (ordered.length > 3 ? ' 等依赖' : '')
            task.error ||= summary ? `无法解析 ${summary}。请核对 Gradle 依赖声明，或在联网构建后重查` : '请查看日志中的 Gradle 配置或依赖错误，修正后重新检查'
            const locations = log.locations ??= []
            for (const coordinate of located) {
              const declaration = declarations.get(coordinate)!
              const relative = path.relative(owner.path, declaration.file).replaceAll('\\', '/')
              if (locations.some(entry => entry.path === relative && entry.line === declaration.line)) continue
              if (locations.length >= 12) { log.locationsTruncated = true; break }
              locations.push({ path: relative, line: declaration.line, message: '无法解析 ' + coordinate })
            }
          }
          task.phase = passed ? plugin ? '插件依赖与 Java 编译通过' : `构建依赖检查通过（${checked} 个配置）` : plugin ? '插件依赖或 Java 编译失败' : '构建依赖检查失败'
          task.status = passed ? 'completed' : 'failed'
        }
        else if (code !== 0) {
          task.status = 'failed'; task.phase = '构建失败'
          const host = failure?.host ? `（${failure.host}）` : ''
          const reason = failure && {
            'cache-missing': '缺少离线构建依赖。请关闭「离线构建」并联网准备，首次下载可能需要数百 MB',
            proxy: '代理拒绝或无法建立连接，请在「开发与构建」核对代理设置',
            certificate: `证书校验失败${host}，请检查代理和仓库证书`,
            distribution: `Gradle 分发获取失败${host}，请检查网络或项目 Wrapper 配置后重试`,
            mirror: `依赖镜像访问失败${host}，请在「开发与构建」检查仓库选项或网络`,
            repository: `依赖仓库访问失败${host}，请检查网络或 Gradle 仓库配置`
          }[failure.code]
          if (project.loader === 'forge' && diagnostic.includes("Running 'extractServer'") &&
              diagnostic.includes('NoToolchainAvailableException')) {
            task.error ||= 'ForgeGradle 准备 Minecraft 服务端映射时需要 Java 17 工具链。本机运行时提供 Java 21。可导出源码到配置了 JDK 17 的电脑继续构建。'
          }
          task.error ||= reason || '构建未完成，请查看日志并修改后重试'
        }
        else {
          if(command==='test'){
            let count=0,failed=0,skipped=0,files=0
            const visit=async(folder:string)=>{for(const entry of await fs.readdir(folder,{withFileTypes:true}).catch(()=>[])){if(entry.isSymbolicLink()||files>=200)continue;const file=path.join(folder,entry.name);if(entry.isDirectory())await visit(file);else if(/^TEST-.*\.xml$/.test(entry.name)){const stat=await fs.stat(file);if(stat.size>512*1024||stat.mtimeMs<Date.parse(task.startedAt)-1000)continue;files++;const text=await fs.readFile(file,'utf8'),header=text.match(/<testsuite\b([^>]*)>/)?.[1]||'',attributes=Object.fromEntries([...header.matchAll(/\b(tests|failures|errors|skipped)="(\d+)"/g)].map(m=>[m[1],Number(m[2])])) as Record<string,number>;count+=attributes.tests||0;failed+=(attributes.failures||0)+(attributes.errors||0);skipped+=attributes.skipped||0}}}
            await visit(path.join(project.path,maven?'target/surefire-reports':'build/test-results'))
            task.evidence={gameVerified:false,projectTests:count?failed?'failed':'passed':/:test\s+NO-SOURCE/.test(diagnostic)?'no_tests':'task_completed',count,failed,skipped}
            task.status=failed?'failed':'completed';task.phase=failed?'项目测试发现失败':count?'项目测试通过（'+count+' 项）':task.evidence.projectTests==='no_tests'?'项目未包含可执行测试':'任务完成，未获得测试报告'
          }else if (maven) {
            const outputs = await mavenJarOutputs(project.path)
            const fresh = [...outputs].filter(([name, value]) => mavenBefore?.get(name) !== value).slice(0, 4)
            if (!fresh.length) throw Error('没有找到本次生成的 target JAR')
            const artifacts: Artifact[] = []
            try {
              for (const [name] of fresh) {
                if (task.status !== 'running') return
                const jar = await scopedFilePath(project.path, 'target/' + name)
                if (plugin) await verifyMobilePluginArtifact(project, jar)
                artifacts.push(await this.artifact(id, jar))
              }
              if (task.status !== 'running') return
              task.artifacts = artifacts
            } finally {
              if (task.artifacts !== artifacts) for (const artifact of artifacts) {
                await fs.rm(path.join(this.artifactsRoot, artifact.id), { recursive: true, force: true }).catch(() => undefined)
              }
            }
            task.status = 'completed'; task.phase = 'Maven 构建完成'; task.evidence = { gameVerified: false }
          }else{
            const directory = path.join(project.path, 'build/libs')
            const names = (await fs.readdir(directory)).filter(name => name.endsWith('.jar') && !/(?:sources|javadoc|dev)\.jar$/.test(name)).slice(0, 4)
            if (!names.length) throw new Error(plugin ? '构建结束但没有找到插件 JAR' : '构建结束但没有找到模组 JAR')
            if (module) {
              if (names.length !== 1) throw Error('模块存在多个候选 JAR，请清理构建输出后重试')
              const jar = await scopedFilePath(project.path, 'build/libs/' + names[0])
              task.phase = '正在校验模块产物'
              await withProjectMutation(owner.path, () => publishModule(owner, module!, jar, publication?.signal, () => {
                this.moduleCancellation.delete(task.id)
                task.phase = '正在同步模块产物'
              }))
            } else {
              const observed: string[] = []
              for (const name of names) {
                const before = jarsBefore && await jarOutputIdentity(project.path, name).catch(() => undefined)
                const jar = await scopedFilePath(project.path, 'build/libs/' + name)
                if (plugin) await verifyMobilePluginArtifact(project, jar)
                else if (project.loader === 'quilt') await verifyMobileQuiltArtifact(project, jar)
                else if (project.loader === 'forge' || project.loader === 'neoforge') await verifyMobileForgeStyleArtifact(project, jar)
                const artifact = await this.artifact(id, jar)
                task.artifacts.push(artifact)
                if (before && jarsBefore!.get(name) !== before && before === await jarOutputIdentity(project.path, name).catch(() => undefined)) {
                  observed.push(artifact.id)
                }
              }
              if (sourceBefore && observed.length) {
                const current = await withProjectMutation(project.path, () => captureBuildSource(project.path)).catch(() => undefined)
                if (current?.revision === sourceBefore.revision && current.checkpoint === sourceBefore.checkpoint) {
                  task.buildSource = { scope: buildSourceScope, revision: current.revision, artifactIds: observed }
                }
              }
              if (task.status !== 'running') { delete task.buildSource; return }
            }
            task.status = 'completed'; task.phase = module ? '模块已构建并同步' : '构建完成';task.evidence={gameVerified:false}
          }
        }
      } catch (error) {
        if (publication?.signal.aborted || task.status !== 'running') return
        task.status = 'failed'; task.phase = '产物收集失败'; task.error = String(error)
      }
      finally {
        neoOffline?.close()
        this.moduleCancellation.delete(task.id)
        const pending = this.taskWrites.get(task.id)
        if (pending) clearTimeout(pending)
        this.taskWrites.delete(task.id)
        task.endedAt = new Date().toISOString()
        try {
          await this.persist(task.id); this.buildLogs.delete(task.id)
          if(kind==='build'&&(task.status==='completed'||task.status==='failed'))this.onBuildResult?.(task.status)
        }
        catch { /* Keep bounded task evidence in memory when the final checkpoint fails. */ }
        finally { this.children.delete(task.id);resourceRelease?.() }
      }
    }
    resourceTransferred=true
    if (this.closing) startAttempt(false)
    else if (preparation) {
      const operation = (async () => {
        try {
          await mavenPom(project.path)
          launch = await mavenLauncher(this.options.root, project.path, useOffline,
            command === 'preflight' ? plugin ? 'compile' : 'validate' : command === 'test' ? 'test' : 'package', preparation.signal,
            text => { retainBuildOutput(log, text); scheduleWrite() }, preferences.networkProxyUrl)
          preparation.signal.throwIfAborted()
          startAttempt(false)
        } catch (error) {
          if (task.status === 'running') task.error ||= error instanceof Error ? error.message : 'Maven 准备失败'
          await finish(null, '', undefined)
        } finally { this.preparing.delete(task.id) }
      })()
      this.preparing.set(task.id, { controller: preparation, operation })
    } else startAttempt(Boolean(mirror && preferences.gradleDownloadSource === 'china'))
    return this.taskSummary(task)
    } finally { if (!neoOfflineTransferred) neoOffline?.close();if(!resourceTransferred)resourceRelease?.(); this.buildStarting = false }
  }
  private stopChild(id: string) {
    const child = this.children.get(id)
    if (child) void stopProcessTree(child)
  }
  shutdownBuilds() {
    if (this.closingBuilds) return this.closingBuilds
    this.closing = true
    return this.closingBuilds = (async () => {
      if (!this.children.size && !this.preparing.size) return
      const children = [...this.children]
      const preparing = [...this.preparing]
      for (const id of new Set([...this.children.keys(), ...this.preparing.keys()])) {
        const task = this.tasks.get(id)
        if (task?.status !== 'running') continue
        Object.assign(task, { status: 'interrupted', phase: '本地环境已停止，任务可重新执行', endedAt: new Date().toISOString() })
        this.moduleCancellation.get(id)?.abort()
        this.preparing.get(id)?.controller.abort()
      }
      const stopped = await Promise.allSettled([this.persist(), ...preparing.map(([, preparation]) => preparation.operation), ...children.map(([, child]) => terminateProcessTree(child))])
      if (stopped.some(result => result.status === 'rejected')) throw Error('构建停止证据未完整保存或存在未确认退出的进程')
    })()
  }
  async cancel(projectId: string, taskId: string) {
    const task = this.tasks.get(taskId)
    if (!task || task.projectId !== projectId) throw new WorkspaceError('PROJECT_SCOPE', '任务不属于当前项目')
    const child = this.children.get(taskId)
    const publication = this.moduleCancellation.get(taskId)
    const preparation = this.preparing.get(taskId)
    if (task.status === 'running' && (preparation || child && (publication || child.exitCode === null && child.signalCode === null))) {
      task.status = 'cancelled'; task.phase = '已取消'; task.endedAt = new Date().toISOString()
      publication?.abort()
      preparation?.controller.abort()
      if (child?.exitCode === null && child.signalCode === null) this.stopChild(taskId)
      await this.persist(taskId)
    }
    return this.taskSummary(task)
  }
}
