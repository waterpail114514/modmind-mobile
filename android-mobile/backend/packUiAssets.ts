import {createHash,randomUUID} from 'node:crypto'
import {promises as fs} from 'node:fs'
import path from 'node:path'
import {assertContentTarget,installContentTransaction} from '../../src/main/contentInstallTransaction'
import {classifyPath,invalidateModpackContentCache} from '../../src/main/modpackContentMetadata'
import {modpackOverridesRoot} from '../../src/main/modpackPaths'
import {readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import type {PackUiAsset} from '../shared/packUiAssets'
import {assertManagedPath,EDITABLE_TEXT} from './filePolicy'
import type {MobileProjectFiles} from './projectFiles'
import {decodeResourcePng} from './resourcePng'
import type {MobileWorkspace} from './workspace'

type Project=ProjectInfo&{id:string}
const maxBytes=4*1024*1024
const png=/\.png$/i
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')

async function readFile(file:string) {
  const handle=await fs.open(file,'r')
  try {
    const stat=await handle.stat()
    if(!stat.isFile()||stat.size>maxBytes)throw Error('界面资源必须是 4 MiB 以内的普通文件')
    const bytes=Buffer.alloc(stat.size+1)
    const {bytesRead}=await handle.read(bytes,0,bytes.length,0)
    if(bytesRead!==stat.size)throw Error('文件已变化，请重新读取')
    return bytes.subarray(0,bytesRead)
  }finally{await handle.close()}
}

async function target(project:Project,relative:string) {
  if(project.kind!=='modpack')throw Error('只有整合包项目支持界面资源')
  if(assertManagedPath(relative)!==relative)throw Error('请选择界面资源项目相对路径')
  await assertContentTarget(project.path,path.join(project.path,'modmind.pack.json'))
  const root=modpackOverridesRoot(project,await readModpackManifest(project))
  const absolute=path.resolve(project.path,...relative.split('/'))
  const content=path.relative(root,absolute).split(path.sep).join('/')
  if(content.startsWith('../')||path.isAbsolute(content)||classifyPath(content)!=='ui')throw Error('文件不在整合包界面资源目录内')
  const kind=png.test(relative)?'image':EDITABLE_TEXT.test(relative)?'text':null
  if(!kind)throw Error('界面资源支持 PNG 和可编辑文本')
  return {file:await scopedFilePath(project.path,relative),kind} as const
}

async function inspect(project:Project,files:MobileProjectFiles,relative:string):Promise<PackUiAsset> {
  const {file,kind}=await target(project,relative)
  const bytes=await readFile(file)
  return {path:relative,kind,size:bytes.length,sha256:hash(bytes),versions:kind==='image'?await files.assetSnapshotVersions(project.id,relative):[]}
}

export function inspectPackUiAsset(project:Project,files:MobileProjectFiles,relative:string) {
  return withProjectMutation(project.path,()=>inspect(project,files,relative))
}

export function replacePackUiImage(project:Project,files:MobileProjectFiles,relative:string,source:string,revision:string,signal:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const {file,kind}=await target(project,relative)
    if(kind!=='image'||!png.test(source)||source===relative)throw Error('请选择另一张项目内 PNG 替换界面图片')
    const replacement=await readFile(await scopedFilePath(project.path,assertManagedPath(source)))
    decodeResourcePng(replacement)
    const before=hash(await readFile(file)),after=hash(replacement)
    if(before!==revision)throw Error('界面图片已变化，请重新读取后替换')
    if(before===after)return inspect(project,files,relative)
    const point=(await files.snapshot(project.id,'替换界面图片前',signal)).points[0]
    if(!(await files.assetSnapshotVersions(project.id,relative)).some(version=>version.id===point?.id&&version.sha256===before))throw Error('无法确认原图片已保存在恢复点')
    if(hash(await readFile(file))!==before)throw Error('界面图片已变化，请重新读取后替换')
    const staged=await scopedFilePath(project.path,'.modmind/ui-asset-'+randomUUID()+'.png')
    await fs.mkdir(path.dirname(staged),{recursive:true})
    try {
      await fs.writeFile(staged,replacement,{flag:'wx'})
      signal.throwIfAborted()
      await installContentTransaction(project.path,[{source:staged,destination:file}],async()=>{
        signal.throwIfAborted()
        if(hash(await readFile(file))!==after)throw Error('图片替换后的校验失败')
      })
    }finally{await fs.rm(staged,{force:true}).catch(()=>{})}
    invalidateModpackContentCache(project)
    return inspect(project,files,relative)
  })
}

export function restorePackUiImage(project:Project,files:MobileProjectFiles,relative:string,snapshotId:string,revision:string,signal:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    if((await target(project,relative)).kind!=='image')throw Error('请选择可恢复的界面 PNG')
    await files.restoreAssetSnapshot(project.id,snapshotId,relative,revision,signal)
    invalidateModpackContentCache(project)
    return inspect(project,files,relative)
  })
}

export function exportPackUiAsset(workspace:MobileWorkspace,project:Project,relative:string,revision:string,signal:AbortSignal) {
  return withProjectMutation(project.path,async()=>{
    const {file}=await target(project,relative)
    const bytes=await readFile(file)
    if(hash(bytes)!==revision)throw Error('界面资源已变化，请重新读取后导出')
    const space=await fs.statfs(workspace.options.root)
    if(space.bavail*space.bsize<bytes.length+128*1024*1024)throw Error('可用空间不足，请先清理空间')
    const folder='.modmind/ui-asset-export-'+randomUUID()
    const {name,base,ext}=path.parse(file)
    const portable=(/^[A-Za-z0-9_.-]{1,180}$/.test(base)?name:'ui-asset-'+revision.slice(0,12))+ext.toLowerCase()
    const staged=await scopedFilePath(project.path,folder+'/'+portable)
    await fs.mkdir(path.dirname(staged),{recursive:true})
    try {
      await fs.writeFile(staged,bytes,{flag:'wx'})
      signal.throwIfAborted()
      return await workspace.artifact(project.id,path.join(project.path,folder,portable),true)
    }finally{await fs.rm(path.dirname(staged),{recursive:true,force:true}).catch(()=>{})}
  })
}
