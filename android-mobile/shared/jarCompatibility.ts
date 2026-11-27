import type {JarComparisonSource} from './uploadedJar'

export type JarReferenceRisk = {
  symbol:string
  sourceClass:string
  baselineEntry:string
  targetEntry?:string
  status:'missing'|'changed'|'versioned'
}

export type JarCompatibilityPage = {
  source:JarComparisonSource
  before:JarComparisonSource
  after:JarComparisonSource
  revision:string
  runtime:'not_evaluated'
  offset:number
  nextOffset:number|null
  coverage:{scanned:number;skipped:number;total:number;versioned:number}
  findings:JarReferenceRisk[]
  totalFindings:number
}
