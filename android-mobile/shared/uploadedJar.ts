export const uploadedJarPath = (relative: string) => /\.jar$/i.test(relative)
export const maxUploadedJarEntries = 8192
export const jarDescriptors = ['META-INF/MANIFEST.MF', 'fabric.mod.json', 'quilt.mod.json', 'META-INF/mods.toml', 'META-INF/neoforge.mods.toml', 'plugin.yml', 'paper-plugin.yml', 'velocity-plugin.json', 'bungee.yml'] as const
export type JarDescriptor = typeof jarDescriptors[number]

export interface UploadedJarSource { path: string; revision: string; bytes: number; sha256: string }
export interface JarEntryFingerprint { path: string; size: number; crc32: number }

export interface UploadedJarPage {
  source: UploadedJarSource
  summary: { entries: number; classEntries: number; nestedJars: number }
  descriptors: JarDescriptor[]
  offset: number
  nextOffset: number | null
  entries: JarEntryFingerprint[]
  descriptor?: { path: JarDescriptor; text: string }
}

export interface JarComparisonSource extends UploadedJarSource {
  declaredVersion?: { value: string; descriptor: JarDescriptor }
}

export interface JarEntryChange {
  path: string
  change: 'added' | 'removed' | 'changed'
  before?: Omit<JarEntryFingerprint, 'path'>
  after?: Omit<JarEntryFingerprint, 'path'>
}

export interface UploadedJarComparison {
  before: JarComparisonSource
  after: JarComparisonSource
  method: 'zip-entry-crc32-size'
  runtimeCompatibility: 'not_evaluated'
  summary: { added: number; removed: number; changed: number; unchanged: number; affectedBytesBefore: number; affectedBytesAfter: number }
  offset: number
  nextOffset: number | null
  entries: JarEntryChange[]
}
