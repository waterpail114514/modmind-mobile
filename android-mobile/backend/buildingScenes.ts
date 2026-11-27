import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { PNG } from 'pngjs'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { withProjectMutation } from '../../src/main/projectMutation'
import type { ProjectInfo } from '../../src/shared/types'
import { buildingCaptureSize, buildingDataVersions, buildingLayerPixels, buildingLimits, type Building, type BuildingEdit, type BuildingScene, type BuildingSceneRow } from '../shared/buildingScenes'
import { buildingCell, buildingStateKey, readBuildingSchem, validateBuilding, validateBuildingState, validBuildingInteger, writeBuildingSchem } from './buildingSchem'
import { assertManagedPath } from './filePolicy'
import type { MobileWorkspace } from './workspace'

const documentLimit = 3 * 1024 * 1024
const idPattern = /^[a-f0-9-]{36}$/
const directory = 'structures'
const sceneFile = (id: string) => `${directory}/${id}.modmind.json`
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
type StoredScene = Omit<BuildingScene, 'original' | 'build'> & { build: Building & { original?: { name: string; dataBase64: string } } }
type SceneProject = ProjectInfo & { id: string }
type SceneRequest = { operation: string; sceneId?: string; name?: string; path?: string; revision?: number; edits?: BuildingEdit[]; layer?: number; view?:'camera';dataUrl?:string;format?: 'schem' | 'original'; confirmedLoss?: boolean; confirmed?: boolean }

function sceneName(name: string) {
  const value = name.normalize('NFC').trim()
  if (!value || value.length > 80 || /[\u0000-\u001f]/.test(value)) throw Error('请输入 1–80 个字符的建筑名称')
  return value
}

async function readBounded(file: string, limit: number, failure: string) {
  const handle = await fs.open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw Error(failure)
    const buffer = Buffer.alloc(stat.size + 1)
    let length = 0
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length !== stat.size) throw Error(failure)
    return buffer.subarray(0, stat.size)
  } finally { await handle.close() }
}

function originalBytes(scene: StoredScene) {
  const original = scene.build.original
  if (!original) return undefined
  if (typeof original.name !== 'string' || original.name.length > 180 || typeof original.dataBase64 !== 'string'
    || original.dataBase64.length > Math.ceil(buildingLimits.importBytes / 3) * 4) throw Error('建筑原件超出手机限制或已损坏')
  const bytes = Buffer.from(original.dataBase64, 'base64')
  if (!bytes.length || bytes.length > buildingLimits.importBytes || bytes.toString('base64') !== original.dataBase64) throw Error('建筑原件超出手机限制或已损坏')
  return bytes
}

async function readScene(project: ProjectInfo, id: string, backup = false): Promise<StoredScene> {
  if (!idPattern.test(id)) throw Error('建筑 ID 无效')
  const file = await scopedFilePath(project.path, sceneFile(id) + (backup ? '.bak' : ''))
  const raw = await readBounded(file, documentLimit, '建筑文件太大或已损坏').catch(error => {
    if (error.code === 'ENOENT') throw Error(backup ? '此建筑暂无上一版本' : '当前项目找不到此建筑')
    throw error
  })
  const scene: StoredScene = JSON.parse(raw.toString('utf8'))
  if (!scene || scene.schemaVersion !== 1 || scene.id !== id || !Number.isSafeInteger(scene.revision) || scene.revision < 1
    || typeof scene.name !== 'string' || !Number.isFinite(scene.updatedAt)) throw Error('建筑文档无效')
  sceneName(scene.name)
  validateBuilding(scene.build)
  if (scene.sponge && (!Array.isArray(scene.sponge.offset) || scene.sponge.offset.length !== 3 || !scene.sponge.offset.every(validBuildingInteger)
    || !Array.isArray(scene.sponge.omittedFields) || scene.sponge.omittedFields.length > 32
    || scene.sponge.omittedFields.some(field => typeof field !== 'string' || field.length > 80))) throw Error('建筑格式记录无效')
  return scene
}

function publicScene(scene: StoredScene): BuildingScene {
  const { original, ...build } = scene.build
  const bytes = originalBytes(scene)
  return { ...scene, build, ...(original && bytes ? { original: { name: original.name, size: bytes.length, sha256: hash(bytes) } } : {}) }
}

