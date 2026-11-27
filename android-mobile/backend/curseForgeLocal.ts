import {parseCurseForgeReferences,type CurseForgePackState} from '../../src/main/curseForgePackMetadata'
import {assertManagedPath} from './filePolicy'

type CurseForgeManifest = {
  manifestType?: unknown
  manifestVersion?: unknown
  name?: unknown
  minecraft?: {version?: unknown;modLoaders?: unknown}
  files?: unknown
  overrides?: unknown
}

export function parseLocalCurseForgeManifest(input: unknown) {
  const manifest = input as CurseForgeManifest | null
  if (manifest?.manifestType !== 'minecraftModpack') return null
  if (manifest.manifestVersion !== 1) throw Error('不支持此 CurseForge 清单版本')
  const minecraftVersion = manifest.minecraft?.version
  if (typeof minecraftVersion !== 'string' || !/^\d[\w.+-]{0,39}$/.test(minecraftVersion)) throw Error('CurseForge 清单缺少有效的 Minecraft 版本')

  const loaders: {id?: unknown;primary?: boolean}[] = Array.isArray(manifest.minecraft?.modLoaders) ? manifest.minecraft.modLoaders.filter(entry => entry && typeof entry === 'object') : []
  const primaryLoader = loaders.find(entry => entry.primary === true) ?? loaders[0]
  const loaderId = typeof primaryLoader?.id === 'string' ? primaryLoader.id : ''
  const loader = /^(fabric|forge|neoforge|quilt)(?:-loader)?-([A-Za-z0-9][\w.+-]{0,79})$/i.exec(loaderId)
  if (!loader) throw Error('CurseForge 清单缺少有效的主模组加载器')

  const overrides = manifest.overrides ?? 'overrides'
  if (typeof overrides !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(overrides) || overrides.endsWith('.') || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(overrides)
    || /^(?:mods|client-overrides|server-overrides|manifest\.json|modmind\.project\.json|modmind\.pack\.json)$/i.test(overrides)) throw Error('CurseForge 清单的覆盖目录无效')
  assertManagedPath(overrides.toLowerCase())

  const state: CurseForgePackState = {
    version:1,
    files:parseCurseForgeReferences(manifest.files).map(reference => ({...reference,status:'pending'}))
  }
  return {
    name:typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : undefined,
    minecraftVersion, loader:loader[1].toLowerCase(), loaderVersion:loader[2], overrides, state,
    required:state.files.filter(reference => reference.required).length
  }
}
