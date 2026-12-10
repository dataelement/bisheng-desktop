import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EnterpriseLlmAdapter } from '../packages/dsh-desktop-enterprise/openai.js'

const model = { id: 'bisheng:42', display_name: 'Synthetic', capabilities: { streaming: true, tools: true } }
const input = { model: model.id, sessionId: 'synthetic-session', messages: [{ role: 'user', content: [{ type: 'text', text: 'private prompt' }] }] }
const chat = 'data: {"choices":[{"index":0,"delta":{"content":"private output"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
const nativeEvents = [
  { type: 'response.created', response: { id: 'resp_test', status: 'in_progress', output: [] } },
  { type: 'response.output_item.added', output_index: 0, item: { id: 'msg_test', type: 'message', role: 'assistant', status: 'in_progress', content: [] } },
  { type: 'response.content_part.added', item_id: 'msg_test', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
  { type: 'response.output_text.delta', item_id: 'msg_test', output_index: 0, content_index: 0, delta: 'private output' },
  { type: 'response.output_text.done', item_id: 'msg_test', output_index: 0, content_index: 0, text: 'private output' },
  { type: 'response.output_item.done', output_index: 0, item: { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'private output', annotations: [] }] } },
  { type: 'response.completed', response: { id: 'resp_test', status: 'completed', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }
]
const native = nativeEvents.map((event, sequence_number) => `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`).join('')
const sse = (body) => new Response(body, { headers: { 'content-type': 'text/event-stream', 'x-request-id': 'request-test', 'x-trace-id': 'trace-test', authorization: 'Bearer private-credential' } })
async function collect(stream) { const result = []; for await (const chunk of stream) result.push(chunk); return result }
function fixture(responses, request, logSink) {
  const records = []
  const adapter = new EnterpriseLlmAdapter({
    models: () => [{ ...model, capabilities: { ...model.capabilities, responses } }],
    connectionKey: () => 'synthetic-connection', request, requestResponses: request
  })
  console.info.mockImplementation((prefix, json) => { records.push(JSON.parse(json)); logSink?.() })
  return { adapter, records }
}
beforeEach(() => { vi.spyOn(console, 'info').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())

describe.each([false, true])('enterprise model diagnostics (responses=%s)', responses => {
  it('records correlated success and response headers while preserving chunks', async () => {
    const { adapter, records } = fixture(responses, async () => sse(responses ? native : chat))
    const chunks = await collect(adapter.stream(input))
    expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
    expect(records.map(r => r.event)).toEqual(['model_start', 'model_response_headers', 'model_first_event', 'model_finished'])
    expect(records[1]).toMatchObject({ status: 200, requestId: 'request-test', traceId: 'trace-test' })
    expect(chunks[0].type).toBe('block-start')
    expect(records.filter(r => r.event === 'model_first_event')).toHaveLength(1)
    expect(JSON.stringify(console.info.mock.calls)).not.toMatch(/private|Bearer|connection/)
    expect(new Set(records.map(r => r.operationId)).size).toBe(1)
    expect(records[0]).toMatchObject({ protocol: responses ? 'responses' : 'chat_completions', model: model.id, sessionId: input.sessionId, purpose: 'chat' })
    expect(records[0].operationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(records.every(r => r.durationMs >= 0)).toBe(true)
    expect(JSON.stringify(records)).not.toMatch(/private|Bearer|connection/)
  })

  it('records HTTP failure headers before failure without consuming the response twice', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'upstream_error', message: 'private backend message' } }), {
      status: 503, headers: { 'x-request-id': 'http-request', 'x-trace-id': 'http-trace', 'content-type': 'application/json' }
    }))
    const { adapter, records } = fixture(responses, request)
    await expect(collect(adapter.stream(input))).rejects.toMatchObject({ failure: { code: 'upstream_error', requestId: 'http-request', status: 503 } })
    expect(records.map(r => r.event)).toEqual(['model_start', 'model_response_headers', 'model_failed'])
    expect(records[1]).toMatchObject({ status: 503, requestId: 'http-request', traceId: 'http-trace' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(console.info.mock.calls)).not.toContain('private')
  })

  it('retains transport failure identity and logs only bounded failure metadata', async () => {
    const error = Object.assign(new Error('private backend message'), { code: 'TRANSPORT', requestId: 'failed-request', body: 'private body' })
    const request = vi.fn(async () => { throw error })
    const { adapter, records } = fixture(responses, request)
    await expect(collect(adapter.stream(input))).rejects.toBe(error)
    expect(request).toHaveBeenCalledTimes(1)
    expect(records.at(-1)).toMatchObject({ event: 'model_failed', code: 'TRANSPORT', requestId: 'failed-request' })
    expect(records.some(r => r.event === 'model_finished')).toBe(false)
    expect(JSON.stringify(records)).not.toContain('private')
  })

  it('records early consumer return and preserves reader cleanup even when telemetry throws', async () => {
    const cancel = vi.fn()
    const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(responses ? native : chat)) }, cancel })
    const { adapter, records } = fixture(responses, async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }), () => { throw new Error('sink unavailable') })
    const stream = adapter.stream(input)
    expect((await stream.next()).done).toBe(false)
    await stream.return()
    expect(records.at(-1).event).toBe('model_cancelled')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('preserves abort reason when the logging sink throws', async () => {
    const controller = new AbortController()
    const error = new Error('private abort reason')
    const { adapter, records } = fixture(responses, async () => { controller.abort(error); throw error }, () => { throw new Error('sink unavailable') })
    await expect(collect(adapter.stream({ ...input, signal: controller.signal }))).rejects.toBe(error)
    expect(records.at(-1).event).toBe('model_cancelled')
  })

  it('omits unsafe identifiers and unknown purposes', async () => {
    const error = Object.assign(new Error('private message'), { code: 'Bearer private', requestId: 'https://private.invalid' })
    const { adapter, records } = fixture(responses, async () => { throw error })
    await expect(collect(adapter.stream({ ...input, sessionId: 'private session\n', purpose: 'private purpose' }))).rejects.toBe(error)
    expect(records.every(r => r.sessionId === undefined && r.purpose === undefined)).toBe(true)
    expect(records.at(-1).code).toBeUndefined()
    expect(records.at(-1).traceId).toBe(records[0].operationId)
    expect(JSON.stringify(records)).not.toContain('private')
  })
})

it('preserves thrown objects with unsafe diagnostic accessors', async () => {
  const error = { get name() { throw new Error('private accessor') }, get failure() { throw new Error('private accessor') } }
  const { adapter, records } = fixture(false, async () => { throw error })
  await expect(collect(adapter.stream(input))).rejects.toBe(error)
  expect(records.at(-1).event).toBe('model_failed')
  expect(JSON.stringify(records)).not.toContain('private')
})

it('records a finish carrying failure as failed while preserving the finish event', async () => {
  const { adapter, records } = fixture(false, async () => sse('event: error\ndata: {"error":{"code":"upstream_error","message":"private backend message"},"request_id":"failed-request"}\n\n'))
  const chunks = await collect(adapter.stream(input))
  expect(chunks.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'upstream_error', requestId: 'request-test' } } })
  expect(records.at(-1)).toMatchObject({ event: 'model_failed', code: 'upstream_error', requestId: 'request-test' })
  expect(records.some(r => r.event === 'model_finished')).toBe(false)
})
