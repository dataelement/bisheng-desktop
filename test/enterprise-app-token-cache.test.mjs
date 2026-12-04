import { afterEach, expect, it, vi } from 'vitest'
import { createEnterpriseAppTokenCache, resolveEnterpriseAppAccess } from '../packages/dsh-desktop-enterprise/enterprise-apps-host.js'
import { EnterpriseAuthError } from '../packages/dsh-desktop-enterprise/enterprise-auth-client.js'

const base = 'https://enterprise.example.test/company'
const plugin = { pluginId: '1'.repeat(32), instanceId: 'instance-one' }
const context = { base, userId: 'user-one', tenantId: 'tenant-one', sessionVersion: 'session-one' }
const appBaseUrl = 'https://app.example.test/service'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function reply(token = 'synthetic.app.token', expiresIn = 300, scope = 'openid profile') {
  return Response.json({
    issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer',
    access_token: token, expires_in: expiresIn, scope
  })
}

function fixture(overrides = {}) {
  let count = 0
  return {
    base, plugin, context, appBaseUrl, appId: 'project-hub', path: '/v1/me',
    accessToken: 'synthetic-host-token', assertCurrent: vi.fn(),
    tokenCache: createEnterpriseAppTokenCache(),
    fetchImpl: vi.fn(async (_url, init) => reply('synthetic.app.' + ++count, 300, new URLSearchParams(init.body).get('scope'))),
    ...overrides
  }
}

function gatedFixture() {
  const gate = deferred()
  const started = deferred()
  let exchangeSignal
  const options = fixture({ fetchImpl: vi.fn(async (_url, init) => {
    exchangeSignal = init.signal
    started.resolve()
    return gate.promise
  }) })
  return { options, gate, started, signal: () => exchangeSignal }
}

afterEach(() => { vi.restoreAllMocks() })

it('reuses one exchanged credential across paths without dispatching application requests', async () => {
  const options = fixture()
  const first = await resolveEnterpriseAppAccess(options)
  const second = await resolveEnterpriseAppAccess({ ...options, path: '/v2/list?offset=2' })
  expect(first.accessToken).toBe(second.accessToken)
  expect(first.endpoint).toBe(appBaseUrl + '/v1/me')
  expect(second.endpoint).toBe(appBaseUrl + '/v2/list?offset=2')
  expect(first.invalidate).toEqual(expect.any(Function))
  expect(options.fetchImpl).toHaveBeenCalledOnce()
  expect(options.fetchImpl.mock.calls[0][0]).toBe(base + '/api/v1/oauth2/token')
})

