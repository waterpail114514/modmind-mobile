import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { buildBedrockAddon, buildNeteaseArchive, inspectBedrockAddon, inspectNeteaseProject } from '../../src/main/bedrockAddon'
import { withProjectMutation } from '../../src/main/projectMutation'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { mobileAddonTarget } from '../shared/addonTargets'
import { neteaseTargets } from '../../src/shared/addonTargets'
import type { MobileWorkspace } from './workspace'
import type { MobileProjectFiles } from './projectFiles'

const MiB = 1024 * 1024

export async function addonDelivery(workspace: MobileWorkspace, projectFiles: MobileProjectFiles, id: string,
  operation: 'check' | 'package', signal: AbortSignal, phase: (value: string) => void) {
  const project = await workspace.project(id)
  const target = project.kind === 'mod' && mobileAddonTarget(project.loader, project.minecraftVersion)
  if (!target) throw Error('请选择已适配的基岩版或网易版项目')
  const stage = path.join(workspace.options.root, 'transfers', randomUUID())
  let publication: string | undefined
  try {
    await withProjectMutation(project.path, async () => {
      const { files, bytes } = await projectFiles.scan(id, false, { files: 4096, bytes: 32 * MiB, signal })
      if (await projectFiles.freeBytes() < 128 * MiB + bytes * 4) throw Error('可用空间不足，暂时无法准备 Add-On 副本')
      await fs.mkdir(stage)
      phase('正在准备 Add-On 文件')
      for (const { path: relative } of files) {
        if (!/^(?:behavior_pack\/|resource_pack\/|netease\.project\.json$|src\/main\.js$)/.test(relative)) continue
        signal.throwIfAborted()
        const destination = await scopedFilePath(stage, relative)
        await fs.mkdir(path.dirname(destination), { recursive: true })
        await fs.copyFile(await scopedFilePath(project.path, relative), destination)
      }
    })
    const staged = { ...project, path: stage }
    const bedrock = project.loader === 'bedrock'
    phase('正在检查行为包和资源包')
    const validation = await (bedrock ? inspectBedrockAddon : inspectNeteaseProject)(staged)
    if (validation.success) {
      const expected = (bedrock ? project.minecraftVersion
        : neteaseTargets.find(entry => entry.sdk === project.minecraftVersion)!.engine).split('.').map(Number)
      for (const directory of ['behavior_pack', 'resource_pack']) {
        const relative = directory + '/manifest.json'
        const manifest = JSON.parse(await fs.readFile(await scopedFilePath(stage, relative), 'utf8'))
        if (JSON.stringify(manifest.header.min_engine_version) !== JSON.stringify(expected)) {
          validation.logs.push('FAIL  ' + relative + ' 的最低引擎版本须匹配目标 ' + expected.join('.'))
        }
        if (bedrock && directory === 'behavior_pack' && manifest.modules.some((module: { type: string }) => module.type === 'script')
          && !manifest.dependencies?.some((dependency: { module_name?: string; version: string }) =>
            dependency.module_name === '@minecraft/server' && dependency.version === target.apiVersion)) {
          validation.logs.push('FAIL  ' + relative + ' 的 @minecraft/server 须使用 ' + target.apiVersion)
        }
      }
      validation.success = !validation.logs.some(line => line.startsWith('FAIL'))
    }
    signal.throwIfAborted()
    const result = { ...validation, target, gameVerified: false as const }
    if (operation === 'check') return result
    if (!validation.success) throw Error(validation.logs.filter(line => line.startsWith('FAIL')).join('\n'))
    phase(bedrock ? '正在生成 .mcaddon' : '正在生成网易工作台 ZIP')
    const file = await (bedrock ? buildBedrockAddon : buildNeteaseArchive)(staged)
    signal.throwIfAborted()
    const artifact = await withProjectMutation(project.path, async () => {
      const exportsRoot = await scopedFilePath(project.path, 'exports')
      await fs.mkdir(exportsRoot, { recursive: true })
      publication = await fs.mkdtemp(path.join(exportsRoot, 'addon-'))
      const output = path.join(publication, path.basename(file))
      await fs.rename(file, output)
      signal.throwIfAborted()
      return workspace.artifact(id, output, true)
    })
    return { ...result, artifact }
  } finally {
    await fs.rm(stage, { recursive: true, force: true })
    if (publication) await fs.rm(publication, { recursive: true, force: true })
  }
}
