import { brokerChat } from './model-transport.js'
import { parseDisplayProfile } from './display-profile.js'
import { enterpriseProductName } from './product-name.js'
import { createAuditFeedbackSync } from './audit-feedback.js'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { CONTENT_SAFETY_ERROR_COPY } from './error-copy.js'
import { createContentSafetyLocaleScope } from './content-safety-locale.js'
import { completionProjection } from './completion-projection.js'
import { applyEnterpriseSkills } from './work-skills.js'
import { applyWorkFiles } from './work-files.js'
import { applyWorkResources } from './work-resources.js'
import { installMacChromePolicy } from './mac-chrome.js'
import { applyEnterpriseSearchPolicy } from './search-policy.js'
import { applyWorkCapabilities } from './work-capabilities.js'
import { enterpriseImageRequestTarget } from './request-images.js'
import { applyEnterpriseMarket } from './market.js'
import { applyEnterpriseWorkbenchMarket } from './workbench-market.js'
import { applyWorkbenchFavorites } from './workbench-favorites.js'
import { applyEnterpriseWorkbenchAccess } from './workbench-access.js'
import { applyEnterpriseWorkbenchInstall } from './workbench-install.js'
import { readScreenshotResponse } from './workbench-screenshots.js'
import { applyEnterpriseAuth, createEnterpriseAuthTransport, createWorkbenchCloudTransport, EnterpriseAuthError } from './enterprise-auth.js'
import { createWebEnterpriseAuth } from './web-auth.js'
import { applyWorkbenchCloud, configureDevPackageStore } from './workbench-cloud.js'
import { installDevelopmentPackage, registerCloudPublishTool, replaceDevelopmentWithEnterprise } from './cloud-publish-tools.js'
import { installEnterpriseWorkbench } from './workbench-install.js'
import {
  API_PATHS,
  CLIENT_ID,
  accessNeedsRefresh,
  createPkceTransaction,
  parseAuthorization,
  parseConfig,
  parseModelCatalog,
  parseThirdPartyPolicy,
  parseToken,
  parseUsageLenient,
  unavailableUsage
} from './contract.js'
import { createAuditTitleSync } from './audit-title.js'
import { createEnterpriseDefaultModel, DEFAULT_MODEL_CONFLICT, DEFAULT_MODEL_PATH, acceptsDefaultModel, parseDefaultModelCommand, parseDefaultModelResponse, parseDefaultModelState } from './default-model.js'
import { createUsageTelemetry, createUsageHttpSender } from './usage-telemetry.js'
import {
  isInsecurePrivateHttpOrigin,
  normalizeEnterpriseServerUrl,
  parseEnterpriseLoginDeepLink,
  resolveEnterpriseUrl
} from './deep-link.js'
import { EnterpriseLlmAdapter, pickAttributionHeaders } from './openai.js'
import { createEnterpriseProxyHandler, PROXY_ROUTE_PREFIXES } from './enterprise-proxy.js'
import { EnterpriseClient, EnterpriseHttpError } from './enterprise-client.js'

export { EnterpriseAuthError } from './enterprise-auth.js'

export const name = 'dsh-desktop-enterprise'
export const inject = ['connection', 'llm', 'loader']
export const BISHENG_PROVIDER_ROUTE = 'bisheng-enterprise'

const LOCAL_PATHS = Object.freeze({
  state: '/api/enterprise.state',
  auditPolicy: '/api/enterprise.audit.policy',
  refreshProfile: '/api/enterprise.profile.refresh',
  inspectBase: '/api/enterprise.base.inspect',
  start: '/api/enterprise.login.start',
  manual: '/api/enterprise.login.manual',
  inspectDeepLink: '/api/enterprise.deep-link.inspect',
  confirmDeepLink: '/api/enterprise.deep-link.confirm',
  refresh: '/api/enterprise.refresh',
  refreshModels: '/api/enterprise.models.refresh',
  reselectModel: '/api/enterprise.model.reselected',
  logout: '/api/enterprise.logout',
  chatHistory: '/api/enterprise.chat.history',
  chatDelete: '/api/enterprise.chat.delete',
  defaultModel: '/api/enterprise.default-model'
})

const MAX_JSON_BYTES = 64 * 1024

function disabledState(error) {
  return {
    connected: false,
    secureStorageAvailable: true,
    storageMode: 'session',
    phase: 'idle',
    revision: 0,
    models: [],
    modelsAvailable: false,
    ...(error ? { error } : {})
  }
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function allowInsecureLoopback() {
  return process.env.DSH_DESKTOP_ENTERPRISE_ALLOW_INSECURE_LOOPBACK === '1'
}

function inspectUrlOptions() {
  return {
    allowInsecureLoopback: allowInsecureLoopback(),
    allowInsecurePrivateHttp: true
  }
}

function inspectedBase(base) {
  return {
    base,
    ...(isInsecurePrivateHttpOrigin(base) ? { insecurePrivateHttp: true } : {})
  }
}

function parseBrokerOrigin(urlValue, capability) {
  if (!urlValue || !capability) return undefined
  let url
  try {
    url = new URL(urlValue)
  } catch {
    console.warn('[enterprise] broker URL is invalid')
    return undefined
  }
  if (
    url.protocol !== 'http:'
    || (url.hostname !== '127.0.0.1' && url.hostname !== '[::1]')
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    console.warn('[enterprise] broker URL must be an HTTP loopback origin without credentials, query or hash')
    return undefined
  }
  return { origin: url.origin, capability }
}

function brokerConfig(ctx, config) {
  const injected = (typeof ctx?.get === 'function' ? ctx.get('enterpriseBroker') : ctx?.enterpriseBroker) ?? config?.broker
  if (injected && typeof injected === 'object') {
    const resolved = parseBrokerOrigin(injected.origin ?? injected.url, injected.capability)
    if (resolved) return resolved
  }
  const urlValue = process.env.DSH_DESKTOP_ENTERPRISE_BROKER_URL
  const capability = process.env.DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY
  // Consume the owner secret before any market plugin is imported. This is not a Node sandbox.
  delete process.env.DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY
  if (!urlValue || !capability) {
    console.warn('[enterprise] broker configuration missing', { urlConfigured: Boolean(urlValue), capabilityConfigured: Boolean(capability) })
    return undefined
  }
  return parseBrokerOrigin(urlValue, capability)
}

export function provideEnterpriseBroker(ctx, broker) {
  const resolved = parseBrokerOrigin(broker?.origin ?? broker?.url, broker?.capability)
  if (!resolved) throw new Error('Invalid enterprise broker configuration.')
  if (typeof ctx?.provide === 'function') ctx.provide('enterpriseBroker', resolved)
  return resolved
}

async function readJson(request) {
  const text = await request.text()
  if (Buffer.byteLength(text) > MAX_JSON_BYTES) throw new Error('Request body is too large.')
  if (!text) return {}
  const body = JSON.parse(text)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new Error('Request body must be a JSON object.')
  }
  return body
}

function jsonResponse(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'no-store' }
  })
}

function registerJsonRoute(connection, path, methods, handler) {
  connection.fetch.register({
    path,
    methods,
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        return jsonResponse(await handler(request))
      } catch (error) {
        const status = Number(error?.status) || (error instanceof EnterpriseHttpError ? error.status : 400)
        const errorCode = error?.code || (status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST')
        return jsonResponse({ ok: false, error: errorMessage(error), errorCode }, status)
      }
    }
  })
}

function unavailable() {
  throw Object.assign(new Error('Enterprise login is not available yet.'), { status: 503 })
}

