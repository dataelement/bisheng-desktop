import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// BiSheng default model (desktop 1.6.0, server 3.2.0): the server resolves the employee and
// tenant defaults; "use the last model" and the final fallbacks are resolved here, locally.
export const DEFAULT_MODEL_PATH = '/api/v1/dsh/me/default-model'
export const DEFAULT_MODEL_PROVIDER = 'bisheng-enterprise'

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)
const modelNumber = value => Number.isSafeInteger(value) && value > 0 ? value : null
const optionalName = value => typeof value === 'string' && value.trim() && value.length <= 256 ? value.trim() : undefined

export function enterpriseModelId(id) {
  return `bisheng:${id}`
}

/**
 * Normalize a server DefaultModelState. Older servers omit it; a malformed state is ignored
 * as a whole so new sessions keep the previous "last model" behavior.
 */
export function parseDefaultModelState(value) {
  if (!isObject(value) || !isObject(value.personal) || !isObject(value.tenant) || !isObject(value.effective)) return undefined
  const { personal, tenant, effective } = value
  if (personal.mode !== null && personal.mode !== undefined && personal.mode !== 'model' && personal.mode !== 'last') return undefined
  const mode = personal.mode ?? null
  const personalModel = modelNumber(personal.model_id)
  if (mode === 'model' && personalModel === null) return undefined
  if (!['personal', 'tenant', 'last'].includes(effective.source)) return undefined
  const effectiveModel = effective.source === 'last' ? null : modelNumber(effective.model_id)
  if (effective.source !== 'last' && effectiveModel === null) return undefined
  // Names let the client describe a model it can no longer see; null once the model is deleted.
  const personalName = optionalName(personal.display_name)
  const tenantModel = modelNumber(tenant.model_id)
  const tenantName = optionalName(tenant.display_name)
  return {
    personal: {
      mode,
      model_id: mode === 'model' ? personalModel : null,
      unavailable: mode === 'model' && personal.unavailable === true,
      ...(mode === 'model' && personalName ? { display_name: personalName } : {}),
      // Stored-setting version for optimistic saves (12-16); absent from servers before it.
      ...(Number.isSafeInteger(personal.version) && personal.version >= 0 ? { version: personal.version } : {})
    },
    tenant: { model_id: tenantModel, visible: tenantModel !== null && tenant.visible === true, ...(tenantModel !== null && tenantName ? { display_name: tenantName } : {}) },
    effective: { source: effective.source, model_id: effectiveModel }
  }
}

/**
 * Read a GET/PUT /dsh/me/default-model reply. Unlike /dsh/models it uses the platform envelope
 * `{ status_code, status_message, data }`; business errors (for example 26177, model not visible)
 * and desktop-token failures (401/403) arrive with HTTP 200.
 * @returns `{ state }`, or `{ failure: { status, code } }` with an HTTP-range status.
 */
export function parseDefaultModelResponse(body) {
  if (!isObject(body) || !Number.isSafeInteger(body.status_code)) return { failure: { status: 502, code: 'invalid_response' } }
  if (body.status_code !== 200) {
    const auth = body.status_code === 401 || body.status_code === 403
    const code = isObject(body.data) && typeof body.data.code === 'string' && body.data.code ? body.data.code : String(body.status_code)
    return { failure: { status: auth ? body.status_code : 400, code } }
  }
  const state = parseDefaultModelState(body.data)
  return state ? { state } : { failure: { status: 502, code: 'invalid_response' } }
}

/** The three contract bodies, each optionally with the `version` the caller read (12-16). */
export function parseDefaultModelRequest(body) {
  if (!isObject(body) || Object.keys(body).some(key => key !== 'mode' && key !== 'model_id' && key !== 'version')) return undefined
  if (body.version !== undefined && !(Number.isSafeInteger(body.version) && body.version >= 0)) return undefined
  const version = body.version === undefined ? {} : { version: body.version }
  if (body.mode === null && body.model_id === undefined) return { mode: null, ...version }
  if (body.mode === 'last' && body.model_id === undefined) return { mode: 'last', ...version }
  if (body.mode === 'model' && modelNumber(body.model_id) !== null) return { mode: 'model', model_id: body.model_id, ...version }
  return undefined
}

