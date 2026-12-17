import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { normalizeEnterpriseServerUrl, resolveEnterpriseUrl } from './deep-link.js'
export { normalizeAuditContext } from './audit-context.js'
export { parseAuditTitleUpdate } from './audit-title.js'
export { parseAuditFeedbackUpdate } from './audit-feedback.js'
export { parseUsageEventBatch, parseUsageAccepted } from './usage-telemetry.js'
export { DEFAULT_MODEL_CONFLICT, acceptsDefaultModel, parseDefaultModelState, parseDefaultModelRequest, parseDefaultModelCommand, parseDefaultModelResponse } from './default-model.js'

export const CONTRACT_VERSION = '0.5.0'
export const CLIENT_ID = 'dsh-desktop'
export const CALLBACK_PATH = '/dsh/callback'
export const ACCESS_REFRESH_SKEW_MS = 60_000
export const AUDIT_CONTEXT_FIELDS = Object.freeze(['conversation_id', 'request_kind', 'session_origin', 'parent_conversation_id', 'message_sources'])

export function parseAuditContextFields(value) {
  if (!isObject(value) || !Array.isArray(value.fields) || value.fields.some((field) => typeof field !== 'string')) return []
  return AUDIT_CONTEXT_FIELDS.filter((field) => value.fields.includes(field))
}

export const COMPATIBLE_CONTRACT_VERSIONS = Object.freeze(['0.4.0', CONTRACT_VERSION])
export const API_PATHS = Object.freeze({
  config: '/api/v1/dsh/config',
  authorizations: '/api/v1/dsh/authorizations',
  token: '/api/v1/dsh/token',
  logout: '/api/v1/dsh/logout',
  models: '/api/v1/dsh/models',
  chat: '/api/v1/dsh/chat/completions',
  responses: '/api/v1/dsh/responses',
  auditPolicy: '/api/v1/dsh/model-audit/policy',
  auditTitle: '/api/v1/dsh/audit/conversations/title',
  auditFeedback: '/api/v1/dsh/audit/message-feedback',
  usage: '/api/v1/dsh/usage',
  usageEvents: '/api/v1/dsh/telemetry/events',
  defaultModel: '/api/v1/dsh/me/default-model'
})

const PKCE_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/u
const TOKEN_MAX_LENGTH = 32 * 1024
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export class EnterpriseApiError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'EnterpriseApiError'
    this.status = options.status
    this.code = options.code
    this.type = options.type
    this.requestId = options.requestId
    this.uncertain = options.uncertain === true
  }
}

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requiredString(value, field, maximum = 4096) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum) {
    throw new Error(`BiSheng response has an invalid ${field}.`)
  }
  return value
}

function requiredInteger(value, field, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`BiSheng response has an invalid ${field}.`)
  }
  return value
}

function requiredTimestamp(value, field) {
  const text = requiredString(value, field, 128)
  if (!Number.isFinite(Date.parse(text))) throw new Error(`BiSheng response has an invalid ${field}.`)
  return text
}

function identity(value, kind) {
  if (!isObject(value)) throw new Error(`BiSheng response is missing ${kind}.`)
  if (kind === 'user') {
    return {
      id: requiredString(value.id, 'user id', 256),
      username: requiredString(value.username, 'username', 256),
      display_name: requiredString(value.display_name, 'display name', 256)
    }
  }
  return {
    id: requiredString(value.id, 'tenant id', 256),
    name: requiredString(value.name, 'tenant name', 256)
  }
}

export function createPkceTransaction() {
  const codeVerifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  if (!PKCE_PATTERN.test(codeVerifier)) throw new Error('Generated PKCE verifier is invalid.')
  return {
    codeVerifier,
    codeChallenge: createHash('sha256').update(codeVerifier, 'ascii').digest('base64url'),
    state
  }
}

export function pkceChallenge(codeVerifier) {
  if (!PKCE_PATTERN.test(codeVerifier)) throw new Error('PKCE verifier is invalid.')
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url')
}

export function parseThirdPartyPolicy(value) {
  const source = isObject(value) ? value : {}
  const syncSeconds = Number.isSafeInteger(source.sync_seconds) && source.sync_seconds >= 5 && source.sync_seconds <= 3600
    ? source.sync_seconds
    : 60
  return {
    allowThirdPartyPlugins: source.allow_third_party_plugins === true,
    allowThirdPartyWorkbenches: source.allow_third_party_workbenches === true,
    syncSeconds
  }
}

