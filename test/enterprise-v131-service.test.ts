import { mobileAccessStorePath, writeMobileAccessRecord } from '../packages/dsh-desktop-enterprise/desktop/mobile/mobile-access-store'
import { mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { EnterpriseService, type EnterpriseServiceNote, type EnterpriseServiceOptions } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import { startLoginCallbackServer } from '../packages/dsh-desktop-enterprise/desktop/login-callback-server'
import {
  ENTERPRISE_VAULT_FILENAME,
  type SafeStorageCryptoAdapter,
  SecureEnterpriseCredentialVault
} from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

function memorySafeStorage(): SafeStorageCryptoAdapter {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: (plainText) => Buffer.from(plainText, 'utf8'),
    decryptString: (encrypted) => Buffer.from(encrypted as Buffer).toString('utf8')
  }
}

async function createService(
  fetchImpl: EnterpriseFetch = createEnterpriseFetch(globalThis.fetch),
  options: Pick<EnterpriseServiceOptions, 'userDataPath' | 'desktopVersion' | 'productName' | 'activateDesktop' | 'now' | 'startCallback'> = {}
) {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-service-'))
  const vault = new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage())
  const notes: string[] = []
  const entries: EnterpriseServiceNote[] = []
  const service = new EnterpriseService({
    ...options,
    vault,
    fetchImpl,
    allowInsecureLoopback: true,
    note: (entry) => { notes.push(entry.event); entries.push(entry) }
  })
  await service.restore()
  cleanups.push(async () => service.stop())
  return { service, vault, notes, entries }
}

