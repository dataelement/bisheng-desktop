import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { normalizeLlmFailure } from '@deepseek-ai/dsh-llm/src/adapter-failure.ts'
import { EnterpriseLlmAdapter, pickAttributionHeaders, streamAttributionHeaders } from '../packages/dsh-desktop-enterprise/openai.js'

const input = { model: 'synthetic-model', messages: [{ role: 'user', content: [{ type: 'text', text: 'private prompt' }] }] }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const prefix = responses => responses
  ? 'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_test","status":"in_progress","output":[]}}\n\n'
  : 'data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n'
const completeChat = prefix(false) + 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
async function collect(stream) { const chunks = []; for await (const chunk of stream) chunks.push(chunk); return chunks }
async function failure(stream) { try { await collect(stream) } catch (error) { return error } throw new Error('Expected stream failure') }
function fixture(responses, request, extra = {}) {
  const records = []
  console.info.mockImplementation((tag, json) => { if (tag === '[enterprise-model]') records.push(JSON.parse(json)) })
  const adapter = new EnterpriseLlmAdapter({
    models: () => [{ id: input.model, display_name: 'Synthetic', capabilities: { streaming: true, tools: true, responses } }],
    connectionKey: () => 'synthetic-connection', request, requestResponses: request, ...extra
  })
  return { adapter, records }
}
function brokenResponse(responses, error, headers = {}) {
  let read = false
  return new Response(new ReadableStream({ pull(controller) {
    if (!read) { read = true; controller.enqueue(new TextEncoder().encode(prefix(responses))) }
    else controller.error(error)
  } }), { headers: { 'content-type': 'text/event-stream', ...headers } })
}
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('accepts only UUID v4 trace attribution without changing ordinary attribution or stream helper', () => {
  const id = 'c9e0d028-ad09-4117-b8e2-09d5031fdc20'
  expect(pickAttributionHeaders({ 'x-trace-id': id, 'user-agent': 'legacy agent', authorization: 'secret' })).toEqual({ 'x-trace-id': id, 'user-agent': 'legacy agent' })
  for (const invalid of ['trace-test', id.replace('-4', '-1'), id + '\n', '', 'Bearer secret']) expect(pickAttributionHeaders({ 'x-trace-id': invalid })).toEqual({})
  expect(streamAttributionHeaders('session', 'chat', [])['x-trace-id']).toBeUndefined()
})