export function parseConfig(value) {
  if (!isObject(value) || typeof value.enabled !== 'boolean') {
    throw new Error('BiSheng config response is invalid.')
  }
  if (!value.enabled) return { enabled: false }
  const contractVersion = requiredString(value.contract_version, 'contract version', 64)
  if (value.client_id !== CLIENT_ID || !COMPATIBLE_CONTRACT_VERSIONS.includes(contractVersion)) {
    throw new Error('BiSheng DSH contract version is incompatible with this Desktop build.')
  }
  const fields = parseAuditContextFields(value.audit_context)
  return { enabled: true, client_id: CLIENT_ID, contract_version: contractVersion,
    ...(fields.length ? { audit_context: { fields } } : {}),
    ...(isObject(value.audit_conversation_title) && value.audit_conversation_title.version === 1
      ? { audit_conversation_title: { version: 1 } } : {}),
    ...(isObject(value.audit_message_feedback) && value.audit_message_feedback.version === 1
      ? { audit_message_feedback: { version: 1 } } : {}),
    ...(isObject(value.usage_telemetry) && value.usage_telemetry.version === 1
      ? { usage_telemetry: { version: 1 } } : {}),
    ...(isObject(value.default_model) && value.default_model.version === 1
      ? { default_model: { version: 1 } } : {}) }
}

export function parseAuthorization(value, base) {
  if (!isObject(value)) throw new Error('BiSheng authorization response is invalid.')
  const authId = requiredString(value.auth_id, 'authorization id', 256)
  const authorizeUrl = new URL(requiredString(value.authorize_url, 'authorization URL', 4096))
  const expected = resolveEnterpriseUrl('/desktop-login', base)
  if (authorizeUrl.origin !== expected.origin || authorizeUrl.pathname !== expected.pathname || authorizeUrl.username || authorizeUrl.password || authorizeUrl.hash) {
    throw new Error(`BiSheng authorization URL left the confirmed platform origin: the server's login page is at ${authorizeUrl.origin}${authorizeUrl.pathname}, you entered ${expected.origin}${expected.pathname}. Use the address the platform is published under.`)
  }
  if (authorizeUrl.searchParams.get('auth_id') !== authId) {
    throw new Error('BiSheng authorization URL does not match its authorization id.')
  }
  const expiresIn = requiredInteger(value.expires_in, 'authorization expiry', 1)
  return { auth_id: authId, authorize_url: authorizeUrl.toString(), expires_in: expiresIn }
}

export function parseToken(value, base, receivedAt = Date.now()) {
  if (!isObject(value)) throw new Error('BiSheng token response is invalid.')
  if (value.token_type !== 'Bearer') throw new Error('BiSheng token type is not Bearer.')
  const expiresIn = requiredInteger(value.expires_in, 'access expiry', 1)
  const refreshExpiresIn = requiredInteger(value.refresh_expires_in, 'refresh expiry', 1)
  return {
    base,
    token_type: 'Bearer',
    access_token: requiredString(value.access_token, 'access token', TOKEN_MAX_LENGTH),
    access_expires_at: new Date(receivedAt + expiresIn * 1000).toISOString(),
    access_lifetime_seconds: expiresIn,
    refresh_token: requiredString(value.refresh_token, 'refresh token', TOKEN_MAX_LENGTH),
    refresh_expires_at: new Date(receivedAt + refreshExpiresIn * 1000).toISOString(),
    session_id: requiredString(value.session_id, 'session id', 256),
    session_expires_at: requiredTimestamp(value.session_expires_at, 'session expiry'),
    user: identity(value.user, 'user'),
    tenant: identity(value.tenant, 'tenant')
  }
}

function parseModelReasoning(value) {
  if (!isObject(value) || !Array.isArray(value.efforts) || value.efforts.length === 0 || value.efforts.length > 32) {
    throw new Error('BiSheng model reasoning metadata is invalid.')
  }
  const ids = new Set()
  const efforts = value.efforts.map((effort) => {
    if (!isObject(effort) || typeof effort.id !== 'string' || !effort.id.trim() || effort.id.length > 128 || ids.has(effort.id)
      || typeof effort.name !== 'string' || !effort.name.trim() || effort.name.length > 256) {
      throw new Error('BiSheng model reasoning effort is invalid.')
    }
    ids.add(effort.id)
    return { id: effort.id, name: effort.name, ...(typeof effort.description === 'string' ? { description: effort.description } : {}) }
  })
  if (value.defaultEffort !== undefined && !ids.has(value.defaultEffort)) {
    throw new Error('BiSheng model default reasoning effort is invalid.')
  }
  return { efforts, ...(value.defaultEffort === undefined ? {} : { defaultEffort: value.defaultEffort }) }
}

