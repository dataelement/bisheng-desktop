import { afterEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWebEnterpriseAuth } from 'dsh-desktop-enterprise/auth-web-host'
import { parseToken } from '../packages/dsh-desktop-enterprise/contract.js'

const mounted = vi.hoisted(() => ({}))
vi.mock('../packages/dsh-desktop-enterprise/market.js', () => ({
  applyEnterpriseMarket(ctx, account, options) {
    const stop = vi.fn()
    Object.assign(mounted, { account, auth: options.auth, stop })
    return { stop }
  }
}))
vi.mock('../packages/dsh-desktop-enterprise/workbench-market.js', () => ({ applyEnterpriseWorkbenchMarket: () => ({ stop: vi.fn() }) }))
vi.mock('../packages/dsh-desktop-enterprise/workbench-access.js', () => ({ applyEnterpriseWorkbenchAccess: () => ({}) }))
vi.mock('../packages/dsh-desktop-enterprise/workbench-install.js', () => ({ applyEnterpriseWorkbenchInstall() {} }))
vi.mock('../packages/dsh-desktop-enterprise/workbench-favorites.js', () => ({ applyWorkbenchFavorites() {} }))
import { apply } from '../packages/dsh-desktop-enterprise/index.js'

const cleanups = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })
const identity = { pluginId: 'a'.repeat(32), instanceId: 'plugin-one' }
const base = 'https://enterprise.example.test'
const user = { id: 'user-one', username: 'fixture', display_name: 'Fixture user' }, tenant = { id: 'tenant-one', name: 'Fixture tenant' }
function tokenReply() { return { token_type: 'Bearer', access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600, refresh_expires_in: 7200, session_id: 'session-one', session_expires_at: new Date(Date.now() + 7200000).toISOString(), user, tenant } }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

async function pluginFixture({ expired = false, sessionExpired = false, fetchImpl, sessionId = 'session-one' } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'enterprise-web-auth-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  vi.stubEnv('DSH_DESKTOP_ENTERPRISE_BROKER_URL', '')
  vi.stubEnv('DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY', '')
  const tokens = parseToken({ ...tokenReply(), session_id: sessionId }, base)
  if (expired) tokens.access_expires_at = new Date(0).toISOString()
  if (sessionExpired) tokens.session_expires_at = new Date(0).toISOString()
  const file = join(home, 'enterprise-session.json')
  await writeFile(file, JSON.stringify({ base, tokens, user, tenant }))
  const routes = new Map(), effects = []
  const fetchMock = vi.fn(fetchImpl ?? (async () => Response.json({ status_code: 200, data: [] })))
  vi.stubGlobal('fetch', fetchMock)
  const ctx = { connection: { fetch: { register(route) { routes.set(route.path, route) } } }, provide() {}, effect(fn) { effects.push(fn()) } }
  apply(ctx, {})
  cleanups.push(() => { for (const dispose of effects) dispose?.() })
  const route = async (path, body = {}) => routes.get(path).fetch(new Request('http://host' + path, { method: 'POST', body: JSON.stringify(body) }))
  return { file, fetchMock, route, dispose: () => effects.forEach(dispose => dispose?.()), auth: mounted.auth, account: mounted.account }
}

it.each([['', 'BISHENG'], ['Example & <Web>', 'Example &amp; &lt;Web&gt;']])('uses the Web host identity for device metadata and escaped callback title: %j', async (name, escaped) => {
  vi.stubEnv('DSH_DESKTOP_PRODUCT_NAME', name)
  const nativeFetch = globalThis.fetch
  let authorization
  const fixture = await pluginFixture({ fetchImpl: async (url, options) => {
    if (String(url).endsWith('/api/v1/dsh/config')) return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0' })
    if (String(url).endsWith('/api/v1/dsh/authorizations')) {
      authorization = JSON.parse(options.body)
      return Response.json({ auth_id: 'auth', authorize_url: base + '/desktop-login?auth_id=auth', expires_in: 60 })
    }
    return Response.json({ status_code: 200, data: [] })
  } })
  const response = await fixture.route('/api/enterprise.login.start', { base })
  expect(response.status).toBe(200)
  expect(authorization.device_name).toBe(name || 'BISHENG')
  const callback = new URL(authorization.redirect_uri)
  callback.search = new URLSearchParams({ auth_id: 'auth', state: authorization.state }).toString()
  const page = await nativeFetch(callback, { headers: { connection: 'close' } }).then(response => response.text())
  expect(page).toContain(`<title>${escaped}</title>`)
  expect(page).not.toContain('<Web>')
})

