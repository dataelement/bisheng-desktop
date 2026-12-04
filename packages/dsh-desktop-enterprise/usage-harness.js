import { createHash, randomUUID } from 'node:crypto'

const DAY_MS = 86_400_000
const MAX_OPEN = 4096
const MAX_QUERY_BYTES = 64 * 1024
const MAX_SUBMISSION_BYTES = 128 * 1024
const validId = value => typeof value === 'string' && value.length > 0 && [...value].length <= 128 && /^\S+$/u.test(value)
const validTime = value => Number.isSafeInteger(value) && value >= 0 && Number.isFinite(new Date(value).getTime())
const hash = parts => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const isUserInput = message => message?.source?.kind === 'user' && Array.isArray(message.content) &&
  message.content.some(part => part && typeof part === 'object' && typeof part.type === 'string' &&
    (part.type !== 'text' || (typeof part.text === 'string' && part.text.trim())))
const isOwnerInput = message => isUserInput(message) ||
  (message?.source?.kind === 'retry' && validId(message.source.rpcId))

// Desktop serializes non-image file chips as @path / @"path with spaces".
// Match the current reference grammar, preserving canonical session references,
// punctuation and all text outside file tokens. Never read files or alter input.
function sessionReferenceBoundary(text, start) {
  for (let index = start + 2; index < text.length; index++) {
    if (text[index] === '\\') {
      if (index + 1 === text.length || '\r\n\u2028\u2029'.includes(text[index + 1])) return { invalidUntil: index + 2 }
      index++
    } else if (text[index] === ']') {
      const suffix = /\(dsh-session:[A-Za-z0-9_-]+\)/y
      suffix.lastIndex = index + 1
      return suffix.exec(text) ? { end: suffix.lastIndex } : { invalidUntil: index + 1 }
    }
  }
  return { invalidUntil: text.length }
}

function withoutFileReferences(text) {
  const tokens = /(?<!\S)(?:@"[^"\r\n]+"|@[^"\s]+)/gu
  const chunks = []
  let attached = false
  let cursor = 0
  let invalidUntil = 0
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0]
    chunks.push(text.slice(cursor, match.index))
    if (token.startsWith('@[') && match.index >= invalidUntil) {
      // Every candidate before the same unescaped ] fails together. Remember
      // that edge so repeated unfinished @[ tokens never rescan the same tail.
      const boundary = sessionReferenceBoundary(text, match.index)
      if (boundary.end !== undefined) {
        chunks.push(text.slice(match.index, boundary.end))
        cursor = tokens.lastIndex = boundary.end
        continue
      }
      invalidUntil = boundary.invalidUntil
    }
    attached = true
    chunks.push(token.startsWith('@"') ? '' : token.match(/[.,;:!?，。；：！？]+$/u)?.[0] ?? '')
    cursor = tokens.lastIndex
  }
  chunks.push(text.slice(cursor))
  return { query: chunks.join(''), attached }
}

// Read only the accepted input, before model-facing file/attachment expansion.
function submissionDetails(content, note) {
  let has_attachment = content.some(part => part?.type === 'file' || part?.type === 'image')
  const unavailable = reason => {
    note(reason, { count: 1 })
    return { query_text: null, has_attachment }
  }
  try {
    const texts = []
    let invalid = false
    for (const part of content) {
      if (part?.type === 'file' || part?.type === 'image') continue
      if (part?.type !== 'text' || typeof part.text !== 'string') invalid = true
      else texts.push(part.text)
    }
    // Text blocks form one input: a file token or email can cross a block edge.
    const { query, attached } = withoutFileReferences(texts.join(''))
    has_attachment ||= attached
    if (invalid) return unavailable('query_invalid_content')
    if (Buffer.byteLength(query, 'utf8') > MAX_QUERY_BYTES) return unavailable('query_too_large')
    if (Buffer.from(query, 'utf8').toString('utf8') !== query) return unavailable('query_invalid_text')
    const referenceOnly = attached && !query.trim()
    return { query_text: referenceOnly ? '' : query, has_attachment }
  } catch {
    // Optional collection must not change an already accepted business submission.
    return unavailable('query_capture_failed')
  }
}

