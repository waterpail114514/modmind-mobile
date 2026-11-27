import {developerManifestSchema} from '../../scripts/developer-manifest-schema.mjs'
import {mobileBlockbenchBridge} from './mobile-blockbench-bridge.mjs'
import {prepareExtensionCompiler} from './prepare-extension-compiler.mjs'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { prepareReleaseBuild } from './release-build.mjs'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repo = path.dirname(root)
await prepareReleaseBuild(root)
const require = createRequire(path.join(repo, 'package.json'))
const esbuild = require('esbuild')
const dist = path.join(root, 'dist'), runtime = path.join(dist, 'runtime')
await fs.mkdir(runtime, { recursive: true })
await prepareExtensionCompiler(root,repo,runtime)
const developerKit=path.join(runtime,'developer-kit')
await fs.mkdir(developerKit,{recursive:true})
await fs.writeFile(path.join(developerKit,'manifest.schema.json'),JSON.stringify(await developerManifestSchema(repo)))
await fs.copyFile(path.join(repo,'resources/developer-kit-src/sdk.d.ts'),path.join(developerKit,'sdk.d.ts'))
for(const name of ['developer-workbench.zh-CN.md','extensions-development.zh-CN.md','mmfeature-development.zh-CN.md','mmstudio-development.zh-CN.md','design-spec.zh-CN.md','theme-system.zh-CN.md']){
  await fs.copyFile(path.join(repo,'docs',name),path.join(developerKit,name))
}
// PDF text extraction needs CJK character maps and standard-font metrics offline.
// These fixed parser assets total about 1.7 MiB and contain no game resources.
const pdfRoot=path.dirname(require.resolve('pdfjs-dist/package.json'))
for(const name of ['cmaps','standard_fonts'])await fs.cp(path.join(pdfRoot,name),path.join(runtime,'pdf-data',name),{recursive:true})
await import('./prepare-desktop-ai.mjs')
await import('./prepare-git.mjs')
await import('./prepare-zencode.mjs')
const result = await esbuild.build({ entryPoints: [path.join(root, 'backend/server.ts')], outfile: path.join(runtime, 'server.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22', minify: true, metafile: true, banner: { js: "import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);" }, external: ['electron', 'sharp', '7zip-bin', 'ffmpeg-static'], logLevel: 'warning' })
const bundledModules = new Set(Object.keys(result.metafile.inputs).map(file => path.resolve(repo, file)))
const soundBuild=await esbuild.build({absWorkingDir:repo,entryPoints:[path.join(root,'backend/soundWorker.mjs')],outfile:path.join(runtime,'sound-worker.mjs'),bundle:true,platform:'node',format:'esm',target:'node22',minify:true,metafile:true,banner:{js:"import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"}})
for(const file of Object.keys(soundBuild.metafile.inputs))bundledModules.add(path.resolve(repo,file))
const debugWorker=await esbuild.build({absWorkingDir:repo,entryPoints:[path.join(root,'backend/extensionDebugWorker.cjs')],outfile:path.join(runtime,'extension-debug.cjs'),bundle:true,platform:'node',format:'cjs',target:'node22',minify:false,metafile:true,logLevel:'warning'})
for(const file of Object.keys(debugWorker.metafile.inputs))bundledModules.add(path.resolve(repo,file))
await fs.writeFile(path.join(dist, 'backend-metafile.json'), JSON.stringify(result.metafile, null, 2))
await fs.copyFile(path.join(repo, 'modmind-mcp-open-source/src/mcp-server.mjs'), path.join(runtime, 'mcp-server.mjs'))
for (const name of ['gradlew', 'gradle-wrapper.jar']) await fs.copyFile(path.join(repo, 'vendor/gradle-wrapper', name), path.join(runtime, name))
const protocolDirectory = path.join(root, 'vendor/game-protocol')
const protocol = JSON.parse(await fs.readFile(path.join(protocolDirectory, 'manifest.json'), 'utf8'))
const probe = await fs.readFile(path.join(protocolDirectory, 'probe.cjs'))
if (probe.length !== protocol.bytes || createHash('sha256').update(probe).digest('hex') !== protocol.sha256) throw Error('协议探针资产与锁定摘要不符')
await fs.rm(path.join(runtime, 'game-protocol-767.cjs'), { force: true })
await fs.writeFile(path.join(runtime, protocol.asset), probe)
await fs.writeFile(path.join(dist, 'runtime.tar.gz'), gzipSync(execFileSync('tar', ['-cf', '-', '-C', runtime, '.'], { maxBuffer: 32 * 1024 * 1024 }), { level: 9 }))
const runtimeBytes = await fs.readFile(path.join(dist, 'runtime.tar.gz'))
if (runtimeBytes.length > 16 * 1024 * 1024) throw new Error('本地运行包超过 16 MiB')
const yazl = require('yazl'), codeZip = new yazl.ZipFile()
for (const name of await fs.readdir(runtime,{recursive:true})) if((await fs.stat(path.join(runtime,name))).isFile())codeZip.addFile(path.join(runtime, name), name.replaceAll('\\','/'))
const codeChunks = []; codeZip.outputStream.on('data', chunk => codeChunks.push(chunk))
const codeDone = new Promise((resolve, reject) => { codeZip.outputStream.on('end', resolve); codeZip.outputStream.on('error', reject) }); codeZip.end(); await codeDone
await fs.writeFile(path.join(dist, 'runtime-code.zip'), Buffer.concat(codeChunks))
await fs.writeFile(path.join(dist, 'runtime-version.json'), JSON.stringify({ sha256: createHash('sha256').update(runtimeBytes).digest('hex'), bytes: runtimeBytes.length }))
if (!process.argv.includes('--backend-only')) {
  const webOutput = path.resolve(dist, 'web')
  if (webOutput !== path.join(root, 'dist/web')) throw new Error('Unsafe generated web path')
  await fs.rm(webOutput, { recursive: true, force: true })
  const webFiles = new Set()
  const { build } = await import('vite')
  const react = (await import('@vitejs/plugin-react')).default
  await build({ root, configFile: false, base: './', plugins: [react(), { name: 'mobile-bundled-notices', generateBundle() { for (const id of this.getModuleIds()) bundledModules.add(id) }, writeBundle(_options, bundle) { for (const name of Object.keys(bundle)) webFiles.add(name) } }], resolve: { alias: { react: path.join(repo, 'node_modules/react'), 'react-dom': path.join(repo, 'node_modules/react-dom'), 'lucide-react': path.join(repo, 'node_modules/lucide-react') } }, build: { outDir: webOutput, emptyOutDir: true, minify: true, chunkSizeWarningLimit: 700 } })
  await fs.writeFile(path.join(dist, 'web-manifest.json'), JSON.stringify([...webFiles].sort(), null, 2))
  const assets = path.join(root, 'android/app/src/main/assets')
  await fs.mkdir(assets, { recursive: true })
  const preview=await esbuild.build({absWorkingDir:repo,entryPoints:[path.join(root,'src/extensionPreview.tsx')],outfile:path.join(dist,'extension-preview.js'),bundle:true,format:'iife',platform:'browser',minify:true,metafile:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}})
  for(const file of Object.keys(preview.metafile.inputs))bundledModules.add(path.resolve(repo,file))
  await fs.copyFile(path.join(dist,'extension-preview.js'),path.join(assets,'extension-preview.js'))
  const blockbench = path.join(repo, 'feature-plugins/model-studio/assets/blockbench')
  const editor = path.join(assets, 'studios/blockbench')
  const editorBundle = (await fs.readFile(path.join(blockbench, 'dist/bundle.js'), 'utf8')).replaceAll('\r\n', '\n')
  if (createHash('sha256').update(editorBundle).digest('hex') !==
      '7d36838c41b2ed78d7881680dba68e9ff7a1239026cc6fd711f84be4fdcc39e8') throw Error('Blockbench 5.1.4 校验失败')
  await fs.rm(editor, {recursive: true, force: true})
  await fs.cp(blockbench, editor, {recursive: true})
  await fs.writeFile(path.join(editor, 'dist/bundle.js'), editorBundle)
  const entry = await fs.readFile(path.join(editor, 'index.html'), 'utf8')
  await fs.writeFile(path.join(editor, 'index.html'), entry.replace('</body>', '<script src="./modmind.js"></script></body>'))
  await fs.writeFile(path.join(editor,'modmind.js'),await mobileBlockbenchBridge(root))
  const musicSource = path.join(repo, 'feature-plugins/sound-studio/assets/beepbox')
  const musicEditor = path.join(assets, 'studios/beepbox')
  await fs.mkdir(musicEditor, {recursive:true})
  for (const file of ['index.html','modmind-theme.css','modmind-bridge.js','LICENSE.md','UPSTREAM.md']) {
    await fs.copyFile(path.join(musicSource, file), path.join(musicEditor, file))
  }
  const musicBundle = (await fs.readFile(path.join(musicSource,'beepbox_editor.min.js'),'utf8')).replaceAll('\r\n','\n')
  if (createHash('sha256').update(musicBundle).digest('hex') !== '21473aa7a0b10042aeb11c11a5c49b601dcae9854f753ac54a65b4607119fca7') throw Error('BeepBox 4.2.2 校验失败')
  await fs.writeFile(path.join(musicEditor,'beepbox_editor.min.js'),musicBundle)
  await fs.copyFile(path.join(dist, 'runtime-code.zip'), path.join(assets, 'runtime-code.zip'))
  const generatedWeb = path.resolve(assets, 'web')
  if (generatedWeb !== path.join(root, 'android/app/src/main/assets/web')) throw new Error('Unsafe generated assets path')
  await fs.rm(generatedWeb, { recursive: true, force: true })
  for (const name of webFiles) {
    if (path.isAbsolute(name) || name.split('/').includes('..')) throw new Error('Unsafe bundled web file')
    const target = path.join(generatedWeb, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(path.join(webOutput, name), target)
  }
  await fs.rm(path.join(assets, 'runtime.tar.gz'), { force: true })
  // AAPT expands and renames .gz assets. Keep the compressed bytes under a neutral extension.
  await fs.copyFile(path.join(dist, 'runtime.tar.gz'), path.join(assets, 'runtime.bin'))
  const packages = new Set()
  for (const file of bundledModules) {
    const normalized = file.replaceAll('\\', '/'), marker = normalized.lastIndexOf('/node_modules/')
    if (marker < 0) continue
    const tail = normalized.slice(marker + 14).split('/'), count = tail[0].startsWith('@') ? 2 : 1
    packages.add(normalized.slice(0, marker + 14) + tail.slice(0, count).join('/'))
  }
  const projectInputs = new Set()
  for (const id of bundledModules) {
    const name = id.split('?')[0]
    if (!path.isAbsolute(name)) continue
    const relative = path.relative(repo,name).replaceAll('\\','/')
    if (relative.startsWith('../') || relative.split('/').includes('node_modules')) continue
    if ((await fs.stat(name).catch(() => null))?.isFile()) projectInputs.add(relative)
  }
  await fs.writeFile(path.join(dist,'source-inputs.json'),JSON.stringify([...projectInputs].sort(),null,2))
  let notices = 'ModMind Android pilot — AGPL-3.0-only\n\n' + await fs.readFile(path.join(repo, 'LICENSE'), 'utf8')
  const licenseSources=new Map()
  for(const name of await fs.readdir(path.join(root,'licenses')))notices+='\n\n===== '+name+' =====\n'+await fs.readFile(path.join(root,'licenses',name),'utf8')
  for (const directory of [...packages].sort()) {
    const metadata = await fs.readFile(path.join(directory, 'package.json'), 'utf8').then(JSON.parse).catch(() => null)
    if (!metadata) continue
    notices += `\n\n===== ${metadata.name} ${metadata.version} (${metadata.license || 'see upstream license'}) =====\n`
    for (const name of await fs.readdir(directory)) if (/^(?:licen[cs]e|copying|notice)(?:\..*)?$/i.test(name) && (await fs.stat(path.join(directory, name))).isFile()) {
      const license=(await fs.readFile(path.join(directory,name),'utf8')).replaceAll('\r\n','\n')
      const first=licenseSources.get(license)
      notices+='\n'+(first?'Identical license and copyright text as '+first+' above.\n':license)
      if(!first)licenseSources.set(license,metadata.name+' '+metadata.version+' / '+name)
    }
  }
  await fs.writeFile(path.join(assets, 'THIRD_PARTY_NOTICES.txt'), notices)
  if (Buffer.byteLength(notices)>256*1024) throw new Error('Bundled application notices exceed the license reader budget')
  const runtimeArchive = path.join(assets,'local-runtime.zip')
  const licenseIndex = []
  await new Promise((resolve,reject) => require('yauzl').open(runtimeArchive,{lazyEntries:true},(error,zip) => {
    if(error)return reject(error)
    zip.on('error',reject)
    zip.on('end',resolve)
    zip.on('entry',entry => {
      const name=entry.fileName
      const legal=/^lib\/jvm\/[^/]+\/legal\/.+[^/]$/.test(name)
      const notice=/^share\/doc\/.+\/(?:copying|copyright|licen[cs]es?|notice)(?:\b|$)[^/]*$/i.test(name)
      if(legal||notice){
        if(entry.uncompressedSize>256*1024){zip.close();return reject(new Error('Runtime license exceeds reader budget: '+name))}
        licenseIndex.push({path:name,bytes:entry.uncompressedSize})
      }
      zip.readEntry()
    })
    zip.readEntry()
  }))
  if(licenseIndex.length===0||licenseIndex.length>512)throw new Error('Unexpected runtime license count')
  await fs.writeFile(path.join(assets,'runtime-licenses.json'),JSON.stringify(licenseIndex.sort((left,right)=>left.path.localeCompare(right.path))))
  const drawable = path.join(root, 'android/app/src/main/res/drawable')
  await fs.mkdir(drawable, { recursive: true })
  await fs.copyFile(path.join(repo, 'resources/icon.png'), path.join(drawable, 'modmind.png'))
}
console.log(JSON.stringify({ runtimeBytes: runtimeBytes.length, bundledBackend: 'dist/runtime/server.mjs' }))
