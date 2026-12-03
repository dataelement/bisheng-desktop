import { randomUUID } from 'node:crypto'
import { createUsageHarness, nextUsageMidnight, usageStatDay } from './usage-harness.js'

export const USAGE_EVENTS_PATH = '/api/v1/dsh/telemetry/events'
const MAX_BODY = 256 * 1024
const MAX_QUERY_BYTES = 64 * 1024
const MAX_BYTES = 512 * 1024
const TTL = 60_000
const common = ['event_type', 'schema_version', 'capture_version']
const fields = {
  dsh_user_submission: ['submission_id', 'agent_session_id', 'root_session_id', 'root_resolution_reason', 'accepted_at_ms', 'query_text', 'has_attachment'],
  dsh_agent_span: ['span_id', 'agent_session_id', 'root_session_id', 'parent_session_id', 'span_type', 'observed_at_ms', 'boundary_kind', 'started_at_ms', 'ended_at_ms', 'turn', 'step', 'related_call_id', 'wait_scope', 'source_start_seq', 'source_end_seq', 'partial_reason'],
  dsh_client_capture: ['collector_instance_id', 'observed_at_ms', 'runtime']
}
const reasons = ['capture_gap', 'missing_start', 'missing_end', 'root_unresolved', 'clock_invalid', 'wait_unresolved']
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const identifier = value => typeof value === 'string' && [...value].length >= 1 && [...value].length <= 128 && /^\S+$/u.test(value)
const timestamp = value => Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
const invalid = () => Object.assign(new Error('Invalid usage telemetry event.'), { status: 400 })

/** Mirrors the strict v1 DTO. Only a submission can carry its own query text. */
export function parseUsageEventBatch(value) {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'events,version' || value.version !== 1 ||
      !Array.isArray(value.events) || value.events.length < 1 || value.events.length > 32) throw invalid()
  for (const event of value.events) {
    if (!object(event) || !Object.hasOwn(fields, event.event_type)) throw invalid()
    const allowed = [...common, ...fields[event.event_type]]
    if (Object.keys(event).some(key => !allowed.includes(key))) throw invalid()
    for (const key of ['schema_version', 'capture_version']) if (event[key] !== undefined && event[key] !== 1) throw invalid()
    for (const [key, item] of Object.entries(event)) {
      if (item == null) continue
      if (key.endsWith('_id') && !identifier(item)) throw invalid()
      if (key.endsWith('_ms') && !timestamp(item)) throw invalid()
      if (['turn', 'step', 'source_start_seq', 'source_end_seq'].includes(key) && (!Number.isSafeInteger(item) || item < 0)) throw invalid()
    }
    if (event.event_type === 'dsh_user_submission') {
      if (!identifier(event.submission_id) || !identifier(event.agent_session_id) || !timestamp(event.accepted_at_ms) ||
          !Object.hasOwn(event, 'query_text') || typeof event.has_attachment !== 'boolean' ||
          (event.root_resolution_reason != null && event.root_resolution_reason !== 'root_unresolved')) throw invalid()
      if (event.query_text !== null && (typeof event.query_text !== 'string' ||
          Buffer.byteLength(event.query_text, 'utf8') > MAX_QUERY_BYTES ||
          Buffer.from(event.query_text, 'utf8').toString('utf8') !== event.query_text)) throw invalid()
    } else if (event.event_type === 'dsh_client_capture') {
      if (!identifier(event.collector_instance_id) || !timestamp(event.observed_at_ms) || !['desktop', 'web'].includes(event.runtime)) throw invalid()
    } else {
      if (!identifier(event.span_id) || !identifier(event.agent_session_id) || !timestamp(event.observed_at_ms) ||
          !['driver', 'model', 'tool', 'wait_user', 'retry_backoff'].includes(event.span_type) ||
          !['closed', 'aborted', 'day_split', 'gap'].includes(event.boundary_kind) ||
          (event.partial_reason != null && !reasons.includes(event.partial_reason)) ||
          (event.wait_scope != null && !['call', 'agent'].includes(event.wait_scope)) ||
          (event.wait_scope === 'call' && !identifier(event.related_call_id))) throw invalid()
      if (event.boundary_kind === 'gap') {
        if (event.ended_at_ms != null || !reasons.includes(event.partial_reason)) throw invalid()
      } else if (!timestamp(event.started_at_ms) || !timestamp(event.ended_at_ms) ||
                 event.ended_at_ms < event.started_at_ms || event.ended_at_ms > event.observed_at_ms) throw invalid()
    }
  }
  const encoded = JSON.stringify(value)
  if (Buffer.byteLength(encoded, 'utf8') > MAX_BODY) throw Object.assign(new Error('Usage telemetry payload is too large.'), { status: 413 })
  const copy = JSON.parse(encoded)
  for (const event of copy.events) Object.freeze(event)
  Object.freeze(copy.events)
  return Object.freeze(copy)
}