async function requestBrokerJson(broker, path, body, signal, { accountPoll = false } = {}) {
  if (!broker) unavailable()
  let response
  try {
    response = await fetch(new URL(path, `${broker.origin}/`), {
      method: body === undefined ? 'GET' : 'POST',
      signal,
      redirect: 'error',
      headers: {
        authorization: `Bearer ${broker.capability}`,
        ...(accountPoll ? { 'x-dsh-account-poll': '1' } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
  } catch (error) {
    signal?.throwIfAborted()
    console.warn('[enterprise] broker request failed', { path }, error)
    unavailable()
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw Object.assign(new Error(typeof payload.error === 'string' ? payload.error : `Enterprise request failed (${response.status}).`), {
      status: response.status,
      ...(typeof payload.errorCode === 'string' && payload.errorCode ? { errorCode: payload.errorCode } : {})
    })
  }
  return payload
}

function startEphemeralLoginCallbackServer(onAccepted) {
  return new Promise((resolve) => {
    let closed = false
    const server = createServer((req, res) => {
      try {
        const port = server.address()?.port || 0
        const url = new URL(req.url, `http://127.0.0.1:${port}`)
        if (url.pathname === '/dsh/callback') {
          const authId = url.searchParams.get('auth_id') || undefined
          const state = url.searchParams.get('state') || undefined
          const identityTicket = url.searchParams.get('identity_ticket') || undefined
          const error = url.searchParams.get('error') || undefined
          res.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store'
          })
          const safeName = enterpriseProductName().replace(/[&<>"']/gu, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
          res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${safeName}</title></head><body><p>Sign-in complete. You may return to the application.</p><script>window.close()</script></body></html>`)
          if (!closed && onAccepted) {
            onAccepted({ authId, state, identityTicket, error })
          }
          return
        }
      } catch {}
      res.writeHead(400, { 'content-type': 'text/plain' })
      res.end('Invalid request')
    })
    server.once('error', () => resolve(null))
    server.listen(0, '127.0.0.1', () => {
      const port = server.address()?.port
      if (!port) {
        server.close()
        resolve(null)
        return
      }
      resolve({
        port,
        redirectUri: `http://127.0.0.1:${port}/dsh/callback`,
        close: () => {
          if (!closed) {
            closed = true
            server.close()
          }
        }
      })
    })
  })
}

function getSessionStorePath() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'enterprise-session.json')
}

function saveSessionToDisk(session) {
  try {
    const filePath = getSessionStorePath()
    if (!session) {
      try { unlinkSync(filePath) } catch {}
      return
    }
    mkdirSync(join(filePath, '..'), { recursive: true })
    writeFileSync(filePath, JSON.stringify(session, null, 2), { encoding: 'utf8', mode: 0o600 })
  } catch (err) {
    console.warn('[enterprise] failed to save session to disk', err)
  }
}

function loadSessionFromDisk() {
  try {
    const filePath = getSessionStorePath()
    const content = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(content)
    if (parsed && typeof parsed.base === 'string' && parsed.tokens?.access_token) {
      return parsed
    }
  } catch {}
  return null
}

export function apply(ctx, config) {
  if (typeof ctx.inject === 'function') {
    ctx.inject(['loader'], applyEnterpriseSearchPolicy)
    installMacChromePolicy(ctx)
  }
  const broker = brokerConfig(ctx, config)
  if (!broker && process.env.DSH_DESKTOP_PATCH_FILE) throw new Error('Enterprise desktop login required.')
  const brokerJson = (path, body, signal) => requestBrokerJson(broker, path, body, signal)
  const connection = Reflect.get(ctx, 'connection')
  let market
  let workbenches
  let capabilityPolicy
  let fallbackPolicy = {
    allowThirdPartyPlugins: false,
    allowThirdPartyWorkbenches: false,
    connectionKey: ''
  }
  let sessionAuth = broker ? null : loadSessionFromDisk()
  // Own the entire Web sign-in, including setup. Keep credentials and the last committed account
  // together until the replacement has fetched its catalog and finished asynchronous cleanup.
  let sessionPending = null
  let refreshPromise = null
  const cancelPendingLogin = () => {
    clearTimeout(sessionPending?.expiryTimer)
    sessionPending?.callbackServer?.close?.()
    sessionPending = null
  }
  // Web login generation: +1 when a sign-in starts and when signing out. Default model saves carry
  // the generation of the state the settings page rendered and run only if it is still current.
  let loginGeneration = 0
  let account = sessionAuth && !broker
    ? {
        connected: true,
        secureStorageAvailable: true,
        storageMode: 'session',
        phase: 'connected',
        connectionKey: randomUUID(),
        revision: 1,
        base: sessionAuth.base,
        user: sessionAuth.user,
        tenant: sessionAuth.tenant,
        models: [],
        modelsAvailable: false,
        usage: unavailableUsage(),
        desktopVersion: process.env.DSH_DESKTOP_VERSION || '1.0.1'
      }
    : disabledState()
  let workSkills
  let workResources
  let workCapabilities
  let ingestLlmState = () => undefined
  let usageTelemetry
  let refreshUsageConnection = () => undefined
  const defaultModel = createEnterpriseDefaultModel({
    enterpriseOnly: Boolean(broker),
    storePath: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'enterprise-default-model.json'),
    ...(typeof ctx.llm?.isModelInCatalog === 'function' ? { isModelInCatalog: (provider, model) => ctx.llm.isModelInCatalog(provider, model) } : {}),
    warn: (reason, error) => console.warn('[enterprise-default-model]', reason, errorMessage(error))
  })
  // Bumped by every Web-mode save; a catalog read started before it keeps the saved default.
  let defaultModelGeneration = 0
  // The catalog and the conflict GET both carry the unversioned company default.
  let defaultModelReadSeq = 0
  let defaultModelAppliedSeq = 0
  // Web-mode default model requests in flight; cancelled by sign-in, sign-out and unload.
  const defaultModelRequests = new Set()
  // One save queue per login generation: a stuck save of a previous login never delays the next.
  let defaultModelSaves = { generation: -1, tail: Promise.resolve() }
  const cancelDefaultModelRequests = () => {
    for (const controller of defaultModelRequests) controller.abort()
    defaultModelRequests.clear()
  }
  /** Who a Web-mode request speaks for: the login (connectionKey + session) and its platform account. */
  const webOwner = () => sessionAuth && account.connected
    ? JSON.stringify([account.connectionKey, sessionAuth.tokens?.session_id, sessionAuth.base, sessionAuth.user?.id, sessionAuth.tenant?.id, account.base, account.user?.id, account.tenant?.id])
    : ''
  const restorePendingAccount = (pending) => {
    if (sessionPending !== pending) return
    cancelPendingLogin()
    account = { ...pending.previousAccount, revision: account.revision + 1 }
    ingestEnterpriseState(account)
  }
  const expirePendingLogin = () => {
    if (sessionPending?.expiresAt && Date.now() >= sessionPending.expiresAt) {
      restorePendingAccount(sessionPending)
    }
  }
  const withDefaultModelView = async (state) => {
    if (!broker && sessionPending) return account
    await defaultModel.prepareView()
    if (!broker && state.revision !== account.revision) state = account
    if (state.revision < ingestedRevision) return state
    const view = defaultModel.view()
    // Web: the login generation a save from this state must carry (desktop sends defaultModelEpoch).
    const generation = broker || !state?.defaultModel ? {} : { defaultModelEpoch: loginGeneration }
    return view ? { ...state, ...generation, defaultModelView: view } : { ...state, ...generation }
  }
  // Revisions keep increasing across logins: a late snapshot reaches no consumer (default model,
  // LLM adapter, telemetry) once a newer one was ingested.
  let ingestedRevision = -1
  const ingestDefaultModelState = (state) => {
    if (Number.isSafeInteger(state?.revision)) {
      if (state.revision < ingestedRevision) return false
      ingestedRevision = state.revision
    }
    defaultModel.ingest(broker ? state : { ...state, defaultModelEpoch: loginGeneration })
    return true
  }
  const ingestEnterpriseState = (state) => {
    if (!ingestDefaultModelState(state)) return
    ingestLlmState(state)
    usageTelemetry?.ingest(state)
    refreshUsageConnection(state)
  }

  // Platform config per address and login generation, shared by the usage and default-model
  // capability checks. A supported answer is kept until a reply lacks default_model (then re-read);
  // an unsupported one for ten minutes, so a server upgraded meanwhile is noticed.
  const platformConfigs = new Map()
  const readPlatformConfig = (base) => {
    const key = `${loginGeneration}|${base}`
    const cached = platformConfigs.get(key)
    if (cached && (cached.supported !== false || Date.now() - cached.at < 600_000)) return cached.promise
    const entry = { at: Date.now(), supported: undefined, promise: undefined }
    entry.promise = (async () => {
      try {
        const response = await fetch(`${base}${API_PATHS.config}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5_000), redirect: 'error', cache: 'no-store' })
        if (!response.ok) { await response.body?.cancel(); throw new Error(`Platform config unavailable (${response.status}).`) }
        const config = parseConfig(await response.json())
        entry.supported = config.enabled && config.default_model?.version === 1
        return config
      } catch (error) {
        if (platformConfigs.get(key) === entry) platformConfigs.delete(key)
        throw error
      }
    })()
    platformConfigs.set(key, entry)
    return entry.promise
  }
  // The last capability answer per login generation and address (the sign-in's own config
  // included): a failed re-read keeps it, only a config that says otherwise withdraws it. Only a
  // newer request of the current generation may change it: a late reply of an earlier login cannot.
  const capabilityAnswers = new Map()
  const advanceLoginGeneration = () => {
    cancelPendingLogin()
    refreshPromise = null
    platformConfigs.clear()
    capabilityAnswers.clear()
    return ++loginGeneration
  }
  let capabilityRequests = 0
  const rememberCapability = (generation, base, seq, config) => {
    const supported = config.enabled && config.default_model?.version === 1
    const key = `${generation}|${base}`
    if (generation !== loginGeneration || (capabilityAnswers.get(key)?.seq ?? -1) > seq) return supported
    capabilityAnswers.set(key, { seq, supported })
    return supported
  }
  const readDefaultModelCapability = async (base) => {
    const generation = loginGeneration
    const seq = ++capabilityRequests
    try {
      return rememberCapability(generation, base, seq, await readPlatformConfig(base))
    } catch (error) {
      // Optional capability: with no answer for this login, keep the previous "last model" behavior.
      console.warn('[enterprise] default model capability unavailable', errorMessage(error))
      return capabilityAnswers.get(`${generation}|${base}`)?.supported
    }
  }

  const fetchSessionData = async (base, accessToken) => {
    const generation = loginGeneration
    // A failed usage request must not hide a successful model list, or vice versa.
    const read = async (path) => {
      try {
        const response = await fetch(`${base}${path}`, {
          signal: AbortSignal.timeout(15_000),
          headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' }
        })
        if (response.ok) return await response.json()
        await response.body?.cancel()
        console.warn('[enterprise] request failed', path, response.status)
      } catch (error) {
        console.warn('[enterprise] request failed', path, errorMessage(error))
      }
      return undefined
    }
    const usagePromise = read(API_PATHS.usage).then(parseUsageLenient)
    const [catalog, supported] = await Promise.all([
      read(API_PATHS.models), readDefaultModelCapability(base)
    ])
    const models = parseModelCatalog(catalog)
    const catalogLoaded = models !== undefined
    const defaultModelState = supported && catalogLoaded ? parseDefaultModelState(catalog.default_model) : undefined
    // Missing may be a server fallback or a withdrawn capability: ask the config again next time.
    if (supported && catalogLoaded && !defaultModelState) platformConfigs.delete(`${generation}|${base}`)
    // Include usage if already available. The first turn must never wait for an unrelated quota read.
    const usage = await Promise.race([usagePromise, unavailableUsage()])
    return { models: models ?? [], catalogLoaded, usage, usagePromise, defaultModelState, defaultModelSupported: supported }
  }
  const publishSessionState = (state, usagePromise) => {
    const login = loginGeneration
    account = state
    ingestEnterpriseState(state)
    // Only fill this read's placeholder. Profile edits and model saves preserve it, a newer
    // catalog refresh or another sign-in replaces it.
    void usagePromise.then(usage => {
      if (usage === state.usage || disposed || login !== loginGeneration || !account.connected ||
          account.connectionKey !== state.connectionKey || account.usage !== state.usage) return
      account = { ...account, usage, revision: account.revision + 1 }
      ingestEnterpriseState(account)
    })
  }

  let disposed = false
  let tokenRefreshPromise = null
  let tokenRefreshKey
  const sessionChanged = () => new EnterpriseAuthError('session_changed', 'Enterprise account changed.', 409)
  const refreshSessionTokens = async () => {
    if (sessionPending) throw sessionChanged()
    if (!sessionAuth?.tokens?.refresh_token || !sessionAuth?.base) return
    const previous = sessionAuth
    const connectionKey = account.connectionKey
    const generation = loginGeneration
    // A renewal already sent may rotate the committed login's credentials while another login
    // is pending. Preserve them for rollback without resuming any requests from the old page.
    const committed = () => sessionPending?.previousAccount ?? account
    const assertCommitted = () => {
      if (disposed || sessionAuth !== previous || committed().connectionKey !== connectionKey) throw sessionChanged()
    }
    const waitForRefresh = async (promise) => {
      await promise
      if (disposed || sessionPending || loginGeneration !== generation || account.connectionKey !== connectionKey) throw sessionChanged()
    }
    const requireSignIn = error => {
      const state = { ...committed(), connected: false, phase: 'reauthRequired', ...(error ? { error } : {}) }
      if (sessionPending) {
        sessionPending.previousAccount = state
        return
      }
      account = state
      webAuth?.invalidate()
      ingestEnterpriseState(account)
    }
    const sameIdentity = value => value?.base === previous.base &&
      previous.user?.id && value.user?.id === previous.user.id &&
      previous.tenant?.id && value.tenant?.id === previous.tenant.id &&
      previous.tokens?.session_id && value.tokens?.session_id === previous.tokens.session_id
    if (tokenRefreshPromise && tokenRefreshKey === connectionKey) return waitForRefresh(tokenRefreshPromise)
    tokenRefreshKey = connectionKey
    const pending = (async () => {
      try {
        const disk = loadSessionFromDisk()
        assertCommitted()
        if (sameIdentity(disk) && disk?.tokens?.refresh_token && disk.tokens.refresh_token !== previous.tokens.refresh_token && !accessNeedsRefresh(disk.tokens)) {
          sessionAuth = disk
          return
        }
        const res = await fetch(`${previous.base}${API_PATHS.token}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({
            grant_type: 'refresh_token',
            refresh_token: previous.tokens.refresh_token
          })
        })
        assertCommitted()
        if (!res.ok) {
          const payload = await res.json().catch(() => ({}))
          assertCommitted()
          console.warn('[enterprise] token refresh failed', { status: res.status })
          const reloaded = loadSessionFromDisk()
          if (sameIdentity(reloaded) && reloaded?.tokens?.refresh_token && reloaded.tokens.refresh_token !== previous.tokens.refresh_token && !accessNeedsRefresh(reloaded.tokens)) {
            sessionAuth = reloaded
            return
          }
          const credentialRejected = res.status === 400 || res.status === 401 || res.status === 403
          if (credentialRejected) requireSignIn(payload.error?.message || `Token refresh failed (${res.status}).`)
          throw new EnterpriseAuthError(credentialRejected ? 'authorization_denied' : 'request_failed', 'Enterprise session refresh failed.', res.status)
        }
        const newTokens = parseToken(await res.json(), previous.base)
        assertCommitted()
        if (newTokens.user.id !== previous.user?.id || newTokens.tenant.id !== previous.tenant?.id) {
          requireSignIn()
          throw sessionChanged()
        }
        sessionAuth = {
          ...sessionAuth,
          tokens: newTokens,
          user: newTokens.user,
          tenant: newTokens.tenant
        }
        saveSessionToDisk(sessionAuth)
      } catch (err) {
        if (err instanceof EnterpriseAuthError) throw err
        console.warn('[enterprise] token refresh error', err)
        throw new EnterpriseAuthError('request_failed', 'Enterprise session refresh failed.', 503)
      }
    })()
    tokenRefreshPromise = pending
    try { return await waitForRefresh(pending) } finally {
      if (tokenRefreshPromise === pending) tokenRefreshPromise = null
    }
  }

  const ensureValidSessionAuth = async () => {
    expirePendingLogin()
    if (sessionPending) throw sessionChanged()
    if (!sessionAuth || disposed) return null
    const connectionKey = account.connectionKey
    const expiresAt = sessionAuth.tokens.session_expires_at
    if (expiresAt !== undefined && !(Date.parse(expiresAt) > Date.now())) {
      webAuth?.invalidate()
      account = { ...account, connected: false, phase: 'reauthRequired' }
      ingestEnterpriseState(account)
      throw new EnterpriseAuthError('not_connected', 'Enterprise session expired.', 401)
    }
    if (accessNeedsRefresh(sessionAuth.tokens)) {
      await refreshSessionTokens()
    }
    if (disposed || !account.connected || account.connectionKey !== connectionKey) throw sessionChanged()
    return sessionAuth
  }

  const refreshWebSession = async (failedToken, connectionKey) => {
    if (disposed || !account.connected || account.connectionKey !== connectionKey || !sessionAuth) throw sessionChanged()
    if (sessionAuth.tokens?.access_token === failedToken) await refreshSessionTokens()
    if (disposed || !account.connected || account.connectionKey !== connectionKey || !sessionAuth) throw sessionChanged()
    if (!sessionAuth.tokens?.access_token || sessionAuth.tokens.access_token === failedToken) throw new EnterpriseAuthError('authorization_denied', 'Enterprise session refresh failed.', 401)
    return sessionAuth
  }
  const webAuth = broker ? null : createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: ensureValidSessionAuth, refreshSession: refreshWebSession })
  ctx.effect(() => () => {
    disposed = true
    cancelPendingLogin()
    webAuth?.invalidate()
  }, 'dsh-desktop-enterprise: Web authorization')

  const enterpriseClient = new EnterpriseClient({
    getSessionAuth: ensureValidSessionAuth,
    refreshSessionTokens,
    refreshAfter401: token => refreshWebSession(token, account.connectionKey),
    getBroker: () => broker
  })

  const refreshSessionState = async () => {
    expirePendingLogin()
    if (disposed || !sessionAuth || sessionPending) return account
    if (refreshPromise) return refreshPromise
    const login = loginGeneration
    refreshPromise = (async () => {
      try {
        await ensureValidSessionAuth()
        if (disposed || !sessionAuth || login !== loginGeneration) return account
        const owner = webOwner()
        const generation = defaultModelGeneration
        const seq = ++defaultModelReadSeq
        const { models, catalogLoaded, usage, usagePromise, defaultModelState, defaultModelSupported } = await fetchSessionData(sessionAuth.base, sessionAuth.tokens.access_token)
        // The login changed while reading (sign-out, re-login, another platform): drop the result.
        if (disposed || !owner || webOwner() !== owner || login !== loginGeneration) return account
        const { defaultModel: previousDefault, defaultModelSupported: previousSupport, ...rest } = account
        // Only an explicit withdrawal overrides concurrent saves. An unavailable config or a
        // missing field leaves the last confirmed setting alone.
        const supported = defaultModelSupported ?? previousSupport
        let nextDefault = previousDefault
        if (!supported) {
          nextDefault = undefined
          if (previousSupport) cancelDefaultModelRequests()
        } else if (defaultModelState && acceptsDefaultModel(defaultModelState, previousDefault, {
          inOrder: seq > defaultModelAppliedSeq, savedSince: generation !== defaultModelGeneration
        })) {
          nextDefault = defaultModelState
          defaultModelAppliedSeq = seq
        }
        publishSessionState({
          ...rest,
          phase: catalogLoaded ? 'connected' : 'degraded',
          ...(catalogLoaded ? { models, modelsAvailable: models.length > 0 } : {}),
          usage,
          ...(nextDefault ? { defaultModel: nextDefault } : {}),
          ...(supported ? { defaultModelSupported: true } : {}),
          revision: (account.revision || 0) + 1
        }, usagePromise)
        return account
      } finally {
        if (login === loginGeneration) refreshPromise = null
      }
    })()
    return refreshPromise
  }

  const thirdPartyFlags = () => {
    if (capabilityPolicy) {
      const snap = capabilityPolicy.snapshot()
      const connected = account.connected === true && snap?.connected === true && snap?.connectionKey === account.connectionKey
      return {
        allowThirdPartyPlugins: connected && snap.allowThirdPartyPlugins === true,
        allowThirdPartyWorkbenches: connected && snap.allowThirdPartyWorkbenches === true
      }
    }
    const connected = account.connected === true && fallbackPolicy.connectionKey === account.connectionKey
    return {
      allowThirdPartyPlugins: connected && fallbackPolicy.allowThirdPartyPlugins === true,
      allowThirdPartyWorkbenches: connected && fallbackPolicy.allowThirdPartyWorkbenches === true
    }
  }
  const readBrokerState = async () => {
    if (!broker) expirePendingLogin()
    if (!broker && sessionPending) return account
    if (!broker && sessionAuth && !account.modelsAvailable) {
      await refreshSessionState().catch(() => undefined)
    }
    const state = broker ? await brokerJson('/v1/state') : account
    if (account.connectionKey !== state.connectionKey) {
      webAuth?.invalidate()
      await market?.stop()
      await workbenches?.stop()
      capabilityPolicy?.reset()
      fallbackPolicy = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false, connectionKey: '' }
    }
    if ((!state.connected && account.connected) || account.connectionKey !== state.connectionKey) { workResources?.clear(); workSkills?.clear(); workCapabilities?.clear() }
    account = state
    if (state.connected) void workCapabilities?.sync?.()?.catch(error => console.warn('[enterprise] tool catalog warmup failed', error))
    if (!state.connected) {
      capabilityPolicy?.reset()
      fallbackPolicy = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false, connectionKey: '' }
    } else if (capabilityPolicy) {
      void capabilityPolicy.refresh(state.connectionKey).catch(() => undefined)
    } else if (fallbackPolicy.connectionKey !== state.connectionKey) {
      await refreshFallbackPolicy(state.connectionKey)
    }
    ingestEnterpriseState(state)
    return withDefaultModelView({ ...state, ...thirdPartyFlags() })
  }
  const marketRequest = async (path, body, binary = false, screenshot = null) => {
    if (!broker) {
      if (!sessionAuth) unavailable()
      const auth = await ensureValidSessionAuth()
      if (!auth?.tokens?.access_token || !auth?.base) unavailable()
      const makeRequest = async (token) => {
        const url = resolveEnterpriseUrl(path, auth.base)
        return fetch(url, {
          method: body === undefined ? 'GET' : 'POST',
          ...(screenshot ? { signal: screenshot.signal, redirect: 'error', cache: 'no-store' } : {}),
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' })
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
      }
      let response = await makeRequest(auth.tokens.access_token)
      if (response.status === 401) {
        await refreshSessionTokens()
        if (sessionAuth?.tokens?.access_token) {
          response = await makeRequest(sessionAuth.tokens.access_token)
        }
      }
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}))
        const failure = new Error(payload.error || `Enterprise market request failed (${response.status}).`)
        if (typeof payload.errorCode === 'string' && payload.errorCode) failure.code = payload.errorCode
        throw failure
      }
      if (screenshot) return readScreenshotResponse(response, screenshot.signal, screenshot.image)
      if (binary) return Buffer.from(await response.arrayBuffer())
      const data = await response.json()
      if (data && (data.status_code === 401 || data.status_code === 403)) {
        await refreshSessionTokens()
        if (sessionAuth?.tokens?.access_token && sessionAuth.tokens.access_token !== auth.tokens.access_token) {
          const retry = await makeRequest(sessionAuth.tokens.access_token)
          if (retry.ok) {
            const retryData = await retry.json()
            if (retryData?.status_code !== 401 && retryData?.status_code !== 403) return retryData
          }
        }
        const failure = new Error(data.status_message || 'Invalid enterprise credential')
        failure.status = data.status_code
        throw failure
      }
      return data
    }
    const response = await fetch(new URL('/v1/market', broker.origin), {
      method: 'POST', redirect: 'error',
      ...(screenshot ? { signal: screenshot.signal, cache: 'no-store' } : {}),
      headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
      body: JSON.stringify({ path, connectionKey: account.connectionKey, ...(body === undefined ? {} : { body }) })
    })
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}))
      const failure = new Error(payload.error || `Enterprise market request failed (${response.status}).`)
      if (typeof payload.errorCode === 'string' && payload.errorCode) failure.code = payload.errorCode
      throw failure
    }
    if (screenshot) return readScreenshotResponse(response, screenshot.signal, screenshot.image)
    return binary ? Buffer.from(await response.arrayBuffer()) : response.json()
  }
  let fallbackRefreshPromise = null
  const refreshFallbackPolicy = async (connectionKey) => {
    if (!connectionKey || account.connectionKey !== connectionKey) return
    if (fallbackRefreshPromise) return fallbackRefreshPromise
    fallbackRefreshPromise = (async () => {
      try {
        const envelope = await marketRequest('/api/v1/dsh/market/capabilities')
        if (account.connectionKey !== connectionKey) return
        const parsed = envelope?.status_code === 200
          ? parseThirdPartyPolicy(envelope.data)
          : parseThirdPartyPolicy(undefined)
        fallbackPolicy = {
          allowThirdPartyPlugins: parsed.allowThirdPartyPlugins === true,
          allowThirdPartyWorkbenches: parsed.allowThirdPartyWorkbenches === true,
          connectionKey
        }
      } catch {
        if (account.connectionKey !== connectionKey) return
        fallbackPolicy = {
          allowThirdPartyPlugins: false,
          allowThirdPartyWorkbenches: false,
          connectionKey
        }
      } finally {
        fallbackRefreshPromise = null
      }
    })()
    return fallbackRefreshPromise
  }
  if (typeof ctx.inject === 'function') ctx.inject(['sessionProjections'], scoped => {
    scoped.sessionProjections?.register(completionProjection)
  })
  if (broker && typeof ctx.inject === 'function') ctx.inject(['connection', 'sessionQuery', 'workspaceFiles', 'fs', 'desktopFiles'], scoped => {
    applyWorkFiles(scoped, {
      root: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'enterprise-work-files'),
      state: () => account, refreshState: readBrokerState,
      readSession: signal => brokerJson('/v1/state', undefined, signal),
      request: (body, signal) => requestBrokerJson(broker, '/v1/work-files', body, signal)
    })
  })
  if (typeof ctx.inject === 'function') ctx.inject(['tools', 'sessions', 'systemPrompt'], scoped => { workResources = applyWorkResources(scoped, {
    state: () => account, refreshState: readBrokerState,
    request: (body, signal) => enterpriseClient.handleWorkResources(body, signal)
  }) })
  if (typeof ctx.inject === 'function') ctx.inject(['skills'], scoped => { workSkills = applyEnterpriseSkills(scoped, {
    resolveToolName: id => workCapabilities?.resolveToolName(id),
    state: () => account, refreshState: readBrokerState,
    request: (body, signal) => enterpriseClient.handleWorkSkills(body, signal)
  }) })
  if (typeof ctx.inject === 'function') ctx.inject(['tools', 'sessions'], scoped => {
    workCapabilities = applyWorkCapabilities(scoped, {
      state: () => account, refreshState: readBrokerState,
      request: (body, signal) => enterpriseClient.handleWorkCapabilities(body, signal)
    })
  })
  const verifyWorkbenchArtifact = async (input) => {
    if (broker) {
      const response = await fetch(new URL('/v1/workbench/verify', broker.origin), {
        method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...input, connectionKey: account.connectionKey })
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw Object.assign(new Error(payload.error || `Enterprise workbench verification failed (${response.status}).`), { status: response.status })
      }
      return payload
    }
    if (!sessionAuth) unavailable()
    const auth = await ensureValidSessionAuth()
    if (!auth?.tokens?.access_token || !auth?.base) unavailable()
    const path = `/api/v1/dsh/market/workbenches/${input.id}/versions/${input.versionId}/artifact`
    const res = await fetch(resolveEnterpriseUrl(path, auth.base), {
      headers: { authorization: `Bearer ${auth.tokens.access_token}` }
    })
    if (!res.ok) {
      return { ok: false, stage: 'download', error: `Failed to download artifact (${res.status}).` }
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (typeof input.sizeBytes === 'number' && buf.length !== input.sizeBytes) {
      return { ok: false, stage: 'size', error: 'Artifact size mismatch.' }
    }
    if (typeof input.sha256 === 'string') {
      const hash = createHash('sha256').update(buf).digest('hex')
      if (hash !== input.sha256) {
        return { ok: false, stage: 'sha256', error: 'Artifact checksum mismatch.' }
      }
    }
    return { ok: true }
  }
  const materializeWorkbenchArtifact = async (input) => {
    if (broker) {
      const response = await fetch(new URL('/v1/workbench/materialize', broker.origin), {
        method: 'POST', redirect: 'error',
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify({ ...input, connectionKey: account.connectionKey })
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw Object.assign(new Error(payload.error || `Enterprise workbench installation failed (${response.status}).`), { status: response.status })
      }
      return payload
    }
    if (!sessionAuth) unavailable()
    const auth = await ensureValidSessionAuth()
    if (!auth?.tokens?.access_token || !auth?.base) unavailable()
    const path = `/api/v1/dsh/market/workbenches/${input.id}/versions/${input.versionId}/artifact`
    const res = await fetch(resolveEnterpriseUrl(path, auth.base), {
      headers: { authorization: `Bearer ${auth.tokens.access_token}` }
    })
    if (!res.ok) {
      throw new Error(`Failed to download artifact (${res.status}).`)
    }
    const buf = Buffer.from(await res.arrayBuffer())
    if (typeof input.sha256 === 'string') {
      const hash = createHash('sha256').update(buf).digest('hex')
      if (hash !== input.sha256) {
        throw new Error('Artifact checksum mismatch.')
      }
    }
    const tmpDir = await mkdtemp(join(tmpdir(), 'dsh-wb-'))
    const artifactPath = join(tmpDir, 'package.tgz')
    await writeFile(artifactPath, buf)
    const ticket = randomUUID()
    return { ok: true, path: artifactPath, ticket, connectionKey: account.connectionKey }
  }
  const releaseWorkbenchArtifact = async (ticket, connectionKey) => {
    if (!broker || typeof ticket !== 'string' || typeof connectionKey !== 'string') return
    await fetch(new URL('/v1/workbench/release', broker.origin), {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
      body: JSON.stringify({ connectionKey, ticket })
    }).catch(() => undefined)
  }
  applyEnterpriseAuth(ctx)
  const grants = new WeakMap()
  const auth = webAuth ?? {
    async grant(identity) {
      const value = await brokerJson('/v1/auth/grant', identity)
      if (typeof value.capability !== 'string' || !value.capability) throw new Error('Invalid enterprise grant.')
      const transport = createEnterpriseAuthTransport(broker.origin, value.capability)
      grants.set(transport, value.capability)
      return transport
    },
    async revoke(transport) {
      const capability = grants.get(transport)
      if (capability) {
        await brokerJson('/v1/auth/revoke', { capability })
        grants.delete(transport)
      }
    }
  }
  const accountController = {
    state: () => account,
    refreshState: readBrokerState,
    refreshProfile: readBrokerState,
    marketRequest,
    verifyWorkbenchArtifact,
    materializeWorkbenchArtifact,
    workbenchScreenshotRequest: (path, signal, image) => marketRequest(path, undefined, true, { signal, image }),
    releaseWorkbenchArtifact
  }
  market = applyEnterpriseMarket(ctx, accountController, {
    auth,
    authorizationAvailable: Boolean(broker || sessionAuth || process.env.DSH_WEB_RUNTIME === '1')
  })
  for (const [name, type] of [['audit-indicator-client.js', 'text/javascript'], ['work-ui-client.js', 'text/javascript'], ['work-files-client.js', 'text/javascript'], ['library-artwork.svg', 'image/svg+xml'], ['welcome-cases-client.js', 'text/javascript'], ['welcome-cases.json', 'application/json']]) {
    connection.fetch.register({ path: `/api/enterprise.workbenches/${name}`, methods: ['GET'], requestBody: 'buffered', fetch: () => new Response(readFileSync(new URL(`./${name}`, import.meta.url)), { headers: { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-cache' } }) })
  }
  connection.fetch.register({ path: '/api/enterprise.workbenches/workbench-favorites-client.js', methods: ['GET'], requestBody: 'buffered', fetch: () => new Response(readFileSync(new URL('./workbench-favorites-client.js', import.meta.url)), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } }) })
  connection.fetch.register({ path: '/api/enterprise.workbenches/workbench-card-client.js', methods: ['GET'], requestBody: 'buffered', fetch: () => new Response(readFileSync(new URL('./workbench-card-client.js', import.meta.url)), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } }) })
  connection.fetch.register({ path: '/api/enterprise.workbenches/workbench-counts-client.js', methods: ['GET'], requestBody: 'buffered', fetch: () => new Response(readFileSync(new URL('./workbench-counts-client.js', import.meta.url)), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } }) })
  connection.fetch.register({ path: '/api/enterprise.workbenches/client.js', methods: ['GET'], requestBody: 'buffered', fetch: () => new Response(readFileSync(new URL('./workbench-collection-client.js', import.meta.url)), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' } }) })
  applyWorkbenchFavorites(ctx, accountController, join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'desktop-workbenches'))
  workbenches = applyEnterpriseWorkbenchMarket(ctx, accountController)
  const workbenchAccess = applyEnterpriseWorkbenchAccess(ctx, { root: join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'desktop-workbenches'), account: accountController, market: workbenches })
  // F009: the workbench page asks whether this employee may build a cloud workbench before it writes the instruction.
  connection.fetch.register({ path: '/api/enterprise.workbenches/development-context', methods: ['GET'], requestBody: 'buffered', async fetch() {
    const headers = { 'cache-control': 'no-store' }
    try {
      await readBrokerState()
      if (!broker || !account.connected || !account.connectionKey) return Response.json({ connected: false }, { headers })
      const context = await brokerJson('/v1/workbench-cloud/context', { connectionKey: account.connectionKey })
      if (!account.connected || account.connectionKey !== context.connectionKey) return Response.json({ connected: false }, { headers })
      return Response.json({ connected: true, ...context }, { headers })
    } catch (error) {
      return Response.json({ connected: false, error: error.message }, { status: 503, headers })
    }
  } })
  if (broker && typeof ctx.provide === 'function' && typeof ctx.inject === 'function') {
    // F009: installed enterprise workbenches call their own cloud service through the Desktop main process.
    // Development packages survive a restart of the Harness (which applying a replaced package needs) and of the Desktop.
    void configureDevPackageStore(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'desktop-workbenches', 'dev-packages.json'))
    applyWorkbenchCloud(ctx, {
      transport: createWorkbenchCloudTransport(broker.origin, broker.capability), account: accountController, installs: () => workbenchAccess.installs(),
      trials: async () => {
        const state = accountController.state()
        if (!state?.connected || !state.connectionKey) return []
        const answer = await brokerJson('/v1/cloud-publish', { action: 'trials', connectionKey: state.connectionKey })
        return Array.isArray(answer?.trials) ? answer.trials : []
      }
    })
    // F009 C1: the Agent's publish tool; confirmations happen in the conversation, packaging and submission in the main process.
    registerCloudPublishTool(ctx, { request: body => brokerJson('/v1/cloud-publish', body), account: accountController, market: () => workbenches, installEnterprise: (manager, packages, id) => installEnterpriseWorkbench(manager, packages, id) })
  }
  // F009 E1: a link-started local trial; the main process minted the ticket after the employee confirmed in the native box.
  let trialManager, trialPackages
  if (typeof ctx.inject === 'function') {
    // A standalone Web plugin has no Harness services (and no broker) to resolve these from.
    ctx.inject(['pluginManager'], scoped => { trialManager = scoped.pluginManager; return () => { if (trialManager === scoped.pluginManager) trialManager = undefined } })
    ctx.inject(['enterpriseWorkbenchPackages'], scoped => { trialPackages = scoped.enterpriseWorkbenchPackages; return () => { if (trialPackages === scoped.enterpriseWorkbenchPackages) trialPackages = undefined } })
  }
  // F009 F1: the tracker saw the publish go online; swap the development version for the enterprise version (AC-07).
  connection.fetch.register({ path: '/api/enterprise.workbenches/dev-replace', methods: ['POST'], requestBody: 'buffered', async fetch(request) {
    const headers = { 'cache-control': 'no-store' }
    try {
      const text = await request.text()
      if (text.length > 4096) return Response.json({ error: 'Request is too large.' }, { status: 413, headers })
      const body = JSON.parse(text)
      if (!body || typeof body.path !== 'string' || typeof body.packageName !== 'string') return Response.json({ error: 'A project path and package name are required.' }, { status: 400, headers })
      if (!account.connected || !account.connectionKey) return Response.json({ error: 'Sign in first.' }, { status: 401, headers })
      const call = value => brokerJson('/v1/cloud-publish', { ...value, connectionKey: account.connectionKey })
      const result = await replaceDevelopmentWithEnterprise({ manager: trialManager, packages: trialPackages, market: () => workbenches, packageName: body.packageName, call, path: body.path, install: (manager, packages, id) => installEnterpriseWorkbench(manager, packages, id) })
      return Response.json(result ?? { state: 'not_development' }, { headers })
    } catch (error) {
      return Response.json({ error: error.message }, { status: 500, headers })
    }
  } })
  connection.fetch.register({ path: '/api/enterprise.workbenches/dev-install', methods: ['POST'], requestBody: 'buffered', async fetch(request) {
    const headers = { 'cache-control': 'no-store' }
    try {
      const text = await request.text()
      if (text.length > 4096) return Response.json({ error: 'Request is too large.' }, { status: 413, headers })
      const body = JSON.parse(text)
      if (!body || typeof body.ticket !== 'string' || !body.ticket) return Response.json({ error: 'A trial ticket is required.' }, { status: 400, headers })
      if (!account.connected || !account.connectionKey) return Response.json({ error: 'Sign in first.' }, { status: 401, headers })
      const call = value => brokerJson('/v1/cloud-publish', { ...value, connectionKey: account.connectionKey })
      const payload = await call({ action: 'claimTry', ticket: body.ticket })
      const result = await installDevelopmentPackage(trialManager, payload, call, payload.projectPath)
      return Response.json(result, { status: result.state === 'installed' ? 200 : 409, headers })
    } catch (error) {
      return Response.json({ error: error.message }, { status: [400, 401, 404, 409].includes(error.status) ? error.status : 500, headers })
    }
  } })
  applyEnterpriseWorkbenchInstall(ctx)
  if (typeof ctx.provide === 'function') {
    ctx.provide('enterpriseWorkbenchPackages', {
      record: install => workbenchAccess.record(install),
      async open(id) {
        const opened = await workbenches.packageForInstall(id)
        return {
          path: opened.path,
          packageName: opened.packageName,
          version: opened.version,
          release: () => releaseWorkbenchArtifact(opened.ticket, opened.connectionKey)
        }
      }
    })
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['enterpriseCapabilityPolicy'], (scoped) => {
      capabilityPolicy = scoped.enterpriseCapabilityPolicy
      const disposeResolver = capabilityPolicy.registerResolver(async () => {
        const connectionKey = account.connectionKey
        if (!account.connected || !connectionKey) return { connected: false, connectionKey, authoritative: true }
        try {
          const envelope = await marketRequest('/api/v1/dsh/market/capabilities')
          if (account.connectionKey !== connectionKey) return { stale: true, connectionKey }
          const parsed = envelope?.status_code === 200
            ? parseThirdPartyPolicy(envelope.data)
            : parseThirdPartyPolicy(undefined)
          return { connected: true, connectionKey, authoritative: true, ...parsed }
        } catch {
          if (account.connectionKey !== connectionKey) return { stale: true, connectionKey }
          return { connected: true, connectionKey, authoritative: true, ...parseThirdPartyPolicy(undefined) }
        }
      })
      if (account.connected) void capabilityPolicy.refresh(account.connectionKey).catch(() => undefined)
      return () => {
        disposeResolver()
        capabilityPolicy = undefined
      }
    })
  }
  registerJsonRoute(connection, LOCAL_PATHS.state, ['GET'], async () => readBrokerState())
  registerJsonRoute(connection, LOCAL_PATHS.auditPolicy, ['GET'], request =>
    broker ? brokerJson('/v1/audit/policy', undefined, request.signal) : { connected: false })
  registerJsonRoute(connection, LOCAL_PATHS.refreshProfile, ['POST'], async request => {
    const body = await readJson(request)
    if (!body || !['account', 'foreground', 'image'].includes(body.reason) || Object.keys(body).some(key => key !== 'reason')) {
      throw Object.assign(new Error('Invalid profile refresh reason.'), { status: 400 })
    }
    if (broker) await brokerJson('/v1/profile/refresh', { reason: body.reason })
    else if (account.connected) {
      const before = account
      const profile = await enterpriseClient.requestJson('/api/v1/dsh/profile')
      const user = parseDisplayProfile(profile, before.base, before.user.id, before.tenant.id)
      if (!account.connected || account.connectionKey !== before.connectionKey) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      account = { ...account, user, revision: (account.revision || 0) + 1 }
    }
    return readBrokerState()
  })
  registerJsonRoute(connection, LOCAL_PATHS.inspectBase, ['POST'], async (request) => {
    const body = await readJson(request)
    return inspectedBase(normalizeEnterpriseServerUrl(String(body?.base ?? ''), inspectUrlOptions()))
  })

  const completeSessionLoginWithTicket = async (ticket) => {
    if (!ticket) throw Object.assign(new Error('A one-time login code is required.'), { status: 400 })
    expirePendingLogin()
    const pending = sessionPending
    if (!pending?.authId || pending.committing) {
      throw Object.assign(new Error('No enterprise login is waiting for a code.'), { status: 409 })
    }
    const tokenRes = await fetch(`${pending.base}${API_PATHS.token}`, {
      signal: AbortSignal.timeout(30_000),
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'identity_ticket',
        identity_ticket: ticket,
        auth_id: pending.authId,
        code_verifier: pending.codeVerifier
      })
    })
    if (!tokenRes.ok) {
      const payload = await tokenRes.json().catch(() => ({}))
      const errorMsg = payload.error || payload.status_message || `Login verification failed (${tokenRes.status}).`
      console.warn('[enterprise] token exchange failed', { status: tokenRes.status, payload })
      throw Object.assign(new Error(errorMsg), { status: tokenRes.status })
    }
    const tokens = parseToken(await tokenRes.json(), pending.base)
    assertLoginPending(pending)
    if (pending.committing) throw sessionChanged()
    pending.committing = true
    try {
      return await finishSessionLogin(pending, tokens)
    } finally {
      pending.committing = false
    }
  }
  // Every step of a login works on the attempt it started with; a newer sign-in replaces
  // sessionPending and the older attempt must not commit its tokens under the newer base.
  const assertLoginPending = (pending) => {
    // Token exchange and catalog reads can finish after the callback deadline, even without a poll.
    if (sessionPending === pending) expirePendingLogin()
    if (disposed || sessionPending !== pending || pending.generation !== loginGeneration) {
      throw Object.assign(new Error('This enterprise login was replaced by a newer one.'), { status: 409 })
    }
  }
  const finishSessionLogin = async (pending, tokens) => {
    const { models, catalogLoaded, usage, usagePromise, defaultModelState, defaultModelSupported } = await fetchSessionData(pending.base, tokens.access_token)
    assertLoginPending(pending)
    webAuth?.invalidate()
    await market?.stop()
    assertLoginPending(pending)
    await workbenches?.stop()
    assertLoginPending(pending)
    capabilityPolicy?.reset()
    fallbackPolicy = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false, connectionKey: '' }
    workResources?.clear(); workSkills?.clear(); workCapabilities?.clear()

    // No await between the ownership check, credential write and publication of the new account.
    sessionAuth = { base: pending.base, tokens, user: tokens.user, tenant: tokens.tenant }
    saveSessionToDisk(sessionAuth)
    cancelPendingLogin()
    const state = {
      connected: true,
      secureStorageAvailable: true,
      storageMode: 'session',
      phase: catalogLoaded ? 'connected' : 'degraded',
      connectionKey: randomUUID(),
      revision: (account.revision || 0) + 1,
      base: sessionAuth.base,
      user: tokens.user,
      tenant: tokens.tenant,
      models,
      modelsAvailable: models.length > 0,
      usage,
      ...(defaultModelState ? { defaultModel: defaultModelState } : {}),
      ...(defaultModelSupported ? { defaultModelSupported: true } : {}),
      desktopVersion: process.env.DSH_DESKTOP_VERSION || '1.0.1',
      ...(pending.previousAccount.navigation ? { navigation: pending.previousAccount.navigation } : {})
    }
    publishSessionState(state, usagePromise)
    if (capabilityPolicy) await capabilityPolicy.refresh(state.connectionKey).catch(() => undefined)
    else await refreshFallbackPolicy(state.connectionKey)
    if (disposed || pending.generation !== loginGeneration) throw sessionChanged()
    return { ...account, ...thirdPartyFlags() }
  }

  const startSessionLogin = async (base) => {
    const previousAccount = sessionPending?.previousAccount ?? account
    const pending = { base, previousAccount, generation: advanceLoginGeneration() }
    sessionPending = pending
    cancelDefaultModelRequests()
    // The settings page, live agents, adapter and authenticated transports must agree immediately.
    // A superseding attempt still restores the last committed account if its setup fails.
    account = {
      ...disabledState(), phase: 'authorizing', base, revision: (account.revision || 0) + 1,
      connectionKey: previousAccount.connectionKey
    }
    webAuth?.invalidate()
    ingestEnterpriseState(account)
    try {
      return await prepareSessionLogin(pending)
    } catch (error) {
      // Failed setup leaves the committed account intact. Old pages still have a stale epoch.
      if (sessionPending === pending) restorePendingAccount(pending)
      else pending.callbackServer?.close?.()
      throw error
    }
  }

  const prepareSessionLogin = async (pending) => {
    const { base, generation } = pending
    const configRes = await fetch(`${base}${API_PATHS.config}`, {
      signal: AbortSignal.timeout(30_000),
      headers: { accept: 'application/json' }
    })
    if (!configRes.ok) {
      throw Object.assign(new Error(`Failed to connect to enterprise platform (${configRes.status}).`), { status: configRes.status })
    }
    const config = parseConfig(await configRes.json())
    if (!config.enabled) throw Object.assign(new Error('Enterprise login is disabled on this platform.'), { status: 503 })
    assertLoginPending(pending)
    rememberCapability(generation, base, ++capabilityRequests, config)

    const pkce = createPkceTransaction()
    try {
      pending.callbackServer = await startEphemeralLoginCallbackServer(async ({ authId, state, identityTicket, error }) => {
        if (sessionPending !== pending || pending.committing || !authId || !state || pending.authId !== authId || pending.state !== state) return
        if (error) {
          restorePendingAccount(pending)
          return
        }
        if (!identityTicket) return
        try {
          await completeSessionLoginWithTicket(identityTicket)
        } catch (err) {
          console.warn('[enterprise] automatic callback ticket exchange failed', err)
        }
      })
    } catch (err) {
      console.warn('[enterprise] failed to start ephemeral callback server', err)
    }

    assertLoginPending(pending)
    const redirectUri = pending.callbackServer?.redirectUri || 'http://127.0.0.1:49152/dsh/callback'
    const authRes = await fetch(`${base}${API_PATHS.authorizations}`, {
      signal: AbortSignal.timeout(30_000),
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: redirectUri,
        code_challenge: pkce.codeChallenge,
        code_challenge_method: 'S256',
        state: pkce.state,
        device_name: enterpriseProductName()
      })
    })
    if (!authRes.ok) {
      const errorText = await authRes.text().catch(() => '')
      console.warn('[enterprise] authorization request failed', {
        status: authRes.status,
        url: `${base}${API_PATHS.authorizations}`,
        body: errorText
      })
      throw Object.assign(new Error(`Enterprise authorization failed (${authRes.status}).`), { status: authRes.status })
    }
    const authData = parseAuthorization(await authRes.json(), base)
    assertLoginPending(pending)
    pending.codeVerifier = pkce.codeVerifier
    pending.state = pkce.state
    pending.authId = authData.auth_id
    pending.expiresAt = Date.now() + authData.expires_in * 1000
    pending.expiryTimer = setTimeout(() => restorePendingAccount(pending), authData.expires_in * 1000)
    pending.expiryTimer.unref?.()
    account = { ...account, revision: account.revision + 1, loginExpiresAt: pending.expiresAt }
    return {
      authorizationUrl: authData.authorize_url,
      expiresIn: authData.expires_in,
      base
    }
  }

  registerJsonRoute(connection, LOCAL_PATHS.start, ['POST'], async (request) => {
    const body = await readJson(request)
    const base = normalizeEnterpriseServerUrl(String(body?.base ?? ''), inspectUrlOptions())
    if (broker) {
      return brokerJson('/v1/login/start', {
        base,
        ...(body?.confirmInsecurePrivateHttp === true ? { confirmInsecurePrivateHttp: true } : {})
      })
    }
    return startSessionLogin(base)
  })
  registerJsonRoute(connection, LOCAL_PATHS.manual, ['POST'], async (request) => {
    const body = await readJson(request)
    const ticket = String(body?.identityTicket ?? '').trim()
    if (broker) {
      const state = await brokerJson('/v1/login/manual', { identityTicket: ticket })
      if (account.connectionKey !== state.connectionKey) {
        webAuth?.invalidate()
        await market?.stop()
        await workbenches?.stop()
        capabilityPolicy?.reset()
        fallbackPolicy = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false, connectionKey: '' }
      }
      if ((!state.connected && account.connected) || account.connectionKey !== state.connectionKey) { workResources?.clear(); workSkills?.clear(); workCapabilities?.clear() }
      account = state
      ingestEnterpriseState(state)
      if (state.connected) {
        if (capabilityPolicy) await capabilityPolicy.refresh(state.connectionKey).catch(() => undefined)
        else await refreshFallbackPolicy(state.connectionKey)
      }
      return { ...state, ...thirdPartyFlags() }
    }
    return completeSessionLoginWithTicket(ticket)
  })
  registerJsonRoute(connection, LOCAL_PATHS.inspectDeepLink, ['POST'], async (request) => {
    const body = await readJson(request)
    const parsed = parseEnterpriseLoginDeepLink(String(body?.url ?? ''), inspectUrlOptions())
    return inspectedBase(parsed.serverUrl)
  })
  registerJsonRoute(connection, LOCAL_PATHS.confirmDeepLink, ['POST'], async (request) => {
    const body = await readJson(request)
    const base = normalizeEnterpriseServerUrl(String(body?.base ?? ''), inspectUrlOptions())
    if (broker) {
      return brokerJson('/v1/login/start', {
        base,
        ...(body?.confirmInsecurePrivateHttp === true ? { confirmInsecurePrivateHttp: true } : {})
      })
    }
    return startSessionLogin(base)
  })
  registerJsonRoute(connection, LOCAL_PATHS.refreshModels, ['POST'], async (request) => {
    await readJson(request)
    if (broker) {
      const state = await brokerJson('/v1/models/refresh', {})
      ingestEnterpriseState(state)
      return withDefaultModelView(state)
    }
    return withDefaultModelView(await refreshSessionState())
  })
  registerJsonRoute(connection, LOCAL_PATHS.refresh, ['POST'], async (request) => {
    await readJson(request)
    if (broker) {
      const state = await brokerJson('/v1/refresh', {})
      ingestEnterpriseState(state)
      return withDefaultModelView(state)
    }
    return withDefaultModelView(await refreshSessionState())
  })
  // Local acknowledgement only. The host verifies the existing selection and its owner;
  // this cannot set a model, edit the profile or write to the platform.
  registerJsonRoute(connection, LOCAL_PATHS.reselectModel, ['POST'], async request => {
    const choice = await readJson(request)
    return { retained: defaultModel.reselected(choice) }
  })
  registerJsonRoute(connection, LOCAL_PATHS.defaultModel, ['POST'], async (request) => {
    const command = parseDefaultModelCommand(await readJson(request))
    if (!command) throw Object.assign(new Error('Invalid default model request.'), { status: 400 })
    let state
    if (broker) {
      try {
        state = await brokerJson('/v1/default-model', command)
      } catch (error) {
        // Keep the platform's business code (for example 26177) for the settings page.
        throw Object.assign(error, typeof error?.errorCode === 'string' ? { code: error.errorCode } : {})
      }
    } else {
      // Bound to the login generation the settings page rendered: refused during any account
      // handover, sent with that login's credentials through the shared client, and applied only if
      // the same login is still current after the reply has been read.
      const generation = command.epoch
      const owner = webOwner()
      const writable = () => !disposed && generation === loginGeneration && !sessionPending && owner !== '' && webOwner() === owner &&
        account.defaultModelSupported === true && account.defaultModel !== undefined
      if (!writable() || account.connectionKey !== command.connectionKey ||
          sessionAuth.base !== account.base || sessionAuth.user?.id !== account.user?.id || sessionAuth.tenant?.id !== account.tenant?.id) {
        throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      }
      const assertOwner = () => {
        if (!writable()) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      }
      const run = async () => {
        assertOwner()
        const controller = new AbortController()
        defaultModelRequests.add(controller)
        // One deadline for the whole save, including the client's cookie exchange.
        const timer = setTimeout(() => controller.abort(), 65_000)
        const aborted = new Promise((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(Object.assign(new Error('Enterprise account changed.'), { status: 409 })), { once: true }))
        aborted.catch(() => undefined)
        defaultModelGeneration += 1
        let reply
        try {
          const payload = await Promise.race([enterpriseClient.requestJson(DEFAULT_MODEL_PATH, {
            method: 'PUT', body: command.request, signal: controller.signal, retryEnvelope401: true
          }), aborted])
          assertOwner()
          reply = parseDefaultModelResponse(payload)
          if (reply.failure?.code === DEFAULT_MODEL_CONFLICT) {
            // Changed elsewhere: read the setting again now, so the page cannot be handed a
            // catalog read that was already in flight with the older setting.
            const seq = ++defaultModelReadSeq
            const current = await Promise.race([
              enterpriseClient.requestJson(DEFAULT_MODEL_PATH, { signal: controller.signal, retryUnauthorized: false }).then(parseDefaultModelResponse, () => ({})),
              aborted
            ])
            assertOwner()
            if (current.state && acceptsDefaultModel(current.state, account.defaultModel, { inOrder: seq > defaultModelAppliedSeq })) {
              defaultModelAppliedSeq = seq
              account = { ...account, defaultModel: current.state, revision: (account.revision || 0) + 1 }
              ingestEnterpriseState(account)
            }
          }
        } catch (error) {
          if (controller.signal.aborted) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
          throw error
        } finally {
          clearTimeout(timer)
          defaultModelRequests.delete(controller)
        }
        if (reply.failure) throw Object.assign(new Error('Default model could not be saved.'), reply.failure)
        assertOwner()
        // Only a newer setting replaces what is shown: a read that already saw this version is at
        // least as new, company default included.
        if (!acceptsDefaultModel(reply.state, account.defaultModel, { save: true })) return account
        defaultModelGeneration += 1
        account = { ...account, defaultModel: reply.state, revision: (account.revision || 0) + 1 }
        return account
      }
      // Saves of one login run one after another (the last one chosen is the last one applied).
      if (defaultModelSaves.generation !== generation) defaultModelSaves = { generation, tail: Promise.resolve() }
      const saving = defaultModelSaves.tail.then(run, run)
      defaultModelSaves.tail = saving.catch(() => undefined)
      state = await saving
    }
    ingestEnterpriseState(state)
    return withDefaultModelView(state)
  })
  registerJsonRoute(connection, LOCAL_PATHS.logout, ['POST'], async (request) => {
    await readJson(request)
    let state
    if (broker) {
      // A failed sign-out leaves the account (and its "last" model) as it was.
      state = await brokerJson('/v1/logout', {})
      // A new login may already have reached the host through a poll, a refresh or another
      // window. Reject an older logout before clearing that login's preference or resources.
      if (disposed || state.revision < ingestedRevision || state.revision < account.revision) throw sessionChanged()
    } else {
      webAuth?.invalidate()
      sessionAuth = null
      saveSessionToDisk(null)
      advanceLoginGeneration()
      cancelDefaultModelRequests()
      // Keep revisions increasing across logins so late snapshots of this login lose.
      state = { ...disabledState(), revision: (account.revision || 0) + 1 }
    }
    // Spec 4.3: the next account must not start from this account's enterprise model.
    defaultModel.forgetAccountSelection()
    const clearResources = (!state.connected && account.connected) || account.connectionKey !== state.connectionKey
    // Publish the committed sign-out before cleanup can yield to a new login on either host.
    account = state
    ingestEnterpriseState(state)
    const assertSignedOut = () => {
      if (disposed || (broker ? state.revision < ingestedRevision || account.connected : account !== state)) throw sessionChanged()
    }
    await market?.stop()
    assertSignedOut()
    await workbenches?.stop()
    assertSignedOut()
    capabilityPolicy?.reset()
    fallbackPolicy = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false, connectionKey: '' }
    if (clearResources) { workResources?.clear(); workSkills?.clear(); workCapabilities?.clear() }
    return { ...state, allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false }
  })
  registerJsonRoute(connection, LOCAL_PATHS.chatHistory, ['GET'], async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1)
    if (!broker) {
      const result = await enterpriseClient.requestJson(`/api/v1/chat/list?page=${page}&limit=40`)
      const rawItems = Array.isArray(result?.data) ? result.data : []
      const items = rawItems.map(row => ({
        id: String(row.chat_id || ''),
        title: String(row.name || row.flow_name || '').slice(0, 500),
        updatedAt: String(row.update_time || row.create_time || '').slice(0, 50)
      })).filter(item => Boolean(item.id))
      return {
        epoch: account.revision || 1,
        items,
        hasMore: rawItems.length === 40
      }
    }
    return { epoch: account.revision || 1, items: [], hasMore: false }
  })
  registerJsonRoute(connection, LOCAL_PATHS.chatDelete, ['POST'], async (request) => {
    const body = await readJson(request)
    const id = String(body?.id || '').trim()
    if (!id) throw Object.assign(new Error('Chat id required.'), { status: 400 })
    if (!broker) {
      await enterpriseClient.requestJson(`/api/v1/chat/${encodeURIComponent(id)}`, {
        method: 'DELETE'
      })
      return { epoch: body?.epoch ?? (account.revision || 1) }
    }
    return { epoch: body?.epoch ?? (account.revision || 1) }
  })
  // This observes accepted Host input and all model providers, independently of LLM selection.
  const usageSend = broker
    ? (body, signal) => requestBrokerJson(broker, '/v1/usage/events', body, signal)
    : createUsageHttpSender({ getState: () => account, getSessionAuth: ensureValidSessionAuth,
      refreshAfter401: refreshWebSession })
  usageTelemetry = createUsageTelemetry({ ctx, send: usageSend,
    runtime: process.env.DSH_WEB_RUNTIME === '1' ? 'web' : 'desktop',
    note: (reason, details) => console.warn('[enterprise-usage]', JSON.stringify({ reason, ...details })) })
  let usageStopped = false
  let usagePollTimer
  let usagePollController
  let usageCapabilityConnection = ''
  let usagePolling = false
  const pollUsage = async () => {
    if (usagePolling || usageStopped) return
    usagePolling = true
    const controller = new AbortController()
    usagePollController = controller
    const timeout = setTimeout(() => controller.abort(), 5000)
    const connectionKey = account.connectionKey
    try {
      if (broker) {
        const state = await brokerJson('/v1/state', undefined, controller.signal)
        if (!usageStopped) usageTelemetry.ingest(state)
      } else if (account.connected && sessionAuth && usageCapabilityConnection !== connectionKey) {
        const auth = await ensureValidSessionAuth()
        if (!auth?.base) return
        // Shared with the default-model capability check: one config read per platform and login.
        const config = await readPlatformConfig(auth.base)
        if (!usageStopped && account.connectionKey === connectionKey && sessionAuth?.base === auth.base) {
          const supported = config.enabled && config.usage_telemetry?.version === 1
          account = { ...account, usage_telemetry: supported ? { version: 1 } : undefined,
            usageTelemetryEpoch: supported ? 1 : undefined }
          usageCapabilityConnection = connectionKey
          usageTelemetry.ingest(account)
        }
      } else if (!usageStopped) {
        if (!account.connected) usageCapabilityConnection = ''
        usageTelemetry.ingest(account)
      }
    } catch {
      // Capability discovery is optional and cannot reject a prompt or replay a model call.
      if (!broker && !usageStopped && account.connectionKey === connectionKey) {
        account = { ...account, usage_telemetry: undefined, usageTelemetryEpoch: undefined }
        usageTelemetry.ingest(account)
      }
    } finally {
      usagePolling = false
      clearTimeout(timeout)
      if (usagePollController === controller) usagePollController = undefined
      if (!usageStopped) {
        usagePollTimer = setTimeout(() => { void pollUsage() }, 30_000)
        usagePollTimer.unref?.()
      }
    }
  }
  refreshUsageConnection = (state) => {
    if (!broker && state.connected && usageCapabilityConnection !== state.connectionKey && !usagePolling) {
      clearTimeout(usagePollTimer)
      void pollUsage()
    }
  }
  ctx.effect(() => () => {
    usageStopped = true
    clearTimeout(usagePollTimer)
    usagePollController?.abort()
    usageTelemetry.dispose()
  }, 'dsh-desktop-enterprise: usage telemetry')
  void pollUsage()
  const llm = ctx.llm
  let initialCatalog
  if (llm) {
    const handle = startEnterpriseLlm(ctx, llm, broker, ensureValidSessionAuth, ingestDefaultModelState, defaultModel)
    initialCatalog = handle.ready
    ingestLlmState = handle.ingest
    if (typeof ctx.effect === 'function' && broker) {
      ctx.effect(() => handle.dispose, 'dsh-desktop-enterprise: poll broker state')
    }
  }
  if (!broker && sessionAuth) {
    ingestEnterpriseState(account)
    void refreshSessionState().catch((err) => {
      console.warn('[enterprise] failed to refresh restored session', err)
    })
  }
  if (typeof ctx.inject === 'function') {
    // "Last used" is read only; the default is recorded on each new conversation (spec 4.3).
    ctx.inject(['agentDefaultModel'], (modelCtx) => {
      modelCtx.effect(() => defaultModel.useLastModel(modelCtx.agentDefaultModel), 'dsh-desktop-enterprise: last used model')
    })
    if (typeof ctx.on === 'function') {
      // Returned to the Harness, which awaits creation listeners before taking input (bounded).
      ctx.effect(() => ctx.on('agent/created', payload => initialCatalog
        ? initialCatalog.then(() => defaultModel.observeSession(payload))
        : defaultModel.observeSession(payload)), 'dsh-desktop-enterprise: default model for new sessions')
      ctx.effect(() => () => { defaultModel.dispose(); cancelDefaultModelRequests() }, 'dsh-desktop-enterprise: default model unload')
      ctx.effect(() => ctx.on('agent/disposed', payload => { defaultModel.forgetSession(payload) }), 'dsh-desktop-enterprise: default model session release')
      ctx.effect(() => ctx.on('session/event', (session, event) => { defaultModel.observeEvent(session, event) }), 'dsh-desktop-enterprise: default model session events')
      // session/selectModel emits model/selection before saving. Read the live value after the edit.
      ctx.effect(() => ctx.on('settings/document-updated', namespace => {
        if (namespace === 'agent-default-model') defaultModel.lastModelChanged()
      }), 'dsh-desktop-enterprise: last used model changes')
      // A local model can become routable or disappear without an adapter registration change.
      for (const name of ['llm/adapters-updated', 'llm/models-updated', 'credentials/reference-updated', 'credentials/record-updated']) {
        ctx.effect(() => ctx.on(name, () => { defaultModel.catalogChanged() }), `dsh-desktop-enterprise: default model ${name}`)
      }
      ctx.inject(['agents'], (agentsCtx) => {
        agentsCtx.effect(() => defaultModel.useAgents(agentsCtx.agents), 'dsh-desktop-enterprise: default model turn boundaries')
        try { void defaultModel.adoptSessions(agentsCtx.agents?.list?.()) } catch (error) { console.warn('[enterprise-default-model] live sessions unavailable', errorMessage(error)) }
      })
    }
    ctx.inject(['webServer'], (webCtx) => {
      const proxyHandler = createEnterpriseProxyHandler({
        enterpriseClient
      })
      for (const prefix of PROXY_ROUTE_PREFIXES) {
        webCtx.effect(() => webCtx.webServer.register({
          kind: 'prefix',
          path: prefix,
          handler: proxyHandler
        }), `enterprise-proxy: ${prefix}`)
      }
    })
  }
}