async function completeBrowserLogin(origin: string, authorizationUrl: string) {
  const authId = new URL(authorizationUrl).searchParams.get('auth_id')
  const browserResponse = await fetch(`${origin}/__mock/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      auth_id: authId ?? '',
      email: 'alice@demo.bisheng.local',
      password: 'WorkBuddy123!',
      decision: 'allow'
    })
  })
  const html = await browserResponse.text()
  const callbackLiteral = /location\.replace\((".*?")\)/u.exec(html)?.[1]
  expect(callbackLiteral).toBeTruthy()
  const callback = new URL(JSON.parse(callbackLiteral!))
  expect(callback.searchParams.get('identity_ticket')).toMatch(/^ticket_/u)
  expect(await fetch(callback).then((response) => response.status)).toBe(200)
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  // Check readiness before the deadline so a delayed timer cannot discard it.
  while (!predicate()) {
    if (Date.now() - started >= timeoutMs) throw new Error('Timed out waiting for enterprise service.')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

it('reads only the signed-in user audit mode through the broker without leaking fields or disrupting chat', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let status = 200
  let mode = 'CONTENT'
  const requests: Array<{ path: string, method?: string, authenticated: boolean }> = []
  const { service } = await createService(createEnterpriseFetch(async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/api/v1/dsh/model-audit/policy') {
      requests.push({ path: url.pathname + url.search, method: init?.method,
        authenticated: new Headers(init?.headers).get('authorization')?.startsWith('Bearer ') === true })
      return Response.json({ effective_mode: mode, private_field: 'not-for-renderer' }, { status })
    }
    return fetch(input, init)
  }))
  const onAccountPoll = vi.fn()
  const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true, onAccountPoll })
  cleanups.push(() => broker.stop())
  const poll = (scheduled: boolean) => fetch(broker.url + '/v1/state', {
    headers: { authorization: 'Bearer ' + broker.capability, ...(scheduled ? { 'x-dsh-account-poll': '1' } : {}) }
  }).then(response => response.json())
  expect(await poll(true)).toMatchObject({ connected: false })
  expect(onAccountPoll).not.toHaveBeenCalled()
  const url = broker.url + '/v1/audit/policy'
  const read = () => fetch(url, { headers: { authorization: 'Bearer ' + broker.capability } })
  expect((await fetch(url)).status).toBe(401)
  expect(await (await read()).json()).toEqual({ connected: false })
  expect(requests).toHaveLength(0)
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await waitFor(() => service.snapshot().modelsAvailable)
  const connectionKey = service.snapshot().connectionKey
  expect(await poll(false)).toMatchObject({ connected: true, connectionKey })
  expect(onAccountPoll).not.toHaveBeenCalled()
  onAccountPoll.mockImplementationOnce(() => { throw new Error('window closed') })
  expect(await poll(true)).toMatchObject({ connected: true, connectionKey })
  expect(onAccountPoll).toHaveBeenCalledExactlyOnceWith()
  expect(requests).toHaveLength(0)
  for (mode of ['CONTENT', 'METADATA', 'OFF']) {
    expect(await (await read()).json()).toEqual({ connected: true, connectionKey, effective_mode: mode })
  }
  expect(requests).toHaveLength(3)
  expect(requests[0]).toEqual({ path: '/api/v1/dsh/model-audit/policy', method: 'GET', authenticated: true })
  mode = 'INHERIT'
  expect((await read()).status).toBe(503)
  status = 500
  expect((await read()).status).toBe(503)
  for (status of [404, 405]) {
    expect(await (await read()).json()).toEqual({ connected: true, connectionKey, unsupported: true })
  }
  expect(service.snapshot().modelsAvailable).toBe(true)
})

it('records first-chunk timeout with response metadata and no payload', async () => {
  const { service } = await createService()
  const report = vi.fn()
  const caller = new AbortController()
  const upstream = new Response(new ReadableStream({}), { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'request-123' } })
  const response = { headersSent: false, writableEnded: false, writeHead: vi.fn(), flushHeaders: vi.fn(), destroy: vi.fn(), end: vi.fn() } as unknown as ServerResponse
  vi.useFakeTimers()
  try {
    const pending = service['pipeSse'](upstream, response, caller.signal, true, report, caller.signal)
    await vi.advanceTimersByTimeAsync(300_000)
    expect(report).toHaveBeenCalledWith('chat_timeout', expect.objectContaining({ phase: 'first_chunk', code: 'first_chunk', timeoutMs: 300_000, requestId: 'request-123', status: 200, bytes: 0, errorEventWritten: true }))
    expect(response.end).toHaveBeenCalledWith(expect.stringContaining('event: error'))
    expect(response.destroy).not.toHaveBeenCalled()
    expect(response.end).toHaveBeenCalledWith(expect.stringContaining('upstream_timeout'))
    expect(response.end).toHaveBeenCalledWith(expect.stringContaining('request-123'))
    caller.abort()
    await pending
  } finally {
    vi.useRealTimers()
  }
})

it('logs the same client request ID sent to the backend when a caller aborts before headers', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let sentId = ''
  const { service, entries } = await createService(createEnterpriseFetch(async (input, init) => {
    if (new URL(input).pathname === '/api/v1/dsh/chat/completions') {
      sentId = new Headers(init?.headers).get('x-request-id') ?? ''
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    }
    return fetch(input, init)
  }))
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await waitFor(() => service.snapshot().modelsAvailable)
  const model = service.snapshot().models[0]!.id
  const caller = new AbortController()
  const response = {} as ServerResponse
  const clientId = '11111111-1111-4111-8111-111111111111'
  const pending = service.proxyChat({ request: { model, messages: [], stream: true, stream_options: { include_usage: true } }, attribution: { 'x-dsh-conversation-id': 'conversation-123', 'x-dsh-request-purpose': 'chat' } }, response, caller.signal, clientId)
  const result = expect(pending).rejects.toThrow()
  await waitFor(() => sentId !== '')
  caller.abort()
  await result
  expect(sentId).toBe(clientId)
  expect(entries).toContainEqual(expect.objectContaining({ event: 'chat_caller_aborted', code: 'response_headers', clientRequestId: sentId, conversationId: 'conversation-123', purpose: 'chat' }))
})

describe('model request renewal and usage', () => {
  async function signedIn(intercept: (url: URL, headers: Headers) => Promise<Response | undefined>, now = Date.now) {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    let ready = false
    const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => {
      if (ready) {
        const response = await intercept(new URL(input), new Headers(init?.headers))
        if (response) return response
        if (new URL(input).pathname.endsWith('/chat/completions')) {
          return new Response('data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
        }
      }
      return fetch(input, init)
    }), { now })
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable)
    const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true })
    cleanups.push(() => broker.stop())
    ready = true
    const send = async (model = 'bisheng:42') => {
      const response = await fetch(broker.url + '/v1/chat', {
        method: 'POST', headers: { authorization: 'Bearer ' + broker.capability, 'content-type': 'application/json', connection: 'close' },
        body: JSON.stringify({ request: { model, messages: [], stream: true, stream_options: { include_usage: true } } })
      })
      await response.text()
      return response.status
    }
    return { service, vault, send }
  }

  it('sends with persisted credentials before the background catalog returns', async () => {
    let now = Date.now()
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let reading = false
    const tokens: Array<string | null> = []
    const { service, vault, send } = await signedIn(async (url, headers) => {
      if (url.pathname.endsWith('/config')) { reading = true; await held }
      if (url.pathname.endsWith('/chat/completions')) tokens.push(headers.get('authorization'))
      return undefined
    }, () => now)
    const before = (await vault.read()).session?.access_token
    now += 275_000
    const pending = send()
    try {
      await waitFor(() => reading)
      await waitFor(() => tokens.length > 0, 1000)
      const saved = (await vault.read()).session?.access_token
      expect(saved).not.toBe(before)
      expect(tokens).toEqual(['Bearer ' + saved])
      expect(service.snapshot().phase).toBe('connected')
    } finally {
      release()
      await pending
    }
  })

  it('retries staggered model 401s with one rotation for the rejected credential', async () => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    let rotations = 0
    const tokens: Array<string | null> = []
    const { send } = await signedIn(async (url, headers) => {
      if (url.pathname.endsWith('/token')) rotations++
      if (!url.pathname.endsWith('/chat/completions')) return
      tokens.push(headers.get('authorization'))
      if (tokens.length === 1) await held
      if (headers.get('authorization') === tokens[0]) return new Response(null, { status: 401 })
    })
    const first = send()
    try {
      await waitFor(() => tokens.length === 1)
      expect(await send()).toBe(200)
    } finally { release() }
    expect(await first).toBe(200)
    expect(rotations).toBe(1)
    expect(tokens).toEqual([tokens[0], tokens[0], tokens[2], tokens[2]])
    expect(tokens[0]).not.toBe(tokens[2])
  })

  it('combines concurrent successful and quota-limited completions into one read per scope', async () => {
    const reads: (string | null)[] = []
    let chats = 0
    const { service, send } = await signedIn(async url => {
      if (url.pathname.endsWith('/chat/completions') && ++chats % 2 === 0) return Response.json({}, { status: 429 })
      if (url.pathname.endsWith('/usage')) {
        reads.push(url.searchParams.get('model'))
        return Response.json({ used: 71, limit: 100 })
      }
    })
    const ids = ['bisheng:42', 'openai:gpt-4.1']
    const statuses = await Promise.all(Array.from({ length: 10 }, (_, i) => send(ids[i % 2])))
    expect(statuses.filter(status => status === 200)).toHaveLength(5)
    expect(statuses.filter(status => status === 429)).toHaveLength(5)
    await waitFor(() => ids.every(id => service.snapshot().modelUsage?.[id]?.used === 71))
    expect(service.snapshot().usage?.used).toBe(71)
    expect(reads.sort()).toEqual([null, ...ids].sort())
  })

  it('reads each scope once more when a burst finishes after a slow usage read began', async () => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const reads: (string | null)[] = []
    const { service, send } = await signedIn(async url => {
      if (!url.pathname.endsWith('/usage')) return
      reads.push(url.searchParams.get('model'))
      const old = reads.length <= 2
      if (old) await held
      return Response.json({ used: old ? 1 : 11, limit: 100 })
    })
    await send()
    try {
      await waitFor(() => reads.length === 2)
      await Promise.all(Array.from({ length: 10 }, () => send()))
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(reads).toHaveLength(2)
    } finally { release() }
    await waitFor(() => service.snapshot().usage?.used === 11 && service.snapshot().modelUsage?.['bisheng:42']?.used === 11, 1500)
    expect(reads.sort()).toEqual(['bisheng:42', 'bisheng:42', null, null])
  })

  it('shares pending usage reads and ignores their results after logout', async () => {
    let release = () => {}
    const held = new Promise<void>(resolve => { release = resolve })
    const reads: (string | null)[] = []
    const { service } = await signedIn(async url => {
      if (!url.pathname.endsWith('/usage')) return
      reads.push(url.searchParams.get('model'))
      await held
      return Response.json({ used: 71, limit: 100 })
    })
    const scopes = [null, ...service.snapshot().models.map(model => model.id)]
    const pending = Promise.all([service.refreshModels(true), service.refreshModels(true)])
    try {
      await waitFor(() => reads.length >= scopes.length)
      expect(reads.sort()).toEqual(scopes.sort())
      await service.logout()
    } finally {
      release()
      await pending
    }
    expect(service.snapshot().usage).toBeUndefined()
    expect(service.snapshot().modelUsage).toBeUndefined()
  })
})

describe('enterprise service login loop', () => {
  it('does not poll after login or retry in the background after failure, but recovers on demand', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const requests: string[] = []
    let failModels = false
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const url = String(input)
      requests.push(url)
      if (failModels && url.includes('/api/v1/dsh/models')) throw new TypeError('fetch failed')
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable)
    requests.length = 0
    vi.useFakeTimers()
    try {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      expect(requests).toEqual([])
    } finally { vi.useRealTimers() }
    failModels = true
    expect((await service.refreshModels()).phase).toBe('degraded')
    requests.length = 0
    vi.useFakeTimers()
    try {
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
      expect(requests).toEqual([])
    } finally { vi.useRealTimers() }
    failModels = false
    expect((await service.refreshModels(true)).phase).toBe('connected')
    expect(requests.some(url => url.includes('/api/v1/dsh/models'))).toBe(true)
    expect(requests.some(url => url.includes('/api/v1/dsh/usage'))).toBe(true)
  })

  it('publishes a new catalog revision when only an administrator display name changes', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let label = 'Provider A / Original label'
    const requests: string[] = []
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      requests.push(String(input))
      const response = await globalThis.fetch(input, init)
      if (String(input).includes('/api/v1/dsh/models') && response.ok) {
        const body = await response.json() as { data: Array<{ display_name: string }> }
        body.data.forEach(model => { model.display_name = label })
        return Response.json(body)
      }
      return response
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable)
    const before = service.snapshot()
    label = 'Provider A / Renamed label'
    requests.length = 0
    await Promise.all([service.refreshModels(), service.refreshModels(), service.refreshModels()])
    expect(requests.filter(url => url.includes('/api/v1/dsh/models'))).toHaveLength(1)
    expect(requests.filter(url => url.includes('/token') || url.includes('/usage'))).toHaveLength(0)
    const after = service.snapshot()
    expect(after.models.map(model => model.id)).toEqual(before.models.map(model => model.id))
    expect(after.models[0]?.display_name).toBe(label)
    expect(after.revision).toBeGreaterThan(before.revision)
  })

  it('keeps the signed-out catalog empty when an earlier metadata refresh finishes', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let hold = false
    let release: (() => void) | undefined
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const response = await globalThis.fetch(input, init)
      if (hold && String(input).includes('/api/v1/dsh/models')) {
        await new Promise<void>(resolve => { release = resolve })
      }
      return response
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    hold = true
    const refreshing = service.refreshModels()
    await waitFor(() => release !== undefined)
    await service.logout()
    release?.()
    await refreshing
    expect(service.snapshot()).toMatchObject({ connected: false, modelsAvailable: false, models: [] })
  })

  it('retains model metadata through login, refresh, catalog polling and detached public snapshots', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const reasoning = { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' }
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const response = await globalThis.fetch(input, init)
      if (!String(input).endsWith('/api/v1/dsh/models')) return response
      const body = await response.json()
      body.data = body.data.map((model: Record<string, unknown>) => ({
        ...model, reasoning, slug: 'org/model-v1', context_window: 500000,
        input_modalities: ['text', 'image'],
        capabilities: { ...(model.capabilities as Record<string, boolean>), vision: true },
        supported_reasoning_levels: [{ effort: 'high', description: 'High' }], default_reasoning_level: 'high'
      }))
      return Response.json(body)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const snapshot = service.snapshot()
    const metadata = {
      slug: 'org/model-v1', context_window: 500000, input_modalities: ['text', 'image'],
      supported_reasoning_levels: [{ effort: 'high', description: 'High' }], default_reasoning_level: 'high', reasoning
    }
    expect(snapshot.models[0]).toMatchObject(metadata)
    snapshot.models[0]?.input_modalities?.splice(0)
    snapshot.models[0]?.supported_reasoning_levels?.splice(0)
    snapshot.models[0]?.reasoning?.efforts.splice(0)
    expect(service.snapshot().models[0]).toMatchObject(metadata)
    await service.refresh()
    expect(service.snapshot().models[0]).toMatchObject(metadata)
    await service.refreshModels()
    expect(service.snapshot().models[0]).toMatchObject(metadata)
  })

  it('F016: carries credit ratio hints through login, catalog refresh and detached public snapshots', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let ratio = '3.00'
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const response = await globalThis.fetch(input, init)
      if (!String(input).endsWith('/api/v1/dsh/models')) return response
      const body = await response.json()
      body.data = body.data.map((model: Record<string, unknown>, index: number) => index === 0
        ? { ...model, pricing_hint: { ratio, base: false, free: false } }
        : model)
      return Response.json(body)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const snapshot = service.snapshot()
    expect(snapshot.models[0]?.pricing_hint).toEqual({ ratio: '3.00', base: false, free: false })
    expect(snapshot.models.slice(1).every(model => model.pricing_hint === undefined)).toBe(true)
    snapshot.models[0]!.pricing_hint!.ratio = 'tampered'
    expect(service.snapshot().models[0]?.pricing_hint?.ratio).toBe('3.00')
    const before = service.snapshot().revision
    ratio = '1.50'
    await service.refreshModels()
    expect(service.snapshot().models[0]?.pricing_hint?.ratio).toBe('1.50')
    expect(service.snapshot().revision).toBeGreaterThan(before)
  })

  it('AC-T05/AC-T07: title broker binds the current epoch, refreshes once, and never sends broker identity fields', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    const bodies: unknown[] = []
    let first = true
    const { service } = await createService(createEnterpriseFetch(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/dsh/audit/conversations/title') {
        bodies.push(JSON.parse(String(init?.body)))
        if (first) {
          first = false
          return Response.json({ error: { message: 'Expired', type: 'authentication_error', code: 'invalid_access_token' } }, { status: 401 })
        }
        return Response.json({ status: 'UPDATED', title_event_seq: 12 })
      }
      const response = await fetch(input, init)
      if (path === '/api/v1/dsh/config') return Response.json({ ...await response.json(), audit_conversation_title: { version: 1 } })
      return response
    }))
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    const state = service.snapshot()
    const update = { conversation_id: 'e2e-title-main', title: 'e2e-title-main', title_event_seq: 12 }
    const request = { connectionKey: state.connectionKey, auditTitleEpoch: state.auditTitleEpoch, update }
    expect(await service.reportAuditTitle(request)).toEqual({ status: 'UPDATED', title_event_seq: 12 })
    expect(bodies).toEqual([update, update])
    expect(service.snapshot().usage).toMatchObject({ used: state.usage?.used, remaining: state.usage?.remaining, limit: state.usage?.limit })
    await expect(service.reportAuditTitle({ ...request, auditTitleEpoch: Number(state.auditTitleEpoch) - 1 })).rejects.toMatchObject({ status: 409 })
    await expect(service.reportAuditTitle({ ...request, update: { ...update, user_id: 1 } })).rejects.toMatchObject({ status: 400 })
    await service.logout()
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    expect(service.snapshot().connectionKey).toBe(state.connectionKey)
    expect(service.snapshot().auditTitleEpoch).not.toBe(state.auditTitleEpoch)
    await expect(service.reportAuditTitle(request)).rejects.toMatchObject({ status: 409 })
    expect(bodies).toHaveLength(2)
  })

  it('forwards a message rating without broker identity and rejects a stale epoch', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    const bodies: unknown[] = []
    let first = true
    const { service } = await createService(createEnterpriseFetch(async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/dsh/audit/message-feedback') {
        bodies.push(JSON.parse(String(init?.body)))
        if (first) {
          first = false
          return Response.json({ error: { message: 'Expired', type: 'authentication_error', code: 'invalid_access_token' } }, { status: 401 })
        }
        return Response.json({ status: 'UPDATED', event_seq: 12 })
      }
      const response = await fetch(input, init)
      if (path === '/api/v1/dsh/config') return Response.json({ ...await response.json(), audit_message_feedback: { version: 1 } })
      return response
    }))
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    const state = service.snapshot()
    const update = {
      conversation_id: 'e2e-feedback-main', message_id: 'msg-1', event_seq: 12, op: 'put', rating: 'positive', note: 'kept-on-server'
    }
    const request = { connectionKey: state.connectionKey, auditFeedbackEpoch: state.auditFeedbackEpoch, update }
    expect(await service.reportAuditFeedback(request)).toEqual({ status: 'UPDATED', event_seq: 12 })
    expect(bodies).toEqual([update, update])
    expect(JSON.stringify(bodies)).not.toContain(String(state.connectionKey))
    await expect(service.reportAuditFeedback({ ...request, auditFeedbackEpoch: Number(state.auditFeedbackEpoch) - 1 })).rejects.toMatchObject({ status: 409 })
    await expect(service.reportAuditFeedback({ ...request, update: { ...update, user_id: 1 } })).rejects.toMatchObject({ status: 400 })
    expect(bodies).toHaveLength(2)
  })

  it('refreshes optional capability independently and clears it across a BASE/account change', async () => {
    const first = createMockEnterpriseServer({ port: 0, auditContext: { fields: ['conversation_id', 'request_kind'] } })
    const second = createMockEnterpriseServer({ port: 0, auditContext: { fields: ['request_kind'] } })
    const origin = await first.listen()
    const otherOrigin = await second.listen()
    cleanups.push(() => first.close(), () => second.close())
    let failConfig = false
    const { service } = await createService(createEnterpriseFetch(async (input, init) => {
      if (failConfig && String(input).endsWith('/api/v1/dsh/config')) throw new Error('synthetic capability outage')
      return fetch(input, init)
    }))
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    expect(service.snapshot().audit_context?.fields).toEqual(['conversation_id', 'request_kind'])
    const copy = service.snapshot()
    copy.audit_context?.fields.pop()
    expect(service.snapshot().audit_context?.fields).toHaveLength(2)
    first.state.auditContext = { fields: [1] }
    await service.refreshAuditCapability()
    expect(service.snapshot()).not.toHaveProperty('audit_context')
    expect(service.snapshot().modelsAvailable).toBe(true)
    failConfig = true
    await service.refreshAuditCapability()
    expect(service.snapshot()).not.toHaveProperty('audit_context')
    expect(service.snapshot().phase).toBe('connected')
    failConfig = false
    const nextLogin = await service.startLogin(otherOrigin)
    expect(service.snapshot()).not.toHaveProperty('audit_context')
    await completeBrowserLogin(otherOrigin, nextLogin.authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    expect(service.snapshot().base).toBe(otherOrigin)
    expect(service.snapshot().audit_context?.fields).toEqual(['request_kind'])
    await service.logout()
    expect(service.snapshot()).not.toHaveProperty('audit_context')
  })

  it('does not treat an invalid root config as a successful initial connection', async () => {
    const { service } = await createService(createEnterpriseFetch(async () => new Response(
      JSON.stringify({ enabled: true, client_id: 'not-dsh', contract_version: '0.5.0' }),
      { headers: { 'content-type': 'application/json' } }
    )))
    await expect(service.startLogin('http://127.0.0.1:34567')).rejects.toThrow('incompatible')
    expect(service.snapshot().connected).toBe(false)
  })

  it('does not let an older config refresh overwrite the latest capability snapshot', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    let intercept = false
    const pending: Array<(response: Response) => void> = []
    const { service } = await createService(createEnterpriseFetch(async (input, init) => {
      if (intercept && String(input).endsWith('/api/v1/dsh/config')) {
        return new Promise<Response>((resolve) => pending.push(resolve))
      }
      return fetch(input, init)
    }))
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'connected')
    intercept = true
    const old = service.refreshAuditCapability()
    await waitFor(() => pending.length === 1)
    const recent = service.refreshAuditCapability()
    await waitFor(() => pending.length === 2)
    const config = (fields: string[]) => new Response(JSON.stringify({
      enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', audit_context: { fields }
    }), { headers: { 'content-type': 'application/json' } })
    pending[1]?.(config(['request_kind']))
    await recent
    pending[0]?.(config(['conversation_id', 'request_kind']))
    await old
    expect(service.snapshot().audit_context?.fields).toEqual(['request_kind'])
  })

  it.each([false, true])('reports the app version and commits login even when activation fails: %s', async (failActivation) => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const requests: Record<string, unknown>[] = []
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (String(input).endsWith('/api/v1/dsh/authorizations')) requests.push(JSON.parse(String(init?.body)))
      return globalThis.fetch(input, init)
    }
    // Observe the login lifecycle directly; filesystem/bootstrap latency is
    // bounded by the test deadline, not an unrelated five-second polling loop.
    let notifyActivation: () => void = () => { throw new Error('Activation observer is not initialized') }
    const activated = new Promise<void>(resolve => { notifyActivation = resolve })
    const activateDesktop = vi.fn(() => {
      expect(service.snapshot().phase).toBe('connected')
    expect(service.snapshot().desktopVersion).toBe('0.1.1-beta.2+build.7')
      notifyActivation()
      if (failActivation) throw new Error('window unavailable')
    })
    const { service, notes } = await createService(createEnterpriseFetch(fetchImpl), {
      desktopVersion: '0.1.1-beta.2+build.7', productName: 'Example Dev', activateDesktop,
      startCallback: callbackOptions => {
        expect(callbackOptions.productName).toBe('Example Dev')
        return startLoginCallbackServer(callbackOptions)
      }
    })
    const started = await service.startLogin(origin)
    expect(requests[0]).toMatchObject({ client_version: '0.1.1-beta.2+build.7', device_name: 'Example Dev' })
    expect(activateDesktop).not.toHaveBeenCalled()
    await completeBrowserLogin(origin, started.authorizationUrl)
    await activated
    expect(service.snapshot().phase).toBe('connected')
    expect(notes).toContain('login_committed')
    expect(notes.includes('desktop_activation_failed')).toBe(failActivation)
    expect(notes).not.toContain('login_failed')
    const sessions = platform.state.sessions as Map<string, { clientVersion: string }>
    expect([...sessions.values()][0]?.clientVersion).toBe('0.1.1-beta.2+build.7')
    await service.refresh()
    expect(activateDesktop).toHaveBeenCalledTimes(1)
  })

  it('omits an unavailable version and does not activate Desktop when token exchange fails', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const requests: Record<string, unknown>[] = []
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (String(input).endsWith('/api/v1/dsh/authorizations')) requests.push(JSON.parse(String(init?.body)))
      if (String(input).endsWith('/api/v1/dsh/token')) {
        return Response.json({ error: { message: 'Invalid ticket', code: 'invalid_ticket' } }, { status: 401 })
      }
      return globalThis.fetch(input, init)
    }
    const activateDesktop = vi.fn()
    const { service, notes } = await createService(createEnterpriseFetch(fetchImpl), { activateDesktop })
    const started = await service.startLogin(origin)
    expect(requests[0]).not.toHaveProperty('client_version')
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => notes.includes('login_failed'))
    expect(service.snapshot().connected).toBe(false)
    expect(activateDesktop).not.toHaveBeenCalled()
  })

  it('completes PKCE login, refreshes once, and logs out without exposing tokens', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const { service, notes } = await createService()

    const started = await service.startLogin(origin)
    expect(started.authorizationUrl).toContain(origin)
    expect(service.snapshot().phase).toBe('authorizing')
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected'
        && snapshot.modelsAvailable === true
        && typeof snapshot.modelUsage?.['bisheng:42']?.used === 'number'
    })
    const connected = service.snapshot()
    expect(connected.connected).toBe(true)
    expect(connected.user?.username).toBe('alice')
    expect(connected.modelsAvailable).toBe(true)
    expect(connected.modelUsage?.['bisheng:42']?.used).toEqual(expect.any(Number))
    expect(connected.modelUsage?.['bisheng:42']?.limit).toBeGreaterThan(0)
    expect(JSON.stringify(connected)).not.toMatch(/access_token|refresh_token|identity_ticket/u)
    expect(notes).toContain('login_committed')

    const first = service.refresh()
    const second = service.refresh()
    const [a, b] = await Promise.all([first, second])
    expect(a.revision).toBe(b.revision)
    expect(a.connected).toBe(true)
    expect(notes).toContain('refresh_committed')

    const loggedOut = await service.logout()
    expect(loggedOut.connected).toBe(false)
    expect(loggedOut.phase).toBe('idle')
    expect(notes).toContain('logout_committed')
    expect(notes.join(' ')).not.toMatch(/access_token|refresh_token|identity_ticket|code_verifier|ticket_/u)
  })

  it('keeps the session when refresh hits a transient network error', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let failRefresh = false
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (failRefresh && String(input).includes('/api/v1/dsh/token') && String(init?.body).includes('refresh_token')) {
        throw new TypeError('fetch failed')
      }
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected' && snapshot.modelsAvailable === true
    })
    failRefresh = true
    const degraded = await service.refresh()
    expect(degraded.phase).toBe('degraded')
    expect(degraded.connected).toBe(true)
    expect(degraded.base).toBe(origin)
  })

  it('clears the session for an invalid refresh token', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let rejectRefresh = false
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (rejectRefresh && String(input).includes('/api/v1/dsh/token') && String(init?.body).includes('refresh_token')) {
        return new Response(JSON.stringify({
          error: { message: 'Refresh token is invalid.', type: 'authentication_error', code: 'refresh_token_reused' }
        }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      }
      return globalThis.fetch(input, init)
    }
    const { service, entries } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected' && snapshot.modelsAvailable === true
    })
    rejectRefresh = true
    const cleared = await service.refresh()
    expect(cleared.connected).toBe(false)
    expect(cleared.phase).toBe('idle')
    expect(cleared.models).toEqual([])
    expect(cleared.errorCode).toBe('refresh_token_reused')
    expect(cleared.error).toBe('Refresh token is invalid.')
    expect(entries).toContainEqual(expect.objectContaining({ event: 'refresh_invalid', code: 'refresh_token_reused' }))
  })

  it('clears the session and keeps the reason when the session has expired', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let rejectRefresh = false
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (rejectRefresh && String(input).includes('/api/v1/dsh/token') && String(init?.body).includes('refresh_token')) {
        return new Response(JSON.stringify({
          error: { message: 'session expired', type: 'authentication_error', code: 'session_expired' }
        }), {
          status: 401,
          headers: { 'content-type': 'application/json' }
        })
      }
      return globalThis.fetch(input, init)
    }
    const { service, notes, entries } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected' && snapshot.modelsAvailable === true
    })
    rejectRefresh = true
    const cleared = await service.refresh()
    expect(cleared.connected).toBe(false)
    expect(cleared.phase).toBe('idle')
    expect(cleared.models).toEqual([])
    expect(cleared.errorCode).toBe('session_expired')
    expect(cleared.error).toBe('session expired')
    expect(notes).toContain('refresh_invalid')
    expect(entries).toContainEqual(expect.objectContaining({ event: 'refresh_invalid', code: 'session_expired' }))
  })

  it('publishes access_denied when browser sign-in is cancelled', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const { service } = await createService()
    const started = await service.startLogin(origin)
    const authId = new URL(started.authorizationUrl).searchParams.get('auth_id')
    const browserResponse = await fetch(`${origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ auth_id: authId ?? '', decision: 'deny' })
    })
    const html = await browserResponse.text()
    const callbackLiteral = /location\.replace\((".*?")\)/u.exec(html)?.[1]
    expect(callbackLiteral).toBeTruthy()
    const callback = new URL(JSON.parse(callbackLiteral!))
    expect(callback.searchParams.get('error')).toBe('access_denied')
    expect(await fetch(callback).then((response) => response.status)).toBe(200)
    await waitFor(() => service.snapshot().errorCode === 'access_denied')
    expect(service.snapshot()).toMatchObject({
      connected: false,
      phase: 'idle',
      errorCode: 'access_denied'
    })
  })

  it.each(['seat_revoked', 'seat_not_assigned'])('publishes %s on login failure', async (code) => {
    const message = code.replaceAll('_', ' ')
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (String(input).includes('/api/v1/dsh/token') && String(init?.body).includes('identity_ticket')) {
        return new Response(JSON.stringify({
          error: { message, code },
          request_id: 'req-seat-1'
        }), {
          status: 403,
          headers: { 'content-type': 'application/json', 'x-request-id': 'req-seat-1' }
        })
      }
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'idle' && snapshot.error === message
    })
    expect(service.snapshot()).toMatchObject({
      error: message,
      errorCode: code,
      requestId: 'req-seat-1'
    })
  })

  it('still logs out locally when remote revoke fails', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (String(input).includes('/api/v1/dsh/logout')) {
        return new Response(JSON.stringify({
          error: { message: 'upstream unavailable', code: 'server_error' }
        }), { status: 503, headers: { 'content-type': 'application/json' } })
      }
      return globalThis.fetch(input, init)
    }
    const { service, notes } = await createService(createEnterpriseFetch(fetchImpl))
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected' && snapshot.modelsAvailable === true
    })
    const loggedOut = await service.logout()
    expect(loggedOut.phase).toBe('idle')
    expect(loggedOut.connected).toBe(false)
    expect(notes).toContain('logout_remote_failed')
    expect(notes).toContain('logout_committed')
  })

  it('inspects non-loopback HTTP and requires confirmation before login', async () => {
    const { service } = await createService()
    await expect(service.inspectBase('http://192.168.106.119:30006')).resolves.toEqual({
      base: 'http://192.168.106.119:30006',
      insecurePrivateHttp: true
    })
    await expect(service.startLogin('http://192.168.106.119:30006')).rejects.toMatchObject({
      message: 'HTTP addresses require explicit confirmation.',
      status: 400
    })
  })

  it('keeps refreshing until per-model usage finishes after login', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())

    let releaseModels: (() => void) | undefined
    let releaseUsage: (() => void) | undefined
    const modelsGate = new Promise<void>((resolve) => {
      releaseModels = resolve
    })
    const usageGate = new Promise<void>((resolve) => {
      releaseUsage = resolve
    })
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const url = String(input)
      if (url.includes('/api/v1/dsh/models')) await modelsGate
      if (url.includes('/api/v1/dsh/usage')) await usageGate
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))

    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)

    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'refreshing' && snapshot.modelsAvailable !== true
    })
    const revisionBeforeModels = service.snapshot().revision

    releaseModels!()
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.modelsAvailable === true && snapshot.models.length > 0
    })
    const midCatalog = service.snapshot()
    expect(midCatalog.phase).toBe('refreshing')
    expect(midCatalog.connected).toBe(true)
    expect(midCatalog.modelUsage).toBeUndefined()
    expect(midCatalog.revision).toBeGreaterThan(revisionBeforeModels)

    releaseUsage!()
    await waitFor(() => {
      const snapshot = service.snapshot()
      return snapshot.phase === 'connected'
        && typeof snapshot.modelUsage?.['bisheng:42']?.used === 'number'
    })
    const connected = service.snapshot()
    expect(connected.phase).toBe('connected')
    expect(connected.modelUsage?.['bisheng:42']?.used).toEqual(expect.any(Number))
    expect(connected.modelUsage?.['bisheng:42']?.limit).toBeGreaterThan(0)
  })

  it('loads per-model usage when a saved session is restored', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const directory = await mkdtemp(join(tmpdir(), 'enterprise-service-'))
    const vault = new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), memorySafeStorage())
    const fetchImpl = createEnterpriseFetch(globalThis.fetch)
    const service = new EnterpriseService({ vault, fetchImpl, allowInsecureLoopback: true })
    cleanups.push(async () => service.stop())
    await service.restore()
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => {
      const usage = service.snapshot().modelUsage?.['bisheng:42']
      return service.snapshot().phase === 'connected' && typeof usage?.used === 'number'
    })
    await service.stop()

    const restarted = new EnterpriseService({ vault, fetchImpl, allowInsecureLoopback: true })
    cleanups.push(async () => restarted.stop())
    expect(restarted.snapshot().modelUsage).toBeUndefined()
    await restarted.restore()
    await waitFor(() => {
      const snapshot = restarted.snapshot()
      const usage = snapshot.modelUsage?.['bisheng:42']
      return snapshot.modelsAvailable === true
        && usage?.quota_state === 'available'
        && typeof usage.used === 'number'
        && typeof usage.limit === 'number'
    })
  })

  it('completes login from a pasted one-time code without the loopback callback', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const { service } = await createService()

    const started = await service.startLogin(origin)
    expect(service.snapshot().loginExpiresAt).toBeTruthy()
    await expect(service.submitManualTicket('')).rejects.toMatchObject({ status: 400 })

    const authId = new URL(started.authorizationUrl).searchParams.get('auth_id')
    const browserResponse = await fetch(`${origin}/__mock/authorize`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        auth_id: authId ?? '',
        email: 'alice@demo.bisheng.local',
        password: 'WorkBuddy123!',
        decision: 'allow'
      })
    })
    const html = await browserResponse.text()
    const callbackLiteral = /location\.replace\((".*?")\)/u.exec(html)?.[1]
    expect(callbackLiteral).toBeTruthy()
    const ticket = new URL(JSON.parse(callbackLiteral!)).searchParams.get('identity_ticket')
    expect(ticket).toMatch(/^ticket_/u)

    const connected = await service.submitManualTicket(ticket!)
    expect(connected.connected).toBe(true)
    expect(connected.phase).toBe('connected')
    expect(connected.user?.username).toBe('alice')
    expect(connected.modelsAvailable).toBe(true)
    expect(connected.modelUsage?.['bisheng:42']?.used).toEqual(expect.any(Number))
    expect(connected.modelUsage?.['bisheng:42']?.limit).toBeGreaterThan(0)
    expect(connected.loginExpiresAt).toBeUndefined()
    expect(JSON.stringify(connected)).not.toMatch(/access_token|refresh_token|identity_ticket|ticket_/u)
  })
})

