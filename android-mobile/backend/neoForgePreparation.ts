import { promises as fs } from 'node:fs'
import { createServer } from 'node:net'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { mobileNeoForgeVersion } from '../shared/modTargets'
import { gradleProxyArguments } from './gradleNetwork'

const prefix = `minecraft_${mobileNeoForgeVersion}_`
const neoFormInputs = ['minecraft_launcher_manifest.json', prefix + 'version_manifest.json', prefix + 'client.jar', prefix + 'server.jar', prefix + 'client_mappings.txt']

export async function neoForgeInputsCached(gradleHome: string) {
  return (await Promise.all(neoFormInputs.map(async name => {
    try {
      const file = await scopedFilePath(gradleHome, 'caches/neoformruntime/artifacts/' + name)
      const stat = await fs.stat(file)
      return stat.isFile() && stat.size > 0
    } catch { return false }
  }))).every(Boolean)
}

// ModDevGradle forwards JVM network settings to NeoFormRuntime, which lacks an offline switch.
export async function openNeoForgeOfflineProxy() {
  let blocked = false
  const server = createServer(socket => {
    blocked = true
    socket.on('error', () => socket.destroy())
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve() })
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw Error('无法启动 NeoForge 离线构建') }
  return { javaOptions: [...gradleProxyArguments(`http://127.0.0.1:${address.port}`), '-Dhttp.nonProxyHosts='],
    blocked: () => blocked, close: () => { if (server.listening) server.close() } }
}