function loginFixture(sessionId = 'session-one') {
  return pluginFixture({ sessionId, fetchImpl: async url => {
    const { origin, pathname } = new URL(url)
    if (pathname.endsWith('/config')) return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0' })
    if (pathname.endsWith('/authorizations')) return Response.json({ auth_id: 'auth', authorize_url: origin + '/desktop-login?auth_id=auth', expires_in: 60 })
    if (pathname.endsWith('/token')) return Response.json({ ...tokenReply(), session_id: sessionId, access_token: 'replacement' })
    return Response.json({ status_code: 200, data: [] })
  } })
}

it.each(['replace', 'logout', 'dispose'])('does not publish a login invalidated during market cleanup by %s', async mode => {
  const gate = deferred()
  const fixture = await loginFixture()
  const before = fixture.account.state().connectionKey
  mounted.stop.mockReturnValueOnce(gate.promise)
  const login = await fixture.route('/api/enterprise.login.start', { base: 'https://other.example.test' })
  expect(login.status).toBe(200)
  const finishing = fixture.route('/api/enterprise.login.manual', { identityTicket: 'ticket' })
  try {
    await vi.waitFor(() => expect(mounted.stop).toHaveBeenCalled())
    expect(JSON.parse(await readFile(fixture.file, 'utf8')).base).toBe(base)
    if (mode === 'replace') expect((await fixture.route('/api/enterprise.login.start', { base })).status).toBe(200)
    if (mode === 'logout') expect((await fixture.route('/api/enterprise.logout')).status).toBe(200)
    if (mode === 'dispose') fixture.dispose()
  } finally {
    gate.resolve()
  }
  expect((await finishing).status).toBe(409)
  if (mode === 'logout') {
    expect(fixture.account.state().connected).toBe(false)
    await expect(readFile(fixture.file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  } else {
    expect(fixture.account.state()).toMatchObject({ connected: false, phase: 'authorizing', connectionKey: before })
    expect(JSON.parse(await readFile(fixture.file, 'utf8')).tokens.access_token).toBe('renewed-access')
  }
})

it('aborts and discards delayed history on sign-in even when the same account comes back', async () => {
  const sessionId = 'a'.repeat(32)
  const fixture = await loginFixture(sessionId)
  const started = deferred(), gate = deferred()
  const original = fixture.fetchMock.getMockImplementation()
  fixture.fetchMock.mockImplementation(async (url, init) => {
    if (String(url).endsWith('/auth/session')) return Response.json({ status_code: 200, data: {
      native_cookie_v1: true, client_id: 'bisheng-desktop', refresh_mode: 'native', session_id: sessionId, user, tenant
    } })
    if (!String(url).includes('/chat/list?')) return original(url, init)
    started.resolve(init.signal)
    await gate.promise
    return Response.json({ data: [{ chat_id: 'old', name: 'old history' }] })
  })
  const history = fixture.route('/api/enterprise.chat.history')
  const signal = await Promise.race([started.promise, history.then(() => { throw new Error('History was not held') })])
  try {
    expect((await fixture.route('/api/enterprise.login.start', { base })).status).toBe(200)
    expect((await fixture.route('/api/enterprise.login.manual', { identityTicket: 'ticket' })).status).toBe(200)
    expect(signal.aborted).toBe(true)
    expect(fixture.fetchMock.mock.calls.some(([url]) => String(url).endsWith('/web-session'))).toBe(false)
  } finally { gate.resolve() }
  const reply = await history
  expect(reply.status).toBe(409)
  expect(await reply.text()).not.toContain('old history')
})

it('makes the old Web account unavailable to transports while another login is pending', async () => {
  const fixture = await loginFixture()
  const grant = await fixture.auth.grant(identity)
  expect((await grant.state()).connected).toBe(true)
  await fixture.route('/api/enterprise.login.start', { base: 'https://other.example.test' })
  expect(fixture.account.state()).toMatchObject({ connected: false, phase: 'authorizing', modelsAvailable: false })
  await expect(fixture.auth.grant(identity)).rejects.toMatchObject({ errorCode: 'authorization_denied' })
  expect(fixture.fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/plugin/data'))).toBe(false)
})

it('keeps a new login when an earlier logout finishes its cleanup late', async () => {
  const fixture = await loginFixture()
  const gate = deferred()
  mounted.stop.mockReturnValueOnce(gate.promise)
  const logout = fixture.route('/api/enterprise.logout')
  const other = 'https://other.example.test'
  try {
    await vi.waitFor(() => expect(mounted.stop).toHaveBeenCalled())
    expect(fixture.account.state().connected).toBe(false)
    expect((await fixture.route('/api/enterprise.login.start', { base: other })).status).toBe(200)
    expect((await fixture.route('/api/enterprise.login.manual', { identityTicket: 'ticket' })).status).toBe(200)
  } finally {
    gate.resolve()
  }
  expect((await logout).status).toBe(409)
  expect(fixture.account.state()).toMatchObject({ connected: true, base: other })
  expect(JSON.parse(await readFile(fixture.file, 'utf8')).base).toBe(other)
})

it('wires standalone Web plugins to the signed-in host without a broker or login', async () => {
  const fixture = await pluginFixture()
  const transport = await fixture.auth.grant(identity)
  const state = await transport.state()
  expect(state).toMatchObject({ connected: true, userId: user.id, enterpriseId: tenant.id })
  const response = await transport.request('/api/plugin/data', { sessionVersion: state.sessionVersion })
  await response.text()
  const call = fixture.fetchMock.mock.calls.find(([url]) => String(url).endsWith('/api/plugin/data'))
  expect(call[1].headers.get('authorization')).toBe('Bearer renewed-access')
  expect(call[1].headers.get('x-dsh-plugin-id')).toBe(identity.pluginId)
  expect(call[1].redirect).toBe('error')
  expect(fixture.fetchMock.mock.calls.some(([url]) => ['authorizations', 'login', '/v1/auth/'].some(path => String(url).includes(path)))).toBe(false)
  await fixture.auth.revoke(transport)
  await expect(transport.state()).rejects.toMatchObject({ errorCode: 'session_changed' })
})

it.each([['logout', 'headers'], ['dispose', 'headers'], ['logout', 'body'], ['dispose', 'body']])('does not revive a session after %s while awaiting token %s', async (mode, phase) => {
  const gate = deferred(), started = deferred()
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    if (String(url).endsWith('/api/v1/dsh/token')) {
      if (phase === 'body') return { ok: true, json: () => { started.resolve(); return gate.promise } }
      started.resolve(); return gate.promise
    }
    return Response.json({ status_code: 200, data: [] })
  } })
  await started.promise
  const transport = await fixture.auth.grant(identity)
  const state = await transport.state()
  const pending = transport.request('/api/plugin/data', { sessionVersion: state.sessionVersion })
  const denied = expect(pending).rejects.toMatchObject({ errorCode: 'session_changed' })
  if (mode === 'logout') await fixture.route('/api/enterprise.logout')
  else fixture.dispose()
  gate.resolve(phase === 'body' ? tokenReply() : Response.json(tokenReply()))
  await denied
  await vi.waitFor(() => expect(fixture.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/v1/dsh/token'))).toHaveLength(1))
  // Let the actual response parsing and refresh commit finish before inspecting disk.
  await new Promise(resolve => setImmediate(resolve))
  if (mode === 'logout') await expect(readFile(fixture.file, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  else expect(JSON.parse(await readFile(fixture.file, 'utf8')).tokens.access_expires_at).toBe(new Date(0).toISOString())
  expect(fixture.fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/plugin/data'))).toBe(false)
})

it.each(['headers', 'body'])('keeps a renewal completed during a failed Web switch private until rollback (%s)', async phase => {
  const renewal = deferred(), started = deferred(), config = deferred()
  const other = 'https://other.example.test'
  const catalog = vi.fn()
  let renewals = 0
  const fixture = await pluginFixture({ expired: true, fetchImpl: async (url, init) => {
    if (String(url) === other + '/api/v1/dsh/config') return config.promise
    if (String(url).endsWith('/api/v1/dsh/token')) {
      if (++renewals > 1) return Response.json({}, { status: 401 })
      if (phase === 'body') return { ok: true, json() { started.resolve(); return renewal.promise } }
      started.resolve()
      return renewal.promise
    }
    if (String(url).endsWith('/api/v1/dsh/models')) {
      catalog(new Headers(init.headers).get('authorization'))
      return Response.json({ object: 'list', data: [] })
    }
    return Response.json({ status_code: 200, data: [] })
  } })
  await started.promise
  const switching = fixture.route('/api/enterprise.login.start', { base: other })
  try {
    await vi.waitFor(() => expect(fixture.account.state().phase).toBe('authorizing'))
    const rotated = { ...tokenReply(), access_token: 'rotated-access', refresh_token: 'rotated-refresh' }
    renewal.resolve(phase === 'body' ? rotated : Response.json(rotated))
    await new Promise(resolve => setImmediate(resolve))
    expect(fixture.account.state().connected).toBe(false)
    await expect(fixture.auth.grant(identity)).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    expect(catalog).not.toHaveBeenCalled()
  } finally {
    config.resolve(new Response('', { status: 503 }))
  }
  expect((await switching).status).toBe(503)
  expect((await fixture.route('/api/enterprise.models.refresh')).status).toBe(200)
  expect(renewals).toBe(1)
  expect(catalog).toHaveBeenCalledWith('Bearer rotated-access')
  expect(JSON.parse(await readFile(fixture.file, 'utf8'))).toMatchObject({ base, tokens: { refresh_token: 'rotated-refresh' } })
})

it('does not let an old renewal overwrite a successful Web switch', async () => {
  const renewal = deferred(), started = deferred()
  const other = 'https://other.example.test'
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    const { origin, pathname } = new URL(url)
    if (origin === base && pathname.endsWith('/token')) { started.resolve(); return renewal.promise }
    if (pathname.endsWith('/config')) return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0' })
    if (pathname.endsWith('/authorizations')) return Response.json({ auth_id: 'auth', authorize_url: origin + '/desktop-login?auth_id=auth', expires_in: 60 })
    if (pathname.endsWith('/token')) return Response.json({ ...tokenReply(), access_token: 'replacement' })
    if (pathname.endsWith('/models')) return Response.json({ object: 'list', data: [] })
    return Response.json({})
  } })
  await started.promise
  expect((await fixture.route('/api/enterprise.login.start', { base: other })).status).toBe(200)
  expect((await fixture.route('/api/enterprise.login.manual', { identityTicket: 'ticket' })).status).toBe(200)
  renewal.resolve(Response.json({ ...tokenReply(), access_token: 'late' }))
  await new Promise(resolve => setImmediate(resolve))
  expect(fixture.account.state()).toMatchObject({ connected: true, base: other })
  expect(JSON.parse(await readFile(fixture.file, 'utf8'))).toMatchObject({ base: other, tokens: { access_token: 'replacement' } })
})

it('applies a rejected renewal to the suspended account only when the switch rolls back', async () => {
  const renewal = deferred(), started = deferred(), config = deferred()
  const other = 'https://other.example.test'
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    if (String(url).endsWith('/token')) { started.resolve(); return renewal.promise }
    if (String(url).startsWith(other)) return config.promise
    return Response.json({})
  } })
  await started.promise
  const switching = fixture.route('/api/enterprise.login.start', { base: other })
  await vi.waitFor(() => expect(fixture.account.state().phase).toBe('authorizing'))
  renewal.resolve(Response.json({}, { status: 401 }))
  await new Promise(resolve => setImmediate(resolve))
  expect(fixture.account.state()).toMatchObject({ base: other, phase: 'authorizing' })
  config.resolve(new Response('', { status: 503 }))
  expect((await switching).status).toBe(503)
  expect(fixture.account.state()).toMatchObject({ base, connected: false, phase: 'reauthRequired' })
})

