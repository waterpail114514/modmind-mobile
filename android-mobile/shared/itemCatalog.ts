import type { VanillaItem } from '../../src/shared/itemEditor'

export const catalogVersions = ['1.20.1', '1.21.1'] as const
export const catalogPageSize = 40
export const catalogKinds = {
  item: '物品', block: '方块', sword: '剑', pickaxe: '镐', axe: '斧', shovel: '锹', hoe: '锄', armor: '护甲'
} as const
export interface ItemCatalogPage {
  version: string
  supported: boolean
  items: VanillaItem[]
  total: number
  nextOffset: number | null
}

export type ItemReference={
  id:string
  version:string
  item?:VanillaItem
  displayName?:string
  nameSource?:'bundled'|'project'
  dataUrl?:string
  icon?:{width:number;height:number;sha256:string;packId:string;path:string;modelPath?:string;blockTexture?:true}
  diagnostics:{code:'missing'|'unreadable'|'unsupported';message:string;packId?:string;path?:string}[]
}
