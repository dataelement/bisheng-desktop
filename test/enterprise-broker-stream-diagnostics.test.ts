import { randomUUID } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, expect, it, vi } from 'vitest'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { EnterpriseLlmAdapter } from '../packages/dsh-desktop-enterprise/openai.js'
import { EnterpriseService, type EnterpriseServiceNote } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import { createEnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { parseEnterpriseChatPayload, pickAttributionHeaders } from '../packages/dsh-desktop-enterprise/desktop/enterprise-chat'
import { requestEnterpriseStream } from '../packages/dsh-desktop-enterprise/desktop/enterprise-request'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  while (cleanups.length) await cleanups.pop()?.()
})

async function until(predicate: () => boolean) {
  for (let count = 0; count < 1_000; count++) {
    if (predicate()) return
    await delay(5)
  }
  throw new Error('Broker test did not reach expected state.')
}

async function fixture(options: {
  networkFailure?: string
  retry?: boolean
  refreshDenied?: boolean
  omitRequestId?: boolean
  holdHeaders?: boolean
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'broker-stream-diagnostics-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let upstream: ServerResponse | undefined
  const upstreamServer = createServer((_request, response) => {
    upstream = response
    if (options.holdHeaders) return
    response.writeHead(200, {
      'content-type': 'text/event-stream', 'x-trace-id': 'backend-trace',
      ...(!options.omitRequestId ? { 'x-request-id': 'backend-attempt' } : {})
    })
    response.flushHeaders()
  })
  await new Promise<void>(resolve => upstreamServer.listen(0, '127.0.0.1', resolve))
  const address = upstreamServer.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port.')
  cleanups.push(async () => {
    upstreamServer.closeAllConnections()
    await new Promise<void>(resolve => upstreamServer.close(() => resolve()))
  })
  const requests: Headers[] = []
  const entries: EnterpriseServiceNote[] = []
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'credentials'), {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
    encryptString: text => Buffer.from(text), decryptString: bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString()
  })
  const service = new EnterpriseService({
    vault, allowInsecureLoopback: true, note: entry => entries.push(entry),
    fetchImpl: createEnterpriseFetch(async (input, init) => {
      const path = new URL(input).pathname
      if (options.refreshDenied && requests.length === 1 && path === '/api/v1/dsh/token') {
        return Response.json({ error: { code: 'user_disabled', message: 'User disabled' } }, {
          status: 403, headers: { 'x-request-id': 'refresh-denied' }
        })
      }
      if (path === '/api/v1/dsh/chat/completions') {
        requests.push(new Headers(init?.headers))
        if (options.retry && requests.length === 1) return new Response(null, { status: 401 })
        if (options.networkFailure) throw Object.assign(new Error('secret-token-and-url'), { code: options.networkFailure })
        return fetch('http://127.0.0.1:' + address.port, init)
      }
      return fetch(input, init)
    }, () => {})
  })
  cleanups.push(() => service.stop())
  await service.restore()
  const login = await service.startLogin(origin)
  const html = await fetch(origin + '/__mock/authorize', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ auth_id: new URL(login.authorizationUrl).searchParams.get('auth_id') ?? '', email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow' })
  }).then(response => response.text())
  const callback = /location\.replace\((".*?")\)/u.exec(html)?.[1]
  if (!callback) throw new Error('Missing login callback.')
  await fetch(JSON.parse(callback), { headers: { connection: 'close' } })
  await until(() => service.snapshot().modelsAvailable).catch(() => {
    throw new Error(JSON.stringify({ state: service.snapshot(), entries }))
  })
  const broker = await startEnterpriseCredentialBroker(service, { allowInsecureLoopback: true })
  cleanups.push(async () => { await service.stop(); await broker.stop() })
  const traceId = randomUUID()
  const post = (signal?: AbortSignal, attribution: Record<string, string> = { 'x-trace-id': traceId }, request?: Record<string, unknown>, connectionKey?: string) => fetch(broker.url + '/v1/chat', {
    method: 'POST', headers: { authorization: 'Bearer ' + broker.capability, 'content-type': 'application/json' }, signal,
    body: JSON.stringify({ connectionKey, request: request ?? { model: service.snapshot().models[0]?.id, messages: [], stream: true, stream_options: { include_usage: true } }, attribution })
  })
  return { service, entries, requests, traceId, post, upstream: () => {
    if (!upstream) throw new Error('Upstream has not started.')
    return upstream
  } }
}

