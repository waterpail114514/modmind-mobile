import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
import {strictArchiveFingerprintInfo, strictArchiveRead} from '../../src/main/archiveInspection'
import {parseLoaderDescriptor} from '../../src/main/jarInspection'
import {parsePluginDescriptor} from '../../src/main/serverPluginService'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {platformRelationships} from '../../feature-plugins/publishing/src/main/releaseRelationships'
import {captureBuildSource} from './buildSourceRevision'
import {parseLocalCurseForgeManifest} from './curseForgeLocal'
import {planMrpackDownloads} from './mrpack'
import type {MobileWorkspace} from './workspace'

type Target = 'modrinth' | 'curseforge' | 'github'
const descriptors = {fabric:'fabric.mod.json', quilt:'quilt.mod.json', forge:'META-INF/mods.toml', neoforge:'META-INF/neoforge.mods.toml'} as const
const targetPatterns = {modrinth:/^[a-z\d][a-z\d_-]{0,95}$/i, curseforge:/^[1-9]\d{0,11}$/, github:/^[a-z\d][a-z\d-]{0,38}\/[a-z\d._-]{1,100}$/i}
type Input = {artifactId:string; target:Target; destination:string; version:string; changelog:string}

async function comparePreviousPack(workspace:MobileWorkspace,projectId:string,artifactId:string,entries:Awaited<ReturnType<typeof strictArchiveFingerprintInfo>>,signal?:AbortSignal){
  const history=(await workspace.packExports(projectId)).artifacts
  const position=history.findIndex(item=>item.id===artifactId)
  const previous=position<0?undefined:history[position+1]
  if(!previous||previous.size>256*1024*1024)return []
  const {file}=await workspace.artifactFile(previous.id,projectId)
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(file,{signal}))hash.update(chunk)
  if(hash.digest('hex')!==previous.sha256)return ['前一份本机导出摘要已变化，本次说明仅含当前包内容']
  const old=await strictArchiveFingerprintInfo(file,20000,signal)
  const baseline=new Map(old.map(e=>[e.path,e]))
  const additions:string[]=[],updates:string[]=[]
  for(const entry of entries){
    const earlier=baseline.get(entry.path)
    if(!earlier)additions.push(entry.path)
    else if(earlier.size!==entry.size||earlier.crc32!==entry.crc32)updates.push(entry.path)
    baseline.delete(entry.path)
  }
  const lines=['与本机导出 '+previous.release.version+' 比较']
  for(const [label,paths] of [['新增',additions],['更新',updates],['删除',[...baseline.keys()]]] as const){
    if(paths.length)lines.push(label+' '+paths.length+' 项 · '+paths.slice(0,3).map(p=>p.replace(/[\r\n]/g,' ').slice(0,120)).join('、'))
  }
  if(lines.length===1)lines.push('归档文件清单与上一份相同')
  return lines
}

