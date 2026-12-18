import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apply as applyEnterprise } from '../packages/dsh-desktop-enterprise/index.js'

// Host plugin, Web/session mode: capability and state from the server, the local save route,
// the new-session overlay on agentDefaultModel and sign-out cleanup.
const BASE = 'https://bisheng.example.com'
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
const model = (id: number) => ({ id: `bisheng:${id}`, object: 'model', display_name: `Model ${id}`, capabilities: { streaming: true, tools: true, reasoning_content: false } })

let directory: string
let originalFetch: typeof fetch
const previousHome = process.env.DSH_HOME
const cleanups: Array<() => Promise<void>> = []

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'enterprise-default-model-host-'))
  process.env.DSH_HOME = directory
  const user = { id: 'u1', display_name: 'Alice' }
  const tenant = { id: 't1', display_name: 'Tenant' }
  writeFileSync(join(directory, 'enterprise-session.json'), JSON.stringify({
    base: BASE,
    tokens: {
      base: BASE, token_type: 'Bearer', access_token: 'access', refresh_token: 'refresh', session_id: 'session',
      access_expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      refresh_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      session_expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      user, tenant
    },
    user, tenant
  }))
  originalFetch = globalThis.fetch
})

afterEach(async () => {
  try {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  } finally {
    globalThis.fetch = originalFetch
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
    rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 })
  }
})

let identity = { user: { id: 'u1', username: 'alice', display_name: 'Alice' }, tenant: { id: 't1', name: 'Tenant' } }
const tokenPayload = (access: string) => ({
  token_type: 'Bearer', access_token: access, expires_in: 3600, refresh_token: `refresh-${access}`, refresh_expires_in: 86_400,
  session_id: 'session', session_expires_at: new Date(Date.now() + 86_400_000).toISOString(), ...identity
})
const envelope = (data: unknown, statusCode = 200) => Response.json({ status_code: statusCode, status_message: statusCode === 200 ? 'SUCCESS' : 'failed', data })

interface Server {
  capability: boolean
  brokerReply?: (path: string) => Promise<Response>
  profileReply?: (authorization: string | null) => Response
  isModelInCatalog?: (provider: string, model: string) => Promise<boolean>
  /** Hold a /dsh/models read until the returned promise settles. */
  holdModels?: (authorization: string | null) => Promise<void> | undefined
  modelsReply?: () => Response | undefined
  usageReply?: () => Response | Promise<Response> | undefined
  /** Whether /dsh/models carries default_model (a server-side fallback omits it). */
  omitDefault?: () => boolean
  put?: (body: unknown, authorization: string | null, attempt: number) => Response | Promise<Response>
  /** What GET /me/default-model answers (the setting changed elsewhere); defaults to the stored one. */
  stored?: () => unknown
  /** What /dsh/models carries as default_model; defaults to the stored one. */
  catalogDefault?: () => unknown
  /** Whether a /dsh/config read fails. */
  configFails?: () => boolean
  /** Hold a /dsh/config read until the returned promise settles. */
  holdConfig?: () => Promise<void> | undefined
  /** Hold a POST /dsh/authorizations of the given platform until the returned promise settles. */
  holdAuthorization?: (base: string, request: { redirect_uri: string, state: string }) => Promise<void> | undefined
}

function mountHost(server: Server) {
  const puts: unknown[] = []
  const gets: string[] = []
  const tokenGrants: string[] = []
  // What the server currently stores; a successful PUT changes later reads too.
  let current: unknown = TENANT_DEFAULT
  const configReads: string[] = []
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    if (server.brokerReply && url.origin === 'http://127.0.0.1:32123') return server.brokerReply(url.pathname)
    if (url.pathname === '/api/v1/dsh/profile' && server.profileReply) return server.profileReply(new Headers(init?.headers).get('authorization'))
    if (url.pathname === '/api/v1/dsh/config') {
      configReads.push(url.href)
      await server.holdConfig?.()
      if (server.configFails?.()) return new Response('down', { status: 503 })
      return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', ...(server.capability ? { default_model: { version: 1 } } : {}) })
    }
    if (url.pathname === '/api/v1/dsh/models') {
      await server.holdModels?.(new Headers(init?.headers).get('authorization'))
      const replacement = server.modelsReply?.()
      if (replacement) return replacement
      return Response.json({ object: 'list', data: [model(7), model(12), model(3)], ...(server.omitDefault?.() ? {} : { default_model: server.catalogDefault?.() ?? current }) })
    }
    if (url.pathname === '/api/v1/dsh/usage') return server.usageReply?.() ?? Response.json({ used: 1, limit: 100, quota_state: 'available' })
    if (url.pathname === '/api/v1/dsh/authorizations') {
      await server.holdAuthorization?.(url.origin, JSON.parse(String(init?.body)))
      return Response.json({ auth_id: 'auth-1', authorize_url: `${url.origin}/desktop-login?auth_id=auth-1`, expires_in: 300 })
    }
    if (url.pathname === '/api/v1/dsh/token') {
      const grant = JSON.parse(String(init?.body)).grant_type
      tokenGrants.push(grant)
      return Response.json(tokenPayload(`access-${tokenGrants.length}`))
    }
    if (url.pathname === '/api/v1/dsh/me/default-model' && (init?.method ?? 'GET') === 'GET') {
      gets.push(url.href)
      return envelope(server.stored?.() ?? current)
    }
    if (url.pathname === '/api/v1/dsh/me/default-model' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body))
      puts.push(body)
      const authorization = new Headers(init.headers).get('authorization')
      const response = await (server.put ? server.put(body, authorization, puts.length) : envelope(PERSONAL_DEFAULT))
      if (response.headers.get('x-delayed-body') === null) {
        const reply = await response.clone().json().catch(() => ({})) as { status_code?: number, data?: unknown }
        if (reply.status_code === 200) current = reply.data
      }
      return response
    }
    return new Response('Not found', { status: 404 })
  }) as unknown as typeof fetch
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const injected = new Map<string, (scoped: Record<string, unknown>) => void>()
  const listeners = new Map<string, (...payload: unknown[]) => void>()
  const disposers: Array<() => unknown> = []
  const unload = async () => {
    await Promise.all(disposers.splice(0).reverse().map(dispose => dispose()))
  }
  cleanups.push(unload)
  const ctx: Record<string, unknown> = {
    provide: vi.fn(),
    ...(server.isModelInCatalog ? {
      llm: { isModelInCatalog: server.isModelInCatalog, registerAdapter: () => Object.assign(() => undefined, { replace: vi.fn() }) }
    } : {}),
    get: vi.fn(),
    inject: vi.fn((deps: string[], callback: (scoped: Record<string, unknown>) => void) => { injected.set(deps.join(','), callback) }),
    on: vi.fn((name: string, listener: (...payload: unknown[]) => void) => {
      listeners.set(name, listener)
      return () => { if (listeners.get(name) === listener) listeners.delete(name) }
    }),
    effect: vi.fn((callback: () => unknown) => {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(() => dispose())
    }),
    connection: {
      fetch: {
        register: (spec: { path: string, fetch: (request: Request) => Promise<Response> }) => {
          routes.set(spec.path, spec.fetch)
          return () => { routes.delete(spec.path) }
        }
      }
    },
    loader: {}
  }
  applyEnterprise(ctx as unknown as Parameters<typeof applyEnterprise>[0], server.brokerReply
    ? { broker: { origin: 'http://127.0.0.1:32123', capability: 'local' } }
    : {})
  let saved = { provider: 'bisheng-enterprise', model: 'bisheng:3' }
  const service = {
    currentSelection() { return { ...saved } },
    saveSelection: vi.fn(async (next: typeof saved) => { saved = { ...next } })
  }
  injected.get('agentDefaultModel')?.({ agentDefaultModel: service, effect: (callback: () => () => void) => { disposers.push(callback()) } })
  let seq = 0
  /** Announce a new Work session (live agentOptions getters) and return what the plugin recorded on it. */
  const openSession = async () => {
    const log: Array<{ seq: number, type: string, data: unknown }> = []
    const session = { header: { id: `session-${++seq}`, isSeeded: false }, requestHeader: () => undefined, ownEvents: () => log }
    const options = { get provider() { return saved.provider }, get model() { return saved.model } }
    // The Harness awaits this listener (ctx.serial) before the session takes its first message.
    await listeners.get('agent/created')?.({
      source: 'startup',
      agent: { session, options, model: { select: (value: unknown) => { log.push({ seq: ++seq, type: 'model/selection', data: value }) } } }
    })
    return { session, selections: () => log.map(event => event.data), current: () => log.at(-1)?.data ?? service.currentSelection() }
  }
  const newSession = async () => (await openSession()).selections()
  const emit = (name: string, ...args: unknown[]) => listeners.get(name)?.(...args)
  const call = async (path: string, body?: unknown) => {
    const response = await routes.get(path)!(new Request(`http://127.0.0.1${path}`, body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) }))
    return { status: response.status, body: await response.json() }
  }
  /** Save as the settings page does: bound to the login (connectionKey + generation) it rendered. */
  const save = async (request: unknown, binding?: string | { connectionKey: string, epoch: number }) => {
    const rendered = typeof binding === 'object' ? binding : (await call('/api/enterprise.state')).body
    const connectionKey = typeof binding === 'string' ? binding : rendered.connectionKey
    return call('/api/enterprise.default-model', { connectionKey, ...(Number.isSafeInteger(rendered.defaultModelEpoch ?? rendered.epoch) ? { epoch: rendered.defaultModelEpoch ?? rendered.epoch } : {}), request })
  }
  /** The binding of the state the settings page rendered now. */
  const rendered = async () => {
    const state = (await call('/api/enterprise.state')).body
    return { connectionKey: state.connectionKey, epoch: state.defaultModelEpoch }
  }
  return { call, save, rendered, puts, gets, tokenGrants, configReads, service, newSession, openSession, emit, unload }
}