async function sceneIds(project: ProjectInfo) {
  const file = await scopedFilePath(project.path, directory)
  const entries = await fs.readdir(file, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return entries.filter(entry => entry.isFile() && /^[a-f0-9-]{36}\.modmind\.json$/.test(entry.name)).map(entry => entry.name.slice(0, 36))
}

async function saveScene(project: ProjectInfo, scene: StoredScene, previous?: StoredScene, signal?: AbortSignal) {
  originalBytes(scene)
  const file = await scopedFilePath(project.path, sceneFile(scene.id))
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = await scopedFilePath(project.path, `${directory}/.${randomUUID()}.tmp`)
  const backupTemporary = await scopedFilePath(project.path, `${directory}/.${randomUUID()}.tmp`)
  const bytes = JSON.stringify(scene)
  if (Buffer.byteLength(bytes) > documentLimit) throw Error('建筑文件超过 3 MiB')
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' })
    if (previous) {
      await fs.writeFile(backupTemporary, JSON.stringify(previous), { flag: 'wx' })
      signal?.throwIfAborted()
      await fs.rename(backupTemporary, await scopedFilePath(project.path, sceneFile(scene.id) + '.bak'))
    }
    signal?.throwIfAborted()
    await fs.rename(temporary, file)
    return { scene: publicScene(await readScene(project, scene.id)) }
  } finally {
    await fs.rm(temporary, { force: true })
    await fs.rm(backupTemporary, { force: true })
  }
}

function applyEdits(build: StoredScene['build'], edits: BuildingEdit[]) {
  const blocks = new Map(build.blocks.map(block => [buildingCell(build.size, block.pos), { pos: block.pos, block: build.palette[block.state] }]))
  for (const edit of edits) {
    const cell = buildingCell(build.size, edit.pos)
    if (!edit.block || buildingStateKey(validateBuildingState(edit.block)) === 'minecraft:air') blocks.delete(cell)
    else blocks.set(cell, { pos: edit.pos, block: edit.block })
  }
  const palette: Building['palette'] = []
  const states = new Map<string, number>()
  const next = [...blocks.values()].map(({ pos, block }) => {
    const name = buildingStateKey(block)
    if (!states.has(name)) { states.set(name, palette.length); palette.push(block) }
    return { pos, state: states.get(name)! }
  })
  if (next.length < build.size[0] * build.size[1] * build.size[2] && palette.length >= buildingLimits.states) throw Error('保留空气状态后，建筑最多可使用 255 种方块状态')
  return validateBuilding({ ...build, palette, blocks: next })
}

async function publish(workspace: MobileWorkspace, project: SceneProject, filename: string, bytes: Buffer) {
  const folder = await scopedFilePath(project.path, 'exports')
  await fs.mkdir(folder, { recursive: true })
  const temporary = await fs.mkdtemp(path.join(folder, 'scene-'))
  try {
    const file = path.join(temporary, filename)
    await fs.writeFile(file, bytes, { flag: 'wx' })
    return await workspace.artifact(project.id, file, true)
  } finally { await fs.rm(temporary, { recursive: true, force: true }) }
}