/**
 * Order two states of one account by employee setting: personal.version only grows (12-16).
 * Returns -1 / 0 / 1 for `next` older / same / newer than `current`, or undefined when either has
 * no version (servers before 12-16), in which case callers fall back to request order.
 * The company default has no version: at the same personal version a fresh read carries the
 * newer company default, while a save reply never does (see acceptsDefaultModel).
 */
export function compareDefaultModelVersions(next, current) {
  const a = next?.personal?.version
  const b = current?.personal?.version
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return undefined
  return Math.sign(a - b)
}

/**
 * Whether a reply may replace the current state of the same account. A read (catalog or setting
 * GET) is taken unless strictly older; a save reply only when strictly newer, since a read that
 * already saw the same setting is at least as new for the company part. Without versions the
 * caller's request-order check (`inOrder`) decides.
 */
export function acceptsDefaultModel(next, current, { save = false, inOrder = true } = {}) {
  const order = compareDefaultModelVersions(next, current)
  if (order === undefined) return inOrder
  return save ? order > 0 : order >= 0
}

/** The platform's answer when the setting changed since the caller read it. */
export const DEFAULT_MODEL_CONFLICT = '26130'

/**
 * A save as sent by the settings page: the PUT body plus the account it was chosen under
 * (connectionKey, and the desktop login epoch when known), checked before and after sending.
 */
export function parseDefaultModelCommand(value) {
  if (!isObject(value) || Object.keys(value).some(key => !['connectionKey', 'epoch', 'request'].includes(key))) return undefined
  if (typeof value.connectionKey !== 'string' || !value.connectionKey || value.connectionKey.length > 256) return undefined
  if (value.epoch !== undefined && !Number.isSafeInteger(value.epoch)) return undefined
  const request = parseDefaultModelRequest(value.request)
  return request ? { connectionKey: value.connectionKey, ...(value.epoch === undefined ? {} : { epoch: value.epoch }), request } : undefined
}

const sameRoute = (left, right) => Boolean(left && right && left.provider === right.provider && left.model === right.model)

function selectionFor(model, last) {
  const selection = { provider: DEFAULT_MODEL_PROVIDER, model }
  // Keep the effort the employee last used with this exact model; otherwise the adapter default applies.
  return sameRoute(last, selection) && last.reasoningEffort !== undefined ? { ...selection, reasoningEffort: last.reasoningEffort } : selection
}

/**
 * Resolve the model for a new session. Returns undefined when the server has no default-model
 * state (older server) or the employee can see no enterprise model: callers keep `last`.
 * The server judges visibility on the platform; a model missing from the desktop list (for
 * example filtered by the Work credit policy, spec E15) counts as unavailable and the next
 * level applies: employee default → company default → last → first visible.
 * @param options.models - enterprise models available in Work, in the admin's order.
 * @param options.last - the Harness "last used" selection.
 * @param options.lastUsable - whether `last` can still be routed for this account.
 */
export function resolveDefaultSelection({ state, models, last, lastUsable }) {
  if (!state) return undefined
  const ids = (Array.isArray(models) ? models : []).map(model => model?.id).filter(id => typeof id === 'string')
  const visible = id => id !== null && id !== undefined && ids.includes(enterpriseModelId(id))
  const pick = (id, source) => ({ source, selection: selectionFor(enterpriseModelId(id), last) })
  const { personal, tenant, effective } = state
  const companyUsable = tenant.visible && visible(tenant.model_id)
  if (effective.source !== 'last' && visible(effective.model_id)) return pick(effective.model_id, effective.source)
  // The employee's model is filtered out on the desktop: the company default comes next.
  if (effective.source === 'personal' && companyUsable) return pick(tenant.model_id, 'tenant')
  if (last && lastUsable(last)) return { source: 'last', selection: last }
  if (personal.mode === 'last' && companyUsable) return pick(tenant.model_id, 'tenant-fallback')
  if (ids.length) return { source: 'first', selection: selectionFor(ids[0], last) }
  return undefined
}

function identityKey(state) {
  if (!state?.connected || !state.user?.id || !state.tenant?.id) return ''
  return JSON.stringify([state.base ?? '', state.tenant.id, state.user.id])
}

// Bundled repair mode (src/main/repair-agent.ts REPAIR_PRESET_ID) keeps choosing its own model.
const REPAIR_PRESET = 'desktop-repair'
const routeKey = selection => `${selection.provider}\u0000${selection.model}`
const sessionIdOf = agent => agent?.session?.header?.id

