import type {ModpackModuleSide} from '../../src/shared/types'

export type ModuleServerChoice={
  excluded:boolean
  lastChange?:{sha256:string;included:boolean}
}

export interface ModuleAssociationPreview {
  operation:'remove'|'restore'
  namespace:string
  name:string
  side:ModpackModuleSide
  revision:string
  source:{state:'present'|'missing'|'external'|'unavailable';path?:string;buildable?:boolean}
  artifact:{state:'verified'|'missing'|'invalid';name:string;size?:number;sha256?:string;entry?:string}
  references:{
    manifest:'modmind.pack.json'
    serverKey:string
    serverChoice:ModuleServerChoice
    serverState:'selected'|'excluded'|'skipped'|'conflict'
    bundled:'include'|'requires_build'|'conflict'
    deploymentRequiresRefresh:true
  }
}
