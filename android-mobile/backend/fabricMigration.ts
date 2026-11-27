import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { modTemplateFiles } from '../../feature-plugins/studio-mod/src/main/modTemplates'
import { parseGradleProperties } from '../../src/main/existingProjectMetadata'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { snapshotFileHash } from '../../src/main/snapshotStore'
import { parseDocument } from 'yaml'
import type { ProjectInfo } from '../../src/shared/types'
import type { FabricMigrationPreview } from '../shared/fabricMigration'
import { mobileFabricTarget, mobileFabricTargets, type MobileFabricVersion } from '../shared/fabricTargets'
import { mobilePluginTarget } from '../shared/serverPlugin'
import { mobilePluginTemplate, readMobilePluginDescriptor } from './serverPlugin'
import type { MobileProjectFiles } from './projectFiles'
import { WorkspaceError, type MobileWorkspace } from './workspace'

const MiB = 1024 * 1024
const manifest = 'src/main/resources/fabric.mod.json'
const fabricApi121 = '0.116.15+1.21.1'
const settingsPaths = ['gradle.properties', 'build.gradle', 'settings.gradle', manifest]
const pluginSettingsPaths = ['build.gradle', 'settings.gradle', 'src/main/resources/plugin.yml']
type SourceFile = { path: string; bytes: number; sha256: string }
type Plan = { preview: FabricMigrationPreview; files: SourceFile[]; updates: Map<string, string>; apiVersion?: string }
const normalized = (text: string) => text.replaceAll('\r\n', '\n').trim()
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function updateProperty(content: string, key: string, before: string, after: string): string {
  const line = new RegExp(`^([\\t ]*${key}[\\t ]*=[\\t ]*)(${escape(before)})([\\t ]*)$`, 'gm')
  const declarations = new RegExp(`^[\\t ]*${key}(?:[\\t ]*[=:]|[\\t ]+)`, 'gm')
  if ([...content.matchAll(declarations)].length !== 1 || [...content.matchAll(line)].length !== 1) {
    throw Error('gradle.properties 的 ' + key + ' 不是唯一的明确声明')
  }
  return content.replace(line, (_text, prefix: string, _old: string, suffix: string) => prefix + after + suffix)
}

function updateDescriptor(content: string, key: string, before: string, after: string): string {
  const original = JSON.parse(content)
  const field = new RegExp(`("${key}"\\s*:\\s*)${escape(JSON.stringify(before))}`, 'g')
  if (original?.depends?.[key] !== before || [...content.matchAll(new RegExp(`"${key}"\\s*:`, 'g'))].length !== 1) {
    throw Error('fabric.mod.json 的 ' + key + ' 不是唯一的明确声明')
  }
  const updated = content.replace(field, (_text, prefix: string) => prefix + JSON.stringify(after))
  if (JSON.parse(updated)?.depends?.[key] !== after) throw Error('无法准确更新描述文件中的 ' + key)
  return updated
}

export class MobileFabricMigration {
  constructor(private workspace: MobileWorkspace, private projectFiles: MobileProjectFiles) {}

