import { readFileSync } from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import vm from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { brokerChat } from '../packages/dsh-desktop-enterprise/model-transport.js'

const source = readFileSync(new URL('../packages/dsh-desktop-enterprise/index.js', import.meta.url), 'utf8')
const block = source.slice(source.indexOf('function startEnterpriseLlm('))
afterEach(() => vi.useRealTimers())

function fixture({ broker, policy, failRegister = false, failLog = false } = {}) {
  vi.useFakeTimers()
  const entries = []
  let adapterOptions
  const fetch = vi.fn(async () => ({}))
  const release = Object.assign(vi.fn(), { replace: vi.fn() })
  const registerAdapter = vi.fn(() => {
    if (failRegister) throw Object.assign(new Error('secret-token'), { code: 'REGISTER_FAILED', requestId: 'req-register' })
    return release
  })
  const requestBrokerJson = vi.fn().mockRejectedValue(Object.assign(new Error('secret-token'), { code: 'BROKER_FAILED', requestId: 'req-broker' }))
  const sync = () => ({ ingest() {}, dispose() {} })
  const start = vm.runInNewContext(block + '; startEnterpriseLlm', {
    AsyncLocalStorage, randomUUID, setTimeout, clearTimeout, AbortSignal,
    console: { info: (_prefix, value) => { if (failLog) throw new Error('log unavailable'); entries.push(JSON.parse(value)) } },
    disabledState: () => ({ phase: 'idle', revision: 0, models: [], modelsAvailable: false }),
    createContentSafetyLocaleScope: () => ({ dispose() {} }),
    createAuditTitleSync: sync, createAuditFeedbackSync: sync,
    EnterpriseLlmAdapter: class { constructor(options) { adapterOptions = options } },
    API_PATHS: { chat: '/chat', responses: '/responses' }, pickAttributionHeaders: headers => headers, fetch,
    BISHENG_PROVIDER_ROUTE: 'bisheng-enterprise', requestBrokerJson
  })
  const listeners = new Map()
  const requestDrive = vi.fn()
  const handle = start({ get: key => key === 'schedule' ? { runtime: { requestDrive } } : undefined, on(name, fn) { listeners.set(name, fn); return () => listeners.delete(name) } }, { registerAdapter }, broker, async () => ({ base: 'https://enterprise.test', tokens: { access_token: 'secret-token' } }), undefined, policy)
  return { handle, listeners, requestDrive, entries, registerAdapter, release, requestBrokerJson, fetch, adapterOptions }
}

const state = { phase: 'connected', revision: 1, modelsAvailable: true, models: [{ id: 'secret-model' }], connectionKey: 'secret-key', user: { name: 'secret-user' }, token: 'secret-token' }

it('assigns a fresh trace to each direct Web model request without changing authentication or attribution', async () => {
  const f = fixture()
  const headers = { 'x-dsh-request-purpose': 'chat' }
  await f.adapterOptions.request({ model: 'm' }, undefined, headers)
  await f.adapterOptions.requestResponses({ model: 'm' }, undefined, headers, 'secret-key')
  const sent = f.fetch.mock.calls.map(call => call[1].headers)
  for (const value of sent) {
    expect(value.authorization).toBe('Bearer secret-token')
    expect(value['x-dsh-request-purpose']).toBe('chat')
    expect(value['x-trace-id']).toMatch(/^[a-f0-9-]{36}$/)
    expect(value['x-request-id']).toBe(value['x-trace-id'])
  }
  expect(sent[0]['x-trace-id']).not.toBe(sent[1]['x-trace-id'])
  f.handle.dispose()
})

it('preserves the adapter trace on both direct Web protocols', async () => {
  const f = fixture()
  const trace = '12345678-1234-4123-8123-123456789abc'
  const headers = { 'x-trace-id': trace }
  await f.adapterOptions.request({ model: 'm' }, undefined, headers)
  await f.adapterOptions.requestResponses({ model: 'm' }, undefined, headers, 'secret-key')
  for (const call of f.fetch.mock.calls) {
    expect(call[1].headers['x-trace-id']).toBe(trace)
    expect(call[1].headers['x-request-id']).toBe(trace)
  }
  f.handle.dispose()
})

