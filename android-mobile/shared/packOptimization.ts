import {BUILTIN_OPTIMIZATION_PROFILES} from '../../feature-plugins/modpack-automation/src/shared/optimizationProfiles'

export const optimizationProfileIds=['safe-client','server-balanced'] as const
export type OptimizationProfileId=typeof optimizationProfileIds[number]
export const optimizationProfiles=optimizationProfileIds.map(id=>{
  const {optional,excluded}=BUILTIN_OPTIMIZATION_PROFILES.find(profile=>profile.id===id)!
  return {id,name:id==='safe-client'?'安全客户端':'均衡服务端',optional,excluded}
})
type OptimizationKey='renderDistance'|'simulationDistance'|'maxFps'
export type OptimizationPreview={path:string;version:string;loader:string;revision:string|null;
  changes:{key:OptimizationKey;before:number;after:number}[];
  skipped:OptimizationKey[];blocked?:string}
export type OptimizationReceipt={path:string;version:string;revision:string;previousRevision:string}
