export interface PackUiAsset {
  path:string
  kind:'image'|'text'
  size:number
  sha256:string
  versions:Array<{id:string;label:string;createdAt:string;sha256:string}>
}