it('keeps the broker request ID without leaking raw network errors', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const fetch = vi.fn(async () => { throw new TypeError('private endpoint', { cause: { code: 'ECONNREFUSED' } }) })
  vi.stubGlobal('fetch', fetch)
  try {
    const response = await brokerChat({ origin: 'http://127.0.0.1:1', capability: 'private-token' }, {}, undefined, {})
    const requestId = fetch.mock.calls[0][1].headers['x-request-id']
    expect(await response.json()).toMatchObject({ request_id: requestId, error: { code: 'network_error' } })
    expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ requestId, code: 'ECONNREFUSED' }))
    expect(JSON.stringify(log.mock.calls)).not.toContain('private')
  } finally { log.mockRestore(); vi.unstubAllGlobals() }
})

it('logs register/remove/restore only for diagnostic changes and preserves route operations', () => {
  const f = fixture()
  f.handle.ingest(state)
  f.handle.ingest(state)
  f.handle.ingest({ ...state, revision: 2 })
  expect(f.entries).toHaveLength(1)
  f.handle.ingest({ ...state, revision: 3, phase: 'degraded', modelsAvailable: false, requestId: 'req-catalog', errorCode: 'catalog_down' })
  f.handle.ingest({ ...state, revision: 4 })
  expect(f.entries.map(entry => entry.action)).toEqual(['register', 'remove', 'restore'])
  expect(f.entries[1]).toMatchObject({ phase: 'degraded', modelsAvailable: false, modelCount: 1, revision: 3, requestId: 'req-catalog', errorCode: 'catalog_down' })
  expect(new Set(f.entries.map(entry => entry.instanceId)).size).toBe(1)
  expect(new Set(f.entries.map(entry => entry.registrationId)).size).toBe(1)
  expect(f.registerAdapter).toHaveBeenCalledTimes(1)
  expect(f.release.replace.mock.calls.map(args => Array.from(args[0]))).toEqual([['bisheng-enterprise'], [], ['bisheng-enterprise']])
  f.handle.dispose()
  expect(f.release).toHaveBeenCalledTimes(1)
  expect(f.entries.at(-1)).toMatchObject({ event: 'enterprise_adapter_disposed', action: 'remove', routeReleased: true, registrationId: f.entries[0].registrationId })
  expect(JSON.stringify(f.entries)).not.toMatch(/secret-/)
})

it('does not let a failing log sink affect registration or release', () => {
  const f = fixture({ failLog: true })
  expect(() => f.handle.ingest(state)).not.toThrow()
  f.handle.ingest({ ...state, revision: 2, modelsAvailable: false })
  expect(f.release.replace).toHaveBeenCalledWith([])
  expect(() => f.handle.dispose()).not.toThrow()
  expect(f.release).toHaveBeenCalledTimes(1)
})

it('distinguishes broker read success from adapter ingest failure during polling', async () => {
  const f = fixture({ broker: {}, failRegister: true })
  await vi.advanceTimersByTimeAsync(0)
  f.requestBrokerJson.mockResolvedValue(state)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.entries.at(-1)).toMatchObject({ event: 'adapter_ingest_failed', errorCode: 'REGISTER_FAILED' })
  expect(f.entries.filter(entry => entry.event === 'broker_state_failed')).toHaveLength(1)
  f.handle.dispose()
})

it('records registration failure safely and retries on the next ingest', () => {
  const f = fixture({ failRegister: true })
  f.handle.ingest({ ...state, requestId: 'bad request', errorCode: 'bad code' })
  f.handle.ingest(state)
  expect(f.registerAdapter).toHaveBeenCalledTimes(2)
  expect(f.entries).toHaveLength(2)
  expect(f.entries[0]).toMatchObject({ event: 'adapter_ingest_failed', errorCode: 'REGISTER_FAILED', requestId: 'req-register' })
  expect(JSON.stringify(f.entries)).not.toMatch(/secret-|bad request|bad code/)
  f.handle.dispose()
})

it('records failed broker polling and keeps the last route until a later snapshot', async () => {
  const f = fixture({ broker: {} })
  f.handle.ingest(state)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.entries).toContainEqual(expect.objectContaining({ event: 'broker_state_failed', errorCode: 'BROKER_FAILED', requestId: 'req-broker' }))
  expect(f.release.replace).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.requestBrokerJson).toHaveBeenCalledTimes(2)
  expect(JSON.stringify(f.entries)).not.toMatch(/secret-/)
  f.handle.dispose()
})

