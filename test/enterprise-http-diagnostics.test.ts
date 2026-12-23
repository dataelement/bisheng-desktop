import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEnterpriseFetch, enterpriseResponseTrace } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { requestEnterpriseJson, requestEnterpriseStream } from '../packages/dsh-desktop-enterprise/desktop/enterprise-request'

let entries: Array<Record<string, unknown>> = []
beforeEach(() => {
  entries = []
  const capture = (_prefix: unknown, value: string) => entries.push(JSON.parse(value))
  vi.spyOn(console, 'info').mockImplementation(capture)
  vi.spyOn(console, 'warn').mockImplementation(capture)
})
afterEach(() => vi.restoreAllMocks())

it('sends one trace per HTTP attempt and records response ID mapping without changing the response', async () => {
  const response = Response.json({ ok: true }, { headers: { 'x-request-id': 'server-request', 'x-trace-id': 'server-trace' } })
  const raw = vi.fn(async (_url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    expect(headers.get('x-trace-id')).toBe('client-trace')
    expect(headers.get('authorization')).toBe('Bearer secret-token')
    expect(init?.redirect).toBe('error')
    return response
  })
  const wrapped = createEnterpriseFetch(raw)
  expect(createEnterpriseFetch(wrapped)).toBe(wrapped)
  const result = await wrapped('https://enterprise.example/private-prefix/api/v1/dsh/models?ticket=secret-query', {
    headers: { 'X-Trace-ID': 'client-trace', authorization: 'Bearer secret-token' }
  })
  expect(result).toBe(response)
  expect(enterpriseResponseTrace(result)).toEqual({ traceId: 'client-trace', upstreamTraceId: 'server-trace' })
  expect(entries).toMatchObject([
    { event: 'http_start', traceId: 'client-trace', operation: 'models' },
    { event: 'http_headers', traceId: 'client-trace', upstreamTraceId: 'server-trace', requestId: 'server-request', status: 200 }
  ])
  expect(JSON.stringify(entries)).not.toMatch(/secret-token|secret-query|private-prefix|enterprise.example/)
})

it('retains a generated request ID on catalog network failure and logs only known cause codes', async () => {
  let trace: string | null = null
  const cause = Object.assign(new Error('secret-token'), { code: 'ECONNRESET' })
  await expect(requestEnterpriseJson(async (_url, init) => {
    trace = new Headers(init?.headers).get('x-trace-id')
    expect(new Headers(init?.headers).get('x-request-id')).toBe(trace)
    throw new TypeError('secret-query', { cause })
  }, 'https://enterprise.example', '/api/v1/dsh/models')).rejects.toMatchObject({ code: 'network_error', requestId: expect.any(String) })
  expect(entries.at(-1)).toMatchObject({ event: 'http_failed', traceId: trace, networkCode: 'ECONNRESET', outcome: 'network_error' })
  expect(JSON.stringify(entries)).not.toMatch(/secret-token|secret-query/)
})

it('sends the stream request ID as trace and preserves it if no response arrives', async () => {
  const id = '12345678-1234-4123-8123-123456789abc'
  await expect(requestEnterpriseStream(async (_url, init) => {
    expect(new Headers(init?.headers).get('x-trace-id')).toBe(id)
    throw new Error('synthetic failure')
  }, 'https://enterprise.example', '/api/v1/dsh/chat/completions', { accessToken: 'secret', body: {}, requestId: id }))
    .rejects.toMatchObject({ code: 'network_error', requestId: id })
})

it('distinguishes caller cancellation and timeout and does not wrap caller aborts', async () => {
  for (const name of ['AbortError', 'TimeoutError']) {
    const controller = new AbortController()
    const reason = new DOMException('secret cancellation message', name)
    const fetchImpl = createEnterpriseFetch(async () => { controller.abort(reason); throw reason })
    await expect(fetchImpl('https://enterprise.example/api/v1/dsh/models', { signal: controller.signal })).rejects.toBe(reason)
    expect(entries.at(-1)).toMatchObject({ event: 'http_failed', outcome: name === 'TimeoutError' ? 'timeout' : 'aborted' })
  }
  expect(JSON.stringify(entries)).not.toContain('secret cancellation message')
})

it('classifies broker timeout reasons distinctly from caller or session cancellation', async () => {
  for (const code of ['upstream_timeout', 'enterprise_session_changed', 'caller_cancelled']) {
    const controller = new AbortController()
    const reason = Object.assign(new Error('private abort reason'), { code })
    const transport = createEnterpriseFetch(async () => { controller.abort(reason); throw reason })
    await expect(transport('https://enterprise.example/api/v1/dsh/models', { signal: controller.signal })).rejects.toBe(reason)
    expect(entries.at(-1)).toMatchObject({ event: 'http_failed', outcome: code === 'upstream_timeout' ? 'timeout' : 'aborted' })
  }
  const timeout = new TypeError('fetch failed', { cause: { code: 'UND_ERR_HEADERS_TIMEOUT' } })
  await expect(createEnterpriseFetch(async () => { throw timeout })('https://enterprise.example/api/v1/dsh/models')).rejects.toBe(timeout)
  expect(entries.at(-1)).toMatchObject({ outcome: 'timeout', networkCode: 'UND_ERR_HEADERS_TIMEOUT' })
  expect(JSON.stringify(entries)).not.toContain('private abort reason')
})

it('records failures after headers and retains the response request ID', async () => {
  const response = new Response(new ReadableStream({ start(controller) {
    controller.error(Object.assign(new Error('private-body'), { code: 'UND_ERR_SOCKET' }))
  } }), { headers: { 'x-request-id': 'body-request', 'x-trace-id': 'body-trace' } })
  await expect(requestEnterpriseJson(async () => response, 'https://enterprise.example', '/api/v1/dsh/models'))
    .rejects.toMatchObject({ code: 'network_error', requestId: 'body-request' })
  expect(entries.at(-1)).toMatchObject({ event: 'http_body_failed', upstreamTraceId: 'body-trace', requestId: 'body-request', networkCode: 'UND_ERR_SOCKET' })
  expect(JSON.stringify(entries)).not.toContain('private-body')
})

it('replaces unsafe trace values and preserves HTTP status handling', async () => {
  await expect(requestEnterpriseJson(async (_url, init) => {
    expect(new Headers(init?.headers).get('x-trace-id')).toMatch(/^[a-f0-9-]{36}$/)
    return Response.json({ error: { code: 'upstream_timeout' } }, { status: 503 })
  }, 'https://enterprise.example', '/api/v1/dsh/models')).rejects.toMatchObject({ status: 503, code: 'upstream_timeout', requestId: expect.any(String) })
  const transport = createEnterpriseFetch(async (_url, init) => {
    expect(new Headers(init?.headers).get('x-trace-id')).toMatch(/^[a-f0-9-]{36}$/)
    return new Response(null, { status: 204 })
  })
  await transport('https://enterprise.example', { headers: { 'x-trace-id': 'contains a space' } })
  expect(JSON.stringify(entries)).not.toContain('contains a space')
})