function contentSafetyLocale(request) {
  const authority = request.headers.host
  const cookie = request.headers.cookie
  if (typeof authority !== 'string' || typeof cookie !== 'string') return undefined
  const name = 'dshEnterpriseSafetyLocale_' + encodeURIComponent(authority.toLowerCase())
  const values = cookie.split(';').map(part => part.trim()).filter(part => part.startsWith(name + '='))
  if (values.length !== 1) return undefined
  const value = values[0].slice(name.length + 1)
  if (value.length > 2048) return undefined
  try {
    const payload = JSON.parse(decodeURIComponent(value))
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)
      || Object.keys(payload).length !== 2 || !Object.hasOwn(payload, 'messages')
      || typeof payload.owner !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.owner)) return undefined
    const messages = payload.messages
    const codes = Object.keys(CONTENT_SAFETY_ERROR_COPY)
    if (!messages || typeof messages !== 'object' || Array.isArray(messages)
      || Object.keys(messages).length !== codes.length
      || !codes.every(code => typeof messages[code] === 'string'
        && Object.values(CONTENT_SAFETY_ERROR_COPY[code]).includes(messages[code]))) return undefined
    return Object.freeze(messages)
  } catch {
    // Locale is an optional display hint, never an authentication or model input.
    return undefined
  }
}