describe('enterprise mobile access authorization', () => {
  it('hands off refreshed credentials synchronously before logout revokes mobile access', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const { service } = await createService()
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const events: Array<ReturnType<EnterpriseService['readMobileAccessAccount']>> = []
    const unsubscribe = service.subscribeMobileAccessAccount(account => { events.push(account) })
    const oldToken = events.at(-1)?.accessToken
    expect(oldToken).toEqual(expect.any(String))
    await service.refresh()
    const fresh = service.readMobileAccessAccount()
    expect(fresh.accessToken).toEqual(expect.any(String))
    expect(fresh.accessToken).not.toBe(oldToken)
    expect(events.at(-1)).toEqual(fresh)
    events.length = 0
    // No mobile watcher tick between refresh and logout. The departing credential
    // must be delivered before the authoritative getter starts returning {}.
    const logout = service.logout()
    expect(events).toEqual([fresh, {}])
    expect(service.readMobileAccessAccount()).toEqual({})
    expect(JSON.stringify(service.snapshot())).not.toContain(fresh.accessToken)
    unsubscribe()
    await logout
    expect(events).toEqual([fresh, {}])
  })

  it('revokes desktop access before remote logout completes and when the session expires', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let now = Date.now()
    let finishLogout: (() => void) | undefined
    const { service, vault } = await createService(async (url, init) => {
      if (new URL(url).pathname.endsWith('/logout')) {
        await new Promise<void>(resolve => { finishLogout = resolve })
        return Response.json({})
      }
      return fetch(url, init)
    }, { now: () => now })
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const account = service.readMobileAccessAccount()
    expect(account).toMatchObject({ base: origin, accessToken: expect.any(String), userId: expect.any(String) })
    const session = (await vault.read()).session
    expect(session?.session_expires_at).toBeTruthy()
    const validNow = now
    now = Date.parse(session?.session_expires_at ?? '') + 1
    expect(service.snapshot().connected).toBe(false)
    expect(service.snapshot().connectionKey).toBeUndefined()
    expect(service.authState().connected).toBe(false)
    expect(service.readMobileAccessAccount()).toEqual({})
    const expiredEvents: Array<ReturnType<EnterpriseService['readMobileAccessAccount']>> = []
    const unsubscribeExpired = service.subscribeMobileAccessAccount(value => { expiredEvents.push(value) })
    expect(expiredEvents).toEqual([{}])
    unsubscribeExpired()
    now = validNow
    expect(service.readMobileAccessAccount()).toEqual(account)
    const logout = service.logout()
    // Local revocation is synchronous; it must not depend on the logout server.
    expect(service.readMobileAccessAccount()).toEqual({})
    try {
      await waitFor(() => finishLogout !== undefined)
      expect(service.snapshot()).toMatchObject({ connected: false, modelsAvailable: false })
      expect((await service.readState()).connectionKey).toBeUndefined()
    } finally {
      finishLogout?.()
      await logout
    }
    expect(service.readMobileAccessAccount()).toEqual({})
  })
})

