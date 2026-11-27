import path from 'node:path'
import {modpackOverridesRoot} from '../../src/main/modpackPaths'
import {MODPACK_MANIFEST,readModpackManifest} from '../../src/main/modpackService'
import {withProjectMutation} from '../../src/main/projectMutation'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {ProjectInfo} from '../../src/shared/types'
import {isPlayerPresetValue,playerPresetFields,playerPresetKeys,playerPresetVersions,
  type PlayerPreset,type PlayerPresetChanges,type PlayerPresetIssue,type PlayerPresetKey} from '../shared/playerPreset'
import {WorkspaceError,type MobileWorkspace} from './workspace'

type Project=ProjectInfo&{id:string}
type Mutation={path:string;version:string;revision:string}&({changes:PlayerPresetChanges}|{confirmed:true;expectedPreviousRevision?:string})

function parse(content:string) {
  const lines=content.split(/(\r\n|\n|\r)/)
  type Field={index:number;before:string;after:string;value:number|boolean|null;error?:'format'|'range'}
  const fields=new Map<PlayerPresetKey,Field[]>()
  for(let index=0;index<lines.length;index+=2){
    const raw=lines[index],bom=index===0&&raw.startsWith('\uFEFF')?'\uFEFF':''
    const line=raw.slice(bom.length),colon=line.indexOf(':')
    const rawKey=colon===-1?line:line.slice(0,colon)
    const key=rawKey.trim().split(/[\s=]/,1)[0] as PlayerPresetKey
    if(!Object.hasOwn(playerPresetFields,key))continue
    const field=playerPresetFields[key]
    const token=colon>=0&&rawKey===key?line.slice(colon+1).match('min' in field
      ?/^([ \t]*)(-?(?:0|[1-9]\d*))([ \t]*)$/ : /^([ \t]*)(true|false)([ \t]*)$/):null
    const value=token?('min' in field?Number(token[2]):token[2]==='true'):null
    const row:Field={index,before:bom+key+':'+(token?.[1]??''),after:token?.[3]??'',value,
      error:!token?'format':isPlayerPresetValue(key,value)?undefined:'range'}
    const found=fields.get(key)
    if(found)found.push(row)
    else fields.set(key,[row])
  }
  const values=Object.fromEntries(playerPresetKeys.flatMap(key=>{
    const rows=fields.get(key)
    return rows?.length===1&&!rows[0].error?[[key,rows[0].value]]:[]
  })) as PlayerPresetChanges
  const issues:PlayerPresetIssue[]=[]
  for(const [key,rows] of fields){
    const groups=[['duplicate',rows.length>1?rows:[]],['format',rows.filter(row=>row.error==='format')],
      ['range',rows.filter(row=>row.error==='range')]] as const
    for(const [type,invalid] of groups)if(invalid.length)issues.push({key,type,lines:invalid.slice(0,12).map(row=>row.index/2+1),count:invalid.length})
  }
  return {values,issues,fields,lines}
}

export function mobilePlayerPreset(workspace:MobileWorkspace,project:Project,input?:Mutation,signal?:AbortSignal) {
  return withProjectMutation(project.path,async():Promise<PlayerPreset>=>{
    signal?.throwIfAborted()
    await scopedFilePath(project.path,MODPACK_MANIFEST)
    const manifest=await readModpackManifest(project)
    const version=project.minecraftVersion
    if(manifest.minecraftVersion!==version)throw new WorkspaceError('CONFLICT','整合包清单的 Minecraft 版本与项目不同')
    const relative=path.relative(project.path,path.join(modpackOverridesRoot(project,manifest),'options.txt')).split(path.sep).join('/')
    const supported=playerPresetVersions.some(target=>target===version)
    const read=()=>workspace.read(project.id,relative,undefined,true)
    let document=await read()
    if(input){
      if(!supported)throw new WorkspaceError('PRESET_VERSION','此版本请使用原始文件编辑器')
      if(input.path!==relative||input.version!==version||document.revision!==input.revision)throw new WorkspaceError('CONFLICT','玩家预设已变化，请重新读取')
      if('confirmed' in input){
        signal?.throwIfAborted()
        await workspace.restore(project.id,relative,input.revision,input.expectedPreviousRevision)
      }else{
        const {values,issues,fields,lines}=parse(document.content)
        const issue=issues[0]
        if(issue)throw new WorkspaceError('PRESET_FORMAT',`第 ${issue.lines.join('、')} 行的${playerPresetFields[issue.key].label}有冲突或格式错误，请检查原始文件`)
        for(const key of playerPresetKeys){
          const value=input.changes[key]
          if(value===undefined)continue
          const row=fields.get(key)?.[0]
          if(!row||!isPlayerPresetValue(key,value))throw new WorkspaceError('PRESET_FIELD',`${playerPresetFields[key].label}未设置或超出范围`)
          if(values[key]!==value)lines[row.index]=row.before+String(value)+row.after
        }
        const content=lines.join('')
        signal?.throwIfAborted()
        if(content!==document.content)await workspace.save(project.id,{path:relative,content,revision:input.revision})
      }
      document=await read()
    }
    const {values,issues}=supported?parse(document.content):{values:{},issues:[]}
    return {path:relative,version,supported,exists:document.exists,revision:document.revision,values,issues}
  })
}