// Server-formatted ratio against the tenant base model: two decimals, or "<0.01".
const PRICING_RATIO_PATTERN = /^(?:<0\.01|(?:0|[1-9]\d{0,11})\.\d{2})$/

/** Credit ratio hint for display only; billing stays on the server. Invalid hints are dropped, never the model. */
function parsePricingHint(value) {
  if (!isObject(value) || typeof value.base !== 'boolean' || typeof value.free !== 'boolean') return undefined
  if (value.ratio !== null && (typeof value.ratio !== 'string' || !PRICING_RATIO_PATTERN.test(value.ratio))) return undefined
  return { ratio: value.ratio, base: value.base, free: value.free }
}

function parseModelEntry(entry, seen) {
  if (!isObject(entry) || !isObject(entry.capabilities)) return undefined
  if (typeof entry.id !== 'string' || entry.id.length === 0 || entry.id.length > 512) return undefined
  if (seen.has(entry.id)) return undefined
  if (
    typeof entry.capabilities.streaming !== 'boolean' ||
    typeof entry.capabilities.tools !== 'boolean' ||
    typeof entry.capabilities.reasoning_content !== 'boolean' ||
    (entry.capabilities.vision !== undefined && typeof entry.capabilities.vision !== 'boolean') ||
    (entry.capabilities.responses !== undefined && typeof entry.capabilities.responses !== 'boolean')
  ) {
    return undefined
  }
  let reasoning
  let inputModalities
  try {
    if (entry.reasoning !== undefined) reasoning = parseModelReasoning(entry.reasoning)
    if (entry.supported_reasoning_levels !== undefined || entry.default_reasoning_level !== undefined) {
      if (!Array.isArray(entry.supported_reasoning_levels)) return undefined
      const declared = parseModelReasoning({
        efforts: entry.supported_reasoning_levels.map((level) => isObject(level)
          ? { id: level.effort, name: level.description, description: level.description }
          : level),
        ...(entry.default_reasoning_level === undefined ? {} : { defaultEffort: entry.default_reasoning_level })
      })
      // Two authoritative declarations must agree; never silently select one.
      if (reasoning && (reasoning.defaultEffort !== declared.defaultEffort ||
          reasoning.efforts.length !== declared.efforts.length ||
          reasoning.efforts.some((effort) => !declared.efforts.some((item) => item.id === effort.id && item.name === effort.name &&
            (effort.description === undefined || item.description === undefined || item.description === effort.description))))) return undefined
      reasoning = reasoning
        ? { ...declared, efforts: declared.efforts.map((effort) => ({
          ...effort,
          ...(reasoning.efforts.find((item) => item.id === effort.id)?.description === undefined
            ? {}
            : { description: reasoning.efforts.find((item) => item.id === effort.id)?.description })
        })) }
        : declared
    }
    if (entry.input_modalities !== undefined) {
      if (!Array.isArray(entry.input_modalities) || entry.input_modalities.length === 0 ||
          entry.input_modalities.some((item) => item !== 'text' && item !== 'image') ||
          new Set(entry.input_modalities).size !== entry.input_modalities.length) return undefined
      inputModalities = [...entry.input_modalities]
      if (entry.capabilities.vision !== undefined && entry.capabilities.vision !== inputModalities.includes('image')) return undefined
    }
  } catch {
    // Reject invalid capability declarations; parseModels reports the invalid catalog.
    return undefined
  }
  seen.add(entry.id)
  const usage = isObject(entry.usage) ? parseUsageLenient(entry.usage) : undefined
  const contextWindow = optionalPositiveInteger(entry.context_window) ??
    optionalPositiveInteger(entry.contextWindow) ??
    optionalPositiveInteger(entry.capabilities.context_window) ??
    optionalPositiveInteger(entry.capabilities.contextWindow)
  const maxTokens = optionalPositiveInteger(entry.max_tokens) ??
    optionalPositiveInteger(entry.maxTokens) ??
    optionalPositiveInteger(entry.capabilities.max_tokens) ??
    optionalPositiveInteger(entry.capabilities.maxTokens)
  const pricingHint = parsePricingHint(entry.pricing_hint)
  return {
    id: entry.id,
    object: typeof entry.object === 'string' && entry.object.length > 0 ? entry.object : 'model',
    created: Number.isSafeInteger(entry.created) ? entry.created : 0,
    owned_by: typeof entry.owned_by === 'string' && entry.owned_by.length > 0 ? entry.owned_by : 'bisheng',
    display_name: typeof entry.display_name === 'string' && entry.display_name.length > 0 ? entry.display_name : entry.id,
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(typeof entry.slug === 'string' && entry.slug.trim() ? { slug: entry.slug.trim() } : {}),
    ...(contextWindow && contextWindow > 0 ? { context_window: contextWindow } : {}),
    ...(maxTokens && maxTokens > 0 ? { max_tokens: maxTokens } : {}),
    ...(inputModalities === undefined ? {} : { input_modalities: inputModalities }),
    ...(entry.supported_reasoning_levels === undefined ? {} : {
      supported_reasoning_levels: reasoning.efforts.map((effort) => ({ effort: effort.id, description: effort.name }))
    }),
    ...(entry.default_reasoning_level === undefined ? {} : { default_reasoning_level: reasoning.defaultEffort }),
    capabilities: {
      streaming: entry.capabilities.streaming,
      tools: entry.capabilities.tools,
      vision: inputModalities === undefined ? (entry.capabilities.vision ?? false) : inputModalities.includes('image'),
      reasoning_content: entry.capabilities.reasoning_content,
      ...(entry.capabilities.responses === undefined ? {} : { responses: entry.capabilities.responses }),
      ...(contextWindow && contextWindow > 0 ? { context_window: contextWindow } : {}),
      ...(maxTokens && maxTokens > 0 ? { max_tokens: maxTokens } : {})
    },
    ...(pricingHint ? { pricing_hint: pricingHint } : {}),
    ...(usage && usage.source !== 'unavailable' ? { usage } : {})
  }
}