describe.each([false, true])('failure context (responses=%s)', responses => {
  it('normalizes a ReadableStream socket failure with server IDs and safe cause', async () => {
    const native = new TypeError('terminated', { cause: Object.assign(new Error('private socket body'), { code: 'UND_ERR_SOCKET', socket: { remoteAddress: 'private' } }) })
    const { adapter, records } = fixture(responses, async () => brokenResponse(responses, native, { 'x-request-id': 'server-request', 'x-trace-id': 'server-trace' }))
    const error = await failure(adapter.stream(input))
    expect(error).toBeInstanceOf(LlmError)
    expect(normalizeLlmFailure(error)).toMatchObject({ code: 'STREAM_CLOSED', requestId: 'server-request' })
    expect(error.failure.status).toBeUndefined()
    expect(error.message).toContain('Diagnostic ID: server-request')
    expect(error.cause).toEqual({ code: 'UND_ERR_SOCKET' })
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', phase: 'stream_read', traceId: 'server-trace', requestId: 'server-request', networkCode: 'UND_ERR_SOCKET' })
    expect(JSON.stringify(records)).not.toMatch(/private|socket body|terminated/)
  })

  it('records both header attempt and delivered body diagnostic IDs for safety failures', async () => {
    const { adapter, records } = fixture(responses, async () => Response.json({
      error: { code: 'CONTENT_FILTER', message: 'Tenant blocked' }, request_id: 'body-diagnostic-id'
    }, { status: 400, headers: { 'x-request-id': 'header-attempt-id' } }))
    const error = await failure(adapter.stream(input))
    expect(normalizeLlmFailure(error).requestId).toBe('body-diagnostic-id')
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', requestId: 'header-attempt-id', diagnosticRequestId: 'body-diagnostic-id' })
  })

  it('retains operation trace and public requestId when fetch fails before response headers', async () => {
    let sent
    const request = vi.fn(async (body, signal, headers) => { sent = headers['x-trace-id']; throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED', message: 'private' } }) })
    const { adapter, records } = fixture(responses, request)
    const error = await failure(adapter.stream(input))
    expect(sent).toMatch(uuid)
    expect(normalizeLlmFailure(error)).toMatchObject({ code: 'TRANSPORT', requestId: sent })
    expect(records.at(-1)).toMatchObject({ operationId: sent, traceId: sent, phase: 'response_headers', networkCode: 'ECONNREFUSED' })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it.each(['ETIMEDOUT', 'UND_ERR_BODY_TIMEOUT'])('uses explicit %s evidence for timeout', async code => {
    const { adapter } = fixture(responses, async () => brokenResponse(responses, new TypeError('terminated', { cause: { code } })))
    expect(normalizeLlmFailure(await failure(adapter.stream(input))).code).toBe('TIMEOUT')
  })

  it('unwraps bounded broker causes and keeps the broker requestId', async () => {
    const native = new TypeError('fetch failed', { cause: { code: 'ENETUNREACH', message: 'private socket' } })
    const broker = Object.assign(new Error('Could not reach the enterprise credential broker.', { cause: new Error('private intermediary', { cause: native }) }), { code: 'network_error', requestId: 'broker-request' })
    const { adapter, records } = fixture(responses, async () => { throw broker })
    expect(normalizeLlmFailure(await failure(adapter.stream(input)))).toMatchObject({ code: 'TRANSPORT', requestId: 'broker-request' })
    expect(records.at(-1)).toMatchObject({ networkCode: 'ENETUNREACH', requestId: 'broker-request', phase: 'response_headers' })
    const withoutCode = Object.assign(new Error('Could not reach the enterprise credential broker.'), { code: 'network_error' })
    const second = fixture(responses, async () => { throw withoutCode })
    expect(normalizeLlmFailure(await failure(second.adapter.stream(input)))).toMatchObject({ code: 'TRANSPORT', requestId: second.records[0].operationId })
  })

  it('keeps structured failure classification and whitelisted cause diagnostics while filling its ID', async () => {
    const original = new LlmError('Tenant transport summary', 'TRANSPORT', { cause: { cause: { code: 'ECONNRESET', body: 'private' } } })
    const { adapter, records } = fixture(responses, async () => { throw original })
    const error = await failure(adapter.stream(input))
    expect(normalizeLlmFailure(error)).toMatchObject({ code: 'TRANSPORT', message: original.message, requestId: records[0].operationId })
    expect(records.at(-1).networkCode).toBe('ECONNRESET')
    expect(error.cause).toEqual({ code: 'ECONNRESET' })
  })

  it('uses returned trace when no server requestId exists and does not guess timeout from terminated', async () => {
    const { adapter, records } = fixture(responses, async () => brokenResponse(responses, new TypeError('terminated'), { 'x-trace-id': 'returned-trace' }))
    const error = await failure(adapter.stream(input))
    expect(normalizeLlmFailure(error)).toMatchObject({ code: 'STREAM_CLOSED', requestId: 'returned-trace' })
    expect(records.at(-1).traceId).toBe('returned-trace')
  })

  it('isolates concurrent response IDs in each invocation closure', async () => {
    const request = async (body, signal, headers) => brokenResponse(responses, new TypeError('terminated'), { 'x-request-id': 'server-' + headers['x-trace-id'] })
    const { adapter, records } = fixture(responses, request)
    const errors = await Promise.all([failure(adapter.stream(input)), failure(adapter.stream(input))])
    const terminal = records.filter(r => r.event === 'model_failed')
    expect(new Set(terminal.map(r => r.operationId)).size).toBe(2)
    for (const record of terminal) expect(record.requestId).toBe('server-' + record.operationId)
    expect(new Set(errors.map(e => normalizeLlmFailure(e).requestId))).toEqual(new Set(terminal.map(r => r.requestId)))
  })

  it('retains upstream_timeout business taxonomy and public diagnostic ID from an SSE error', async () => {
    const body = 'event: error\ndata: {"type":"error","error":{"code":"upstream_timeout","message":"Enterprise model response timed out."}}\n\n'
    const { adapter, records } = fixture(responses, async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    let observed
    if (responses) observed = normalizeLlmFailure(await failure(adapter.stream(input)))
    else observed = (await collect(adapter.stream(input))).at(-1).reason.failure
    expect(observed).toMatchObject({ code: 'upstream_timeout', requestId: records[0].operationId })
    expect(observed.status).toBe(200)
  })

  it('retains structured HTTP business failures, messages and statuses', async () => {
    const { adapter } = fixture(responses, async () => new Response(JSON.stringify({ error: { code: 'monthly_token_limit_exceeded', message: 'Monthly token limit exceeded' } }), { status: 429, headers: { 'x-request-id': 'quota-request' } }))
    expect(normalizeLlmFailure(await failure(adapter.stream(input)))).toMatchObject({ code: 'monthly_token_limit_exceeded', message: 'Monthly token limit exceeded', status: 429, requestId: 'quota-request' })
  })

  it('keeps the SSE body ID ahead of the local attempt ID and links both in diagnostics', async () => {
    const body = 'event: error\ndata: {"type":"error","error":{"code":"upstream_error","message":"Unavailable"},"request_id":"gateway-body"}\n\n'
    const { adapter, records } = fixture(responses, async () => new Response(body, {
      headers: { 'content-type': 'text/event-stream', 'x-dsh-client-request-id': 'local-attempt' }
    }))
    const observed = responses
      ? normalizeLlmFailure(await failure(adapter.stream(input)))
      : (await collect(adapter.stream(input))).at(-1).reason.failure
    expect(observed).toMatchObject({ code: 'upstream_error', requestId: 'gateway-body', status: 200 })
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', requestId: 'local-attempt', diagnosticRequestId: 'gateway-body' })
  })

  it('carries only known broker network causes alongside the original provider error', async () => {
    for (const networkCode of ['UND_ERR_CONNECT_TIMEOUT', 'private-detail']) {
      const { adapter, records } = fixture(responses, async () => Response.json({
        error: 'Could not reach the BiSheng platform.', errorCode: 'network_error', networkCode
      }, { status: 400 }))
      const error = await failure(adapter.stream(input))
      expect(normalizeLlmFailure(error)).toMatchObject({ code: 'PROVIDER_ERROR', status: 400 })
      if (networkCode === 'private-detail') {
        expect(error.cause).toBeUndefined()
        expect(records.at(-1).networkCategory).toBeUndefined()
        expect(JSON.stringify(records)).not.toContain(networkCode)
      } else {
        expect(error.cause).toEqual({ code: networkCode })
        expect(records.at(-1)).toMatchObject({ networkCode, networkCategory: 'TIMEOUT' })
      }
    }
  })

  it('only fills a missing public requestId on existing structured failures', async () => {
    const original = new LlmError('Tenant safety message', 'CONTENT_FILTER')
    const { adapter, records } = fixture(responses, async () => { throw original })
    const error = await failure(adapter.stream(input))
    expect(normalizeLlmFailure(error)).toMatchObject({ code: original.code, message: original.message, requestId: records[0].operationId })
    const identified = new LlmError('Quota message', 'RATE_LIMIT', { requestId: 'existing', status: 429 })
    const second = fixture(responses, async () => { throw identified })
    expect(await failure(second.adapter.stream(input))).toBe(identified)
  })

  it('preserves native AbortError and signal cancellation identity', async () => {
    const abort = new DOMException('Aborted', 'AbortError')
    const first = fixture(responses, async () => { throw abort })
    expect(await failure(first.adapter.stream(input))).toBe(abort)
    expect(first.records.at(-1).event).toBe('model_cancelled')
    const controller = new AbortController()
    const reason = new TypeError('terminated')
    const second = fixture(responses, async () => { controller.abort(reason); throw reason })
    expect(await failure(second.adapter.stream({ ...input, signal: controller.signal }))).toBe(reason)
    expect(second.records.at(-1).event).toBe('model_cancelled')
  })

  it('does not convert preparation failures or UNKNOWN_MODEL into transport', async () => {
    const request = vi.fn()
    const { adapter, records } = fixture(responses, request)
    expect(normalizeLlmFailure(await failure(adapter.stream({ ...input, model: 'absent' })))).toMatchObject({ code: 'UNKNOWN_MODEL' })
    expect(records.at(-1).phase).toBe('preparation')
    expect(request).not.toHaveBeenCalled()
    const serialization = new TypeError('fetch failed')
    const messages = []; messages.some = () => { throw serialization }
    expect(await failure(adapter.stream({ ...input, messages }))).toBe(serialization)
  })

  it('keeps image-read network-shaped errors in preparation and avoids model fetch', async () => {
    const native = new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } })
    const request = vi.fn()
    const { adapter, records } = fixture(responses, request, {
      models: () => [{ id: input.model, capabilities: { streaming: true, responses, vision: true } }],
      readImage: async () => { throw native }
    })
    const messages = [{ role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'synthetic-image' } }] }]
    expect(await failure(adapter.stream({ ...input, messages }))).toBe(native)
    expect(records.at(-1).phase).toBe('preparation')
    expect(request).not.toHaveBeenCalled()
  })

  it('preserves a native AbortError thrown by the response reader', async () => {
    const native = new DOMException('Aborted', 'AbortError')
    const { adapter, records } = fixture(responses, async () => brokenResponse(responses, native, { 'x-request-id': 'abort-request' }))
    expect(await failure(adapter.stream(input))).toBe(native)
    expect(records.at(-1)).toMatchObject({ event: 'model_cancelled', requestId: 'abort-request', phase: 'stream_read' })
  })

  it('handles a real Node HTTP socket disconnect after response headers without retry', async () => {
    let attempts = 0
    const server = createServer((req, res) => {
      attempts++
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-request-id': 'node-socket-request', 'x-trace-id': 'node-socket-trace' })
      res.write(prefix(responses))
      setTimeout(() => res.destroy(), 20)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const { adapter, records } = fixture(responses, (body, signal, headers) => fetch('http://127.0.0.1:' + server.address().port, { method: 'POST', body: JSON.stringify(body), signal, headers }))
      const error = await failure(adapter.stream(input))
      expect(normalizeLlmFailure(error)).toMatchObject({ code: 'STREAM_CLOSED', requestId: 'node-socket-request' })
      expect(error.failure.status).toBeUndefined()
      expect(records.at(-1)).toMatchObject({ traceId: 'node-socket-trace', requestId: 'node-socket-request', phase: 'stream_read', networkCode: 'UND_ERR_SOCKET' })
      expect(attempts).toBe(1)
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
  })
})

it('keeps onComplete exceptions distinct from a model network failure', async () => {
  const error = new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } })
  const { adapter } = fixture(false, async () => new Response(completeChat, { headers: { 'content-type': 'text/event-stream' } }), { onComplete: () => { throw error } })
  expect(await failure(adapter.stream(input))).toBe(error)
})

it('retains the HTTP envelope status for an invalid non-SSE chat response', async () => {
  const { adapter } = fixture(false, async () => Response.json({}))
  expect(normalizeLlmFailure(await failure(adapter.stream(input)))).toMatchObject({ code: 'INVALID_RESPONSE', status: 200 })
})

it('adds missing correlation to finish.failure business errors while preserving HTTP 200', async () => {
  const { adapter, records } = fixture(false, async () => new Response('event: error\ndata: {"error":{"code":"monthly_token_limit_exceeded","message":"Monthly token limit exceeded"}}\n\n', { headers: { 'content-type': 'text/event-stream' } }))
  const chunks = await collect(adapter.stream(input))
  expect(chunks.at(-1).reason.failure).toMatchObject({ code: 'monthly_token_limit_exceeded', requestId: records[0].operationId })
  expect(chunks.at(-1).reason.failure.status).toBe(200)
})

it('uses the existing UI language reader for bilingual network summaries', async () => {
  vi.stubGlobal('window', {})
  vi.stubGlobal('navigator', { language: 'zh-CN' })
  const { adapter } = fixture(false, async () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }) })
  const error = await failure(adapter.stream(input))
  expect(error.message).toMatch(/无法连接模型服务.*诊断 ID：/)
})
