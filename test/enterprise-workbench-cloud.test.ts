import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { EnterpriseService, type EnterpriseServiceNote } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import { ENTERPRISE_VAULT_FILENAME, SecureEnterpriseCredentialVault, type SafeStorageCryptoAdapter } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { parseWorkbenchCloudContext, parseWorkbenchCloudEnvelope, resolveCloudAppBySlug, resolveWorkbenchSlug, WorkbenchSlugCache, workbenchServicePath } from '../packages/dsh-desktop-enterprise/desktop/workbench-cloud'
import { createWorkbenchCloudTransport } from '../packages/dsh-desktop-enterprise/enterprise-auth.js'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

const BOARD = '@acme/board'
const KEY = 'c'.repeat(16)
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

function row(packageName: string, extra: Record<string, unknown> = {}) {
  return { id: 'a'.repeat(32), package_name: packageName, display_name: packageName, current_version: { id: 'b'.repeat(32), version: '1.0.0' }, ...extra }
}
const cloudRow = row(BOARD, { source: 'cloud', disabled: false, cloud: { app_id: 'd'.repeat(32), slug: 'board', state: 'online' } })

describe('cloud workbench channel primitives', () => {
  it('accepts only the channel envelope and forwards the request fields untouched', () => {
    const parsed = parseWorkbenchCloudEnvelope({ packageName: BOARD, connectionKey: KEY, path: '/api/x', method: 'POST', headers: { accept: '*/*' }, body: 'e30=', bodyEncoding: 'base64' })
    expect(parsed).toEqual({ packageName: BOARD, connectionKey: KEY, request: { path: '/api/x', method: 'POST', headers: { accept: '*/*' }, body: 'e30=', bodyEncoding: 'base64' } })
    for (const input of [null, [], { packageName: BOARD }, { packageName: 'Bad Name', connectionKey: KEY, path: '/' },
      { packageName: BOARD, connectionKey: 'short', path: '/' }, { packageName: BOARD, connectionKey: KEY, path: '/', slug: 'x' }]) {
      expect(() => parseWorkbenchCloudEnvelope(input)).toThrow(expect.objectContaining({ code: 'invalid_request', status: 400 }))
    }
  })

  it('reads the development context facts and rejects malformed answers', () => {
    expect(parseWorkbenchCloudContext({ runtime_enabled: true, administrator: false, cloud_allowed: false, menu_key: 'plugin_workbench_cloud', can_apply: true, pending_application: { instance_id: 51, status: 'pending' } }))
      .toEqual({ runtimeEnabled: true, administrator: false, cloudAllowed: false, canApply: true, pendingApplication: { instanceId: 51, status: 'pending' } })
    expect(parseWorkbenchCloudContext({ runtime_enabled: true, administrator: true, cloud_allowed: true, can_apply: false, pending_application: null }).pendingApplication).toBeNull()
    for (const input of [null, [], {}, { runtime_enabled: 'yes', administrator: false, cloud_allowed: false, can_apply: false }, { runtime_enabled: true, administrator: false, cloud_allowed: false, can_apply: false, pending_application: { instance_id: 'x', status: 'pending' } }]) {
      expect(() => parseWorkbenchCloudContext(input)).toThrow(expect.objectContaining({ status: 502 }))
    }
  })

  it('keeps every service path under the workbench root', () => {
    expect(workbenchServicePath('board', '/')).toBe('/apps/board/')
    expect(workbenchServicePath('board', '/api/visits?page=2')).toBe('/apps/board/api/visits?page=2')
    for (const path of ['/../admin', '/api/../../other', '//evil', '/api/%2e%2e/x', '/api/a%2fb', 'api/x', '/./x', '/x/.']) {
      expect(() => workbenchServicePath('board', path)).toThrow(expect.objectContaining({ code: 'invalid_request' }))
    }
    expect(() => workbenchServicePath('Bad Slug', '/')).toThrow(expect.objectContaining({ code: 'workbench_unbound' }))
  })

  it('finds the application already published under a slug, with who published it (F009 update path)', async () => {
    const mine = { ...cloudRow, publisher_user_id: 7, current_version: { id: 'v'.repeat(32), version: '1.0.0' }, cloud: { ...((cloudRow as Record<string, unknown>).cloud as Record<string, unknown>), current_version_id: 'e'.repeat(32) } }
    const pages: number[] = []
    const source = { page: async (page: number) => { pages.push(page); return { status_code: 200, data: { data: page === 1 ? [row('other')] : [mine], total: 101 } } } }
    expect(await resolveCloudAppBySlug('board', source)).toEqual({
      appId: 'd'.repeat(32), currentVersionId: 'e'.repeat(32), state: 'online', packageName: BOARD, packageVersion: '1.0.0', publisherUserId: 7, disabled: false
    })
    expect(pages).toEqual([1, 2])
    expect(await resolveCloudAppBySlug('elsewhere', { page: async () => ({ status_code: 200, data: { data: [mine], total: 1 } }) })).toBeUndefined()
    expect(await resolveCloudAppBySlug('board', { page: async () => ({ status_code: 200, data: { data: [row(BOARD, { source: 'enterprise', cloud: { slug: 'board' } })], total: 1 } }) })).toBeUndefined()
    // A disabled or still-staged application is reported as such; the caller decides.
    expect(await resolveCloudAppBySlug('board', { page: async () => ({ status_code: 200, data: { data: [{ ...mine, disabled: true, cloud: { ...mine.cloud, state: 'stopped', current_version_id: null } }], total: 1 } }) })).toMatchObject({ disabled: true, state: 'stopped', currentVersionId: null })
    await expect(resolveCloudAppBySlug('board', { page: async () => ({ status_code: 500, data: null }) })).rejects.toMatchObject({ code: 'request_failed' })
  })

  it('resolves the slug by paging the employee list and refuses non-cloud or disabled workbenches', async () => {
    const pages: number[] = []
    const source = { page: async (page: number) => { pages.push(page); return { status_code: 200, data: { data: page === 1 ? [row('other')] : [cloudRow], total: 101 } } } }
    expect(await resolveWorkbenchSlug(BOARD, source)).toBe('board')
    expect(pages).toEqual([1, 2])
    expect(await resolveWorkbenchSlug('@acme/missing', { page: async () => ({ status_code: 200, data: { data: [row('other')], total: 1 } }) })).toBeUndefined()
    expect(await resolveWorkbenchSlug(BOARD, { page: async () => ({ status_code: 200, data: { data: [row(BOARD, { source: 'enterprise' })], total: 1 } }) })).toBeUndefined()
    expect(await resolveWorkbenchSlug(BOARD, { page: async () => ({ status_code: 200, data: { data: [{ ...cloudRow, disabled: true }], total: 1 } }) })).toBeUndefined()
    await expect(resolveWorkbenchSlug(BOARD, { page: async () => ({ status_code: 500, data: null }) })).rejects.toMatchObject({ code: 'request_failed' })
  })

  it('caches resolved slugs per account, shares one lookup between concurrent callers and remembers misses briefly', async () => {
    let now = 1_000
    let calls = 0
    const cache = new WorkbenchSlugCache(() => now)
    const source = { page: async () => { calls += 1; await new Promise(resolve => setTimeout(resolve, 5)); return { status_code: 200, data: { data: [cloudRow], total: 1 } } } }
    expect(await Promise.all([cache.resolve(KEY, BOARD, source), cache.resolve(KEY, BOARD, source)])).toEqual(['board', 'board'])
    expect(calls).toBe(1)
    await cache.resolve(KEY, BOARD, source)
    expect(calls).toBe(1)
    await cache.resolve('d'.repeat(16), BOARD, source)
    expect(calls).toBe(2)
    await expect(cache.resolve(KEY, '@acme/missing', source)).rejects.toMatchObject({ code: 'workbench_unbound', status: 404 })
    await expect(cache.resolve(KEY, '@acme/missing', source)).rejects.toMatchObject({ code: 'workbench_unbound' })
    expect(calls).toBe(3)
    now += 20_000
    await expect(cache.resolve(KEY, '@acme/missing', source)).rejects.toMatchObject({ code: 'workbench_unbound' })
    expect(calls).toBe(4)
  })
})

