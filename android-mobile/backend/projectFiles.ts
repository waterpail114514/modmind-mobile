import {createReadStream,createWriteStream,promises as fs} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import {Transform,type Readable} from 'node:stream'
import path from 'node:path'
import {randomUUID,createHash} from 'node:crypto'
import yauzl from 'yauzl'
import yazl from 'yazl'
import {parse as parseToml} from 'smol-toml'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {withProjectMutation} from '../../src/main/projectMutation'
import {copySnapshotFilesIncremental,snapshotFileHash} from '../../src/main/snapshotStore'
import {installContentTransaction} from '../../src/main/contentInstallTransaction'
import {createModpackManifest,writeModpackManifest,addModpackFiles,readModpackManifest} from '../../src/main/modpackService'
import {inferDependencyLoader} from '../../src/main/modpackImportService'
import {inferGradleLoader,inferMinecraftVersions,parseGradleProperties} from '../../src/main/existingProjectMetadata'
import {mobileFabricVersions} from '../shared/fabricTargets'
import {mobileJava17ModVersion,mobileManagedJava17Target,mobileModTarget,mobileNeoForgeVersion} from '../shared/modTargets'
import {mobilePluginTarget} from '../shared/serverPlugin'
import {mobileAddonPlatforms, mobileAddonTarget} from '../shared/addonTargets'
import {validateProjectNameInput} from '../../src/shared/projectName'
import type {MobileWorkspace} from './workspace'
import type {Project} from '../src/types'
import {buildSystem} from './mavenBuild'
import type {ProjectInfo} from '../../src/shared/types'
import {assertManagedPath, EDITABLE_TEXT, MANAGED_DIRECTORIES, recoveryFileSupported} from './filePolicy'
import { uploadedLogPath } from '../shared/uploadedLog'
import type {MobileProjectAssets} from './projectAssets'
import { MODULE_SOURCE_LIMIT, portableModules } from './packModules'
import type { ModpackModuleSide } from '../../src/shared/types'
import {fetchMrpackFiles, planMrpackDownloads, recordMrpackSources} from './mrpack'
import {parseLocalCurseForgeManifest} from './curseForgeLocal'
import {writeCurseForgePackState} from '../../src/main/curseForgePackMetadata'
import {readTextSegment,SEGMENT_BYTES} from './largeText'
import {snapshotChanges,snapshotComparisonPageSize,type SnapshotChange,type SnapshotComparisonEntry,type SnapshotComparisonFile,type SnapshotComparisonPage} from '../shared/snapshotComparison'
import {linkExportedPath,linkFileLimit,linkManifestJson,linkMetadataLimit,linkProjectFormat,linkProjectPath,linkProjectRevision,validateLinkProject,type LinkConversation,type LinkFile,type LinkProjectBundle} from './linkProject'

const MiB=1024*1024
const GENERATED=MANAGED_DIRECTORIES
const digest=(value:string)=>createHash('sha256').update(value).digest('hex')
type Entry={name:string;size:number;directory:boolean;source:string}
type Transfer={id:string;name:string;kind:Project['kind'];namespace:string;loader:string;loaderVersion?:string;minecraftVersion:string;buildSystem?:Project['buildSystem'];files:number;bytes:number;archiveBytes:number;skipped:number;prefix:string;createdAt:string;warnings:string[];curseForge?:true;remote?:{files:number;bytes:number;error?:string};link?:{projectId:string;revision:string;conversations:number}}
const linkStateFile='.modmind/link-origin.json'
type RestorePoint={id:string;projectId:string;label:string;createdAt:string;files:number;bytes:number;hashes:Record<string,string>;metadata:any;scope:'editable';tree:string[]}
type SnapshotComparison={projectId:string;snapshotId:string;revision:string;entries:SnapshotComparisonEntry[];checkedAt:number}
const comparisonLifetime=5*60_000

