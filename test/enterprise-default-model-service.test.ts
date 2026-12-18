import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { EnterpriseService, MODEL_CATALOG_TIMEOUT_MS, type EnterpriseServiceOptions } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import {
  ENTERPRISE_VAULT_FILENAME,
  type SafeStorageCryptoAdapter,
  SecureEnterpriseCredentialVault
} from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'
import { createEnterpriseDefaultModel } from '../packages/dsh-desktop-enterprise/default-model.js'

// Default model in the Desktop main process: capability, catalog state, PUT, failures and sign-out.
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function following(version: number, tenantId: number) {
  return {
    personal: { mode: null, model_id: null, unavailable: false, version },
    tenant: { model_id: tenantId, visible: true },
    effective: { source: 'tenant', model_id: tenantId }
  }
}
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
  now?: () => number
  scenario?: 'tenant' | 'personal' | 'last' | 'unavailable' | 'tenant-hidden' | 'none'
  modelsState?: unknown
  put?: (body: unknown) => Response | Promise<Response>
  /** Hold a /dsh/models read (after it was sent) until the returned promise settles. */
  holdModels?: () => Promise<void>
  /** Replace a /dsh/models reply (for example a failure) after the hold. */
  modelsReply?: () => Response | undefined
  /** Never answer /dsh/models until the request signal aborts. */
  hangModels?: boolean
  /** Override the catalog request deadline. */
  modelCatalogTimeoutMs?: number
  /** Called when the token exchange of a sign-in is sent. */
  onToken?: () => void | Promise<void>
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
        await shape.onToken?.()
      }
    }
    if (url.pathname === '/api/v1/dsh/config') {
      const replaced = shape.configReply?.()
      if (replaced) return replaced
    }
    if (url.pathname === '/api/v1/dsh/models' && shape.hangModels) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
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
    now: shape.now,
    modelCatalogTimeoutMs: shape.modelCatalogTimeoutMs,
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
    // The login waits for its one-shot callback server to close. Release the HTTP connection too.
    const callback = /location\.replace\((".*?")\)/u.exec(html)?.[1]
    if (!callback) throw new Error('Missing sign-in callback')
    const response = await fetch(new URL(JSON.parse(callback)), { headers: { connection: 'close' } })
    expect(response.status).toBe(200)
    await response.text()
    const deadline = Date.now() + 5_000
    while (!(service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable && service.snapshot().user?.username === user.email.split('@')[0])) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for sign-in.')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await login()
  /** A restart: a new service restores the stored login from the same vault. */
  const restart = async (now?: () => number) => {
    await service.stop()
    const restarted = new EnterpriseService({
      now,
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
  let now = Date.now()
  const shape: ServerShape = { capability: initial, now: () => now }
  const changed = vi.fn()
  const { service } = await connectedService(shape, changed)
  // The first models refresh clears the sign-in request ID, which can trigger its own notification.
  await service.refreshModels()
  const before = service.snapshot()
  expect(before.defaultModel).toBeUndefined()
  expect(Boolean(before.defaultModelSupported)).toBe(initial)
  changed.mockClear()

  shape.capability = !initial
  // A persistent mismatch must still discover withdrawal after the cooldown.
  now += 2 * 60_000
  if (initial) await service.refreshModels()
  else await service.refreshAuditCapability()
  const after = service.snapshot()
  expect(after).toEqual({ ...before, defaultModelSupported: initial ? undefined : true, revision: before.revision + 1 })
  expect(changed).toHaveBeenCalledExactlyOnceWith(after)
  await service.refreshAuditCapability()
  expect(service.snapshot().revision).toBe(after.revision)
  expect(changed).toHaveBeenCalledTimes(1)
})

it.each([true, false])('bounds repeated config probes when catalog presence disagrees with support (%s)', async capability => {
  const shape: ServerShape = { capability, modelsState: capability ? undefined : TENANT_DEFAULT }
  const { service, requests } = await connectedService(shape)
  const configs = () => requests.filter(request => request.url.endsWith('/dsh/config')).length
  const before = configs()
  for (let i = 0; i < 5; i++) await service.refreshModels()
  expect(configs()).toBe(before + 1)
  expect(Boolean(service.snapshot().defaultModelSupported)).toBe(capability)
  shape.modelsState = capability ? TENANT_DEFAULT : undefined
  await service.refreshModels()
  shape.capability = !capability
  shape.modelsState = capability ? undefined : TENANT_DEFAULT
  await service.refreshModels()
  expect(configs()).toBe(before + 2)
  expect(Boolean(service.snapshot().defaultModelSupported)).toBe(!capability)
})

it('keeps audit grants on failed model probes but still honors an explicit audit refresh', async () => {
  const grants = {
    audit_context: { fields: ['conversation_id'] }, audit_conversation_title: { version: 1 },
    audit_message_feedback: { version: 1 }, usage_telemetry: { version: 1 }
  }
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  const { service } = await connectedService(shape)
  shape.configReply = () => Response.json({
    enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', default_model: { version: 1 }, ...grants
  })
  await service.refreshAuditCapability()
  expect(service.snapshot()).toMatchObject(grants)
  shape.modelsState = undefined
  shape.configReply = vi.fn(() => new Response(null, { status: 503 }))
  await service.refreshModels()
  await service.refreshModels()
  expect(shape.configReply).toHaveBeenCalledTimes(1)
  expect(service.snapshot()).toMatchObject({ ...grants, defaultModel: TENANT_DEFAULT })
  await service.refreshAuditCapability()
  for (const key of Object.keys(grants)) expect(service.snapshot()).not.toHaveProperty(key)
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

it('keeps both platforms isolated until ticket exchange is complete and restores the old account on failure', async () => {
  const other = createMockEnterpriseServer({ port: 0 })
  const otherOrigin = await other.listen()
  cleanups.push(async () => other.close())
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  const { service, requests, origin } = await connectedService(shape)
  const token = requests.find(item => item.url.includes('/api/v1/dsh/models'))?.authorization
  expect(token).toBeTruthy()
  await service.startLogin(otherOrigin)
  requests.length = 0
  await service.refreshModels()
  expect(requests.filter(item => item.url.includes('/api/v1/dsh/models'))).toEqual([])
  let release: (() => void) | undefined
  shape.onToken = () => new Promise<void>(resolve => { release = resolve })
  const signingIn = service.submitManualTicket('invalid-ticket')
  try {
    await vi.waitFor(() => expect(release).toBeDefined())
    expect(service.snapshot()).toMatchObject({ phase: 'refreshing', connected: false, modelsAvailable: false })
    await service.refreshModels()
    expect(requests.filter(item => item.url.includes('/api/v1/dsh/models'))).toEqual([])
    expect(requests.filter(item => item.url.startsWith(otherOrigin) && item.authorization === token)).toEqual([])
  } finally {
    release?.()
  }
  await signingIn
  await service.refreshModels()
  expect(service.snapshot()).toMatchObject({ connected: true, base: origin, defaultModel: TENANT_DEFAULT })
  expect(service.authState().connected).toBe(true)
  expect(requests.filter(item => item.url.startsWith(otherOrigin) && item.authorization === token)).toEqual([])
})

it('resumes an authorized account after cancellation, still refusing saves from the old page', async () => {
  const { service, origin, puts } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT })
  const before = service.snapshot()
  const start = await service.startLogin(origin)
  const authId = new URL(start.authorizationUrl).searchParams.get('auth_id') ?? ''
  const html = await (await fetch(origin + '/__mock/authorize', {
    method: 'POST', body: new URLSearchParams({ auth_id: authId, decision: 'deny' })
  })).text()
  const callback = /location\.replace\((".*?")\)/u.exec(html)?.[1]
  if (!callback) throw new Error('Missing cancellation callback')
  const response = await fetch(new URL(JSON.parse(callback)), { headers: { connection: 'close' } })
  expect(response.status).toBe(200)
  await response.text()
  await vi.waitFor(() => expect(service.snapshot().errorCode).toBe('access_denied'), { timeout: 5_000 })
  await service.refreshModels()
  expect(service.authState().connected).toBe(true)
  expect(service.snapshot()).toMatchObject({ connected: true, base: origin, defaultModel: TENANT_DEFAULT })
  await expect(save(service, { mode: 'last' }, { epoch: before.defaultModelEpoch })).rejects.toMatchObject({ status: 409 })
  await save(service, { mode: 'last' })
  expect(puts).toHaveLength(1)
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

it('preserves a queued desktop login when the preceding renewal is rejected', async () => {
  const shape: ServerShape = { capability: true, scenario: 'tenant' }
  const { service, login } = await connectedService(shape)
  let signingIn: Promise<void> | undefined
  shape.refreshReply = () => {
    signingIn = login(ADMIN)
    return Response.json({ error: { message: 'Expired', type: 'authentication_error', code: 'refresh_token_reused' } }, { status: 401 })
  }
  const failed = await service.refresh()
  expect(failed).toMatchObject({ connected: false, phase: 'idle' })
  expect(signingIn).toBeDefined()
  await signingIn
  expect(service.snapshot()).toMatchObject({
    connected: true, phase: 'connected', modelsAvailable: true, user: { username: 'admin' },
    defaultModel: { effective: { source: 'tenant', model_id: 7 } }
  })
}, 10_000)

it('connects the new desktop login queued while the previous account is still signing out', async () => {
  const { service, login } = await connectedService({ capability: true, scenario: 'tenant' })
  const before = await save(service, { mode: 'model', model_id: 12 })
  const signingOut = service.logout()
  const signingIn = login(ADMIN)
  expect(service.authState().connected).toBe(false)
  const [signedOut] = await Promise.all([signingOut, signingIn])
  expect(signedOut.connected).toBe(false)
  expect(service.snapshot()).toMatchObject({
    connected: true, phase: 'connected', modelsAvailable: true, user: { username: 'admin' },
    defaultModel: { effective: { source: 'tenant', model_id: 7 } }
  })
  expect(service.authState().connected).toBe(true)
  await expect(save(service, { mode: 'last' }, { connectionKey: before.connectionKey, epoch: before.defaultModelEpoch })).rejects.toMatchObject({ status: 409 })
  expect((await save(service, { mode: 'model', model_id: 3 })).defaultModel?.effective.model_id).toBe(3)
}, 10_000)

it.each([
  ['503', () => Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 })],
  ['session_revoked', () => Response.json({ error: { code: 'session_revoked', message: 'revoked' } }, { status: 401 })]
])('ignores a failed (%s) catalog read started with the previous account during re-authorization (P1-2)', async (_name, failure) => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let held = true
  let fail = false
  const { service, login } = await connectedService(shape)
  // Only requests issued before re-authorization can still be in flight during ticket exchange.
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
  const stale = service.refreshModels()
  await vi.waitFor(() => expect(release).toBeDefined())
  await login(ADMIN)
  expect(service.snapshot().user?.username).toBe('admin')
  expect(release).toBeDefined()
  release?.()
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

it.each(['refreshModels', 'refresh'] as const)('distinguishes an unreadable catalog from an empty one in %s', async operation => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  const { service } = await connectedService(shape)
  const before = service.snapshot()
  for (const invalid of [{}, { object: 'list', data: [{}] }]) {
    shape.modelsReply = () => Response.json(invalid)
    expect(await service[operation]()).toMatchObject({
      connected: true, phase: 'degraded', modelsAvailable: true, defaultModel: TENANT_DEFAULT,
      models: before.models
    })
  }
  shape.modelsReply = () => Response.json({ object: 'list', data: [] })
  expect(await service[operation]()).toMatchObject({ phase: 'connected', modelsAvailable: false, models: [] })
})

it('uses a configurable catalog deadline and keeps the last catalog when it times out', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT, modelCatalogTimeoutMs: 30 }
  const { service } = await connectedService(shape)
  expect(MODEL_CATALOG_TIMEOUT_MS).toBe(60_000)
  const before = service.snapshot()
  shape.hangModels = true
  const degraded = await service.refreshModels()
  shape.hangModels = false
  expect(degraded).toMatchObject({ phase: 'degraded', modelsAvailable: true, models: before.models })
})

