import { afterEach, describe, expect, it, vi } from 'vitest'
import { brokerChat } from '../packages/dsh-desktop-enterprise/model-transport.js'
import { EnterpriseLlmAdapter, responseFailure, parseSseEvents } from '../packages/dsh-desktop-enterprise/openai.js'

afterEach(() => vi.unstubAllGlobals())

describe('model broker transport', () => {
  it('preserves request ID and reports a network error once when the broker closes', async () => {
    const fetch = vi.fn(async (_url, init) => {
      expect(init.headers['x-request-id']).toMatch(/^[a-f0-9-]{36}$/)
      throw new TypeError('private-provider-detail', { cause: { code: 'UND_ERR_SOCKET' } })
    })
    vi.stubGlobal('fetch', fetch)
    const response = await brokerChat({ origin: 'http://127.0.0.1:1', capability: 'synthetic-secret' }, {}, undefined, {})
    const failure = await responseFailure(response)
    expect(failure.code).toBe('network_error')
    expect(failure.message).not.toMatch(/login|private-provider-detail|synthetic-secret/i)
    expect(response.headers.get('x-request-id')).toBe(fetch.mock.calls[0][1].headers['x-request-id'])
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('keeps caller cancellation rather than converting it to a network failure', async () => {
    const controller = new AbortController()
    controller.abort(new Error('caller-cancelled'))
    vi.stubGlobal('fetch', vi.fn(async () => { throw controller.signal.reason }))
    await expect(brokerChat({ origin: 'http://127.0.0.1:1', capability: 'synthetic' }, {}, controller.signal, {})).rejects.toThrow('caller-cancelled')
  })

  it('consumes a structured timeout stream with its original request ID', async () => {
    const adapter = new EnterpriseLlmAdapter({
      providerName: () => 'BiSheng',
      models: () => [{ id: 'bisheng:42', display_name: 'Synthetic', capabilities: { streaming: true, tools: false, reasoning_content: false } }],
      request: async () => new Response('event: error\ndata: {"error":{"code":"upstream_timeout","message":"Enterprise model response timed out."},"request_id":"timeout-request"}\n\n', { headers: { 'content-type': 'text/event-stream' } })
    })
    const events = []
    for await (const event of adapter.stream({ model: 'bisheng:42', messages: [] })) events.push(event)
    expect(events.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'error', failure: { code: 'upstream_timeout', requestId: 'timeout-request' } } })
  })
})


it('keeps the request ID when a partial response is disconnected', async () => {
  let controller
  const body = new ReadableStream({ start(value) { controller = value } })
  const stream = parseSseEvents(body, undefined, undefined, 'partial-request')
  const pending = stream.next()
  controller.enqueue(new TextEncoder().encode('data: {"choices":'))
  controller.error(new TypeError('private-network-details'))
  await expect(pending).rejects.toMatchObject({ code: 'network_error' })
})

it('carries the same ID through the real broker and its structured timeout response', async () => {
  const { startEnterpriseCredentialBroker } = await import('../packages/dsh-desktop-enterprise/desktop/credential-broker.ts')
  let receivedId
  const service = {
    proxyChat: vi.fn(async (_body, _response, _signal, requestId) => {
      receivedId = requestId
      throw Object.assign(new Error('Enterprise model response timed out.'), { status: 504, code: 'upstream_timeout', requestId })
    })
  }
  const broker = await startEnterpriseCredentialBroker(service)
  try {
    const response = await brokerChat({ origin: broker.url, capability: broker.capability }, {}, undefined, {})
    expect(response.status).toBe(504)
    const payload = await response.json()
    expect(receivedId).toMatch(/^[a-f0-9-]{36}$/)
    expect(payload).toMatchObject({ errorCode: 'upstream_timeout', request_id: receivedId })
    expect(service.proxyChat).toHaveBeenCalledOnce()
  } finally {
    await broker.stop()
  }
})
