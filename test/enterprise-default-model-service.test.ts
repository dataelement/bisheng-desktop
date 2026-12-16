import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { EnterpriseService, type EnterpriseServiceOptions } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import {
  ENTERPRISE_VAULT_FILENAME,
  type SafeStorageCryptoAdapter,
  SecureEnterpriseCredentialVault
} from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

// Default model in the Desktop main process: capability, catalog state, PUT, failures and sign-out.
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const TENANT_DEFAULT = {
  personal: { mode: null, model_id: null, unavailable: false },
  tenant: { model_id: 7, visible: true },
  effective: { source: 'tenant', model_id: 7 }
}
const PERSONAL_DEFAULT = {
  personal: { mode: 'model', model_id: 12, unavailable: false },
  tenant: { model_id: 7, visible: true },
  effective: { source: 'personal', model_id: 12 }
}

const envelope = (data: unknown, statusCode = 200) => Response.json({ status_code: statusCode, status_message: statusCode === 200 ? 'SUCCESS' : 'failed', data })

function memorySafeStorage(): SafeStorageCryptoAdapter {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (plainText) => Buffer.from(plainText, 'utf8'),
    decryptString: (encrypted) => Buffer.from(encrypted as Buffer).toString('utf8')
  }
}

interface ServerShape {
  capability: boolean
  scenario?: 'tenant' | 'personal' | 'last' | 'unavailable' | 'tenant-hidden' | 'none'
  modelsState?: unknown
  put?: (body: unknown) => Response | Promise<Response>
  /** Hold a /dsh/models read (after it was sent) until the returned promise settles. */
  holdModels?: () => Promise<void>
  /** Replace a /dsh/models reply (for example a failure) after the hold. */
  modelsReply?: () => Response | undefined
  /** Called when the token exchange of a sign-in is sent. */
  onToken?: () => void
  /** Replace a token refresh reply. */
  refreshReply?: () => Response | undefined
  /** Replace a /dsh/config reply (for example a failure). */
  configReply?: () => Response | undefined
}

/** Save as the settings page does: bound to the login its snapshot showed. */
function save(service: EnterpriseService, request: unknown, binding: { connectionKey?: string, epoch?: number } = {}) {
  const snapshot = service.snapshot()
  return service.setDefaultModel({
    connectionKey: binding.connectionKey ?? snapshot.connectionKey,
    ...(binding.epoch ?? snapshot.defaultModelEpoch) === undefined ? {} : { epoch: binding.epoch ?? snapshot.defaultModelEpoch },
    request
  })
}

