import path from 'node:path'
import fs from 'node:fs/promises'
import {createRequire} from 'node:module'

export async function prepareCompilerTypes(root,output,compact=false){
  const require=createRequire(path.join(root,'package.json'))
  const tsDir = path.dirname(require.resolve('typescript'))
  await fs.mkdir(path.join(output, 'typescript-lib'), { recursive: true })
  for (const name of await fs.readdir(tsDir)) if (/^lib\..*\.d\.ts$/.test(name)) await fs.copyFile(path.join(tsDir, name), path.join(output, 'typescript-lib', name))
  for (const name of ['react', 'react-dom', 'node']) await fs.cp(path.join(root, 'node_modules/@types', name), path.join(output, 'types', name), { recursive: true })
  // Types resolve sibling packages via their containing node_modules directory.
  await fs.mkdir(path.join(output, 'node_modules'), { recursive: true })
  // esbuild resolves its own installation at runtime. Keep its JS package intact.
  const esbuildDirectory = path.dirname(require.resolve('esbuild/package.json'))
  if(compact){
    await fs.mkdir(path.join(output,'node_modules/esbuild/lib'),{recursive:true})
    for(const file of ['package.json','lib/main.js','LICENSE.md'])await fs.copyFile(path.join(esbuildDirectory,file),path.join(output,'node_modules/esbuild',file))
  }else await fs.cp(esbuildDirectory,path.join(output,'node_modules/esbuild'),{recursive:true})
  for (const name of ['csstype', 'undici-types']) await fs.cp(path.join(root, 'node_modules', name), path.join(output, 'node_modules', name), { recursive: true })
  const icons = await fs.readFile(path.join(root, 'node_modules/lucide-react/dist/lucide-react.d.ts'), 'utf8')
  await fs.writeFile(path.join(output, 'lucide.d.ts'), icons)
  const shims = {}
  for (const [name, value] of [['react', 'window.__modmindFeatureHost.React'], ['react-dom', 'window.__modmindFeatureHost.ReactDOM'], ['react-dom/client', 'window.__modmindFeatureHost.ReactDOM'], ['react/jsx-runtime', 'window.__modmindFeatureHost.jsxRuntime']]) {
    const exports = Object.keys(require(name)).filter(key => key !== 'default' && /^[A-Za-z_$][\w$]*$/.test(key))
    shims[name] = `const value = ${value}; export default value;\n` + exports.map(key => `export const ${key} = value.${key};`).join('\n')
  }
  // ReactDOM/client uses createRoot, kept on the shared preview host too.
  await fs.writeFile(path.join(output, 'shims.json'), JSON.stringify(shims))
  return esbuildDirectory
}