it('rejects invalid logical traces and never broadens the attribution header allowlist', async () => {
  expect(pickAttributionHeaders({ 'x-trace-id': randomUUID() })).toHaveProperty('x-trace-id')
  for (const value of ['invalid', '00000000-0000-1000-8000-000000000000', '00000000-0000-4000-0000-000000000000']) {
    expect(() => pickAttributionHeaders({ 'x-trace-id': value })).toThrow('trace ID')
    await expect(requestEnterpriseStream(async () => new Response(), 'https://enterprise.test', '/chat', { body: {}, accessToken: 'secret', traceId: value })).rejects.toThrow('Invalid enterprise request ID')
  }
  for (const key of ['authorization', 'cookie', 'x-request-id', 'x-extra']) expect(() => pickAttributionHeaders({ [key]: 'secret' })).toThrow('forbidden')
})

it('returns safe request and logical trace IDs in headers-before-network-failure JSON', async () => {
  const test = await fixture({ networkFailure: 'ECONNRESET' })
  const response = await test.post()
  const body = await response.json()
  const requestId = test.requests[0]?.get('x-request-id')
  expect(body).toMatchObject({ errorCode: 'network_error', request_id: requestId, trace_id: test.traceId })
  expect(response.headers.get('x-request-id')).toBe(requestId)
  expect(response.headers.get('x-trace-id')).toBe(test.traceId)
  expect(JSON.stringify(body)).not.toContain('secret')
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_failed', phase: 'response_headers', traceId: test.traceId, requestId, clientRequestId: requestId, attempt: 1, networkCode: 'ECONNRESET' }))
})

it('adds a fixed error SSE event after a complete frame when the upstream socket fails', async () => {
  const test = await fixture()
  const pending = test.post()
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  test.upstream().write('data: {"text":"safe"}\n\n')
  const response = await pending
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing broker body.')
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('safe')
  test.upstream().destroy(new Error('private upstream cause'))
  const error = new TextDecoder().decode((await reader.read()).value)
  expect(error).toContain('event: error')
  expect(error).toContain('"code":"network_error"')
  expect(error).toContain('"request_id":"backend-attempt"')
  expect(error).toContain(test.traceId)
  expect(error).not.toContain('private')
  expect((await reader.read()).done).toBe(true)
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_failed', phase: 'stream', bytes: 23, traceId: test.traceId, errorEventWritten: true }))
})

it.each(['data: {"half":', 'data: one\r\n'])('destroys a partial SSE frame without appending JSON: %j', async partial => {
  const test = await fixture()
  const pending = test.post()
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  test.upstream().write(partial)
  const reader = (await pending).body?.getReader()
  if (!reader) throw new Error('Missing broker body.')
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(partial)
  test.upstream().destroy()
  await expect(reader.read()).rejects.toThrow()
  await until(() => test.entries.some(entry => entry.event === 'chat_failed'))
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_failed', phase: 'stream', bytes: Buffer.byteLength(partial), errorEventWritten: false }))
})

it.each([true, false])('finishes normally with stable trace through a 401 retry (provided trace: %s)', async provided => {
  const test = await fixture({ retry: true })
  const pending = test.post(undefined, provided ? { 'x-trace-id': test.traceId } : {})
  await until(() => test.entries.filter(entry => entry.event === 'chat_headers').length === 2)
  test.upstream().end('data: [DONE]\n\n')
  const response = await pending
  expect(await response.text()).toBe('data: [DONE]\n\n')
  const traceId = provided ? test.traceId : test.requests[0]?.get('x-request-id')
  expect(response.headers.get('x-trace-id')).toBe(traceId)
  expect(test.requests.map(headers => headers.get('x-trace-id'))).toEqual([traceId, traceId])
  expect(test.requests[0]?.get('x-request-id')).not.toBe(test.requests[1]?.get('x-request-id'))
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_retry', attempt: 1, traceId }))
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_finished', attempt: 2, bytes: 14, traceId, outcome: 'body_eof' }))
  expect(test.entries.some(entry => entry.event === 'chat_failed')).toBe(false)
})

it.each(['caller', 'session'] as const)('keeps %s cancellation distinct from network failure', async kind => {
  const test = await fixture()
  const caller = new AbortController()
  const pending = test.post(caller.signal)
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  test.upstream().write(': heartbeat\n\n')
  const response = await pending
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing broker body.')
  await reader.read()
  if (kind === 'caller') caller.abort()
  else await test.service.stop()
  await expect(reader.read()).rejects.toThrow()
  await until(() => test.entries.some(entry => ['chat_caller_aborted', 'chat_cancelled'].includes(entry.event)))
  expect(test.entries.some(entry => entry.event === 'chat_failed')).toBe(false)
})

