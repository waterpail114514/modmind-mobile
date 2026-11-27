import {promises as fs} from 'node:fs'
import JSON5 from 'json5'
import {parse as parseSnbt} from 'ftbq-nbt'
import {PNG} from 'pngjs'
import {inspectPackCompatibility} from './packCompatibility'
import {parseGradleProperties} from '../../src/main/existingProjectMetadata'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import {validateDataPackContent} from '../../feature-plugins/data-packs/src/main/dataPackService'
import type {MobileWorkspace} from './workspace'
import type {MobileProjectFiles} from './projectFiles'
import {buildSystem, mavenPom} from './mavenBuild'
import {readMobilePluginDescriptor} from './serverPlugin'
import { mobileManagedModTarget, mobileModTarget } from '../shared/modTargets'
import { mobilePluginNames } from '../shared/serverPlugin'
import { managedModBuildBlocker } from './managedModGradle'
export interface VerificationCheck {id:string;label:string;status:'passed'|'failed'|'warning'|'not_run';detail:string;path?:string}

async function readBuildInput(root: string, file: string) {
  const target = await scopedFilePath(root, file)
  const stat = await fs.stat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 256 * 1024) throw Error('构建配置必须为不超过 256 KiB 的文本文件')
  return fs.readFile(target, 'utf8')
}