it('does not authorize an expired enterprise session even while its access token is fresh', async () => {
  const fixture = await pluginFixture({ sessionExpired: true })
  await vi.waitFor(() => expect(fixture.account.state()).toMatchObject({ connected: false, phase: 'reauthRequired' }))
  await expect(fixture.auth.grant(identity)).rejects.toMatchObject({ errorCode: 'authorization_denied' })
  expect(fixture.fetchMock).not.toHaveBeenCalled()
})

it('shares proactive refresh across concurrent plugin requests', async () => {
  const gate = deferred(), started = deferred()
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    if (String(url).endsWith('/api/v1/dsh/token')) { started.resolve(); return gate.promise }
    if (String(url).endsWith('/api/plugin/data')) return new Response('ok')
    return Response.json({ status_code: 200, data: [] })
  } })
  await started.promise
  const transport = await fixture.auth.grant(identity), state = await transport.state()
  const requests = Array.from({ length: 4 }, () => transport.request('/api/plugin/data', { sessionVersion: state.sessionVersion }))
  gate.resolve(Response.json(tokenReply()))
  const responses = await Promise.all(requests)
  expect(responses.map(response => response.status)).toEqual(Array(4).fill(200))
  await Promise.all(responses.map(response => response.text()))
  expect(fixture.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/v1/dsh/token'))).toHaveLength(1)
  expect(fixture.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/plugin/data'))).toHaveLength(4)
})