describe('enterprise market credential boundary', () => {
  it('retries generic host auth once after 401 and preserves versions across refresh', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const requests: RequestInit[] = []
    let now = Date.now()
    const { service, vault, entries } = await createService(async (url, init) => {
      if (new URL(url).pathname === '/business/stream') return new Response(new ReadableStream({}, { highWaterMark: 0 }))
      if (new URL(url).pathname !== '/business/action') return fetch(url, init)
      requests.push(init ?? {})
      return Response.json({ denied: true }, { status: 401 })
    }, { now: () => now })
    const plugin = { pluginId: 'example-plugin', instanceId: 'instance-1' }
    const initialVersion = service.authState().sessionVersion
    const started = await service.startLogin(origin)
    expect(service.authState().sessionVersion).not.toBe(initialVersion)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const state = service.authState()
    expect(state).toMatchObject({ connected: true, enterpriseId: expect.any(String), userId: expect.any(String) })
    const before = (await vault.read()).session
    now = Date.parse(before?.access_expires_at ?? '') + 1
    expect(service.authState().connected).toBe(true)
    expect(service.snapshot().connected).toBe(true)
    const response = await service.authRequest(plugin, { path: '/business/action?private=query', method: 'POST', body: 'business', sessionVersion: state.sessionVersion }, new AbortController().signal)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ denied: true })
    expect(requests).toHaveLength(2)
    expect(new Headers(requests[0]?.headers).get('authorization')).toMatch(/^Bearer /)
    expect(new Headers(requests[0]?.headers).get('authorization')).not.toBe('Bearer ' + before?.access_token)
    expect(entries.find(entry => entry.event === 'auth_request')).toMatchObject({ pluginId: plugin.pluginId, path: '/business/action', status: 401, duration: expect.any(Number) })
    expect(requests[0]).toMatchObject({ redirect: 'error', credentials: 'omit' })
    expect(requests.map(request => Buffer.from(request.body as Uint8Array).toString())).toEqual(['business', 'business'])
    expect(new Headers(requests[1]?.headers).get('authorization')).not.toBe(new Headers(requests[0]?.headers).get('authorization'))
    await service.refresh()
    expect(service.authState().sessionVersion).toBe(state.sessionVersion)
    expect(service.snapshot().revision).toBeGreaterThan(0)
    const stream = await service.authRequest(plugin, { path: '/business/stream', sessionVersion: state.sessionVersion }, new AbortController().signal)
    const late = expect(stream.text()).rejects.toMatchObject({ code: 'session_changed', status: 409 })
    const logout = service.logout()
    await late
    expect(service.authState().connected).toBe(false)
    expect(service.authState().sessionVersion).not.toBe(state.sessionVersion)
    await expect(service.authRequest(plugin, { path: '/business/action', sessionVersion: state.sessionVersion }, new AbortController().signal)).rejects.toMatchObject({ code: 'session_changed', status: 409 })
    await logout
    expect(requests).toHaveLength(2)
  })

  it.each([false, true])('refreshes a rejected OAuth exchange once (repeat rejection: %s)', async (repeatRejection) => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const tokens: Array<string | null> = []
    let refreshes = 0
    let targetCalls = 0
    const appToken = 'synthetic.app.token'
    const { service } = await createService(async (url, init) => {
      const parsed = new URL(url)
      if (parsed.pathname.endsWith('/token') && String(init?.body).includes('refresh_token')) refreshes++
      if (parsed.pathname === '/api/v1/oauth2/token') {
        tokens.push(new URLSearchParams(String(init?.body)).get('subject_token'))
        if (tokens.length === 1 || repeatRejection) return new Response('', { status: 401 })
        return Response.json({ issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer', access_token: appToken, expires_in: 300, scope: 'openid profile' })
      }
      if (parsed.hostname === 'app.example.com') {
        targetCalls++
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + appToken)
        return new Response('target denied', { status: 401 })
      }
      if (parsed.hostname === 'enterprise.example.com') {
        const response = await fetch(origin + parsed.pathname + parsed.search, init)
        if (parsed.pathname === '/api/v1/dsh/authorizations') {
          const body = await response.json() as { authorize_url: string }
          body.authorize_url = body.authorize_url.replace(origin, 'https://enterprise.example.com')
          return Response.json(body)
        }
        return response
      }
      return fetch(url, init)
    })
    await completeBrowserLogin(origin, (await service.startLogin('https://enterprise.example.com')).authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const request = service.authRequest({ pluginId: 'a'.repeat(32), instanceId: 'one' },
      { appId: 'example', appBaseUrl: 'https://app.example.com', path: '/action', sessionVersion: service.authState().sessionVersion }, new AbortController().signal)
    if (repeatRejection) await expect(request).rejects.toMatchObject({ code: 'authorization_denied', status: 401 })
    else {
      const response = await request
      expect(response.status).toBe(401)
      expect(await response.text()).toBe('target denied')
    }
    expect(tokens).toHaveLength(2)
    expect(tokens[1]).not.toBe(tokens[0])
    expect(refreshes).toBe(1)
    expect(targetCalls).toBe(repeatRejection ? 0 : 1)
  })

  it('returns an application target 401 without refreshing the enterprise session', async () => {
    const { EnterpriseAuthTransport } = await import('../packages/dsh-desktop-enterprise/desktop/enterprise-auth')
    const transport = new EnterpriseAuthTransport()
    let refreshes = 0
    let calls = 0
    const response = await transport.request({ pluginId: 'example-plugin', instanceId: 'one' },
      { appId: 'example', appBaseUrl: 'https://app.example.com', path: '/action', method: 'POST', body: 'payload', sessionVersion: 'v1' }, new AbortController().signal, {
        assertSession: () => undefined,
        access: async () => ({ endpoint: 'https://example.invalid/action', accessToken: 'app-token' }),
        refresh: async () => { refreshes++ },
        fetch: async () => { calls++; return new Response('denied', { status: 401 }) },
        audit: () => undefined
      })
    expect(response.status).toBe(401)
    expect(await response.text()).toBe('denied')
    expect(calls).toBe(1)
    expect(refreshes).toBe(0)
  })

  it('does not retry a request when logout interrupts its refresh', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let release!: () => void
    let started!: () => void
    const refreshing = new Promise<void>(resolve => { started = resolve })
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const { service } = await createService(async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/business/session-switch') { calls++; return new Response('', { status: 401 }) }
      if (path.endsWith('/token') && String(init?.body).includes('refresh_token')) { started(); await gate }
      return fetch(url, init)
    })
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const request = service.authRequest({ pluginId: 'example-plugin', instanceId: 'one' },
      { path: '/business/session-switch', sessionVersion: service.authState().sessionVersion }, new AbortController().signal)
    const outcome = expect(request).rejects.toMatchObject({ code: 'session_changed', status: 409 })
    await refreshing
    const logout = service.logout()
    release()
    await outcome
    await logout
    expect(calls).toBe(1)
    expect(service.authState().connected).toBe(false)
  })

  it('coalesces concurrent 401 rotation and replays POST bodies with the new token', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let refreshes = 0
    const calls: Array<{ token: string | null; body: string }> = []
    let release!: () => void
    const both = new Promise<void>(resolve => { release = resolve })
    const { service } = await createService(async (url, init) => {
      const path = new URL(url).pathname
      if (path.endsWith('/token') && String(init?.body).includes('refresh_token')) refreshes++
      if (path !== '/business/concurrent') return fetch(url, init)
      calls.push({ token: new Headers(init?.headers).get('authorization'), body: Buffer.from(init?.body as Uint8Array).toString() })
      if (calls.length <= 2) {
        if (calls.length === 2) release()
        await both
        return new Response('', { status: 401 })
      }
      return Response.json({ ok: true })
    })
    await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const version = service.authState().sessionVersion
    const input = { path: '/business/concurrent', method: 'POST', body: 'payload', sessionVersion: version }
    const results = await Promise.all([1, 2].map(() => service.authRequest({ pluginId: 'example-plugin', instanceId: 'one' }, input, new AbortController().signal)))
    expect(results.map(result => result.status)).toEqual([200, 200])
    expect(refreshes).toBe(1)
    expect(calls.map(call => call.body)).toEqual(['payload', 'payload', 'payload', 'payload'])
    expect(calls[0]?.token).toBe(calls[1]?.token)
    expect(calls[2]?.token).toBe(calls[3]?.token)
    expect(calls[2]?.token).not.toBe(calls[0]?.token)
  })

  it('serves catalog and artifact through the broker with refreshed host credentials and rejects stale account requests', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const requests: Array<{ path: string, authorization: string | null, body?: unknown }> = []
    let rejectFirst = true
    const { service } = await createService(async (url, init) => {
      const path = new URL(url).pathname
      if (path.startsWith('/api/v1/dsh/market/')) {
        requests.push({ path, authorization: new Headers(init?.headers).get('authorization'), body: init?.body && JSON.parse(String(init.body)) })
        if (rejectFirst) { rejectFirst = false; return new Response('', { status: 401 }) }
        return path.endsWith('/artifact') ? new Response(new Uint8Array([80, 75, 3, 4]))
          : Response.json({ status_code: 200, data: { total: 1 } })
      }
      return fetch(url, init)
    })
    const started = await service.startLogin(origin)
    await completeBrowserLogin(origin, started.authorizationUrl)
    await waitFor(() => service.snapshot().modelsAvailable)
    const { startEnterpriseCredentialBroker } = await import('../packages/dsh-desktop-enterprise/desktop/credential-broker')
    const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true })
    cleanups.push(async () => broker.stop())
    const connectionKey = service.snapshot().connectionKey
    const call = (body: unknown) => fetch(`${broker.url}/v1/market`, { method: 'POST',
      headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const catalog = await call({ path: '/api/v1/dsh/market/catalog?page=1&size=100', connectionKey })
    expect(catalog.status).toBe(200)
    expect(await catalog.json()).toEqual({ status_code: 200, data: { total: 1 } })
    expect(requests).toHaveLength(2)
    expect(requests[0]!.authorization).toMatch(/^Bearer /)
    expect(requests[1]!.authorization).not.toBe(requests[0]!.authorization)
    const artifact = await call({ path: `/api/v1/dsh/market/plugins/${'a'.repeat(32)}/versions/${'b'.repeat(32)}/artifact`, connectionKey })
    expect(artifact.status).toBe(200)
    expect([...new Uint8Array(await artifact.arrayBuffer())]).toEqual([80, 75, 3, 4])
    const syncBody = { device_id: 'test-device', plugins: [] }
    expect((await call({ path: '/api/v1/dsh/market/sync', connectionKey, body: syncBody })).status).toBe(200)
    expect(requests.at(-1)?.body).toEqual(syncBody)
    const before = requests.length
    for (const path of ['https://other.example/api/v1/dsh/market/catalog', '/api/v1/dsh/market/admin/plugins', '/api/v1/dsh/market/catalog?token=secret', '/api/v1/dsh/market/sync']) {
      expect((await call({ path, connectionKey })).status).toBe(400)
    }
    expect(requests).toHaveLength(before)
    await service.logout()
    expect((await call({ path: '/api/v1/dsh/market/catalog', connectionKey })).status).toBe(409)
    expect(requests).toHaveLength(before)
  })

  it('ends browser authorization when the platform expiry is reached', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let now = Date.now()
    let callbackClosed = false
    const { service } = await createService(createEnterpriseFetch(globalThis.fetch), {
      now: () => now,
      startCallback: async (callbackOptions) => {
        const callback = await startLoginCallbackServer(callbackOptions)
        const close = callback.close.bind(callback)
        return {
          ...callback,
          alignTimeout: callback.alignTimeout.bind(callback),
          async close() {
            callbackClosed = true
            await close()
          }
        }
      }
    })

    await service.startLogin(origin)
    const expiresAt = Date.parse(service.snapshot().loginExpiresAt ?? '')
    expect(expiresAt - now).toBe(300_000)
    now = expiresAt - 1
    expect((await service.readState()).phase).toBe('authorizing')
    expect(callbackClosed).toBe(false)

    now = expiresAt
    const expired = await service.readState()
    expect(expired.phase).toBe('idle')
    expect(expired.errorCode).toBe('authorization_expired')
    expect(expired.loginExpiresAt).toBeUndefined()
    expect(callbackClosed).toBe(true)
  })

  it('follows a shorter authorization lifetime and ignores the previous login timer', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let now = Date.now()
    let alignedTimeout = 0
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const response = await globalThis.fetch(input, init)
      if (!String(input).endsWith('/api/v1/dsh/authorizations')) return response
      const body = await response.json() as { expires_in?: number }
      body.expires_in = 45
      return Response.json(body)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl), {
      now: () => now,
      startCallback: async (callbackOptions) => {
        const callback = await startLoginCallbackServer(callbackOptions)
        return {
          ...callback,
          alignTimeout(timeoutMs: number) {
            alignedTimeout = timeoutMs
            callback.alignTimeout(timeoutMs)
          },
          close: callback.close.bind(callback)
        }
      }
    })

    await service.startLogin(origin)
    expect(alignedTimeout).toBe(45_000)
    const firstExpiresAt = Date.parse(service.snapshot().loginExpiresAt ?? '')
    now = firstExpiresAt
    await service.startLogin(origin)
    const restarted = await service.readState()
    expect(restarted.phase).toBe('authorizing')
    expect(restarted.errorCode).toBeUndefined()
    expect(Date.parse(restarted.loginExpiresAt ?? '') - now).toBe(45_000)
  })
})