it('keeps the broker response header deadline distinct from a native transport timeout', async () => {
  const test = await fixture({ holdHeaders: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const pending = test.post()
  await until(() => test.requests.length === 1)
  await vi.advanceTimersByTimeAsync(300_000)
  const response = await pending
  expect(response.status).toBe(504)
  expect(await response.json()).toMatchObject({
    errorCode: 'upstream_timeout', request_id: test.requests[0]?.get('x-request-id'), trace_id: test.traceId
  })
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_timeout', phase: 'response_headers', timeoutMs: 300_000 }))
})

it.each(['first_chunk', 'stream_idle', 'total'] as const)('reports %s timeout with unchanged deadlines through real broker HTTP', async phase => {
  const test = await fixture()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const pending = test.post()
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  if (phase === 'first_chunk') {
    await vi.advanceTimersByTimeAsync(300_000)
    const response = await pending
    expect(await response.text()).toContain('"code":"upstream_timeout"')
  } else {
    test.upstream().write(': start\n\n')
    const reader = (await pending).body?.getReader()
    if (!reader) throw new Error('Missing broker body.')
    await reader.read()
    if (phase === 'total') {
      for (let count = 0; count < 59; count++) {
        await vi.advanceTimersByTimeAsync(30_000)
        test.upstream().write(': heartbeat\n\n')
        await reader.read()
      }
      await vi.advanceTimersByTimeAsync(30_000)
    } else await vi.advanceTimersByTimeAsync(60_000)
    const error = new TextDecoder().decode((await reader.read()).value)
    expect(error).toContain('"code":"upstream_timeout"')
    expect(error).toContain(test.traceId)
    expect((await reader.read()).done).toBe(true)
  }
  await until(() => test.entries.some(entry => entry.event === 'chat_timeout'))
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_timeout', phase, traceId: test.traceId, errorEventWritten: true, timeoutMs: phase === 'total' ? 1_800_000 : phase === 'first_chunk' ? 300_000 : 60_000 }))
  vi.useRealTimers()
})

it('keeps a failed second attempt ID through the 401 recursion', async () => {
  const test = await fixture({ retry: true, networkFailure: 'ECONNRESET' })
  const response = await test.post()
  const body = await response.json()
  expect(test.requests).toHaveLength(2)
  expect(body).toMatchObject({ request_id: test.requests[1]?.get('x-request-id'), trace_id: test.traceId })
  expect(test.entries.filter(entry => entry.event === 'chat_failed')).toEqual([
    expect.objectContaining({ attempt: 2, requestId: test.requests[1]?.get('x-request-id'), traceId: test.traceId })
  ])
})

it('writes a fixed error event if the upstream socket fails before the first body chunk', async () => {
  const test = await fixture()
  const pending = test.post()
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  test.upstream().destroy()
  const response = await pending
  const body = await response.text()
  expect(body).toContain('event: error')
  expect(body).toContain('"code":"network_error"')
  expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_failed', phase: 'first_chunk', bytes: 0, upstreamTraceId: 'backend-trace', errorEventWritten: true }))
})

async function runAdapter(test: Awaited<ReturnType<typeof fixture>>) {
  const model = test.service.snapshot().models[0]
  if (!model) throw new Error('Missing assigned model.')
  const adapter = new EnterpriseLlmAdapter({
    models: () => test.service.snapshot().models,
    request: (body, signal, headers) => test.post(signal, headers, body)
  })
  const chunks: StreamChunk[] = []
  for await (const chunk of adapter.stream({ provider: 'bisheng-enterprise', model: model.id, messages: [] })) chunks.push(chunk)
  return chunks
}

it('preserves the refresh denial after a model 401 and does not retry a disabled account', async () => {
  const test = await fixture({ retry: true, refreshDenied: true })
  await expect(runAdapter(test)).rejects.toMatchObject({
    failure: { code: 'user_disabled', status: 403, message: 'User disabled', requestId: 'refresh-denied' }
  })
  expect(test.requests).toHaveLength(1)
  expect(test.entries).toContainEqual(expect.objectContaining({
    event: 'chat_failed', code: 'user_disabled', status: 403, requestId: 'refresh-denied',
    traceId: test.requests[0]?.get('x-trace-id')
  }))
})

it.each([
  ['ETIMEDOUT', 'TIMEOUT'], ['UND_ERR_HEADERS_TIMEOUT', 'TIMEOUT'], ['ECONNRESET', 'TRANSPORT']
])('preserves retryable network_error and diagnoses %s across broker HTTP', async (networkCode, networkCategory) => {
  const test = await fixture({ networkFailure: networkCode })
  const sink = vi.spyOn(console, 'info').mockImplementation(() => {})
  try {
    await expect(runAdapter(test)).rejects.toMatchObject({
      failure: { status: 502, code: 'network_error', message: 'Could not reach the enterprise platform. Check the service address and your network.' }
    })
    const requestId = test.requests[0]?.get('x-request-id')
    const records = sink.mock.calls.filter(([tag]) => tag === '[enterprise-model]').map(([, json]) => JSON.parse(String(json)))
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', requestId, networkCode, networkCategory, status: 502, code: 'network_error' })
    expect(JSON.stringify(records)).not.toContain('secret-token-and-url')
    expect(test.requests).toHaveLength(1)
  } finally { sink.mockRestore() }
})

it.each(['body-only', 'header-and-body', 'neither'])('preserves SSE quota failure identity with %s', async source => {
  const test = await fixture({ omitRequestId: source !== 'header-and-body' })
  const pending = runAdapter(test)
  await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
  const payload = {
    error: { code: 'monthly_token_limit_exceeded', message: 'quota reached' },
    ...(source === 'neither' ? {} : { request_id: 'server-body-id' })
  }
  test.upstream().end('event: error\ndata: ' + JSON.stringify(payload) + '\n\n')
  const localId = test.requests[0]?.get('x-request-id')
  const requestId = source === 'header-and-body' ? 'backend-attempt' : source === 'body-only' ? 'server-body-id' : localId
  expect((await pending).at(-1)).toMatchObject({
    type: 'finish', reason: { kind: 'error', failure: { status: 200, code: 'monthly_token_limit_exceeded', requestId } }
  })
})

it('preserves broker trace and backend request identity through the real Chat adapter failure', async () => {
  const test = await fixture()
  const model = test.service.snapshot().models[0]
  if (!model) throw new Error('Missing assigned model.')
  const records: Array<Record<string, unknown>> = []
  const sink = vi.spyOn(console, 'info').mockImplementation((prefix: unknown, json: unknown) => {
    if (prefix !== '[enterprise-model]') return
    const record: unknown = JSON.parse(String(json))
    if (typeof record === 'object' && record !== null) records.push(record as Record<string, unknown>)
  })
  try {
    const adapter = new EnterpriseLlmAdapter({
      models: () => test.service.snapshot().models,
      request: (body, signal, headers) => test.post(signal, headers, body)
    })
    const chunks: StreamChunk[] = []
    const pending = (async () => {
      for await (const chunk of adapter.stream({ provider: 'bisheng-enterprise', model: model.id, messages: [] })) chunks.push(chunk)
    })()
    await until(() => test.entries.some(entry => entry.event === 'chat_headers'))
    test.upstream().write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'synthetic text' }, finish_reason: null }] }) + '\n\n')
    await until(() => chunks.some(chunk => chunk.type === 'text-delta'))
    test.upstream().destroy()
    await pending
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'network_error', requestId: 'backend-attempt' } } })
    const traceId = test.requests[0]?.get('x-trace-id')
    expect(traceId).toMatch(/^[a-f0-9-]{36}$/)
    expect(test.entries).toContainEqual(expect.objectContaining({ event: 'chat_failed', traceId, requestId: 'backend-attempt', upstreamTraceId: 'backend-trace', errorEventWritten: true }))
    expect(records).toContainEqual(expect.objectContaining({ event: 'model_response_headers', traceId, requestId: 'backend-attempt' }))
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', traceId, requestId: 'backend-attempt' })
    expect(JSON.stringify([...records, ...test.entries])).not.toContain('synthetic text')
  } finally {
    sink.mockRestore()
  }
})

