export interface BuildPreparation {
  distribution: { version: string; variant: 'bin' | 'all'; host: string; sha256Pinned: boolean; ready: boolean } | null
  maven?: { version: string; bytes: number; host: string; sha512: string; ready: boolean }
  neoForge?: { officialInputsCached: boolean }
  dependencyDownloadBytes: null
}