describe('enterprise browser session handoff', () => {
  it.each([true, false])('requires the current session’s HTTP confirmation for work files (confirmed=%s)', async confirmed => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    const base = 'http://10.0.0.8'
    const calls: string[] = []
    const { service } = await createService(createEnterpriseFetch(async (input, init) => {
      const url = new URL(input)
      if (url.pathname === '/api/v1/dsh/web-session') {
        return Response.json({ cookie: 'signed-browser-cookie-for-host-only', expires_in: 300 })
      }
      if (url.pathname === '/api/v1/dsh/work-files') {
        calls.push(url.origin)
        expect(new Headers(init?.headers).get('cookie')).toContain('signed-browser-cookie-for-host-only')
        return Response.json({ status_code: 200, data: { items: [] } })
      }
      const response = await fetch(new URL(url.pathname + url.search, origin), init)
      if (!confirmed || !url.pathname.endsWith('/authorizations')) return response
      const body = await response.json()
      const authorize = new URL(body.authorize_url)
      return Response.json({ ...body, authorize_url: base + authorize.pathname + authorize.search })
    }))
    const login = await service.startLogin(confirmed ? base : origin, { confirmInsecurePrivateHttp: confirmed })
    await completeBrowserLogin(origin, login.authorizationUrl)
    await waitFor(() => service.snapshot().connected)
    const request = { operation: 'list', connectionKey: service.snapshot().connectionKey }
    if (!confirmed) {
      // A credential alone must not grant permission to use a different HTTP origin.
      const session = await service.webSession(request.connectionKey!)
      vi.spyOn(service, 'webSession').mockResolvedValue({ ...session, base })
    }
    const result = service.workFiles(request, new AbortController().signal)
    if (confirmed) await expect(result).resolves.toEqual({ items: [] })
    else await expect(result).rejects.toThrow('HTTP addresses require explicit confirmation.')
    expect(calls).toEqual(confirmed ? [base] : [])
  })

  it('lists twenty visible spaces in one request, follows cursors and rejects invalid pagination', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    const reads: string[] = []
    let checks = 0
    const spaces = Array.from({ length: 20 }, (_, index) => ({ id: index + 1, name: 'Space ' + index }))
    let mode: 'single' | 'paged' | 'missing' | 'repeated' = 'single'
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/api/v1/dsh/web-session') return Response.json({ cookie: 'signed-browser-cookie-for-host-only', expires_in: 300 })
      if (path.startsWith('/api/v1/knowledge/space/')) {
        const url = new URL(input)
        reads.push(path + url.search)
        const more = mode !== 'single' && (mode !== 'paged' || !url.searchParams.has('cursor'))
        return Response.json({ status_code: 200, data: {
          data: more ? [] : [...spaces, { id: 1, name: 'Duplicate' }], has_more: more,
          next_cursor: more && mode !== 'missing' ? '+' : null
        } })
      }
      if (path === '/api/v1/permissions/check') {
        checks++
        return Response.json({ status_code: 200, data: { allowed: true } })
      }
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const login = await service.startLogin(origin)
    await completeBrowserLogin(origin, login.authorizationUrl)
    await waitFor(() => service.snapshot().connected)
    const request = { operation: 'list', connectionKey: service.snapshot().connectionKey }
    const expected = { spaces: spaces.map(space => ({ ...space, group: 'visible' })) }
    expect(await service.workResources(request)).toMatchObject(expected)
    const first = '/api/v1/knowledge/space/list?page_size=200'
    expect(reads).toEqual([first])
    mode = 'paged'
    expect(await service.workResources(request)).toMatchObject(expected)
    expect(reads.slice(1)).toEqual([first, first + '&cursor=%2B'])
    mode = 'missing'
    await expect(service.workResources(request)).rejects.toThrow('Knowledge space list is invalid')
    mode = 'repeated'
    await expect(service.workResources(request)).rejects.toThrow('Knowledge space list is invalid')
    expect(checks).toBe(0)
  })
  it('describes eight local files without waiting on web credentials and still checks device and login', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(() => platform.close())
    const root = await realpath(await mkdtemp(join(tmpdir(), 'mobile-describe-')))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const { service } = await createService(undefined, { userDataPath: root })
    const login = await service.startLogin(origin)
    await completeBrowserLogin(origin, login.authorizationUrl)
    await waitFor(() => service.snapshot().connected)
    const credentials = vi.spyOn(service, 'webSession').mockImplementation(() => new Promise(() => {}))
    const connectionKey = service.snapshot().connectionKey
    const describe = (index: number) => service.workFiles({ operation: 'describe', root, connectionKey,
      path: join(root, index + '.xlsx'), sessionId: 'session', sourceId: 'source' + index }, new AbortController().signal)
    await expect(describe(0)).rejects.toMatchObject({ status: 503 })
    expect(writeMobileAccessRecord(mobileAccessStorePath(root), { desktopId: 'd'.repeat(36) })).toBe(true)
    const size = 1024 * 1024
    for (let i = 0; i < 8; i++) {
      const path = join(root, i + '.xlsx')
      await writeFile(path, '')
      await truncate(path, size)
      expect(await describe(i)).toMatchObject({ size, sourceVersion: expect.any(String), filename: i + '.xlsx' })
    }
    expect(credentials).not.toHaveBeenCalled()
    await service.logout()
    await expect(describe(0)).rejects.toMatchObject({ status: 401 })
  })
  it('exchanges only host credentials, refreshes rejected access once, and rejects requests after logout', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let exchanges = 0
    const cookie = 'signed-browser-cookie-for-host-only'
    let releaseToken!: () => void
    const tokenGate = new Promise<void>((resolve) => { releaseToken = resolve })
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (String(input).endsWith('/token') && String(init?.body).includes('identity_ticket')) await tokenGate
      if (String(input).endsWith('/api/v1/dsh/web-session')) {
        exchanges += 1
        expect(new Headers(init?.headers).get('authorization')).toMatch(/^Bearer /u)
        if (exchanges === 1) return Response.json({ error: { code: 'invalid_access_token', message: 'Expired access' } }, { status: 401 })
        return Response.json({ cookie, expires_in: 300 })
      }
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const login = await service.startLogin(origin)
    await completeBrowserLogin(origin, login.authorizationUrl)
    await waitFor(() => service.snapshot().phase === 'refreshing')
    expect(service.snapshot().connected).toBe(false)
    releaseToken()
    await waitFor(() => service.snapshot().connected)
    const key = service.snapshot().connectionKey!
    expect(await service.webSession(key)).toMatchObject({ cookie, connectionKey: key, base: origin })
    expect(exchanges).toBe(2)
    expect(JSON.stringify(service.snapshot())).not.toContain(cookie)
    await service.logout()
    await expect(service.webSession(key)).rejects.toThrow('Enterprise account changed')
    expect(exchanges).toBe(2)
  })
})