function memorySafeStorage(): SafeStorageCryptoAdapter {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: plainText => Buffer.from(plainText, 'utf8'),
    decryptString: encrypted => Buffer.from(encrypted as Buffer).toString('utf8')
  }
}

async function completeBrowserLogin(origin: string, authorizationUrl: string) {
  const authId = new URL(authorizationUrl).searchParams.get('auth_id')
  const html = await (await fetch(`${origin}/__mock/authorize`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ auth_id: authId ?? '', email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow' })
  })).text()
  const literal = /location\.replace\((".*?")\)/u.exec(html)?.[1]
  expect(literal).toBeTruthy()
  expect(await fetch(new URL(JSON.parse(literal!))).then(response => response.status)).toBe(200)
}

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 25))
  expect(check()).toBe(true)
}

interface Hosted {
  origin: string
  sessions: number
  cookie: () => string
  hits: Array<{ url: string; method: string; cookie: string | null; authorization: string | null; body: string | null; pluginId: string | null }>
  rejectNext: number
  streams: ReadableStreamDefaultController<Uint8Array>[]
}

/** The hosted service, the session exchange and the workbench list live in the fetch adapter; everything else is the real mock server. */
async function connectedService() {
  const mock = createMockEnterpriseServer({ port: 0 })
  const origin = await mock.listen()
  cleanups.push(() => mock.close())
  const hosted: Hosted = { origin, sessions: 0, cookie: () => `session-cookie-${hosted.sessions}-${'x'.repeat(24)}`, hits: [], rejectNext: 0, streams: [] }
  const fetchImpl: EnterpriseFetch = createEnterpriseFetch(async (input, init) => {
    const url = new URL(input)
    const headers = new Headers(init?.headers)
    if (url.pathname === '/api/v1/dsh/web-session') {
      expect(headers.get('authorization')).toMatch(/^Bearer .+/u)
      hosted.sessions += 1
      return Response.json({ cookie: hosted.cookie(), cookie_name: 'bs_session', expires_in: 300 })
    }
    if (url.pathname === '/api/v1/dsh/market/workbenches' && headers.get('authorization')) {
      return Response.json({ status_code: 200, status_message: 'SUCCESS', data: { data: [row('other'), cloudRow], total: 2 } })
    }
    if (url.pathname.startsWith('/apps/')) {
      const body = init?.body === undefined ? null : Buffer.from(init.body as Uint8Array).toString('utf8')
      hosted.hits.push({ url: input, method: init?.method ?? 'GET', cookie: headers.get('cookie'), authorization: headers.get('authorization'), body, pluginId: headers.get('x-dsh-plugin-id') })
      if (hosted.rejectNext > 0) { hosted.rejectNext -= 1; return Response.json({ decision: 'login' }, { status: 401 }) }
      if (url.pathname.endsWith('/api/events')) {
        return new Response(new ReadableStream<Uint8Array>({ start: controller => { hosted.streams.push(controller); controller.enqueue(new TextEncoder().encode('event: changed\ndata: 1\n\n')) } }),
          { headers: { 'content-type': 'text/event-stream', 'x-bisheng-access-level': 'editor' } })
      }
      return Response.json({ path: url.pathname, body }, { headers: { 'x-bisheng-access-level': 'viewer', 'set-cookie': 'leak=1' } })
    }
    return fetch(input, init)
  })
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-workbench-cloud-'))
  const entries: EnterpriseServiceNote[] = []
  const service = new EnterpriseService({
    vault: new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage()),
    fetchImpl, allowInsecureLoopback: true, note: entry => { entries.push(entry) }
  })
  await service.restore()
  cleanups.push(() => service.stop())
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await waitFor(() => service.snapshot().connected)
  const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true })
  cleanups.push(() => broker.stop())
  const transport = createWorkbenchCloudTransport(broker.url, broker.capability)
  const connectionKey = service.snapshot().connectionKey!
  return { service, hosted, entries, transport, connectionKey, brokerUrl: broker.url, request: (path: string, init?: Record<string, unknown>, identity = { packageName: BOARD, connectionKey }) => transport.request(identity, path, init) }
}