export async function releasePreflight(workspace: MobileWorkspace, projectId: string, input: Input, signal?: AbortSignal) {
  const project = await workspace.project(projectId)
  const {artifact, file} = await workspace.artifactFile(input.artifactId, projectId)
  const checks: {id:string; passed:boolean; detail:string}[] = []
  const check = (id:string, passed:boolean, detail:string) => checks.push({id, passed, detail})
  check('destination', targetPatterns[input.target].test(input.destination) && !/\/(?:\.|\.\.)$/.test(input.destination), '填写该平台的目标项目 ID 或 GitHub 的 owner/repository')
  check('version', /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/.test(input.version), '填写作品版本号')
  check('changelog', Boolean(input.changelog.trim()), '填写本次发布的改动')
  if (artifact.size > 256 * 1024 * 1024) throw Error('单个发布产物预检上限为 256 MiB')
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(file,{signal})) digest.update(chunk)
  const sha256 = digest.digest('hex')
  check('sha256', sha256 === artifact.sha256, sha256)
  const entries = await strictArchiveFingerprintInfo(file, 20000, signal)
  const names = entries.map(e => e.path)
  const text = async(name:string) => (await strictArchiveRead(file,name,512*1024,20000,signal)).toString('utf8')
  let detectedVersion: string | undefined
  const notes:string[]=[]
  let requiredMods: string[] = []
  try {
    if (artifact.name.endsWith('.jar') && project.kind === 'server-plugin') {
      const name = (['paper-plugin.yml','plugin.yml','velocity-plugin.json'] as const).find(n=>names.includes(n))
      if (!name) throw Error('JAR 缺少插件描述文件')
      const descriptor = parsePluginDescriptor(await text(name),name)
      detectedVersion = descriptor.version
      notes.push('插件入口 '+descriptor.main)
      check('entrypoint', names.includes(descriptor.main.replaceAll('.','/')+'.class'), descriptor.main)
      check('platform', project.loader === 'velocity' ? name === 'velocity-plugin.json' : name !== 'velocity-plugin.json' && (project.loader !== 'folia' || descriptor.foliaSupported), project.loader)
    } else if (artifact.name.endsWith('.jar') && project.kind === 'mod' && Object.hasOwn(descriptors, project.loader)) {
      const loader = project.loader as keyof typeof descriptors
      const descriptor = parseLoaderDescriptor(loader, await text(descriptors[loader]))
      detectedVersion = descriptor.version
      notes.push('模块 '+descriptor.modIds.join('、')+'，包含 '+names.filter(n=>n.endsWith('.class')).length+' 个 Java 类')
      check('identity', descriptor.modIds.includes(project.namespace), descriptor.modIds.join(', '))
      requiredMods = descriptor.dependencies.flatMap(d => d.kind === 'required' && d.modId && !descriptor.modIds.includes(d.modId) ? [d.modId] : [])
      check('bytecode', names.some(n=>n.endsWith('.class')), 'JAR 中的 Java 类')
    } else if (artifact.name.endsWith('.mrpack') && project.kind === 'modpack') {
      const index = JSON.parse(await text('modrinth.index.json'))
      const bytes = entries.reduce((total,e)=>total+e.size,0)
      if(bytes>2*1024**3) throw Error('整合包展开超过 2 GiB')
      planMrpackDownloads(index,names,bytes,2*1024**3)
      detectedVersion = index.versionId
      if(typeof index.summary==='string'&&index.summary.trim())notes.push(index.summary.trim().slice(0,500))
      notes.push('依赖清单中有 '+index.files.length+' 个文件，覆盖目录有 '+names.filter(n=>/^(?:overrides|client-overrides|server-overrides)\//.test(n)&&!n.endsWith('/')).length+' 个文件')
      check('minecraft', index.dependencies?.minecraft === project.minecraftVersion, String(index.dependencies?.minecraft || '缺少游戏版本'))
      const key = ({fabric:'fabric-loader',quilt:'quilt-loader',forge:'forge',neoforge:'neoforge'} as Record<string,string>)[project.loader]
      if (key) check('loader', Boolean(index.dependencies?.[key]), key)
      check('format', input.target !== 'curseforge', 'CurseForge 整合包需要含 manifest.json 的 ZIP')
    } else if (artifact.name.endsWith('.zip') && project.kind === 'modpack' && names.includes('manifest.json')) {
      const manifest = JSON.parse(await text('manifest.json')), pack = parseLocalCurseForgeManifest(manifest)
      if (!pack) throw Error('无效的 CurseForge 整合包清单')
      detectedVersion = manifest.version
      notes.push('已登记 '+pack.state.files.length+' 个平台文件，其中 '+pack.required+' 个为必需')
      check('minecraft',pack.minecraftVersion===project.minecraftVersion && pack.loader===project.loader,pack.loader+' '+pack.minecraftVersion)
      check('format',input.target!=='modrinth','Modrinth 整合包需要 .mrpack')
    } else throw Error('请选择已构建的模组、插件 JAR 或已导出的整合包')
    check('artifactVersion',Boolean(detectedVersion) && detectedVersion === input.version,'产物声明版本 '+(detectedVersion || '缺失'))
  } catch (error) {check('descriptor',false,error instanceof Error?error.message:String(error))}
  if (input.target !== 'github') {
    await scopedFilePath(project.path, 'modmind.relationships.json')
    try {
      const relations = await platformRelationships(project,input.target,requiredMods)
      check('relationships',true,'已核对 '+relations.length+' 条已登记平台关系')
    } catch (error) {check('relationships',false,error instanceof Error?error.message:String(error))}
  }
  const task = workspace.taskList(projectId).tasks.find(t=>t.buildSource?.artifactIds.includes(artifact.id))
  if (task?.buildSource) {
    const current = await captureBuildSource(project.path,signal)
    check('source',task.buildSource.revision===current.revision,'当前源码与本次构建的修订')
  }
  if(project.kind==='modpack'&&artifact.name.endsWith('.mrpack')&&sha256===artifact.sha256&&detectedVersion){
    try{notes.push(...await comparePreviousPack(workspace,projectId,artifact.id,entries,signal))}
    catch{signal?.throwIfAborted();notes.push('前一份本机导出无法读取，本次说明仅含当前包内容')}
  }
  signal?.throwIfAborted()
  const suggestedNotes=detectedVersion&&sha256===artifact.sha256&&!checks.some(c=>!c.passed&&c.id==='descriptor')
    ? ['Minecraft '+project.minecraftVersion+' · '+project.loader+' · '+detectedVersion,...notes].map(s=>'- '+s).join('\n').slice(0,4000):undefined
  return {ready:checks.every(c=>c.passed), scope:'local', target:input.target, artifactId:artifact.id, detectedVersion, sha256, checks,suggestedNotes}
}