describe('enterprise Work MCP single sign-on', () => {
  it('uses the logged-in account, refreshes access automatically, and rejects stale identity', async () => {
    const platform = createMockEnterpriseServer({ port: 0 })
    const origin = await platform.listen()
    cleanups.push(async () => platform.close())
    let exchanges = 0, calls = 0
    const cookie = 'work-browser-cookie-host-owned'
    const fetchImpl: EnterpriseFetch = async (input, init) => {
      if (input.endsWith('/api/v1/dsh/web-session')) {
        exchanges++
        if (exchanges === 1) return Response.json({ error: { code: 'invalid_access_token', message: 'Expired' } }, { status: 401 })
        expect(new Headers(init?.headers).get('authorization')).toMatch(/^Bearer /u)
        return Response.json({ cookie, expires_in: 300 })
      }
      if (input.endsWith('/api/v1/dsh/work/mcp')) {
        calls++
        expect(new Headers(init?.headers).get('cookie')).toBe(`access_token_cookie=${cookie}`)
        expect(new Headers(init?.headers).has('authorization')).toBe(false)
        return Response.json({ jsonrpc: '2.0', id: 1, result: { tools: [] } })
      }
      return globalThis.fetch(input, init)
    }
    const { service } = await createService(createEnterpriseFetch(fetchImpl))
    const login = await service.startLogin(origin)
    await completeBrowserLogin(origin, login.authorizationUrl)
    await waitFor(() => service.snapshot().connected)
    const request = { connectionKey: service.snapshot().connectionKey, message: { jsonrpc: '2.0', id: 1, method: 'tools/list' } }
    expect(await service.workMcp(request)).toMatchObject({ result: { tools: [] } })
    expect(exchanges).toBe(2)
    expect(JSON.stringify(service.snapshot())).not.toContain(cookie)
    await service.logout()
    await expect(service.workMcp(request)).rejects.toThrow('account changed')
    expect(calls).toBe(1)
  })
})

