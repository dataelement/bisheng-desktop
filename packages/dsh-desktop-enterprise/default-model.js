import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
 * A higher personal version always wins. For a tie, prefer a read over the save response and
 * the later-issued read over an earlier one: the company model has no version of its own.
 * With no versions, also reject a read that overlapped a committed save.
 */
export function acceptsDefaultModel(next, current, { save = false, inOrder = true, savedSince = false } = {}) {
  const order = compareDefaultModelVersions(next, current)
  if (order === undefined) return inOrder && !savedSince
  return order > 0 || (order === 0 && !save && inOrder)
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
  const selection = { provider: DEFAULT_MODEL_PROVIDER, model: model.id }
  // Platform-local ids can be reused, and even the same model can lose an effort after a refresh.
  if (sameRoute(last, selection) && last.reasoningEffort !== undefined &&
      model.reasoning?.efforts?.some(effort => effort.id === last.reasoningEffort)) {
    return { ...selection, reasoningEffort: last.reasoningEffort }
  }
  return selection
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
  // A conflict read or save can carry newer visibility information than the cached Work
  // catalog. Exclude a revoked id from every automatic choice, including "last" and "first".
  const { personal, tenant, effective } = state
  const unavailable = personal.unavailable ? enterpriseModelId(personal.model_id) : undefined
  const hidden = tenant.model_id != null && !tenant.visible ? enterpriseModelId(tenant.model_id) : undefined
  const available = (Array.isArray(models) ? models : []).filter(model =>
    typeof model?.id === 'string' && model.id !== unavailable && model.id !== hidden)
  const find = id => id == null ? undefined : available.find(model => model.id === enterpriseModelId(id))
  const usableLast = last && (last.provider !== DEFAULT_MODEL_PROVIDER || available.some(item => item.id === last.model)) &&
    lastUsable(last) ? last : undefined
  const pick = (model, source) => ({ source, selection: selectionFor(model, usableLast) })
  const company = tenant.visible && find(tenant.model_id)
  const preferred = effective.source !== 'last' && find(effective.model_id)
  if (preferred) return pick(preferred, effective.source)
  // The employee's model is filtered out on the desktop: the company default comes next.
  if (effective.source === 'personal' && company) return pick(company, 'tenant')
  if (usableLast) {
    const model = usableLast.provider === DEFAULT_MODEL_PROVIDER && available.find(item => item.id === usableLast.model)
    return model ? pick(model, 'last') : { source: 'last', selection: usableLast }
  }
  if (personal.mode === 'last' && company) return pick(company, 'tenant-fallback')
  if (available.length) return pick(available[0], 'first')
  return undefined
}

function identityKey(state) {
  if (!state?.connected || !state.user?.id || !state.tenant?.id) return ''
  return JSON.stringify([state.base ?? '', state.tenant.id, state.user.id])
}

