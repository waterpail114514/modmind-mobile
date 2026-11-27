import { mobileFabricTarget } from './fabricTargets'

export const mobileJava17ModVersion = '1.20.1'
export const mobileQuiltVersion = mobileJava17ModVersion
export const mobileNeoForgeVersion = '1.21.1'
const quiltTarget = { loaderVersion: '0.27.1', apiVersion: '7.7.0+0.92.2-1.20.1', qslVersion: '6.3.0+1.20.1', javaVersion: 17 } as const
const forgeTarget = { loaderVersion: '1.20.1-47.4.0', javaVersion: 17 } as const
const neoForgeTarget = { loaderVersion: '21.1.244', javaVersion: 21 } as const

export function mobileQuiltTarget(loader: string, version: string) {
  return loader === 'quilt' && version === mobileJava17ModVersion ? quiltTarget : undefined
}

export function mobileManagedJava17Target(loader: string, version: string) {
  return loader === 'forge' && version === mobileJava17ModVersion ? forgeTarget : mobileQuiltTarget(loader, version)
}

export function mobileManagedModTarget(loader: string, version: string) {
  return loader === 'neoforge' && version === mobileNeoForgeVersion ? neoForgeTarget : mobileManagedJava17Target(loader, version)
}

export function mobileModTarget(loader: string, version: string) {
  return mobileFabricTarget(loader, version) ?? mobileManagedModTarget(loader, version)
}