function startEnterpriseLlm(ctx, llm, broker, getSessionAuth, observePolledState = () => {}, policy) {
  const safetyLocale = new AsyncLocalStorage()
  const disposeSafetyLocale = typeof ctx.on === 'function'
    ? ctx.on('connection/request', (request, _response, next) =>
      safetyLocale.run(contentSafetyLocale(request), next))
    : () => {}
  const safetyLocaleScope = createContentSafetyLocaleScope(ctx, () => safetyLocale.getStore())
  let latest = disabledState()
  let models = []
  let modelsAvailable = false
  let revision = -1
  let registration
  const instanceId = randomUUID()
  let registrationId
  let lastTransition = ''
  let routeAvailable = false
  const emitDiagnostic = entry => {
    try { console.info('[enterprise-llm]', JSON.stringify(entry)) }
    catch { /* Diagnostic output must never change adapter routing. */ }
  }
  const diagnosticId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : undefined
  const diagnosticState = state => ({
    phase: ['disabled', 'idle', 'authorizing', 'refreshing', 'connected', 'degraded', 'reauthRequired', 'error'].includes(state?.phase) ? state.phase : undefined,
    modelsAvailable: state?.modelsAvailable === true,
    modelCount: Array.isArray(state?.models) ? state.models.length : 0,
    revision: Number.isSafeInteger(state?.revision) ? state.revision : undefined,
    requestId: diagnosticId(state?.requestId),
    errorCode: diagnosticId(state?.errorCode)
  })
  const note = (event, state, error) => emitDiagnostic({
    event, instanceId, registrationId, ...diagnosticState(state),
    ...(error ? { requestId: diagnosticId(error.requestId) ?? diagnosticId(state?.requestId), errorCode: diagnosticId(error.code) ?? diagnosticId(error.errorCode) ?? diagnosticId(state?.errorCode) } : {})
  })
  let timer
  let stopped = false
  const titles = createAuditTitleSync({
    ctx,
    async send(body, signal) {
      if (!broker) return { ok: true }
      const response = await fetch(new URL('/v1/audit/conversations/title', broker.origin), {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw Object.assign(new Error('Audit title synchronization failed.'), { status: response.status })
      }
      return response.json()
    },
    note: (reason, details) => console.warn('[enterprise-audit-title]', JSON.stringify({ reason, ...details }))
  })
  const feedback = createAuditFeedbackSync({
    ctx,
    async send(body, signal) {
      if (!broker) throw new Error('Enterprise broker unavailable.')
      const response = await fetch(new URL('/v1/audit/message-feedback', broker.origin), {
        method: 'POST', redirect: 'error', signal,
        headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw Object.assign(new Error('Audit feedback synchronization failed.'), { status: response.status })
      }
      return response.json()
    },
    note: (reason, details) => console.warn('[enterprise-audit-feedback]', JSON.stringify({ reason, ...details })),
    reread: async () => { if (broker && !stopped) ingestPoll(await requestBrokerJson(broker, '/v1/state')) }
  })
  const adapter = new EnterpriseLlmAdapter({
    providerName: () => latest.tenant?.name || latest.user?.display_name || 'BiSheng Enterprise',
    models: () => modelsAvailable ? models : [],
    auditFields: () => latest.connected ? latest.audit_context?.fields ?? [] : [],
    resolveAuditSession: (id) => {
      titles.track(id)
      feedback.track(id)
      try {
        const header = ctx.get?.('sessions')?.get(id)?.header
        if (!header || header.id !== id) return undefined
        if (header.origin === 'subagent') return { session_origin: 'subagent', parent_conversation_id: header.parentSession }
        return header.origin === undefined ? { session_origin: 'main' } : undefined
      } catch {
        // Sessions are optional; unavailable provenance never blocks model generation.
        return undefined
      }
    },
    request: async (body, signal, headers, connectionKey) => {
      if (broker) return brokerChat(broker, body, signal, pickAttributionHeaders(headers), { connectionKey })
      const session = await getSessionAuth?.()
      if (!session?.tokens?.access_token) unavailable()
      const forwarded = pickAttributionHeaders(headers)
      const traceId = forwarded['x-trace-id'] ?? randomUUID()
      return fetch(`${session.base}${API_PATHS.chat}`, {
        method: 'POST',
        signal,
        headers: {
          authorization: `Bearer ${session.tokens.access_token}`,
          'x-trace-id': traceId,
          'x-request-id': traceId,
          'content-type': 'application/json',
          ...forwarded
        },
        body: JSON.stringify(body)
      })
    },
    requestResponses: async (body, signal, headers, connectionKey) => {
      if (broker) return brokerChat(broker, body, signal, pickAttributionHeaders(headers), { connectionKey, responses: true })
      const session = await getSessionAuth?.()
      if (!session?.tokens?.access_token) unavailable()
      const forwarded = pickAttributionHeaders(headers)
      const traceId = forwarded['x-trace-id'] ?? randomUUID()
      return fetch(`${session.base}${API_PATHS.responses}`, {
        method: 'POST',
        signal,
        headers: {
          authorization: `Bearer ${session.tokens.access_token}`,
          'x-trace-id': traceId,
          'x-request-id': traceId,
          'content-type': 'application/json',
          ...forwarded
        },
        body: JSON.stringify({ ...body, connectionKey })
      })
    },
    connectionKey: id => {
      if (broker && policy && !policy.canUseSession(id)) throw new Error('Enterprise session changed.')
      return latest.connectionKey
    },
    contentSafetyFormatterFor: options => safetyLocaleScope.formatterFor(options),
    onReplayDegrade: (reason) => ctx.logger?.info?.(`Enterprise Responses replay degraded: ${reason}`),
    readImage: (ref, signal) => ctx.get?.('attachments')?.readImageRequest?.(ref, enterpriseImageRequestTarget(ref), signal)
  })

  // dsh-schedule 0.3.0-rc.4 disarms a rejected delivery until another drive.
  // Signal its coalescing timer only. Manual run() would duplicate a due turn.
  const blocked = new Set()
  let observedRuntime
  function scheduleRuntime(changed = false) {
    const runtime = ctx.get?.('schedule')?.runtime
    if (runtime && latest.connected && policy && typeof runtime.tasks === 'function' &&
        (changed || runtime !== observedRuntime)) {
      policy.trackSchedules(runtime.tasks(), changed && runtime === observedRuntime)
      observedRuntime = runtime
    }
    return runtime
  }
  const removeTaskObserver = broker && ctx.on?.('schedule/changed', () => { scheduleRuntime(true) })
  function resumeDue() {
    if (!broker || stopped) return
    const runtime = scheduleRuntime()
    if (!blocked.size || !routeAvailable || !latest.connected) return
    const due = [...blocked].filter(id => !policy || policy.admitSchedule(id))
    if (!due.length) return
    if (typeof runtime?.requestDrive !== 'function') {
      note('schedule_drive_unavailable', latest)
      return
    }
    runtime.requestDrive()
    for (const id of due) blocked.delete(id)
  }

  const ingest = (state) => {
    // Revisions keep increasing across logins: an older snapshot must not replace the catalog.
    if (Number.isSafeInteger(state?.revision) && state.revision < revision) return
    latest = state
    titles.ingest(state)
    feedback.ingest(state)
    if (state.revision === revision) return
    const nextRevision = Number.isSafeInteger(state.revision) ? state.revision : revision
    models = Array.isArray(state.models) ? state.models : []
    modelsAvailable = state.modelsAvailable === true && models.length > 0
    let action = modelsAvailable ? (routeAvailable ? 'refresh' : 'restore') : 'remove'
    if (modelsAvailable) {
      if (!registration) {
        registration = llm.registerAdapter([BISHENG_PROVIDER_ROUTE], adapter)
        registrationId = randomUUID()
        action = 'register'
      } else registration.replace([BISHENG_PROVIDER_ROUTE])
    } else if (registration) {
      registration.replace([])
    }
    revision = nextRevision
    routeAvailable = modelsAvailable
    const transition = JSON.stringify([diagnosticState(state).phase, modelsAvailable, models.length])
    if (transition !== lastTransition) {
      lastTransition = transition
      emitDiagnostic({
        event: 'enterprise_adapter_transition', action, instanceId, registrationId,
        provider: BISHENG_PROVIDER_ROUTE, reason: modelsAvailable ? 'models_available' : 'models_unavailable',
        ...diagnosticState(state), modelsAvailable, routeAvailable
      })
    }
  }

  const ingestPoll = state => {
    if (stopped) return
    observePolledState(state)
    ingest(state)
  }
  const connectedPollMs = 30_000
  const poll = async (accountPoll = false) => {
    if (stopped || !broker) return
    let state
    let stateRead = false
    try {
      // Only the regular signed-in catalog poll signals the desktop. Startup,
      // telemetry, submission-related rereads and fast auth retries do not.
      state = await requestBrokerJson(broker, '/v1/state', undefined, AbortSignal.timeout(5_000), { accountPoll })
      stateRead = true
    } catch (error) {
      // Keep the last published catalog until the next local snapshot.
      note('broker_state_failed', latest, error)
    }
    if (stateRead) {
      try {
        ingestPoll(state)
        resumeDue()
      }
      catch (error) { note('adapter_ingest_failed', state, error) }
    }
    if (stopped) return
    const delay = ['authorizing', 'refreshing'].includes(latest.phase)
      ? 1_000
      : latest.connected
        ? connectedPollMs
        : 60_000
    timer = setTimeout(() => { void poll(delay === connectedPollMs) }, delay)
    timer.unref?.()
  }
  // Also cover explicit model requests from background callers outside the session controller.
  const removeGuard = broker && typeof ctx.on === 'function' && ctx.on('llm/stream', (options, next) => {
    if (options.provider !== BISHENG_PROVIDER_ROUTE || !routeAvailable || !latest.connected ||
        (policy && !policy.canUseSession(options.sessionId))) {
      throw new Error('企业模型不可用，请检查登录状态和模型授权。')
    }
    return next()
  }, { prepend: true })
  const ready = broker ? poll() : undefined
  // Schedule records delivery when the inbox is persisted, before llm/stream.
  // Reject admission while offline so the next scheduler drive still sees a due task.
  const removeAdmission = broker && typeof ctx.on === 'function' && ctx.on('schedule/resolve-agent', async (id, next) => {
    await ready
    const check = async () => {
      const state = await requestBrokerJson(broker, '/v1/state', undefined, AbortSignal.timeout(5_000))
      if (stopped) throw new Error('Enterprise model service stopped.')
      ingestPoll(state)
      scheduleRuntime()
      if (!latest.connected || (policy && !policy.admitSchedule(id)) || !routeAvailable) {
        throw new Error('Enterprise model unavailable for scheduled delivery.')
      }
      return latest.connectionKey
    }
    const pending = error => {
      if (!stopped) blocked.add(id)
      throw error
    }
    const account = await check().catch(pending)
    const agent = await next()
    if (await check().catch(pending) !== account) pending(new Error('Enterprise session changed.'))
    blocked.delete(id)
    return agent
  }, { prepend: true })
  return {
    ready,
    ingest(state) {
      if (stopped) return
      try {
        ingest(state)
        resumeDue()
      } catch (error) {
        // Settings reads must not fail if adapter registration throws.
        note('adapter_ingest_failed', state, error)
      }
    },
    dispose() {
      stopped = true
      if (typeof removeGuard === 'function') removeGuard()
      if (typeof removeAdmission === 'function') removeAdmission()
      if (typeof removeTaskObserver === 'function') removeTaskObserver()
      blocked.clear()
      observedRuntime = undefined
      disposeSafetyLocale()
      safetyLocaleScope.dispose()
      safetyLocale.disable()
      titles.dispose()
      feedback.dispose()
      if (timer) clearTimeout(timer)
      registration?.()
      emitDiagnostic({
        event: 'enterprise_adapter_disposed', action: 'remove', instanceId, registrationId,
        provider: BISHENG_PROVIDER_ROUTE, ...diagnosticState(latest), routeAvailable: false, routeReleased: Boolean(registration)
      })
    }
  }
}