async function connectedService(shape: ServerShape, onStateChange?: EnterpriseServiceOptions['onStateChange']) {
  const platform = createMockEnterpriseServer({ port: 0, ...(shape.scenario ? { defaultModel: shape.scenario } : {}) })
  const origin = await platform.listen()
  cleanups.push(async () => platform.close())
  const puts: unknown[] = []
  const gets: string[] = []
  const requests: Array<{ url: string, authorization: string | null }> = []
  const fetchImpl: EnterpriseFetch = async (input, init) => {
    const url = new URL(String(input))
    requests.push({ url: url.href, authorization: new Headers(init?.headers).get('authorization') })
    // What the server held when the request was made, even if the reply is delayed.
    const modelsState = shape.modelsState
    if (url.pathname === '/api/v1/dsh/me/default-model' && !shape.scenario && (init?.method ?? 'GET') === 'GET') {
      gets.push(url.href)
      return envelope(modelsState)
    }
    if (url.pathname === '/api/v1/dsh/me/default-model' && !shape.scenario) {
      const body = JSON.parse(String(init?.body))
      puts.push({ method: init?.method, body, authorization: new Headers(init?.headers).get('authorization') })
      return shape.put ? shape.put(body) : envelope(TENANT_DEFAULT)
    }
    if (url.pathname === '/api/v1/dsh/token' && init?.method === 'POST') {
      if (JSON.parse(String(init.body)).grant_type === 'refresh_token') {
        const replaced = shape.refreshReply?.()
        if (replaced) return replaced
      } else {
        shape.onToken?.()
      }
    }
    if (url.pathname === '/api/v1/dsh/config') {
      const replaced = shape.configReply?.()
      if (replaced) return replaced
    }
    const response = await globalThis.fetch(input, init)
    if (url.pathname === '/api/v1/dsh/models' && shape.holdModels) await shape.holdModels()
    if (url.pathname === '/api/v1/dsh/models') {
      const replaced = shape.modelsReply?.()
      if (replaced) return replaced
    }
    if (!response.ok) return response
    if (url.pathname === '/api/v1/dsh/config' && shape.capability) {
      return Response.json({ ...await response.json() as object, default_model: { version: 1 } })
    }
    if (url.pathname === '/api/v1/dsh/models' && modelsState !== undefined) {
      return Response.json({ ...await response.json() as object, default_model: modelsState })
    }
    return response
  }
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-default-model-'))
  const service = new EnterpriseService({
    onStateChange,
    vault: new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage()),
    fetchImpl: createEnterpriseFetch(fetchImpl),
    allowInsecureLoopback: true
  })
  await service.restore()
  cleanups.push(async () => service.stop())
  const login = async (user: { email: string, password: string } = { email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!' }) => {
    const started = await service.startLogin(origin)
    const authId = new URL(started.authorizationUrl).searchParams.get('auth_id') ?? ''
    const html = await (await fetch(`${origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ auth_id: authId, email: user.email, password: user.password, decision: 'allow' })
    })).text()
    await fetch(new URL(JSON.parse(/location\.replace\((".*?")\)/u.exec(html)![1]!)))
    const deadline = Date.now() + 5_000
    while (!(service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable && service.snapshot().user?.username === user.email.split('@')[0])) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for sign-in.')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await login()
  /** A restart: a new service restores the stored login from the same vault. */
  const restart = async () => {
    await service.stop()
    const restarted = new EnterpriseService({
      vault: new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage()),
      fetchImpl: createEnterpriseFetch(fetchImpl),
      allowInsecureLoopback: true
    })
    await restarted.restore()
    cleanups.push(async () => restarted.stop())
    return restarted
  }
  return { service, puts, gets, requests, origin, login, restart }
}

it.each([false, true])('publishes a capability-only change from %s without a default model', async initial => {
  const shape: ServerShape = { capability: initial }
  const changed = vi.fn()
  const { service } = await connectedService(shape, changed)
  // The first models refresh clears the sign-in request ID, which can trigger its own notification.
  await service.refreshModels()
  const before = service.snapshot()
  expect(before.defaultModel).toBeUndefined()
  expect(Boolean(before.defaultModelSupported)).toBe(initial)
  changed.mockClear()

  shape.capability = !initial
  // A missing model field prompts a config check on a previously capable server.
  if (initial) await service.refreshModels()
  else await service.refreshAuditCapability()
  const after = service.snapshot()
  expect(after).toEqual({ ...before, defaultModelSupported: initial ? undefined : true, revision: before.revision + 1 })
  expect(changed).toHaveBeenCalledExactlyOnceWith(after)
  await service.refreshAuditCapability()
  expect(service.snapshot().revision).toBe(after.revision)
  expect(changed).toHaveBeenCalledTimes(1)
})

it('publishes the new epoch on same-account login and refuses saves from the previous login', async () => {
  const changed = vi.fn()
  const { service, login, puts } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT }, changed)
  const before = service.snapshot()
  changed.mockClear()
  await login()
  const after = service.snapshot()
  expect(after.connectionKey).toBe(before.connectionKey)
  expect(after.defaultModel).toEqual(TENANT_DEFAULT)
  expect(after.defaultModelEpoch).toBeGreaterThan(before.defaultModelEpoch!)
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ defaultModelEpoch: after.defaultModelEpoch }))
  await expect(save(service, { mode: 'last' }, { epoch: before.defaultModelEpoch })).rejects.toMatchObject({ status: 409 })
  expect(puts).toEqual([])
})

it('publishes the default model only when the server declares the capability', async () => {
  const current = await connectedService({ capability: true, modelsState: TENANT_DEFAULT })
  expect(current.service.snapshot().defaultModel).toEqual(TENANT_DEFAULT)
  expect(current.service.snapshot().defaultModelSupported).toBe(true)

  const legacy = await connectedService({ capability: false, modelsState: TENANT_DEFAULT })
  expect(legacy.service.snapshot()).not.toHaveProperty('defaultModel')
  expect(legacy.service.snapshot()).not.toHaveProperty('defaultModelSupported')
  await expect(save(legacy.service, { mode: 'last' })).rejects.toMatchObject({ status: 409 })
  expect(legacy.puts).toEqual([])

  const missing = await connectedService({ capability: true, modelsState: { personal: {} } })
  expect(missing.service.snapshot()).not.toHaveProperty('defaultModel')
})

it('saves through PUT with the account token and publishes the returned state', async () => {
  const { service, puts } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, put: () => envelope(PERSONAL_DEFAULT) })
  const before = service.snapshot().revision
  const next = await save(service, { mode: 'model', model_id: 12 })
  expect(puts).toEqual([{ method: 'PUT', body: { mode: 'model', model_id: 12 }, authorization: expect.stringMatching(/^Bearer /u) }])
  expect(next.defaultModel).toEqual(PERSONAL_DEFAULT)
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
  expect(service.snapshot().revision).toBeGreaterThan(before)
})

it('keeps the previous setting when saving fails or the request is invalid (T40, E9)', async () => {
  const { service, puts } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    // Business errors arrive in the platform envelope with HTTP 200.
    put: () => envelope(null, 26177)
  })
  await expect(save(service, { mode: 'model', model_id: 99 })).rejects.toMatchObject({ status: 400, code: '26177' })
  await expect(save(service, { mode: 'model' })).rejects.toMatchObject({ status: 400 })
  expect(puts).toHaveLength(1)
  expect(service.snapshot().defaultModel).toEqual(TENANT_DEFAULT)
})

it('refreshes the desktop token once when the envelope reports 401', async () => {
  let rejected = false
  const { service, puts } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    put: () => {
      if (rejected) return envelope(PERSONAL_DEFAULT)
      rejected = true
      return envelope({ code: 'invalid_access_token' }, 401)
    }
  })
  expect((await save(service, { mode: 'model', model_id: 12 })).defaultModel).toEqual(PERSONAL_DEFAULT)
  expect(puts).toHaveLength(2)
})

it('drops the state on sign-out', async () => {
  const { service } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT })
  const state = await service.logout()
  expect(state).not.toHaveProperty('defaultModel')
})

it('exposes the save through the authenticated broker route', async () => {
  const setDefaultModel = vi.fn(async (body: unknown) => ({ connected: true, received: body }))
  const broker = await startEnterpriseCredentialBroker({ setDefaultModel } as never)
  cleanups.push(() => broker.stop())
  const post = (authorization: string) => fetch(new URL('/v1/default-model', broker.url), {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ connectionKey: 'k', request: { mode: null } })
  })
  expect((await post('Bearer wrong')).status).toBe(401)
  const response = await post(`Bearer ${broker.capability}`)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ connected: true, received: { connectionKey: 'k', request: { mode: null } } })
  // A business failure keeps its code across the broker (P3-13).
  setDefaultModel.mockRejectedValueOnce(Object.assign(new Error('Default model could not be saved.'), { status: 400, code: '26177' }))
  const failed = await post(`Bearer ${broker.capability}`)
  expect(failed.status).toBe(400)
  expect(await failed.json()).toMatchObject({ errorCode: '26177' })
})

it('runs against the mock server scenarios end to end', async () => {
  const { service } = await connectedService({ capability: false, scenario: 'tenant' })
  const snapshot = service.snapshot()
  expect(snapshot.models.slice(0, 3).map(model => model.id)).toEqual(['bisheng:7', 'bisheng:12', 'bisheng:3'])
  expect(snapshot.defaultModel).toEqual({
    personal: { mode: null, model_id: null, unavailable: false },
    tenant: { model_id: 7, visible: true, display_name: 'Hunyuan Turbo · Mock' },
    effective: { source: 'tenant', model_id: 7 }
  })
  expect((await save(service, { mode: 'model', model_id: 12 })).defaultModel?.effective).toEqual({ source: 'personal', model_id: 12 })
  await expect(save(service, { mode: 'model', model_id: 99 })).rejects.toMatchObject({ status: 400, code: '26177' })
  // Choosing the company default is stored as "follow the company".
  expect((await save(service, { mode: 'model', model_id: 7 })).defaultModel?.personal.mode).toBeNull()

  const unavailable = await connectedService({ capability: false, scenario: 'unavailable' })
  expect(unavailable.service.snapshot().defaultModel?.personal).toEqual({ mode: 'model', model_id: 99, unavailable: true, display_name: 'Kimi K1.5（已下架）' })
  expect(unavailable.service.snapshot().defaultModel?.effective).toEqual({ source: 'tenant', model_id: 7 })

  const legacy = await connectedService({ capability: false })
  expect(legacy.service.snapshot()).not.toHaveProperty('defaultModel')
  expect(legacy.service.snapshot().models.some(model => model.id === 'bisheng:7')).toBe(false)
})

it('binds a save to the login it was chosen under (P1-6)', async () => {
  const { service, puts } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, put: () => envelope(PERSONAL_DEFAULT) })
  await expect(save(service, { mode: 'last' }, { connectionKey: 'another-account' })).rejects.toMatchObject({ status: 409 })
  await expect(save(service, { mode: 'last' }, { epoch: -1 })).rejects.toMatchObject({ status: 409 })
  expect(puts).toEqual([])
})

it('drops a reply that arrives after sign-out and cancels the request (P1-6)', async () => {
  let reply: (() => void) | undefined
  const { service } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    put: () => new Promise<Response>(resolve => { reply = () => resolve(envelope(PERSONAL_DEFAULT)) })
  })
  const pending = save(service, { mode: 'model', model_id: 12 })
  const outcome = expect(pending).rejects.toMatchObject({ status: 409 })
  while (!reply) await new Promise(resolve => setTimeout(resolve, 5))
  await service.logout()
  reply()
  await outcome
  expect(service.snapshot()).not.toHaveProperty('defaultModel')
})

it('keeps a saved default when an older catalog read returns later (P2-7)', async () => {
  let hold = false
  let release: (() => void) | undefined
  const { service } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    put: () => envelope(PERSONAL_DEFAULT),
    holdModels: () => hold ? new Promise<void>(resolve => { release = resolve }) : Promise.resolve()
  })
  hold = true
  const reading = service.refreshModels()
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  hold = false
  await save(service, { mode: 'model', model_id: 12 })
  release()
  await reading
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
})

it('refreshes once on repeated envelope 401 and never on 403', async () => {
  const unauthorized = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, put: () => envelope({ code: 'invalid_access_token' }, 401) })
  await expect(save(unauthorized.service, { mode: 'last' })).rejects.toMatchObject({ status: 401 })
  expect(unauthorized.puts).toHaveLength(2)
  const forbidden = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, put: () => envelope({ code: 'forbidden' }, 403) })
  await expect(save(forbidden.service, { mode: 'last' })).rejects.toMatchObject({ status: 403 })
  expect(forbidden.puts).toHaveLength(1)
})

it('drops the shown default as soon as a re-login starts (P2-6)', async () => {
  const { service, puts } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, put: () => envelope(PERSONAL_DEFAULT) })
  const before = service.snapshot()
  expect(before.defaultModel).toEqual(TENANT_DEFAULT)
  await service.startLogin(before.base ?? '')
  expect(service.snapshot()).not.toHaveProperty('defaultModel')
  // A save bound to the previous login is refused.
  await expect(service.setDefaultModel({ connectionKey: before.connectionKey, epoch: before.defaultModelEpoch, request: { mode: 'last' } })).rejects.toMatchObject({ status: 409 })
  expect(puts).toEqual([])
})

it('never reads the catalog with old credentials against a new platform during re-authorization (P0)', async () => {
  const other = createMockEnterpriseServer({ port: 0 })
  const otherOrigin = await other.listen()
  cleanups.push(async () => other.close())
  const { service, requests } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT })
  const token = requests.find(item => item.url.includes('/api/v1/dsh/models'))?.authorization
  await service.startLogin(otherOrigin)
  requests.length = 0
  await service.refreshModels()
  expect(requests.filter(item => item.url.startsWith(otherOrigin) && item.authorization === token)).toEqual([])
  expect(requests.filter(item => item.url.includes('/api/v1/dsh/models'))).toEqual([])
})

it('drops a catalog read that returns after the next sign-in (P1-3)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let holdNext = false
  shape.holdModels = () => {
    if (!holdNext) return Promise.resolve()
    holdNext = false
    return new Promise<void>(resolve => { release = resolve })
  }
  const { service, login } = await connectedService(shape)
  holdNext = true
  const stale = service.refreshModels()
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  await service.logout()
  shape.modelsState = PERSONAL_DEFAULT
  await login()
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
  release()
  await stale
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
})


const ADMIN = { email: 'admin@demo.bisheng.local', password: 'Admin123!' }

it.each([
  ['503', () => Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 })],
  ['session_revoked', () => Response.json({ error: { code: 'session_revoked', message: 'revoked' } }, { status: 401 })]
])('ignores a failed (%s) catalog read started with the previous account during re-authorization (P1-2)', async (_name, failure) => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let held = false
  let fail = false
  const { service, login } = await connectedService(shape)
  // While the sign-in exchanges its ticket, a catalog read still goes out with alice's credentials.
  let stale: Promise<unknown> | undefined
  shape.onToken = () => {
    shape.onToken = undefined
    held = true
    stale = service.refreshModels()
  }
  shape.holdModels = () => {
    if (!held) return Promise.resolve()
    held = false
    return new Promise<void>(resolve => { release = () => { fail = true; resolve() } })
  }
  shape.modelsReply = () => {
    if (!fail) return undefined
    fail = false
    return failure()
  }
  await login(ADMIN)
  expect(service.snapshot().user?.username).toBe('admin')
  expect(release).toBeDefined()
  release!()
  await stale
  const snapshot = service.snapshot()
  expect(snapshot.user?.username).toBe('admin')
  expect(snapshot.phase).toBe('connected')
  expect(snapshot.modelsAvailable).toBe(true)
})

it('applies concurrent saves in the order they were chosen (P2-4)', async () => {
  let first: (() => void) | undefined
  const order: unknown[] = []
  const { service } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    put: body => {
      order.push(body)
      const reply = envelope({ ...PERSONAL_DEFAULT, personal: { mode: 'model', model_id: (body as { model_id: number }).model_id, unavailable: false }, effective: { source: 'personal', model_id: (body as { model_id: number }).model_id } })
      if (order.length === 1) return new Promise<Response>(resolve => { first = () => resolve(reply) })
      return reply
    }
  })
  const three = save(service, { mode: 'model', model_id: 3 })
  const twelve = save(service, { mode: 'model', model_id: 12 })
  while (!first) await new Promise(resolve => setTimeout(resolve, 5))
  first()
  await Promise.all([three, twelve])
  expect(order).toEqual([{ mode: 'model', model_id: 3 }, { mode: 'model', model_id: 12 }])
  expect(service.snapshot().defaultModel?.effective).toEqual({ source: 'personal', model_id: 12 })
})

it('keeps the last valid default when a catalog reply only lacks the field (P2-2)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  const { service } = await connectedService(shape)
  shape.modelsState = undefined
  await service.refreshModels()
  expect(service.snapshot().defaultModel).toEqual(TENANT_DEFAULT)
})

it('does not run a previous account\'s queued token refresh for the next account (P2-1)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let stale: Promise<unknown> | undefined
  let rejectOnce = false
  const { service, login } = await connectedService(shape)
  // alice's catalog read fails with an expired token while bob's sign-in is exchanging its ticket:
  // the token refresh it asks for is queued behind the sign-in.
  shape.onToken = () => {
    shape.onToken = undefined
    rejectOnce = true
    stale = service.refreshModels()
  }
  shape.modelsReply = () => {
    if (!rejectOnce) return undefined
    rejectOnce = false
    return Response.json({ error: { code: 'invalid_access_token', message: 'expired' } }, { status: 401 })
  }
  // A refresh that ran for bob would fail and degrade him.
  shape.refreshReply = () => Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 })
  await login(ADMIN)
  await stale
  const snapshot = service.snapshot()
  expect(snapshot.user?.username).toBe('admin')
  expect(snapshot.phase).toBe('connected')
  expect(snapshot.modelsAvailable).toBe(true)
})

it('publishes only the newest of two overlapping catalog reads of one login (P2-4)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let holdNext = false
  shape.holdModels = () => {
    if (!holdNext) return Promise.resolve()
    holdNext = false
    return new Promise<void>(resolve => { release = resolve })
  }
  const { service } = await connectedService(shape)
  holdNext = true
  const older = service.refreshModels()
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  // A token refresh re-reads the full catalog meanwhile, after the setting changed.
  shape.modelsState = PERSONAL_DEFAULT
  await service.refresh()
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
  release()
  await older
  expect(service.snapshot().defaultModel).toEqual(PERSONAL_DEFAULT)
})

it('sends the setting version it showed and reports a conflict from elsewhere (P2-5)', async () => {
  const versioned = { ...TENANT_DEFAULT, personal: { ...TENANT_DEFAULT.personal, version: 3 } }
  let conflict = false
  const { service, puts } = await connectedService({
    capability: true,
    modelsState: versioned,
    put: () => conflict ? envelope(null, 26130) : envelope({ ...PERSONAL_DEFAULT, personal: { ...PERSONAL_DEFAULT.personal, version: 4 } })
  })
  expect(service.snapshot().defaultModel?.personal.version).toBe(3)
  await service.setDefaultModel({ connectionKey: service.snapshot().connectionKey, epoch: service.snapshot().defaultModelEpoch, request: { mode: 'model', model_id: 12, version: 3 } })
  expect((puts[0] as { body: unknown }).body).toEqual({ mode: 'model', model_id: 12, version: 3 })
  conflict = true
  await expect(service.setDefaultModel({ connectionKey: service.snapshot().connectionKey, epoch: service.snapshot().defaultModelEpoch, request: { mode: 'last', version: 3 } }))
    .rejects.toMatchObject({ status: 400, code: '26130' })
})

it('still finishes a refresh whose catalog read was overtaken by a newer one (P2-2)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let holdNext = false
  shape.holdModels = () => {
    if (!holdNext) return Promise.resolve()
    holdNext = false
    return new Promise<void>(resolve => { release = resolve })
  }
  const { service, requests } = await connectedService(shape)
  holdNext = true
  const refreshing = service.refresh()
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  expect(service.snapshot().phase).toBe('refreshing')
  // A newer catalog read answers first.
  shape.modelsState = PERSONAL_DEFAULT
  await service.refreshModels()
  requests.length = 0
  release()
  await refreshing
  const snapshot = service.snapshot()
  expect(snapshot.phase).toBe('connected')
  expect(snapshot.defaultModel).toEqual(PERSONAL_DEFAULT)
  // The usage of the refreshed login is still read.
  expect(requests.some(item => item.url.includes('/api/v1/dsh/usage'))).toBe(true)
})

it('reads the setting again after a conflict, past a catalog read already in flight (P2-1)', async () => {
  const versioned = { ...TENANT_DEFAULT, personal: { ...TENANT_DEFAULT.personal, version: 3 } }
  const elsewhere = { ...PERSONAL_DEFAULT, personal: { ...PERSONAL_DEFAULT.personal, version: 4 } }
  const shape: ServerShape = { capability: true, modelsState: versioned, put: () => envelope(null, 26130) }
  let release: (() => void) | undefined
  let holdNext = false
  shape.holdModels = () => {
    if (!holdNext) return Promise.resolve()
    holdNext = false
    return new Promise<void>(resolve => { release = resolve })
  }
  const { service, gets } = await connectedService(shape)
  // A catalog read with the older setting is out when another device changes it.
  holdNext = true
  const older = service.refreshModels()
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  shape.modelsState = elsewhere
  await expect(save(service, { mode: 'last', version: 3 })).rejects.toMatchObject({ code: '26130' })
  expect(gets).toHaveLength(1)
  expect(service.snapshot().defaultModel).toEqual(elsewhere)
  // What the page asks for next (models.refresh joins the read in flight) shows the new setting.
  const refreshed = service.refreshModels()
  release()
  await older
  expect((await refreshed).defaultModel).toEqual(elsewhere)
})

it('keeps the capability its sign-in read when a later config read fails (round 7 P1-1)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  const { service, login } = await connectedService(shape)
  await service.logout()
  // Bob's sign-in reads the config; every config read after the ticket exchange fails.
  let failing = false
  shape.onToken = () => { failing = true }
  shape.configReply = () => failing ? Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 }) : undefined
  shape.modelsState = PERSONAL_DEFAULT
  await login(ADMIN)
  expect(service.snapshot()).toMatchObject({ defaultModelSupported: true, defaultModel: PERSONAL_DEFAULT })
  await service.refreshModels(true)
  expect(service.snapshot()).toMatchObject({ defaultModelSupported: true, defaultModel: PERSONAL_DEFAULT })
  // A config that answers and no longer declares it does withdraw it.
  shape.capability = false
  failing = false
  await service.refresh()
  expect(service.snapshot()).not.toHaveProperty('defaultModelSupported')
})

it('never steps back to an older setting version from a late reply (round 7 P2-1)', async () => {
  const at = (version: number, modelId: number) => ({
    ...PERSONAL_DEFAULT, personal: { mode: 'model', model_id: modelId, unavailable: false, version }, effective: { source: 'personal', model_id: modelId }
  })
  let reply: (() => void) | undefined
  const shape: ServerShape = { capability: true, modelsState: at(2, 3) }
  shape.put = () => new Promise<Response>(resolve => { reply = () => resolve(envelope(at(3, 12))) })
  const { service } = await connectedService(shape)
  const saving = save(service, { mode: 'model', model_id: 12, version: 2 })
  while (!reply) await new Promise(resolve => setTimeout(resolve, 5))
  // Another device saves again (version 4); a focus refresh reads it before the reply arrives.
  shape.modelsState = at(4, 3)
  await service.refreshModels()
  expect(service.snapshot().defaultModel).toEqual(at(4, 3))
  reply()
  await saving
  expect(service.snapshot().defaultModel).toEqual(at(4, 3))
})

const versioned = (version: number, modelId: number, tenantId = 7) => ({
  personal: { mode: 'model', model_id: modelId, unavailable: false, version },
  tenant: { model_id: tenantId, visible: true },
  effective: { source: 'personal', model_id: modelId }
})
const following = (version: number, tenantId: number) => ({
  personal: { mode: null, model_id: null, unavailable: false, version },
  tenant: { model_id: tenantId, visible: true },
  effective: { source: 'tenant', model_id: tenantId }
})

/** A save whose reply and a catalog read whose reply are both held, released in the order given. */
async function raceSaveAndRead(first: 'save' | 'read', saved: unknown, read: unknown, initial: unknown) {
  let releaseSave: (() => void) | undefined
  let releaseRead: (() => void) | undefined
  let holdNext = false
  const shape: ServerShape = { capability: true, modelsState: initial }
  shape.put = () => new Promise<Response>(resolve => { releaseSave = () => resolve(envelope(saved)) })
  shape.holdModels = () => {
    if (!holdNext) return Promise.resolve()
    holdNext = false
    return new Promise<void>(resolve => { releaseRead = resolve })
  }
  const { service } = await connectedService(shape)
  const saving = save(service, { mode: 'model', model_id: 12, version: 2 })
  while (!releaseSave) await new Promise(resolve => setTimeout(resolve, 5))
  shape.modelsState = read
  holdNext = true
  const reading = service.refreshModels()
  while (!releaseRead) await new Promise(resolve => setTimeout(resolve, 5))
  if (first === 'save') { releaseSave(); await saving; releaseRead(); await reading } else { releaseRead(); await reading; releaseSave(); await saving }
  return service.snapshot().defaultModel
}

it('takes the newer setting whichever reply comes first (round 8 P2-1)', async () => {
  // The save committed version 3; another device then saved version 4, which the read carries.
  expect(await raceSaveAndRead('save', versioned(3, 12), versioned(4, 3), versioned(2, 3))).toEqual(versioned(4, 3))
  expect(await raceSaveAndRead('read', versioned(3, 12), versioned(4, 3), versioned(2, 3))).toEqual(versioned(4, 3))
})

it('keeps the company default a later read brought over a save reply of the same version (round 8 P2-2)', async () => {
  // Saved "follow the company" (version 3, company default 7); the admin then switched it to 3.
  expect(await raceSaveAndRead('read', following(3, 7), following(3, 3), versioned(2, 12))).toEqual(following(3, 3))
  expect(await raceSaveAndRead('save', following(3, 7), following(3, 3), versioned(2, 12))).toEqual(following(3, 3))
})

it('learns the capability on a later catalog read when the start-up config read failed (round 8 P2-3)', async () => {
  const shape: ServerShape = { capability: true, modelsState: PERSONAL_DEFAULT }
  const { restart } = await connectedService(shape)
  let failing = true
  shape.configReply = () => failing ? Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 }) : undefined
  const service = await restart()
  await service.refresh().catch(() => undefined)
  expect(service.snapshot()).not.toHaveProperty('defaultModel')
  failing = false
  await service.refreshModels(true)
  expect(service.snapshot()).toMatchObject({ defaultModelSupported: true, defaultModel: PERSONAL_DEFAULT })
  // Withdrawn later: one catalog read without the field confirms it and drops the default.
  shape.capability = false
  shape.modelsState = undefined
  await service.refreshModels(true)
  expect(service.snapshot()).not.toHaveProperty('defaultModel')
  expect(service.snapshot()).not.toHaveProperty('defaultModelSupported')
})