export async function mobileBuildingScene(workspace: MobileWorkspace, project: SceneProject, input: SceneRequest, signal?: AbortSignal) {
  return withProjectMutation(project.path, async () => {
    signal?.throwIfAborted()
    if (input.operation === 'building_scenes') {
      const ids = await sceneIds(project)
      const items: (BuildingSceneRow & { updatedAt?: number })[] = []
      for (const id of ids.slice(0, buildingLimits.scenes)) {
        signal?.throwIfAborted()
        try {
          const { name, revision, updatedAt, build } = await readScene(project, id)
          items.push({ id, name, revision, updatedAt, blocks: build.blocks.length })
        } catch (error) { items.push({ id, name: '无法打开的建筑', error: error instanceof Error ? error.message : '建筑文件无效' }) }
      }
      return { items: items.sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0)), truncated: ids.length > buildingLimits.scenes }
    }
    if (input.operation === 'building_create' || input.operation === 'building_import') {
      if ((await sceneIds(project)).length >= buildingLimits.scenes) throw Error('每个项目最多打开 24 个手机建筑')
      const id = randomUUID(), updatedAt = Date.now()
      if (input.operation === 'building_create') {
        const dataVersion = buildingDataVersions[project.minecraftVersion]
        if (!dataVersion) throw Error('空白建筑支持 Minecraft 1.20.1 和 1.21.1 项目')
        const name = sceneName(input.name!)
        return saveScene(project, { schemaVersion: 1, id, name, revision: 1, updatedAt, build: { name, dataVersion, size: [16, 16, 16], palette: [], blocks: [] } }, undefined, signal)
      }
      const source = assertManagedPath(input.path!)
      if (!/\.schem$/i.test(source)) throw Error('请选择当前项目内的 Sponge Schem v2 文件')
      const sourceName = path.posix.basename(source)
      if (sourceName.length > 180) throw Error('请将 Schem 文件名缩短至 180 个字符以内')
      const bytes = await readBounded(await scopedFilePath(project.path, source), buildingLimits.importBytes, '请选择不超过 1 MiB 的 Schem 文件')
      const { build, sponge } = readBuildingSchem(bytes)
      const name = sceneName(sourceName.replace(/\.schem$/i, '').slice(0, 80) || '导入建筑')
      const omittedFields = sponge.omittedFields.slice(0, 31).map(field => field.slice(0, 80))
      if (sponge.omittedFields.length > 31) omittedFields.push('其他附加字段')
      return saveScene(project, { schemaVersion: 1, id, name, revision: 1, updatedAt, sponge: { ...sponge, omittedFields },
        build: { ...build, name, original: { name: sourceName, dataBase64: bytes.toString('base64') } } }, undefined, signal)
    }

    const scene = await readScene(project, input.sceneId!)
    if (input.operation === 'building_scene') return { scene: publicScene(scene) }
    if (scene.revision !== input.revision) throw Error('建筑版本已变化。请重新打开，当前编辑尚未覆盖')
    if (input.operation === 'building_edit') {
      const build = applyEdits(scene.build, input.edits!)
      return saveScene(project, { ...scene, revision: scene.revision + 1, updatedAt: Date.now(), build }, scene, signal)
    }
    if (input.operation === 'building_restore') {
      if (input.confirmed !== true) throw Error('请确认恢复上一版本')
      const previous = await readScene(project, scene.id, true)
      return saveScene(project, { ...previous, revision: scene.revision + 1, updatedAt: Date.now() }, scene, signal)
    }
    if (input.operation === 'building_capture') {
      if(input.view==='camera'){
        const match=/^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.dataUrl??'');if(!match||match[1].length>1048576)throw Error('场景截图 PNG 无效');const png=PNG.sync.read(Buffer.from(match[1],'base64'));if(png.width!==384||png.height!==384)throw Error('场景截图需为 384×384');const artifact=await publish(workspace,project,'scene-'+scene.id.slice(0,8)+'-r'+scene.revision+'-camera.png',PNG.sync.write(png));return {artifact,sceneId:scene.id,revision:scene.revision,view:'camera',width:384,height:384,gameVerified:false}
      }
      const layer = input.layer!
      if (layer < 0 || layer >= scene.build.size[1]) throw Error('所选图层超出建筑范围')
      const pixels = buildingLayerPixels(scene.build, layer)
      const png = new PNG({ width: buildingCaptureSize, height: buildingCaptureSize })
      png.data = Buffer.from(pixels)
      const artifact = await publish(workspace, project, `scene-${scene.id.slice(0, 8)}-r${scene.revision}-y${layer}.png`, PNG.sync.write(png))
      return { artifact, sceneId: scene.id, revision: scene.revision, layer, width: buildingCaptureSize, height: buildingCaptureSize, view: 'layer', gameVerified: false }
    }
    if (input.operation !== 'building_export') throw Error('建筑操作无效')
    const original = input.format === 'original'
    const omittedFields = scene.sponge?.omittedFields ?? (scene.build.original ? ['原始格式附加数据'] : [])
    if (!original && omittedFields.length && input.confirmedLoss !== true) throw Error(`转换会省略 ${omittedFields.join('、')}，请确认后重试，或导出原件`)
    const bytes = original ? originalBytes(scene) : writeBuildingSchem(scene.build, scene.sponge?.offset ?? [0, 0, 0])
    if (!bytes) throw Error('此建筑没有导入原件')
    const ext = original ? /\.(schem|litematic|nbt)$/i.exec(scene.build.original!.name)?.[1].toLowerCase() ?? 'bin' : 'schem'
    const artifact = await publish(workspace, project, `scene-${scene.id.slice(0, 8)}-${original ? 'original' : `r${scene.revision}`}.${ext}`, bytes)
    return { artifact, sceneId: scene.id, revision: scene.revision, format: original ? 'original' : 'schem-v2', omittedFields: original ? [] : omittedFields, gameVerified: false }
  })
}