it('refreshes once for concurrent 401 responses and replays POST bodies', async () => {
  const gate = deferred(), started = deferred(), calls = []
  const fixture = await pluginFixture({ fetchImpl: async (url, init) => {
    if (String(url).endsWith('/api/v1/dsh/token')) { started.resolve(); return gate.promise }
    if (String(url).endsWith('/api/plugin/data')) {
      calls.push({ token: init.headers.get('authorization'), body: Buffer.from(init.body).toString(), method: init.method })
      return new Response('result', { status: init.headers.get('authorization') === 'Bearer renewed-access' ? 401 : 200 })
    }
    return Response.json({ status_code: 200, data: [] })
  } })
  const transport = await fixture.auth.grant(identity), state = await transport.state()
  const requests = Array.from({ length: 4 }, () => transport.request('/api/plugin/data', { method: 'POST', body: 'hello', sessionVersion: state.sessionVersion }))
  await started.promise
  const rotated = { ...tokenReply(), access_token: 'rotated-access', refresh_token: 'rotated-refresh' }
  gate.resolve(Response.json(rotated))
  const responses = await Promise.all(requests)
  expect(responses.map(r => r.status)).toEqual([200, 200, 200, 200])
  await Promise.all(responses.map(r => r.text()))
  expect(calls).toHaveLength(8)
  expect(calls.every(c => c.method === 'POST' && c.body === 'hello')).toBe(true)
  expect(fixture.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/v1/dsh/token'))).toHaveLength(1)
})

it('retries OAuth exchange once after host credential refresh', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const refreshSession = vi.fn(async () => ({ base, user, tenant, tokens: { access_token: 'new-host' } }))
  const fetchImpl = vi.fn(async (url, init) => {
    if (String(url).endsWith('/api/v1/oauth2/token')) {
      if (new URLSearchParams(init.body).get('subject_token') === 'host') return new Response(null, { status: 401 })
      return Response.json({ issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', access_token: 'synthetic.app.token', expires_in: 300, scope: 'openid profile' })
    }
    return new Response('ok')
  })
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'host' } }), refreshSession, fetchImpl })
  const transport = await auth.grant(identity)
  const response = await transport.requestApp('app-one', '/data', { appBaseUrl: 'https://app.example.test', sessionVersion: 'one' })
  expect(await response.text()).toBe('ok')
  expect(refreshSession).toHaveBeenCalledTimes(1)
  expect(fetchImpl).toHaveBeenCalledTimes(3)
})

