import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
import {pipeline} from 'node:stream/promises'
import {createWriteStream} from 'node:fs'
import {prepareCompilerTypes} from '../../scripts/developer-compiler-types.mjs'
import {developerManifestSchema} from '../../scripts/developer-manifest-schema.mjs'

export async function prepareExtensionCompiler(mobile,repo,runtime){
  const require=createRequire(path.join(repo,'package.json')),esbuild=require('esbuild')
  const lock=JSON.parse(await fs.readFile(path.join(repo,'package-lock.json'),'utf8')).packages['node_modules/@esbuild/android-arm64']
  if(lock.version!==esbuild.version)throw Error('esbuild 核心与 Android 目标版本需要一致')
  const cache=path.join(mobile,'dist','android-esbuild-'+lock.version+'.tgz')
  let bytes=await fs.readFile(cache).catch(e=>{if(e.code!=='ENOENT')throw e})
  if(!bytes){
    const res=await fetch('https://registry.npmjs.org/@esbuild/android-arm64/-/android-arm64-'+lock.version+'.tgz',{signal:AbortSignal.timeout(90000)})
    if(!res.ok)throw Error('获取 Android esbuild 失败 '+res.status)
    bytes=Buffer.from(await res.arrayBuffer())
  }
  if('sha512-'+createHash('sha512').update(bytes).digest('base64')!==lock.integrity)throw Error('Android esbuild 分发包与 npm 锁文件不符')
  await fs.writeFile(cache,bytes)
  const native=execFileSync('tar',['-xOf',cache,'package/bin/esbuild'],{maxBuffer:32*1048576})
  const binaryDir=path.join(mobile,'android/app/src/main/jniLibs/arm64-v8a')
  await fs.mkdir(binaryDir,{recursive:true})
  await fs.writeFile(path.join(binaryDir,'libmm_esbuild.so'),native,{mode:0o755})
  const kit=await fs.mkdtemp(path.join(mobile,'dist','compiler-staging-'))
  try{
    const source=path.join(repo,'resources/developer-kit-src')
    await prepareCompilerTypes(repo,kit,true)
    await fs.writeFile(path.join(kit,'manifest.schema.json'),JSON.stringify(await developerManifestSchema(repo)))
    const common={bundle:true,minify:true,metafile:true,logLevel:'warning'}
    const worker=await esbuild.build({...common,entryPoints:[path.join(source,'build-worker.cjs')],platform:'node',target:'node22',format:'cjs',external:['esbuild'],outfile:path.join(kit,'build-worker.cjs')})
    const lucide=path.dirname(require.resolve('lucide-react/package.json'))
    const icons=await esbuild.build({...common,entryPoints:[path.join(lucide,'dist/esm/lucide-react.js')],platform:'browser',format:'esm',external:['react'],outfile:path.join(kit,'icons.mjs')})
    const modules=new Set(['esbuild','typescript','@types/react','@types/react-dom','@types/node','csstype','undici-types','lucide-react'].map(name=>path.join(repo,'node_modules',name)))
    for(const bundle of [worker,icons])for(const file of Object.keys(bundle.metafile.inputs)){
      const dir=/^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(path.resolve(file).replaceAll('\\','/'))?.[1]
      if(dir)modules.add(path.normalize(dir))
    }
    const notices=['ModMind developer kit\n'+await fs.readFile(path.join(repo,'LICENSE'),'utf8')]
    for(const dir of [...modules].sort()){
      for(const name of await fs.readdir(dir))if(/^(license|licence|copying)(\.|$)/i.test(name)){
        notices.push(path.basename(dir)+'\n'+await fs.readFile(path.join(dir,name),'utf8'))
      }
    }
    await fs.writeFile(path.join(kit,'THIRD_PARTY_NOTICES.txt'),notices.join('\n\n'))
    const pack=new (require('yazl').ZipFile)(),out=path.join(runtime,'extension-compiler.zip')
    const writing=pipeline(pack.outputStream,createWriteStream(out))
    for(const name of (await fs.readdir(kit,{recursive:true})).sort()){
      const file=path.join(kit,name)
      if((await fs.stat(file)).isFile())pack.addFile(file,name.replaceAll('\\','/'),{mtime:new Date('2000-01-01T00:00:00Z')})
    }
    pack.end();await writing
    await fs.writeFile(path.join(runtime,'extension-compiler.sha256'),createHash('sha256').update(await fs.readFile(out)).digest('hex'))
  }finally{await fs.rm(kit,{recursive:true,force:true})}
}
