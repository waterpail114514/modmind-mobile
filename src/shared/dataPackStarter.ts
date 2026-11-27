import { dataPackVersion } from './dataPack'

export function dataPackStarterMetadata(minecraftVersion: string, name: string): string {
  const description = `${name} data pack`
  const modern = minecraftVersion === '26.3' ? [121, 0] : minecraftVersion === '1.21.11' ? [94, 1] : undefined
  const legacyFormats: Record<string, number> = { '1.20.1': 15, '1.20.4': 26, '1.20.6': 41, '1.21.4': 61 }
  const pack = modern
    ? { description, min_format: modern, max_format: modern }
    : { description, pack_format: legacyFormats[minecraftVersion] ?? 48 }
  return `${JSON.stringify({ pack }, null, 2)}\n`
}

export function dataPackStarterPath(minecraftVersion: string, path: string): string {
  return dataPackVersion(minecraftVersion, '1.21') ? path.replace(/(^|\/)data\/([^/]+)\/functions\//, '$1data/$2/function/') : path
}