it('shares a single renewal between profile and catalog on restoring an expiring login', async () => {
  const refreshReply = vi.fn<() => Response | undefined>()
    .mockReturnValueOnce(undefined)
    .mockImplementation(() => Response.json({ error: { code: 'internal_error', message: 'unavailable' } }, { status: 503 }))
  const { restart } = await connectedService({ capability: true, modelsState: TENANT_DEFAULT, refreshReply })
  // The mock gives the original session five minutes of access.
  const restored = await restart(() => Date.now() + 300_000)
  await Promise.all([restored.refreshProfile(), restored.refreshModels()])
  expect(refreshReply).toHaveBeenCalledTimes(1)
  expect(restored.snapshot()).toMatchObject({ phase: 'connected', modelsAvailable: true, defaultModel: TENANT_DEFAULT })
})

it('retries a delayed unauthorized save with the already refreshed login without a second renewal', async () => {
  const refreshReply = vi.fn(() => undefined)
  let release: (() => void) | undefined
  const { service, puts } = await connectedService({
    capability: true,
    modelsState: TENANT_DEFAULT,
    refreshReply,
    put: () => release ? envelope(PERSONAL_DEFAULT) : new Promise<Response>(resolve => {
      release = () => resolve(envelope(null, 401))
    })
  })
  const saving = save(service, { mode: 'model', model_id: 12 })
  await vi.waitFor(() => expect(release).toBeDefined())
  try {
    await service.refresh()
  } finally {
    release?.()
  }
  expect((await saving).defaultModel).toEqual(PERSONAL_DEFAULT)
  expect(puts).toHaveLength(2)
  expect(refreshReply).toHaveBeenCalledTimes(1)
})

