import test from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { prepareReleaseBuild } from './release-build.mjs'

test('generates the backend build identity from Gradle and rejects mismatched native versions before overwriting it', async () => {
  const base = path.resolve(import.meta.dirname, '../test-results/release-build')
  await fs.mkdir(base, { recursive: true })
  const root = await fs.mkdtemp(path.join(base, 'fixture-'))
  await fs.mkdir(path.join(root, 'android/app'), { recursive: true })
  await fs.mkdir(path.join(root, 'shared'))
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0-preview.2' }))
  await fs.writeFile(path.join(root, 'android/app/build.gradle'), "versionName '1.0.0-preview.2'\nversionCode 27")
  await fs.writeFile(path.join(root, 'shared/release-build.json'), '{"versionCode":26}')
  assert.deepEqual(await prepareReleaseBuild(root), { versionName: '1.0.0-preview.2', versionCode: 27 })
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'shared/release-build.json'), 'utf8')), { versionCode: 27 })
  await fs.writeFile(path.join(root, 'android/app/build.gradle'), "versionName '1.0.0-preview.18'\nversionCode 28")
  await assert.rejects(prepareReleaseBuild(root), /版本/)
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root, 'shared/release-build.json'), 'utf8')), { versionCode: 27 })
})