it('reports the default model with the capability and records it on new sessions only', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  const { body: state } = await host.call('/api/enterprise.state')
  expect(state.defaultModel).toEqual(TENANT_DEFAULT)
  expect(state.defaultModelSupported).toBe(true)
  expect(state.defaultModelView).toEqual({ source: 'tenant', selection: { provider: 'bisheng-enterprise', model: 'bisheng:7' } })
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:7' }])
  // agentDefaultModel ("last used") is neither overlaid nor written.
  expect(host.service.currentSelection()).toEqual({ provider: 'bisheng-enterprise', model: 'bisheng:3' })
  expect(host.service.saveSelection).not.toHaveBeenCalled()
  // Plugin unload removes the listener.
  await host.unload()
  expect(await host.newSession()).toEqual([])
})

it('keeps the old behavior against an older server (T62, E10)', async () => {
  const host = mountHost({ capability: false })
  await host.call('/api/enterprise.refresh', {})
  const { body: state } = await host.call('/api/enterprise.state')
  expect(state).not.toHaveProperty('defaultModel')
  expect(state).not.toHaveProperty('defaultModelSupported')
  expect(state).not.toHaveProperty('defaultModelView')
  expect(await host.newSession()).toEqual([])
  expect((await host.save({ mode: 'last' })).status).toBe(409)
  expect(host.puts).toEqual([])
})

it('saves through the account and applies the new default to the next session (T14)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  const saved = await host.save({ mode: 'model', model_id: 12 })
  expect(saved.status).toBe(200)
  expect(host.puts).toEqual([{ mode: 'model', model_id: 12 }])
  expect(saved.body.defaultModel).toEqual(PERSONAL_DEFAULT)
  expect(saved.body.defaultModelView.selection).toEqual({ provider: 'bisheng-enterprise', model: 'bisheng:12' })
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:12' }])
})

it('rejects a save chosen under another login before sending it (P1-6)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  expect((await host.save({ mode: 'last' }, 'previous-login')).status).toBe(409)
  expect((await host.call('/api/enterprise.default-model', { mode: 'last' })).status).toBe(400)
  expect(host.puts).toEqual([])
})

it('reports a failed save with its business code and keeps the default (T40, P3-13)', async () => {
  // The platform envelope reports the business error with HTTP 200.
  const host = mountHost({ capability: true, put: () => envelope(null, 26177) })
  await host.call('/api/enterprise.refresh', {})
  expect((await host.save({ mode: 'model', model_id: 'x' })).status).toBe(400)
  expect(host.puts).toEqual([])
  const failed = await host.save({ mode: 'model', model_id: 3 })
  expect(failed.status).toBe(400)
  expect(failed.body).toMatchObject({ ok: false, errorCode: '26177' })
  expect(host.puts).toHaveLength(1)
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(TENANT_DEFAULT)
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:7' }])
})

it('refreshes the Web session once on an envelope 401, never on 403 (P2-11)', async () => {
  let rejected = false
  const host = mountHost({
    capability: true,
    put: (_body, authorization) => {
      if (!rejected) { rejected = true; return envelope({ code: 'invalid_access_token' }, 401) }
      return authorization === 'Bearer access' ? envelope({ code: 'invalid_access_token' }, 401) : envelope(PERSONAL_DEFAULT)
    }
  })
  await host.call('/api/enterprise.refresh', {})
  const saved = await host.save({ mode: 'model', model_id: 12 })
  expect(saved.status).toBe(200)
  expect(host.tokenGrants).toEqual(['refresh_token'])
  expect(host.puts).toHaveLength(2)

  const forbidden = mountHost({ capability: true, put: () => envelope({ code: 'forbidden' }, 403) })
  await forbidden.call('/api/enterprise.refresh', {})
  expect((await forbidden.save({ mode: 'last' })).status).toBe(403)
  expect(forbidden.puts).toHaveLength(1)
  expect(forbidden.tokenGrants).toEqual([])
})

it('keeps the default the Web login returned, without waiting for a refresh (P2-11)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.logout', {})
  const started = await host.call('/api/enterprise.login.start', { base: BASE })
  expect(started.status).toBe(200)
  const signedIn = await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  expect(signedIn.body.defaultModel).toEqual(TENANT_DEFAULT)
})

it('forgets the account enterprise model on sign-out (T64)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  await host.call('/api/enterprise.logout', {})
  expect(await host.newSession()).toEqual([])
  expect(JSON.parse(readFileSync(join(directory, 'enterprise-default-model.json'), 'utf8')))
    .toMatchObject({ clearedSelection: { provider: 'bisheng-enterprise', model: 'bisheng:3' } })
})

