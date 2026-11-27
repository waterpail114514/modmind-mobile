export type SnapshotChange='conflict'|'replace'|'add'|'retain'|'same'
export const snapshotChanges:SnapshotChange[]=['conflict','replace','add','retain','same']
export const snapshotComparisonPageSize=32
export type SnapshotFileVersion={size:number;sha256:string}
export type SnapshotComparisonEntry={path:string;change:SnapshotChange;current?:SnapshotFileVersion;snapshot?:SnapshotFileVersion}
export type SnapshotComparisonPage={
  snapshotId:string
  revision:string
  counts:Record<SnapshotChange,number>
  entries:SnapshotComparisonEntry[]
  nextOffset:number|null
}
export type SnapshotComparisonFile=SnapshotComparisonEntry&{
  index:number
  count:number
  currentText?:string
  snapshotText?:string
  currentTextUnavailable?:boolean
  snapshotTextUnavailable?:boolean
}
