import {promises as fs} from 'node:fs'
import path from 'node:path'
import {decodeResourcePng} from './resourcePng'
import {validateSkinPixels, type SkinModel} from '../../src/shared/minecraftSkin'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import type {MobileWorkspace} from './workspace'

const fileSuffix = '.skin.json'
function projectFile(name: string) {
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_ -]{0,59}$/u.test(name)) throw Error('皮肤名称限 60 个字，可用文字、数字、空格、横线和下划线')
  return 'skins/' + name.normalize('NFC').toLowerCase() + fileSuffix
}
function decode(model: SkinModel, image: string) {
  if (model !== 'classic' && model !== 'slim') throw Error('请选择 Classic 或 Slim')
  if (typeof image !== 'string' || image.length > 65536 || !/^data:image\/png;base64,[A-Za-z\d+/]+={0,2}$/.test(image)) throw Error('请选择 64×64 PNG 皮肤')
  const bytes = Buffer.from(image.slice(22),'base64')
  const decoded=decodeResourcePng(bytes,{side:64,pixels:4096})
  if (decoded.width!==64 || decoded.height!==64) throw Error('皮肤尺寸必须为 64×64 PNG')
  return {bytes, validation:validateSkinPixels(decoded.data,model)}
}
export async function skinOperation(workspace: MobileWorkspace, id: string, input: {
  operation:string; name:string; model:SkinModel; image:string; revision:string|null; offset?:number
}) {
  if (input.operation === 'skin_list') {
    try {
      const page = await workspace.files(id,'skins',input.offset)
      return {names:page.entries.filter(row=>!row.directory && row.name.endsWith(fileSuffix)).map(row=>row.name.slice(0,-fileSuffix.length)),nextOffset:page.nextOffset}
    } catch (e) {if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {names:[],nextOffset:null}; throw e}
  }
  if (input.operation === 'skin_validate') return decode(input.model,input.image).validation
  const file = projectFile(input.name)
  if (input.operation === 'skin_save') {
    const {validation} = decode(input.model,input.image)
    if (!validation.passed) throw Error(validation.errors[0].message+' '+validation.errors[0].xy?.join(','))
    const saved = await workspace.save(id,{path:file,revision:input.revision,content:JSON.stringify({version:1,model:input.model,image:input.image})})
    return {path:file,revision:saved.revision,validation}
  }
  if (input.operation === 'skin_restore') await workspace.restore(id,file,input.revision)
  const saved = await workspace.read(id,file,undefined,true)
  if (!saved.exists) throw Error('皮肤记录已移走')
  const row = JSON.parse(saved.content)
  if (row.version!==1) throw Error('不支持此皮肤记录版本')
  const {bytes,validation} = decode(row.model,row.image)
  if (input.operation === 'skin_export') {
    if (!validation.passed || saved.revision!==input.revision) throw Error('请重新读取并校验皮肤后导出')
    const project = await workspace.project(id), exports = await scopedFilePath(project.path,'exports')
    await fs.mkdir(exports,{recursive:true})
    const tmp = await fs.mkdtemp(path.join(exports,'skin-')), output=path.join(tmp,path.basename(file,fileSuffix)+'.png')
    try {await fs.writeFile(output,bytes,{flag:'wx'}); return await workspace.artifact(id,output,true)}
    finally {await fs.rm(output,{force:true}); await fs.rmdir(tmp)}
  }
  return {model:row.model,image:row.image,revision:saved.revision,path:file,validation}
}