export function parseUsageAccepted(value, expectedCount) {
  if (!object(value) || (value.status_code !== undefined && value.status_code !== 200)) throw invalid()
  const data = Object.hasOwn(value, 'data') ? value.data : value
  if (!object(data) || Object.keys(data).sort().join(',') !== 'accepted_count,ingest_status' ||
      data.accepted_count !== expectedCount || data.ingest_status !== 'queued') throw invalid()
  return { accepted_count: data.accepted_count, ingest_status: 'queued' }
}

function ready(state) {
  return state?.connected === true && state.usage_telemetry?.version === 1 &&
    typeof state.connectionKey === 'string' && state.connectionKey.length > 0 &&
    Number.isSafeInteger(state.usageTelemetryEpoch) && state.usageTelemetryEpoch >= 0
}

const eventKey = event => event.event_type === 'dsh_user_submission'
  ? `s:${event.submission_id}`
  : event.event_type === 'dsh_client_capture'
    ? `c:${event.collector_instance_id}:${usageStatDay(event.observed_at_ms)}`
    : JSON.stringify(['p', event.span_id, event.boundary_kind, event.started_at_ms ?? null, event.ended_at_ms ?? null])

/** Bounded ordinary telemetry. queued confirms server admission, not durable storage. */
export function createUsageTelemetry({ ctx, send, runtime = 'desktop', now = Date.now, note = () => {} }) {
  const pending = new Map()
  const drops = new Map()
  const instance = randomUUID()
  let state
  let identity = ''
  let generation = 0
  let ownerConnection = ''
  let ownerEpoch
  let bytes = 0
  let disposed = false
  let timer
  let captureTimer
  let running
  const diagnose = (reason, count = 1) => drops.set(reason, (drops.get(reason) ?? 0) + count)
  const emitNotes = () => {
    for (const [reason, count] of drops) note(reason, { count, capture_version: 1 })
    drops.clear()
  }
  const remove = key => {
    const item = pending.get(key)
    if (item) bytes -= item.cost
    pending.delete(key)
  }
  const expire = () => {
    for (const [key, item] of pending) if (now() - item.created >= TTL) { remove(key); diagnose('expired') }
  }
  const schedule = () => {
    clearTimeout(timer)
    if (disposed || !identity || running || !pending.size) return
    const due = Math.min(...[...pending.values()].map(item => item.due))
    timer = setTimeout(() => { void flush() }, Math.max(0, due - now()))
    timer.unref?.()
  }
  const enqueue = event => {
    if (disposed || !identity) return false
    let clean
    try { clean = parseUsageEventBatch({ version: 1, events: [event] }).events[0] } catch { diagnose('invalid_event'); return false }
    expire()
    const key = eventKey(clean)
    if (pending.has(key)) return true
    const cost = Buffer.byteLength(JSON.stringify(clean), 'utf8')
    if (pending.size >= 256 || bytes + cost > MAX_BYTES) { diagnose('overflow'); return false }
    pending.set(key, { event: clean, cost, created: now(), due: now() + 1000, attempts: 0 })
    bytes += cost
    if (pending.size >= 32) for (const item of pending.values()) item.due = Math.min(item.due, now())
    schedule()
    return true
  }
  const harness = createUsageHarness({ ctx, emit: enqueue, isActive: () => Boolean(identity), now, note })
  const capture = () => {
    clearTimeout(captureTimer)
    if (disposed || !identity) return
    if (!timestamp(now())) { diagnose('invalid_clock'); return }
    enqueue({ event_type: 'dsh_client_capture', schema_version: 1, capture_version: 1,
      collector_instance_id: instance, observed_at_ms: now(), runtime })
    const boundary = nextUsageMidnight(now())
    captureTimer = setTimeout(capture, Math.max(1, boundary - now()))
    captureTimer.unref?.()
  }
  const flush = async () => {
    if (running || disposed || !identity) return
    expire()
    emitNotes()
    const selected = []
    let payloadBytes = Buffer.byteLength('{"version":1,"events":[]}', 'utf8')
    for (const entry of pending) {
      const item = entry[1]
      if (item.due > now()) continue
      const cost = item.cost + (selected.length ? 1 : 0)
      if (selected.length >= 32 || payloadBytes + cost > MAX_BODY) break
      selected.push(entry)
      payloadBytes += cost
    }
    if (!selected.length) { schedule(); return }
    const current = generation
    const controller = new AbortController()
    running = controller
    const body = { connectionKey: state.connectionKey, usageTelemetryEpoch: state.usageTelemetryEpoch,
      batch: { version: 1, events: selected.map(([, item]) => item.event) } }
    let timeout
    let abortListener
    let retry = false
    try {
      const aborted = new Promise((_, reject) => {
        abortListener = () => reject(Object.assign(new Error('Usage telemetry send cancelled.'), { status: 503 }))
        controller.signal.addEventListener('abort', abortListener, { once: true })
      })
      timeout = setTimeout(() => controller.abort(), 5000)
      const result = await Promise.race([Promise.resolve().then(() => send(body, controller.signal)), aborted])
      if (generation === current) parseUsageAccepted(result, body.batch.events.length)
    } catch (error) {
      const status = error?.status
      retry = !status || status === 429 || status >= 500
      if (generation === current && !retry) diagnose('rejected', selected.length)
    } finally {
      clearTimeout(timeout)
      if (abortListener) controller.signal.removeEventListener('abort', abortListener)
      if (running === controller) running = undefined
      if (generation === current) {
        for (const [key, item] of selected) {
          if (pending.get(key) !== item) continue
          if (retry && item.attempts < 2 && now() - item.created < TTL) {
            item.attempts++
            item.due = now() + 1000 * item.attempts
          } else { remove(key); if (retry) diagnose('exhausted') }
        }
        expire()
        emitNotes()
      }
      schedule()
    }
  }
  const reset = (retire = true) => {
    generation++
    clearTimeout(timer); clearTimeout(captureTimer)
    running?.abort()
    running = undefined
    if (pending.size) diagnose('connection_changed', pending.size)
    pending.clear(); bytes = 0
    harness.reset({ retire })
    emitNotes()
  }
  return {
    enqueue, flush,
    ingest(next) {
      if (disposed) return
      const key = ready(next) ? `${next.connectionKey}:${next.usageTelemetryEpoch}` : ''
      const changed = key !== identity
      const connection = next?.connected === true && typeof next.connectionKey === 'string' ? next.connectionKey : ''
      const epoch = Number.isSafeInteger(next?.usageTelemetryEpoch) ? next.usageTelemetryEpoch : undefined
      const ownerChanged = connection !== ownerConnection || (epoch !== undefined && ownerEpoch !== undefined && epoch !== ownerEpoch)
      if (changed || ownerChanged) reset(ownerChanged)
      ownerConnection = connection
      if (ownerChanged || epoch !== undefined) ownerEpoch = epoch
      state = next
      identity = key
      if ((changed || ownerChanged) && key) capture()
      schedule()
    },
    status() { expire(); return { pending: pending.size, bytes } },
    dispose() { if (!disposed) { disposed = true; identity = ''; reset(); harness.dispose() } }
  }
}