/** A root conversation: not a fork, subagent, side conversation or repair session. */
function isOrdinaryConversation(header) {
  return Boolean(header && !header.isSeeded && header.origin === undefined && header.agentPreset !== REPAIR_PRESET)
}

/**
 * A fork or side conversation the employee branched off in Work (dsh-api-session-controller fork:
 * isSeeded, plain agentOptions). The plugin never writes its model, but a pick there is a real
 * employee choice.
 */
function isBranchConversation(header) {
  return Boolean(header?.isSeeded && (header.origin === undefined || header.origin === 'side') && header.agentPreset !== REPAIR_PRESET)
}

/**
 * Whether the Agent comes from the Work session entry. The api-session controller passes live
 * getters that follow agentDefaultModel (dsh-api-session-controller agentOptions()); Webhook,
 * Headless and other entries pass a plain, explicitly chosen selection, which is left alone.
 */
function fromWorkEntry(agent) {
  try { return typeof Object.getOwnPropertyDescriptor(agent.options ?? {}, 'provider')?.get === 'function' } catch { return false }
}

/** The session's latest recorded model choice, with its log sequence. */
function latestSelection(agent) {
  const events = agent.session.ownEvents?.() ?? []
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event?.type === 'model/selection') return { seq: event.seq, data: event.data }
  }
  return undefined
}

const delay = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.() })

/**
 * Account-bound default model for new Work sessions.
 * The Harness `agentDefaultModel` ("last used") is only read, never wrapped or written. A blank
 * Work conversation (no turn started) gets its first model recorded on that session alone, exactly
 * like a pick in the composer, so other readers (catalog default, repair, fork, webhook, headless)
 * keep upstream behavior.
 *
 * Determinism: a session is written only while no turn has started, and only with a decided
 * result. When the decision needs an answer that does not arrive in time (the device catalog for
 * a device "last" model), the session is left exactly as upstream would have it.
 * Every recorded choice has an owner (plugin or employee, account, event sequence) persisted in
 * the store: the plugin follows default changes on its own choices; an employee's pick is kept
 * for that account and recomputed for another account (a blank session may be reused after a
 * switch). The default state itself is read at the existing moments only (sign-in, window focus,
 * account events, a successful save); this module starts no requests of its own.
 */
