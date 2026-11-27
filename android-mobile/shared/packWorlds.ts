export type PackWorld = {
  path:string
  name:string
  dataVersion?:number
  files:number
  bytes:number
  revision:string
}

export type PackWorldImport = Omit<PackWorld,'revision'> & {
  source:string
  archiveBytes:number
  requiredBytes:number
  revision:string
}