it.each([60, 120, 300])('uses server TTL %i seconds with a 30 second refresh margin', async expiresIn => {
  let now = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  let sequence = 0
  const options = fixture({ fetchImpl: vi.fn(async () => reply('synthetic.app.' + ++sequence, expiresIn)) })
  const first = await resolveEnterpriseAppAccess(options)
  now += expiresIn * 1000 - 30_001
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe(first.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledOnce()
  now++
  expect((await resolveEnterpriseAppAccess(options)).accessToken).not.toBe(first.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it('starts TTL at exchange dispatch instead of response completion', async () => {
  let now = 1_800_000_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const options = fixture({ fetchImpl: vi.fn(async () => { now += 20_000; return reply('synthetic.app.token', 60) }) })
  await resolveEnterpriseAppAccess(options)
  now += 10_000
  await resolveEnterpriseAppAccess(options)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it.each([1, 30])('does not retain a valid token whose TTL %i is inside the margin', async expiresIn => {
  const options = fixture({ fetchImpl: vi.fn(async () => reply('synthetic.app.token', expiresIn)) })
  await resolveEnterpriseAppAccess(options)
  await resolveEnterpriseAppAccess(options)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it.each([
  ['enterprise base', { base: 'https://other-enterprise.example.test/company', context: { ...context, base: 'https://other-enterprise.example.test/company' } }],
  ['user', { context: { ...context, userId: 'user-two' } }],
  ['tenant', { context: { ...context, tenantId: 'tenant-two' } }],
  ['session generation', { context: { ...context, sessionVersion: 'session-two' } }],
  ['plugin', { plugin: { ...plugin, pluginId: '2'.repeat(32) } }],
  ['plugin instance', { plugin: { ...plugin, instanceId: 'instance-two' } }],
  ['application', { appId: 'other-app' }],
  ['application origin', { appBaseUrl: 'https://other-app.example.test/service' }],
  ['application path prefix', { appBaseUrl: appBaseUrl + '/another' }],
  ['scopes', { appScopes: ['openid', 'profile', 'email'] }]
])('isolates credentials by %s', async (_dimension, patch) => {
  const options = fixture()
  const first = await resolveEnterpriseAppAccess(options)
  const changed = await resolveEnterpriseAppAccess({ ...options, ...patch })
  expect(changed.accessToken).not.toBe(first.accessToken)
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe(first.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it('shares scope permutations, default scopes, and a canonical trailing slash', async () => {
  const options = fixture()
  const first = await resolveEnterpriseAppAccess(options)
  const reordered = await resolveEnterpriseAppAccess({ ...options, appBaseUrl: appBaseUrl + '/', appScopes: ['profile', 'openid'] })
  expect(reordered.accessToken).toBe(first.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledOnce()
})

it('keeps the same session cache across platform credential rotation', async () => {
  const options = fixture()
  const first = await resolveEnterpriseAppAccess(options)
  expect((await resolveEnterpriseAppAccess({ ...options, accessToken: 'rotated-host-token' })).accessToken).toBe(first.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledOnce()
})

it('merges concurrent exchange work while resolving each caller path', async () => {
  const { options, gate, started } = gatedFixture()
  const first = resolveEnterpriseAppAccess(options)
  const second = resolveEnterpriseAppAccess({ ...options, path: '/v2/list' })
  await started.promise
  expect(options.fetchImpl).toHaveBeenCalledOnce()
  gate.resolve(reply())
  const results = await Promise.all([first, second])
  expect(results.map(result => result.endpoint)).toEqual([appBaseUrl + '/v1/me', appBaseUrl + '/v2/list'])
  expect(results[0].accessToken).toBe(results[1].accessToken)
})

it('lets the first caller cancel without aborting the other waiter or shared exchange', async () => {
  const { options, gate, started, signal } = gatedFixture()
  const caller = new AbortController()
  const first = resolveEnterpriseAppAccess({ ...options, signal: caller.signal })
  const rejected = expect(first).rejects.toMatchObject({ errorCode: 'request_aborted' })
  const second = resolveEnterpriseAppAccess(options)
  await started.promise
  caller.abort()
  await rejected
  expect(signal().aborted).toBe(false)
  gate.resolve(reply())
  const result = await second
  expect(result.accessToken).toBe('synthetic.app.token')
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe(result.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledOnce()
})

it('aborts an exchange when every waiter cancels and permits a fresh exchange', async () => {
  const { options, gate, started, signal } = gatedFixture()
  const firstController = new AbortController()
  const secondController = new AbortController()
  const first = resolveEnterpriseAppAccess({ ...options, signal: firstController.signal })
  const second = resolveEnterpriseAppAccess({ ...options, signal: secondController.signal })
  const results = Promise.allSettled([first, second])
  await started.promise
  firstController.abort()
  secondController.abort()
  expect((await results).every(result => result.status === 'rejected')).toBe(true)
  expect(signal().aborted).toBe(true)
  gate.resolve(reply('late.abandoned.token'))
  options.fetchImpl.mockImplementation(async () => reply('fresh.app.token'))
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe('fresh.app.token')
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it('clear drops cached credentials for every plugin', async () => {
  const options = fixture()
  const other = { ...options, plugin: { ...plugin, instanceId: 'other-instance' } }
  await resolveEnterpriseAppAccess(options)
  await resolveEnterpriseAppAccess(other)
  options.tokenCache.clear()
  await resolveEnterpriseAppAccess(options)
  await resolveEnterpriseAppAccess(other)
  expect(options.fetchImpl).toHaveBeenCalledTimes(4)
})

it('clearPlugin drops only the matching plugin and instance', async () => {
  const options = fixture()
  const otherInstance = { ...options, plugin: { ...plugin, instanceId: 'other-instance' } }
  const otherPlugin = { ...options, plugin: { ...plugin, pluginId: '2'.repeat(32) } }
  const first = await resolveEnterpriseAppAccess(options)
  const second = await resolveEnterpriseAppAccess(otherInstance)
  const third = await resolveEnterpriseAppAccess(otherPlugin)
  options.tokenCache.clearPlugin(plugin)
  expect((await resolveEnterpriseAppAccess(options)).accessToken).not.toBe(first.accessToken)
  expect((await resolveEnterpriseAppAccess(otherInstance)).accessToken).toBe(second.accessToken)
  expect((await resolveEnterpriseAppAccess(otherPlugin)).accessToken).toBe(third.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(4)
})

it.each(['clear', 'clearPlugin'])('%s aborts pending work and prevents late credentials from refilling the cache', async operation => {
  const { options, gate, started, signal } = gatedFixture()
  const pending = resolveEnterpriseAppAccess(options)
  const rejected = expect(pending).rejects.toMatchObject({ errorCode: 'request_aborted' })
  await started.promise
  if (operation === 'clear') options.tokenCache.clear()
  else options.tokenCache.clearPlugin(plugin)
  expect(signal().aborted).toBe(true)
  await rejected
  options.fetchImpl.mockImplementation(async () => reply('new.generation.token'))
  const fresh = await resolveEnterpriseAppAccess(options)
  gate.resolve(reply('late.old.generation.token'))
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe(fresh.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it.each(['http', 'malformed', 'network'])('does not cache a failed %s exchange', async failure => {
  const options = fixture()
  options.fetchImpl.mockImplementationOnce(async () => {
    if (failure === 'http') return Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
    if (failure === 'malformed') return Response.json({ access_token: 'unvalidated.token' })
    throw new Error('synthetic network failure')
  })
  await expect(resolveEnterpriseAppAccess(options)).rejects.toMatchObject({ errorCode: 'request_failed' })
  await resolveEnterpriseAppAccess(options)
  await resolveEnterpriseAppAccess(options)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})

it('an old invalidate callback cannot evict a replacement credential', async () => {
  const options = fixture()
  const first = await resolveEnterpriseAppAccess(options)
  first.invalidate()
  const replacement = await resolveEnterpriseAppAccess(options)
  first.invalidate()
  expect((await resolveEnterpriseAppAccess(options)).accessToken).toBe(replacement.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
  replacement.invalidate()
  expect((await resolveEnterpriseAppAccess(options)).accessToken).not.toBe(replacement.accessToken)
  expect(options.fetchImpl).toHaveBeenCalledTimes(3)
})

it('still validates caller authorization and request paths on cache hits', async () => {
  const options = fixture()
  await resolveEnterpriseAppAccess(options)
  await expect(resolveEnterpriseAppAccess({ ...options, path: '/../admin' })).rejects.toMatchObject({ errorCode: 'invalid_request' })
  await expect(resolveEnterpriseAppAccess({ ...options, assertCurrent: () => {
    throw new EnterpriseAuthError('session_changed', 'Synthetic session revoked.', 409)
  } })).rejects.toMatchObject({ errorCode: 'session_changed' })
  expect(options.fetchImpl).toHaveBeenCalledOnce()
})

it('isolates an old credential pending 401 from a new credential exchange and retains the new app token', async () => {
  const gate = deferred()
  const started = deferred()
  const credentials = []
  const options = fixture({ accessToken: 'old-host', fetchImpl: vi.fn(async (_url, init) => {
    const credential = new URLSearchParams(init.body).get('subject_token')
    credentials.push(credential)
    if (credential === 'old-host') {
      started.resolve()
      await gate.promise
      return new Response(null, { status: 401 })
    }
    return reply('new.credential.app.token')
  }) })
  const old = resolveEnterpriseAppAccess(options)
  const oldRejected = expect(old).rejects.toMatchObject({ errorCode: 'authorization_denied', status: 401 })
  await started.promise
  const fresh = resolveEnterpriseAppAccess({ ...options, accessToken: 'new-host' })
  const freshResult = fresh.then(value => ({ value }), error => ({ error }))
  try {
    await new Promise(setImmediate)
    expect(credentials).toEqual(['old-host', 'new-host'])
    expect(await freshResult).toMatchObject({ value: { accessToken: 'new.credential.app.token' } })
  } finally {
    gate.resolve()
    await Promise.allSettled([oldRejected, fresh])
  }
  await oldRejected
  expect((await resolveEnterpriseAppAccess({ ...options, accessToken: 'later-host-refresh' })).accessToken).toBe('new.credential.app.token')
  expect(options.fetchImpl).toHaveBeenCalledTimes(2)
})