// Bundled repair mode (src/main/repair-agent.ts REPAIR_PRESET_ID) keeps choosing its own model.
const REPAIR_PRESET = 'desktop-repair'
const routeKey = selection => `${selection.provider}\u0000${selection.model}`
const selectionKey = value => value && JSON.stringify([value.provider, value.model, value.reasoningEffort])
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
 * Enterprise desktop additionally replaces obsolete personal routes on resume, including jobs.
 * Normal default selection only writes before any turn has started, and only with a decided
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
  enterpriseOnly = false,
  isModelInCatalog,
  checkTimeoutMs = 1_500,
  warn = () => {}
} = {}) {
  let latest
  let identity = ''
  let loginGeneration = 0
  let selectionEpoch = 0
  let savedKey
  // Work saves are serialized by the host, but can finish after a sign-out. A new explicit
  // pick of the exact same model and effort makes it the current account's own.
  const pendingPicks = new Map()
  let readLast = () => undefined
  let agents
  let applied = ''
  let writing
  let disposed = false
  let unreadable = false
  const store = readStore()
  // Durable ownership is separate from the disposable choice of a blank composer.
  const bindings = new Map(Object.entries(store.sessionAccounts ?? {}))
  // Live, not yet started Work conversations by session id.
  const blank = new Map()
  const awaitingCompany = new Set()
  const conflictingTargets = new Set()
  // Work conversations (including branches) and the login that started each open turn.
  // A late answer from a previous login must not count as the new account using that model.
  const work = new Map()
  // New ('startup') sessions that may carry the upgrade notice once the account is ready.
  const candidates = new Set()
  // Device model availability from the real catalog: true / false; absent = unknown.
  const catalog = new Map()
  const checking = new Map()
  // The host lookup has no cancellation signal. Count even stale calls until they settle.
  const catalogInFlight = new Map()
  // A refresh invalidates the cached answer. It does not make a missing device model usable.
  let recheckingMissing

  function readStore() {
    const empty = { owners: {} }
    if (!storePath) return empty
    try {
      const value = JSON.parse(readFileSync(storePath, 'utf8'))
      if (!isObject(value) || !isObject(value.owners) ||
          (value.lastAccount !== undefined && (typeof value.lastAccount !== 'string' || !value.lastAccount))) {
        throw new Error('Invalid default model store')
      }
      if (value.sessionAccounts !== undefined && (!isObject(value.sessionAccounts) ||
          Object.values(value.sessionAccounts).some(owner => typeof owner !== 'string' || !owner))) {
        throw new Error('Invalid enterprise session ownership')
      }
      const cleared = isObject(value.clearedSelection) && typeof value.clearedSelection.provider === 'string' && typeof value.clearedSelection.model === 'string'
        ? { provider: value.clearedSelection.provider, model: value.clearedSelection.model } : undefined
      const effort = value.clearedEffort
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
        ...(value.clearOnAttach === true ? { clearOnAttach: true } : {}),
        ...(isObject(effort) && typeof effort.model === 'string' && typeof effort.reasoningEffort === 'string'
          ? { clearedEffort: { provider: DEFAULT_MODEL_PROVIDER, model: effort.model, reasoningEffort: effort.reasoningEffort } } : {}),
        owners,
        ...(value.sessionAccounts ? { sessionAccounts: value.sessionAccounts } : {}),
        ...(typeof value.lastAccount === 'string' ? { lastAccount: value.lastAccount } : {}),
        ...(typeof value.migrationAccount === 'string' && value.migrationAccount ? { migrationAccount: value.migrationAccount } : {}),
        ...(notice ? { notice } : {})
      }
    } catch (error) {
      if (error?.code === 'ENOENT') return empty
      unreadable = true
      warn('read_failed', error)
      // Unknown ownership is not a first install. Quarantine the persisted enterprise pick.
      return { owners: {}, clearOnAttach: true }
    }
  }

  function writeStore() {
    if (disposed || (enterpriseOnly && unreadable)) return false
    if (!storePath) return true
    const temporary = `${storePath}.${randomUUID()}.tmp`
    try {
      mkdirSync(dirname(storePath), { recursive: true })
      writeFileSync(temporary, JSON.stringify(store), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      renameSync(temporary, storePath)
      return true
    } catch (error) {
      // A new binding must be durable before the scheduled work can start.
      warn('write_failed', error)
      if (error?.code !== 'EEXIST') {
        try { rmSync(temporary, { force: true }) } catch (cleanupError) { warn('cleanup_failed', cleanupError) }
      }
      return false
    }
  }

  function last() {
    try {
      const value = readLast()
      // A restored account can arrive before agentDefaultModel is injected. Complete its
      // deferred switch on the first readable selection, including after another restart.
      if (store.clearOnAttach && value?.provider && value.model) {
        delete store.clearOnAttach
        if (value.provider === DEFAULT_MODEL_PROVIDER) clearSelection(value)
        else writeStore()
      }
      // The live getters can reflect the profile edit before its settings notification.
      const key = selectionKey(value)
      const pick = pendingPicks.get(key)
      if (pick && pick.epoch !== selectionEpoch && key !== savedKey && !pick.cleared) {
        clearSelection(value)
        pick.cleared = true
      }
      return enterpriseOnly && value?.provider !== DEFAULT_MODEL_PROVIDER ? undefined : value
    } catch (error) { warn('read_last_failed', error); return undefined }
  }

  function rememberPick(selection) {
    if (!selection?.provider || !selection.model) return
    const key = selectionKey(selection)
    const previous = pendingPicks.get(key)
    const epoch = latest?.connected ? selectionEpoch : -1
    pendingPicks.set(key, { epoch, count: previous?.epoch === epoch ? previous.count + 1 : 1 })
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
  const authorizing = () => latest?.phase === 'authorizing'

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
      return !store.clearOnAttach && !sameRoute(selection, store.clearedSelection) && latest.models.some(model => model?.id === selection.model)
    }
    if (enterpriseOnly) return false
    if (typeof isModelInCatalog !== 'function') return true
    return catalog.get(routeKey(selection))
  }

  // A successful answer establishes use of the model, not a preference for the effort that
  // another login saved on the device. Keep that distinction across restarts.
  function hasClearedEffort(value) {
    return sameRoute(value, store.clearedEffort) && value.reasoningEffort === store.clearedEffort.reasoningEffort
  }

  function accountSelection(value) {
    return hasClearedEffort(value) ? { provider: value.provider, model: value.model } : value
  }

  function resolveAssuming(value, unknownUsable) {
    return resolveDefaultSelection({
      state: latest.defaultModel, models: latest.models, last: accountSelection(value),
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
      if (!awaitingState()) return { resolved: undefined }
      if (hasClearedEffort(value) && lastStatus(value)) return { resolved: { source: 'last', selection: accountSelection(value) } }
      const cleared = store.clearOnAttach || sameRoute(value, store.clearedSelection)
      const first = cleared ? latest.models.find(model => typeof model?.id === 'string') : undefined
      return { resolved: first ? { source: 'first', selection: selectionFor(first) } : undefined }
    }
    const usable = resolveAssuming(value, true)
    const unusable = resolveAssuming(value, false)
    if (JSON.stringify(usable) !== JSON.stringify(unusable)) return undefined
    return { resolved: usable }
  }

  // Keep using this account's current fallback until a recheck confirms the model is back.
  // A first lookup with no prior answer still leaves the upstream selection untouched.
  function fallbackWhileChecking(value) {
    if (active() && value && routeKey(value) === recheckingMissing) return { resolved: resolveAssuming(value, false) }
  }

  /** A new conversation may retry a timeout immediately; state reads share a cooldown. */
  async function checkCatalog(selection, newSession = false) {
    if (!selection || selection.provider === DEFAULT_MODEL_PROVIDER || typeof isModelInCatalog !== 'function') return
    const key = routeKey(selection)
    if (catalog.has(key)) return
    const current = checking.get(key)
    if (current) {
      const retryTimeout = newSession && current.timedOut
      if (!retryTimeout && Date.now() < current.retryAt) return current.wait
    }
    const pending = catalogInFlight.get(key) ?? 0
    // Allow two retries even if both earlier calls are stuck, but never an unbounded queue.
    if (pending >= 3) return
    catalogInFlight.set(key, pending + 1)

    const request = { timedOut: false, retryAt: Infinity }
    const answer = Promise.resolve().then(() => isModelInCatalog(selection.provider, selection.model)).then(value => {
      if (checking.get(key) !== request || disposed) return
      checking.delete(key)
      if (recheckingMissing === key) recheckingMissing = undefined
      catalog.set(key, Boolean(value))
      void updateBlankSessions()
    }, error => {
      if (checking.get(key) !== request || disposed) return
      // A failed recheck is unknown, not proof the model is still missing.
      request.timedOut = false
      request.retryAt = Date.now() + checkTimeoutMs
      warn('catalog_failed', error)
      if (recheckingMissing === key) {
        recheckingMissing = undefined
        void updateBlankSessions()
      }
    }).finally(() => {
      const remaining = catalogInFlight.get(key) - 1
      if (remaining) catalogInFlight.set(key, remaining)
      else catalogInFlight.delete(key)
    })
    request.wait = Promise.race([answer, delay(checkTimeoutMs)]).then(() => {
      // Keep a late reply useful for blank sessions until a newer request takes over.
      if (checking.get(key) === request && request.retryAt === Infinity) {
        request.timedOut = true
        request.retryAt = Date.now() + checkTimeoutMs
      }
    })
    checking.set(key, request)
    return request.wait
  }

  // The employee chose or used this model in Work: an earlier "not in the catalog" is stale.
  function forgetCatalogAnswer(selection) {
    if (!selection?.provider || !selection.model) return
    const key = routeKey(selection)
    if (recheckingMissing === key) recheckingMissing = undefined
    catalog.delete(key)
    checking.delete(key)
  }

  /**
   * The account signed in and connected now chose or used `selection`: if it is the model the
   * previous account left behind, it is this account's own from now on. Only that model's marker
   * goes; while the login is not usable (re-authorization, authorizing) nothing is lifted.
   */
  function liftClearedSelection(selection) {
    if (!identity || latest?.connected !== true) return
    const choseEffort = hasClearedEffort(selection)
    const usedModel = sameRoute(selection, store.clearedSelection)
    if (!choseEffort && !usedModel) return
    if (choseEffort) delete store.clearedEffort
    if (usedModel) delete store.clearedSelection
    writeStore()
    // Reusing a blank does not emit agent/created, and using the same model need not change settings.
    updateBlankSessions()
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
    const current = latestSelection(agent)
    if (current && selectionKey(current.data) === selectionKey(selection)) {
      // A different account can resolve to the very same model on a reused blank.
      if (identity && store.owners[id]?.account !== identity) setOwner(id, { kind: 'auto', seq: current.seq, account: identity })
      return true
    }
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
    if (owner && value && (owner.kind !== 'auto' || owner.account !== identity || own)) write(agent, accountSelection(value))
  }

  /**
   * Apply a decided result to one blank session the plugin owns. When "last" applies, untouched
   * sessions get nothing; sessions recorded for another account (or signed out) move back to
   * "last", the model they would have had upstream, and so do the plugin's own picks once the
   * capability is gone. Same-account sessions are left alone while the state is only unavailable.
   */
  function apply(id, agent, decision, value) {
    if (!notStarted(agent)) { release(id); return }
    if (!canUseSession(id) || !pluginOwns(agent)) return
    const owner = store.owners[id]
    if (!decision.resolved) {
      restoreLast(agent, owner, value, revoked() || authorizing())
      return
    }
    const { resolved } = decision
    // The upgrade notice is decided with this account's own state only.
    if (candidates.has(id) && active()) decideNotice(id, resolved, value)
    // An untouched session reads its live options, including any obsolete effort, until a selection is recorded.
    const record = resolved.source !== 'last' || owner || resolved.selection.reasoningEffort !== value?.reasoningEffort
    if (record && write(agent, resolved.selection) && isObject(store.notice) && store.notice.session === id) {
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
    let decision = decide(value)
    if (!decision) {
      void checkCatalog(value)
      decision = fallbackWhileChecking(value)
    }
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

  function clearSelection(value) {
    if (value?.provider === DEFAULT_MODEL_PROVIDER) {
      store.clearedSelection = { provider: value.provider, model: value.model }
      store.clearedEffort = value.reasoningEffort === undefined ? undefined : { ...store.clearedSelection, reasoningEffort: value.reasoningEffort }
      writeStore()
    }
  }

  /** A re-authentication of the same account keeps its picks. A sign-out or switch does not. */
  function forgetAccountSelection() {
    selectionEpoch += 1
    const value = last()
    if (value?.provider && value.model) clearSelection(value)
    else {
      store.clearOnAttach = true
      writeStore()
    }
  }

  // AgentModel.select emits nothing for a repeat pick. Only pin an exact match that this
  // plugin still owns, in the same account, before the first turn.
  function confirmReselection(id, selection) {
    const agent = blank.get(id)
    const owner = store.owners[id]
    if (disposed || !active() || !identity || !agent || !notStarted(agent) ||
        owner?.kind !== 'auto' || owner.account !== identity) return false
    const recorded = latestSelection(agent)
    if (recorded?.seq !== owner.seq || selectionKey(recorded.data) !== selectionKey(selection)) return false
    setOwner(id, { ...owner, kind: 'user' })
    liftClearedSelection(selection)
    return true
  }

  function canUseSession(id) {
    if (!enterpriseOnly || !id) return true
    const owner = bindings.get(id)
    return !unreadable && (!owner || owner === identityKey(latest))
  }

  // Record the owner before rewriting a selection or admitting a scheduled turn.
  // A missing legacy record belongs to the migration login, never the next login.
  function bindSession(id, fallback) {
    if (!enterpriseOnly) return true
    if (!id || unreadable) return false
    if (bindings.has(id)) return canUseSession(id)
    const owner = store.owners[id]?.account || fallback
    if (!owner) return false
    bindings.set(id, owner)
    store.sessionAccounts = Object.fromEntries(bindings)
    if (!writeStore()) {
      bindings.delete(id)
      delete store.sessionAccounts[id]
      return false
    }
    return canUseSession(id)
  }

  // Existing tasks belong to the migration login. A subsequent task is bound
  // on creation, before its first delivery (which could happen after a switch).
  function trackSchedules(tasks, created = false) {
    if (!enterpriseOnly || unreadable || !identityKey(latest)) return
    const changes = new Map()
    conflictingTargets.clear()
    for (const task of tasks) {
      if (task.status !== 'active') continue
      const target = task.target.kind === 'new' ? task.pendingDelivery?.targetSessionId : task.target.sessionId
      const key = 'schedule/' + task.record.id
      const owner = bindings.get(key) || bindings.get(target) || store.owners[target]?.account ||
        (created ? identityKey(latest) : store.migrationAccount)
      if (!owner) continue
      if (!bindings.has(key)) changes.set(key, owner)
      if (!target) continue
      // Schedule can batch several tasks into one activation. If their owners
      // disagree, refuse that batch until the conflicting target is corrected.
      const existing = bindings.get(target) || changes.get(target) || store.owners[target]?.account
      if (existing && existing !== owner) conflictingTargets.add(target)
      else if (!bindings.has(target)) changes.set(target, owner)
    }
    if (!changes.size) return
    store.sessionAccounts = Object.fromEntries([...bindings, ...changes])
    if (writeStore()) {
      for (const [key, owner] of changes) bindings.set(key, owner)
    } else {
      store.sessionAccounts = Object.fromEntries(bindings)
    }
  }

  function admitSchedule(id) {
    return !conflictingTargets.has(id) && !!identityKey(latest) && bindSession(id, store.migrationAccount)
  }

  function isFreshWork(agent) {
    return isOrdinaryConversation(agent.session.header) && fromWorkEntry(agent) &&
      notStarted(agent) && !latestSelection(agent)
  }

  // A blank created while the catalog was empty still belongs to the normal
  // default policy on restoration. Only recorded personal work gets a durable owner.
  function replacePersonal(agent) {
    if (!enterpriseOnly || !agent) return
    awaitingCompany.delete(agent)
    const current = agent.model?.current?.()
    if (!current || current.provider === DEFAULT_MODEL_PROVIDER) return
    const freshWork = isFreshWork(agent)
    if (freshWork && active()) return // the normal employee default policy below owns this one
    if (!freshWork && !bindSession(sessionIdOf(agent), store.migrationAccount)) {
      awaitingCompany.add(agent)
      return
    }
    const state = latest?.defaultModel
    const selection = latest?.connected && latest.modelsAvailable && resolveDefaultSelection({
      state: {
        personal: { unavailable: state?.personal?.unavailable, model_id: state?.personal?.model_id },
        tenant: state?.tenant ?? {},
        effective: { source: 'tenant', model_id: state?.tenant?.visible ? state.tenant.model_id : null }
      },
      models: latest.models
    })?.selection
    if (!selection) {
      awaitingCompany.add(agent)
      return
    }
    writing = sessionIdOf(agent)
    try { agent.model.select(selection) } finally { writing = undefined }
  }

  function signature() {
    const models = latest?.models?.map?.(model => [model?.id, model?.reasoning?.efforts?.map(effort => effort.id)])
    return JSON.stringify([identity, active() ? [latest.defaultModel, models] : awaitingState() ? ['awaiting', models] : revoked() ? ['revoked', models] : null])
  }

  return {
    ingest(state) {
      if (disposed) return
      // Snapshots are ordered by revision across logins: a late one never replaces a newer one.
      if (latest && Number.isSafeInteger(state?.revision) && Number.isSafeInteger(latest.revision) && state.revision < latest.revision) return
      const key = identityKey(state)
      // A round trip back to the same employee must not make an old turn current again.
      // Web changes the connection key. Desktop can reuse the key with a new login epoch.
      if (latest?.connected !== state?.connected || key !== identity ||
          latest?.connectionKey !== state?.connectionKey || latest?.defaultModelEpoch !== state?.defaultModelEpoch) {
        loginGeneration += 1
      }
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
      if (state?.connected && state.modelsAvailable) {
        for (const agent of [...awaitingCompany]) {
          try { replacePersonal(agent) } catch (error) { warn('replace_model_failed', error) }
        }
      }
      const next = signature()
      if (next !== applied) {
        applied = next
        void updateBlankSessions()
      }
    },
    resolve(value) {
      if (!active()) return undefined
      return fallbackWhileChecking(value)?.resolved ?? resolveAssuming(value, true)
    },
    canUseSession,
    trackSchedules,
    admitSchedule,
    forgetAccountSelection,
    /** Read-only access to the Harness "last used" model; returns a detach function. */
    useLastModel(service) {
      if (typeof service?.currentSelection !== 'function') return () => {}
      const read = () => service.currentSelection()
      readLast = read
      savedKey = selectionKey(last())
      updateBlankSessions()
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
        replacePersonal(agent)
        // A resumed personal pick must never enter the reusable blank-session
        // policy. In particular, a different login may not replace it there.
        if (enterpriseOnly && (awaitingCompany.has(agent) || bindings.has(sessionIdOf(agent))) &&
            (!isFreshWork(agent) || !canUseSession(sessionIdOf(agent)))) return undefined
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
          if (revoked() || signedOut() || authorizing()) apply(id, agent, { resolved: undefined }, last())
          return undefined
        }
        const value = last()
        const decision = decide(value)
        if (decision) {
          apply(id, agent, decision, value)
          return undefined
        }
        return (async () => {
          await checkCatalog(value, source === 'startup')
          // Decide with the "last" model as it is now: it may have changed while waiting.
          const current = last()
          const late = decide(current) ?? fallbackWhileChecking(current)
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
          work.set(id, latest?.connected ? { loginGeneration, turn: event.data?.turn } : null)
          if (blank.has(id)) release(id)
        } else if (event?.type === 'assistant/message') {
          const started = work.get(id)
          if (started?.loginGeneration === loginGeneration && started.turn === event.data?.turn) noteAnswered(event.data?.message?.source)
        } else if (event?.type === 'turn/end') {
          work.set(id, null)
        }
        if (event?.type !== 'model/selection' || id === writing) return
        rememberPick(event.data)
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
      awaitingCompany.delete(agent)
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
    /** A successful repeat pick reported by the session's public model directory. */
    reselected({ sessionId, selection, connectionKey, epoch } = {}) {
      if (typeof sessionId !== 'string' || !connectionKey || latest?.connectionKey !== connectionKey ||
          latest.defaultModelEpoch !== epoch || typeof selection?.provider !== 'string' ||
          typeof selection.model !== 'string' || (selection.reasoningEffort !== undefined && typeof selection.reasoningEffort !== 'string')) return false
      const confirmed = confirmReselection(sessionId, selection)
      // A repeat pick in a started Work session pins nothing, but its save can still land after a
      // sign-out or switch: record it for this login so the next account never inherits it.
      if (!confirmed && (disposed || !work.has(sessionId) || !identity)) return false
      if (savedKey !== selectionKey(selection)) rememberPick(selection)
      return confirmed
    },
    /** A live blank may be reused without another agent/created after "last" changed. */
    lastModelChanged() {
      if (disposed) return
      const value = last()
      const key = selectionKey(value)
      // An initial value surfacing at startup isn't evidence of a manual repeat pick.
      const changed = Boolean(savedKey && savedKey !== key)
      savedKey = key
      const pick = pendingPicks.get(key)
      if (pick) {
        if (pick.epoch === selectionEpoch) liftClearedSelection(value)
        else if (!pick.cleared) clearSelection(value)
        if (--pick.count === 0) pendingPicks.delete(key)
        else pick.cleared = false
      } else if (changed && value?.provider && work.size === 1) {
        // The settings event lacks a session id. In a single Work session a changed default
        // matching its existing automatic pick identifies a repeat choice. Never guess among
        // multiple live sessions; the Work client supplies the id in that case.
        confirmReselection(work.keys().next().value, value)
      }
      updateBlankSessions()
    },
    /** The model catalog changed: device model answers are stale. */
    catalogChanged() {
      const value = last()
      const key = value && routeKey(value)
      recheckingMissing = catalog.get(key) === false || key === recheckingMissing ? key : undefined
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
      awaitingCompany.clear()
      blank.clear()
      work.clear()
      pendingPicks.clear()
      checking.clear()
    },
    /** Settings and new sessions share the same bounded device-catalog check. */
    async prepareView() {
      if (!active() || disposed) return
      const value = last()
      if (!decide(value)) await checkCatalog(value)
    },
    /** Display-only summary for the settings page and the notice. */
    view() {
      if (!active()) return undefined
      const value = last()
      const decision = decide(value) ?? fallbackWhileChecking(value)
      const noticeDone = store.notice === 'done' ? { noticeDone: true } : {}
      if (!decision) return { source: 'last', pending: true, ...noticeDone }
      const { resolved } = decision
      const selection = resolved?.selection
      return {
        source: resolved?.source ?? 'last',
        ...noticeDone,
        ...(selection ? { selection: { provider: selection.provider, model: selection.model } } : {}),
        ...(isObject(store.notice) ? { notice: { session: store.notice.session, model: store.notice.model } } : {})
      }
    }
  }
}
