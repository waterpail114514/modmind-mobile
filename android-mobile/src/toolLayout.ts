export const projectToolEntries = [
  ['image-studio','图片工坊'], ['execution-tools','执行工具'], ['mods','模组与下载'], ['dependencies','开发依赖与联动'], ['files', '项目文件'], ['tasks', '构建与导出'], ['game-server', '本地服务端'],
  ['notes', '项目知识'], ['resource-packs', '资源包'], ['data-packs', '数据包'], ['item-catalog', '原版物品'], ['item-assets','物品资源'], ['patchouli','Patchouli 指南书'], ['ftb-quests','FTB 任务书'], ['keybinds','玩家预设'], ['buildings','建筑场景'], ['music','音乐制作'], ['skins','皮肤工坊'], ['iris','Iris 光影'], ['sounds','声音工坊'], ['developer','扩展开发'], ['extensions','功能管理']
] as const

export type ProjectToolId = typeof projectToolEntries[number][0]
export type ToolLayoutEntry = {id:ProjectToolId;group:'main'|'more';hidden:boolean}
export type WorkspaceMode = 'beginner'|'advanced'
export const workspaceModeStorageKey='modmind.mobile.workspace-mode'

export const defaultToolLayout: ToolLayoutEntry[] = projectToolEntries.map(([id])=>({id,group:id==='image-studio'||id==='mods'||id==='dependencies'||id==='execution-tools'||id==='item-assets'||id==='patchouli'||id==='ftb-quests'||id==='keybinds'||id==='buildings'||id==='music'||id==='skins'||id==='iris'||id==='sounds'||id==='developer'||id==='extensions'?'more':'main',hidden:false}))
export const toolLayoutStorageKey='modmind.mobile.tool-layout'

export function isPrimaryTool(id:ProjectToolId) {
  return id==='files'||id==='tasks'
}

export function readWorkspaceMode():WorkspaceMode {
  try {return localStorage.getItem(workspaceModeStorageKey)==='beginner'?'beginner':'advanced'}
  catch {return 'advanced'}
}

export function readToolLayout():ToolLayoutEntry[] {
  try {
    const value:unknown=JSON.parse(localStorage.getItem(toolLayoutStorageKey)??'[]')
    if(!Array.isArray(value))return defaultToolLayout
    const remaining=new Set(projectToolEntries.map(([id])=>id))
    const entries:ToolLayoutEntry[]=[]
    for(const entry of value.slice(0,projectToolEntries.length)) {
      if(!entry||!remaining.delete(entry.id))continue
      const id:ProjectToolId=entry.id
      entries.push({id,group:entry.group==='more'?'more':'main',hidden:!isPrimaryTool(id)&&entry.hidden===true})
    }
    return [...entries,...defaultToolLayout.filter(entry=>remaining.has(entry.id))]
  }catch{return defaultToolLayout}
}
