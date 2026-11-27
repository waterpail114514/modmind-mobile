import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import test from 'node:test'

test('signed Android catalog orders builds across preview label reuse and rejects a conflicting or invalid manifest',async()=>{
  const root=path.resolve(import.meta.dirname,'..')
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-update-order-'))
  const module=path.join(folder,'updater.cjs')
  const keys=generateKeyPairSync('ed25519')
  const source=JSON.parse(await fs.readFile(path.join(root,'shared/release-config.json'),'utf8'))
  const publicKey=keys.publicKey.export({type:'spki',format:'der'}).toString('base64')
  const baseFetch=globalThis.fetch
  try {
    await build({entryPoints:[path.join(root,'backend/appUpdate.ts')],outfile:module,bundle:true,format:'cjs',platform:'node',external:['electron'],plugins:[{
      name:'test-only-catalog-key',setup(build){build.onLoad({filter:/release-config\.json$/},()=>({contents:JSON.stringify({...source,publicKey}),loader:'json'}))}
    }]})
    const {MobileAppUpdater}= (await import(pathToFileURL(module).href)).default
    const current=JSON.parse(await fs.readFile(path.join(root,'shared/release-build.json'),'utf8')).versionCode
    const updater=new MobileAppUpdater(folder,'1.0.0-preview.3')
    let versionCode=current-1,version='1.0.0-preview.19',tamper=false
    globalThis.fetch=async input=>{
      assert.equal(String(input),new URL(source.indexPath,source.publicBase).href)
      const generatedAt=new Date().toISOString()
      const payload=JSON.stringify({format:'modmind-releases',schemaVersion:1,generatedAt,releases:[{
        product:source.product,series:source.series,channel:source.channel,version,versionCode,platform:'android',arch:'arm64',publishedAt:generatedAt,minSdk:29,certificateSha256:'a'.repeat(64),
        files:[{name:'test.apk',url:new URL('releases/test.apk',source.publicBase).href,size:1,sha256:'b'.repeat(64),sha512:Buffer.alloc(64).toString('base64')}]
      }]})
      const signature=sign(null,Buffer.from(payload),keys.privateKey).toString('base64')
      return Response.json({payload:tamper?payload+' ':payload,signature})
    }
    assert.equal((await updater.check()).phase,'current')
    versionCode=current
    await assert.rejects(updater.check(),/同一 Android 构建号/)
    version='1.0.0-preview.3'
    assert.equal((await updater.check()).phase,'current')
    versionCode=current+1
    assert.equal((await updater.check()).phase,'available')
    tamper=true
    await assert.rejects(updater.check(),/签名验证失败/)
  } finally {
    globalThis.fetch=baseFetch
    await fs.rm(folder,{recursive:true,force:true})
  }
})
