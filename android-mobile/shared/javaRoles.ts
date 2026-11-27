import type {BuildPreparation} from './buildPreparation'

export interface MobileJavaRoles {
  availableBytes:number
  runtime:{major:number;version:string;source:'bundled'|'host'}|null
  game:{version:string;minimumMajor:number;server:{downloadBytes:number;unpackedMiB:number}|null}|null
  build:{minimumMajor:number;targetMajor:number|null;preparation:BuildPreparation}|null
  tools:{major:21;component:'Vineflower';downloadBytes:number}
}