export class MobileProjectFiles {
  importCurseForge?:(stage:string,references:import('../../src/main/curseForgePackMetadata').CurseForgePackReference[],cache:string,signal:AbortSignal,phase:(text:string)=>void)=>Promise<{downloadedFiles:number;unresolvedDependencyCount:number;warnings:string[]}>
  readonly archiveLimit=1024*MiB
  readonly unpackedLimit=2048*MiB
  readonly recoveryLimit:number
  private transfers:string
  private recovery:string
  private sourceNames=new Map<string,string>()
  private automatic=new Map<string,boolean>()
  private comparisons=new Map<string,SnapshotComparison>()
  constructor(private workspace:MobileWorkspace,private assets:MobileProjectAssets,limits:{recoveryBytes?:number}={}){this.recoveryLimit=Math.min(128*MiB,limits.recoveryBytes??128*MiB);this.transfers=path.join(workspace.options.root,'transfers');this.recovery=path.join(workspace.options.root,'recovery')}
  async initialize(){for(const dir of [this.transfers,this.recovery])await fs.mkdir(dir,{recursive:true});for(const name of await fs.readdir(this.transfers)){const file=path.join(this.transfers,name);if(/^snapshot-[a-f0-9-]{36}$/.test(name)){await fs.rm(file,{recursive:true,force:true});continue}if(!/^[a-f0-9-]{36}$/.test(name))continue;if(Date.now()-(await fs.stat(file)).mtimeMs>86400000)await fs.rm(file,{recursive:true,force:true})}for(const name of await fs.readdir(this.recovery))if(/^\.pending-[a-f0-9-]{36}$/.test(name))await fs.rm(path.join(this.recovery,name),{recursive:true,force:true})}
  async freeBytes(){const stat=await fs.statfs(this.workspace.options.root);return stat.bavail*stat.bsize}
  private async automaticEnabled(projectId:string){if(!this.automatic.has(projectId)){const value=await fs.readFile(path.join(this.recovery,'settings.json'),'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return{};throw e});this.automatic.set(projectId,value[projectId]!==false)}return this.automatic.get(projectId)!}
  async setAutomatic(projectId:string,automatic:boolean){await this.workspace.project(projectId);const file=path.join(this.recovery,'settings.json'),value=await fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return{};throw e});value[projectId]=automatic;await fs.writeFile(file,JSON.stringify(value));this.automatic.set(projectId,automatic);return this.recoveryInfo(projectId)}
  async ensureAutomatic(projectId:string){if(await this.automaticEnabled(projectId))await this.snapshot(projectId,'AI 修改前',new AbortController().signal)}
  private async space(bytes:number){if(await this.freeBytes()<bytes+128*MiB)throw Error('手机可用空间不足，请先清理空间；项目尚未修改')}
  private pathName(name:string){const value=name.replaceAll('\\','/');if(!value||value.startsWith('/')||/[\0:\u0001-\u001f]/.test(value)||value.split('/').some(p=>p==='..'||p==='.')||value.length>1024)throw Error('压缩包包含不安全的路径');return value}
  private excluded(name:string){const parts=name.replaceAll('\\','/').split('/');return parts.some(p=>GENERATED.has(p))||['mobile.project.json','modmind-transfer.json','.DS_Store'].includes(parts.at(-1)||'')}
  private async zip(file:string,each:(zip:yauzl.ZipFile,entry:yauzl.Entry)=>Promise<void>){
    await new Promise<void>((resolve,reject)=>{yauzl.open(file,{lazyEntries:true,validateEntrySizes:true},(error,zip)=>{if(error||!zip)return reject(error||Error('无法打开项目压缩包'));let failed=false;const fail=(e:unknown)=>{if(!failed){failed=true;zip.close();reject(e)}};zip.on('error',fail);zip.on('end',resolve);zip.on('entry',(entry:yauzl.Entry)=>{void each(zip,entry).then(()=>{if(!failed)zip.readEntry()}).catch(fail)});zip.readEntry()})})
  }
  private stream(zip:yauzl.ZipFile,entry:yauzl.Entry){return new Promise<Readable>((resolve,reject)=>zip.openReadStream(entry,(e,s)=>e||!s?reject(e||Error('读取压缩包失败')):resolve(s)))}
  private async entries(file:string){
    const result:Entry[]=[],names=new Set<string>();let total=0,count=0,skipped=0
    await this.zip(file,async(_zip,entry)=>{if(++count>50000)throw Error('压缩包文件数超过 50000');const name=this.pathName(entry.fileName),mode=(entry.externalFileAttributes>>>16)&0o170000;if(mode!==0&&mode!==0o100000&&mode!==0o040000)throw Error('项目压缩包不能包含符号链接或特殊文件');const key=name.replace(/\/$/,'').toLocaleLowerCase();if(names.has(key))throw Error('压缩包存在重名路径');names.add(key);if(entry.isEncrypted())throw Error('不支持加密的项目压缩包');if(this.excluded(name)){skipped++;return}if(entry.uncompressedSize>512*MiB)throw Error('压缩包单文件超过 512 MiB');total+=entry.uncompressedSize;if(total>this.unpackedLimit)throw Error('项目展开后超过 2 GiB');result.push({name,size:entry.uncompressedSize,directory:name.endsWith('/'),source:entry.fileName})})
    return {entries:result,total,skipped}
  }
  private async smallJson(file:string,name:string,limit=MiB){let value:any=null;await this.zip(file,async(zip,e)=>{if(e.fileName!==name)return;if(e.uncompressedSize>limit)throw Error('项目描述文件过大');const chunks:Buffer[]=[];for await(const chunk of await this.stream(zip,e))chunks.push(chunk as Buffer);value=JSON.parse(Buffer.concat(chunks).toString('utf8'))});return value}
  private async linkManifest(file:string, entries:Awaited<ReturnType<MobileProjectFiles['entries']>>):Promise<LinkProjectBundle|undefined>{
    if(entries.entries[0]?.name!=='handoff.json'||!entries.entries.some(entry=>entry.name==='project/modmind.project.json'))return
    const manifest=validateLinkProject(await this.smallJson(file,'handoff.json',linkMetadataLimit))
    const expected=new Map(manifest.files.map(entry=>['project/'+entry.path,entry.sizeBytes]))
    for(const entry of entries.entries.slice(1)){
      if(entry.directory||expected.get(entry.name)!==entry.size)throw Error('工程交接包包含未声明文件或体积不一致')
      expected.delete(entry.name)
    }
    if(expected.size||entries.skipped)throw Error('工程交接包缺少声明的文件或含保留目录')
    const project=await this.smallJson(file,'project/modmind.project.json')
    if(project?.projectId!==manifest.projectId)throw Error('工程标识与交接清单不一致')
    return manifest
  }
  private async gradleMetadata(file:string,prefix:string,tomlDescriptor?:string) {
    const metadata: Array<{path:string;content:string}> = []
    const wanted = new Set(['gradle.properties','build.gradle','build.gradle.kts','pom.xml'])
    if(tomlDescriptor)wanted.add(tomlDescriptor)
    await this.zip(file,async(zip,entry)=>{
      if (!entry.fileName.startsWith(prefix)) return
      const relative = entry.fileName.slice(prefix.length)
      if (!wanted.has(relative) || entry.uncompressedSize > 256 * 1024) return
      const chunks:Buffer[]=[]
      for await(const chunk of await this.stream(zip,entry)) chunks.push(chunk as Buffer)
      metadata.push({path:relative,content:Buffer.concat(chunks).toString('utf8')})
    })
    return metadata
  }
  async receive(input:Readable,name:string){
    if(!/\.(zip|mrpack)$/i.test(name))throw Error('请选择 ZIP 项目或 mrpack 整合包')
    if((await fs.readdir(this.transfers)).length>=8)throw Error('待导入项目过多，请先完成或取消之前的导入')
    const id=randomUUID(),dir=path.join(this.transfers,id);await fs.mkdir(dir);let bytes=0
    try{await this.space(16*MiB);await pipeline(input,new Transform({transform:(chunk,_enc,cb)=>{bytes+=chunk.length;cb(bytes>this.archiveLimit?Error('项目压缩包超过 1 GiB'):null,chunk)}}),createWriteStream(path.join(dir,'source.zip'),{flags:'wx'}));return await this.inspect(id,name)}catch(e){await fs.rm(dir,{recursive:true,force:true});throw e}
  }
  private async ticket(id:string){if(!/^[a-f0-9-]{36}$/.test(id))throw Error('导入记录无效');return path.join(this.transfers,id)}
  async inspect(id:string,name?:string):Promise<Transfer>{
    const dir=await this.ticket(id),file=path.join(dir,'source.zip');if(!name)return JSON.parse(await fs.readFile(path.join(dir,'transfer.json'),'utf8'))
    const found=await this.entries(file),link=await this.linkManifest(file,found)
    const files=found.entries.filter(e=>!e.directory&&(!link||e.name.startsWith('project/'))),roots=new Set(files.map(e=>e.name.split('/')[0]));const prefix=roots.size===1&&files.every(e=>e.name.includes('/'))?[...roots][0]+'/':''
    const names=files.map(e=>e.name.slice(prefix.length)),description=await this.smallJson(file,prefix+'modmind.project.json')||{},mobile=await this.smallJson(file,prefix+'modmind-transfer.json')||{}
    const pack=await this.smallJson(file,prefix+'modmind.pack.json'),mrpack=await this.smallJson(file,prefix+'modrinth.index.json')
    if (/\.mrpack$/i.test(name) && (!mrpack || prefix || mrpack.formatVersion !== 1 || mrpack.game !== 'minecraft' || !Array.isArray(mrpack.files))) {
      throw Error('缺少有效的 Modrinth 整合包清单')
    }
    const curseForge = !pack && !mrpack && !description.kind && names.includes('manifest.json')
      ? parseLocalCurseForgeManifest(await this.smallJson(file,prefix+'manifest.json').catch(() => null)) : null
    const instance=names.includes('mmc-pack.json')?await this.smallJson(file,prefix+'mmc-pack.json'):undefined
    const components=Array.isArray(instance?.components)?instance.components.slice(0,128):[]
    const instanceGame=components.find((v:any)=>v.uid==='net.minecraft')?.version
    const instanceLoader=components.find((v:any)=>['net.fabricmc.fabric-loader','org.quiltmc.quilt-loader','net.minecraftforge','net.neoforged'].includes(v.uid))
    const instancePlatform=({'net.fabricmc.fabric-loader':'fabric','org.quiltmc.quilt-loader':'quilt','net.minecraftforge':'forge','net.neoforged':'neoforge'} as Record<string,string>)[instanceLoader?.uid]
    if(instance&&!instancePlatform)throw Error('此实例未声明手机已适配的模组加载器，请先在启动器中确认目标')
    const pluginDescriptor = ['src/main/resources/paper-plugin.yml','src/main/resources/plugin.yml','src/main/resources/velocity-plugin.json'].find(name=>names.includes(name))
    const packProject=pack||mrpack||curseForge||instance||description.kind==='modpack'||names.some(n=>n.startsWith('mods/'))
    const system=packProject?undefined:buildSystem(names)
    const descriptor = ['src/main/resources/quilt.mod.json','src/main/resources/META-INF/neoforge.mods.toml','src/main/resources/META-INF/mods.toml','src/main/resources/fabric.mod.json'].find(name => names.includes(name))
    const tomlDescriptor = descriptor?.endsWith('.toml') ? descriptor : undefined
    const gradle = system==='gradle'||system==='maven' ? await this.gradleMetadata(file,prefix,tomlDescriptor??pluginDescriptor) : []
    const velocityVersion=gradle.filter(row=>['build.gradle','build.gradle.kts','pom.xml'].includes(row.path)).map(row=>row.content.match(/(?:com\.velocitypowered:velocity-api:|<artifactId>\s*velocity-api\s*<\/artifactId>\s*<version>\s*)(\d+\.\d+\.\d+(?:-SNAPSHOT)?)/)?.[1]).find(Boolean)
    const declaredLoader=description.loader||mobile.project?.loader
    const velocity=pluginDescriptor?pluginDescriptor.endsWith('/velocity-plugin.json'):!descriptor&&(declaredLoader==='velocity'||!declaredLoader&&Boolean(velocityVersion))
    const kind:Transfer['kind']=packProject?'modpack':pluginDescriptor||velocity?'server-plugin':'mod'
    const addonLoader = kind === 'mod' && mobileAddonPlatforms.find(loader => loader === (description.loader || mobile.project?.loader))
    if (addonLoader && (!mobileAddonTarget(addonLoader, description.minecraftVersion || mobile.project?.minecraftVersion)
      || !['behavior_pack/manifest.json', 'resource_pack/manifest.json', ...(addonLoader === 'bedrock' ? [] : ['netease.project.json'])].every(name => names.includes(name)))) {
      throw Error('Add-On 源码包缺少清单或声明了当前未适配的目标版本')
    }
    if(kind!=='modpack'&&!system&&!addonLoader)throw Error('归档中未找到 Java 构建文件或带目标声明的 Add-On 源码')
    const alternate=system==='gradle'||addonLoader?undefined:system
    const fabric=await this.smallJson(file,prefix+'src/main/resources/fabric.mod.json')
    const toml = tomlDescriptor ? gradle.find(entry=>entry.path===tomlDescriptor) : undefined
    const buildMetadata = toml ? gradle.filter(entry=>entry!==toml) : gradle
    const properties = parseGradleProperties(buildMetadata.find(file=>file.path==='gradle.properties')?.content ?? '')
    let tomlId:string|undefined
    if(toml){
      try{
        const {mods}=parseToml(toml.content)
        const mod=Array.isArray(mods)&&mods.length===1?mods[0]:undefined
        if(mod&&typeof mod==='object'&&'modId' in mod&&typeof mod.modId==='string')tomlId=mod.modId==='${mod_id}'?properties.mod_id:mod.modId
      }catch{ /* Invalid descriptor remains available as source; infer only explicit build metadata. */ }
    }
    const quilt = descriptor === 'src/main/resources/quilt.mod.json' ? await this.smallJson(file,prefix+descriptor) : null
    const quiltId = typeof quilt?.quilt_loader?.id === 'string' ? quilt.quilt_loader.id : undefined
    const detected = system === 'gradle' ? inferGradleLoader(buildMetadata, descriptor) : undefined
    const detectedVersions = inferMinecraftVersions(quilt && descriptor ? [...buildMetadata,{path:descriptor,content:JSON.stringify(quilt)}] : buildMetadata)
    const descriptorVersions = toml ? inferMinecraftVersions([toml]) : []
    const declaredMinecraft = description.minecraftVersion || mobile.project?.minecraftVersion || (typeof instanceGame==='string'&&/^\d[\w.+-]{0,39}$/.test(instanceGame)?instanceGame:undefined)
    const pinnedFabric = typeof fabric?.depends?.minecraft === 'string' && /^\d+\.\d+(?:\.\d+)?$/.test(fabric.depends.minecraft) ? fabric.depends.minecraft : undefined
    const modrinthLoader = inferDependencyLoader(mrpack?.dependencies)
    const pluginBuildText = kind === 'server-plugin' ? buildMetadata.filter(row=>row.path!==pluginDescriptor).map(row=>row.content).join('\n') : ''
    const pluginLoader = velocity?'velocity':/(?:dev\.folia:folia-api|<artifactId>\s*folia-api\s*<\/artifactId>)/.test(pluginBuildText) ? 'folia'
      : /(?:io\.papermc\.paper:paper-api|<artifactId>\s*paper-api\s*<\/artifactId>)/.test(pluginBuildText) ? 'paper'
      : /(?:org\.spigotmc:spigot-api|<artifactId>\s*spigot-api\s*<\/artifactId>)/.test(pluginBuildText) ? 'spigot' : undefined
    const loader=String(kind==='server-plugin' ? pluginLoader||description.loader||mobile.project?.loader||(pluginDescriptor?.endsWith('/paper-plugin.yml')?'paper':'')
      : addonLoader||(detected && detected.loader!=='fabric' ? detected.loader : undefined)||description.loader||mobile.project?.loader||modrinthLoader.loader||curseForge?.loader||instancePlatform||alternate||detected?.loader||'fabric')
    const forgeFamily = loader==='forge'||loader==='neoforge'
    const explicitLoaderVersions = [description,mobile.project].map(metadata=>!metadata?.loader||metadata.loader===loader?metadata?.loaderVersion:undefined)
    const buildLoaderVersion = loader==='fabric' ? properties.loader_version ?? properties.fabric_loader_version
      : detected?.loaderVersion ?? (forgeFamily ? properties.loader_version : undefined)
    const loaderVersionPattern = forgeFamily ? /^\d+(?:\.\d+)+(?:-[0-9A-Za-z]+(?:[._-][0-9A-Za-z]+)*)?$/ : /^[a-zA-Z0-9][\w.+-]{0,79}$/
    const loaderVersion = [...(forgeFamily ? [...explicitLoaderVersions,buildLoaderVersion] : [buildLoaderVersion,description.loaderVersion,mobile.project?.loaderVersion]), modrinthLoader.loader === loader ? modrinthLoader.loaderVersion : undefined, curseForge?.loaderVersion]
      .concat(instanceLoader?.version).find(value => typeof value === 'string' && value.length <= 80 && loaderVersionPattern.test(value))
    const pluginMinecraft = pluginBuildText.match(/(?:paper-api|spigot-api|folia-api)(?::|\s*<\/artifactId>\s*<version>\s*)(\d+\.\d+(?:\.\d+)?)-R0\./)?.[1]
    const minecraftVersion=String(kind==='server-plugin' ? (velocity?velocityVersion:pluginMinecraft)||declaredMinecraft||'未指定' : system==='gradle'&&!addonLoader
      ? detectedVersions.length===1 ? detectedVersions[0] : detectedVersions.length>1 ? '未指定' : declaredMinecraft||pinnedFabric||(descriptorVersions.length===1?descriptorVersions[0]:'未指定')
      : declaredMinecraft||mrpack?.dependencies?.minecraft||curseForge?.minecraftVersion||(alternate?'未指定':'1.21.1'))
    const namespace=String(description.namespace||mobile.project?.namespace||quiltId||fabric?.id||tomlId||'imported_'+id.slice(0,8)).replace(/[^a-z0-9_]/g,'_').slice(0,48)
    const warnings:string[]=[]
    if(kind==='server-plugin') {
      if (!mobilePluginTarget(loader,minecraftVersion)||system!=='gradle'&&system!=='maven')throw Error('请选择声明已适配 Paper、Spigot、Folia 或 Velocity 目标的 Gradle / Maven 插件工程')
      warnings.push('已识别服务端插件。构建依赖须可用，目标核心行为需单独测试')
    }
    else if(alternate==='maven')warnings.push('检测到 Maven，可检查 POM 并构建单项目 JAR')
    else if(alternate)warnings.push(`检测到 ${alternate}，可编辑源码和查看构建预检`)
    else if(system==='gradle'&&mobileManagedJava17Target(loader,minecraftVersion))warnings.push(`保留导入的 ${loader==='quilt'?'Quilt':'Forge'} 构建设置。手机受管构建使用 JDK 21，并保留 Java 17 编译目标`)
    else if(system==='gradle'&&loader==='neoforge'&&minecraftVersion===mobileNeoForgeVersion)warnings.push('保留导入的 NeoForge 构建设置。手机受管构建使用 Java 21，首次需要联网准备 Minecraft 编译依赖')
    else if(system==='gradle'&&!mobileModTarget(loader,minecraftVersion))warnings.push(`此项目可编辑，手机模组 Gradle 构建支持 Fabric ${mobileFabricVersions.join(' / ')}、受管 Quilt 和 Forge ${mobileJava17ModVersion}、NeoForge ${mobileNeoForgeVersion}`)
    if (detectedVersions.length>1) warnings.push(`Gradle 声明了不同的 Minecraft 版本（${detectedVersions.join('、')}），导入后可编辑源码`)
    else if (detectedVersions.length===1 && declaredMinecraft && declaredMinecraft!==detectedVersions[0]) warnings.push(`项目描述记录 ${declaredMinecraft}，构建目标采用 Gradle 声明的 ${detectedVersions[0]}`)
    if(Array.isArray(pack?.modules)&&pack.modules.length){
      const sourcePaths=new Set(names)
      const missing=portableModules(pack.modules).filter(module=>!sourcePaths.has(module.path+'/build.gradle')&&!sourcePaths.has(module.path+'/build.gradle.kts')).length
      if(missing)warnings.push(missing+' 个自制模块缺少项目内源码，导入后可补入同标识项目')
    }
    let remote:Transfer['remote']
    if (curseForge?.required){warnings.push(`本次只导入本地文件，还有 ${curseForge.required} 个必需的 CurseForge 文件待获取并校验`);remote={files:curseForge.required,bytes:0}}
    if(Array.isArray(mrpack?.files) && mrpack.files.length){
      warnings.push('本次只导入本地文件，还有 '+mrpack.files.length+' 个清单文件需要另行获取')
      try {
        const plan = planMrpackDownloads(mrpack, names, found.total, this.unpackedLimit)
        remote = {files:plan.files.length,bytes:plan.bytes}
      } catch (error) {
        remote = {files:0,bytes:0,error:error instanceof Error ? error.message : String(error)}
      }
    }
    const output = alternate === 'maven' ? files.filter(entry => entry.name.startsWith(prefix + 'target/')) : []
    const value:Transfer={id,name:validateProjectNameInput(String(description.name||mobile.project?.name||mrpack?.name||curseForge?.name||name.replace(/\.(zip|mrpack)$/i,''))),kind,namespace:/^[a-z]/.test(namespace)?namespace:'project_'+id.slice(0,8),loader,loaderVersion,minecraftVersion,...(alternate?{buildSystem:alternate}:{}),files:files.length-output.length,bytes:found.total-output.reduce((sum,entry)=>sum+entry.size,0),archiveBytes:(await fs.stat(file)).size,skipped:found.skipped+output.length,prefix,createdAt:new Date().toISOString(),warnings,remote,...(curseForge ? {curseForge:true} : {})}
    if(link){value.link={projectId:link.projectId,revision:link.revision,conversations:link.conversations.length};warnings.push('交接包将导入为新副本，保留本机现有工程')}
    await this.space(value.bytes);await fs.writeFile(path.join(dir,'transfer.json'),JSON.stringify(value));return value
  }
  async discard(id:string){
    const dir=await this.ticket(id)
    return withProjectMutation(dir,async()=>{await fs.rm(dir,{recursive:true,force:true});return {removed:true}})
  }
  async commit(id:string,name:string|undefined,signal:AbortSignal,phase:(text:string)=>void,online=false,importChats?:(projectId:string,chats:LinkConversation[])=>Promise<number>){
    const dir = await this.ticket(id)
    return withProjectMutation(dir, async () => {
      const published = (await this.workspace.list()).projects.find(project => project.id === id)
      if (published) {
        const manifest = published.kind === 'modpack' ? await readModpackManifest(await this.workspace.project(id)) : undefined
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
        return {project:published,alreadyImported:true,unresolvedDependencies:manifest?.source?.unresolvedDependencies ?? 0}
      }
      const info = await this.inspect(id)
      const file = path.join(dir, 'source.zip')
      const stage = path.join(dir, 'content')
      const cache = path.join(dir, 'downloads')
      try {
        signal.throwIfAborted()
        const now = new Date()
        await fs.utimes(dir, now, now)
        const found = await this.entries(file)
        const link = info.link ? await this.linkManifest(file, found) : undefined
        if (info.link && (!link || link.revision !== info.link.revision || link.projectId !== info.link.projectId)) throw Error('工程交接清单在预览后发生变化')
        const digests = new Map(link?.files.map(item => [item.path, item.sha256]))
        const index = await this.smallJson(file, info.prefix + 'modrinth.index.json')
        const curseForge = info.curseForge ? parseLocalCurseForgeManifest(await this.smallJson(file, info.prefix + 'manifest.json')) : null
        if (info.curseForge && !curseForge) throw Error('缺少有效的 CurseForge 整合包清单')
        if(curseForge&&online&&!this.importCurseForge)throw Error('CurseForge 精确文件服务未就绪')
        const plan = online && index ? planMrpackDownloads(index, found.entries.filter(entry => !entry.directory).map(entry => entry.name.slice(info.prefix.length)), found.total, this.unpackedLimit) : undefined
        await this.space(found.total)
        await fs.rm(stage, { recursive: true, force: true })
        await fs.mkdir(stage)
        const selected = new Map(found.entries.map(entry => [entry.source, entry]))
        let done = 0
        await this.zip(file, async (archive, entry) => {
          signal.throwIfAborted()
          const item = selected.get(entry.fileName)
          const relative = item?.name.slice(info.prefix.length)
          if (!item || !relative || link && !item.name.startsWith('project/') || info.buildSystem === 'maven' && relative.startsWith('target/')) return
          const target = await scopedFilePath(stage, relative)
          if (item.directory) {
            await fs.mkdir(target, { recursive: true })
            return
          }
          await fs.mkdir(path.dirname(target), { recursive: true })
          let size = 0
          const expectedHash = digests.get(relative)
          const hash = expectedHash ? createHash('sha256') : undefined
          const bounded = new Transform({
            transform(chunk, _encoding, callback) {
              size += chunk.length
              hash?.update(chunk)
              callback(size > item.size ? Error('压缩包解压体积不匹配') : null, chunk)
            }
          })
          await pipeline(await this.stream(archive, entry), bounded, createWriteStream(target, { flags: 'wx' }), { signal })
          if(hash&&hash.digest('hex')!==expectedHash)throw Error('工程交接文件校验失败：'+relative)
          phase('正在导入 ' + (++done) + ' / ' + info.files)
        })
        if (plan) {
          await fetchMrpackFiles(plan, cache, stage, signal, bytes => this.space(bytes), phase)
          await recordMrpackSources(stage,{formatVersion:index.formatVersion,game:index.game,files:plan.files.map(file=>({path:file.path,hashes:file.hashes,env:file.env,fileSize:file.size,downloads:file.sources.map(source=>source.url)}))})
        }
        let curseForgeResult:{downloadedFiles:number;unresolvedDependencyCount:number;warnings:string[]}|undefined
        if (curseForge) {
          if (curseForge.overrides !== 'overrides') {
            const sourceFolder = path.join(stage, curseForge.overrides)
            const sourceStat = await fs.stat(sourceFolder).catch(error => { if (error.code !== 'ENOENT') throw error })
            if (sourceStat) {
              const target = path.join(stage, 'overrides')
              const collision = curseForge.overrides.toLowerCase() !== 'overrides' && found.entries.some(entry => /^overrides(?:\/|$)/i.test(entry.name.slice(info.prefix.length)))
              if (!sourceStat.isDirectory() || collision) throw Error('CurseForge 清单的覆盖目录与归档内容冲突')
              await fs.rename(sourceFolder,target)
            }
          }
          await writeCurseForgePackState(stage,curseForge.state)
          if(online)curseForgeResult=await this.importCurseForge!(stage,curseForge.state.files,cache,signal,phase)
        }
        const source = index ? {
          format: 'modrinth' as const,
          layout: 'workspace' as const,
          importedAt: new Date().toISOString(),
          unresolvedDependencies: plan ? 0 : Array.isArray(index.files) ? index.files.length : undefined
        } : curseForge ? {format:'curseforge' as const,layout:'workspace' as const,importedAt:new Date().toISOString(),unresolvedDependencies:curseForgeResult?.unresolvedDependencyCount??curseForge.required} : undefined
        signal.throwIfAborted()
        if(link){
          await fs.mkdir(path.join(stage,'.modmind'),{recursive:true})
          const source=await this.smallJson(file,'project/modmind.project.json',128*1024)
          const metadata=Object.fromEntries(['createdAt','studioId','studioName','studioValues','namespaceSource','qslVersion','javaVersion','toolDataDirectory','projectVersion','apiVersion','loaderVersion']
            .filter(key=>Object.hasOwn(source,key)).map(key=>[key,source[key]]))
          await fs.writeFile(path.join(stage,linkStateFile),JSON.stringify({projectId:link.projectId,revision:link.revision,metadata}),{flag:'wx'})
        }
        const project = await this.workspace.adopt(stage, { ...info, name: name || info.name, source },signal)
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
        const warnings = (plan||curseForgeResult ? info.warnings.filter(warning => !warning.startsWith('本次只导入本地文件')) : info.warnings).concat(curseForgeResult?.warnings??[])
        if(link?.conversations.length){
          const imported=await importChats?.(project.id,link.conversations).catch(()=>0)??0
          if(imported!==link.conversations.length)warnings.push('已导入工程，部分交接对话未恢复')
        }
        return { project, warnings, files: done + (plan?.files.length ?? 0), unresolvedDependencies: source?.unresolvedDependencies ?? 0 }
      } catch (error) {
        await Promise.all([stage, ...(signal.aborted ? [cache] : [])].map(folder => fs.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })))
        throw error
      }
    })
  }
  async scan(projectId:string,editable=false,limits?:{files:number;bytes:number;signal:AbortSignal}){const project=await this.workspace.project(projectId),files:Array<{path:string;bytes:number}>=[];let bytes=0
    const walk=async(folder:string,relative='')=>{for(const e of await fs.readdir(folder,{withFileTypes:true})){limits?.signal.throwIfAborted();const rel=relative?relative+'/'+e.name:e.name;if(this.excluded(rel)||e.isSymbolicLink()||project.buildSystem==='maven'&&rel==='target')continue;if(e.isDirectory()){await walk(path.join(folder,e.name),rel);continue}if(!e.isFile()||editable&&!recoveryFileSupported(e.name))continue;const stat=await fs.stat(path.join(folder,e.name));if(editable&&stat.size>4*MiB)throw Error('可编辑文件 '+rel+' 超过 4 MiB，无法创建轻量恢复点；可主动导出完整项目');bytes+=stat.size;if(limits&&(files.length>=limits.files||bytes>limits.bytes))throw Error('单个模块最多复制 4096 个文件或 64 MiB 源码');if(files.length>=50000||bytes>this.unpackedLimit)throw Error('项目超过当前归档容量');files.push({path:rel,bytes:stat.size})}}
    await walk(project.path);return {project,files,bytes}
  }
  async copyModule(packId: string, sourceId: string, side: ModpackModuleSide, signal: AbortSignal, phase: (value: string) => void) {
    const source = await this.workspace.project(sourceId)
    if (source.kind !== 'mod') throw Error('请选择本机已有的模组项目')
    return this.workspace.addModule(packId, { name: source.name, namespace: source.namespace, side }, (stage, pack) =>
      withProjectMutation(source.path, async () => {
        if (source.loader !== pack.loader || source.minecraftVersion !== pack.minecraftVersion) throw Error('模组项目的加载器和游戏版本须与整合包一致')
        const { files, bytes } = await this.scan(sourceId,false,{files:4096,bytes:MODULE_SOURCE_LIMIT,signal})
        if (!files.some(file => /^build\.gradle(?:\.kts)?$/.test(file.path))) throw Error('模组项目缺少 Gradle 构建源码')
        await this.space(bytes)
        phase('正在复制模块源码')
        for (const entry of files) {
          signal.throwIfAborted()
          const from = await scopedFilePath(source.path, entry.path)
          const to = await scopedFilePath(stage, entry.path)
          await fs.mkdir(path.dirname(to), { recursive: true })
          await fs.copyFile(from, to)
        }
        signal.throwIfAborted()
        return source
      }))
  }
  async export(projectId:string,signal:AbortSignal,phase:(text:string)=>void){const {project,files,bytes}=await this.scan(projectId);await this.space(bytes*2);const output=path.join(project.path,'exports',project.namespace+'-source.zip');await fs.mkdir(path.dirname(output),{recursive:true});const zip=new yazl.ZipFile();for(const entry of files){signal.throwIfAborted();zip.addFile(await scopedFilePath(project.path,entry.path),entry.path)}zip.addBuffer(Buffer.from(JSON.stringify({format:'modmind-source',version:1,project:{name:project.name,namespace:project.namespace,kind:project.kind,loader:project.loader,minecraftVersion:project.minecraftVersion}})),'modmind-transfer.json');zip.end();phase('正在打包 '+files.length+' 个文件');try{await pipeline(zip.outputStream,createWriteStream(output),{signal});return await this.workspace.artifact(projectId,output,true)}catch(e){await fs.rm(output,{force:true});throw e}}
  async linkOrigin(projectId:string):Promise<{projectId:string;revision:string;metadata?:Record<string,unknown>}|null>{
    const project=await this.workspace.project(projectId)
    const file=await scopedFilePath(project.path,linkStateFile)
    return fs.readFile(file,'utf8').then(JSON.parse).catch((error:NodeJS.ErrnoException)=>{
      if(error.code==='ENOENT')return null
      throw error
    })
  }
  async exportLink(projectId:string,conversations:LinkConversation[],signal:AbortSignal,phase:(text:string)=>void){
    const current=await this.workspace.project(projectId)
    return withProjectMutation(current.path,async()=>{
      const {project,files}=await this.scan(projectId,false,{files:linkFileLimit,bytes:this.unpackedLimit,signal})
      const origin=await this.linkOrigin(projectId)
      const logicalId=origin?.projectId??project.id
      const portable={apiVersion:project.apiVersion,kind:project.kind,loader:project.loader,loaderVersion:project.loaderVersion,
        minecraftVersion:project.minecraftVersion,name:project.name,namespace:project.namespace,
        projectId:logicalId,projectVersion:project.projectVersion??'1.0.0',createdAt:project.createdAt}
      const previous=origin?.metadata
      const retained=previous?{...previous,kind:project.kind,name:project.name,namespace:project.namespace,loader:project.loader,
        minecraftVersion:project.minecraftVersion,projectId:logicalId,...(project.projectVersion?{projectVersion:project.projectVersion}:{})}:portable
      const projectBytes=Buffer.from(linkManifestJson(retained))
      const manifestFiles:LinkFile[]=[{path:'modmind.project.json',sizeBytes:projectBytes.length,sha256:digest(projectBytes.toString('utf8'))}]
      const keys=new Set(['modmind.project.json'])
      phase('正在核对工程文件')
      for(const file of files){
        if(file.path==='modmind.project.json'||!linkExportedPath(file.path))continue
        signal.throwIfAborted()
        const key=file.path.normalize('NFC').toLowerCase()
        if(!linkProjectPath(file.path)||keys.has(key))throw Error('工程含有跨平台不兼容的文件名')
        keys.add(key)
        const verified=await snapshotFileHash(await scopedFilePath(project.path,file.path))
        manifestFiles.push({path:file.path,sizeBytes:verified.size,sha256:verified.sha256})
      }
      const sizeBytes=manifestFiles.reduce((total,file)=>total+file.sizeBytes,0)
      const manifest=validateLinkProject({format:linkProjectFormat,projectId:logicalId,baseRevision:origin?.revision??null,
        revision:linkProjectRevision(manifestFiles),sizeBytes,files:manifestFiles,conversations})
      const metadata=Buffer.from(JSON.stringify(manifest))
      if(metadata.length>linkMetadataLimit)throw Error('交接清单过大，请减少所选对话')
      await this.space(sizeBytes+metadata.length)
      const folder=await scopedFilePath(project.path,'exports/'+randomUUID())
      await fs.mkdir(folder,{recursive:true})
      const output=path.join(folder,project.namespace+'-handoff.zip')
      const zip=new yazl.ZipFile()
      zip.addBuffer(metadata,'handoff.json')
      zip.addBuffer(projectBytes,'project/modmind.project.json')
      for(const file of manifest.files){
        if(file.path==='modmind.project.json')continue
        zip.addReadStreamLazy('project/'+file.path,{size:file.sizeBytes},callback=>{
          void scopedFilePath(project.path,file.path).then(target=>{
            const hash=createHash('sha256')
            let bytes=0
            const stream=new Transform({
              transform(chunk,_encoding,done){bytes+=chunk.length;hash.update(chunk);done(bytes>file.sizeBytes?Error('打包时工程文件已变化'):null,chunk)},
              flush(done){done(bytes===file.sizeBytes&&hash.digest('hex')===file.sha256?null:Error('打包时工程文件已变化'))}
            })
            callback(null,stream)
            void pipeline(createReadStream(target),stream,{signal}).catch(error=>stream.destroy(error))
          },error=>callback(error,null as unknown as Readable))
        })
      }
      const outputStream=zip.outputStream as Readable
      zip.on('error',error=>outputStream.destroy(error))
      const completed=pipeline(outputStream,createWriteStream(output,{flags:'wx'}),{signal})
      zip.end()
      phase('正在打包工程与所选对话')
      try{await completed;return await this.workspace.artifact(projectId,output,true)}
      finally{await fs.rm(folder,{recursive:true,force:true})}
    })
  }
  private async points():Promise<RestorePoint[]>{const result:RestorePoint[]=[];for(const name of await fs.readdir(this.recovery)){if(!/^[a-f0-9-]{36}$/.test(name))continue;const p=await fs.readFile(path.join(this.recovery,name,'point.json'),'utf8').then(JSON.parse).catch(()=>null);if(p?.id===name)result.push(p)}return result.sort((a,b)=>b.createdAt.localeCompare(a.createdAt))}
  // Recovery objects deliberately share inodes. Only this private store permits
  // those hard links; live project paths continue using scopedFilePath.
  private async recoveryFile(id:string,relative:string){
    const parts=this.pathName(relative).split('/')
    if(!/^[a-f0-9-]{36}$/.test(id)||parts.some(part=>!part)||!recoveryFileSupported(relative)||this.excluded(relative))throw Error('恢复点无效')
    let target=this.recovery
    for(const part of [id,'files',...parts]){
      target=path.join(target,part)
      if((await fs.lstat(target)).isSymbolicLink())throw Error('恢复点包含符号链接')
    }
    const stat=await fs.lstat(target)
    if(!stat.isFile()||stat.size>4*MiB)throw Error('恢复文件无效或超过 4 MiB')
    return target
  }
  private async recoveryBytes(omit=new Set<string>()){let bytes=0;const inodes=new Set<string>();const visit=async(dir:string)=>{for(const entry of await fs.readdir(dir,{withFileTypes:true})){if(entry.isSymbolicLink()||dir===this.recovery&&omit.has(entry.name))continue;const target=path.join(dir,entry.name),st=await fs.stat(target),key=st.dev+':'+st.ino;if(!inodes.has(key)){inodes.add(key);bytes+=Math.max(st.size,(st.blocks||0)*512)}if(entry.isDirectory())await visit(target)}};await visit(this.recovery);return bytes}
  async recoveryInfo(projectId:string){const points=await this.points();return {points:points.filter(p=>p.projectId===projectId).map(({hashes,metadata,tree,...p})=>p),bytes:await this.recoveryBytes(),limit:this.recoveryLimit,freeBytes:await this.freeBytes(),reserveBytes:128*MiB,scope:'editable',maxPerProject:3,maxFileBytes:4*MiB,automatic:await this.automaticEnabled(projectId)}}
  async snapshot(projectId:string,label:string,signal:AbortSignal,protect?:string){const project=await this.workspace.project(projectId);return withProjectMutation(project.path,()=>withProjectMutation(this.recovery,async()=>{
    const scan=await this.scan(projectId,true);if(scan.bytes>this.recoveryLimit)throw Error('源码与可编辑资源超过 128 MiB，轻量恢复点未创建；请主动导出完整项目')
    const points=await this.points(),old=points.find(p=>p.projectId===projectId),id=randomUUID(),stage='.pending-'+id,root=path.join(this.recovery,stage),filtered=path.join(this.transfers,'snapshot-'+id);await this.space(scan.bytes+MiB)
    try{await fs.mkdir(filtered);for(const f of scan.files){signal.throwIfAborted();const target=path.join(filtered,f.path);await fs.mkdir(path.dirname(target),{recursive:true});const source=await scopedFilePath(project.path,f.path);await fs.link(source,target).catch(()=>fs.copyFile(source,target))}
      const copy=await copySnapshotFilesIncremental(filtered,path.join(root,'files'),()=>false,old?{root:path.join(this.recovery,old.id,'files'),hashes:old.hashes}:undefined)
      const point:RestorePoint={id,projectId,label:label.trim().slice(0,80)||'恢复点',createdAt:new Date().toISOString(),files:copy.fileCount,bytes:scan.bytes,hashes:copy.hashes,metadata:copy.metadata,scope:'editable',tree:scan.files.map(f=>f.path)}
      signal.throwIfAborted();await fs.writeFile(path.join(root,'point.json'),JSON.stringify(point))
      const keep=new Set([id,...(protect?[protect]:[]),...points.filter(p=>p.projectId===projectId).map(p=>p.id)].filter((v,i,a)=>a.indexOf(v)===i).slice(0,3))
      const remove=new Set(points.filter(p=>p.projectId===projectId&&!keep.has(p.id)).map(p=>p.id))
      while(await this.recoveryBytes(remove)>this.recoveryLimit){const previous=[...points].reverse().find(p=>p.id!==protect&&!remove.has(p.id));if(!previous)throw Error('恢复点容量不足；已有恢复点保留，请先导出或清理');remove.add(previous.id)}
      signal.throwIfAborted();await fs.rename(root,path.join(this.recovery,id))
      for(const previous of remove)await fs.rm(path.join(this.recovery,previous),{recursive:true,force:true})
      return this.recoveryInfo(projectId)
    }catch(e){await fs.rm(root,{recursive:true,force:true});throw e}finally{await fs.rm(filtered,{recursive:true,force:true})}
  }))}
  private async getRestorePoint(projectId:string,id:string) {
    const point=(await this.points()).find(p=>p.id===id&&p.projectId===projectId)
    if(!point)throw Error('恢复点不属于此项目')
    return point
  }

  private async checkedSnapshotFile(point:RestorePoint,relative:string) {
    const file=await this.recoveryFile(point.id,relative)
    const version=await snapshotFileHash(file)
    if(version.sha256!==point.hashes[relative])throw Error('恢复点文件校验失败，项目未修改')
    return {file,version}
  }

  private async liveSnapshotFile(projectPath:string,relative:string) {
    const file=await scopedFilePath(projectPath,relative)
    const stat=await fs.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error})
    if(!stat)return undefined
    if(!stat.isFile()||stat.size>4*MiB)throw Error('项目当前文件有路径冲突或超过 4 MiB')
    return {file,version:await snapshotFileHash(file)}
  }

  async assetSnapshotVersions(projectId:string,relative:string) {
    const managed=assertManagedPath(relative)
    if(!/\.png$/i.test(managed))throw Error('请选择可恢复的项目 PNG')
    return withProjectMutation(this.recovery,async()=>(await this.points())
      .filter(point=>point.projectId===projectId&&point.hashes&&Object.hasOwn(point.hashes,managed))
      .map(point=>({id:point.id,label:point.label,createdAt:point.createdAt,sha256:point.hashes[managed]})))
  }

  async restoreAssetSnapshot(projectId:string,id:string,relative:string,revision:string,signal:AbortSignal) {
    const project=await this.workspace.project(projectId),managed=assertManagedPath(relative)
    if(!/\.png$/i.test(managed))throw Error('请选择可恢复的项目 PNG')
    return withProjectMutation(project.path,()=>withProjectMutation(this.recovery,async()=>{
      const point=await this.getRestorePoint(projectId,id)
      if(!Object.hasOwn(point.hashes,managed))throw Error('此 PNG 不在所选恢复点')
      const saved=await this.checkedSnapshotFile(point,managed)
      const current=await this.liveSnapshotFile(project.path,managed)
      if(current?.version.sha256!==revision)throw Error('图片已变化，请重新读取后恢复')
      if(saved.version.sha256===revision)return
      await this.snapshot(projectId,'恢复界面图片前',signal,id)
      if((await this.liveSnapshotFile(project.path,managed))?.version.sha256!==revision)throw Error('图片已变化，请重新读取后恢复')
      signal.throwIfAborted()
      await installContentTransaction(project.path,[{source:saved.file,destination:current.file}],async()=>{
        signal.throwIfAborted()
        if((await snapshotFileHash(current.file)).sha256!==saved.version.sha256)throw Error('恢复后的图片校验失败')
      })
    }))
  }

  private async comparison(project:ProjectInfo,point:RestorePoint,signal?:AbortSignal):Promise<SnapshotComparison> {
    const entries:SnapshotComparisonEntry[]=[]
    const tree=new Set(point.tree)
    for(const relative of [...tree].sort()){
      signal?.throwIfAborted()
      const {version:snapshot}=await this.checkedSnapshotFile(point,relative)
      try{
        const current=(await this.liveSnapshotFile(project.path,relative))?.version
        entries.push({path:relative,change:!current?'add':current.sha256===snapshot.sha256?'same':'replace',current,snapshot})
      }catch{entries.push({path:relative,change:'conflict',snapshot})}
    }
    for(const file of (await this.scan(point.projectId,true)).files) {
      signal?.throwIfAborted()
      if(!tree.has(file.path)) entries.push({path:file.path,change:'retain'})
    }
    entries.sort((a,b)=>snapshotChanges.indexOf(a.change)-snapshotChanges.indexOf(b.change)||a.path.localeCompare(b.path))
    const revision=digest(JSON.stringify([point.projectId,point.id,entries]))
    return {projectId:point.projectId,snapshotId:point.id,revision,entries,checkedAt:Date.now()}
  }

  async compareSnapshot(projectId:string,id:string,offset:number,change?:SnapshotChange,revision?:string,signal?:AbortSignal):Promise<SnapshotComparisonPage> {
    const project=await this.workspace.project(projectId)
    return withProjectMutation(project.path,()=>withProjectMutation(this.recovery,async()=>{
      const point=await this.getRestorePoint(projectId,id)
      const report=revision?this.cachedComparison(projectId,id,revision):await this.comparison(project,point,signal)
      if(!revision){
        this.comparisons.delete(report.revision)
        while(this.comparisons.size>=2)this.comparisons.delete(this.comparisons.keys().next().value!)
        this.comparisons.set(report.revision,report)
      }
      const counts={conflict:0,replace:0,add:0,retain:0,same:0}
      for(const entry of report.entries)counts[entry.change]++
      const list=change?report.entries.filter(entry=>entry.change===change):report.entries
      const next=offset+snapshotComparisonPageSize
      return {snapshotId:id,revision:report.revision,counts,entries:list.slice(offset,next),nextOffset:next<list.length?next:null}
    }))
  }

  private cachedComparison(projectId:string,id:string,revision:string) {
    const cached=this.comparisons.get(revision)
    if(!cached||cached.projectId!==projectId||cached.snapshotId!==id||Date.now()-cached.checkedAt>comparisonLifetime)throw Error('此恢复比较已过期，请重新比较')
    return cached
  }

  async compareSnapshotFile(projectId:string,id:string,revision:string,relative:string,index:number):Promise<SnapshotComparisonFile> {
    const project=await this.workspace.project(projectId)
    return withProjectMutation(project.path,()=>withProjectMutation(this.recovery,async()=>{
      const point=await this.getRestorePoint(projectId,id)
      const entry=this.cachedComparison(projectId,id,revision).entries.find(item=>item.path===relative)
      if(!entry||!entry.snapshot||entry.change==='conflict')throw Error('此文件不在可比较的恢复范围中')
      const snapshot=await this.checkedSnapshotFile(point,relative)
      const current=await this.liveSnapshotFile(project.path,relative)
      if(current?.version.sha256!==entry.current?.sha256||snapshot.version.sha256!==entry.snapshot.sha256)throw Error('文件已变化，请重新比较')
      if(!EDITABLE_TEXT.test(relative))return {...entry,index:0,count:1}
      const countFor=(size:number)=>Math.max(1,Math.ceil(size/SEGMENT_BYTES))
      const count=countFor(Math.max(entry.current?.size??0,entry.snapshot.size))
      if(index>=count)throw Error('这一段已不存在，请重新打开文件')
      const result:SnapshotComparisonFile={...entry,index,count}
      if(index<countFor(entry.snapshot.size)) {
        try{result.snapshotText=(await readTextSegment(snapshot.file,relative,index)).content}
        catch{result.snapshotTextUnavailable=true}
      }
      if(current&&index<countFor(current.version.size)){
        try{result.currentText=(await readTextSegment(current.file,relative,index)).content}
        catch{result.currentTextUnavailable=true}
      }
      return result
    }))
  }

  async restore(projectId:string,id:string,signal:AbortSignal,revision?:string){
    const project=await this.workspace.project(projectId)
    return withProjectMutation(project.path,()=>withProjectMutation(this.recovery,async()=>{
      const point=await this.getRestorePoint(projectId,id)
      const comparison=await this.comparison(project,point,signal)
      if(revision&&comparison.revision!==revision)throw Error('项目文件已变化，请重新比较后恢复')
      if(comparison.entries.some(entry=>entry.change==='conflict'))throw Error('恢复目标存在路径冲突，请先处理冲突文件')
      const changes=comparison.entries.filter(entry=>entry.change==='add'||entry.change==='replace')
      if(changes.length){
        await this.snapshot(projectId,'恢复前',signal,id)
        const entries:{source:string;destination:string}[]=[]
        for(const entry of changes){
          signal.throwIfAborted()
          entries.push({source:await this.recoveryFile(id,entry.path),destination:await scopedFilePath(project.path,entry.path)})
        }
        signal.throwIfAborted()
        await installContentTransaction(project.path,entries,async()=>{
          for(const [index,entry] of entries.entries()){
            signal.throwIfAborted()
            if((await snapshotFileHash(entry.destination)).sha256!==changes[index].snapshot?.sha256)throw Error('恢复后的文件校验失败')
          }
        })
      }
      return {restored:changes.length,unchanged:comparison.entries.filter(entry=>entry.change==='same').length,scope:'editable',binaryFilesRetained:true}
    }))
  }
  async removeSnapshot(projectId:string,id:string){return withProjectMutation(this.recovery,async()=>{const point=(await this.points()).find(p=>p.id===id&&p.projectId===projectId);if(!point)throw Error('恢复点不属于此项目');await fs.rm(path.join(this.recovery,id),{recursive:true,force:true});return this.recoveryInfo(projectId)})}
  async removeSnapshots(projectId: string, ids: string[], signal: AbortSignal) {
    return withProjectMutation(this.recovery, async () => {
      const points = new Map((await this.points()).filter(point => point.projectId === projectId).map(point => [point.id, point]))
      if (ids.some(id => !points.has(id))) throw Error('所选恢复点已变化或不属于此项目，请刷新列表')
      const removed: string[] = [], retained: string[] = []
      for (const id of ids) {
        if (signal.aborted) { retained.push(id); continue }
        const pending = path.join(this.recovery, '.pending-' + id)
        try { await fs.rename(path.join(this.recovery, id), pending) }
        catch { retained.push(id); continue }
        removed.push(id)
        await fs.rm(pending, {recursive:true,force:true}).catch(() => undefined)
      }
      return {removed, retained}
    })
  }
  async search(projectId:string,query:string,content=false){if(!query.trim())return {matches:[],truncated:false};const scan=await this.scan(projectId,true),matches:Array<{path:string;line?:number;text?:string}>=[];let bytes=0;const q=query.toLocaleLowerCase();for(const f of scan.files){if(!content){if(f.path.toLocaleLowerCase().includes(q))matches.push({path:f.path})}else if(!uploadedLogPath(f.path)&&!/\.(png|bbmodel)$/i.test(f.path)&&f.bytes<=256*1024&&bytes<8*MiB){bytes+=f.bytes;const text=await fs.readFile(await scopedFilePath(scan.project.path,f.path),'utf8');for(const [i,line]of text.split(/\r?\n/).entries())if(line.toLocaleLowerCase().includes(q)){matches.push({path:f.path,line:i+1,text:line.slice(0,240)});if(matches.length>=100)break}}if(matches.length>=100)break}return {matches:matches.slice(0,100),truncated:matches.length>=100||bytes>=8*MiB}}
  async move(projectId:string,from:string,to:string,revision:string){
    const project=await this.workspace.project(projectId)
    return withProjectMutation(project.path,async()=>{
      let source:string,target:string
      if(EDITABLE_TEXT.test(from)){
        const doc=await this.workspace.read(projectId,from,0)
        if(!doc.exists||doc.revision!==revision)throw Error('文件已变化，请重新读取')
        await this.workspace.read(projectId,to)
        source=await scopedFilePath(project.path,from)
        target=await scopedFilePath(project.path,to)
      }else{
        if(EDITABLE_TEXT.test(to))throw Error('资产不能改为文本文件后缀')
        source=await this.assets.movable(projectId,from)
        if((await this.assets.inspect(projectId,from)).revision!==revision)throw Error('文件已变化，请重新读取')
        target=await this.assets.movable(projectId,to)
      }
      if(await fs.lstat(target).catch(error=>{if(error.code==='ENOENT')return null;throw error}))throw Error('目标文件已存在')
      await fs.mkdir(path.dirname(target),{recursive:true})
      await fs.rename(source,target)
      return {moved:true,path:to}
    })
  }
  async removeFile(projectId:string,file:string,revision:string){
    const project=await this.workspace.project(projectId)
    return withProjectMutation(project.path,async()=>{
      assertManagedPath(file)
      if(EDITABLE_TEXT.test(file)){
        const doc=await this.workspace.read(projectId,file,0)
        if(!doc.exists||doc.revision!==revision)throw Error('文件已变化，请重新读取')
        await this.snapshot(projectId,'删除文件前',new AbortController().signal)
      }else{
        await this.assets.movable(projectId,file)
        if((await this.assets.inspect(projectId,file)).revision!==revision)throw Error('文件已变化，请重新读取')
      }
      return {...await this.workspace.recycle.take(projectId,file,'file',project.name),path:file}
    })
  }
  async directoryInfo(projectId:string,relative:string,signal?:AbortSignal){const project=await this.workspace.project(projectId);assertManagedPath(relative);const target=await scopedFilePath(project.path,relative);if(!(await fs.stat(target)).isDirectory())throw Error('请选择目录');return {path:relative,...await this.workspace.recycle.inspect(target,signal,child=>{assertManagedPath(relative+child)})}}
  async directoryOperation(projectId:string,operation:'mkdir'|'move_directory'|'remove_directory',relative:string,to?:string,revision?:string,signal?:AbortSignal){const project=await this.workspace.project(projectId);return withProjectMutation(project.path,async()=>{
    assertManagedPath(relative);const source=await scopedFilePath(project.path,relative);signal?.throwIfAborted()
    if(operation==='mkdir'){await fs.mkdir(source);return {created:true,path:relative}}
    const info=await this.directoryInfo(projectId,relative,signal);if(info.revision!==revision)throw Error('目录内容已变化，请刷新后重试')
    if(operation==='remove_directory')return this.workspace.recycle.take(projectId,relative,'directory',project.name,revision,signal)
    assertManagedPath(to!);const target=await scopedFilePath(project.path,to!),normalSource=path.resolve(source).toLowerCase(),normalTarget=path.resolve(target).toLowerCase()
    if(normalTarget===normalSource||normalTarget.startsWith(normalSource+path.sep))throw Error('不能将目录移动到自身或其子目录')
    if(await fs.lstat(target).catch(e=>{if(e.code==='ENOENT')return null;throw e}))throw Error('目标位置已存在')
    await fs.mkdir(path.dirname(target),{recursive:true});signal?.throwIfAborted();await fs.rename(source,target);return {moved:true,path:to}
  })}
  async restoreRecycled(projectId:string,id:string,to?:string){const project=await this.workspace.project(projectId);return withProjectMutation(project.path,()=>this.workspace.recycle.restore(id,projectId,to))}
  async clearProjectRecovery(projectId:string){return withProjectMutation(this.recovery,async()=>{for(const point of await this.points())if(point.projectId===projectId)await fs.rm(path.join(this.recovery,point.id),{recursive:true,force:true});const file=path.join(this.recovery,'settings.json'),settings=await fs.readFile(file,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return {};throw e});delete settings[projectId];await fs.writeFile(file,JSON.stringify(settings));this.automatic.delete(projectId)})}
}