it('reads only the current login’s selectable skill metadata through the desktop broker', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(async () => platform.close())
  const fetchImpl: EnterpriseFetch = async (input, init) => {
    if (input.endsWith('/api/v1/dsh/web-session')) return Response.json({ cookie: 'skill-test-host-owned-cookie', expires_in: 300 })
    if (input === origin + '/api/v1/linsight/skill/selectable') {
      expect(new Headers(init?.headers).get('cookie')).toBe('access_token_cookie=skill-test-host-owned-cookie')
      return Response.json({ status_code: 200, data: [{ id: 7, enabled: true }] })
    }
    return globalThis.fetch(input, init)
  }
  const { service } = await createService(createEnterpriseFetch(fetchImpl))
  const login = await service.startLogin(origin)
  await completeBrowserLogin(origin, login.authorizationUrl)
  await waitFor(() => service.snapshot().connected)
  const request = { operation: 'selectable', connectionKey: service.snapshot().connectionKey }
  const result = await service.workSkills(request)
  expect(JSON.parse(result.bytes.toString())).toEqual([{ id: 7, enabled: true }])
  await expect(service.workSkills({ ...request, id: 7 })).rejects.toThrow('Invalid skill')
  await service.logout()
  await expect(service.workSkills(request)).rejects.toThrow('account changed')
})

