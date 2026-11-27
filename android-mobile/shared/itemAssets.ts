import type {ItemEditorState,ManagedItem} from '../../src/shared/itemEditor'

export type ItemAssetEvidence={
  id:string
  names:{zh_cn:{path:string;value?:string};en_us:{path:string;value?:string}}
  model:{path:string;texture?:string}
  texture?:{path:string;sha256:string}
  diagnostics:{path:string;message:string}[]
}
export type MobileItemAssets=ItemEditorState&{evidence?:ItemAssetEvidence}
export type MobileItemAssetInput={revision:number;itemId:string;chineseName:string;englishName:string;mode:'create'|'update';sourcePath?:string;texture?:string}&Partial<Pick<ManagedItem,'kind'|'stackSize'|'durability'|'tier'|'attackDamage'|'attackSpeed'|'armorSlot'|'armorMaterial'>>