/** Headless retains the existing Desktop bearer; no web-cookie exchange occurs here. */
export function createUsageHttpSender({ getState, getSessionAuth, refreshAfter401, fetchImpl = fetch }) {
  return async (request, signal) => {
    if (!object(request) || Object.keys(request).sort().join(',') !== 'batch,connectionKey,usageTelemetryEpoch') throw invalid()
    const batch = parseUsageEventBatch(request.batch)
    const assertCurrent = () => {
      const state = getState()
      if (!ready(state) || state.connectionKey !== request.connectionKey || state.usageTelemetryEpoch !== request.usageTelemetryEpoch) {
        throw Object.assign(new Error('Enterprise usage connection changed.'), { status: 409 })
      }
      signal?.throwIfAborted()
    }
    assertCurrent()
    const original = await getSessionAuth()
    const identity = auth => JSON.stringify([auth?.base, auth?.user?.id, auth?.tenant?.id, auth?.tokens?.session_id])
    const originalIdentity = identity(original)
    if (!original?.base || !original?.tokens?.access_token || !original?.user?.id || !original?.tenant?.id) throw Object.assign(new Error('Enterprise session unavailable.'), { status: 401 })
    for (let attempt = 0; attempt < 2; attempt++) {
      assertCurrent()
      const auth = await getSessionAuth()
      assertCurrent()
      if (!auth?.tokens?.access_token || identity(auth) !== originalIdentity) throw Object.assign(new Error('Enterprise usage connection changed.'), { status: 409 })
      const response = await fetchImpl(new URL(USAGE_EVENTS_PATH, auth.base).toString(), {
        method: 'POST', redirect: 'error', cache: 'no-store', signal,
        headers: { authorization: `Bearer ${auth.tokens.access_token}`, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(batch)
      })
      assertCurrent()
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel()
        await refreshAfter401(auth.tokens.access_token, request.connectionKey)
        assertCurrent()
        continue
      }
      if (!response.ok) {
        await response.body?.cancel()
        throw Object.assign(new Error('Usage telemetry request failed.'), { status: response.status })
      }
      const result = parseUsageAccepted(await response.json(), batch.events.length)
      assertCurrent()
      return result
    }
    throw Object.assign(new Error('Usage telemetry request failed.'), { status: 503 })
  }
}
