export interface MobileUpdateState {
  phase: 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'downloaded' | 'error'
  currentVersion: string
  currentCode?: number
  latestVersion?: string
  latestCode?: number
  history?: {version:string; code:number; notes:string}[]
  downloadedBytes?: number
  totalBytes?: number
  message?: string
}
