import { promises as fs } from 'node:fs'
import path from 'node:path'

export async function prepareReleaseBuild(root) {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'))
  const gradle = await fs.readFile(path.join(root, 'android/app/build.gradle'), 'utf8')
  const versionName = gradle.match(/\bversionName\s+['"]([^'"]+)['"]/)?.[1]
  const versionCode = Number(gradle.match(/\bversionCode\s+(\d+)/)?.[1])
  if (versionName !== manifest.version || !Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) throw new Error('Android 版本与 package.json 不一致或 versionCode 无效')
  await fs.writeFile(path.join(root, 'shared/release-build.json'), JSON.stringify({ versionCode }) + '\n')
  return { versionName, versionCode }
}
