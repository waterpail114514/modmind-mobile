import {promises as fs} from 'node:fs'
import path from 'node:path'
import {listModpackContent} from '../../feature-plugins/modpack-content/src/main/modpackContentInventoryService'
import {assertContentTarget} from '../../src/main/contentInstallTransaction'
import {MODPACK_CONTENT_INVENTORY_FILE} from '../../src/main/modpackContentMetadata'
import {modpackConfigIdentities} from '../../src/main/modpackConfigIdentities'
import {modpackModsRoot,modpackOverridesRoot} from '../../src/main/modpackPaths'
import {readModpackManifest} from '../../src/main/modpackService'
import {configModAssociation} from '../../src/shared/contentFileFilters'
import type {ModpackContentKind,ProjectInfo} from '../../src/shared/types'
import type {PackContentPage} from '../shared/packContent'
import {EDITABLE_TEXT} from './filePolicy'
import {serverPackConfigs} from './serverPackArchive'

export async function mobilePackContent(project:ProjectInfo,input:{
  kind?:ModpackContentKind; query?:string; offset?:number; refresh?:boolean
},signal?:AbortSignal):Promise<PackContentPage>{
  if(project.kind!=='modpack')throw Error('只有整合包支持分类浏览')
  signal?.throwIfAborted()
  await assertContentTarget(project.path,path.join(project.path,'modmind.pack.json'))
  await assertContentTarget(project.path,path.join(project.path,MODPACK_CONTENT_INVENTORY_FILE))
  const manifest=await readModpackManifest(project)
  const root=modpackOverridesRoot(project,manifest)
  await assertContentTarget(project.path,path.join(root,'.content-probe'))
  const inventory=await listModpackContent(project,input.refresh===true,signal)
  const clientPreset=(file:string)=>/^(options|optionsshaders)\.txt$/i.test(file)
  const kindOf=(item:(typeof inventory.items)[number]):ModpackContentKind=>{
    if(!item.directory&&clientPreset(item.path))return 'client'
    if(item.path.toLowerCase().startsWith('serverconfig/'))return 'server'
    if(item.kind==='config'&&item.delivery!=='remote'&&!EDITABLE_TEXT.test(item.path))return 'other'
    return item.kind
  }
  const query=input.query?.trim().toLowerCase()??''
  const selected=inventory.items.filter(item=>(!input.kind||kindOf(item)===input.kind)&&item.path.toLowerCase().includes(query))
  const serverEntries:PackContentPage['entries']=input.kind==='server'?(await serverPackConfigs(project,signal??AbortSignal.timeout(30_000))).files
    .filter(file=>path.relative(project.path,file.file).split(path.sep)[0]==='server-overrides')
    .map<PackContentPage['entries'][number]>(file=>({
      path:path.relative(project.path,file.file).split(path.sep).join('/'),
      kind:'server',scope:'server',directory:false,present:true,bytes:file.bytes,editable:EDITABLE_TEXT.test(file.relative)
    })).filter(file=>file.path.toLowerCase().includes(query)):[]
  const offset=input.offset??0
  const total=selected.length+serverEntries.length
  const page=selected.slice(offset,offset+24)
  const hasConfig=page.some(item=>['config','server'].includes(kindOf(item)))
  if(hasConfig)await assertContentTarget(project.path,path.join(modpackModsRoot(project,manifest),'.content-probe'))
  const identities=hasConfig?await modpackConfigIdentities(project):[]
  const entries:PackContentPage['entries']=await Promise.all(page.map(async item=>{
    signal?.throwIfAborted()
    const target=path.resolve(root,...item.path.split('/'))
    await assertContentTarget(project.path,target)
    const stat=await fs.lstat(target).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error})
    const kind=kindOf(item)
    const ownerHint=configModAssociation(item.path,identities)
    const directory=stat?.isDirectory()??Boolean(item.directory)
    const source=item.sourceUrl&&URL.canParse(item.sourceUrl)?new URL(item.sourceUrl):undefined
    const projectPath=path.relative(project.path,target).split(path.sep).join('/')
    return {
      path:projectPath,kind,scope:kind==='server'&&item.delivery!=='remote'?'server':kind==='client'&&clientPreset(item.path)?'client':item.scope,
      directory,present:Boolean(stat?.isFile()||stat?.isDirectory()),
      editable:Boolean(stat?.isFile()&&EDITABLE_TEXT.test(item.path)),
      ...(stat?.isFile()?{bytes:stat.size}:{}),
      ...(source?{recordedOrigin:source.hostname}:{}),
      ...(ownerHint?{ownerHint}:{})
    }
  }))
  entries.push(...serverEntries.slice(Math.max(0,offset-selected.length),Math.max(0,offset+24-selected.length)))
  return {entries,total,nextOffset:offset+entries.length<total?offset+entries.length:null}
}