/** Collection starts after 2026: Shanghai has UTC+08 throughout this supported period. */
export const usageStatDay = ms => new Date(ms + 8 * 3_600_000).toISOString().slice(0, 10)
export const nextUsageMidnight = ms => Math.floor((ms + 8 * 3_600_000) / DAY_MS + 1) * DAY_MS - 8 * 3_600_000

/** rc.5 public event bindings only. Never folds/replays logs or changes a model/tool decision. */
export function createUsageHarness({ ctx, emit, isActive = () => true, now = Date.now, note = () => {} }) {
  const open = new Map()
  const roots = new Map()
  const reads = new Map()
  const seen = new Map()
  const submissions = new Map()
  // Bounded in-memory generations isolate old input/turns; no per-viewer credential pool.
  const inputOwners = new Map()
  const knownSessions = new Map()
  const retiredRoots = new Map()
  const retiredTurns = new Map()
  const sessionOwners = new Map()
  const rootOwners = new Map()
  const turnOwners = new Map()
  const turnStarts = new Map()
  const uncertainTurns = new Map()
  const restrictedRoots = new Map()
  const signals = new Map()
  const requestCleanups = new Set()
  const subscriptions = []
  let generation = 0
  let ownerGeneration = 0
  let disposed = false
  let midnightTimer
  const touch = (map, key, value, max = 512) => {
    map.delete(key)
    map.set(key, value)
    if (map.size > max) map.delete(map.keys().next().value)
  }
  const service = name => ctx?.get?.(name) ?? ctx?.[name]
  const active = () => !disposed && isActive()
  const turnKey = (id, turn) => JSON.stringify([id, turn])
  const rememberSession = header => {
    if (validId(header?.id)) touch(knownSessions, header.id, {
      id: header.id, origin: header.origin, parentSession: header.parentSession
    })
  }
  const messageKeys = message => [
    ...(validId(message?.id) ? [`message:${message.id}`] : []),
    ...(validId(message?.source?.rpcId) ? [`request:${message.source.rpcId}`] : [])
  ]
  // rc.5 delegates initial child tasks as kind=user without rpcId. That is not a human submission.
  const unattributedChildInput = (header, message) => header?.origin === 'subagent' &&
    ['user', 'retry'].includes(message?.source?.kind) && !validId(message.source.rpcId)
  const oldInput = message => messageKeys(message).some(key => inputOwners.has(key) && inputOwners.get(key) !== ownerGeneration)
  const guarded = (phase, fn) => (...args) => {
    try { return fn(...args) } catch { note('capture_error', { phase }) }
  }
  const listen = (name, fn, options = {}) => {
    const dispose = ctx?.on?.(name, fn, { global: true, ...options })
    if (typeof dispose === 'function') subscriptions.push(dispose)
  }

  const resolveRoot = header => {
    if (!validId(header?.id)) return Promise.resolve(null)
    if (roots.has(header.id)) return Promise.resolve(roots.get(header.id))
    if (reads.has(header.id)) return reads.get(header.id)
    if (reads.size >= 512) return Promise.resolve(null)
    const controller = new AbortController()
    const current = generation
    let timeout
    const read = async () => {
      const visited = new Set()
      let item = header
      for (let depth = 0; depth < 32; depth++) {
        if (current !== generation || controller.signal.aborted || !validId(item?.id) || visited.has(item.id)) return null
        visited.add(item.id)
        if (item.origin !== 'subagent') return item.id
        const parent = item.parentSession
        if (!validId(parent)) return null
        const hot = service('sessions')?.get?.(parent)
        if (hot?.header) { item = hot.header; continue }
        const query = service('sessionQuery')
        if (typeof query?.observeSession !== 'function') return null
        const observation = await query.observeSession(parent, { projectionMode: 'none', signal: controller.signal })
        try { item = observation.header } finally {
          if (typeof observation[Symbol.dispose] === 'function') observation[Symbol.dispose]()
          else observation.dispose?.()
        }
      }
      return null
    }
    const pending = Promise.race([
      read(),
      new Promise(resolve => { timeout = setTimeout(() => { controller.abort(); resolve(null) }, 500); timeout.unref?.() })
    ]).catch(() => null).then(root => {
      if (root && current === generation) touch(roots, header.id, root)
      return root
    }).finally(() => {
      clearTimeout(timeout)
      if (reads.get(header.id) === pending) reads.delete(header.id)
    })
    reads.set(header.id, pending)
    return pending
  }

  const publish = (event, header, current = generation, qualityOwner) => {
    const capturedOwner = ownerGeneration
    const explicitOwner = turnOwners.get(turnKey(header.id, event.turn)) === capturedOwner
    void resolveRoot(header).then(root => {
      if (current !== generation || !active()) return
      // A shared/retired root cannot prove its descendants belong to the current owner.
      const restricted = restrictedRoots.has(header.id) || restrictedRoots.has(root) || restrictedRoots.has(header.parentSession)
      if (event.event_type !== 'dsh_user_submission' && qualityOwner !== ownerGeneration) {
        const direct = explicitOwner && capturedOwner === ownerGeneration
        const inherited = root && rootOwners.get(root) === ownerGeneration
        const retired = retiredRoots.has(root ?? header.id) || (!root && retiredRoots.has(header.parentSession))
        if ((!direct && (retired || restricted)) ||
            (!direct && !inherited && !(root === null && sessionOwners.get(header.id) === ownerGeneration))) {
          note('unattributed_execution', { count: 1 })
          return
        }
      }
      const value = { schema_version: 1, capture_version: 1, ...event }
      if (root) value.root_session_id = root
      else if (event.event_type === 'dsh_user_submission') value.root_resolution_reason = 'root_unresolved'
      else value.partial_reason ??= 'root_unresolved'
      if (restricted && event.event_type === 'dsh_agent_span') value.partial_reason ??= 'capture_gap'
      if (value.event_type === 'dsh_user_submission' && value.query_text !== null &&
          Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_SUBMISSION_BYTES) {
        value.query_text = null
        note('query_too_large', { count: 1 })
      }
      try { emit(value) } catch { note('capture_error', { phase: 'enqueue' }) }
    })
  }
  const restrictRoot = header => {
    const current = generation
    sessionOwners.delete(header.id)
    touch(retiredRoots, header.id, true, 2048)
    touch(restrictedRoots, header.id, true, 2048)
    void resolveRoot(header).then(root => {
      if (root && current === generation) {
        touch(retiredRoots, root, true, 2048)
        touch(restrictedRoots, root, true, 2048)
        rootOwners.delete(root)
      }
    })
  }
  const admitOwner = header => {
    const current = generation
    const owner = ownerGeneration
    touch(sessionOwners, header.id, owner)
    void resolveRoot(header).then(root => {
      if (current !== generation || !active()) return
      if (root) touch(rootOwners, root, owner)
      retiredRoots.delete(root ?? header.id)
      retiredRoots.delete(header.id)
    })
  }
  const uncertain = (item, observed) => {
    if (!active() || item.owner !== ownerGeneration || !validTime(observed)) return
    publish({ event_type: 'dsh_agent_span', span_id: hash([item.header.id, 'unattributed', item.turn, item.start, observed]),
      agent_session_id: item.header.id, span_type: 'driver', turn: item.turn,
      boundary_kind: 'gap', partial_reason: 'capture_gap', observed_at_ms: observed,
      ...(validTime(item.start) && item.start <= observed ? { started_at_ms: item.start } : {}) }, item.header, generation, item.owner)
  }
  const observeInputs = (header, turn, messages) => {
    if (!validId(header?.id) || !Number.isSafeInteger(turn) || turn < 0 || !Array.isArray(messages)) return
    const key = turnKey(header.id, turn)
    for (const message of messages) {
      const user = ['user', 'retry'].includes(message?.source?.kind) && !unattributedChildInput(header, message)
      const foreign = message?.source?.principal !== undefined
      const known = messageKeys(message).some(id => inputOwners.get(id) === ownerGeneration)
      const old = oldInput(message)
      // A known generation tracks continuations; only accepted owner input grants ownership.
      if (user && isOwnerInput(message) && !foreign && known && !old) {
        touch(turnOwners, key, ownerGeneration, 4096)
        admitOwner(header)
      }
      if (foreign || old || (user && !known)) {
        // Preserve a closed tombstone when another late claim reaches this turn.
        touch(retiredTurns, key, retiredTurns.has(key) ? retiredTurns.get(key) : header.id, 4096)
        restrictRoot(header)
        for (const [id, op] of open) if (op.header.id === header.id && op.meta.turn === turn) open.delete(id)
        note('unattributed_execution', { count: 1 })
      }
    }
    if (retiredTurns.has(key) && turnOwners.get(key) === ownerGeneration && !uncertainTurns.has(key)) {
      touch(uncertainTurns, key, { header, turn, owner: ownerGeneration, start: turnStarts.get(key) }, 4096)
    }
  }
  const gap = (operation, observed, reason) => {
    if (!validTime(observed)) return
    const { header, start, spanId, meta } = operation
    publish({ event_type: 'dsh_agent_span', agent_session_id: header.id, span_id: spanId,
      span_type: operation.type, boundary_kind: 'gap', observed_at_ms: observed,
      ...(validTime(start) ? { started_at_ms: start } : {}), ...meta, partial_reason: reason }, header)
  }
  const close = (key, end, seq, boundary = 'closed') => {
    const op = open.get(key)
    if (!op) return
    open.delete(key)
    const observed = now()
    if (!validTime(end) || !validTime(observed) || end < op.start || observed < end) {
      gap(op, observed, 'clock_invalid')
      return
    }
    if (boundary !== 'day_split' && end > nextUsageMidnight(op.start) + 5000) {
      // A normal edge can win the event-loop race with an overdue midnight timer.
      gap(op, observed, 'capture_gap')
      return
    }
    publish({ event_type: 'dsh_agent_span', agent_session_id: op.header.id, span_id: op.spanId,
      span_type: op.type, boundary_kind: boundary, started_at_ms: op.start, ended_at_ms: end,
      observed_at_ms: observed, ...op.meta,
      ...(Number.isSafeInteger(seq) && seq >= 0 ? { source_end_seq: seq } : {}) }, op.header)
  }
  const start = (header, type, key, time, meta = {}, seq) => {
    if (!active() || !validId(header?.id) || !validTime(time)) return null
    if (retiredTurns.has(turnKey(header.id, meta.turn))) return null
    rememberSession(header)
    const id = `${header.id}:${key}`
    if (open.has(id)) return id
    const op = { header, type, start: time, spanId: hash([header.id, type, key, time, seq ?? null]), meta: {
      ...(validId(header.parentSession) ? { parent_session_id: header.parentSession } : {}),
      ...meta, ...(Number.isSafeInteger(seq) && seq >= 0 ? { source_start_seq: seq } : {})
    } }
    if (open.size >= MAX_OPEN) { gap(op, now(), 'capture_gap'); note('operation_capacity'); return null }
    open.set(id, op)
    return id
  }
  const closeMatching = (id, predicate, end, seq, boundary = 'closed') => {
    for (const [key, op] of [...open]) if (op.header.id === id && predicate(op)) close(key, end, seq, boundary)
  }
  const clearSignal = key => {
    const item = signals.get(key)
    if (item) item.signal.removeEventListener('abort', item.abort)
    signals.delete(key)
  }

  listen('agent/inbox/inserted', guarded('submission', ({ agent, message }) => {
    const header = agent?.session?.header
    if (!active() || !validId(header?.id)) return
    rememberSession(header)
    // rc.5 omits principal for Host owner/trusted sends. Other principals have no Desktop bearer seam.
    if (message?.source?.principal !== undefined) {
      for (const key of messageKeys(message)) touch(inputOwners, key, -1, 8192)
      restrictRoot(header)
      note('foreign_principal', { count: 1 })
      return
    }
    if (oldInput(message)) { restrictRoot(header); note('retired_input', { count: 1 }); return }
    if (unattributedChildInput(header, message)) {
      // Keep its generation for later account-switch quarantine without granting direct ownership.
      for (const key of messageKeys(message)) if (!inputOwners.has(key)) touch(inputOwners, key, ownerGeneration, 8192)
      note('unattributed_submission', { count: 1 })
      return
    }
    const userInput = isUserInput(message)
    const ownerInput = isOwnerInput(message)
    const oldContinuation = !ownerInput && [...retiredTurns.values()].includes(header.id)
    for (const key of messageKeys(message)) if (!inputOwners.has(key)) touch(inputOwners, key, oldContinuation ? -1 : ownerGeneration, 8192)
    if (oldContinuation) return
    if (ownerInput) admitOwner(header)
    if (!userInput) return
    const id = message.source.rpcId ?? message.id
    if (!validId(id) || submissions.has(id)) return
    const accepted = now()
    if (!validTime(accepted)) return
    touch(submissions, id, true, 4096)
    publish({ event_type: 'dsh_user_submission', submission_id: id, agent_session_id: header.id, accepted_at_ms: accepted,
      ...submissionDetails(message.content, note) }, header)
  }))

  listen('agent/inbox/claimed', guarded('claim', ({ agent, message, turn }) => {
    observeInputs(agent?.session?.header, turn, [message])
  }))

  listen('session/event', guarded('session_event', (session, event) => {
    const header = session?.header
    if (validId(header?.id) && event?.type === 'turn/end') {
      const key = turnKey(header.id, event.data?.turn)
      const mixed = uncertainTurns.get(key)
      if (mixed) uncertain(mixed, event.time)
      uncertainTurns.delete(key)
      turnStarts.delete(key)
      if (retiredTurns.has(key)) {
        // Keep late events quarantined, without classifying new continuations
        // in this session as belonging to an old turn that is still running.
        touch(retiredTurns, key, null, 4096)
        turnOwners.delete(key)
        clearSignal(`${header.id}:${event.data?.turn}`)
        return
      }
    }
    if (!active() || !validId(header?.id) || !Number.isSafeInteger(event?.seq) ||
        event.seq < Math.max(session.firstLiveSeq ?? 0, session.inheritedEventCount ?? 0)) return
    const seenKey = `${header.id}:${event.seq}`
    if (seen.has(seenKey)) return
    touch(seen, seenKey, true, 4096)
    const { turn, step } = event.data ?? {}
    if (retiredTurns.has(turnKey(header.id, turn))) return
    rememberSession(header)
    const meta = { ...(Number.isSafeInteger(turn) && turn >= 0 ? { turn } : {}), ...(Number.isSafeInteger(step) && step >= 0 ? { step } : {}) }
    const at = event.time
    const modelKey = `${header.id}:model:${turn}:${step}`
    switch (event.type) {
      case 'turn/start':
        touch(turnStarts, turnKey(header.id, turn), at, 4096)
        start(header, 'driver', `driver:${turn}`, at, { turn }, event.seq)
        break
      case 'step/start': start(header, 'model', `model:${turn}:${step}`, at, meta, event.seq); break
      case 'assistant/message': case 'assistant/attempt': close(modelKey, at, event.seq); break
      case 'tool/call': {
        const call = event.data.callId
        if (validId(call)) start(header, 'tool', `tool:${call}`, at, { ...meta, related_call_id: call }, event.seq)
        break
      }
      case 'tool/result': close(`${header.id}:tool:${event.data.message?.callId}`, at, event.seq); break
      case 'llm/retry': {
        close(modelKey, at, event.seq)
        const retry = event.data.retryId
        if (validId(retry)) start(header, 'retry_backoff', `retry:${retry}:${event.data.retry}`, at, meta, event.seq)
        break
      }
      case 'llm/retry-started':
        close(`${header.id}:retry:${event.data.retryId}:${event.data.retry}`, at, event.seq)
        start(header, 'model', `model:${turn}:${step}`, at, meta, event.seq)
        break
      case 'step/end': closeMatching(header.id, op => op.meta.turn === turn && op.meta.step === step, at, event.seq); break
      case 'turn/end':
        closeMatching(header.id, op => op.meta.turn === turn, at, event.seq)
        turnOwners.delete(turnKey(header.id, turn))
        clearSignal(`${header.id}:${turn}`)
        break
    }
  }))

  listen('agent/pre-step', async (payload, next) => {
    try {
      const header = payload?.agent?.session?.header
      if (active()) observeInputs(header, payload.turn, payload.messages ?? [])
      if (active() && validId(header?.id) && !retiredTurns.has(turnKey(header.id, payload.turn)) && payload.signal?.addEventListener) {
        const key = `${header.id}:${payload.turn}`
        if (!signals.has(key)) {
          const abort = guarded('abort', () => {
            closeMatching(header.id, op => op.meta.turn === payload.turn, now(), undefined, 'aborted')
            clearSignal(key)
          })
          signals.set(key, { signal: payload.signal, abort })
          payload.signal.addEventListener('abort', abort, { once: true })
          if (payload.signal.aborted) abort()
        }
      }
    } catch { note('capture_error', { phase: 'pre_step' }) }
    return next()
  }, { prepend: true })

  const waiting = async (request, next) => {
    let key
    let cleanup
    try {
      const header = request?.agent?.session?.header
      if (active() && validId(header?.id)) {
        const driver = [...open.values()].find(op => op.header.id === header.id && op.type === 'driver')
        if (driver || ![...retiredTurns.values()].includes(header.id)) {
          const call = request.callId ?? request.wait?.callId
          const meta = { ...(driver?.meta.turn === undefined ? {} : { turn: driver.meta.turn }),
            wait_scope: validId(call) ? 'call' : 'agent', ...(validId(call) ? { related_call_id: call } : { partial_reason: 'wait_unresolved' }) }
          key = start(header, 'wait_user', `wait:${randomUUID()}`, now(), meta)
          if (key && request.signal?.addEventListener) {
            const abort = guarded('wait_abort', () => close(key, now(), undefined, 'aborted'))
            cleanup = () => { request.signal.removeEventListener('abort', abort); requestCleanups.delete(cleanup) }
            requestCleanups.add(cleanup)
            request.signal.addEventListener('abort', abort, { once: true })
            if (request.signal.aborted) abort()
          }
        }
      }
    } catch { note('capture_error', { phase: 'wait_start' }) }
    try { return await next() } finally {
      cleanup?.()
      if (key) guarded('wait_end', () => close(key, now()))()
    }
  }
  listen('approval/request', waiting, { prepend: true })
  listen('user-questions/request', waiting, { prepend: true })

  const cut = (boundary, observed = now()) => {
    if (!active()) return
    for (const item of uncertainTurns.values()) {
      uncertain(item, observed)
      item.start = observed
    }
    for (const [key, op] of [...open]) {
      if (boundary < op.start) continue
      if (!validTime(observed) || observed < boundary || observed - boundary > 5000) {
        open.delete(key)
        gap(op, observed, 'capture_gap')
        if (validTime(observed)) open.set(key, { ...op, start: observed, meta: { ...op.meta, source_start_seq: undefined } })
      } else {
        close(key, boundary, undefined, 'day_split')
        open.set(key, { ...op, start: boundary, meta: { ...op.meta, source_start_seq: undefined } })
      }
    }
  }
  const scheduleMidnight = () => {
    clearTimeout(midnightTimer)
    if (disposed) return
    if (!validTime(now())) { note('capture_error', { phase: 'clock' }); return }
    const boundary = nextUsageMidnight(now())
    midnightTimer = setTimeout(() => { guarded('midnight', () => cut(boundary))(); scheduleMidnight() }, Math.max(1, boundary - now()))
    midnightTimer.unref?.()
  }
  const reset = ({ retire = true } = {}) => {
    generation++
    if (retire) {
      ownerGeneration++
      for (const header of knownSessions.values()) {
        touch(retiredRoots, header.id, true, 2048)
        touch(restrictedRoots, header.id, true, 2048)
        if (header.origin === 'subagent' && validId(header.parentSession)) touch(retiredRoots, header.parentSession, true, 2048)
      }
      for (const root of roots.values()) { touch(retiredRoots, root, true, 2048); touch(restrictedRoots, root, true, 2048) }
      for (const op of open.values()) {
        touch(retiredRoots, op.header.id, true, 2048)
        if (op.header.origin === 'subagent' && validId(op.header.parentSession)) touch(retiredRoots, op.header.parentSession, true, 2048)
        if (Number.isSafeInteger(op.meta.turn)) touch(retiredTurns, turnKey(op.header.id, op.meta.turn), op.header.id, 4096)
      }
    }
    open.clear(); roots.clear(); reads.clear(); seen.clear(); submissions.clear()
    knownSessions.clear()
    sessionOwners.clear(); rootOwners.clear(); turnOwners.clear(); turnStarts.clear(); uncertainTurns.clear()
    for (const key of [...signals.keys()]) clearSignal(key)
    for (const cleanup of [...requestCleanups]) cleanup()
  }
  scheduleMidnight()
  return { cut, reset, dispose() {
    if (disposed) return
    disposed = true
    reset()
    clearTimeout(midnightTimer)
    for (const dispose of subscriptions.splice(0)) dispose()
    inputOwners.clear(); retiredRoots.clear(); retiredTurns.clear()
    restrictedRoots.clear()
  } }
}