it('forwards a single positive title output limit and rejects conflicting or invalid limits', () => {
  const request = {
    model: 'bisheng:7', messages: [], stream: true, stream_options: { include_usage: true }, max_tokens: 4096
  }
  expect(parseEnterpriseChatPayload({ request }).request.max_tokens).toBe(4096)
  for (const limit of [0, -1, 1.5, '512', null, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() => parseEnterpriseChatPayload({ request: { ...request, max_tokens: limit } })).toThrow('output limit')
  }
  expect(() => parseEnterpriseChatPayload({ request: { ...request, max_completion_tokens: 128 } }))
    .toThrow('output limit')
})

it('EM05 rejects a stale Chat identity at the broker before sending the same model to a different account', async () => {
  const { post, requests, service } = await fixture()
  const current = service.snapshot().connectionKey
  expect(current).toMatch(/^[a-f0-9]{16}$/)
  const stale = current === 'aaaaaaaaaaaaaaaa' ? 'bbbbbbbbbbbbbbbb' : 'aaaaaaaaaaaaaaaa'
  expect((await post(undefined, {}, undefined, stale)).status).toBe(409)
  expect((await post(undefined, {}, undefined, 'invalid')).status).toBe(400)
  expect(requests).toHaveLength(0)
  const response = await post(undefined, {}, undefined, current)
  expect(response.status).toBe(200)
  await response.body?.cancel()
  expect(requests).toHaveLength(1)
})