describe('cloud workbench channel through the Desktop broker', () => {
  it('forwards a workbench request under its own slug with the employee web session and audits it', async () => {
    const { hosted, entries, request } = await connectedService()
    const response = await request('/api/visits?page=2', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"note":"hi"}' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ path: '/apps/board/api/visits', body: '{"note":"hi"}' })
    expect(response.headers.get('x-bisheng-access-level')).toBe('viewer')
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(hosted.hits).toHaveLength(1)
    expect(hosted.hits[0]).toMatchObject({ url: `${hosted.origin}/apps/board/api/visits?page=2`, method: 'POST', cookie: `bs_session=${hosted.cookie()}`, authorization: `Bearer ${hosted.cookie()}`, pluginId: `workbench:${BOARD}` })
    expect(hosted.sessions).toBe(1)
    // The second call reuses the cached session and the resolved slug.
    expect((await request('/api/me')).status).toBe(200)
    expect(hosted.sessions).toBe(1)
    await waitFor(() => entries.filter(entry => entry.event === 'workbench_cloud_request').length === 2)
    expect(entries.find(entry => entry.event === 'workbench_cloud_request')).toMatchObject({ pluginId: `workbench:${BOARD}`, path: '/api/visits', status: 200 })
  })

  it('exchanges a new web session once when the entrance asks to sign in again', async () => {
    const { hosted, request } = await connectedService()
    hosted.rejectNext = 1
    const response = await request('/api/me')
    expect(response.status).toBe(200)
    expect(hosted.sessions).toBe(2)
    expect(hosted.hits.map(hit => hit.cookie)).toEqual(['bs_session=session-cookie-1-' + 'x'.repeat(24), 'bs_session=session-cookie-2-' + 'x'.repeat(24)])
    hosted.rejectNext = 2
    hosted.hits.length = 0
    // A repeated refusal is the service's answer, not a reason to loop.
    const again = await request('/api/me')
    expect(again.status).toBe(401)
    await again.body?.cancel()
    expect(hosted.sessions).toBe(3)
    expect(hosted.hits).toHaveLength(2)
  })

  it('streams server-sent events and ends them when the employee signs out', async () => {
    const { service, hosted, request } = await connectedService()
    const response = await request('/api/events', { headers: { accept: 'text/event-stream' } })
    expect(response.headers.get('content-type')).toBe('text/event-stream')
    const reader = response.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('event: changed\ndata: 1\n\n')
    hosted.streams[0]!.enqueue(new TextEncoder().encode('data: 2\n\n'))
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 2\n\n')
    const pending = expect(reader.read()).rejects.toThrow()
    await service.logout()
    await pending
    await expect(request('/api/me')).rejects.toMatchObject({ errorCode: 'not_connected', status: 401 })
    expect(hosted.hits).toHaveLength(1)
  })

  it('refuses paths outside the workbench root, unknown packages, stale accounts and non-owner callers', async () => {
    const { hosted, request, brokerUrl, connectionKey } = await connectedService()
    await expect(request('/../admin')).rejects.toMatchObject({ errorCode: 'invalid_request', status: 400 })
    await expect(request('/api/me', {}, { packageName: '@acme/missing', connectionKey })).rejects.toMatchObject({ errorCode: 'workbench_unbound', status: 404 })
    await expect(request('/api/me', {}, { packageName: 'other', connectionKey })).rejects.toMatchObject({ errorCode: 'workbench_unbound', status: 404 })
    await expect(request('/api/me', {}, { packageName: BOARD, connectionKey: 'd'.repeat(16) })).rejects.toMatchObject({ errorCode: 'session_changed', status: 409 })
    expect(hosted.hits).toHaveLength(0)
    const forged = createWorkbenchCloudTransport(brokerUrl, 'not-the-owner')
    await expect(forged.request({ packageName: BOARD, connectionKey }, '/api/me')).rejects.toMatchObject({ errorCode: 'authorization_denied', status: 403 })
  })
})
