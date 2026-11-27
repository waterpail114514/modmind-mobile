import { createServer } from 'node:http'
import net from 'node:net'

export async function withPhoneFabricProxy(rpc, command, work) {
  const host = 'maven.fabricmc.net'
  const previous = await rpc('settings', { operation: 'read' })
  const proxy = createServer((_request, response) => { response.writeHead(405); response.end() })
  const sockets = new Set()
  const stats = { host, connections: 0, responseBytes: 0 }
  proxy.on('connect', (request, downstream, head) => {
    if (request.url !== host + ':443') { downstream.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    const upstream = net.connect(443, host)
    for (const socket of [upstream, downstream]) {
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
      socket.setTimeout(35_000, () => socket.destroy())
    }
    upstream.on('error', () => downstream.destroy())
    downstream.on('error', () => upstream.destroy())
    downstream.once('close', () => upstream.destroy())
    upstream.once('close', () => downstream.destroy())
    upstream.once('connect', () => {
      stats.connections++
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      downstream.pipe(upstream).pipe(downstream)
    })
    upstream.on('data', chunk => { stats.responseBytes += chunk.length })
  })
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
  const port = 'tcp:' + proxy.address().port
  const url = 'http://127.0.0.1:' + proxy.address().port
  let reversed = false
  try {
    if (previous.networkProxyUrl === url) throw Error('Temporary Fabric proxy collides with the current phone setting')
    await command(['reverse', '--no-rebind', port, port])
    reversed = true
    await rpc('settings', { operation: 'save', revision: previous.revision, patch: { networkProxyUrl: url } })
    return await work(stats)
  } finally {
    const errors = []
    if (reversed) {
      try {
        const current = await rpc('settings', { operation: 'read' })
        if (current.networkProxyUrl === url) await rpc('settings', {
          operation: 'save', revision: current.revision, patch: { networkProxyUrl: previous.networkProxyUrl },
        })
      } catch (error) { errors.push(error) }
      try { await command(['reverse', '--remove', port]) } catch (error) { errors.push(error) }
    }
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => proxy.close(resolve))
    if (errors.length) throw new AggregateError(errors, 'Temporary Fabric Maven proxy cleanup failed')
  }
}
