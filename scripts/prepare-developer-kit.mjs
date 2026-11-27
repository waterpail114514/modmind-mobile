import {prepareCompilerTypes} from './developer-compiler-types.mjs'
import {developerManifestSchema} from './developer-manifest-schema.mjs'
import { build } from 'esbuild'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const root = path.resolve(import.meta.dirname, '..')
const source = path.join(root, 'resources/developer-kit-src')
const output = path.join(root, 'resources/developer-kit')
const realRoot = await fs.realpath(root), realParent = await fs.realpath(path.dirname(output))
const relativeParent = path.relative(realRoot, realParent)
if (!relativeParent || relativeParent.startsWith('..') || path.isAbsolute(relativeParent) || (await fs.lstat(output).catch(() => null))?.isSymbolicLink()) throw new Error('Developer kit output must remain inside workspace resources')
await fs.rm(output, { recursive: true, force: true })
await fs.mkdir(output, { recursive: true })
const bundles = []
const workers = { name: 'preview-workers', setup(builder) {
  builder.onResolve({ filter: /\?worker$/ }, args => ({ path: require.resolve(args.path.slice(0, -7), { paths: [args.resolveDir] }), namespace: 'preview-worker' }))
  builder.onLoad({ filter: /.*/, namespace: 'preview-worker' }, async args => {
    const compiled = await build({ entryPoints: [args.path], bundle: true, minify: true, platform: 'browser', format: 'iife', write: false })
    return { contents: `export default class extends Worker { constructor() { const url = URL.createObjectURL(new Blob([${JSON.stringify(compiled.outputFiles[0].text)}], {type:'text/javascript'})); super(url); URL.revokeObjectURL(url); } }`, loader: 'js' }
  })
} }
bundles.push(await build({ entryPoints: [path.join(source, 'preview.tsx')], outfile: path.join(output, 'preview.js'), metafile: true, bundle: true, minify: true, platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.ttf': 'dataurl' }, plugins: [workers], define: { 'process.env.NODE_ENV': '"production"' } }))
bundles.push(await build({ entryPoints: [path.join(root, 'src/preload/index.ts')], outfile: path.join(output, 'preview-api.js'), metafile: true, bundle: true, minify: true, platform: 'browser', format: 'iife', plugins: [{ name: 'preview-electron', setup(builder) { builder.onResolve({ filter: /^electron$/ }, () => ({ path: path.join(source, 'preview-electron.ts') })) } }] }))
bundles.push(await build({ entryPoints: [path.join(path.dirname(require.resolve('lucide-react/package.json')), 'dist/esm/lucide-react.js')], outfile: path.join(output, 'icons.mjs'), metafile: true, bundle: true, platform: 'browser', format: 'esm', external: ['react'] }))
for (const file of ['build-worker.cjs', 'runtime.cjs', 'preview-capture-preload.cjs']) bundles.push(await build({ entryPoints: [path.join(source, file)], outfile: path.join(output, file), metafile: true, bundle: true, platform: 'node', format: 'cjs', external: ['electron', 'esbuild'], logLevel: 'warning' }))
await fs.copyFile(path.join(source, 'sdk.d.ts'), path.join(output, 'sdk.d.ts'))
const esbuildDirectory=await prepareCompilerTypes(root,output)
const schema=await developerManifestSchema(root)
await fs.writeFile(path.join(output, 'manifest.schema.json'), JSON.stringify(schema))
const binaryPackage = `@esbuild/${process.platform === 'win32' ? 'win32' : process.platform}-${process.arch}`
const binary = path.join(path.dirname(require.resolve(binaryPackage + '/package.json')), process.platform === 'win32' ? 'esbuild.exe' : 'bin/esbuild')
await fs.copyFile(binary, path.join(output, process.platform === 'win32' ? 'esbuild.exe' : 'esbuild'))
if (process.platform !== 'win32') await fs.chmod(path.join(output, 'esbuild'), 0o755)
const notices = ['ModMind developer kit: AGPL-3.0-only. Packaged third-party components retain their licenses.\n' + await fs.readFile(path.join(root, 'LICENSE'), 'utf8')]
const packages = new Set(bundles.flatMap(bundle => Object.keys(bundle.metafile.inputs).flatMap(file => { const match = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/.exec(file.replace(/^preview-worker:/, '').replaceAll('\\', '/')); return match ? [path.resolve(root, match[1])] : [] })))
packages.add(esbuildDirectory)
for (const directory of [...packages].sort()) {
  const metadata = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'))
  for (const file of await fs.readdir(directory)) if (/^(license|licence|copying)(\.|$)/i.test(file)) notices.push(metadata.name + ' ' + metadata.version + '\n' + await fs.readFile(path.join(directory, file), 'utf8'))
}
await fs.writeFile(path.join(output, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'))
for (const file of ['developer-workbench.zh-CN.md', 'extensions-development.zh-CN.md', 'mmfeature-development.zh-CN.md', 'mmstudio-development.zh-CN.md', 'design-spec.zh-CN.md', 'theme-system.zh-CN.md']) await fs.copyFile(path.join(root, 'docs', file), path.join(output, file))
console.log('Developer kit ready: ' + output)
