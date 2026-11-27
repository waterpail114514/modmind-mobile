import {mobileBlockbenchBridge} from './mobile-blockbench-bridge.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(path.join(path.dirname(root), 'package.json'))
const yauzl = require('yauzl')
const apk = process.argv[2] ? path.resolve(process.argv[2]) : path.join(root, 'android/app/build/outputs/apk/debug/app-debug.apk')
const entries = new Map()
const nativeHashes = new Map()
await new Promise((resolve, reject) => yauzl.open(apk, { lazyEntries: true }, (error, zip) => {
  if (error) return reject(error)
  zip.on('error', reject); zip.on('end', resolve)
  zip.on('entry', entry => {
    if(entry.fileName.startsWith('lib/arm64-v8a/')){
      zip.openReadStream(entry,(error,input)=>{
        if(error)return reject(error)
        const hash=createHash('sha256');input.on('data',bytes=>hash.update(bytes));input.on('error',reject)
        input.on('end',()=>{nativeHashes.set(entry.fileName,hash.digest('hex'));zip.readEntry()})
      });return
    }
    if (!entry.fileName.startsWith('assets/')) return zip.readEntry()
    zip.openReadStream(entry, (error, input) => {
      if (error) return reject(error)
      const chunks = []; input.on('data', bytes => chunks.push(bytes)); input.on('error', reject)
      input.on('end', () => { entries.set(entry.fileName, Buffer.concat(chunks)); zip.readEntry() })
    })
  }); zip.readEntry()
}))
assert.ok(entries.get('assets/runtime.bin')?.equals(await fs.readFile(path.join(root, 'dist/runtime.tar.gz'))), 'APK must retain the exact compressed runtime bytes')
assert.ok(entries.get('assets/runtime-code.zip')?.equals(await fs.readFile(path.join(root,'dist/runtime-code.zip'))),'native runtime must install the exact built code')
const nativeRoot=path.join(root,'android/app/src/main/jniLibs/arm64-v8a'),nativeFiles=(await fs.readdir(nativeRoot)).filter(name=>name.endsWith('.so'))
assert.equal(nativeHashes.size,nativeFiles.length,'all packaged native components must be present')
for(const name of nativeFiles){
  const file=await fs.readFile(path.join(nativeRoot,name))
  assert.equal(nativeHashes.get('lib/arm64-v8a/'+name),createHash('sha256').update(file).digest('hex'),'native ELF must not be stripped or changed: '+name)
  assert.ok(file.readUInt32BE(0)===0x7f454c46&&file[4]===2&&file[5]===1&&file.readUInt16LE(18)===183,'Expected ARM64 ELF: '+name)
  const table=Number(file.readBigUInt64LE(32)),step=file.readUInt16LE(54),count=file.readUInt16LE(56)
  assert.ok(step>=56&&table+step*count<=file.length,'Invalid program table: '+name)
  let loads=0
  for(let i=0;i<count;i++){
    const header=table+i*step
    if(file.readUInt32LE(header)!==1)continue
    loads++
    const offset=file.readBigUInt64LE(header+8),address=file.readBigUInt64LE(header+16)
    assert.ok(file.readBigUInt64LE(header+48)>=16384n&&(address-offset)%16384n===0n,'ELF requires 16 KiB LOAD alignment: '+name)
  }
  assert.ok(loads,'Missing loadable segments: '+name)
}
for(const name of ['libmm_node_exec.so','libmm_java_exec.so','libmm_javac_exec.so','libmm_codex_exec.so','libmm_runtime_paths.so'])assert.ok(nativeHashes.has('lib/arm64-v8a/'+name),'missing native tool '+name)
assert.ok(entries.get('assets/THIRD_PARTY_NOTICES.txt')?.toString('utf8').includes('@codemirror/view'), 'bundled licenses are required')
const licenseEntries = JSON.parse(entries.get('assets/runtime-licenses.json').toString('utf8'))
const licenses = new Map(licenseEntries.map(({path,bytes})=>[path,bytes]))
assert.equal(licenses.size,licenseEntries.length)
assert.ok(licenses.has('lib/jvm/java-21-openjdk/legal/java.base/LICENSE'))
assert.ok(licenses.has('share/doc/nodejs-lts/copyright'))
await new Promise((resolve,reject)=>yauzl.fromBuffer(entries.get('assets/local-runtime.zip'),{lazyEntries:true},(error,zip)=>{
  if(error)return reject(error)
  zip.on('error',reject)
  zip.on('end',resolve)
  zip.on('entry',entry=>{
    if(licenses.has(entry.fileName)){
      if(licenses.get(entry.fileName)!==entry.uncompressedSize){
        zip.close()
        return reject(new Error('Runtime license size mismatch: '+entry.fileName))
      }
      licenses.delete(entry.fileName)
    }
    zip.readEntry()
  })
  zip.readEntry()
}))
assert.equal(licenses.size,0,'all indexed runtime license documents must exist')
const html = entries.get('assets/web/index.html')?.toString('utf8'); assert.ok(html)
const bb = 'assets/studios/blockbench/'
assert.equal(createHash('sha256').update(entries.get(bb+'dist/bundle.js')).digest('hex'), '7d36838c41b2ed78d7881680dba68e9ff7a1239026cc6fd711f84be4fdcc39e8')
assert.ok(entries.get(bb+'index.html').includes('modmind.js') && entries.has(bb+'LICENSE.md') && entries.has(bb+'UPSTREAM.md'))
assert.ok(entries.get(bb+'modmind.js').equals(Buffer.from(await mobileBlockbenchBridge(root))),'APK contains the exact mobile and desktop editor bridge')
const music='assets/studios/beepbox/'
assert.equal(createHash('sha256').update(entries.get(music+'beepbox_editor.min.js')).digest('hex'),'21473aa7a0b10042aeb11c11a5c49b601dcae9854f753ac54a65b4607119fca7')
assert.ok(entries.has(music+'LICENSE.md') && entries.has(music+'UPSTREAM.md'))
for (const match of html.matchAll(/(?:src|href)="\.\/([^"#]+)"/g)) assert.ok(entries.has('assets/web/' + match[1]), 'missing web entry ' + match[1])
const names = JSON.parse(await fs.readFile(path.join(root, 'dist/web-manifest.json'), 'utf8'))
assert.deepEqual([...entries.keys()].filter(name => name.startsWith('assets/web/')).sort(), names.map(name => 'assets/web/' + name).sort(), 'only files emitted by this build may enter the APK')
const bytes = await fs.readFile(apk)
assert.ok(entries.get('assets/extension-preview.js')?.equals(await fs.readFile(path.join(root,'dist/extension-preview.js'))))
console.log(JSON.stringify({ apkBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), runtimeBytes: entries.get('assets/runtime.bin').length, verifiedAssets: entries.size,verifiedNativeLibraries:nativeHashes.size }, null, 2))
