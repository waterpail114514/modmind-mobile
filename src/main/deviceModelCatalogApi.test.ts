import { describe, expect, it } from 'vitest'
import { modelCatalogPath, parseDeviceModelCatalog } from './deviceModelCatalogApi'
import { parseProviderSnapshot, providerOwnerKey, reconcileProviderSync } from './providerSync'
import { providerFixture } from './__fixtures__/providerSync'

const payload = () => ({ account: 'ls', group: '100084', type: 'chat', models: ['model-a', 'model-a', 'model-b'], version: 'abc', updatedAt: '2026-11-02T11:27:02.446Z', stale: false, source: 'server-cache' })

describe('website model catalog protocol', () => {
  it('uses the current website group by default and encodes explicit group values', () => {
    expect(modelCatalogPath('https://site.example')).toBe('/api/device/models')
    expect(modelCatalogPath('https://site.example', 'ls', 'https://site.example/api/device/models?account=ls')).toBe('/api/device/models?account=ls')
    const path = modelCatalogPath('https://site.example', 'ls', undefined, '中文 分组')
    expect(new URL(path, 'https://site.example').searchParams.get('group')).toBe('中文 分组')
  })

  it.each(['https://foreign.example/api/device/models?account=ls', 'https://site.example/api/device/group?account=ls', 'https://site.example/api/device/models?account=ls&group=old', 'https://site.example/api/device/models?account=ls&account=secondary'])('never sends credentials to an unsafe modelsUrl: %s', url => {
    expect(modelCatalogPath('https://site.example', 'ls', url)).toBe('/api/device/models?account=ls')
  })

  it('validates the account, group and envelope while retaining stale server lists', () => {
    expect(parseDeviceModelCatalog({ ...payload(), stale: true }, 'ls')).toMatchObject({ stale: true, models: [{ id: 'model-a' }, { id: 'model-b' }] })
    expect(() => parseDeviceModelCatalog(payload(), 'secondary')).toThrow('无效数据')
    expect(() => parseDeviceModelCatalog(payload(), 'ls', 'wrong')).toThrow('无效数据')
    expect(() => parseDeviceModelCatalog({ ...payload(), models: [{}] }, 'ls')).toThrow('无效数据')
    expect(() => parseDeviceModelCatalog({ ...payload(), type: 'image' }, 'ls')).toThrow('无效数据')
  })

  it('reads legacy synchronized connections through the authenticated website endpoint', async () => {
    const f = providerFixture('ls')
    f.catalog.status = 503
    expect((await f.service.discoverModels()).stale).toBe(true)
    expect(f.network.find(request => request.url === 'https://site.example/api/device/models?account=ls')?.init)
      .toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer paid-secret', 'X-ModMind-Sync-Capabilities': 'provider-ls' } })
    expect(f.network.every(request => new URL(request.url).origin === 'https://site.example')).toBe(true)
  })

  it('keeps synchronization catalog metadata and prefers embedded paid models', async () => {
    const f = providerFixture('ls'), snapshot = f.owner().sync
    f.groups.splice(0)
    const connection = { ...snapshot.connections[0], models: ['embedded-model'], modelsUrl: 'https://site.example/api/device/models?account=ls', modelsReady: true, modelsVersion: 'version-a', modelsUpdatedAt: null, modelsStale: false }
    const parsed = parseProviderSnapshot({ ...snapshot, connections: [connection] })
    expect(parsed.connections[0]).toMatchObject(connection)
    f.setOwner({ ...f.owner(), sync: parsed })
    expect((await f.service.catalog()).models.map(m => m.id)).toEqual(['embedded-model'])
    expect(f.network.some(r => r.url.includes('/api/device/models'))).toBe(false)
    const refreshed = await f.service.discoverModels()
    expect(refreshed.models.some(m => m.id === 'embedded-model')).toBe(false)
    expect(f.network.some(r => r.url === connection.modelsUrl)).toBe(true)
    expect(f.preferences().model).toBe('gpt-6-astra')
  })

  it('updates same-route synchronization models while preserving credentials and all user selections', () => {
    const f = providerFixture('ls'), previous = f.owner().sync
    const next = { ...previous, connections: previous.connections.map(c => c.kind === 'paid' ? { ...c, apiKey: 'rotated', models: ['new-model'], modelsReady: true } : c) }
    expect(reconcileProviderSync(previous, next, f.preferences()).connections[0]).toMatchObject({ apiKey: 'paid-secret', models: ['new-model'] })
    const unavailable = { ...next, connections: next.connections.map(c => ({ ...c, models: [], modelsReady: false })) }
    expect(reconcileProviderSync(previous, unavailable, f.preferences()).connections[1].models).toEqual(previous.connections[1].models)
  })

  it.each([429, 503])('honors Retry-After for HTTP %s, retains choices and makes no group changes', async status => {
    const f = providerFixture('ls'), before = structuredClone(f.preferences())
    await f.service.catalog()
    f.catalog.status = status; f.catalog.retryAfter = '120'
    expect((await f.service.discoverModels()).stale).toBe(true)
    const calls = () => f.network.filter(r => r.url.includes('/api/device/models')).length
    const count = calls()
    await f.service.discoverModels()
    expect(calls()).toBe(count)
    expect(f.preferences()).toEqual(before)
    expect(f.network.some(r => r.url.endsWith('/group') && r.init?.method === 'POST')).toBe(false)
    f.catalog.status = 200; f.tick(121_000)
    expect((await f.service.discoverModels()).stale).toBe(false)
    expect(calls()).toBeGreaterThan(count)
  })

  it('shows stale server results as usable and preserves settings when the server has no catalog', async () => {
    const f = providerFixture('ls')
    f.catalog.stale = true
    const result = await f.service.catalog()
    expect(result.stale).toBe(true)
    expect(result.models.find(m => m.id === 'gpt-6-astra')).toMatchObject({ available: true })
    f.catalog.status = 503
    const unavailable = await f.service.discoverModels()
    expect(unavailable.message).toContain('尚未就绪')
    expect(unavailable.models.some(m => m.id === 'gpt-6-astra')).toBe(true)
    expect(f.preferences().model).toBe('gpt-6-astra')
  })

  it('keeps the synchronized list if the first manual refresh finds the same route unready', async () => {
    const f = providerFixture('ls'), owner = f.owner()
    f.setOwner({ ...owner, sync: { ...owner.sync, connections: owner.sync.connections.map(c =>
      c.kind === 'paid' ? { ...c, models: ['embedded-model'], modelsReady: true } : c
    ) } })
    const saved = f.owner().sync
    f.flags.next = { ...saved, connections: saved.connections.map(c =>
      c.kind === 'paid' ? { ...c, models: [], modelsReady: false } : c
    ) }
    f.catalog.status = 503
    const result = await f.service.discoverModels()
    expect(result.stale).toBe(true)
    expect(result.models.some(m => m.id === 'embedded-model')).toBe(true)
  })

  it('clears an old scan marker only after confirming that the original route was restored', async () => {
    const f = providerFixture('ls'), owner = f.owner(), paid = owner.sync.connections[0]
    f.setSession({ owner: providerOwnerKey(owner), token: 'session-secret', expiresAt: Date.now() + 60_000,
      pending: { model: f.preferences().model, route: { account: paid.account, group: paid.group }, scan: true } })
    f.flags.remoteRoute = { account: paid.account, group: 'another-group' }
    expect((await f.service.discoverModels()).recoveryRequired).toBe(true)
    f.flags.remoteRoute = undefined
    expect((await f.service.discoverModels()).recoveryRequired).toBe(false)
    expect(f.network.some(r => r.url.endsWith('/group') && r.init?.method === 'POST')).toBe(false)
  })

  it('can refresh route directories through the routing session when an old key is rejected', async () => {
    const f = providerFixture('ls')
    f.catalog.rejectGroupKey = true
    const catalog = await f.service.discoverModels()
    expect(catalog.stale).toBe(false)
    expect(catalog.routes?.some(route => route.account === 'ls' && route.group === 'Gemini')).toBe(true)
    const reads = f.network.filter(request => request.url.endsWith('/api/device/group'))
    expect(reads.map(request => [request.init?.method, new Headers(request.init?.headers).get('Authorization')]))
      .toEqual([['GET', 'Bearer paid-secret'], ['GET', 'Bearer session-secret']])
  })

  it('excludes an unconfigured advertised group without failing the working current route', async () => {
    const f = providerFixture('ls')
    f.providers.push({ account: 'primary', label: '旧供应商', kind: 'paid', groups: [{ id: 'plus 2组' }] })
    f.catalog.unconfigured.add('primary:plus 2组')
    const catalog = await f.service.discoverModels()
    expect(catalog.stale).toBe(false)
    expect(catalog.models.some(m => m.id === 'gpt-6-astra' && m.account === 'ls')).toBe(true)
    expect(catalog.routes?.some(r => r.account === 'primary')).toBe(false)
    expect(catalog.providers?.some(p => p.account === 'primary')).toBe(false)
    expect(f.network.some(r => r.url.endsWith('/group') && r.init?.method === 'POST')).toBe(false)
  })
})