it('returns the second 401 without another refresh', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const refreshSession = vi.fn(async () => ({ base, user, tenant, tokens: { access_token: 'new-host' } }))
  const fetchImpl = vi.fn(async () => new Response('denied', { status: 401 }))
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'host' } }), refreshSession, fetchImpl })
  const transport = await auth.grant(identity)
  const response = await transport.request('/api/data', { sessionVersion: 'one' })
  expect(response.status).toBe(401)
  await response.text()
  expect(refreshSession).toHaveBeenCalledTimes(1)
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})

it('does not replay after a session switch while refreshing', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }, gate = deferred(), started = deferred()
  const fetchImpl = vi.fn(async () => new Response(null, { status: 401 }))
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'host' } }), refreshSession: async () => { started.resolve(); return gate.promise }, fetchImpl })
  const transport = await auth.grant(identity)
  const request = transport.request('/api/data', { sessionVersion: 'one' })
  const rejected = expect(request).rejects.toMatchObject({ errorCode: 'session_changed' })
  await started.promise
  account.connectionKey = 'two'
  gate.resolve({ base, user, tenant, tokens: { access_token: 'new-host' } })
  await rejected
  expect(fetchImpl).toHaveBeenCalledTimes(1)
})

it('does not retry a target application 401 with host credentials', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const refreshSession = vi.fn()
  const fetchImpl = vi.fn(async url => String(url).endsWith('/api/v1/oauth2/token') ? Response.json({
    issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer',
    access_token: 'synthetic.app.token', expires_in: 300, scope: 'openid profile'
  }) : new Response('denied', { status: 401 }))
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'host' } }), refreshSession, fetchImpl })
  const transport = await auth.grant(identity)
  const response = await transport.requestApp('app-one', '/data', { appBaseUrl: 'https://app.example.test', sessionVersion: 'one' })
  expect(response.status).toBe(401)
  await response.text()
  expect(refreshSession).not.toHaveBeenCalled()
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})

