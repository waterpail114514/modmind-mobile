import { bedrockTargets, neteaseTargets } from '../../src/shared/addonTargets'

export const mobileAddonPlatforms = ['bedrock', 'netease-pc', 'netease-mobile'] as const
type AddonPlatform = typeof mobileAddonPlatforms[number]
const names: Record<AddonPlatform, string> = { bedrock: '基岩版', 'netease-pc': '网易电脑版', 'netease-mobile': '网易手机版' }

export const mobileAddonTargets = [
  ...bedrockTargets.map(({ engine, api }) => ({ loader: 'bedrock' as const, minecraftVersion: engine, apiVersion: api, loaderVersion: 'script-api-' + api })),
  ...neteaseTargets.flatMap(({ sdk }) => (['netease-pc', 'netease-mobile'] as const).map(loader =>
    ({ loader, minecraftVersion: sdk, apiVersion: sdk, loaderVersion: 'netease-modsdk-' + sdk })))
].map(target => ({
  ...target,
  javaVersion: 0,
  label: `${names[target.loader]} ${target.loader === 'bedrock' ? '' : 'ModSDK '}${target.minecraftVersion}`
}))

export function mobileAddonTarget(loader: string, minecraftVersion: string) {
  return mobileAddonTargets.find(target => target.loader === loader && target.minecraftVersion === minecraftVersion)
}
