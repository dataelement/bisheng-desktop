import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUsageTelemetry, parseUsageEventBatch, createUsageHttpSender } from '../packages/dsh-desktop-enterprise/usage-telemetry.js'

// 覆盖 AC: AC-03、AC-04、AC-20、AC-21、AC-22、AC-23、AC-28、AC-41。
const handles = []
afterEach(() => { for (const h of handles.splice(0)) h.dispose(); vi.useRealTimers() })
const input = id => ({ event_type: 'dsh_user_submission', submission_id: id, agent_session_id: 'root', root_session_id: 'root', accepted_at_ms: Date.now(), query_text: '本次输入', has_attachment: false })
const state = (overrides = {}) => ({ connected: true, connectionKey: 'conn-a', usageTelemetryEpoch: 1, usage_telemetry: { version: 1 }, ...overrides })

function setup(send = async body => ({ accepted_count: body.batch.events.length, ingest_status: 'queued' })) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-30T01:00:00Z'))
  const notes = [], ctx = { on: () => () => {} }
  const upload = vi.fn(send)
  const h = createUsageTelemetry({ ctx, send: upload, note: (reason, details) => notes.push({ reason, ...details }) })
  handles.push(h)
  return { h, upload, notes }
}

describe('bounded best-effort usage telemetry', () => {
  it('accepts submission details and rejects identity, unrelated content and automatic classification', () => {
    vi.useFakeTimers(); vi.setSystemTime(1000)
    expect(parseUsageEventBatch({ version: 1, events: [input('a')] }).events).toHaveLength(1)
    for (const fields of [{ tenant_id: 1 }, { user_id: 2 }, { content: 'private' }, { trigger_source: 'auto' }]) {
      expect(() => parseUsageEventBatch({ version: 1, events: [{ ...input('a'), ...fields }] })).toThrow()
    }
    expect(() => parseUsageEventBatch({ version: 1, events: [input('a'), ...Array(32).fill(input('b'))] })).toThrow()
  })

  // F002 覆盖 AC: AC-02, AC-08, AC-23, AC-24, AC-27, AC-28.
  it('submission details: requires both fields with strict text and attachment values', () => {
    vi.useFakeTimers(); vi.setSystemTime(1000)
    for (const field of ['query_text', 'has_attachment']) {
      const event = input('missing'); delete event[field]
      expect(() => parseUsageEventBatch({ version: 1, events: [event] })).toThrow()
    }
    for (const fields of [{ query_text: 1 }, { query_text: '\ud800' }, { query_text: 'x'.repeat(65537) }, { has_attachment: 'false' }, { has_attachment: 0 }, { has_attachment: null }]) {
      expect(() => parseUsageEventBatch({ version: 1, events: [{ ...input('invalid'), ...fields }] })).toThrow()
    }
    expect(parseUsageEventBatch({ version: 1, events: [{ ...input('file'), query_text: '', has_attachment: true }] }).events[0].query_text).toBe('')
    expect(parseUsageEventBatch({ version: 1, events: [{ ...input('unavailable'), query_text: null }] }).events[0].query_text).toBeNull()
  })

  it('submission details: splits by JSON bytes without losing the unselected submissions', async () => {
    const h = setup(); h.h.ingest(state())
    for (let i = 0; i < 5; i++) h.h.enqueue({ ...input(`large-${i}`), query_text: 'x'.repeat(65536) })
    await vi.advanceTimersByTimeAsync(2000)
    expect(h.upload.mock.calls.length).toBeGreaterThanOrEqual(2)
    const batches = h.upload.mock.calls.map(([request]) => request.batch)
    for (const batch of batches) {
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(256 * 1024)
      expect(batch.events.length).toBeLessThanOrEqual(32)
    }
    expect(batches.flatMap(batch => batch.events).filter(event => event.event_type === 'dsh_user_submission').map(event => event.submission_id)).toEqual(Array.from({ length: 5 }, (_, i) => `large-${i}`))
    expect(h.h.status().pending).toBe(0)
  })

  it('requires advertised capability and sends a daily support marker with accepted events', async () => {
    const h = setup()
    h.h.ingest(state({ usage_telemetry: undefined }))
    h.h.enqueue(input('ignored'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.upload).not.toHaveBeenCalled()
    h.h.ingest(state())
    h.h.enqueue(input('a'))
    await vi.advanceTimersByTimeAsync(1000)
    const body = h.upload.mock.calls[0][0]
    expect(body.batch.events.map(e => e.event_type)).toEqual(['dsh_client_capture', 'dsh_user_submission'])
    expect(body).toMatchObject({ connectionKey: 'conn-a', usageTelemetryEpoch: 1 })
  })

  it('retries the identical logical payload at most twice and clears it on connection changes', async () => {
    const h = setup(async () => { throw Object.assign(new Error('down'), { status: 503 }) })
    h.h.ingest(state())
    h.h.enqueue(input('a'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.upload).toHaveBeenCalledTimes(3)
    expect(h.upload.mock.calls[0][0]).toEqual(h.upload.mock.calls[1][0])
    h.h.enqueue(input('old'))
    h.h.ingest(state({ connectionKey: 'conn-b', usageTelemetryEpoch: 2 }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.upload.mock.calls.at(-1)[0].batch.events.some(e => e.submission_id === 'old')).toBe(false)
  })

  it('bounds queue memory and does not keep expired events while a send is stuck', async () => {
    const h = setup(async () => new Promise(() => {}))
    h.h.ingest(state())
    for (let i = 0; i < 1000; i++) h.h.enqueue(input(String(i)))
    expect(h.h.status().pending).toBeLessThanOrEqual(256)
    expect(h.h.status().bytes).toBeLessThanOrEqual(512 * 1024)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(h.h.status().pending).toBe(0)
    expect(h.notes.some(n => n.reason === 'overflow')).toBe(true)
  })

  it('Headless uses original Desktop bearer and rejects responses after an account switch', async () => {
    let current = state()
    let finish
    const fetchImpl = vi.fn(async (_url, init) => {
      expect(init.headers.authorization).toBe('Bearer desktop-access')
      return new Promise(resolve => { finish = resolve })
    })
    const sender = createUsageHttpSender({
      getState: () => current,
      getSessionAuth: async () => ({ base: 'https://enterprise.example', user: { id: 'u1' }, tenant: { id: 't1' }, tokens: { access_token: 'desktop-access', session_id: 's1' } }),
      refreshAfter401: async () => {}, fetchImpl
    })
    const promise = sender({ connectionKey: 'conn-a', usageTelemetryEpoch: 1, batch: { version: 1, events: [input('a')] } })
    await Promise.resolve(); await Promise.resolve()
    current = state({ connectionKey: 'conn-b' })
    finish(Response.json({ status_code: 200, data: { accepted_count: 1, ingest_status: 'queued' } }))
    await expect(promise).rejects.toMatchObject({ status: 409 })
    expect(fetchImpl.mock.calls[0][0]).toBe('https://enterprise.example/api/v1/dsh/telemetry/events')
  })

  it('does not let an old send completion remove or acknowledge new-account events', async () => {
    let finish
    const h = setup(async body => new Promise(resolve => { finish = () => resolve({ accepted_count: body.batch.events.length, ingest_status: 'queued' }) }))
    h.h.ingest(state())
    h.h.enqueue(input('old'))
    await vi.advanceTimersByTimeAsync(1000)
    const oldFinish = finish
    h.h.ingest(state({ connectionKey: 'conn-b', usageTelemetryEpoch: 2 }))
    h.h.enqueue(input('new'))
    oldFinish()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.h.status().pending).toBe(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.upload.mock.calls.at(-1)[0].batch.events.map(e => e.submission_id).filter(Boolean)).toEqual(['new'])
  })

  it('refreshes rejected Headless Desktop access once without a web-cookie exchange', async () => {
    let token = 'old-access'
    const refreshAfter401 = vi.fn(async () => { token = 'new-access' })
    const fetchImpl = vi.fn(async (_url, init) => init.headers.authorization === 'Bearer old-access'
      ? new Response('', { status: 401 })
      : Response.json({ status_code: 200, data: { accepted_count: 1, ingest_status: 'queued' } }))
    const send = createUsageHttpSender({ getState: () => state(), refreshAfter401, fetchImpl,
      getSessionAuth: async () => ({ base: 'https://enterprise.example', user: { id: 'u1' }, tenant: { id: 't1' }, tokens: { access_token: token, session_id: 'session-1' } }) })
    await expect(send({ connectionKey: 'conn-a', usageTelemetryEpoch: 1, batch: { version: 1, events: [input('request')] } })).resolves.toEqual({ accepted_count: 1, ingest_status: 'queued' })
    expect(refreshAfter401).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fetchImpl.mock.calls.every(([, init]) => !('cookie' in init.headers))).toBe(true)
  })
})
