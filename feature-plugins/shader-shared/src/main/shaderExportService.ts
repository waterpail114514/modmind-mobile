import { promises as fs } from 'node:fs'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {retryTransientFileLock} from '../../../../src/main/fileLockRetry'
import { createStoredZip } from '../../../../src/main/bedrockAddon'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { ShaderValidation } from '../../../../src/shared/shaderStudio'
import { assertShaderProject, hash, safeFile, serial } from './shaderFiles'
import { shaderInventory } from './shaderSourceService'
import { validateShader } from './shaderValidationService'

export async function exportShader(project: ProjectInfo, structureOnly = false): Promise<{ status: 'exported'; path: string; bytes: number; sha256: string; revision: string; validation: ShaderValidation }> {
  assertShaderProject(project)
  return serial(project.path, async () => {
    const validation = await validateShader(project, structureOnly)
    if (validation.status === 'failed') throw new Error('光影检查未通过，请修复错误后导出')
    const inventory = await shaderInventory(project), entries = []
    for (const file of inventory.files) entries.push({ name: file.path, data: await fs.readFile(await safeFile(project.path, file.path)) })
    if (validation.revision !== inventory.revision || (await shaderInventory(project)).revision !== inventory.revision) throw new Error('导出时工程发生变化，请重试')
    const bytes = createStoredZip(entries, true), name = `shader-${hash(project.namespace).slice(0, 12)}.zip`
    const target = await safeFile(project.path, `build/${name}`, true)
    await fs.mkdir(path.dirname(target), { recursive: true })
    const temporary=target+'.'+randomUUID()+'.tmp',exportedHash=hash(bytes)
    try {
      await fs.writeFile(temporary,bytes,{flag:'wx'})
      if(hash(await fs.readFile(temporary))!==exportedHash)throw new Error('导出校验失败')
      await retryTransientFileLock(()=>fs.rename(temporary,target))
    } finally {await fs.rm(temporary,{force:true})}
    return { status: 'exported', path: target, bytes: bytes.length, sha256: exportedHash, revision: inventory.revision, validation }
  })
}