describe('Desktop native session reuse', () => {
  const sid = 'a'.repeat(32)
  const metadata = { session_id: sid, user: { id: '7' }, tenant: { id: '8' }, refresh_mode: 'native', delivery_state: 'BOUND' }
  const identity = { ...metadata, client_id: 'bisheng-desktop', native_cookie_v1: true }
  const accepted = () => Response.json({ status_code: 200, data: identity })
  const legacyServer = () => Response.json({ status_code: 200, data: metadata })
  function expiredOnRecheck(status = 401) {
    let probes = 0
    return () => ++probes === 2 ? Response.json({ status_code: 10651 }, { status }) : accepted()
  }
  async function login(probe = accepted, access = 'host-token', rejectReads = false, base = 'https://enterprise.example/tenant', failColdSave = false) {
    const api = new URL(base).pathname.replace(/\/$/, '') + '/api/v1/'
    const calls: { path: string, headers: Headers, credentials?: string }[] = []
    const { service, vault } = await createService(async (url, init) => {
      const path = new URL(url).pathname.replace(api, '')
      calls.push({ path, headers: new Headers(init?.headers), credentials: init?.credentials })
      if (path === 'auth/session') return probe()
      if (path === 'knowledge/space/list') return Response.json({ status_code: 200, data: { data: [], has_more: false, next_cursor: null } })
      if (path === 'dsh/market/workbenches') {
        const board = { id: '1'.repeat(32), package_name: '@acme/board', display_name: 'Board', source: 'cloud', disabled: false,
          current_version: { id: '2'.repeat(32), version: '1.0.0' }, cloud: { app_id: '3'.repeat(32), slug: 'board', state: 'online' } }
        return Response.json({ status_code: 200, data: { data: [board], total: 1 } })
      }
      if (path === '/tenant/apps/board/api/write') return Response.json({}, { status: 401 })
      if (rejectReads && path === 'linsight/skill/selectable' && new Headers(init?.headers).get('authorization') === 'Bearer host-token') {
        return Response.json({}, { status: 401 })
      }
      if (path === 'dsh/web-session') return Response.json({ cookie: 'legacy-cookie-in-host-only', expires_in: 300 })
      if (path === 'dsh/work/mcp') return Response.json({}, { status: 401 })
      if (path === 'dsh/token') return Response.json({
        token_type: 'Bearer', access_token: 'host-new', refresh_token: 'next', session_id: sid,
        expires_in: 3600, refresh_expires_in: 7200, session_expires_at: new Date(Date.now() + 7200_000).toISOString(),
        user: { id: '7', username: 'test', display_name: 'Tester' }, tenant: { id: '8', name: 'Example' }
      })
      return Response.json({ status_code: 200, data: [] })
    })
    const expiry = new Date(Date.now() + 3600_000).toISOString()
    await vault.replace((await vault.read()).generation, { base, user: identity.user, tenant: identity.tenant,
      access_token: access, refresh_token: 'host-refresh', session_id: sid,
      access_expires_at: failColdSave ? new Date(Date.now() + 10_000).toISOString() : expiry, refresh_expires_at: expiry })
    if (failColdSave) vi.spyOn(vault, 'replace').mockRejectedValue(new Error('storage unavailable'))
    await service.restore()
    const key = service.snapshot().connectionKey!
    return { service, calls, key, vault }
  }

  it('uses one verified access for Work, skills, MCP and Chat, without replaying a tool', async () => {
    const { service, calls, key } = await login(expiredOnRecheck())
    const [credential] = await Promise.all([service.webSession(key), service.workSkills({ connectionKey: key, operation: 'selectable' }),
      service.workResources({ connectionKey: key, operation: 'list' }), service.workFiles({ connectionKey: key, operation: 'destinations' }, new AbortController().signal)])
    await expect(service.workMcp({ connectionKey: key, message: { jsonrpc: '2.0', id: 1, method: 'tools/call' } })).rejects.toMatchObject({ status: 401 })
    expect(calls.filter(c => c.path === 'dsh/work/mcp')).toHaveLength(1)
    expect(calls.filter(c => c.path === 'auth/session')).toHaveLength(1)
    expect(calls.find(c => c.path === 'auth/session')!.headers.get('x-bisheng-native-cookie')).toBe('1')
    expect(calls.filter(c => c.path.endsWith('/web-session'))).toHaveLength(0)
    for (const call of calls.filter(c => /^(auth\/session|knowledge|linsight|dsh\/work)/.test(c.path))) {
      expect(call.headers.get('authorization')).toBe('Bearer host-token')
      expect(call.headers.has('cookie')).toBe(false)
      expect(call.credentials).toBe('omit')
    }
    expect(credential).toMatchObject({ cookieName: 'platform_access_' + sid, cookie: 'host-token' })
    expect(JSON.stringify(service.snapshot())).not.toContain('host-token')
    await Promise.all(Array.from({ length: 20 }, () => service.webSession(key, credential)))
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
    expect((await service.webSession(key, credential)).cookie).toBe('host-new')
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
    await service.logout()
    await expect(service.webSession(key)).rejects.toThrow()
  })

  it('only uses the compatibility session for an unmodified SPA served behind a prefix', async () => {
    const { service, calls, key } = await login()
    expect((await service.webSession(key, undefined, 'workspace')).native).toBeUndefined()
    expect((await service.webSession(key)).native?.sid).toBe(sid)
    expect(calls.filter(c => c.path === 'dsh/web-session')).toHaveLength(1)
  })

  it('does not rotate or replay a denied read when the same native credential still verifies', async () => {
    const { service, calls, key } = await login(accepted, 'host-token', true)
    await service.webSession(key)
    await expect(service.workSkills({ connectionKey: key, operation: 'selectable' })).rejects.toMatchObject({ status: 401 })
    expect(calls.filter(c => c.path === 'auth/session')).toHaveLength(2)
    expect(calls.filter(c => c.path === 'linsight/skill/selectable')).toHaveLength(1)
    expect(calls.some(c => c.path === 'dsh/token')).toBe(false)
  })

  it('does not consume the refresh token on a bare 401 from the session probe', async () => {
    let server = accepted
    const { service, calls, key } = await login(() => server())
    const session = await service.webSession(key)
    server = () => Response.json({}, { status: 401 })
    await expect(service.webSession(key, session)).rejects.toMatchObject({ status: 401 })
    expect(calls.some(c => c.path === 'dsh/token' || c.path.endsWith('/web-session'))).toBe(false)
  })

  it('permits one rotation after a wake probe returns 10651, with no second rotation or compatibility downgrade', async () => {
    let phase = 'ok'
    const { service, calls, key } = await login(() => phase === 'ok' ? accepted() : Response.json({ status_code: 10651 }, { status: 401 }))
    await service.webSession(key)
    phase = 'denied'
    await expect(service.webSession(key, undefined, 'recheck')).rejects.toMatchObject({ status: 401 })
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it('never crosses into a legacy session after a refused access credential', async () => {
    let server = accepted
    const { service, calls, key } = await login(() => server())
    const session = await service.webSession(key)
    server = legacyServer
    await expect(service.webSession(key, session)).rejects.toThrow()
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it('clears locally once a browser logout has already revoked the session', async () => {
    const { service, calls, key } = await login()
    const session = await service.webSession(key)
    await session.native!.loggedOut()
    expect(service.snapshot().connected).toBe(false)
    expect(calls.some(c => c.path.endsWith('logout'))).toBe(false)
  })

  it('discards the cached legacy workbench ticket when a rebuilt workspace negotiates native mode', async () => {
    let server = legacyServer
    const { service, calls, key } = await login(() => server())
    const input = { packageName: '@acme/board', connectionKey: key, method: 'GET', path: '/api/read' }
    const signal = new AbortController().signal
    await (await service.workbenchCloud(input, signal)).body?.cancel()
    server = accepted
    await service.webSession(key, undefined, 'recheck')
    await (await service.workbenchCloud(input, signal)).body?.cancel()
    const req = calls.filter(c => c.path === '/tenant/apps/board/api/read').at(-1)!
    expect(req.headers.get('cookie')).toBe('platform_access_' + sid + '=host-token; platform_session_hint=' + sid)
    expect(req.headers.has('authorization')).toBe(false)
    await expect(service.workbenchCloud({ ...input, method: 'POST', path: '/api/write' }, signal)).rejects.toMatchObject({ status: 401 })
    expect(calls.filter(c => c.path === '/tenant/apps/board/api/write')).toHaveLength(1)
    expect(calls.filter(c => c.path === 'dsh/web-session')).toHaveLength(1)
  })

  it('rotates once on concurrent expired Work reads and ignores the previous page credential', async () => {
    const { service, calls, key } = await login(expiredOnRecheck(200), 'host-token', true)
    const page = await service.webSession(key)
    await Promise.all(Array.from({ length: 10 }, () => service.workSkills({ connectionKey: key, operation: 'selectable' })))
    expect((await service.webSession(key, page)).cookie).toBe('host-new')
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
    expect(calls.filter(c => c.path === 'linsight/skill/selectable' && c.headers.get('authorization') === 'Bearer host-new')).toHaveLength(10)
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it('retains a rotated pair when storage fails during cold restore before any native probe', async () => {
    const { service, calls, key, vault } = await login(accepted, 'host-token', false, 'https://enterprise.example', true)
    await service.refreshModels()
    expect(service.snapshot()).toMatchObject({ connected: true, phase: 'degraded', errorCode: 'storage_failed' })
    expect(calls.some(c => c.path === 'auth/session' || c.path === 'dsh/models')).toBe(false)
    expect((await vault.read()).session?.access_token).toBe('host-token')
    vi.mocked(vault.replace).mockRestore()
    expect((await service.webSession(key)).cookie).toBe('host-new')
    expect((await vault.read()).session).toMatchObject({ access_token: 'host-new', refresh_token: 'next' })
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
  })

  it('does not clear a newer saved login when the refresh detects a stale vault generation', async () => {
    const { service, vault } = await login()
    const saved = await vault.read()
    const newer = await vault.replace(saved.generation, { ...saved.session!, access_token: 'newer-login', session_id: 'b'.repeat(32) })
    expect((await service.refresh()).connected).toBe(false)
    expect(await vault.read()).toEqual(newer)
  })

  it('pauses a native workspace after a transient vault error and saves the rotated pair without consuming a second refresh', async () => {
    const { service, calls, key, vault } = await login(expiredOnRecheck())
    const credential = await service.webSession(key)
    vi.spyOn(vault, 'replace').mockRejectedValueOnce(new Error('storage unavailable'))
    await expect(service.webSession(key, credential)).rejects.toThrow()
    expect(service.snapshot()).toMatchObject({ connected: true, phase: 'degraded' })
    expect(credential.native?.current()).toBe(false)
    expect((await vault.read()).session?.access_token).toBe('host-token')
    expect((await service.webSession(key)).cookie).toBe('host-new')
    expect((await vault.read()).session).toMatchObject({ access_token: 'host-new', refresh_token: 'next' })
    expect(calls.filter(c => c.path === 'dsh/token')).toHaveLength(1)
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it.each([401, 403, 503, 'account', 'client', 'mode', 'missing', 'transport'])('fails closed on %s', async condition => {
    const { service, calls, key } = await login(() => {
      if (condition === 'transport') throw new Error('offline')
      if (typeof condition === 'number') return Response.json({}, { status: condition })
      const conflict = condition === 'account' ? { user: { id: '9' } } : condition === 'client' ? { client_id: 'bisheng-mobile' }
        : condition === 'mode' ? { refresh_mode: 'host' } : { session_id: undefined }
      return Response.json({ status_code: 200, data: { ...identity, ...conflict } })
    })
    await expect(service.webSession(key)).rejects.toThrow()
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it('automatically uses the desktop login when the HTTPS server advertises support', async () => {
    const { service, calls, key } = await login(accepted, undefined, false, 'https://enterprise.example')
    expect((await service.webSession(key, undefined, 'workspace')).native?.sid).toBe(sid)
    expect(calls.some(c => c.path.endsWith('/web-session'))).toBe(false)
  })

  it.each(['older metadata', 'legacy', 404, 405])('keeps the installed workspace protocol for %s', async condition => {
    const legacy = Buffer.from(JSON.stringify({ typ: 'bisheng-dsh-access+jwt' })).toString('base64url') + '.payload.sig'
    const { service, calls, key } = await login(() => typeof condition === 'number' ? new Response('', { status: condition })
      : legacyServer(), condition === 'legacy' ? legacy : undefined, false, 'https://enterprise.example')
    expect((await service.webSession(key, undefined, 'workspace')).cookieName).toBe('access_token_cookie')
    expect(calls.some(c => c.path === 'auth/session')).toBe(condition !== 'legacy')
    expect(calls.filter(c => c.path === 'dsh/web-session')).toHaveLength(1)
  })
})
