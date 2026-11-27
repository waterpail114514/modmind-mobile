import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { command } from '../b00-device.mjs'
import { phoneRpc } from '../phone-rpc.mjs'

// Only these CONNECT targets can leave the test host. TLS stays end-to-end.
export async function openConnectProxy({ allow, reject = [] }) {
  const hosts = new Map([...allow.map(host => [host, true]), ...reject.map(host => [host, false])])
  const traffic = Object.fromEntries([...hosts.keys()].map(host => [host, { attempts: 0, connected: 0, rejected: 0, bytes: 0 }]))
  const sockets = new Set()
  const proxy = http.createServer((_request, response) => response.writeHead(405).end())
  proxy.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  proxy.on('connect', (request, client, head) => {
    client.once('error', () => client.destroy())
    const host = /^([a-z0-9.-]+):443$/.exec(request.url)?.[1]
    if (!hosts.has(host)) { client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return }
    const receipt = traffic[host]
    receipt.attempts++
    if (!hosts.get(host)) {
      receipt.rejected++
      client.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      return
    }
    const upstream = net.connect({ host, port: 443 })
    sockets.add(upstream)
    upstream.once('close', () => sockets.delete(upstream))
    upstream.once('error', () => client.destroy())
    client.once('error', () => upstream.destroy())
    client.once('close', () => upstream.destroy())
    upstream.once('connect', () => {
      receipt.connected++
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
    upstream.on('data', data => { receipt.bytes += data.length })
  })
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve) })
  const { port } = proxy.address()
  const close = async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise(resolve => proxy.close(resolve))
  }
  return { port, url: `http://127.0.0.1:${port}`, traffic, close }
}

export async function phoneConnectProxy(options) {
  const proxy = await openConnectProxy(options)
  const reverse = `tcp:${proxy.port}`
  try {
    assert.ok(!(await command(['reverse', '--list'])).split(/\s+/).includes(reverse), 'Test reverse port is already occupied')
    await command(['reverse', '--no-rebind', reverse, reverse])
    return { ...proxy, close: async () => {
      try { await command(['reverse', '--remove', reverse]) }
      finally { await proxy.close() }
    } }
  } catch (error) { await proxy.close(); throw error }
}

export async function restorePhoneProxy(testUrl, previous, testGradleSource) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const current = await phoneRpc('settings', { operation: 'read' })
    if (current.networkProxyUrl !== testUrl) return
    try {
      await phoneRpc('settings', { operation: 'save', revision: current.revision, patch: {
        networkProxyUrl: previous.networkProxyUrl,
        ...(testGradleSource && current.gradleDownloadSource === testGradleSource ? { gradleDownloadSource: previous.gradleDownloadSource } : {})
      } })
      return
    } catch (error) {
      // A cancelled build can report a terminal task while its Java process is still exiting.
      if (attempt === 19 || !/请先结束|设置已更新/.test(error.message)) throw error
      await delay(750)
    }
  }
}
