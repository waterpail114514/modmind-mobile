export const maxUploadedLogBytes = 16 * 1024 * 1024
export const uploadedLogPath = (relative: string) => /(?:\.log|(?:^|\/)crash-[^/]+\.txt)$/i.test(relative)

export interface UploadedLogPage {
  source: { path: string; revision: string; bytes: number }
  startLine: number
  scannedTo: number
  nextLine: number | null
  rows: { line: number; text: string; severity: 'error' | 'warning' | 'info'; omitted?: true }[]
}
