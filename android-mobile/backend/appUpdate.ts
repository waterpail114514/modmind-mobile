import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { verifiedDownload } from '../../src/main/downloadService'
import { fetchAppRelease } from './releaseCatalogClient'
import configuration from '../shared/release-config.json'
import build from '../shared/release-build.json'
import type { AppRelease, ReleaseSource } from '../shared/releaseCatalog'
import type { MobileUpdateState } from '../shared/appUpdate'
import history from '../shared/mobile-release-history.json'

export class MobileAppUpdater {
  private state: MobileUpdateState
  private release?: AppRelease
  private controller?: AbortController
  private checking = false
  private readonly directory: string

  constructor(root: string, private readonly version: string) {
    this.directory = path.join(root, 'app-updates')
    this.state = { phase: 'idle', currentVersion: version }
  }

  snapshot(): MobileUpdateState {
    return { ...this.state, currentCode:build.versionCode, latestCode:this.release?.versionCode, history }
  }

  async check(): Promise<MobileUpdateState> {
    if (this.controller || this.checking) return this.snapshot()
    this.checking = true
    this.state = { phase: 'checking', currentVersion: this.version }
    try {
      const release = await fetchAppRelease(configuration as ReleaseSource, 'android', 'arm64')
      this.release = release
      if (release.versionCode === build.versionCode && release.version !== this.version) throw Error('同一 Android 构建号对应了不同版本，请核对发行目录')
      const available = release.versionCode! > build.versionCode
      this.state = { phase: available ? 'available' : 'current', currentVersion: this.version, latestVersion: release.version }
      if (available) {
        const apk = release.files.find(file => file.name.endsWith('.apk'))
        if (!apk) throw new Error('发行目录缺少 APK')
        const ready = await fs.readFile(path.join(this.directory, 'ready.json'), 'utf8').then(JSON.parse, () => null)
        if (ready?.sha256 === apk.sha256 && await this.validCachedApk(apk.sha256, apk.size)) this.state.phase = 'downloaded'
      }
      return this.snapshot()
    } catch (error) {
      this.state = { phase: 'error', currentVersion: this.version, message: error instanceof Error ? error.message : String(error) }
      throw error
    } finally { this.checking = false }
  }

  private async validCachedApk(expected: string, size: number): Promise<boolean> {
    try {
      const file = path.join(this.directory, 'update.apk')
      if ((await fs.stat(file)).size !== size) return false
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(file)) hash.update(bytes)
      return hash.digest('hex') === expected
    } catch { return false }
  }

  async invoke(operation: string): Promise<MobileUpdateState> {
    if (operation === 'status') return this.snapshot()
    if (operation === 'check') return this.check()
    if (operation === 'cancel') { this.controller?.abort(); return this.snapshot() }
    if (operation !== 'download') throw new Error('更新操作无效')
    if (this.controller || this.checking) throw new Error('更新正在进行')
    const release = this.release
    const apk = release?.files.find(file => file.name.endsWith('.apk'))
    if (!apk || !release || release.versionCode! <= build.versionCode || this.state.phase === 'error' || this.state.phase === 'checking') throw new Error('请先检查可用更新')
    await fs.mkdir(this.directory, { recursive: true })
    const controller = new AbortController()
    this.controller = controller
    this.state = { phase: 'downloading', currentVersion: this.version, latestVersion: release.version, totalBytes: apk.size, downloadedBytes: 0 }
    void verifiedDownload.download({
      sources: [{ id: 'app-update', label: 'ModMind 更新', url: apk.url }],
      destination: path.join(this.directory, 'update.apk'), expectedHash: { algorithm: 'sha256', value: apk.sha256 },
      maxBytes: apk.size, timeoutMs: 120_000, retriesPerSource: 2, resume: true, signal: controller.signal,
      onProgress: progress => { this.state = { ...this.state, downloadedBytes: progress.downloaded } }
    }).then(async () => {
      if (!await this.validCachedApk(apk.sha256, apk.size)) throw new Error('APK 校验失败，请重试')
      const ready = path.join(this.directory, 'ready.json')
      const temporary = ready + '.tmp'
      await fs.writeFile(temporary, JSON.stringify({ version: release.version, versionCode: release.versionCode, sha256: apk.sha256, certificateSha256: release.certificateSha256 }), { mode: 0o600 })
      await fs.rename(temporary, ready)
      this.state = { ...this.state, phase: 'downloaded', downloadedBytes: apk.size }
    }).catch(error => {
      this.state = { ...this.state, phase: controller.signal.aborted ? 'available' : 'error', message: controller.signal.aborted ? '下载已取消，可继续下载' : error.message }
    }).finally(() => { this.controller = undefined })
    return this.snapshot()
  }
}