async function gradleBuildConfiguration(root: string, minecraftVersion: string, signal: AbortSignal): Promise<VerificationCheck[]> {
  const checks: VerificationCheck[] = []
  const add = (id: string, label: string, status: VerificationCheck['status'], detail: string, path?: string) => {
    if (!checks.some(check => check.id === id)) checks.push({ id, label, status, detail, ...(path ? { path } : {}) })
  }
  const read = async (file: string) => {
    signal.throwIfAborted()
    try { return await readBuildInput(root, file) }
    catch { add('build-input:' + file, '构建配置', 'failed', '无法在工程内读取 ' + file + '，请检查文件类型和大小', file.startsWith('gradle/wrapper/') ? undefined : file); return null }
  }
  const groovy = await read('build.gradle')
  const scriptPath = groovy !== null ? 'build.gradle' : 'build.gradle.kts'
  const script = groovy ?? await read(scriptPath)
  add('build-script', 'Gradle 构建脚本', script?.trim() ? 'passed' : 'failed', script?.trim() ? scriptPath : '缺少构建脚本或脚本为空，请补齐后重新检查', script === null ? 'build.gradle' : scriptPath)
  const settings = await read('settings.gradle') ?? await read('settings.gradle.kts')
  if (!settings?.trim()) add('gradle-settings', 'Gradle 项目设置', 'warning', '未找到项目设置，请检查插件仓库配置', 'settings.gradle')

  const wrapper = await read('gradle/wrapper/gradle-wrapper.properties')
  const distribution = wrapper && parseGradleProperties(wrapper).distributionUrl?.replaceAll('\\:', ':')
  add('gradle-wrapper', 'Gradle Wrapper 配置', distribution ? 'passed' : 'failed', distribution ? '已声明 Gradle 分发地址' : '缺少 distributionUrl，请补齐工程的 Wrapper 配置')
  const propertiesFile = 'gradle.properties'
  const properties = parseGradleProperties(await read(propertiesFile) ?? '')
  const javaHome = properties['org.gradle.java.home']?.replaceAll('\\:', ':')
  if (javaHome && /^(?:[A-Za-z]:[\\/]|\\\\|\/Users\/|\/Library\/Java\/)/.test(javaHome)) {
    add('gradle-java-home', 'Gradle Java 路径', 'failed', '工程使用原电脑的 Java 路径。移除此设置后，手机会使用应用的 JDK', propertiesFile)
  }
  const dependencies = script?.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '') ?? ''
  for (const match of dependencies.matchAll(/(["'])(com\.mojang:minecraft|net\.fabricmc:fabric-loader|net\.fabricmc\.fabric-api:fabric-api|org\.quiltmc:quilt-loader|org\.quiltmc\.quilted-fabric-api:quilted-fabric-api|org\.quiltmc:qsl|net\.minecraftforge:forge):([^"']*)\1/g)) {
    const [, quote, coordinate, value] = match
    const property = quote === '"' ? /^\$\{project\.([A-Za-z_]\w*)\}$/.exec(value)?.[1] : undefined
    const version = property ? properties[property] : value
    const source = property ? propertiesFile : scriptPath
    if (!version) {
      add('gradle-dependency:' + coordinate, 'Gradle 依赖声明', property ? 'warning' : 'failed',
        property ? `项目属性 ${property} 没有本地值。请补齐，或检查 Gradle 是否从其他来源提供它` : `${coordinate} 缺少版本`, source)
    } else if (coordinate === 'com.mojang:minecraft' && /^\d+\.\d+(?:\.\d+)?$/.test(version) && version !== minecraftVersion) {
      add('gradle-minecraft-version', 'Minecraft 依赖版本', 'failed', `Gradle 声明 ${version}，与此项目的手机构建目标 ${minecraftVersion} 不一致`, source)
    }
  }
  add('gradle-resolution', '实际依赖解析', 'not_run', '用「检查构建依赖」核对已缓存的编译、打包和现有 Java 测试依赖')
  return checks
}

export class MobileVerification {
  constructor(private workspace:MobileWorkspace,private files:MobileProjectFiles){}
  async inspect(projectId:string,signal:AbortSignal,phase:(text:string)=>void){
    const scan=await this.files.scan(projectId),checks:VerificationCheck[]=[];let examined=0,skipped=0,total=0
    const add=(id:string,label:string,status:VerificationCheck['status'],detail:string,file?:string)=>{if(checks.length<200)checks.push({id,label,status,detail,...(file?{path:file}:{})})}
    const system = scan.project.kind === 'mod' ? buildSystem(scan.files.map(file=>file.path)) : undefined
    const target = system === 'gradle' ? mobileModTarget(scan.project.loader,scan.project.minecraftVersion) : undefined
    const managedTarget = system === 'gradle' && mobileManagedModTarget(scan.project.loader,scan.project.minecraftVersion)
    const blocker = managedTarget ? await managedModBuildBlocker(scan.project) : undefined
    const label = scan.project.loader === 'neoforge' ? 'NeoForge' : scan.project.loader === 'forge' ? 'Forge' : scan.project.loader === 'quilt' ? 'Quilt' : 'Fabric'
    if (target) {
      phase(`正在核对 ${label} 构建配置`)
      for (const check of await gradleBuildConfiguration(scan.project.path, scan.project.minecraftVersion, signal)) add(check.id, check.label, check.status, check.detail, check.path)
    } else if (system === 'maven') {
      phase('正在检查 Maven POM')
      try { await mavenPom(scan.project.path); add('maven-pom','Maven POM','passed','单项目 JAR。可继续运行 Maven POM 预检核对实际模型','pom.xml') }
      catch(error) { add('maven-pom','Maven POM','failed',error instanceof Error?error.message:'无法读取 POM','pom.xml') }
    }
    for(const file of scan.files){signal.throwIfAborted();if(!/\.(json|json5|snbt|bbmodel|mcmeta|png)$/i.test(file.path))continue
      if(file.bytes>4*1024*1024||total+file.bytes>32*1024*1024||examined>=1000){skipped++;continue}total+=file.bytes;examined++;phase('正在检查 '+examined+' 个文件')
      try{const bytes=await fs.readFile(await scopedFilePath(scan.project.path,file.path))
        if(/\.png$/i.test(file.path)){if(bytes.length<24||bytes.readUInt32BE(16)*bytes.readUInt32BE(20)>16777216)throw Error('PNG 头或像素范围无效');PNG.sync.read(bytes,{checkCRC:true})}
        else if(/\.snbt$/i.test(file.path))parseSnbt(bytes.toString('utf8'))
        else if(/\.json5$/i.test(file.path))JSON5.parse(bytes.toString('utf8'))
        else{JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));if(/(?:^|\/)data\/[a-z0-9_.-]+\//.test(file.path)){
          const result=validateDataPackContent(scan.project.minecraftVersion,file.path,bytes.toString('utf8'));for(const error of result.errors)add('data:'+file.path,'数据包校验','failed',error,file.path);for(const warning of result.warnings)add('data-warning:'+file.path,'数据包校验范围','warning',warning,file.path)
        }}
      }catch(e){add('syntax:'+file.path,'文件校验','failed',(e as Error).message,file.path)}
    }
    add('file-summary','文件与资源',checks.some(c=>c.status==='failed')?'failed':'passed','实际检查 '+examined+' 个文件'+(skipped?'；'+skipped+' 个超过本轮检查范围':''))
    if(skipped)add('skipped','检查范围','warning','大文件、超过 1000 个文件或 32 MiB 总检查量的内容尚未检查；不是全部通过')
    if(scan.project.kind==='mod'){
      add('target','手机构建目标',blocker||!target&&system!=='maven'?'warning':'passed',blocker??(target?`${label} ${scan.project.minecraftVersion} / 构建 JDK 21 / 目标 Java ${target.javaVersion}`:system==='maven'?'Maven 单项目 JAR / JDK 21':system&&system!=='gradle'?`已识别 ${system}，当前可编辑源码`:'当前项目可编辑，此构建组合尚未在安卓验证'))
      const descriptor='src/main/resources/fabric.mod.json'
      if(system==='gradle'&&scan.project.loader==='fabric')try{const data=JSON.parse(await fs.readFile(await scopedFilePath(scan.project.path,descriptor),'utf8'));if(typeof data.id!=='string'||!data.id||!data.version)throw Error('缺少模组 id 或 version');add('descriptor','模组描述','passed',data.id+' · '+data.version,descriptor)}catch(e){add('descriptor','模组描述','failed',(e as Error).message,descriptor)}
      const tests=scan.files.filter(f=>/^src\/test\//.test(f.path));add('project-tests','项目测试',tests.length?'not_run':'warning',tests.length?'发现 '+tests.length+' 个测试源码文件，可执行“运行项目测试”':'项目中尚未发现 src/test 测试；编译成功不代表有测试通过')
    }else if(scan.project.kind==='server-plugin'){
      try {
        const {target,path,descriptor}=await readMobilePluginDescriptor(scan.project)
        add('target','手机构建目标','passed',`${mobilePluginNames[target.loader]} ${target.apiVersion} / Java ${target.javaVersion}`)
        if(descriptor&&path)add('descriptor','插件描述','passed',descriptor.name+' · '+(descriptor.apiVersion??'未声明 API 版本'),path)
        else add('descriptor','插件描述','not_run','构建时核验生成的 velocity-plugin.json 和入口类')
      } catch(error) {
        add('descriptor','插件描述','failed',error instanceof Error ? error.message : '无法读取插件描述')
      }
      add('plugin-compile','插件兼容性','not_run','使用「检查插件依赖与源码」实际解析依赖和编译。加载与命令行为在对应服务端核心验证')
    }else{
      const manifest=await this.workspace.pack(projectId);add('pack-files','整合包清单','passed',manifest.mods.length+' 个本地模组')
      for(const module of (await this.workspace.modules(projectId)).modules){
        signal.throwIfAborted()
        add('module:'+module.namespace,'自制模组',module.state==='unavailable'?'failed':module.state==='source'?'warning':'passed',
          module.name+' · '+(module.detail??(module.state==='built'?'有同步记录':'源码可读，等待构建')),module.state==='unavailable'?undefined:module.path+'/modmind.project.json')
      }
      for(const check of await inspectPackCompatibility(scan.project,manifest,signal))add(check.id,check.label,check.status,check.detail,check.path)
    }
    const last=this.workspace.taskList(projectId).tasks.find(t=>t.status==='completed'&&(!t.kind||t.kind==='build'))
    add('compilation','最近构建',last?'passed':'not_run',last?'最近已完成操作：'+last.phase+'；不代表本次改动已重新构建':'尚无完成的手机构建记录')
    add('game-runtime','游戏运行','not_run','尚未在 Minecraft 中运行；静态检查、编译和项目测试均不能代替游戏实测')
    add('game-visual','画面与交互','not_run','安卓游戏启动器、渲染、账号与输入接入尚待单独真机原型验证')
    return {projectId,checkedAt:new Date().toISOString(),level:'static',passed:checks.filter(c=>c.status==='passed').length,failed:checks.filter(c=>c.status==='failed').length,warnings:checks.filter(c=>c.status==='warning').length,checks,gameVerified:false}
  }
}