  private async plan(id: string, target: MobileFabricVersion, signal?: AbortSignal): Promise<Plan> {
    const project = await this.workspace.project(id)
    const source = project.minecraftVersion
    const preview: FabricMigrationPreview = { source, target, revision: null, changes: [], blockers: [], files: 0, bytes: 0, javaFiles: 0, verification: 'build_required' }
    const blocked = (message: string): Plan => {
      preview.blockers.push(message)
      preview.changes = []
      return { preview, files: [], updates: new Map() }
    }
    const current = mobileFabricTarget(project.loader, source)
    const plugin = project.kind === 'server-plugin' ? mobilePluginTarget(project.loader, source) : undefined
    if ((!plugin && (!current || project.kind !== 'mod')) || project.buildSystem) return blocked('请选择受管 Fabric 模组或 Paper、Spigot、Folia Gradle 插件单项目')
    if (source === target) return blocked('请选择不同的 Minecraft 版本')
    const next = mobileFabricTargets[target]
    const check = signal ?? new AbortController().signal
    const scan = await this.projectFiles.scan(id, false, { files: 4096, bytes: 64 * MiB, signal: check })
    const names = new Set(scan.files.map(file => file.path))
    if (scan.files.some(file => /(?:^|\/)(?:buildSrc|build-logic)(?:\/|$)|(?:^|\/)(?:build|settings)\.gradle(?:\.kts)?$/i.test(file.path)
      && file.path !== 'build.gradle' && file.path !== 'settings.gradle')) return blocked('发现自定义或多模块 Gradle 脚本，请先手工调整')
    const settings = plugin ? pluginSettingsPaths : settingsPaths
    if (!settings.every(file => names.has(file))) return blocked('缺少受管 Gradle 或项目描述文件')

    const contents = new Map<string, string>()
    for (const relative of settings) {
      if (scan.files.find(file => file.path === relative)!.bytes > 128 * 1024) return blocked(relative + ' 超过迁移预览上限')
      const file = await scopedFilePath(project.path, relative)
      const bytes = await fs.readFile(file)
      try { contents.set(relative, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)) }
      catch { return blocked(relative + ' 需要使用有效的 UTF-8 文本') }
    }
    const updates = new Map<string, string>()
    const change = (file: string, setting: string, before: string, after: string, edit: (text: string) => string) => {
      const old = updates.get(file) ?? contents.get(file)!
      const nextText = edit(old)
      if (nextText === old) throw Error(file + ' 无法应用 ' + setting + ' 变更')
      updates.set(file, nextText)
      preview.changes.push({ path: file, setting, before, after })
    }
    let apiVersion: string | undefined
    if (plugin) {
      const descriptor = pluginSettingsPaths[2]
      const targetPlugin = mobilePluginTarget(project.loader, target)
      if (!targetPlugin) return blocked('当前平台尚未适配此插件版本')
      apiVersion = targetPlugin.apiVersion
      const template = mobilePluginTemplate({ ...project, ...plugin })
      if (normalized(contents.get('build.gradle')!) !== normalized(template['build.gradle'])
        || normalized(contents.get('settings.gradle')!) !== normalized(template['settings.gradle'])) {
        return blocked('插件 Gradle 脚本已自定义，请手工检查 API 依赖和 Java 工具链')
      }
      try {
        const input = await readMobilePluginDescriptor(project)
        if (input.path !== descriptor||!input.descriptor) return blocked('此描述格式需要手工核对加载阶段和依赖')
        const targetProject: ProjectInfo = { ...project, ...targetPlugin, minecraftVersion: target }
        const nextFiles = mobilePluginTemplate(targetProject)
        change('build.gradle', '插件 API', plugin.apiVersion, apiVersion, text => text.replace(plugin.apiVersion, apiVersion!))
        if (plugin.javaVersion !== targetPlugin.javaVersion) change('build.gradle', 'options.release', String(plugin.javaVersion), String(targetPlugin.javaVersion),
          text => text.replace('options.release = ' + plugin.javaVersion, 'options.release = ' + targetPlugin.javaVersion))
        if (normalized(updates.get('build.gradle')!) !== normalized(nextFiles['build.gradle'])) return blocked('插件构建设置需要手工调整')
        const targetApi = String(parseDocument(nextFiles[descriptor]).get('api-version'))
        const oldApi = input.descriptor.apiVersion ?? ''
        if (oldApi !== targetApi) change(descriptor, 'api-version', oldApi || '未声明', targetApi, text => {
          const doc = parseDocument(text)
          if (doc.errors.length) throw Error('plugin.yml 需要修复 YAML')
          doc.set('api-version', targetApi)
          return String(doc)
        })
      } catch (error) { return blocked((error as Error).message) }
    } else if (current) {
      const properties = parseGradleProperties(contents.get('gradle.properties')!)
      if (properties.minecraft_version !== source || properties.java_version !== String(current.javaVersion) || properties.loader_version !== current.loaderVersion) {
        return blocked('Gradle 的 Minecraft、Java 或 Fabric Loader 声明与当前受管版本不一致')
      }
      const api = properties.fabric_api_version
      if (api !== undefined && (!/^[\d.]+\+\d+\.\d+\.\d+$/.test(api) || !api.endsWith('+' + source))) return blocked('Fabric API 版本声明不明确')
      apiVersion = api ? ('apiVersion' in next ? next.apiVersion : fabricApi121) : undefined
      const template = modTemplateFiles({ ...project, ...current, apiVersion: api })
      if (normalized(contents.get('build.gradle')!) !== normalized(template['build.gradle'])
        || normalized(contents.get('settings.gradle')!) !== normalized(template['settings.gradle'])) {
        return blocked('Gradle 脚本已自定义。请手工检查插件、映射、工具链和其他依赖')
      }

      const update = (key: string, before: string, after: string) => change('gradle.properties', key, before, after, text => updateProperty(text, key, before, after))
      try {
        const dependencies = JSON.parse(contents.get(manifest)!)?.depends
        if (dependencies?.fabricloader !== '>=' + current.loaderVersion || dependencies?.['fabric-api'] !== (api ? '*' : undefined)) {
          return blocked('Fabric 描述文件中的 Loader 或 API 约束需要手工调整')
        }
        update('minecraft_version', source, target)
        update('java_version', String(current.javaVersion), String(next.javaVersion))
        if (api && apiVersion) update('fabric_api_version', api, apiVersion)
        if (current.javaVersion !== next.javaVersion) change('build.gradle', 'options.release', String(current.javaVersion), String(next.javaVersion), text =>
          text.replace('options.release = ' + current.javaVersion, 'options.release = ' + next.javaVersion))
        change(manifest, 'depends.minecraft', source, target, text => updateDescriptor(text, 'minecraft', source, target))
        if (current.javaVersion !== next.javaVersion) change(manifest, 'depends.java', '>=' + current.javaVersion, '>=' + next.javaVersion, text =>
          updateDescriptor(text, 'java', '>=' + current.javaVersion, '>=' + next.javaVersion))
      } catch (error) { return blocked(error instanceof SyntaxError ? '无法解析 Fabric 描述文件' : (error as Error).message) }
    }