it('denies direct desktop background streams outside the enterprise adapter and after sign-out', async () => {
  const f = fixture({ broker: {} })
  await f.handle.ready
  const guard = f.listeners.get('llm/stream')
  const next = vi.fn(() => 'stream')
  const request = { provider: 'bisheng-enterprise', model: 'secret-model' }
  expect(() => guard(request, next)).toThrow()
  f.handle.ingest({ ...state, connected: true })
  expect(() => guard({ ...request, provider: 'local' }, next)).toThrow()
  expect(guard(request, next)).toBe('stream')
  f.handle.ingest({ ...state, revision: 2, connected: false, modelsAvailable: false })
  expect(() => guard(request, next)).toThrow()
  expect(next).toHaveBeenCalledTimes(1)
  f.handle.dispose()
  expect(f.listeners.has('llm/stream')).toBe(false)
})

it('checks the current catalog before a scheduled delivery and handles revocation during activation', async () => {
  const f = fixture({ broker: {} })
  await f.handle.ready
  const resolve = f.listeners.get('schedule/resolve-agent')
  const active = { ...state, connected: true }
  const empty = { ...active, revision: 2, modelsAvailable: false, models: [] }
  f.handle.ingest(active)
  const next = vi.fn(async () => 'agent')
  await expect(resolve('id', next)).rejects.toThrow()
  f.requestBrokerJson.mockResolvedValueOnce(empty)
  await expect(resolve('id', next)).rejects.toThrow('unavailable')
  expect(next).not.toHaveBeenCalled()
  f.requestBrokerJson.mockResolvedValue({ ...active, revision: 3 })
  await expect(resolve('id', next)).resolves.toBe('agent')
  await expect(resolve('id', async () => {
    f.handle.ingest({ ...empty, revision: 4 })
    return 'agent'
  })).rejects.toThrow('unavailable')
  f.handle.dispose()
  expect(f.listeners.has('schedule/resolve-agent')).toBe(false)
})

it('EM04 wakes a blocked scheduler once without editing tasks, restarting or waiting for a second timer', async () => {
  const f = fixture({ broker: {} })
  await f.handle.ready
  const resolve = f.listeners.get('schedule/resolve-agent')
  const next = vi.fn()
  const active = { ...state, revision: 3, connected: true }
  f.requestBrokerJson.mockResolvedValueOnce({ ...active, revision: 2, modelsAvailable: false, models: [] })
  await expect(resolve('only', next)).rejects.toThrow('unavailable')
  expect(next).not.toHaveBeenCalled()
  f.handle.ingest(active)
  f.handle.ingest({ ...active, revision: 4 })
  expect(f.requestDrive).toHaveBeenCalledTimes(1)
  f.handle.dispose()
})

it('EM05 rejects a cross-account activation and direct stream even when both have the same model', async () => {
  let allowed = true
  const policy = { canUseSession: () => allowed, admitSchedule: () => allowed }
  const f = fixture({ broker: {}, policy })
  await f.handle.ready
  f.requestBrokerJson.mockResolvedValue({ ...state, connected: true })
  const resolve = f.listeners.get('schedule/resolve-agent')
  await expect(resolve('old', async () => { allowed = false })).rejects.toThrow()
  const next = vi.fn()
  await expect(resolve('old', next)).rejects.toThrow()
  expect(() => f.listeners.get('llm/stream')({ sessionId: 'old', provider: 'bisheng-enterprise' }, next)).toThrow()
  expect(next).not.toHaveBeenCalled()
  f.handle.dispose()
})

it('EM05 detects a broker-only account switch during activation and waits for the original account', async () => {
  const a = { ...state, connected: true, connectionKey: 'A' }
  const b = { ...a, revision: 2, connectionKey: 'B' }
  const f = fixture({ broker: {} })
  await f.handle.ready
  f.requestBrokerJson.mockResolvedValueOnce(a).mockResolvedValue(b)
  const resolve = f.listeners.get('schedule/resolve-agent')
  await expect(resolve('old', async () => 'agent')).rejects.toThrow()
  expect(f.requestBrokerJson).toHaveBeenCalledTimes(3)
  f.handle.dispose()
})
