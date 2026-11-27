import fs from 'node:fs/promises'
import path from 'node:path'
// The desktop bridge embeds this page-side function as a static raw string.
// Ship the same function directly in the offline origin, without runtime evaluation.
export async function mobileBlockbenchBridge(mobile){
  const source=await fs.readFile(path.join(mobile,'../feature-plugins/model-studio/src/main/blockbenchBridge.ts'),'utf8')
  const quote=String.fromCharCode(96)
  const start='const PAGE_DISPATCHER = String.raw'+quote
  const from=source.indexOf(start),to=source.indexOf(quote,from+start.length)
  const dispatcher=source.slice(from+start.length,to)
  if(from<0||to<0||!dispatcher.startsWith('async function dispatchBlockbenchAction(')||!dispatcher.endsWith('}')||dispatcher.includes('${'))throw Error('Blockbench page dispatcher source is unavailable')
  const stub=await fs.readFile(path.join(mobile,'studios/blockbench.js'),'utf8')
  const marker='/*DESKTOP_DISPATCHER*/ null'
  if(stub.split(marker).length!==2)throw Error('Blockbench mobile integration marker is unavailable')
  return stub.replace(marker,()=>dispatcher)
}