    const files: SourceFile[] = []
    const hash = createHash('sha256').update(JSON.stringify([id, project.name, project.loader, source, target, preview.changes]))
    for (const entry of scan.files.sort((a, b) => a.path < b.path ? -1 : a.path === b.path ? 0 : 1)) {
      check.throwIfAborted()
      const actual = await snapshotFileHash(await scopedFilePath(project.path, entry.path))
      if (actual.size !== entry.bytes) throw new WorkspaceError('CONFLICT', '文件在迁移预览期间改变，请重新预览')
      const plannedText = contents.get(entry.path)
      if (plannedText !== undefined && createHash('sha256').update(plannedText).digest('hex') !== actual.sha256) {
        throw new WorkspaceError('CONFLICT', '构建设置在迁移预览期间改变，请重新预览')
      }
      files.push({ ...entry, sha256: actual.sha256 })
      hash.update(JSON.stringify([entry.path, actual.sha256]))
    }
    preview.revision = hash.digest('hex')
    preview.files = files.length
    preview.bytes = scan.bytes
    preview.javaFiles = files.filter(file => file.path.endsWith('.java')).length
    return { preview, files, updates, apiVersion }
  }

  async preview(id: string, target: MobileFabricVersion, signal?: AbortSignal) {
    const source = await this.workspace.project(id)
    return withProjectMutation(source.path, async () => (await this.plan(id, target, signal)).preview)
  }

  async apply(id: string, target: MobileFabricVersion, revision: string, signal: AbortSignal, phase: (value: string) => void) {
    const source = await this.workspace.project(id)
    return withProjectMutation(source.path, async () => {
      phase('正在核对迁移预览')
      const plan = await this.plan(id, target, signal)
      if (plan.preview.revision !== revision) throw new WorkspaceError('CONFLICT', '项目已改变或预览失效，请重新预览')
      if (await this.projectFiles.freeBytes() < plan.preview.bytes + 128 * MiB) throw Error('可用空间不足，无法创建迁移副本')
      const stagingRoot = path.join(this.workspace.options.root, 'transfers', randomUUID())
      const stage = path.join(stagingRoot, 'content')
      await fs.mkdir(stage, { recursive: true })
      try {
        phase('正在复制源码并应用版本设置')
        for (const entry of plan.files) {
          signal.throwIfAborted()
          // adopt generates the two ModMind manifests for the new project ID.
          if (entry.path === 'modmind.project.json') continue
          const from = await scopedFilePath(source.path, entry.path)
          const destination = await scopedFilePath(stage, entry.path)
          await fs.mkdir(path.dirname(destination), { recursive: true })
          const text = plan.updates.get(entry.path)
          if (text === undefined) {
            await fs.copyFile(from, destination)
            if ((await snapshotFileHash(destination)).sha256 !== entry.sha256) throw new WorkspaceError('CONFLICT', '复制期间源码已改变，请重新预览')
          } else await fs.writeFile(destination, text)
        }
        const label = ` · ${target}`
        const project = await this.workspace.adopt(stage, {
          name: source.name.slice(0, 100 - label.length).trimEnd() + label, namespace: source.namespace, kind: source.kind,
          loader: source.loader, loaderVersion: mobilePluginTarget(source.loader, target)?.loaderVersion ?? mobileFabricTargets[target].loaderVersion,
          minecraftVersion: target, apiVersion: plan.apiVersion
        }, signal)
        return { project, sourceProjectId: id, preview: plan.preview }
      } finally {
        await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined)
      }
    })
  }
}