it('never retries an earlier account’s expired catalog request with a new login (P2-1)', async () => {
  const shape: ServerShape = { capability: true, modelsState: TENANT_DEFAULT }
  let release: (() => void) | undefined
  let rejectOnce = false
  const { service, login } = await connectedService(shape)
  shape.holdModels = () => {
    shape.holdModels = undefined
    return new Promise<void>(resolve => { release = resolve })
  }
  const stale = service.refreshModels()
  await vi.waitFor(() => expect(release).toBeDefined())
  // Alice's existing read fails with an expired token during the new ticket exchange.
  shape.onToken = () => { rejectOnce = true; release?.(); return stale.then(() => undefined) }
  shape.modelsReply = () => {
    if (!rejectOnce) return undefined
    rejectOnce = false
    return Response.json({ error: { code: 'invalid_access_token', message: 'expired' } }, { status: 401 })
  }
  // A refresh that ran for bob would fail and degrade him.
  shape.refreshReply = vi.fn(() => Response.json({ error: { code: 'internal_error', message: 'down' } }, { status: 503 }))
  await login(ADMIN)
  await stale
  expect(shape.refreshReply).not.toHaveBeenCalled()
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

it('uses the desktop conflict read to exclude a revoked model that is still first in the cached catalog', async () => {
  const initial = following(3, 7)
  const shape: ServerShape = {
    capability: true, modelsState: initial, put: () => envelope(null, 26130),
    modelsReply: () => Response.json({
      object: 'list', default_model: initial, data: [7, 12].map(id => ({
        id: `bisheng:${id}`, object: 'model', display_name: `Model ${id}`,
        capabilities: { streaming: true, tools: true, reasoning_content: false }
      }))
    })
  }
  const { service } = await connectedService(shape)
  const runtime = createEnterpriseDefaultModel()
  const last = { provider: 'bisheng-enterprise', model: 'bisheng:7' }
  runtime.useLastModel({ currentSelection: () => last })
  runtime.ingest(service.snapshot())
  expect(runtime.view()?.selection).toEqual(last)
  shape.modelsState = {
    personal: { mode: 'model', model_id: 7, unavailable: true, version: 4 },
    tenant: { model_id: null, visible: false },
    effective: { source: 'last', model_id: null }
  }
  await expect(save(service, { mode: 'last', version: 3 })).rejects.toMatchObject({ code: '26130' })
  const snapshot = service.snapshot()
  expect(snapshot.defaultModel).toEqual(shape.modelsState)
  runtime.ingest(snapshot)
  expect(runtime.view()).toEqual({ source: 'first', selection: { provider: 'bisheng-enterprise', model: 'bisheng:12' } })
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

it.each([
  ['newer personal version', { ...TENANT_DEFAULT, personal: { ...TENANT_DEFAULT.personal, version: 3 } }, { ...PERSONAL_DEFAULT, personal: { ...PERSONAL_DEFAULT.personal, version: 4 } }],
  ['same personal version, new company model', following(4, 7), following(4, 3)]
])('keeps the newer read after a conflict when a catalog reply is late (%s)', async (_case, original, elsewhere) => {
  const shape: ServerShape = { capability: true, modelsState: original, put: () => envelope(null, 26130) }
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

it.each(['focus', 'token'])('keeps a higher personal version from a late %s refresh without rolling back the catalog', async first => {
  const shape: ServerShape = { capability: true, modelsState: versioned(2, 3) }
  const { service } = await connectedService(shape)
  let release: (() => void) | undefined
  shape.holdModels = () => {
    shape.holdModels = undefined
    return new Promise<void>(resolve => { release = resolve })
  }
  const late = first === 'focus' ? service.refreshModels() : service.refresh()
  await vi.waitFor(() => expect(release).toBeDefined())
  try {
    shape.modelsState = versioned(3, 7)
    if (first === 'focus') await service.refresh()
    else await service.refreshModels()
    expect(service.snapshot().defaultModel).toEqual(versioned(3, 7))
    // The earlier request observed a newer setting, but its catalog is obsolete.
    shape.modelsReply = () => Response.json({ object: 'list', data: [], default_model: versioned(4, 12) })
  } finally {
    release?.()
    await late
  }
  expect(service.snapshot()).toMatchObject({ phase: 'connected', modelsAvailable: true, defaultModel: versioned(4, 12) })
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

it('discovers a company default re-enabled on the platform after withdrawal (round 10 P2-2)', async () => {
  const shape: ServerShape = {capability:true,modelsState: TENANT_DEFAULT}
  shape.modelsReply = () => Response.json({object:'list', data:[7,12,3].map(n=>({id:'bisheng:'+n,object:'model',display_name:'Model '+n,capabilities:{streaming:true,tools:true,reasoning_content:false}})), ...(shape.capability? {default_model:shape.modelsState}:{})})
  const {service, requests}=await connectedService(shape)
  const runtime = createEnterpriseDefaultModel()
  runtime.useLastModel({currentSelection:()=>({provider:'bisheng-enterprise',model:'bisheng:3'})})
  runtime.ingest(service.snapshot())
  expect(runtime.view()?.selection?.model).toEqual('bisheng:7')
  shape.capability=false
  runtime.ingest(await service.refreshModels())
  expect(service.snapshot().defaultModelSupported).toBeUndefined()
  const count=requests.length
  shape.capability=true
  shape.modelsState=PERSONAL_DEFAULT
  for(let i=0;i<3;i++)runtime.ingest(await service.refreshModels())
  expect(runtime.view()?.selection?.model).toEqual('bisheng:12')
})
it('new sessions follow a re-enabled capability on catalog refresh and on credential refresh (round 10 P2-2)',async()=>{
 const shape:ServerShape={capability:true,modelsState:TENANT_DEFAULT}
 shape.modelsReply=()=>Response.json({object:'list',data:[7,12,3].map(n=>({id:'bisheng:'+n,object:'model',display_name:'Model '+n,capabilities:{streaming:true,tools:true,reasoning_content:false}})),...(shape.capability?{default_model:shape.modelsState}:{})})
 const {service}=await connectedService(shape)
 const runtime=createEnterpriseDefaultModel()
 const saved={provider:'bisheng-enterprise',model:'bisheng:3'}
 runtime.useLastModel({currentSelection:()=>saved})
 const newSession=(id:string)=>{
   const log:any[]=[]
   runtime.observeSession({source:'startup',agent:{session:{header:{id,isSeeded:false},ownEvents:()=>log},options:{get provider(){return saved.provider},get model(){return saved.model}},model:{select(s:unknown){log.push({type:'model/selection',seq:log.length,data:s})}}}})
   return log.at(-1)?.data?.model??saved.model
 }
 runtime.ingest(service.snapshot())
 expect(newSession('a')).toBe('bisheng:7')
 shape.capability=false
 runtime.ingest(await service.refreshModels())
 expect(newSession('b')).toBe('bisheng:3')
 shape.capability=true
 shape.modelsState=PERSONAL_DEFAULT
 runtime.ingest(await service.refreshModels())
 const focused=newSession('c')
 runtime.ingest(await service.refresh())
 const renewed=newSession('d')
 expect(renewed).toBe('bisheng:12')
 expect(focused).toBe('bisheng:12')
})