it('passes the broker\'s business code through the desktop Host route (P3-13)', async () => {
  const { createServer } = await import('node:http')
  const server = createServer((request, response) => {
    response.writeHead(request.url === '/v1/default-model' ? 400 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(request.url === '/v1/default-model'
      ? { error: 'Default model could not be saved.', errorCode: '26177' }
      : { connected: false, phase: 'idle', models: [], modelsAvailable: false, revision: 0 }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const ctx: Record<string, unknown> = {
    provide: vi.fn(), get: vi.fn(), inject: vi.fn(), on: vi.fn(() => () => undefined), effect: vi.fn(),
    connection: { fetch: { register: (spec: { path: string, fetch: (request: Request) => Promise<Response> }) => { routes.set(spec.path, spec.fetch); return () => undefined } } },
    loader: {}
  }
  try {
    applyEnterprise(ctx as unknown as Parameters<typeof applyEnterprise>[0], { broker: { origin: `http://127.0.0.1:${port}`, capability: 'cap' } })
    const response = await routes.get('/api/enterprise.default-model')!(new Request('http://127.0.0.1/api/enterprise.default-model', {
      method: 'POST', body: JSON.stringify({ connectionKey: 'k', request: { mode: 'model', model_id: 3 } })
    }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ ok: false, errorCode: '26177' })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

it('refuses a save while another sign-in is in progress (P1-1)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  const key = await host.rendered()
  // Re-login starts: the shown account can no longer be written, even with its own key.
  expect((await host.call('/api/enterprise.login.start', { base: BASE })).status).toBe(200)
  expect((await host.save({ mode: 'last' }, key)).status).toBe(409)
  expect(host.puts).toEqual([])
})

it('retries a late envelope 401 with the Web credential a concurrent profile request renewed', async () => {
  let rejectStale!: () => void
  const sent: Array<string | null> = []
  const host = mountHost({
    capability: true,
    profileReply: authorization => authorization === 'Bearer access' ? new Response('{}', { status: 401 }) : Response.json(identity),
    put: (_body, authorization, attempt) => {
      sent.push(authorization)
      if (attempt === 1) return new Promise<Response>(resolve => { rejectStale = () => resolve(envelope(null, 401)) })
      return envelope(PERSONAL_DEFAULT)
    }
  })
  await host.call('/api/enterprise.refresh', {})
  const saving = host.save({ mode: 'model', model_id: 12 })
  await vi.waitFor(() => expect(sent).toEqual(['Bearer access']))
  expect((await host.call('/api/enterprise.profile.refresh', { reason: 'foreground' })).status).toBe(200)
  rejectStale()
  expect((await saving).status).toBe(200)
  expect(sent).toEqual(['Bearer access', 'Bearer access-1'])
  expect(host.tokenGrants).toEqual(['refresh_token'])
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:12' }])
})

it('spends a single retry on mixed HTTP and envelope 401 (P2-5)', async () => {
  const host = mountHost({
    capability: true,
    put: (_body, _authorization, attempt) => attempt === 1 ? new Response('{}', { status: 401 }) : attempt === 2 ? envelope({ code: 'invalid_access_token' }, 401) : envelope(PERSONAL_DEFAULT)
  })
  await host.call('/api/enterprise.refresh', {})
  const saved = await host.save({ mode: 'model', model_id: 12 })
  expect(saved.status).toBe(401)
  expect(host.puts).toHaveLength(2)
  expect(host.tokenGrants).toEqual(['refresh_token'])
})

it('drops a save whose reply body arrives after another account signed in (P1-2)', async () => {
  let finish: (() => void) | undefined
  const host = mountHost({
    capability: true,
    // Headers now, body later: the account changes while the reply is being read.
    put: () => new Response(new ReadableStream({
      start(controller) {
        finish = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ status_code: 200, status_message: 'SUCCESS', data: PERSONAL_DEFAULT }))); controller.close() }
      }
    }), { headers: { 'content-type': 'application/json', 'x-delayed-body': '1' } })
  })
  await host.call('/api/enterprise.refresh', {})
  const saving = host.save({ mode: 'model', model_id: 12 })
  while (!finish) await new Promise(resolve => setTimeout(resolve, 5))
  await host.call('/api/enterprise.logout', {})
  identity = { user: { id: 'u2', username: 'bob', display_name: 'Bob' }, tenant: { id: 't1', name: 'Tenant' } }
  try {
    await host.call('/api/enterprise.login.start', { base: BASE })
    await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-2' })
    finish()
    expect((await saving).status).toBe(409)
    const state = (await host.call('/api/enterprise.state')).body
    expect(state.user.id).toBe('u2')
    expect(state.defaultModel).toEqual(TENANT_DEFAULT)
  } finally {
    identity = { user: { id: 'u1', username: 'alice', display_name: 'Alice' }, tenant: { id: 't1', name: 'Tenant' } }
  }
})

it('refuses a save while the next account is being put in place (P1-1)', async () => {
  let release: (() => void) | undefined
  const host = mountHost({
    capability: true,
    // Hold the new login's catalog read before the account is committed.
    holdModels: authorization => authorization === 'Bearer access-1' ? new Promise<void>(resolve => { release = resolve }) : undefined
  })
  await host.call('/api/enterprise.refresh', {})
  const key = await host.rendered()
  await host.call('/api/enterprise.login.start', { base: BASE })
  const signingIn = host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  expect((await host.save({ mode: 'last' }, key)).status).toBe(409)
  release()
  await signingIn
  expect(host.puts).toEqual([])
})

it('spends a single retry on envelope 401 followed by HTTP 401 (P2-5)', async () => {
  const host = mountHost({
    capability: true,
    put: (_body, _authorization, attempt) => attempt === 1 ? envelope({ code: 'invalid_access_token' }, 401) : attempt === 2 ? new Response('{}', { status: 401 }) : envelope(PERSONAL_DEFAULT)
  })
  await host.call('/api/enterprise.refresh', {})
  expect((await host.save({ mode: 'model', model_id: 12 })).status).toBe(401)
  expect(host.puts).toHaveLength(2)
  expect(host.tokenGrants).toEqual(['refresh_token'])
})

it('applies concurrent Web saves in the order they were chosen (P2-4)', async () => {
  let first: (() => void) | undefined
  const host = mountHost({
    capability: true,
    put: (body, _authorization, attempt) => {
      const id = (body as { model_id: number }).model_id
      const reply = envelope({ ...PERSONAL_DEFAULT, personal: { mode: 'model', model_id: id, unavailable: false }, effective: { source: 'personal', model_id: id } })
      return attempt === 1 ? new Promise<Response>(resolve => { first = () => resolve(reply) }) : reply
    }
  })
  await host.call('/api/enterprise.refresh', {})
  const key = await host.rendered()
  const three = host.save({ mode: 'model', model_id: 3 }, key)
  const twelve = host.save({ mode: 'model', model_id: 12 }, key)
  while (!first) await new Promise(resolve => setTimeout(resolve, 5))
  first()
  await Promise.all([three, twelve])
  expect(host.puts).toEqual([{ mode: 'model', model_id: 3 }, { mode: 'model', model_id: 12 }])
  expect((await host.call('/api/enterprise.state')).body.defaultModel.effective).toEqual({ source: 'personal', model_id: 12 })
})

it('keeps the last Web default when a catalog reply only lacks the field, and reads the capability once (P2-2, P3)', async () => {
  let omit = false
  const host = mountHost({ capability: true, omitDefault: () => omit })
  await host.call('/api/enterprise.refresh', {})
  omit = true
  await host.call('/api/enterprise.refresh', {})
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(TENANT_DEFAULT)
  // The capability is read once per platform, not on every catalog refresh.
  expect(host.configReads.filter(url => url.endsWith('/api/v1/dsh/config')).length).toBeLessThanOrEqual(2)
})

it.each(['state', 'models.refresh'])('ignores a delayed desktop logout after a newer login reached %s', async source => {
  const alice = {
    connected: true, phase: 'connected', base: BASE, connectionKey: 'a', revision: 1,
    user: { id: 'alice' }, tenant: { id: 't' }, defaultModelSupported: true, defaultModelEpoch: 1,
    models: [model(7), model(3), model(12)], modelsAvailable: true,
    defaultModel: { ...TENANT_DEFAULT, personal: { ...TENANT_DEFAULT.personal, mode: 'last' }, effective: { source: 'last', model_id: null } }
  }
  let snapshot = alice
  let release!: (response: Response) => void
  const host = mountHost({
    capability: true,
    brokerReply: async path => {
      if (path === '/v1/logout') return new Promise<Response>(resolve => { release = resolve })
      if (path === '/v1/state' || path === '/v1/models/refresh') return Response.json(snapshot)
      return new Response('{}', { status: 404 })
    }
  })
  await host.call('/api/enterprise.state')
  const logout = host.call('/api/enterprise.logout', {})
  await vi.waitFor(() => expect(release).toBeDefined())
  snapshot = { ...alice, connectionKey: 'b', user: { id: 'bob' }, revision: 3, defaultModelEpoch: 3 }
  await host.call('/api/enterprise.' + source, source === 'state' ? undefined : {})
  const session = await host.openSession()
  const pick = { provider: 'bisheng-enterprise', model: 'bisheng:12' }
  host.emit('session/event', session.session, { type: 'model/selection', data: pick, seq: 10 })
  await host.service.saveSelection(pick)
  host.emit('settings/document-updated', 'agent-default-model', 1)
  release(Response.json({ connected: false, phase: 'idle', models: [], modelsAvailable: false, revision: 2 }))
  expect((await logout).status).toBe(409)
  expect((await host.openSession()).current()).toEqual(pick)
  expect((await host.call('/api/enterprise.state')).body.defaultModelView.selection).toEqual(pick)
})

it('never combines a slow desktop settings read with the model view of a newer broker poll', async () => {
  const alice = {
    base: BASE, connected: true, phase: 'connected', connectionKey: 'a', revision: 1,
    user: { id: 'a' }, tenant: { id: 't' }, models: [model(7)], modelsAvailable: true,
    defaultModel: {
      ...TENANT_DEFAULT,
      personal: { ...TENANT_DEFAULT.personal, mode: 'last' },
      effective: { source: 'last', model_id: null }
    }
  }
  const bob = { ...alice, connectionKey: 'b', revision: 2, user: { id: 'b' }, models: [model(12)], defaultModel: PERSONAL_DEFAULT }
  let deliverPoll!: () => void
  const poll = new Promise<void>(resolve => { deliverPoll = resolve })
  let reads = 0
  let release!: () => void
  const check = vi.fn(() => new Promise<boolean>(resolve => { release = () => resolve(true) }))
  const host = mountHost({
    capability: true,
    isModelInCatalog: check,
    brokerReply: async path => {
      if (path === '/v1/models/refresh') return Response.json(alice)
      if (path !== '/v1/state') return new Response('{}', { status: 404 })
      // Market startup reads the initial account before the background polls begin.
      if (++reads === 1) return Response.json(alice)
      await poll
      return Response.json(bob)
    }
  })
  await host.service.saveSelection({ provider: 'local', model: 'mine' })
  const reading = host.call('/api/enterprise.models.refresh', {})
  await vi.waitFor(() => expect(check).toHaveBeenCalled())
  deliverPoll()
  await new Promise<void>(resolve => setImmediate(resolve))
  release()
  const result = await reading
  expect(result.body.connectionKey).toBe('a')
  expect(result.body.defaultModelView).toBeUndefined()
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:12' }])
})

it('keeps a late snapshot away from the LLM adapter as well (P2-3)', async () => {
  const { createServer } = await import('node:http')
  const states = [
    { connected: true, phase: 'connected', connectionKey: 'b', revision: 5, models: [model(2)], modelsAvailable: true, user: { id: 'b' }, tenant: { id: 't' }, base: BASE },
    { connected: true, phase: 'connected', connectionKey: 'a', revision: 4, models: [model(1)], modelsAvailable: true, user: { id: 'a' }, tenant: { id: 't' }, base: BASE }
  ]
  let served = 0
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(states[Math.min(served++, states.length - 1)]))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  let adapter: { listModels(provider: string): Promise<Array<{ id: string }>> } | undefined
  const ctx: Record<string, unknown> = {
    provide: vi.fn(), get: vi.fn(), inject: vi.fn(), on: vi.fn(() => () => undefined), effect: vi.fn(),
    llm: { registerAdapter: (_routes: string[], value: typeof adapter) => { adapter = value; return Object.assign(() => undefined, { replace: () => undefined }) } },
    connection: { fetch: { register: (spec: { path: string, fetch: (request: Request) => Promise<Response> }) => { routes.set(spec.path, spec.fetch); return () => undefined } } },
    loader: {}
  }
  try {
    applyEnterprise(ctx as unknown as Parameters<typeof applyEnterprise>[0], { broker: { origin: `http://127.0.0.1:${port}`, capability: 'cap' } })
    const read = () => routes.get('/api/enterprise.state')!(new Request('http://127.0.0.1/api/enterprise.state'))
    // The adapter's own poll and the two reads may interleave; the newest revision must win.
    await read()
    await read()
    await new Promise(resolve => setTimeout(resolve, 50))
    expect((await adapter!.listModels('bisheng-enterprise')).map(entry => entry.id)).toEqual(['bisheng:2'])
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

it('keeps the provider route when the catalog is temporarily unavailable and only removes it on sign-out', async () => {
  const { createServer } = await import('node:http')
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(current))
  })
  const states = [
    { connected: true, phase: 'connected', connectionKey: 'a', revision: 1, models: [model(7)], modelsAvailable: true, user: { id: 'a' }, tenant: { id: 't' }, base: BASE },
    { connected: true, phase: 'degraded', connectionKey: 'a', revision: 2, models: [model(7)], modelsAvailable: false, user: { id: 'a' }, tenant: { id: 't' }, base: BASE },
    { connected: false, phase: 'idle', connectionKey: 'a', revision: 3, models: [], modelsAvailable: false }
  ]
  let current = states[0]
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  let adapter: { listModels(provider: string): Promise<Array<{ id: string }>> } | undefined
  const replace = vi.fn()
  const registerAdapter = vi.fn((_routes: string[], value: typeof adapter) => {
    adapter = value
    return Object.assign(() => undefined, { replace })
  })
  const ctx: Record<string, unknown> = {
    provide: vi.fn(), get: vi.fn(), inject: vi.fn(), on: vi.fn(() => () => undefined), effect: vi.fn(),
    llm: { registerAdapter },
    connection: { fetch: { register: (spec: { path: string, fetch: (request: Request) => Promise<Response> }) => { routes.set(spec.path, spec.fetch); return () => undefined } } },
    loader: {}
  }
  try {
    applyEnterprise(ctx as unknown as Parameters<typeof applyEnterprise>[0], { broker: { origin: `http://127.0.0.1:${port}`, capability: 'cap' } })
    const read = () => routes.get('/api/enterprise.state')!(new Request('http://127.0.0.1/api/enterprise.state'))
    expect((await (await read()).json())).toMatchObject({ connected: true, modelsAvailable: true })
    expect(registerAdapter).toHaveBeenCalledTimes(1)
    // A degraded catalog read must not unregister the provider: the adapter stays routable.
    current = states[1]!
    expect((await (await read()).json())).toMatchObject({ connected: true, phase: 'degraded', modelsAvailable: false })
    expect(replace.mock.calls.map(args => Array.from(args[0]))).toEqual([['bisheng-enterprise']])
    expect(adapter).toBeDefined()
    current = states[2]!
    expect((await (await read()).json()).connected).toBe(false)
    expect(replace.mock.calls.map(args => Array.from(args[0]))).toEqual([['bisheng-enterprise'], []])
    expect(registerAdapter).toHaveBeenCalledTimes(1)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

it('keeps writes blocked and the previous credentials intact if sign-in cleanup fails (P1-1)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  const alice = await host.rendered()
  // Bind the market to alice, then make its cleanup fail: its directory path is taken by a file.
  writeFileSync(join(directory, 'enterprise-market'), 'not a directory')
  await host.call('/api/enterprise.market.state')
  // Another platform whose user and tenant ids happen to equal alice's.
  const other = 'https://other.example.com'
  await host.call('/api/enterprise.login.start', { base: other })
  try {
    const signIn = await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
    expect(signIn.status).toBeGreaterThanOrEqual(400)
    expect(JSON.parse(readFileSync(join(directory, 'enterprise-session.json'), 'utf8'))).toMatchObject({
      base: BASE, tokens: { access_token: 'access' }
    })
    // Neither the old page's binding nor a page rendered now can write anything.
    expect((await host.save({ mode: 'last' }, alice)).status).toBe(409)
    expect((await host.save({ mode: 'last' }, await host.rendered())).status).toBe(409)
    expect(host.puts).toEqual([])
  } finally {
    rmSync(join(directory, 'enterprise-market'), { force: true })
    identity = { user: { id: 'u1', username: 'alice', display_name: 'Alice' }, tenant: { id: 't1', name: 'Tenant' } }
  }
})

it('does not let a stuck save of the previous login delay the next login\'s save (P2-8)', async () => {
  const host = mountHost({
    capability: true,
    // alice's save never answers; bob's does.
    put: (_body, authorization) => authorization === 'Bearer access' ? new Promise<Response>(() => {}) : envelope(PERSONAL_DEFAULT)
  })
  await host.call('/api/enterprise.refresh', {})
  const stuck = host.save({ mode: 'last' })
  while (host.puts.length === 0) await new Promise(resolve => setTimeout(resolve, 5))
  await host.call('/api/enterprise.logout', {})
  expect((await stuck).status).toBe(409)
  await host.call('/api/enterprise.login.start', { base: BASE })
  await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  const saved = await host.save({ mode: 'model', model_id: 12 })
  expect(saved.status).toBe(200)
  expect(host.puts).toHaveLength(2)
})

it('drops the Web default once the platform withdraws the capability (P2-6)', async () => {
  const server: Server = { capability: true }
  let omit = false
  server.omitDefault = () => omit
  const host = mountHost(server)
  await host.call('/api/enterprise.refresh', {})
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(TENANT_DEFAULT)
  server.capability = false
  omit = true
  // The first reply without the field keeps the default and re-asks the config; the config says no.
  await host.call('/api/enterprise.refresh', {})
  await host.call('/api/enterprise.refresh', {})
  expect((await host.call('/api/enterprise.state')).body).not.toHaveProperty('defaultModel')
  expect((await host.call('/api/enterprise.state')).body).not.toHaveProperty('defaultModelSupported')
})

it.each(['save', 'refresh'])('a withdrawn capability wins even if a concurrent %s completes last', async last => {
  let releaseSave: (() => void) | undefined
  let releaseRead: (() => void) | undefined
  let hold = false
  const server: Server = {
    capability: true,
    omitDefault: () => !server.capability,
    holdModels: () => hold ? new Promise<void>(resolve => { releaseRead = resolve }) : undefined,
    put: () => new Promise<Response>(resolve => { releaseSave = () => resolve(envelope(PERSONAL_DEFAULT)) })
  }
  const host = mountHost(server)
  try {
    await host.call('/api/enterprise.refresh', {})
    const original = await host.rendered()
    server.capability = false
    await host.call('/api/enterprise.refresh', {})
    hold = true
    const reading = host.call('/api/enterprise.refresh', {})
    await vi.waitFor(() => expect(releaseRead).toBeDefined())
    const saving = host.save({ mode: 'model', model_id: 12 }, original)
    await vi.waitFor(() => expect(releaseSave).toBeDefined())
    if (last === 'save') {
      releaseRead?.()
      await reading
      releaseSave?.()
      expect((await saving).status).toBe(409)
    } else {
      releaseSave?.()
      expect((await saving).status).toBe(200)
      releaseRead?.()
      await reading
    }
    const state = (await host.call('/api/enterprise.state')).body
    expect(state.defaultModelSupported).toBeUndefined()
    expect(state.defaultModel).toBeUndefined()
    expect(state.defaultModelView).toBeUndefined()
    expect(await host.newSession()).toEqual([])
    expect((await host.save({ mode: 'last' }, original)).status).toBe(409)
    expect(host.puts).toHaveLength(1)
  } finally {
    releaseRead?.()
    releaseSave?.()
    await host.unload()
  }
})

it('passes the setting version through to the platform (P2-5)', async () => {
  const host = mountHost({ capability: true })
  await host.call('/api/enterprise.refresh', {})
  expect((await host.save({ mode: 'last', version: 3 })).status).toBe(200)
  expect(host.puts).toEqual([{ mode: 'last', version: 3 }])
})

it('does not commit an older sign-in under the platform of a newer one (P0-1)', async () => {
  let release: (() => void) | undefined
  const host = mountHost({
    capability: true,
    holdModels: authorization => authorization === 'Bearer access-1' ? new Promise<void>(resolve => { release = resolve }) : undefined
  })
  await host.call('/api/enterprise.refresh', {})
  await host.call('/api/enterprise.login.start', { base: BASE })
  const first = host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  // Another page starts signing in to a second platform while the first catalog read is out.
  const other = 'https://other.example.com'
  await host.call('/api/enterprise.login.start', { base: other })
  release()
  expect((await first).status).toBe(409)
  const session = JSON.parse(readFileSync(join(directory, 'enterprise-session.json'), 'utf8'))
  expect(session.tokens.access_token).toBe('access')
  const state = (await host.call('/api/enterprise.state')).body
  expect(state).toMatchObject({ base: other, phase: 'authorizing' })
  // The newer sign-in still completes normally.
  const second = await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-2' })
  expect(second.body).toMatchObject({ connected: true, base: other })
  expect(JSON.parse(readFileSync(join(directory, 'enterprise-session.json'), 'utf8')).tokens.access_token).toBe('access-2')
  expect((await host.save({ mode: 'last' })).status).toBe(200)
})

it.each([
  ['unversioned', TENANT_DEFAULT, PERSONAL_DEFAULT],
  ['same personal version, new company model', following(4, 7), following(4, 3)]
])('keeps the newer read after a conflict when a catalog reply is late (%s)', async (_case, original, latest) => {
  let release: (() => void) | undefined
  let holdNext = false
  let changed = false
  const host = mountHost({
    capability: true,
    holdModels: () => {
      if (!holdNext) return undefined
      holdNext = false
      return new Promise<void>(resolve => { release = resolve })
    },
    put: () => envelope(null, 26130),
    catalogDefault: () => original,
    stored: () => changed ? latest : original
  })
  await host.call('/api/enterprise.refresh', {})
  // A catalog read with the older setting is out when another device changes it.
  holdNext = true
  const older = host.call('/api/enterprise.models.refresh', {})
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  changed = true
  const failed = await host.save({ mode: 'last', version: 3 })
  expect(failed.body).toMatchObject({ ok: false, errorCode: '26130' })
  expect(host.gets).toHaveLength(1)
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(latest)
  // What the page asks for next (models.refresh joins the read in flight) shows the new setting.
  const refreshed = host.call('/api/enterprise.models.refresh', {})
  release()
  await older
  expect((await refreshed).body.defaultModel).toEqual(latest)
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:' + latest.effective.model_id }])
  await host.unload()
})

it.each(['previous', 'u1'])('isolates the restored Web account before the host attaches last used (prior user %s)', async prior => {
  const storePath = join(directory, 'enterprise-default-model.json')
  writeFileSync(storePath, JSON.stringify({ lastAccount: JSON.stringify([BASE, 't1', prior]), owners: {} }))
  const host = mountHost({
    capability: true,
    catalogDefault: () => ({
      ...TENANT_DEFAULT,
      personal: { ...TENANT_DEFAULT.personal, mode: 'last' },
      effective: { source: 'last', model_id: null }
    })
  })
  const expected = { provider: 'bisheng-enterprise', model: prior === 'u1' ? 'bisheng:3' : 'bisheng:7' }
  expect((await host.call('/api/enterprise.state')).body.defaultModelView.selection).toEqual(expected)
  expect((await host.openSession()).current()).toEqual(expected)
  expect(host.service.saveSelection).not.toHaveBeenCalled()
})

it('excludes revoked employee and company models after a conflict even with an older Web catalog', async () => {
  const revoked = {
    personal: { mode: 'model', model_id: 3, unavailable: true, version: 4 },
    tenant: { model_id: 7, visible: false },
    effective: { source: 'last', model_id: null }
  }
  const server: Server = { capability: true, catalogDefault: () => following(3, 7), put: () => envelope(null, 26130), stored: () => revoked }
  const host = mountHost(server)
  await host.call('/api/enterprise.refresh', {})
  const blank = await host.openSession()
  expect(blank.current()).toMatchObject({ model: 'bisheng:7' })
  expect((await host.save({ mode: 'last', version: 3 })).body.errorCode).toBe('26130')
  const snapshot = (await host.call('/api/enterprise.state')).body
  expect(snapshot.defaultModel).toEqual(revoked)
  const expected = { provider: 'bisheng-enterprise', model: 'bisheng:12' }
  expect(snapshot.defaultModelView.selection).toEqual(expected)
  expect(blank.current()).toEqual(expected)
  expect(await host.newSession()).toEqual([expected])
  server.catalogDefault = () => ({
    ...revoked, personal: { ...revoked.personal, unavailable: false }, effective: { source: 'personal', model_id: 3 }
  })
  await host.call('/api/enterprise.models.refresh', {})
  expect(blank.current()).toMatchObject({ model: 'bisheng:3' })
})

it('keeps the capability its sign-in read when a later config read fails (round 7 P1-1)', async () => {
  let failing = false
  const host = mountHost({ capability: true, configFails: () => failing })
  await host.call('/api/enterprise.refresh', {})
  await host.call('/api/enterprise.logout', {})
  // The sign-in reads the config; every config read after that fails.
  await host.call('/api/enterprise.login.start', { base: BASE })
  failing = true
  await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  const state = (await host.call('/api/enterprise.state')).body
  expect(state).toMatchObject({ connected: true, defaultModelSupported: true, defaultModel: TENANT_DEFAULT })
  await host.call('/api/enterprise.models.refresh', {})
  expect((await host.call('/api/enterprise.state')).body).toMatchObject({ defaultModelSupported: true, defaultModel: TENANT_DEFAULT })
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:7' }])
})

it('never steps back to an older setting version from a late reply (round 7 P2-1)', async () => {
  const at = (version: number, modelId: number) => ({
    ...PERSONAL_DEFAULT, personal: { mode: 'model', model_id: modelId, unavailable: false, version }, effective: { source: 'personal', model_id: modelId }
  })
  let reply: (() => void) | undefined
  let stored: unknown = at(2, 3)
  const host = mountHost({
    capability: true,
    stored: () => stored,
    catalogDefault: () => stored,
    put: () => new Promise<Response>(resolve => { reply = () => resolve(envelope(at(3, 12))) })
  })
  await host.call('/api/enterprise.refresh', {})
  const saving = host.save({ mode: 'model', model_id: 12, version: 2 })
  while (!reply) await new Promise(resolve => setTimeout(resolve, 5))
  // Another device saves again (version 4); a focus refresh reads it before the reply arrives.
  stored = at(4, 3)
  await host.call('/api/enterprise.refresh', {})
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(at(4, 3))
  reply()
  await saving
  expect((await host.call('/api/enterprise.state')).body.defaultModel).toEqual(at(4, 3))
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:3' }])
})

it('lets the sign-in that finishes be written when two sign-in starts answer out of order (round 7 P3-1)', async () => {
  let releaseFirst: (() => void) | undefined
  const host = mountHost({
    capability: true,
    holdAuthorization: base => base === BASE && !releaseFirst ? new Promise<void>(resolve => { releaseFirst = resolve }) : undefined
  })
  await host.call('/api/enterprise.refresh', {})
  const first = host.call('/api/enterprise.login.start', { base: BASE })
  while (!releaseFirst) await new Promise(resolve => setTimeout(resolve, 5))
  const other = 'https://other.example.com'
  expect((await host.call('/api/enterprise.login.start', { base: other })).status).toBe(200)
  releaseFirst()
  // The older start answers last: it no longer takes over the pending sign-in.
  expect((await first).status).toBe(409)
  expect((await host.call('/api/enterprise.state')).body).toMatchObject({ base: other, phase: 'authorizing' })
  const signedIn = await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  expect(signedIn.body).toMatchObject({ connected: true, base: other })
  expect((await host.save({ mode: 'last' })).status).toBe(200)
})

it('keeps the account\'s "last" model when the desktop sign-out fails (round 7 P3-2)', async () => {
  const { createServer } = await import('node:http')
  const signedIn = {
    connected: true, phase: 'connected', connectionKey: 'k', revision: 1, base: BASE, user: { id: 'u1' }, tenant: { id: 't1' },
    models: [model(7), model(3)], modelsAvailable: true, defaultModel: TENANT_DEFAULT, defaultModelSupported: true, defaultModelEpoch: 1
  }
  let failLogout = true
  const server = createServer((request, response) => {
    const failing = request.url === '/v1/logout' && failLogout
    response.writeHead(failing ? 429 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(failing ? { error: 'Too many requests.' } : request.url === '/v1/logout' ? { connected: false, phase: 'idle', models: [], modelsAvailable: false, revision: 2 } : signedIn))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const injected = new Map<string, (scoped: Record<string, unknown>) => void>()
  const ctx: Record<string, unknown> = {
    provide: vi.fn(), get: vi.fn(), on: vi.fn(() => () => undefined), effect: vi.fn(),
    inject: vi.fn((deps: string[], callback: (scoped: Record<string, unknown>) => void) => { injected.set(deps.join(','), callback) }),
    connection: { fetch: { register: (spec: { path: string, fetch: (request: Request) => Promise<Response> }) => { routes.set(spec.path, spec.fetch); return () => undefined } } },
    loader: {}
  }
  try {
    applyEnterprise(ctx as unknown as Parameters<typeof applyEnterprise>[0], { broker: { origin: `http://127.0.0.1:${port}`, capability: 'cap' } })
    injected.get('agentDefaultModel')?.({
      agentDefaultModel: { currentSelection: () => ({ provider: 'bisheng-enterprise', model: 'bisheng:3' }) },
      effect: (callback: () => unknown) => { callback() }
    })
    const call = async (path: string) => routes.get(path)!(new Request(`http://127.0.0.1${path}`, { method: 'POST', body: '{}' }))
    await call('/api/enterprise.refresh')
    expect((await call('/api/enterprise.logout')).status).toBe(429)
    let stored: Record<string, unknown> = {}
    try { stored = JSON.parse(readFileSync(join(directory, 'enterprise-default-model.json'), 'utf8')) } catch { /* nothing written */ }
    expect(stored).not.toHaveProperty('clearedSelection')
    // A sign-out that goes through does clear it.
    failLogout = false
    expect((await call('/api/enterprise.logout')).status).toBe(200)
    expect(JSON.parse(readFileSync(join(directory, 'enterprise-default-model.json'), 'utf8')))
      .toMatchObject({ clearedSelection: { provider: 'bisheng-enterprise', model: 'bisheng:3' } })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

it('keeps a sign-in\'s capability when a config reply of the previous login arrives late (round 8 P1-1)', async () => {
  let release: (() => void) | undefined
  let holdNext = true
  let failing = false
  const host = mountHost({
    capability: true,
    holdConfig: () => {
      if (!holdNext) return undefined
      holdNext = false
      return new Promise<void>(resolve => { release = resolve })
    },
    configFails: () => failing
  })
  // The previous login's config read is still out when it signs out and the next sign-in starts.
  const stale = host.call('/api/enterprise.refresh', {})
  while (!release) await new Promise(resolve => setTimeout(resolve, 5))
  await host.call('/api/enterprise.logout', {})
  await host.call('/api/enterprise.login.start', { base: BASE })
  release()
  await stale
  // Every config read after that fails.
  failing = true
  await host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-1' })
  expect((await host.call('/api/enterprise.state')).body).toMatchObject({ connected: true, defaultModelSupported: true, defaultModel: TENANT_DEFAULT })
  expect(await host.newSession()).toEqual([{ provider: 'bisheng-enterprise', model: 'bisheng:7' }])
})

const versioned = (version: number, modelId: number, tenantId = 7) => ({
  personal: { mode: 'model', model_id: modelId, unavailable: false, version },
  tenant: { model_id: tenantId, visible: true },
  effective: { source: 'personal', model_id: modelId }
})

/** A Web save whose reply and a catalog read whose reply are both held, released in the order given. */
async function raceWebSaveAndRead(first: 'save' | 'read', saved: unknown, read: unknown, initial: unknown) {
  let releaseSave: (() => void) | undefined
  let releaseRead: (() => void) | undefined
  let holdNext = false
  let stored = initial
  const host = mountHost({
    capability: true,
    stored: () => stored,
    catalogDefault: () => stored,
    holdModels: () => {
      if (!holdNext) return undefined
      holdNext = false
      return new Promise<void>(resolve => { releaseRead = resolve })
    },
    put: () => new Promise<Response>(resolve => { releaseSave = () => resolve(envelope(saved)) })
  })
  await host.call('/api/enterprise.refresh', {})
  const saving = host.save({ mode: 'model', model_id: 12, version: 2 })
  while (!releaseSave) await new Promise(resolve => setTimeout(resolve, 5))
  stored = read
  holdNext = true
  const reading = host.call('/api/enterprise.models.refresh', {})
  while (!releaseRead) await new Promise(resolve => setTimeout(resolve, 5))
  if (first === 'save') { releaseSave(); await saving; releaseRead(); await reading } else { releaseRead(); await reading; releaseSave(); await saving }
  return { state: (await host.call('/api/enterprise.state')).body.defaultModel, next: await host.newSession() }
}

it('takes the newer setting whichever reply comes first (round 8 P2-1)', async () => {
  for (const first of ['save', 'read'] as const) {
    expect(await raceWebSaveAndRead(first, versioned(3, 12), versioned(4, 3), versioned(2, 3)))
      .toEqual({ state: versioned(4, 3), next: [{ provider: 'bisheng-enterprise', model: 'bisheng:3' }] })
  }
})

it('keeps the company default a later read brought over a save reply of the same version (round 8 P2-2)', async () => {
  for (const first of ['save', 'read'] as const) {
    expect(await raceWebSaveAndRead(first, following(3, 7), following(3, 3), versioned(2, 12)))
      .toEqual({ state: following(3, 3), next: [{ provider: 'bisheng-enterprise', model: 'bisheng:3' }] })
  }
})

it.each(['credentials/reference-updated', 'credentials/record-updated'])('rechecks the last local model on %s without an adapter change', async event => {
  let available = true
  const check = vi.fn(async () => available)
  const host = mountHost({
    capability: true,
    isModelInCatalog: check,
    catalogDefault: () => ({
      ...TENANT_DEFAULT,
      personal: { ...TENANT_DEFAULT.personal, mode: 'last' },
      effective: { source: 'last', model_id: null }
    })
  })
  const local = { provider: 'local', model: 'mine' }
  await host.service.saveSelection(local)
  await host.call('/api/enterprise.refresh', {})
  const blank = await host.openSession()
  expect(blank.current()).toEqual(local)
  expect(check).toHaveBeenCalledTimes(1)
  for (const enabled of [false, true]) {
    available = enabled
    host.emit(event)
    const expected = enabled ? local : { provider: 'bisheng-enterprise', model: 'bisheng:7' }
    const state = (await host.call('/api/enterprise.state')).body
    expect(state.defaultModelView.selection).toEqual(expected)
    expect(blank.current()).toEqual(expected)
    expect((await host.openSession()).current()).toEqual(expected)
  }
  expect(check).toHaveBeenCalledTimes(3)
})

it('reports the same fallback as a new session when a local model has been removed', async () => {
  const check = vi.fn(async () => false)
  const host = mountHost({
    capability: true, isModelInCatalog: check,
    catalogDefault: () => ({
      personal: { mode: 'model', model_id: 9, unavailable: true, display_name: 'Mine' },
      tenant: { model_id: null, visible: false },
      effective: { source: 'last', model_id: null }
    })
  })
  try {
    await host.service.saveSelection({ provider: 'local', model: 'removed' })
    const state = (await host.call('/api/enterprise.refresh', {})).body
    expect(check).toHaveBeenCalledWith('local', 'removed')
    expect(state.defaultModelView).toMatchObject({ source: 'first', selection: { model: 'bisheng:7' } })
    expect(await host.newSession()).toEqual([state.defaultModelView.selection])
    expect(check).toHaveBeenCalledTimes(1)
  } finally {
    await host.unload()
  }
})

it('pauses the old default for both live and new blanks during authorization, then restores it on failure', async () => {
  let fail: (() => void) | undefined
  const host = mountHost({
    capability: true,
    holdAuthorization: () => new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('offline')) })
  })
  try {
    await host.service.saveSelection({ provider: 'local', model: 'local-1' })
    await host.call('/api/enterprise.refresh', {})
    const live = await host.openSession()
    expect(live.current()).toMatchObject({ model: 'bisheng:7' })
    const switching = host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
    await vi.waitFor(() => expect(fail).toBeDefined())
    expect((await host.call('/api/enterprise.state')).body).toMatchObject({ connected: false, modelsAvailable: false })
    const next = await host.openSession()
    expect(next.current()).toEqual({ provider: 'local', model: 'local-1' })
    expect(live.current()).toEqual(next.current())
    fail?.()
    expect((await switching).status).toBeGreaterThanOrEqual(400)
    expect(live.current()).toMatchObject({ model: 'bisheng:7' })
    expect(next.current()).toEqual(live.current())
  } finally {
    fail?.()
    await host.unload()
  }
})

it('follows the latest selection when Work reuses an auto-selected blank after switching to last', async () => {
  const last = {
    ...TENANT_DEFAULT,
    personal: { ...TENANT_DEFAULT.personal, mode: 'last' },
    effective: { source: 'last', model_id: null }
  }
  const host = mountHost({ capability: true, put: () => envelope(last) })
  try {
    await host.call('/api/enterprise.refresh', {})
    const prior = await host.openSession()
    host.emit('session/event', prior.session, { type: 'turn/start', data: { turn: 1 } })
    const blank = await host.openSession()
    expect(blank.current()).toMatchObject({ model: 'bisheng:7' })
    expect((await host.save({ mode: 'last' })).status).toBe(200)
    expect(blank.current()).toMatchObject({ model: 'bisheng:3' })

    // The session controller records the pick before persisting the new device selection.
    const pick = { provider: 'bisheng-enterprise', model: 'bisheng:12' }
    host.emit('session/event', prior.session, { type: 'model/selection', seq: 10, data: pick })
    await host.service.saveSelection(pick)
    host.emit('settings/document-updated', 'other-setting', 1)
    expect(blank.current()).toMatchObject({ model: 'bisheng:3' })
    host.emit('settings/document-updated', 'agent-default-model', 1)
    expect((await host.call('/api/enterprise.state')).body.defaultModelView.selection).toEqual(pick)

    // reuseLive returns the same blank without another agent/created notification.
    expect(blank.current()).toEqual(pick)
  } finally {
    await host.unload()
  }
})

it.each(['offline', 'unavailable', 'invalid'])('preserves a blank’s model on a temporary Web catalog failure (%s), but honors an empty catalog', async failure => {
  const server: Server = { capability: true }
  const host = mountHost(server)
  const local = { provider: 'local', model: 'mine' }
  await host.service.saveSelection(local)
  await host.call('/api/enterprise.refresh', {})
  const blank = await host.openSession()
  expect(blank.current()).toMatchObject({ model: 'bisheng:7' })
  server.modelsReply = () => {
    if (failure === 'offline') throw new Error('offline')
    return failure === 'invalid' ? Response.json({}) : new Response('', { status: 503 })
  }
  const failed = await host.call('/api/enterprise.models.refresh', {})
  expect(blank.current()).toMatchObject({ model: 'bisheng:7' })
  expect(failed.body).toMatchObject({ connected: true, phase: 'degraded', modelsAvailable: true })
  server.modelsReply = undefined
  expect((await host.call('/api/enterprise.models.refresh', {})).body).toMatchObject({ phase: 'connected', modelsAvailable: true })
  server.modelsReply = () => Response.json({ object: 'list', data: [] })
  await host.call('/api/enterprise.models.refresh', {})
  expect(blank.current()).toEqual(local)
})

it.each(['restore', 'focus'])('applies a Web %s catalog immediately while usage is pending', async phase => {
  let finish!: (reply: Response) => void
  const usage = new Promise<Response>(resolve => { finish = resolve })
  const server: Server = { capability: true }
  const stallUsage = () => {
    server.catalogDefault = () => PERSONAL_DEFAULT
    server.usageReply = () => usage
  }
  if (phase === 'restore') stallUsage()
  const host = mountHost(server)
  try {
    if (phase === 'focus') {
      expect((await host.call('/api/enterprise.refresh', {})).body.defaultModelView.selection.model).toBe('bisheng:7')
      stallUsage()
    }
    const path = phase === 'focus' ? '/api/enterprise.models.refresh' : '/api/enterprise.state'
    const updated = await host.call(path, phase === 'focus' ? {} : undefined)
    expect(updated.body).toMatchObject({ defaultModel: PERSONAL_DEFAULT, usage: { source: 'unavailable' } })
    const first = await host.openSession()
    host.emit('session/event', first.session, { type: 'turn/start', data: { turn: 1 } })
    expect(first.current()).toEqual({ provider: 'bisheng-enterprise', model: 'bisheng:12' })
    if (phase === 'focus') {
      server.usageReply = undefined
      await host.call('/api/enterprise.models.refresh', {})
    }
    finish(Response.json({ used: 42, limit: 100, quota_state: 'available' }))
    await new Promise<void>(resolve => setImmediate(resolve))
    expect((await host.call('/api/enterprise.state')).body.usage.used).toBe(phase === 'focus' ? 1 : 42)
  } finally {
    finish(Response.json({}))
    await host.unload()
  }
})

it('retains only the explicitly reselected blank in the current login when the company default changes', async () => {
  const server: Server = { capability: true, catalogDefault: () => following(1, 7) }
  const host = mountHost(server)
  const binding = await host.rendered()
  const first = await host.openSession()
  const other = await host.openSession()
  const choice = { ...binding, sessionId: first.session.header.id, selection: { provider: 'bisheng-enterprise', model: 'bisheng:7' } }
  const confirm = async (input: unknown) => (await host.call('/api/enterprise.model.reselected', input)).body.retained
  await host.service.saveSelection(choice.selection)
  host.emit('settings/document-updated', 'agent-default-model', 1)
  expect(await confirm({ ...choice, connectionKey: 'another' })).toBe(false)
  expect(await confirm({ ...choice, epoch: binding.epoch - 1 })).toBe(false)
  expect(await confirm({ ...choice, selection: { ...choice.selection, reasoningEffort: 'high' } })).toBe(false)
  expect(await confirm({ ...choice, selection: { ...choice.selection, model: 'bisheng:12' } })).toBe(false)
  expect(await confirm(choice)).toBe(true)
  server.catalogDefault = () => following(1, 12)
  await host.call('/api/enterprise.models.refresh', {})
  expect(first.current()).toEqual(choice.selection)
  expect(other.current()).toMatchObject({ model: 'bisheng:12' })
  expect(host.puts).toEqual([])
})

it('applies the current Web catalog even when the separate usage request fails', async () => {
  const server: Server = { capability: true }
  const host = mountHost(server)
  await host.call('/api/enterprise.refresh', {})
  const blank = await host.openSession()
  server.catalogDefault = () => PERSONAL_DEFAULT
  server.usageReply = () => { throw new Error('offline') }
  const refreshed = await host.call('/api/enterprise.models.refresh', {})
  expect(refreshed.body).toMatchObject({ phase: 'connected', modelsAvailable: true, usage: { source: 'unavailable' } })
  expect(blank.current()).toMatchObject({ model: 'bisheng:12' })
})

it('a failed switch before authorization leaves the connected account able to save', async () => {
  let failConfig = false
  const host = mountHost({ capability: true, configFails: () => failConfig })
  try {
    await host.call('/api/enterprise.refresh', {})
    const before = await host.rendered()
    failConfig = true
    const start = await host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
    expect(start.status).toBe(503)
    failConfig = false
    await host.call('/api/enterprise.refresh', {})
    expect((await host.call('/api/enterprise.state')).body).toMatchObject({
      connected: true, phase: 'connected', base: BASE, connectionKey: before.connectionKey, defaultModel: TENANT_DEFAULT
    })
    expect((await host.save({ mode: 'last' }, before)).status).toBe(409)
    expect((await host.save({ mode: 'model', model_id: 12 }, await host.rendered())).status).toBe(200)
    expect(host.puts).toEqual([{ mode: 'model', model_id: 12 }])
  } finally {
    await host.unload()
  }
})

it('a previous login cannot publish a default while the newer authorization request is pending', async () => {
  const other = 'https://other.example.com'
  let releaseCatalog: (() => void) | undefined
  let releaseAuthorization: (() => void) | undefined
  const host = mountHost({
    capability: true,
    holdModels: auth => auth === 'Bearer access-1' ? new Promise<void>(resolve => { releaseCatalog = resolve }) : undefined,
    holdAuthorization: base => base === other ? new Promise<void>(resolve => { releaseAuthorization = resolve }) : undefined
  })
  try {
    await host.call('/api/enterprise.logout', {})
    expect((await host.call('/api/enterprise.login.start', { base: BASE })).status).toBe(200)
    const first = host.call('/api/enterprise.login.manual', { identityTicket: 'ticket-a' })
    await vi.waitFor(() => expect(releaseCatalog).toBeDefined())
    const second = host.call('/api/enterprise.login.start', { base: other })
    await vi.waitFor(() => expect(releaseAuthorization).toBeDefined())
    expect((await host.call('/api/enterprise.login.manual', { identityTicket: 'late' })).status).toBe(409)
    expect(host.tokenGrants).toEqual(['identity_ticket'])
    releaseCatalog?.()
    const old = await first
    const published = (await host.call('/api/enterprise.state')).body
    const selection = await host.newSession()
    releaseAuthorization?.()
    expect((await second).status).toBe(200)
    expect({ status: old.status, connected: published.connected, selection }).toEqual({
      status: 409, connected: false, selection: []
    })
    expect(() => readFileSync(join(directory, 'enterprise-session.json'))).toThrow(/ENOENT/u)
  } finally {
    releaseCatalog?.()
    releaseAuthorization?.()
    await host.call('/api/enterprise.logout', {})
    await host.unload()
  }
})

it('restores the previous account and its default immediately on a matching Web cancellation', async () => {
  let callback: URL | undefined
  const host = mountHost({
    capability: true,
    holdAuthorization: (_base, request) => {
      callback = new URL(request.redirect_uri)
      callback.search = new URLSearchParams({ auth_id: 'auth-1', state: request.state, error: 'access_denied' }).toString()
      return undefined
    }
  })
  await host.call('/api/enterprise.refresh', {})
  const before = await host.rendered()
  const blank = await host.openSession()
  await host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
  if (!callback) throw new Error('Expected a login callback')
  const send = (url: URL) => originalFetch(url, { headers: { connection: 'close' } }).then(response => response.text())
  const stale = new URL(callback)
  stale.searchParams.set('state', 'other-attempt')
  await send(stale)
  expect((await host.call('/api/enterprise.state')).body.phase).toBe('authorizing')
  await send(callback)
  expect((await host.call('/api/enterprise.state')).body).toMatchObject({ base: BASE, connected: true, defaultModel: TENANT_DEFAULT })
  expect(blank.current()).toMatchObject({ model: 'bisheng:7' })
  expect((await host.save({ mode: 'last' }, before)).status).toBe(409)
  expect((await host.save({ mode: 'last' })).status).toBe(200)
})

it.each(['current', 'refreshed', 'replaced'])('finishes Web sign-in before usage and applies only a current reply (%s)', async scenario => {
  let finish!: (reply: Response) => void
  const usage = new Promise<Response>(resolve => { finish = resolve })
  const server: Server = { capability: true }
  const host = mountHost(server)
  try {
    await host.call('/api/enterprise.refresh', {})
    await host.call('/api/enterprise.login.start', { base: BASE })
    server.usageReply = () => usage
    const login = host.call('/api/enterprise.login.manual', { identityTicket: 'ticket' })
    const signedIn = await login
    expect(signedIn.body).toMatchObject({ connected: true, modelsAvailable: true, defaultModel: TENANT_DEFAULT, usage: { source: 'unavailable' } })
    server.usageReply = undefined
    if (scenario === 'refreshed') await host.call('/api/enterprise.models.refresh', {})
    if (scenario === 'replaced') {
      await host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
      expect((await host.call('/api/enterprise.login.manual', { identityTicket: 'new' })).status).toBe(200)
    }
    finish(Response.json({ used: 42, limit: 100, quota_state: 'available' }))
    await new Promise<void>(resolve => setImmediate(resolve))
    const state = (await host.call('/api/enterprise.state')).body
    expect(state.usage.used).toBe(scenario === 'current' ? 42 : 1)
  } finally {
    finish(Response.json({}))
    await host.unload()
  }
})

it.each([true, false])('does not commit an expired Web login after a delayed catalog reply (poll first: %s)', async poll => {
  const server: Server = { capability: true }
  const host = mountHost(server)
  const now = vi.spyOn(Date, 'now')
  let finish!: () => void
  const catalog = new Promise<void>(resolve => { finish = resolve })
  try {
    await host.call('/api/enterprise.refresh', {})
    const before = await host.rendered()
    await host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
    const pending = (await host.call('/api/enterprise.state')).body
    server.holdModels = vi.fn(() => catalog)
    const login = host.call('/api/enterprise.login.manual', { identityTicket: 'ticket' })
    await vi.waitFor(() => expect(server.holdModels).toHaveBeenCalledOnce())
    now.mockReturnValue(pending.loginExpiresAt + 1)
    if (poll) expect((await host.call('/api/enterprise.state')).body).toMatchObject({ connected: true, base: BASE })
    finish()
    expect((await login).status).toBe(409)
    expect((await host.call('/api/enterprise.state')).body).toMatchObject({ connected: true, base: BASE, defaultModel: TENANT_DEFAULT })
    expect((await host.save({ mode: 'last' }, before)).status).toBe(409)
    expect((await host.save({ mode: 'model', model_id: 12 })).status).toBe(200)
  } finally {
    finish()
    now.mockRestore()
    await host.unload()
  }
})

it('releases a sign-in abandoned past its expiry without reviving stale saves', async () => {
  const host = mountHost({ capability: true })
  const now = vi.spyOn(Date, 'now')
  try {
    await host.call('/api/enterprise.refresh', {})
    const before = await host.rendered()
    await host.call('/api/enterprise.login.start', { base: 'https://other.example.com' })
    const pending = (await host.call('/api/enterprise.state')).body
    expect(pending.phase).toBe('authorizing')
    now.mockReturnValue(pending.loginExpiresAt + 1)
    expect((await host.call('/api/enterprise.state')).body).toMatchObject({ base: BASE, connected: true })
    expect((await host.call('/api/enterprise.login.manual', { identityTicket: 'late' })).status).toBe(409)
    expect((await host.save({ mode: 'last' }, before)).status).toBe(409)
    expect((await host.save({ mode: 'last' })).status).toBe(200)
  } finally {
    now.mockRestore()
    await host.unload()
  }
})

it('recovers the committed account if a new authorization fails after replacing a pending login', async () => {
  const host = mountHost({
    capability: true,
    holdAuthorization: base => base === BASE ? Promise.reject(new Error('offline')) : undefined
  })
  try {
    await host.call('/api/enterprise.refresh', {})
    const before = await host.rendered()
    const other = 'https://other.example.com'
    expect((await host.call('/api/enterprise.login.start', { base: other })).status).toBe(200)
    const pending = (await host.call('/api/enterprise.refresh', {})).body
    expect(pending).toMatchObject({ phase: 'authorizing', base: other, connected: false })
    expect(pending.user).toBeUndefined()
    expect(pending.defaultModel).toBeUndefined()
    expect((await host.call('/api/enterprise.login.start', { base: BASE })).status).toBeGreaterThanOrEqual(400)
    expect((await host.call('/api/enterprise.login.manual', { identityTicket: 'stale' })).status).toBe(409)
    expect((await host.call('/api/enterprise.state')).body).toMatchObject({
      base: BASE, connected: true, phase: 'connected', connectionKey: before.connectionKey, defaultModel: TENANT_DEFAULT
    })
    expect((await host.save({ mode: 'last' }, before)).status).toBe(409)
    expect((await host.save({ mode: 'last' })).status).toBe(200)
    expect(host.puts).toEqual([{ mode: 'last' }])
  } finally {
    await host.unload()
  }
})
