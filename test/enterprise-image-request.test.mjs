import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, expect, it, vi } from 'vitest'
import { readRequestImageFile } from '@deepseek-ai/dsh-attachment-local'
import { apply as applyEnterprise } from '../packages/dsh-desktop-enterprise/index.js'

const cleanups = []
function modelResponse(responses) {
  const message = { id: 'synthetic-message', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'ok', annotations: [] }] }
  const response = { id: 'synthetic-response', object: 'response', status: 'completed', model: 'bisheng:42', output: [message], usage: null }
  const events = responses ? [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, content: [] } },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response }
  ] : [
    { choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
  ]
  const body = events.map((event, sequence_number) => responses
    ? `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`
    : `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body + (responses ? '' : 'data: [DONE]\n\n'), { headers: { 'content-type': 'text/event-stream' } })
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function fixture(responses) {
  const home = await mkdtemp(join(tmpdir(), 'enterprise-image-request-'))
  cleanups.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const data = await sharp({ create: { width: 2400, height: 2400, channels: 3, background: 'white' } }).png().toBuffer()
  const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: data.length, width: 2400, height: 2400 }
  const readImageRequest = vi.fn((image, target, signal) => readRequestImageFile(
    home, { ref: image, data }, target, { minShrinkFactor: 1.1, byteHeadroom: 0.9 }, signal
  ))
  const requests = []
  const model = { id: 'bisheng:42', display_name: 'Synthetic vision', capabilities: { streaming: true, vision: true, tools: true, responses } }
  const account = { connected: true, connectionKey: 'synthetic-image-account', revision: 1,
    tenant: { id: '1' }, user: { id: '2' }, modelsAvailable: true, models: [model] }
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const path = new URL(url).pathname
    if (path === '/v1/state') return Response.json(account)
    if (path === '/v1/chat' || path === '/v1/responses') {
      requests.push({ path, ...JSON.parse(options.body) })
      return modelResponse(responses)
    }
    if (path === '/v1/market') return Response.json({ status_code: 200, data: { contract_version: 2, enabled: false } })
    return Response.json({ ok: true })
  }))
  let adapter
  applyEnterprise({
    connection: { fetch: { register() {} } },
    get: name => name === 'attachments' ? { readImageRequest } : undefined,
    provide() {},
    inject() {},
    effect: callback => { const dispose = callback(); if (dispose) cleanups.push(dispose) },
    llm: { registerAdapter(_providers, value) {
      adapter = value
      const dispose = () => {}
      dispose.replace = () => {}
      return dispose
    } }
  }, { broker: { origin: 'http://127.0.0.1:1', capability: 'synthetic-private-image-owner' } })
  await vi.waitFor(() => expect(adapter).toBeDefined())
  return { adapter, ref, readImageRequest, requests, model }
}

for (const responses of [false, true]) {
  for (const source of ['text', 'user', 'history', 'tool']) {
    it(`uses the Harness image byte contract for ${responses ? 'Responses' : 'Chat'} ${source} input`, async () => {
      const f = await fixture(responses)
      const text = { role: 'user', content: [{ type: 'text', text: 'Image request maxImageBytes must be a positive integer. Please fix this and continue.' }] }
      const image = { type: 'image', attachment: f.ref }
      const messages = source === 'text' ? [text]
        : source === 'user' ? [{ role: 'user', content: [image] }]
          : source === 'history' ? [{ role: 'user', content: [image] }, { role: 'assistant', content: [{ type: 'text', text: 'noted' }] }, text]
            : [{ role: 'assistant', content: [{ type: 'tool-call', id: 'call-1', name: 'screenshot', arguments: '{}' }] },
              { role: 'tool', callId: 'call-1', content: [image], isError: false }, text]
      const signal = new AbortController().signal
      const events = []
      for await (const event of f.adapter.stream({ model: f.model.id, messages, signal })) events.push(event)
      expect(events.at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } })
      expect(f.requests).toHaveLength(1)
      expect(f.requests[0].path).toBe(responses ? '/v1/responses' : '/v1/chat')
      if (source === 'text') {
        expect(f.readImageRequest).not.toHaveBeenCalled()
      } else {
        expect(f.readImageRequest).toHaveBeenCalledExactlyOnceWith(f.ref, {
          width: 2048, height: 2048, maxImageBytes: 5 * 1024 * 1024, imageTargetBytes: 5 * 1024 * 1024
        }, signal)
        const image = await f.readImageRequest.mock.results[0].value
        expect(image.width).toBeLessThanOrEqual(2048)
        expect(image.height).toBeLessThanOrEqual(2048)
        expect(image.bytes).toBeLessThanOrEqual(5 * 1024 * 1024)
        expect(JSON.stringify(f.requests[0])).toContain(`data:${image.mediaType};base64,`)
      }
    })
  }
}

it('supplies a positive byte limit when the attachment records zero bytes', async () => {
  const f = await fixture(false)
  const target = f.adapter.imageRequestTarget('bisheng-enterprise', f.model.id, { ...f.ref, bytes: 0 })
  expect(target).toEqual({
    width: 2048, height: 2048, maxImageBytes: 5 * 1024 * 1024, imageTargetBytes: 5 * 1024 * 1024
  })
  expect(Number.isSafeInteger(target.maxImageBytes) && target.maxImageBytes > 0).toBe(true)
  expect(Number.isSafeInteger(target.imageTargetBytes) && target.imageTargetBytes > 0).toBe(true)
  expect(target.imageTargetBytes).toBeLessThanOrEqual(target.maxImageBytes)
})
