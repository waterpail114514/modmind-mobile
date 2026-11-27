import { promises as fs } from 'node:fs'
import path from 'node:path'
import { gt, inc, valid } from 'semver'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import type { PackExportArtifact } from '../src/types'
import type { ModpackExportMode } from '../../src/shared/production'

const limit = 8
export const initialPackVersion = '0.1.0'
export interface PackExportInput { version?: string; summary?: string; requestId?: string; mode?: ModpackExportMode }

export function packReleaseVersion(value: string, previous?: string) {
  const version = value.trim()
  const nextVersion = inc(version, 'patch')
  if (version.length > 64 || valid(version) !== version || !nextVersion || valid(nextVersion) !== nextVersion) {
    throw Error('版本号须使用 1.2.3 或 1.2.3-beta.1 格式')
  }
  if (previous && !gt(version, previous)) throw Error('此版本已生成或早于现有版本，请使用更高的版本号')
  return {version,nextVersion}
}

export async function readPackExportHistory(root: string) {
  const file = await scopedFilePath(root, 'exports/.mobile-pack-exports.json')
  const text = await fs.readFile(file,'utf8').catch(error => { if (error.code === 'ENOENT') return '[]'; throw error })
  const entries: PackExportArtifact[] = JSON.parse(text)
  if (!Array.isArray(entries) || entries.length > limit || entries.some(entry => !entry?.release
    || typeof entry.release.version !== 'string' || valid(entry.release.version) !== entry.release.version
    || typeof entry.release.nextVersion !== 'string' || valid(entry.release.nextVersion) !== entry.release.nextVersion)) {
    throw Error('整合包导出记录无法读取')
  }
  return {file,entries}
}

export async function recordPackExport(file: string, entries: PackExportArtifact[], receipt: PackExportArtifact) {
  await fs.mkdir(path.dirname(file), {recursive:true})
  const pending = file + '.pending'
  try {
    await fs.rm(pending,{force:true})
    await fs.writeFile(pending, JSON.stringify([receipt,...entries].slice(0,limit)), {flag:'wx'})
    await fs.rename(pending,file)
  } finally {
    await fs.rm(pending,{force:true}).catch(()=>undefined)
  }
}