it.each(['base', 'user', 'tenant', 'session'])('does not adopt another disk %s after a rejected refresh', async field => {
  const gate = deferred(), started = deferred()
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    if (String(url).endsWith('/api/v1/dsh/token')) { started.resolve(); return gate.promise }
    return Response.json({ status_code: 200, data: [] })
  } })
  await started.promise
  const disk = { base, user, tenant, tokens: parseToken(tokenReply(), base) }
  disk.tokens.refresh_token = 'other-refresh'
  if (field === 'base') disk.base = 'https://other.example.test'
  else if (field === 'session') disk.tokens.session_id = 'other-session'
  else disk[field] = { id: 'other', name: 'Other fixture' }
  await writeFile(fixture.file, JSON.stringify(disk))
  const transport = await fixture.auth.grant(identity), state = await transport.state()
  const pending = transport.request('/api/plugin/data', { sessionVersion: state.sessionVersion })
  const denied = expect(pending).rejects.toMatchObject({ errorCode: 'session_changed' })
  gate.resolve(Response.json({ error: { message: 'expired fixture refresh' } }, { status: 401 }))
  await denied
  expect(fixture.account.state()).toMatchObject({ connected: false, phase: 'reauthRequired' })
  expect(fixture.fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/plugin/data'))).toBe(false)
})

it.each(['user', 'tenant'])('invalidates grants when token refresh changes %s identity', async field => {
  const gate = deferred(), started = deferred()
  const fixture = await pluginFixture({ expired: true, fetchImpl: async url => {
    if (String(url).endsWith('/api/v1/dsh/token')) { started.resolve(); return gate.promise }
    return Response.json({ status_code: 200, data: [] })
  } })
  await started.promise
  const transport = await fixture.auth.grant(identity), state = await transport.state()
  const pending = transport.request('/api/plugin/data', { sessionVersion: state.sessionVersion })
  const denied = expect(pending).rejects.toMatchObject({ errorCode: 'session_changed' })
  const reply = tokenReply()
  reply[field] = { ...reply[field], id: 'other' }
  gate.resolve(Response.json(reply))
  await denied
  expect(fixture.account.state()).toMatchObject({ connected: false, phase: 'reauthRequired' })
  expect(JSON.parse(await readFile(fixture.file, 'utf8'))[field].id).not.toBe('other')
  expect(fixture.fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/plugin/data'))).toBe(false)
})

it.each(['revoke', 'invalidate', 'cancel'])('errors an in-flight body and cleans up on %s', async action => {
  let upstreamCancelled = false
  const account = { connected: true, connectionKey: 'one', user, tenant }
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'fixture' } }), fetchImpl: async () => new Response(new ReadableStream({ cancel() { upstreamCancelled = true } })) })
  const transport = await auth.grant(identity)
  const controller = new AbortController()
  const response = await transport.request('/api/stream', { sessionVersion: 'one', signal: controller.signal })
  const body = response.text()
  const denied = expect(body).rejects.toMatchObject({ errorCode: action === 'revoke' ? 'authorization_denied' : action === 'invalidate' ? 'session_changed' : 'request_aborted' })
  if (action === 'revoke') await auth.revoke(transport)
  else if (action === 'invalidate') auth.invalidate()
  else controller.abort()
  await denied
  expect(upstreamCancelled).toBe(true)
  auth.invalidate()
})