export function createEnterpriseDefaultModel({
  storePath,
  isModelInCatalog,
  checkTimeoutMs = 1_500,
  warn = () => {}
} = {}) {
  let latest
  let identity = ''
  let readLast = () => undefined
  let agents
  let applied = ''
  let writing
  let disposed = false
  const store = readStore()
  // Live, not yet started Work conversations by session id.
  const blank = new Map()
  // Work conversations (including branches) and the account that started each open turn.
  // A late answer from a previous login must not count as the new account using that model.
  const work = new Map()
  // New ('startup') sessions that may carry the upgrade notice once the account is ready.
  const candidates = new Set()
  // Device model availability from the real catalog: true / false; absent = unknown.
  const catalog = new Map()
  const checking = new Map()

  function readStore() {
    const empty = { owners: {} }
    if (!storePath) return empty
    try {
      const value = JSON.parse(readFileSync(storePath, 'utf8'))
      if (!isObject(value)) return empty
      const cleared = isObject(value.clearedSelection) && typeof value.clearedSelection.provider === 'string' && typeof value.clearedSelection.model === 'string'
        ? { provider: value.clearedSelection.provider, model: value.clearedSelection.model } : undefined
      const owners = {}
      for (const [id, record] of Object.entries(isObject(value.owners) ? value.owners : {})) {
        if (isObject(record) && (record.kind === 'auto' || record.kind === 'user') && Number.isSafeInteger(record.seq) && typeof record.account === 'string') {
          owners[id] = { kind: record.kind, seq: record.seq, account: record.account }
        }
      }
      const notice = value.notice === 'done' ? 'done'
        : isObject(value.notice) && typeof value.notice.session === 'string' && typeof value.notice.model === 'string'
          ? { session: value.notice.session, model: value.notice.model } : undefined
      return {
        ...(cleared ? { clearedSelection: cleared } : {}),
        owners,
        ...(typeof value.lastAccount === 'string' ? { lastAccount: value.lastAccount } : {}),
        ...(typeof value.migrationAccount === 'string' && value.migrationAccount ? { migrationAccount: value.migrationAccount } : {}),
        ...(notice ? { notice } : {})
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') warn('read_failed', error)
      return empty
    }
  }

  function writeStore() {
    if (!storePath || disposed) return
    try {
      mkdirSync(dirname(storePath), { recursive: true })
      writeFileSync(storePath, JSON.stringify(store), { encoding: 'utf8', mode: 0o600 })
    } catch (error) {
      // The in-memory state still protects this run.
      warn('write_failed', error)
    }
  }

  function last() {
    try { return readLast() } catch (error) { warn('read_last_failed', error); return undefined }
  }

  // Only a signed-in account whose server declares default_model (and sent its state) is affected.
  const active = () => latest?.connected === true && latest.modelsAvailable === true && Array.isArray(latest.models) && latest.defaultModel !== undefined
  // Signed in with a valid catalog but no default-model state for this account.
  const withoutState = () => latest?.connected === true && latest.modelsAvailable === true && Array.isArray(latest.models) && latest.defaultModel === undefined
  // The server declares the capability but this account's state has not arrived yet (its first
  // catalog reply lacked it): the previous account's enterprise model must still not carry over.
  const awaitingState = () => withoutState() && latest.defaultModelSupported === true
  // The capability is gone (withdrawn, or an older server), or the account has no enterprise model
  // left (a catalog read that succeeded empty): the plugin's own picks go back to "last".
  const revoked = () => (withoutState() && latest.defaultModelSupported !== true) ||
    (latest?.connected === true && latest.phase === 'connected' && Array.isArray(latest.models) && latest.models.length === 0)
  const signedOut = () => latest !== undefined && latest.connected !== true && latest.phase === 'idle'

  function notStarted(agent) {
    try {
      const boundary = agents?.turnBoundaryOf?.(agent.session)
      if (boundary) return boundary.openTurnStartSeq === null && boundary.lastTurn === 0
      return agent.session.requestHeader?.() === undefined
    } catch {
      return false
    }
  }

  /** Whether "last" is usable: true / false, or undefined while the device catalog has not answered. */
  function lastStatus(selection) {
    if (!selection?.provider || !selection.model) return false
    if (selection.provider === DEFAULT_MODEL_PROVIDER) {
      return !sameRoute(selection, store.clearedSelection) && latest.models.some(model => model?.id === selection.model)
    }
    if (typeof isModelInCatalog !== 'function') return true
    return catalog.get(routeKey(selection))
  }

  function resolveAssuming(value, unknownUsable) {
    return resolveDefaultSelection({
      state: latest.defaultModel, models: latest.models, last: value,
      lastUsable: selection => lastStatus(selection) ?? unknownUsable
    })
  }

  /**
   * The decided result for a new session, or `undefined` when it cannot be decided yet: the outcome
   * depends on a device catalog answer that has not arrived. `{ resolved: undefined }` means
   * "nothing to apply" (older server, no enterprise model).
   */
  function decide(value) {
    if (!active()) {
      const first = awaitingState() && sameRoute(value, store.clearedSelection) ? latest.models.find(model => typeof model?.id === 'string') : undefined
      return { resolved: first ? { source: 'first', selection: selectionFor(first.id, value) } : undefined }
    }
    const usable = resolveAssuming(value, true)
    const unusable = resolveAssuming(value, false)
    if (JSON.stringify(usable) !== JSON.stringify(unusable)) return undefined
    return { resolved: usable }
  }

  /** Share one bounded wait per route. A timeout allows the next caller to retry. */
  async function checkCatalog(selection) {
    if (!selection || selection.provider === DEFAULT_MODEL_PROVIDER || typeof isModelInCatalog !== 'function') return
    const key = routeKey(selection)
    if (catalog.has(key)) return
    const current = checking.get(key)
    if (current && !current.timedOut) return current.wait

    const request = { timedOut: false }
    const answer = Promise.resolve().then(() => isModelInCatalog(selection.provider, selection.model)).then(Boolean, () => undefined)
      .then(value => {
        if (checking.get(key) !== request || disposed) return
        checking.delete(key)
        if (value === undefined) return
        catalog.set(key, value)
        void updateBlankSessions()
      })
    request.wait = Promise.race([answer, delay(checkTimeoutMs)]).then(() => {
      // Keep a late reply useful for blank sessions until a newer request takes over.
      if (checking.get(key) === request) request.timedOut = true
    })
    checking.set(key, request)
    return request.wait
  }

  // The employee chose or used this model in Work: an earlier "not in the catalog" is stale.
  function forgetCatalogAnswer(selection) {
    if (!selection?.provider || !selection.model) return
    const key = routeKey(selection)
    catalog.delete(key)
    checking.delete(key)
  }

  /**
   * The account signed in and connected now chose or used `selection`: if it is the model the
   * previous account left behind, it is this account's own from now on. Only that model's marker
   * goes; while the login is not usable (re-authorization, authorizing) nothing is lifted.
   */
  function liftClearedSelection(selection) {
    if (!identity || latest?.connected !== true || !sameRoute(selection, store.clearedSelection)) return
    delete store.clearedSelection
    writeStore()
  }

  /**
   * The model answered a request in a Work, fork or side conversation (assistant/message, written
   * only once the stream got through: a turn whose login had expired ends in assistant/attempt or
   * nothing, and request/header is logged before the adapter checks the login). Whatever way the
   * model was chosen (a pick, `/model` re-selecting the current model, which records nothing, the
   * plugin's default, or "last"), the account connected now really used it: it is its own.
   */
  function noteAnswered(source) {
    if (!source?.provider || !source.model) return
    const used = { provider: source.provider, model: source.model }
    forgetCatalogAnswer(used)
    liftClearedSelection(used)
  }

  function setOwner(id, owner) {
    if (owner) store.owners[id] = owner
    else delete store.owners[id]
    writeStore()
  }

  function release(id) {
    blank.delete(id)
    candidates.delete(id)
    if (store.owners[id]) setOwner(id, undefined)
    if (isObject(store.notice) && store.notice.session === id) {
      store.notice = 'done'
      writeStore()
    }
  }

  /**
   * Whether the plugin decides this session's model: nothing recorded, the plugin's own pick, or
   * an employee pick made under another account. A pick with no record (made before this version
   * tracked it) is attributed to the last account seen on this device.
   */
  function pluginOwns(agent) {
    const recorded = latestSelection(agent)
    if (recorded === undefined) return true
    const id = sessionIdOf(agent)
    let owner = store.owners[id]
    if (!owner || owner.seq !== recorded.seq) {
      if (owner) return false
      // A pick from before owners were tracked belongs to the account in use when this version
      // first ran (recorded once, kept across restarts); until that is known, leave it alone.
      if (!store.migrationAccount) return false
      owner = { kind: 'user', seq: recorded.seq, account: store.migrationAccount }
      setOwner(id, owner)
    }
    if (owner.kind === 'auto') return true
    // An employee's pick is only taken over for a confirmed other account on a server with the
    // capability, and only when it is an enterprise model (a device model is not account bound).
    // Signed out or on an older server it stays exactly as upstream keeps it.
    return identity !== '' && owner.account !== identity && latest?.defaultModelSupported === true &&
      recorded.data?.provider === DEFAULT_MODEL_PROVIDER
  }

  function write(agent, selection) {
    if (disposed || !notStarted(agent)) return false
    const id = sessionIdOf(agent)
    if (sameRoute(latestSelection(agent)?.data, selection)) return true
    writing = id
    try { agent.model.select(selection) } finally { writing = undefined }
    const recorded = latestSelection(agent)
    if (recorded && Number.isSafeInteger(recorded.seq)) setOwner(id, { kind: 'auto', seq: recorded.seq, account: identity })
    return true
  }

  /** The first new Work session after the upgrade decides once whether the notice is shown. */
  function decideNotice(id, resolved, value) {
    candidates.delete(id)
    if (store.notice !== undefined || !resolved) return
    const changed = (resolved.source === 'personal' || resolved.source === 'tenant') && !(value && sameRoute(value, resolved.selection))
    store.notice = changed ? { session: id, model: resolved.selection.model } : 'done'
    writeStore()
  }

  /**
   * Move a blank session the plugin owns (see pluginOwns) back to "last", the model upstream would
   * have given it: its own pick for another account or when `own`, and a taken-over employee pick.
   */
  function restoreLast(agent, owner, value, own) {
    if (owner && value && (owner.kind !== 'auto' || owner.account !== identity || own)) write(agent, value)
  }

  /**
   * Apply a decided result to one blank session the plugin owns. When "last" applies, untouched
   * sessions get nothing; sessions recorded for another account (or signed out) move back to
   * "last", the model they would have had upstream, and so do the plugin's own picks once the
   * capability is gone. Same-account sessions are left alone while the state is only unavailable.
   */
  function apply(id, agent, decision, value) {
    if (!notStarted(agent)) { release(id); return }
    if (!pluginOwns(agent)) return
    const owner = store.owners[id]
    if (!decision.resolved) {
      restoreLast(agent, owner, value, revoked())
      return
    }
    const { resolved } = decision
    // The upgrade notice is decided with this account's own state only.
    if (candidates.has(id) && active()) decideNotice(id, resolved, value)
    const target = resolved.source !== 'last' ? resolved.selection : owner ? value : undefined
    if (target && write(agent, target) && isObject(store.notice) && store.notice.session === id) {
      // The notice names what this session will really use.
      if (resolved.source === 'personal' || resolved.source === 'tenant') store.notice.model = resolved.selection.model
      else store.notice = 'done'
      writeStore()
    }
  }

  /**
   * Apply the current state to every blank session, synchronously: a decided default is written at
   * once, never queued behind a pending catalog question. When the outcome needs the device catalog,
   * sessions are left as they are and the answer (late or not) re-runs this with the state current
   * at that moment.
   */
  function updateBlankSessions() {
    if (blank.size === 0 || disposed) return
    const value = last()
    const decision = decide(value)
    if (!decision) {
      // Until the device catalog answers, a session keeps no stale enterprise default of the
      // plugin's: it holds "last", like upstream; the answer re-runs this.
      for (const [id, agent] of [...blank]) {
        try {
          if (notStarted(agent) && pluginOwns(agent)) restoreLast(agent, store.owners[id], value, true)
        } catch (error) {
          release(id)
          warn('select_failed', error)
        }
      }
      void checkCatalog(value)
      return
    }
    for (const [id, agent] of [...blank]) {
      try {
        apply(id, agent, decision, value)
      } catch (error) {
        release(id)
        warn('select_failed', error)
      }
    }
  }

  /** Forget the signed-out account's enterprise model so the next login does not inherit it. */
  function forgetAccountSelection() {
    const value = last()
    if (value?.provider === DEFAULT_MODEL_PROVIDER) {
      store.clearedSelection = { provider: value.provider, model: value.model }
      writeStore()
    }
  }

  function signature() {
    const models = latest?.models?.map?.(model => model?.id)
    return JSON.stringify([identity, active() ? [latest.defaultModel, models] : awaitingState() ? ['awaiting', models] : revoked() ? ['revoked', models] : null])
  }

  return {
    ingest(state) {
      if (disposed) return
      // Snapshots are ordered by revision across logins: a late one never replaces a newer one.
      if (latest && Number.isSafeInteger(state?.revision) && Number.isSafeInteger(latest.revision) && state.revision < latest.revision) return
      const key = identityKey(state)
      // The previous account may be from before a restart (persisted), not only from this run.
      const previous = identity || store.lastAccount || ''
      if ((previous && key && key !== previous) || (identity && !state?.connected && state?.phase === 'idle')) forgetAccountSelection()
      if (key) identity = key
      else if (!state?.connected && state?.phase === 'idle') identity = ''
      if (key && (store.lastAccount !== key || !store.migrationAccount)) {
        store.lastAccount = key
        store.migrationAccount ??= key
        writeStore()
      }
      latest = state
      const next = signature()
      if (next !== applied) {
        applied = next
        void updateBlankSessions()
      }
    },
    resolve(value) {
      if (!active()) return undefined
      return resolveAssuming(value, true)
    },
    forgetAccountSelection,
    /** Read-only access to the Harness "last used" model; returns a detach function. */
    useLastModel(service) {
      if (typeof service?.currentSelection !== 'function') return () => {}
      const read = () => service.currentSelection()
      readLast = read
      return () => { if (readLast === read) readLast = () => undefined }
    },
    /** The Harness `agents` service, for turnBoundaryOf. */
    useAgents(service) {
      agents = service
      return () => { if (agents === service) agents = undefined }
    },
    /**
     * `agent/created` listener, awaited by the Harness before the session takes input. A decided
     * default is written before this returns; one that needs the device catalog waits at most
     * checkTimeoutMs, then either writes or leaves the session untouched. Older servers (no
     * default_model) cost nothing. Never rejects.
     */
    observeSession({ agent, source } = {}) {
      try {
        if (disposed) return undefined
        const header = agent?.session?.header
        // Branches are only watched for employee use. A new branch comes from the Work session
        // controller; a resumed one counts only when Work reopened it (not Headless --session-id).
        if (isBranchConversation(header)) {
          if (source !== 'resume' || fromWorkEntry(agent)) work.set(sessionIdOf(agent), null)
          return undefined
        }
        if ((source !== 'startup' && source !== 'resume') || !fromWorkEntry(agent) || !isOrdinaryConversation(header)) return undefined
        const id = sessionIdOf(agent)
        work.set(id, null)
        if (!notStarted(agent)) return undefined
        blank.set(id, agent)
        if (source === 'startup') candidates.add(id)
        if (!active() && !awaitingState()) {
          // A blank session restored after the capability went away (or after sign-out) drops the
          // plugin's earlier pick; before any account state arrived nothing is touched.
          if (revoked() || signedOut()) apply(id, agent, { resolved: undefined }, last())
          return undefined
        }
        const value = last()
        const decision = decide(value)
        if (decision) {
          apply(id, agent, decision, value)
          return undefined
        }
        return (async () => {
          await checkCatalog(value)
          // Decide with the "last" model as it is now: it may have changed while waiting.
          const current = last()
          const late = decide(current)
          if (blank.get(id) !== agent || disposed) return
          if (late) apply(id, agent, late, current)
          // Still undecided at the deadline: the session starts from "last", never from an earlier
          // enterprise default the plugin wrote; the employee's own pick stays.
          else if (notStarted(agent) && pluginOwns(agent)) restoreLast(agent, store.owners[id], current, true)
        })().catch(error => warn('observe_failed', error))
      } catch (error) {
        // Creation listeners must not fail the session; it keeps the upstream model.
        warn('observe_failed', error)
        return undefined
      }
    },
    /** `session/event` listener: a started turn ends management; an employee pick is recorded. */
    observeEvent(session, event) {
      try {
        if (disposed) return
        const id = session?.header?.id
        if (!work.has(id)) return
        if (event?.type === 'turn/start') {
          work.set(id, { account: identity, turn: event.data?.turn })
          if (blank.has(id)) release(id)
        } else if (event?.type === 'assistant/message') {
          const started = work.get(id)
          if (started?.account === identity && started.turn === event.data?.turn) noteAnswered(event.data?.message?.source)
        } else if (event?.type === 'turn/end') {
          work.set(id, null)
        }
        if (event?.type !== 'model/selection' || id === writing) return
        if (blank.has(id)) setOwner(id, { kind: 'user', seq: event.seq, account: identity })
        forgetCatalogAnswer(event.data)
        // A real Work choice of the left-behind model, by whoever is signed in now, lifts its marker.
        liftClearedSelection(event.data)
      } catch (error) {
        warn('event_failed', error)
      }
    },
    /** `agent/disposed` listener. */
    forgetSession({ agent } = {}) {
      const id = sessionIdOf(agent)
      blank.delete(id)
      work.delete(id)
      candidates.delete(id)
      // The chosen first session went away unused: let the next new session decide again.
      if (isObject(store.notice) && store.notice.session === id) {
        delete store.notice
        writeStore()
      }
    },
    /** Sessions already live when the plugin starts. */
    adoptSessions(list) {
      return Promise.all([...list ?? []].map(agent => this.observeSession({ agent, source: 'resume' })))
    },
    /** The model catalog changed: device model answers are stale. */
    catalogChanged() {
      catalog.clear()
      checking.clear()
      void updateBlankSessions()
    },
    /** Resolves when queued session updates have finished. */
    /** Updates are synchronous; this only lets callers yield once (catalog answers apply on arrival). */
    settled() {
      return Promise.resolve()
    },
    /** Plugin unload: late answers and updates no longer touch sessions or the store. */
    dispose() {
      disposed = true
      blank.clear()
      work.clear()
      checking.clear()
    },
    /** Display-only summary for the settings page and the notice. */
    view() {
      if (!active()) return undefined
      const value = last()
      void checkCatalog(value)
      const resolved = resolveAssuming(value, true)
      const selection = resolved?.selection ?? value
      return {
        source: resolved?.source ?? 'last',
        ...(selection ? { selection: { provider: selection.provider, model: selection.model } } : {}),
        ...(isObject(store.notice) ? { notice: { session: store.notice.session, model: store.notice.model } } : {})
      }
    }
  }
}
