export const turnCapabilityOptions = [
  ['files','文件写入'],
  ['build','构建与检查'],
  ['content','整合包内容'],
  ['assets','图片与模型'],
  ['research','JAR 与日志'],
  ['server','游戏服务端']
] as const

export type TurnCapability = typeof turnCapabilityOptions[number][0]
export const allTurnCapabilities=turnCapabilityOptions.map(([id])=>id)

export function toolCapability(action:string,operation:string):TurnCapability|undefined {
  if(operation.startsWith('developer_'))return 'files'
  if(action==='raster'||operation==='model_plan'||operation.startsWith('model_preview_')||operation.startsWith('skin_')||operation.startsWith('iris_')||operation.startsWith('sound_'))return 'assets'
  if(action==='setup'||action==='delegations')return 'files'
  if(action==='git')return 'files'
  if(action==='command')return 'files'
  if(action==='mods')return 'content'
  if(action==='dependencies'&&['apply','relationship_role','relationship_remove'].includes(operation)||action==='transactions'&&operation==='undo')return 'files'
  if(operation.startsWith('mapping_')||operation==='decompile_jar'||['jar_sources','uploaded_jar','uploaded_log','compare_jars'].includes(operation))return 'research'
  if(operation==='jar_adopt_sources')return 'files'
  if(operation.startsWith('server_')||operation==='game_server')return 'server'
  if(action==='task'||['build_preparation','check','modules','test_matrix','ci_workflow'].includes(operation)||operation.startsWith('module_'))return 'build'
  if(operation.startsWith('modpack_')||operation.startsWith('shaderpack_')||operation.startsWith('data_pack')||operation.startsWith('patchouli_')||operation.startsWith('ftb_')||operation.startsWith('player_preset_')||['pack','pack_exports','item_catalog','item_reference','remove_mod','export'].includes(operation))return 'content'
  if(operation.startsWith('resource_pack')||operation.startsWith('ui_asset_')||operation.startsWith('building_')||(['studio','images','models'].includes(action)&&!['notes','note_save'].includes(operation)))return 'assets'
  if(action==='write'||(action==='project'&&!['scan','search','snapshots','snapshot_compare','snapshot_compare_file','recycle','directory_info'].includes(operation))||operation==='note_save')return 'files'
}

export function allowsTurnTool(capabilities:readonly TurnCapability[]|undefined,action:string,operation:string) {
  const required=toolCapability(action,operation)
  return !required||!capabilities||capabilities.includes(required)
}