it.each(['base', 'user', 'tenant'])('rejects credentials from a different %s despite a stable connection key', async field => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const session = { base, user, tenant, tokens: { access_token: 'fixture' } }
  session[field] = field === 'base' ? 'https://other.example.test' : { id: 'other' }
  const fetchImpl = vi.fn()
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => session, fetchImpl })
  const transport = await auth.grant(identity)
  await expect(transport.request('/api/test', { sessionVersion: 'one' })).rejects.toMatchObject({ errorCode: 'session_changed' })
  expect(fetchImpl).not.toHaveBeenCalled()
  auth.invalidate()
})

it('preserves per-instance and global stream quotas and releases capacity after revocation', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'fixture' } }), fetchImpl: async () => new Response(new ReadableStream()) })
  const first = await auth.grant(identity)
  const second = await auth.grant({ ...identity, instanceId: 'two' })
  const third = await auth.grant({ ...identity, instanceId: 'three' })
  await expect(auth.grant(identity)).rejects.toMatchObject({ errorCode: 'invalid_request', status: 409 })
  const open = transport => Promise.all(Array.from({ length: 4 }, () => transport.request('/api/stream', { sessionVersion: 'one' })))
  const firstResponses = await open(first)
  await expect(first.request('/api/stream', { sessionVersion: 'one' })).rejects.toMatchObject({ errorCode: 'too_many_requests' })
  const secondResponses = await open(second)
  await expect(third.request('/api/stream', { sessionVersion: 'one' })).rejects.toMatchObject({ errorCode: 'too_many_requests' })
  await auth.revoke(first)
  const replacement = await third.request('/api/stream', { sessionVersion: 'one' })
  auth.invalidate()
  for (const response of [...firstResponses, ...secondResponses, replacement]) await response.text().catch(() => {})
})

it('caps grants and makes revoked slots available again', async () => {
  const account = { connected: true, connectionKey: 'one', base, user, tenant }
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: vi.fn() })
  const transports = []
  for (let i = 0; i < 256; i++) transports.push(await auth.grant({ ...identity, instanceId: 'instance-' + i }))
  await expect(auth.grant({ ...identity, instanceId: 'overflow' })).rejects.toMatchObject({ errorCode: 'too_many_requests' })
  await auth.revoke(transports[0])
  await expect(auth.grant({ ...identity, instanceId: 'replacement' })).resolves.toBeDefined()
  auth.invalidate()
})

it('refuses account changes during credential lookup and rejects unsafe targets and headers', async () => {
  const gate = deferred(), fetchImpl = vi.fn()
  let account = { connected: true, connectionKey: 'one', user, tenant }
  const auth = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: () => gate.promise, fetchImpl })
  const transport = await auth.grant(identity)
  for (const path of ['https://attacker.invalid', '//attacker.invalid', '/foo\\bar']) await expect(transport.request(path, { sessionVersion: 'one' })).rejects.toMatchObject({ errorCode: 'invalid_request' })
  await expect(transport.request('/api/test', { sessionVersion: 'one', headers: { authorization: 'forged' } })).rejects.toMatchObject({ errorCode: 'invalid_request' })
  const pending = transport.request('/api/test', { sessionVersion: 'one' })
  account = { ...account, connectionKey: 'two' }
  gate.resolve({ base, tokens: { access_token: 'other-account' } })
  await expect(pending).rejects.toMatchObject({ errorCode: 'session_changed' })
  expect(fetchImpl).not.toHaveBeenCalled()
  auth.invalidate()
})