export function parseModels(value) {
  if (!isObject(value) || value.object !== 'list' || !Array.isArray(value.data)) {
    throw new Error('BiSheng models response is invalid.')
  }
  const seen = new Set()
  return value.data.map((entry) => {
    const parsed = parseModelEntry(entry, seen)
    if (!parsed) throw new Error('BiSheng models response contains an invalid model.')
    return parsed
  })
}

export function parseModelsLenient(value) {
  return parseModelCatalog(value) ?? []
}

/** A valid empty list confirms withdrawal. A failed or wholly unreadable list tells us nothing. */
export function parseModelCatalog(value) {
  if (!isObject(value) || value.object !== 'list' || !Array.isArray(value.data)) {
    return undefined
  }
  const seen = new Set()
  const models = value.data.flatMap((entry) => {
    const parsed = parseModelEntry(entry, seen)
    return parsed ? [parsed] : []
  })
  return models.length > 0 || value.data.length === 0 ? models : undefined
}

function optionalPositiveInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function optionalInteger(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'string' && /^-?\d+$/u.test(value)) value = Number(value)
  return Number.isSafeInteger(value) ? value : null
}

function optionalTimestamp(value) {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null
  return value
}

function unwrapUsage(value) {
  if (!isObject(value)) return undefined
  if (isObject(value.usage)) return value.usage
  if (isObject(value.data) && !Array.isArray(value.data)) return value.data
  if (isObject(value.quota)) return value.quota
  return value
}

export function unavailableUsage() {
  return {
    source: 'unavailable',
    quota_state: 'unavailable',
    used: null,
    limit: null,
    remaining: null,
    as_of: null
  }
}

