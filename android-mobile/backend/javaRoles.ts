import {constants,promises as fs} from 'node:fs'
import path from 'node:path'
import {buildJavaRangeForProject,javaVersionForMinecraft} from '../../src/main/loaderCompatibility'
import {isJavaLoader} from '../../src/shared/projectPlatform'
import type {MobileJavaRoles} from '../shared/javaRoles'
import {mobileManagedModTarget} from '../shared/modTargets'
import {vineflowerTool} from '../shared/jarSources'
import type {MobileWorkspace} from './workspace'
import type {MobileGameServer} from './gameServer'

async function availableJava(workspace:MobileWorkspace):Promise<MobileJavaRoles['runtime']>{
  const home=workspace.options.javaHome||process.env.JAVA_HOME
  if(!home)return null
  try {
    const releasePath=path.join(home,'release')
    const release=await fs.stat(releasePath)
    if(!release.isFile()||release.size>32*1024)return null
    await fs.access(path.join(home,'bin',process.platform==='win32'?'java.exe':'java'),constants.X_OK)
    const match=(await fs.readFile(releasePath,'utf8')).match(/^JAVA_VERSION="(\d{1,3}(?:[.\-+][a-z\d.\-+]*)?)"\r?$/im)
    if(!match)return null
    const android=workspace.options.androidRuntime??(process.platform==='android'||process.env.MODMIND_MOBILE_BOOT==='1')
    return {major:Number.parseInt(match[1],10),version:match[1],source:android?'bundled':'host'}
  }catch{return null}
}

export async function mobileJavaRoles(workspace:MobileWorkspace,gameServer:MobileGameServer,projectId:string,availableBytes:()=>Promise<number>):Promise<MobileJavaRoles>{
  const project=await workspace.project(projectId)
  const javaGame=(project.loader==='vanilla'||isJavaLoader(project.loader))&&/^(1|26)\.\d+(\.\d+)?$/.test(project.minecraftVersion)
  const minimum=javaGame?javaVersionForMinecraft(project.minecraftVersion):null
  const [runtime,space,preparation,profiles]=await Promise.all([
    availableJava(workspace),availableBytes(),
    project.kind==='mod'?workspace.buildPreparation(projectId).catch(()=>null):null,
    javaGame?gameServer.profiles(projectId):[]
  ])
  const server=profiles.find(profile=>profile.enabled&&profile.profile===(project.loader==='fabric'?'fabric':'vanilla'))
    ??profiles.find(profile=>profile.enabled&&profile.profile==='vanilla')
  const build=preparation?{minimumMajor:preparation.maven||mobileManagedModTarget(project.loader,project.minecraftVersion)?21:buildJavaRangeForProject(project).minimum,
    targetMajor:preparation.maven?null:minimum,preparation}:null
  return {availableBytes:space,runtime,
    game:minimum===null?null:{version:project.minecraftVersion,minimumMajor:minimum,
      server:server?{downloadBytes:server.coreBytes+server.loaderBytes,unpackedMiB:server.estimatedUnpackedMiB}:null},
    build,tools:{major:21,component:'Vineflower',downloadBytes:vineflowerTool.bytes}}
}
