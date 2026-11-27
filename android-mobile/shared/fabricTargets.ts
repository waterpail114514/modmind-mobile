export const mobileFabricTargets = {
  '1.21.1': { loaderVersion: '0.19.3', javaVersion: 21 },
  '1.20.1': { loaderVersion: '0.19.3', apiVersion: '0.92.11+1.20.1', javaVersion: 17 },
  '1.20.4': { loaderVersion: '0.19.3', apiVersion: '0.97.3+1.20.4', javaVersion: 17 },
  '1.21.4': { loaderVersion: '0.19.3', apiVersion: '0.119.4+1.21.4', javaVersion: 21 },
  '1.21.11': { loaderVersion: '0.19.3', apiVersion: '0.141.6+1.21.11', javaVersion: 21 }
} as const

export type MobileFabricVersion = keyof typeof mobileFabricTargets
export const defaultMobileFabricVersion: MobileFabricVersion = '1.21.1'
export const mobileFabricVersions = Object.keys(mobileFabricTargets) as MobileFabricVersion[]

export function mobileFabricTarget(loader: string, minecraftVersion: string) {
  return loader === 'fabric' && Object.hasOwn(mobileFabricTargets, minecraftVersion)
    ? mobileFabricTargets[minecraftVersion as MobileFabricVersion] : undefined
}