export function parseUsage(value) {
  if (!isObject(value)) throw new Error('BiSheng usage response is invalid.')
  const source = requiredString(value.source, 'usage source', 32)
  const quotaState = requiredString(value.quota_state, 'quota state', 32)
  if (!['live', 'persisted', 'unavailable'].includes(source)) {
    throw new Error('BiSheng usage response has an unsupported source.')
  }
  if (!['available', 'exhausted', 'unavailable'].includes(quotaState)) {
    throw new Error('BiSheng usage response has an unsupported quota state.')
  }
  const nullableInteger = (field) => value[field] === null ? null : requiredInteger(value[field], field)
  const nullableTimestamp = (field) => value[field] === null ? null : requiredTimestamp(value[field], field)
  return {
    month: requiredString(value.month, 'usage month', 16),
    billing_timezone: requiredString(value.billing_timezone, 'billing timezone', 128),
    period_start: requiredTimestamp(value.period_start, 'period start'),
    reset_at: requiredTimestamp(value.reset_at, 'usage reset'),
    used: nullableInteger('used'),
    limit: nullableInteger('limit'),
    remaining: nullableInteger('remaining'),
    source,
    as_of: nullableTimestamp('as_of'),
    quota_state: quotaState
  }
}

export function parseUsageLenient(value) {
  const raw = unwrapUsage(value)
  if (!isObject(raw)) return unavailableUsage()
  const used = optionalInteger(raw.used ?? raw.used_tokens ?? raw.consumed)
  const limit = optionalInteger(raw.limit ?? raw.total ?? raw.quota ?? raw.max)
  const remaining = optionalInteger(raw.remaining ?? raw.left)
  const source = ['live', 'persisted', 'unavailable'].includes(raw.source)
    ? raw.source
    : used === null && limit === null ? 'unavailable' : 'live'
  const quotaState = ['available', 'exhausted', 'unavailable'].includes(raw.quota_state)
    ? raw.quota_state
    : limit === 0 || (used !== null && limit !== null && used >= limit)
      ? 'exhausted'
      : used === null && limit === null ? 'unavailable' : 'available'
  return {
    ...(typeof raw.month === 'string' ? { month: raw.month } : {}),
    ...(typeof raw.billing_timezone === 'string' ? { billing_timezone: raw.billing_timezone } : {}),
    ...(optionalTimestamp(raw.period_start) ? { period_start: optionalTimestamp(raw.period_start) } : {}),
    ...(optionalTimestamp(raw.reset_at) ? { reset_at: optionalTimestamp(raw.reset_at) } : {}),
    used,
    limit,
    remaining,
    source,
    as_of: optionalTimestamp(raw.as_of),
    quota_state: quotaState
  }
}

export function accessNeedsRefresh(session, now = Date.now()) {
  return Date.parse(session.access_expires_at) - now < ACCESS_REFRESH_SKEW_MS
}

export async function requestJson(baseValue, path, options = {}) {
  const base = normalizeEnterpriseServerUrl(baseValue, {
    allowInsecureLoopback: options.allowInsecureLoopback === true,
    allowInsecurePrivateHttp: options.allowInsecurePrivateHttp === true
  })
  const endpoint = resolveEnterpriseUrl(path, base)
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 15_000)
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
  let response
  try {
    response = await fetch(endpoint, {
      method: options.method ?? 'GET',
      redirect: 'error',
      signal,
      headers: {
        accept: 'application/json',
        'x-request-id': randomUUID(),
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(options.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {})
      },
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) })
    })
  } catch (error) {
    if (options.signal?.aborted) throw error
    throw new EnterpriseApiError('Could not reach the BiSheng platform.', {
      code: 'network_error',
      uncertain: options.uncertainOnTransport === true
    })
  }
  const requestId = response.headers.get('x-request-id') ?? undefined
  const text = await response.text()
  if (Buffer.byteLength(text) > MAX_RESPONSE_BYTES) {
    throw new EnterpriseApiError('BiSheng response is too large.', {
      status: response.status,
      code: 'invalid_response',
      requestId
    })
  }
  let body
  try {
    body = text === '' ? {} : JSON.parse(text)
  } catch {
    throw new EnterpriseApiError(`BiSheng returned a non-JSON response (${response.status}).`, {
      status: response.status,
      code: 'invalid_response',
      requestId
    })
  }
  if (!response.ok) {
    const error = isObject(body.error) ? body.error : {}
    throw new EnterpriseApiError(
      typeof error.message === 'string' && error.message.length <= 1000
        ? error.message
        : `BiSheng rejected the request (${response.status}).`,
      {
        status: response.status,
        code: typeof error.code === 'string' ? error.code : 'request_failed',
        type: typeof error.type === 'string' ? error.type : undefined,
        requestId: typeof body.request_id === 'string' ? body.request_id : requestId,
        uncertain: options.uncertainOnTransport === true && response.status >= 500
      }
    )
  }
  return { body, requestId }
}
