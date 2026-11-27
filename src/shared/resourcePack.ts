import type { FtbQuestIconResult } from './types'

export type ResourceCategory = 'all' | 'image' | 'model' | 'audio' | 'language' | 'font' | 'other'
export function resourceCategory(file: string): Exclude<ResourceCategory, 'all'> {
  if (/\.(?:png(?:\.mcmeta)?|jpe?g|webp|gif)$/i.test(file)) return 'image'
  if (/\.bbmodel$/i.test(file) || /(?:^|\/)models\/.+\.json$/i.test(file)) return 'model'
  if (/\.(?:ogg|mp3|wav)$/i.test(file) || /(?:^|\/)sounds\.json$/i.test(file)) return 'audio'
  if (/(?:^|\/)lang\//.test(file)) return 'language'
  if (/(?:^|\/)font\//.test(file) || /\.(?:ttf|otf)$/i.test(file)) return 'font'
  return 'other'
}

export interface ResourceModelPreview {
  icon: FtbQuestIconResult | null
  reason: string
  sources: string[]
  localReferences?: string[]
}

export interface ResourceImageTarget {
  projectPath: string
  id: string
  file: string
  baseline: string
  dataUrl: string
}

export interface ResourceFileContent {
  text?: string
  dataUrl?: string
  baseline: string
  readOnly?: boolean
  unsupported?: string
  size?: number
}

export interface ResourcePackInfo {
  id: string
  path: string
  origin?: 'project' | 'installed'
  readOnly?: boolean
  error?: string
  name: string
  description: string
  packFormat: number | null
  files: Array<{ path: string; size: number; kind: 'image' | 'text' | 'audio' | 'binary' }>
}
export interface ResourcePackIssue { severity: 'error' | 'warning'; path: string; message: string }
export interface ResourcePackValidation { success: boolean; checked: number; issues: ResourcePackIssue[] }
export interface ResourcePackCreate { name: string; description: string; packFormat: number }
export interface ResourcePackApi {
  list: (projectPath: string) => Promise<ResourcePackInfo[]>
  create: (projectPath: string, input: ResourcePackCreate) => Promise<ResourcePackInfo>
  import: (projectPath: string, directory?: boolean) => Promise<ResourcePackInfo | null>
  makeEditable: (projectPath: string, id: string) => Promise<ResourcePackInfo>
  read: (projectPath: string, id: string, file: string) => Promise<ResourceFileContent>
  previewModel: (projectPath: string, id: string, file: string) => Promise<ResourceModelPreview>
  thumbnail: (projectPath: string, id: string, file: string) => Promise<string>
  openModel: (projectPath: string, id: string, file: string) => Promise<import('./modelSource').ResourceModelTarget>
  saveModel: (target: import('./modelSource').ResourceModelTarget) => Promise<string>
  write: (projectPath: string, id: string, file: string, content: string, baseline: string | null) => Promise<ResourcePackInfo>
  importAssets: (projectPath: string, id: string, directory: string) => Promise<ResourcePackInfo | null>
  removeFile: (projectPath: string, id: string, file: string, baseline: string) => Promise<ResourcePackInfo>
  validate: (projectPath: string, id: string) => Promise<ResourcePackValidation>
  export: (projectPath: string, id: string) => Promise<string | null>
  deploy: (projectPath: string, id: string) => Promise<{ path: string; message: string }>
}

export function suggestedResourcePackFormat(version: string): number | null {
  const formats: Record<string, number> = { '1.17': 7, '1.17.1': 7, '1.18': 8, '1.18.1': 8, '1.18.2': 8, '1.19': 9, '1.19.1': 9, '1.19.2': 9, '1.19.3': 12, '1.19.4': 13, '1.20': 15, '1.20.1': 15, '1.20.2': 18, '1.20.3': 22, '1.20.4': 22, '1.20.5': 32, '1.20.6': 32, '1.21': 34, '1.21.1': 34, '1.21.2': 42, '1.21.3': 42, '1.21.4': 46, '1.21.5': 55, '1.21.6': 63, '1.21.7': 64, '1.21.8': 64, '1.21.11': 75 }
  return version === '26.3' ? 97 : formats[version] ?? null
}

/** Modern pack metadata represents the major and minor format separately. */
export function resourcePackMetadata(version: string, format: number, description: string): { pack: Record<string, unknown> } {
  const modern = version === '26.3' && format === 97 ? [97, 1] : version === '1.21.11' && format === 75 ? [75, 0] : undefined
  return { pack: modern
    ? { description, min_format: modern, max_format: modern }
    : { description, pack_format: format } }
}

export function resourcePackFormatMajor(pack: Record<string, unknown> | undefined): number | null {
  const value = pack?.min_format ?? pack?.pack_format
  const major = Array.isArray(value) ? value[0] : value
  return Number.isInteger(major) && Number(major) > 0 ? Number(major) : null
}

export function packFormatRangeIncludes(pack: Record<string, unknown>, target: readonly [major: number, minor: number]): boolean {
  const tuple = (value: unknown, upper: boolean): number[] | null => {
    const parts = Array.isArray(value) ? value : [value]
    if (parts.length < 1 || parts.length > 2 || !parts.every(part => Number.isSafeInteger(part) && part >= 0) || parts[0] === 0) return null
    return [parts[0], parts[1] ?? (upper ? Infinity : 0)]
  }
  const min = tuple(pack.min_format, false), max = tuple(pack.max_format, true)
  const [major, minor] = target
  return Boolean(min && max && (min[0] < major || min[0] === major && min[1] <= minor)
    && (max[0] > major || max[0] === major && max[1] >= minor))
}
