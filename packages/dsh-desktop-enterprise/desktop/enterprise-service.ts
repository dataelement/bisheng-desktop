import { createHash } from 'node:crypto'
import { createEnterpriseAppTokenCache, resolveEnterpriseAppAccess } from 'dsh-desktop-enterprise/auth-apps-host'
import { EnterpriseAuthError as AppAuthError } from 'dsh-desktop-enterprise/auth'
import { EnterpriseProfileState, type ProfileRefreshReason } from './profile-state'
import type { MobileAccessAccount } from './shared/mobile-access-account'
import { parseWorkSkillRequest, readSkillBytes } from './work-skills'
import { parseWorkResourceRequest, readResourceJson } from './work-resources'
import { parseWorkMcpRequest, sendWorkMcp } from './work-mcp'
import { parseWebSession, type EnterpriseWebSession } from './web-session'
import { CloudWorkbenchService, type CloudAuthorize } from './cloud-workbench'
import { parseMarketRequest } from './enterprise-market'
import { parseEnterpriseResponsesPayload } from './enterprise-responses'
import { discardWorkbenchArtifact, rememberWorkbenchArtifact, releaseWorkbenchArtifact as releaseRetainedWorkbenchArtifact, verifyWorkbenchArtifactResponse, WORKBENCH_ARTIFACT_LIMIT } from './workbench-artifact'
import { randomUUID } from 'node:crypto'
import { EnterpriseAuthError, EnterpriseAuthTransport, type EnterpriseAuthState } from './enterprise-auth'
import { createEnterpriseFetch, enterpriseNetworkFailure, enterpriseResponseTrace, safeEnterpriseTraceId } from './platform-fetch'
import { resolveEnterpriseEndpoint } from './enterprise-request'
import type { ServerResponse } from 'node:http'
import type { AuditContextField } from 'dsh-desktop-enterprise/contract'
import {
  CHAT_HEADER_TIMEOUT_MS,
  CHAT_FIRST_CHUNK_TIMEOUT_MS,
  CHAT_IDLE_TIMEOUT_MS,
  CHAT_TOTAL_TIMEOUT_MS,
  desktopChatAbortError,
  enterpriseHeaderTimeoutAbortReason,
  enterpriseSessionChangedAbortReason,
  isSseContentType,
  parseEnterpriseChatPayload
} from './enterprise-chat'
import {
  hashEnterpriseOrigin,
  isInvalidRefreshError,
  isTransientPlatformError,
  loadEnterpriseContract,
  requestEnterpriseJson,
  requestEnterpriseStream,
  EnterprisePlatformError
} from './enterprise-request'
import {
  ENTERPRISE_CALLBACK_FLOW_TIMEOUT_MS,
  startLoginCallbackServer,
  type EnterpriseLoginCallbackServer,
  type LoginCallbackAccepted
} from './login-callback-server'
import type { EnterpriseFetch } from './platform-fetch'
import {
  EnterpriseVaultError,
  type EnterpriseCredentialSession,
  type SecureEnterpriseCredentialVault
} from './secure-credential-vault'

export type EnterprisePhase =
  | 'disabled'
  | 'idle'
  | 'authorizing'
  | 'refreshing'
  | 'connected'
  | 'degraded'
  | 'reauthRequired'
  | 'error'

export interface EnterprisePublicIdentity {
  avatar?: string | null
  external_id?: string
  id?: string
  username?: string
  display_name?: string
  name?: string
}

export interface EnterprisePublicUsage {
  source?: 'live' | 'persisted' | 'unavailable'
  quota_state?: 'available' | 'exhausted' | 'unavailable'
  used?: number | null
  limit?: number | null
  remaining?: number | null
  as_of?: string | null
  month?: string
  billing_timezone?: string
  period_start?: string
  reset_at?: string
}

export interface EnterprisePublicModel {
  id: string
  display_name: string
  slug?: string
  context_window?: number
  input_modalities?: Array<'text' | 'image'>
  supported_reasoning_levels?: Array<{ effort: string; description: string }>
  default_reasoning_level?: string
  reasoning?: { efforts: Array<{ id: string; name: string }>; defaultEffort?: string }
  capabilities: {
    streaming: boolean
    tools: boolean
    reasoning_content: boolean
    vision?: boolean
    responses?: boolean
  }
  /** F016 display-only credit ratio; absent from older BiSheng servers. */
  pricing_hint?: { ratio: string | null; base: boolean; free: boolean }
}

export interface EnterprisePublicState {
  connected: boolean
  secureStorageAvailable: boolean
  phase: EnterprisePhase
  revision: number
  models: EnterprisePublicModel[]
  modelsAvailable: boolean
  base?: string
  user?: EnterprisePublicIdentity
  tenant?: EnterprisePublicIdentity
  usage?: EnterprisePublicUsage
  modelUsage?: Record<string, EnterprisePublicUsage>
  error?: string
  errorCode?: string
  requestId?: string
  desktopVersion?: string
  connectionKey?: string
  sessionExpiresAt?: string
  loginExpiresAt?: string
  audit_context?: { fields: AuditContextField[] }
  audit_conversation_title?: { version: 1 }
  auditTitleEpoch?: number
  audit_message_feedback?: { version: 1 }
  auditFeedbackEpoch?: number
  usage_telemetry?: { version: 1 }
  usageTelemetryEpoch?: number
}

export interface EnterpriseLoginStartResult {
  authorizationUrl: string
  expiresIn: number
  base: string
}

export interface EnterpriseServiceNote {
  event: string
  status?: number
  requestId?: string
  traceId?: string
  upstreamTraceId?: string
  outcome?: 'body_eof'
  networkCode?: string
  attempt?: number
  phase?: 'response_headers' | 'first_chunk' | 'stream' | 'stream_idle' | 'total'
  errorEventWritten?: boolean
  code?: string
  originHash?: string
  pluginId?: string
  path?: string
  duration?: number
  protocol?: 'responses' | 'chat_completions'
  model?: string
  timeoutMs?: number
  clientRequestId?: string
  conversationId?: string
  purpose?: string
  bytes?: number
  revision?: number
  errorCode?: string
  oldPhase?: EnterprisePhase
  newPhase?: EnterprisePhase
  oldModelsAvailable?: boolean
  newModelsAvailable?: boolean
  oldModelCount?: number
  newModelCount?: number
}

export interface EnterpriseServiceOptions {
  productName?: string
  cloudRoot?: string
  confirmCloudEffect?: CloudAuthorize
  desktopVersion?: string
  activateDesktop?: () => Promise<void> | void
  vault: SecureEnterpriseCredentialVault
  fetchImpl: EnterpriseFetch
  allowInsecureLoopback: boolean
  note?: (entry: EnterpriseServiceNote) => void
  onStateChange?: (state: EnterprisePublicState) => void
  now?: () => number
  startCallback?: typeof startLoginCallbackServer
}

interface PendingLogin {
  epoch: number
  authEpoch: number
  base: string
  codeVerifier: string
  state: string
  authId?: string
  expiresAt: number
  callback: EnterpriseLoginCallbackServer
}

export class EnterpriseService {
  private cloudService: CloudWorkbenchService | undefined
  private mutation: Promise<unknown> = Promise.resolve()
  private readonly profile = new EnterpriseProfileState()
  private profileInFlight: Promise<EnterprisePublicState> | undefined
  private profileReadRevision = 0
  private refreshInFlight: Promise<EnterprisePublicState> | undefined
  private epoch = 0
  private revision = 0
  private phase: EnterprisePhase
  private session: EnterpriseCredentialSession | null = null
  private vaultGeneration = 0
  private models: EnterprisePublicModel[] = []
  private modelsAvailable = false
  private usage: EnterprisePublicUsage | undefined
  private modelUsage: Record<string, EnterprisePublicUsage> = {}
  private error: string | undefined
  private errorCode: string | undefined
  private requestId: string | undefined
  private pendingLogin: PendingLogin | undefined
  private modelsRefresh: { epoch: number; promise: Promise<void> } | undefined
  private loginExpiryTimer: NodeJS.Timeout | undefined
  private lastPublicSignature = ''
  private lastDiagnosticState: Pick<EnterprisePublicState, 'phase' | 'modelsAvailable'> & { modelCount: number } | undefined
  private chatInFlight = 0
  private readonly chatControllers = new Set<AbortController>()
  private readonly authenticatedControllers = new Set<AbortController>()
  private allowPrivateHttpForSession = false
  private readonly authTransport = new EnterpriseAuthTransport()
  private readonly appTokenCache = createEnterpriseAppTokenCache()
  private readonly authVersionPrefix = randomUUID()
  private authEpoch = 0
  private authEnabled = false
  /** Main-process-only credential handoff; never included in public state or IPC. */
  private readonly mobileAccessListeners = new Set<(account: MobileAccessAccount) => void>()
  private auditFields: AuditContextField[] = []
  private auditRefreshGeneration = 0
  private auditTitleAvailable = false
  private auditTitleInFlight = false
  private auditFeedbackAvailable = false
  private auditFeedbackInFlight = false
  private usageTelemetryAvailable = false
  private usageTelemetryInFlight = false

  constructor(private readonly options: EnterpriseServiceOptions) {
    this.phase = options.vault.available ? 'idle' : 'disabled'
    if (!options.vault.available) {
      this.error = options.vault.unavailableReason ?? 'Operating-system secure storage is unavailable.'
    }
  }

  /** Event-triggered metadata refresh, deliberately independent from state polling. */
  async refreshProfile(reason: ProfileRefreshReason = 'account'): Promise<EnterprisePublicState> {
    if (!this.authState().connected) return this.snapshot()
    if (this.profileInFlight) return this.profileInFlight
    if (!this.profile.due(reason, this.now())) return this.snapshot()
    const epoch = this.epoch
    const sessionVersion = this.authEpoch
    const readRevision = this.profileReadRevision
    const base = this.session?.base
    const userId = this.session?.user?.id
    const tenantId = this.session?.tenant?.id
    if (!base || !userId || !tenantId) return this.snapshot()
    const controller = new AbortController()
    this.authenticatedControllers.add(controller)
    this.profile.begin(this.now())
    const current = () => this.epoch === epoch && this.authEpoch === sessionVersion && !controller.signal.aborted
    const task = (async () => {
      try {
        const accessToken = await this.ensureAccess(epoch)
        if (!current()) return this.snapshot()
        const result = await requestEnterpriseJson(this.options.fetchImpl, base, '/api/v1/dsh/profile', {
          ...this.platformRequestOptions(), accessToken, signal: controller.signal, timeoutMs: 10_000
        })
        if (current() && readRevision === this.profileReadRevision) {
          this.profile.apply(result.body, base, userId, tenantId, this.now())
          this.publish()
        }
      } catch (error) {
        if (current() && readRevision === this.profileReadRevision) {
          const status = error instanceof EnterprisePlatformError ? error.status : undefined
          this.profile.fail(status === 404 || status === 405)
          // A profile fetch/parse failure does not change account phase or model availability.
          // ensureAccess still owns the normal expiry/revocation semantics of the credentials.
          this.note('profile_refresh_failed', { status })
        }
      } finally {
        this.authenticatedControllers.delete(controller)
      }
      return this.snapshot()
    })()
    this.profileInFlight = task
    try { return await task } finally { if (this.profileInFlight === task) this.profileInFlight = undefined }
  }

  async profileUpdated(connectionKey: string): Promise<void> {
    await this.rereadProfile('profile-update', connectionKey)
  }

  async profileWindowFocused(): Promise<void> {
    await this.rereadProfile('window-focus')
  }

  private async rereadProfile(reason: 'profile-update' | 'window-focus', connectionKey = this.connectionKey()): Promise<void> {
    if (!this.authState().connected || this.connectionKey() !== connectionKey) return
    const authEpoch = this.authEpoch
    // The read in flight may predate a save in this window or in the browser.
    // Use a fresh read under the same authenticated identity.
    this.profileReadRevision += 1
    await this.profileInFlight
    if (this.authEpoch === authEpoch && this.connectionKey() === connectionKey) {
      await this.refreshProfile(reason)
    }
  }

  subscribeMobileAccessAccount(listener: (account: MobileAccessAccount) => void): () => void {
    this.mobileAccessListeners.add(listener)
    this.notifyMobileAccessListener(listener, this.readMobileAccessAccount())
    return () => { this.mobileAccessListeners.delete(listener) }
  }

  private notifyMobileAccessListener(listener: (account: MobileAccessAccount) => void, account: MobileAccessAccount): void {
    try { listener({ ...account }) }
    catch { this.note('mobile_access_listener_failed') }
  }

  private publishMobileAccessAccount(): void {
    const account = this.readMobileAccessAccount()
    for (const listener of this.mobileAccessListeners) this.notifyMobileAccessListener(listener, account)
  }

  readMobileAccessAccount(): MobileAccessAccount {
    // Mobile access must honor local logout immediately, even while remote
    // revocation is pending, and must not outlive the enterprise session.
    if (!this.authState().connected) return {}
    return {
      ...(this.session?.base ? { base: this.session.base } : {}),
      ...(this.session?.access_token ? { accessToken: this.session.access_token } : {}),
      ...(this.session?.user?.id ? { userId: this.session.user.id } : {}),
      ...(this.session?.tenant?.id ? { tenantId: this.session.tenant.id } : {})
    }
  }

  async readState(): Promise<EnterprisePublicState> {
    await this.expirePendingLoginIfDue()
    return this.snapshot()
  }

  snapshot(): EnterprisePublicState {
    const connected = Boolean(this.session?.access_token) && (this.phase === 'connected' || this.phase === 'degraded' || this.phase === 'refreshing')
    return {
      connected,
      ...(connected && this.auditFields.length ? { audit_context: { fields: [...this.auditFields] } } : {}),
      ...(connected && this.auditTitleAvailable ? { audit_conversation_title: { version: 1 as const }, auditTitleEpoch: this.epoch } : {}),
      ...(connected && this.auditFeedbackAvailable ? { audit_message_feedback: { version: 1 as const }, auditFeedbackEpoch: this.epoch } : {}),
      ...(connected && this.usageTelemetryAvailable ? { usage_telemetry: { version: 1 as const }, usageTelemetryEpoch: this.epoch } : {}),
      secureStorageAvailable: this.options.vault.available,
      phase: this.phase,
      revision: this.revision,
      desktopVersion: this.options.desktopVersion,
      ...(this.session?.access_token ? { connectionKey: this.connectionKey() } : {}),
      ...(this.session?.session_expires_at ? { sessionExpiresAt: this.session.session_expires_at } : {}),
      models: this.models.map((model) => ({
        id: model.id,
        display_name: model.display_name,
        ...(model.slug === undefined ? {} : { slug: model.slug }),
        ...(model.context_window === undefined ? {} : { context_window: model.context_window }),
        ...(model.input_modalities === undefined ? {} : { input_modalities: [...model.input_modalities] }),
        ...(model.supported_reasoning_levels === undefined ? {} : { supported_reasoning_levels: structuredClone(model.supported_reasoning_levels) }),
        ...(model.default_reasoning_level === undefined ? {} : { default_reasoning_level: model.default_reasoning_level }),
        ...(model.reasoning === undefined ? {} : { reasoning: structuredClone(model.reasoning) }),
        capabilities: { ...model.capabilities },
        ...(model.pricing_hint === undefined ? {} : { pricing_hint: { ...model.pricing_hint } })
      })),
      modelsAvailable: this.modelsAvailable && (this.phase === 'connected' || this.phase === 'refreshing'),
      ...(this.session?.base ? { base: this.session.base } : {}),
      ...(publicIdentity(this.profile.user ?? this.session?.user) ? { user: publicIdentity(this.profile.user ?? this.session?.user) } : {}),
      ...(publicIdentity(this.session?.tenant) ? { tenant: publicIdentity(this.session?.tenant) } : {}),
      ...(this.usage ? { usage: { ...this.usage } } : {}),
      ...(Object.keys(this.modelUsage).length > 0 ? { modelUsage: { ...this.modelUsage } } : {}),
      ...(this.error ? { error: this.error } : {}),
      ...(this.error && this.errorCode ? { errorCode: this.errorCode } : {}),
      ...(this.requestId ? { requestId: this.requestId } : {}),
      ...(this.pendingLogin?.expiresAt
        ? { loginExpiresAt: new Date(this.pendingLogin.expiresAt).toISOString() }
        : {})
    }
  }

  async restore(): Promise<void> {
    if (!this.options.vault.available) return
    try {
      const stored = await this.options.vault.read()
      this.vaultGeneration = stored.generation
      if (!stored.session) return
      this.session = stored.session
      this.authEnabled = true
      const { isInsecurePrivateHttpOrigin } = await import('dsh-desktop-enterprise/deep-link')
      this.allowPrivateHttpForSession = isInsecurePrivateHttpOrigin(stored.session.base ?? '')
      this.phase = 'connected'
      await this.refreshAuditCapability()
      this.clearError()
      this.publish()
      void this.refreshModels(true)
      void this.refreshProfile()
    } catch (error) {
      this.session = null
      this.allowPrivateHttpForSession = false
      this.phase = 'error'
      this.error = error instanceof EnterpriseVaultError
        ? error.message
        : 'Enterprise credential vault could not be opened.'
      this.errorCode = undefined
      this.publish()
    }
  }

  async inspectBase(baseValue: string): Promise<{ base: string, insecurePrivateHttp?: boolean }> {
    const { isInsecurePrivateHttpOrigin, normalizeEnterpriseServerUrl } = await import(
      'dsh-desktop-enterprise/deep-link'
    )
    const base = normalizeEnterpriseServerUrl(baseValue, {
      ...this.platformRequestOptions(),
      allowInsecurePrivateHttp: true
    })
    return {
      base,
      ...(isInsecurePrivateHttpOrigin(base) ? { insecurePrivateHttp: true } : {})
    }
  }

  async startLogin(
    baseValue: string,
    options: { confirmInsecurePrivateHttp?: boolean } = {}
  ): Promise<EnterpriseLoginStartResult> {
    this.invalidateAuthSession()
    const authEpoch = this.authEpoch
    return this.enqueueMutation(async () => {
      if (!this.options.vault.available) {
        throw Object.assign(new Error(this.options.vault.unavailableReason ?? 'Secure storage is unavailable.'), {
          status: 503
        })
      }
      const { isInsecurePrivateHttpOrigin, normalizeEnterpriseServerUrl } = await import(
        'dsh-desktop-enterprise/deep-link'
      )
      const preview = normalizeEnterpriseServerUrl(baseValue, {
        ...this.platformRequestOptions(),
        allowInsecurePrivateHttp: true
      })
      if (isInsecurePrivateHttpOrigin(preview) && options.confirmInsecurePrivateHttp !== true) {
        throw Object.assign(new Error('HTTP addresses require explicit confirmation.'), {
          status: 400
        })
      }
      const base = normalizeEnterpriseServerUrl(baseValue, {
        ...this.platformRequestOptions(),
        allowInsecurePrivateHttp: options.confirmInsecurePrivateHttp === true
      })
      this.allowPrivateHttpForSession = isInsecurePrivateHttpOrigin(base)
      const contract = await loadEnterpriseContract()
      await this.cancelPendingLogin()
      this.epoch += 1
      for (const controller of this.chatControllers) controller.abort(enterpriseSessionChangedAbortReason())
      this.chatControllers.clear()
      for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
      this.authenticatedControllers.clear()
      const loginEpoch = this.epoch
      this.pauseSessionForRelogin()
      const config = contract.parseConfig((await requestEnterpriseJson(
        this.options.fetchImpl, base, contract.API_PATHS.config, this.platformRequestOptions()
      )).body)
      if (!config.enabled) throw Object.assign(new Error('Enterprise login is disabled.'), { status: 503 })
      const pkce = contract.createPkceTransaction()
      let expectedAuthId: string | undefined
      const callback = await (this.options.startCallback ?? startLoginCallbackServer)({
        expectedState: pkce.state,
        productName: this.options.productName,
        expectedAuthId: () => expectedAuthId,
        timeoutMs: ENTERPRISE_CALLBACK_FLOW_TIMEOUT_MS,
        onAccepted: (result) => {
          void this.completeLogin(loginEpoch, result)
        },
        onExpired: () => {
          void this.expirePendingLoginIfDue()
        }
      })
      try {
        const authorization = contract.parseAuthorization(
          (
            await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.authorizations, {
              method: 'POST',
              ...this.platformRequestOptions(),
              body: {
                client_id: contract.CLIENT_ID,
                redirect_uri: callback.redirectUri,
                code_challenge: pkce.codeChallenge,
                code_challenge_method: 'S256',
                state: pkce.state,
                device_name: this.options.productName?.trim() ? this.options.productName : 'BISHENG',
                ...(this.options.desktopVersion ? { client_version: this.options.desktopVersion } : {})
              }
            })
          ).body,
          base
        )
        expectedAuthId = authorization.auth_id
        const lifetimeMs = Math.min(authorization.expires_in * 1000, ENTERPRISE_CALLBACK_FLOW_TIMEOUT_MS)
        const expiresAt = this.now() + lifetimeMs
        callback.alignTimeout(lifetimeMs)
        this.pendingLogin = {
          epoch: loginEpoch,
          authEpoch,
          base,
          codeVerifier: pkce.codeVerifier,
          state: pkce.state,
          authId: authorization.auth_id,
          expiresAt,
          callback
        }
        this.scheduleLoginExpiry(loginEpoch)
        this.phase = 'authorizing'
        this.session = this.session ? { ...this.session, base } : { base }
        this.clearError()
        this.publish()
        this.note('login_started', { originHash: hashEnterpriseOrigin(base) })
        return {
          authorizationUrl: authorization.authorize_url,
          expiresIn: authorization.expires_in,
          base
        }
      } catch (error) {
        this.clearLoginExpiryTimer()
        await callback.close()
        if (this.epoch === loginEpoch) this.pendingLogin = undefined
        this.rememberRequest(error)
        if (!this.session?.access_token) this.phase = this.options.vault.available ? 'idle' : 'disabled'
        this.publish()
        throw error
      }
    })
  }

  async submitManualTicket(identityTicket: string): Promise<EnterprisePublicState> {
    return this.enqueueMutation(async () => {
      const pending = this.pendingLogin
      if (!pending?.authId || this.phase !== 'authorizing') {
        throw Object.assign(new Error('No enterprise login is waiting for a code.'), { status: 409 })
      }
      const ticket = identityTicket.trim()
      if (!ticket || Buffer.byteLength(ticket) > 32 * 1024) {
        throw Object.assign(new Error('The one-time login code is invalid.'), { status: 400 })
      }
      await this.completeLoginLocked(pending.epoch, {
        authId: pending.authId,
        state: pending.state,
        identityTicket: ticket
      })
      return this.snapshot()
    })
  }

  async refresh(): Promise<EnterprisePublicState> {
    if (this.refreshInFlight) return this.refreshInFlight
    this.refreshInFlight = this.enqueueMutation(async () => this.refreshLocked()).finally(() => {
      this.refreshInFlight = undefined
    })
    return this.refreshInFlight
  }

  /** Synchronize catalog metadata using the current account's host-held credentials. */
  async refreshModels(includeUsage = false): Promise<EnterprisePublicState> {
    const epoch = this.epoch
    let refresh = this.modelsRefresh
    if (refresh?.epoch !== epoch) {
      refresh = { epoch, promise: this.tickModels() }
      this.modelsRefresh = refresh
    }
    try {
      await refresh.promise
    } finally {
      if (this.modelsRefresh === refresh) this.modelsRefresh = undefined
    }
    if (includeUsage && this.epoch === epoch && this.phase === 'connected') {
      await this.refreshUsageCatalog(epoch)
    }
    return this.snapshot()
  }

  async logout(): Promise<EnterprisePublicState> {
    this.invalidateAuthSession()
    return this.enqueueMutation(async () => {
      const current = this.session
      await this.cancelPendingLogin()
      if (current?.base && (current.access_token || current.refresh_token)) {
        try {
          const contract = await loadEnterpriseContract()
          await requestEnterpriseJson(this.options.fetchImpl, current.base, contract.API_PATHS.logout, {
            method: 'POST',
            ...this.platformRequestOptions(),
            uncertainOnTransport: true,
            ...(current.access_token
              ? { accessToken: current.access_token }
              : { body: { refresh_token: current.refresh_token } })
          })
        } catch {
          this.note('logout_remote_failed')
        }
      }
      await this.clearLocalSession('idle')
      this.note('logout_committed')
      return this.snapshot()
    })
  }

  async proxyChat(payload: unknown, response: ServerResponse, signal: AbortSignal): Promise<void> {
    const parsed = parseEnterpriseChatPayload(payload, this.auditFields)
    await this.proxyModel(parsed, response, signal)
  }

  async proxyResponses(payload: unknown, response: ServerResponse, signal: AbortSignal): Promise<void> {
    const parsed = parseEnterpriseResponsesPayload(payload, this.auditFields)
    if (parsed.connectionKey !== this.connectionKey()) {
      throw Object.assign(new Error('Enterprise session changed.'), { status: 409 })
    }
    if (!this.models.some((model) => model.id === parsed.model && model.capabilities.responses === true)) {
      throw Object.assign(new Error('Native Responses is unavailable for this model.'), { status: 403 })
    }
    await this.proxyModel(parsed, response, signal)
  }

  private async proxyModel(parsed: ReturnType<typeof parseEnterpriseChatPayload> | ReturnType<typeof parseEnterpriseResponsesPayload>, response: ServerResponse, signal: AbortSignal): Promise<void> {
    if (!this.session?.base || !this.session.access_token || !this.modelsAvailable) {
      throw Object.assign(new Error('Enterprise models are unavailable.'), { status: 409 })
    }
    if (!this.models.some((model) => model.id === parsed.model)) {
      throw Object.assign(new Error('Model is not assigned to this account.'), { status: 403 })
    }
    const epoch = this.epoch
    const sessionController = new AbortController()
    this.chatControllers.add(sessionController)
    this.chatInFlight += 1
    try {
      await this.runChat(parsed, response, signal, sessionController.signal, epoch, false)
    } finally {
      this.chatControllers.delete(sessionController)
      this.chatInFlight -= 1
    }
  }

  async stop(): Promise<void> {
    this.invalidateAuthSession()
    this.revokeAuditCapability()
    await this.cancelPendingLogin()
    this.epoch += 1
    for (const controller of this.chatControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.chatControllers.clear()
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authenticatedControllers.clear()
  }

  private async completeLogin(expectedEpoch: number, result: LoginCallbackAccepted): Promise<void> {
    await this.enqueueMutation(async () => {
      await this.completeLoginLocked(expectedEpoch, result)
    })
  }

  private async completeLoginLocked(expectedEpoch: number, result: LoginCallbackAccepted): Promise<void> {
    const pending = this.pendingLogin
    if (!pending || pending.epoch !== expectedEpoch || this.epoch !== expectedEpoch) return
    this.clearLoginExpiryTimer()
    this.pendingLogin = undefined
    await pending.callback.close().catch(() => undefined)
    if (result.error || !result.identityTicket) {
      this.phase = this.session?.access_token ? 'connected' : 'idle'
      if (
        result.error === 'access_denied' ||
        result.error === 'authorization_expired' ||
        result.error === 'authorization_failed'
      ) {
        this.error = result.error
        this.errorCode = result.error
      } else {
        this.error = 'Enterprise login was cancelled.'
        this.errorCode = undefined
      }
      this.publish()
      this.note('login_cancelled')
      return
    }
    this.phase = 'refreshing'
    this.publish()
    try {
      const contract = await loadEnterpriseContract()
      const token = contract.parseToken(
        (
          await requestEnterpriseJson(this.options.fetchImpl, pending.base, contract.API_PATHS.token, {
            method: 'POST',
            ...this.platformRequestOptions(),
            body: {
              grant_type: 'identity_ticket',
              identity_ticket: result.identityTicket,
              auth_id: result.authId,
              code_verifier: pending.codeVerifier
            }
          })
        ).body,
        pending.base,
        this.now()
      )
      if (this.epoch !== expectedEpoch) return
      await this.commitSession(token as EnterpriseCredentialSession, expectedEpoch)
      if (this.authEpoch === pending.authEpoch && this.session?.access_token) this.authEnabled = true
      await this.syncCatalog(expectedEpoch, { includeUsage: true })
      void this.refreshProfile()
      this.note('login_committed', { originHash: hashEnterpriseOrigin(pending.base) })
      try {
        await this.options.activateDesktop?.()
      } catch {
        // A window activation failure must not invalidate a committed login.
        this.note('desktop_activation_failed')
      }
    } catch (error) {
      if (this.epoch !== expectedEpoch) return
      this.rememberRequest(error)
      this.phase = 'idle'
      this.publish()
      this.note('login_failed', noteFromError(error))
    }
  }

  private async refreshLocked(): Promise<EnterprisePublicState> {
    if (!this.session?.base || !this.session.refresh_token) {
      throw Object.assign(new Error('No enterprise session is available to refresh.'), { status: 409 })
    }
    if (this.phase === 'disabled' || this.phase === 'reauthRequired') {
      throw Object.assign(new Error(this.error ?? 'Enterprise login is disabled.'), { status: 503 })
    }
    const epoch = this.epoch
    const generation = this.vaultGeneration
    this.phase = 'refreshing'
    this.clearError()
    this.publish()
    try {
      const contract = await loadEnterpriseContract()
      const token = contract.parseToken(
        (
          await requestEnterpriseJson(this.options.fetchImpl, this.session.base, contract.API_PATHS.token, {
            method: 'POST',
            ...this.platformRequestOptions(),
            body: {
              grant_type: 'refresh_token',
              refresh_token: this.session.refresh_token
            }
          })
        ).body,
        this.session.base,
        this.now()
      )
      if (this.epoch !== epoch) return this.snapshot()
      await this.commitSession(token as EnterpriseCredentialSession, epoch, generation)
      await this.syncCatalog(epoch, { includeUsage: true })
      this.note('refresh_committed')
      return this.snapshot()
    } catch (error) {
      if (this.epoch !== epoch) return this.snapshot()
      this.rememberRequest(error)
      if (isInvalidRefreshError(error)) {
        await this.endSessionKeepingError('idle')
        this.note('refresh_invalid', noteFromError(error))
        return this.snapshot()
      }
      if (isTransientPlatformError(error)) {
        this.phase = this.session ? 'degraded' : 'idle'
        this.modelsAvailable = false
        this.publish()
        this.note('refresh_degraded', noteFromError(error))
        return this.snapshot()
      }
      this.phase = this.session ? 'degraded' : 'error'
      this.publish()
      this.note('refresh_failed', noteFromError(error))
      throw error
    }
  }

  private async commitSession(
    session: EnterpriseCredentialSession,
    expectedEpoch: number,
    expectedGeneration = this.vaultGeneration
  ): Promise<void> {
    if (this.epoch !== expectedEpoch) return
    try {
      const stored = await this.options.vault.replace(expectedGeneration, session)
      if (this.epoch !== expectedEpoch) return
      this.vaultGeneration = stored.generation
      this.session = stored.session
      // Refresh can be followed by logout before the mobile client's watcher runs.
      this.publishMobileAccessAccount()
      this.clearError()
      // Leave phase as refreshing; syncCatalog flips to connected after usage.
    } catch {
      this.invalidateAuthSession()
      this.session = null
      this.revokeAuditCapability()
      this.allowPrivateHttpForSession = false
      this.models = []
      this.modelsAvailable = false
      this.usage = undefined
      this.modelUsage = {}
      this.phase = 'reauthRequired'
      this.error = 'Enterprise credentials could not be saved. Sign in again.'
      this.errorCode = undefined
      this.publish()
      try {
        await this.options.vault.clear()
      } catch {
        // Isolation of the previous vault is best-effort.
      }
      this.note('vault_write_failed')
    }
  }

  private async syncCatalog(expectedEpoch: number, options: { includeUsage: boolean }): Promise<void> {
    if (this.epoch !== expectedEpoch || !this.session?.base || !this.session.access_token) return
    const contract = await loadEnterpriseContract()
    await this.refreshAuditCapability()
    if (this.epoch !== expectedEpoch) return
    try {
      const modelsResult = await requestEnterpriseJson(
        this.options.fetchImpl,
        this.session.base,
        contract.API_PATHS.models,
        {
          accessToken: this.session.access_token,
          ...this.platformRequestOptions()
        }
      )
      if (this.epoch !== expectedEpoch) return
      const parsedModels = contract.parseModelsLenient(modelsResult.body)
      this.models = parsedModels.map((model) => ({
        id: model.id,
        display_name: model.display_name,
        ...(model.slug === undefined ? {} : { slug: model.slug }),
        ...(model.context_window === undefined ? {} : { context_window: model.context_window }),
        ...(model.input_modalities === undefined ? {} : { input_modalities: [...model.input_modalities] }),
        ...(model.supported_reasoning_levels === undefined ? {} : { supported_reasoning_levels: structuredClone(model.supported_reasoning_levels) }),
        ...(model.default_reasoning_level === undefined ? {} : { default_reasoning_level: model.default_reasoning_level }),
        ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
        capabilities: model.capabilities,
        ...(model.pricing_hint === undefined ? {} : { pricing_hint: model.pricing_hint })
      }))
      this.modelsAvailable = this.models.length > 0
      const seededUsage: Record<string, EnterprisePublicUsage> = {}
      for (const model of parsedModels) {
        if (model.usage) seededUsage[model.id] = model.usage
      }
      if (Object.keys(seededUsage).length > 0) {
        this.modelUsage = { ...this.modelUsage, ...seededUsage }
      }
      this.publish()
      this.rememberRequest(undefined, modelsResult.requestId)
    } catch (error) {
      if (this.epoch !== expectedEpoch) return
      this.modelsAvailable = false
      this.rememberRequest(error)
      if (isTransientPlatformError(error)) this.phase = 'degraded'
    }
    if (options.includeUsage) await this.refreshUsageCatalog(expectedEpoch)
    if (this.epoch !== expectedEpoch) return
    if (this.phase === 'refreshing') this.phase = 'connected'
    this.publish()
  }

  private async tickModels(accessRetried = false): Promise<void> {
    if (!this.session?.base || !this.session.access_token) return
    const epoch = this.epoch
    try {
      const contract = await loadEnterpriseContract()
      let accessToken = this.session.access_token
      if (contract.accessNeedsRefresh(this.session as { access_expires_at: string }, this.now())) {
        await this.refresh()
        if (this.epoch !== epoch || !this.session?.access_token) return
        accessToken = this.session.access_token
      }
      const modelsResult = await requestEnterpriseJson(
        this.options.fetchImpl,
        this.session.base,
        contract.API_PATHS.models,
        {
          accessToken,
          ...this.platformRequestOptions()
        }
      )
      if (this.epoch !== epoch) return
      const parsedModels = contract.parseModelsLenient(modelsResult.body)
      this.models = parsedModels.map((model) => ({
        id: model.id,
        display_name: model.display_name,
        ...(model.slug === undefined ? {} : { slug: model.slug }),
        ...(model.context_window === undefined ? {} : { context_window: model.context_window }),
        ...(model.input_modalities === undefined ? {} : { input_modalities: [...model.input_modalities] }),
        ...(model.supported_reasoning_levels === undefined ? {} : { supported_reasoning_levels: structuredClone(model.supported_reasoning_levels) }),
        ...(model.default_reasoning_level === undefined ? {} : { default_reasoning_level: model.default_reasoning_level }),
        ...(model.reasoning === undefined ? {} : { reasoning: model.reasoning }),
        capabilities: model.capabilities,
        ...(model.pricing_hint === undefined ? {} : { pricing_hint: model.pricing_hint })
      }))
      this.modelsAvailable = this.models.length > 0
      if (this.phase === 'degraded') this.phase = 'connected'
      this.clearError()
      this.publish()
    } catch (error) {
      if (this.epoch !== epoch) return
      if (!accessRetried && error instanceof EnterprisePlatformError && error.code === 'invalid_access_token') {
        try {
          await this.refresh()
        } catch {
          return
        }
        if (this.epoch !== epoch || !this.session?.access_token) return
        await this.tickModels(true)
        return
      }
      if (isInvalidRefreshError(error)) {
        await this.enqueueMutation(async () => this.endSessionKeepingError('idle', error))
        return
      }
      this.modelsAvailable = false
      this.phase = this.session ? 'degraded' : this.phase
      this.rememberRequest(error)
      this.publish()
      this.note('catalog_unavailable', noteFromError(error))
    }
  }

  private async runChat(
    parsed: ReturnType<typeof parseEnterpriseChatPayload> | ReturnType<typeof parseEnterpriseResponsesPayload>,
    response: ServerResponse,
    callerSignal: AbortSignal,
    sessionSignal: AbortSignal,
    epoch: number,
    retried: boolean,
    logicalTraceId?: string
  ): Promise<void> {
    if (this.epoch !== epoch) throw enterpriseSessionChangedAbortReason()
    const accessToken = await this.ensureAccess(epoch)
    const contract = await loadEnterpriseContract()
    const totalController = new AbortController()
    const totalTimer = setTimeout(() => totalController.abort(Object.assign(new Error('Enterprise model response timed out.'), { code: 'upstream_timeout' })), CHAT_TOTAL_TIMEOUT_MS)
    const headerController = new AbortController()
    const startedAt = Date.now()
    const protocol = 'protocol' in parsed ? 'responses' : 'chat_completions'
    const model = /^[A-Za-z0-9._:-]{1,128}$/.test(parsed.model) ? parsed.model : undefined
    const clientRequestId = randomUUID()
    const traceId = logicalTraceId ?? parsed.attribution['x-trace-id'] ?? clientRequestId
    const attempt = retried ? 2 : 1
    const conversationId = parsed.attribution['x-dsh-conversation-id']
    const purpose = parsed.attribution['x-dsh-request-purpose']
    const report = (event: string, details: Omit<EnterpriseServiceNote, 'event'> = {}) => {
      this.note(event, { protocol, model, clientRequestId, requestId: clientRequestId, traceId, attempt, conversationId, purpose, duration: Date.now() - startedAt, ...details })
    }
    report('chat_start', { phase: 'response_headers' })
    const headerTimer = setTimeout(() => headerController.abort(enterpriseHeaderTimeoutAbortReason()), CHAT_HEADER_TIMEOUT_MS)
    const lifetime = AbortSignal.any([callerSignal, sessionSignal])
    const upstreamSignal = AbortSignal.any([lifetime, headerController.signal, totalController.signal])
    let currentRequestId: string = clientRequestId
    let upstreamTraceId: string | undefined
    let phase: EnterpriseServiceNote['phase'] = 'response_headers'
    try {
      let upstream: Response
      try {
        upstream = await requestEnterpriseStream(
          this.options.fetchImpl,
          this.session!.base!,
          'protocol' in parsed ? contract.API_PATHS.responses : contract.API_PATHS.chat,
          { body: parsed.request, accessToken, requestId: clientRequestId, traceId,
            signal: upstreamSignal, ...this.platformRequestOptions(), attribution: parsed.attribution }
        )
      } finally {
        clearTimeout(headerTimer)
      }
      const requestId = sanitizeRequestId(upstream.headers.get('x-request-id') ?? undefined) ?? clientRequestId
      currentRequestId = requestId
      upstreamTraceId = safeEnterpriseTraceId(upstream.headers.get('x-trace-id'))
      report('chat_headers', { phase, status: upstream.status, requestId, upstreamTraceId })
      if (upstream.status === 401 && !retried && !response.headersSent) {
        await upstream.body?.cancel().catch(() => undefined)
        report('chat_retry', { phase, status: 401, requestId })
      } else if (!upstream.ok || !isSseContentType(upstream.headers.get('content-type'))) {
        phase = 'stream'
        const text = await this.boundedResponseText(upstream)
        this.handleChatStatus(upstream.status, text, parsed.model, epoch)
        this.writeForwarded(response, upstream, text)
        report(upstream.ok ? 'chat_finished' : 'chat_failed', { phase, status: upstream.status, requestId })
        return
      } else {
        phase = 'first_chunk'
        const completed = await this.pipeSse(upstream, response, upstreamSignal, 'protocol' in parsed, report, callerSignal, { requestId, traceId }, totalController.signal)
        if (completed && this.epoch === epoch) void this.syncUsage(epoch, parsed.model)
        return
      }
    } catch (error) {
      if (lifetime.aborted) {
        report(callerSignal.aborted ? 'chat_caller_aborted' : 'chat_cancelled', { phase, code: phase })
        throw Object.assign(desktopChatAbortError(lifetime.reason) ?? new Error('Enterprise request cancelled.'), { requestId: clientRequestId, clientTrace: traceId })
      }
      const timedOut = headerController.signal.aborted || totalController.signal.aborted
      const failedPhase = totalController.signal.aborted ? 'total' : phase
      if (timedOut) {
        report('chat_failed', { requestId: currentRequestId, upstreamTraceId, phase: failedPhase, code: 'upstream_timeout' })
        report('chat_timeout', { phase: failedPhase, code: failedPhase, timeoutMs: totalController.signal.aborted ? CHAT_TOTAL_TIMEOUT_MS : CHAT_HEADER_TIMEOUT_MS })
        throw Object.assign(enterpriseHeaderTimeoutAbortReason(), { requestId: currentRequestId, clientTrace: traceId })
      }
      report('chat_failed', {
        requestId: currentRequestId, upstreamTraceId, phase, ...noteFromError(error),
        ...(error instanceof EnterprisePlatformError ? { networkCode: error.networkCode } : enterpriseNetworkFailure(error))
      })
      throw error
    } finally {
      clearTimeout(headerTimer)
      clearTimeout(totalTimer)
    }

    // A refresh is a separate platform request. Keep its own rejection, status and ID.
    try {
      await this.refresh()
    } catch (error) {
      // Concurrent chats may share this refresh rejection. Correlate each trace in its own note.
      report('chat_failed', noteFromError(error))
      throw error
    }
    if (this.epoch !== epoch) throw enterpriseSessionChangedAbortReason()
    return this.runChat(parsed, response, callerSignal, sessionSignal, epoch, true, traceId)
  }

  private connectionKey(): string {
    return hashEnterpriseOrigin(JSON.stringify([this.session?.base, this.session?.tenant?.id, this.session?.user?.id]))
  }

  authState(): EnterpriseAuthState {
    const connected = this.authEnabled && Boolean(this.session?.base && this.session.access_token) &&
      ['connected', 'degraded', 'refreshing'].includes(this.phase) &&
      (this.session?.session_expires_at === undefined || Date.parse(this.session.session_expires_at) > this.now())
    return {
      connected,
      sessionVersion: this.authVersionPrefix + ':' + this.authEpoch,
      ...(connected && this.session?.tenant?.id ? { enterpriseId: this.session.tenant.id } : {}),
      ...(connected && this.session?.user?.id ? { userId: this.session.user.id } : {})
    }
  }

  private invalidateAuthSession(): void {
    // Hand off the latest still-authorized cleanup credential before hiding it.
    // The getter remains authoritative: expired or already-revoked sessions emit {}.
    this.publishMobileAccessAccount()
    this.authEpoch += 1
    this.profile.clear()
    this.profileInFlight = undefined
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authEnabled = false
    this.appTokenCache.clear()
    this.authTransport.invalidate()
    this.publishMobileAccessAccount()
  }

  revokeAuthPlugin(plugin: { pluginId: string; instanceId: string }): void {
    this.appTokenCache.clearPlugin(plugin)
  }

  async authRequest(plugin: { pluginId: string; instanceId: string }, input: unknown, signal: AbortSignal): Promise<Response> {
    const epoch = this.epoch
    const assertSession = (version: string) => {
      const state = this.authState()
      if (state.sessionVersion !== version) throw new EnterpriseAuthError('session_changed', 409)
      if (!state.connected) throw new EnterpriseAuthError('not_connected', 401)
    }
    const refreshRejected = async (version: string, rejectedToken: string, signal: AbortSignal) => {
      await this.enqueueMutation(async () => {
        signal.throwIfAborted()
        assertSession(version)
        if (this.epoch !== epoch) throw new EnterpriseAuthError('session_changed', 409)
        if (this.session?.access_token === rejectedToken) await this.refreshLocked()
        assertSession(version)
        if (this.epoch !== epoch) throw new EnterpriseAuthError('session_changed', 409)
        if (!this.session?.access_token || this.session.access_token === rejectedToken) {
          throw new EnterpriseAuthError('request_failed', 502)
        }
      })
    }
    return this.authTransport.request(plugin, input, signal, {
      assertSession,
      access: async (request, requestSignal) => {
        let accessToken = await this.ensureAccess(epoch)
        assertSession(request.sessionVersion)
        const base = this.session?.base
        if (!base) throw new EnterpriseAuthError('not_connected', 401)
        if (request.appId !== undefined) {
          for (let attempt = 0; ; attempt++) {
            try {
              return await resolveEnterpriseAppAccess({
                appId: request.appId, path: request.path, plugin, base, accessToken, tokenCache: this.appTokenCache,
                appBaseUrl: request.appBaseUrl ?? '', appScopes: request.appScopes,
                context: { base, userId: this.session?.user?.id ?? '', tenantId: this.session?.tenant?.id ?? '', sessionVersion: request.sessionVersion },
                fetchImpl: (input, init) => createEnterpriseFetch(this.options.fetchImpl)(String(input), init), signal: requestSignal,
                assertCurrent: () => {
                  try { assertSession(request.sessionVersion) }
                  catch (error) {
                    if (error instanceof EnterpriseAuthError) throw new AppAuthError(error.code === 'not_connected' ? 'not_connected' : 'session_changed', error.message, error.status)
                    throw error
                  }
                }
              })
            } catch (error) {
              if (error instanceof AppAuthError && error.status === 401 && attempt === 0) {
                await refreshRejected(request.sessionVersion, accessToken, requestSignal)
                accessToken = await this.ensureAccess(epoch)
                continue
              }
              if (error instanceof AppAuthError) throw new EnterpriseAuthError(error.errorCode, error.status)
              throw error
            }
          }
        }
        const { endpoint } = await resolveEnterpriseEndpoint(base, request.path,
          this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
        assertSession(request.sessionVersion)
        if (endpoint.origin !== new URL(base).origin) throw new EnterpriseAuthError('invalid_request', 400)
        return { endpoint: endpoint.toString(), accessToken }
      },
      refresh: (request, token, requestSignal) => refreshRejected(request.sessionVersion, token, requestSignal),
      fetch: this.options.fetchImpl,
      audit: entry => this.note('auth_request', entry)
    })
  }

  async reportUsageEvents(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const invalid = () => Object.assign(new Error('Invalid usage telemetry request.'), { status: 400 })
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).sort().join(',') !== 'batch,connectionKey,usageTelemetryEpoch') throw invalid()
    const request = input as Record<string, unknown>
    const contract = await loadEnterpriseContract()
    let batch: ReturnType<typeof contract.parseUsageEventBatch>
    try { batch = contract.parseUsageEventBatch(request.batch) } catch { throw invalid() }
    const epoch = this.epoch
    const assertConnection = () => {
      if (!this.session?.base || !this.snapshot().connected || !this.usageTelemetryAvailable ||
          epoch !== this.epoch || request.usageTelemetryEpoch !== epoch || request.connectionKey !== this.connectionKey() ||
          (this.session.session_expires_at !== undefined && !(Date.parse(this.session.session_expires_at) > this.now()))) {
        throw Object.assign(new Error('Enterprise usage connection changed.'), { status: 409 })
      }
      signal?.throwIfAborted()
    }
    const controller = new AbortController()
    assertConnection()
    if (this.usageTelemetryInFlight) throw Object.assign(new Error('Usage telemetry synchronization busy.'), { status: 429 })
    this.usageTelemetryInFlight = true
    this.chatControllers.add(controller)
    const combined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await this.ensureAccess(epoch)
        assertConnection()
        const base = this.session?.base
        if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
        try {
          const result = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.usageEvents, {
            ...this.platformRequestOptions(), method: 'POST', body: batch, accessToken, timeoutMs: 5000, signal: combined
          })
          assertConnection()
          return contract.parseUsageAccepted(result.body, batch.events.length)
        } catch (error) {
          assertConnection()
          if (error instanceof EnterprisePlatformError && error.status === 401 && attempt === 0) {
            await this.refresh()
            assertConnection()
            continue
          }
          const status = error instanceof EnterprisePlatformError ? error.status ?? 503 : 503
          throw Object.assign(new Error('Usage telemetry synchronization unavailable.'), { status })
        }
      }
    } finally {
      this.usageTelemetryInFlight = false
      this.chatControllers.delete(controller)
    }
  }

  async reportAuditTitle(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const invalid = () => Object.assign(new Error('Invalid audit title request.'), { status: 400 })
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).sort().join(',') !== 'auditTitleEpoch,connectionKey,update') throw invalid()
    const request = input as Record<string, unknown>
    const contract = await loadEnterpriseContract()
    let update
    try { update = contract.parseAuditTitleUpdate(request.update) } catch { throw invalid() }
    const epoch = this.epoch
    const assertConnection = () => {
      if (!this.session?.base || !this.snapshot().connected || !this.auditTitleAvailable ||
          epoch !== this.epoch || request.auditTitleEpoch !== epoch || request.connectionKey !== this.connectionKey() ||
          (this.session.session_expires_at !== undefined && !(Date.parse(this.session.session_expires_at) > this.now()))) {
        throw Object.assign(new Error('Enterprise audit title connection changed.'), { status: 409 })
      }
      signal?.throwIfAborted()
    }
    const controller = new AbortController()
    assertConnection()
    if (this.auditTitleInFlight) throw Object.assign(new Error('Audit title synchronization busy.'), { status: 429 })
    this.auditTitleInFlight = true
    this.chatControllers.add(controller)
    const combined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])
    try {
      assertConnection()
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await this.ensureAccess(epoch)
        assertConnection()
        const base = this.session?.base
        if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
        try {
          const result = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.auditTitle, {
            ...this.platformRequestOptions(), method: 'POST', body: update, accessToken, timeoutMs: 5000, signal: combined
          })
          assertConnection()
          const body = result.body
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid()
          const value = body as Record<string, unknown>
          if (!['UPDATED', 'UNCHANGED', 'STALE', 'CONFLICT', 'DISABLED', 'NOT_READY'].includes(String(value.status)) ||
              (value.title_event_seq !== undefined && (!Number.isSafeInteger(value.title_event_seq) || Number(value.title_event_seq) < 0))) throw invalid()
          return { status: value.status, ...(value.title_event_seq === undefined ? {} : { title_event_seq: value.title_event_seq }) }
        } catch (error) {
          assertConnection()
          if (error instanceof EnterprisePlatformError && error.status === 401 && attempt === 0) {
            await this.refresh()
            assertConnection()
            continue
          }
          const status = error instanceof EnterprisePlatformError ? error.status ?? 503 : 503
          throw Object.assign(new Error('Audit title synchronization unavailable.'), { status })
        }
      }
    } finally {
      this.auditTitleInFlight = false
      this.chatControllers.delete(controller)
    }
  }

  async reportAuditFeedback(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const invalid = () => Object.assign(new Error('Invalid audit feedback request.'), { status: 400 })
    if (!input || typeof input !== 'object' || Array.isArray(input) ||
        Object.keys(input).sort().join(',') !== 'auditFeedbackEpoch,connectionKey,update') throw invalid()
    const request = input as Record<string, unknown>
    const contract = await loadEnterpriseContract()
    let update
    try { update = contract.parseAuditFeedbackUpdate(request.update) } catch { throw invalid() }
    const epoch = this.epoch
    const assertConnection = () => {
      if (!this.session?.base || !this.snapshot().connected || !this.auditFeedbackAvailable ||
          epoch !== this.epoch || request.auditFeedbackEpoch !== epoch || request.connectionKey !== this.connectionKey() ||
          (this.session.session_expires_at !== undefined && !(Date.parse(this.session.session_expires_at) > this.now()))) {
        throw Object.assign(new Error('Enterprise audit feedback connection changed.'), { status: 409 })
      }
      signal?.throwIfAborted()
    }
    const controller = new AbortController()
    assertConnection()
    if (this.auditFeedbackInFlight) throw Object.assign(new Error('Audit feedback synchronization busy.'), { status: 429 })
    this.auditFeedbackInFlight = true
    this.chatControllers.add(controller)
    const combined = AbortSignal.any([controller.signal, ...(signal ? [signal] : [])])
    try {
      assertConnection()
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await this.ensureAccess(epoch)
        assertConnection()
        const base = this.session?.base
        if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
        try {
          const result = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.auditFeedback, {
            ...this.platformRequestOptions(), method: 'POST', body: update, accessToken, timeoutMs: 5000, signal: combined
          })
          assertConnection()
          const body = result.body
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid()
          const value = body as Record<string, unknown>
          if (!['UPDATED', 'UNCHANGED', 'STALE', 'CONFLICT', 'DISABLED', 'NOT_READY'].includes(String(value.status)) ||
              (value.event_seq !== undefined && (!Number.isSafeInteger(value.event_seq) || Number(value.event_seq) < 0))) throw invalid()
          return { status: value.status, ...(value.event_seq === undefined ? {} : { event_seq: value.event_seq }) }
        } catch (error) {
          assertConnection()
          if (error instanceof EnterprisePlatformError && error.status === 401 && attempt === 0) {
            await this.refresh()
            assertConnection()
            continue
          }
          const status = error instanceof EnterprisePlatformError ? error.status ?? 503 : 503
          throw Object.assign(new Error('Audit feedback synchronization unavailable.'), { status })
        }
      }
    } finally {
      this.auditFeedbackInFlight = false
      this.chatControllers.delete(controller)
    }
  }

  async marketRequest(input: unknown): Promise<{ bytes: Buffer, binary: boolean }> {
    const request = parseMarketRequest(input)
    const epoch = this.epoch
    const assertConnection = () => {
      if (!this.session?.base || !this.snapshot().connected || (this.session.session_expires_at !== undefined && !(Date.parse(this.session.session_expires_at) > this.now())) ||
          this.epoch !== epoch || this.connectionKey() !== request.connectionKey) {
        throw Object.assign(new Error('Enterprise account changed. Refresh the plugin list.'), { status: 409 })
      }
    }
    assertConnection()
    for (let attempt = 0; attempt < 2; attempt++) {
      const accessToken = await this.ensureAccess(epoch)
      assertConnection()
      const base = this.session?.base
      if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      const { endpoint } = await resolveEnterpriseEndpoint(base, request.path,
        this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
      const response = await createEnterpriseFetch(this.options.fetchImpl)(endpoint.toString(), {
        method: request.body === undefined ? 'GET' : 'POST',
        signal: AbortSignal.timeout(request.binary ? 120_000 : 15_000),
        headers: { authorization: `Bearer ${accessToken}`, ...(request.body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) })
      })
      assertConnection()
      if (response.status === 401 && attempt === 0) {
        await response.body?.cancel()
        await this.refresh()
        continue
      }
      if (!response.ok) {
        const code = await readMarketErrorCode(response)
        throw Object.assign(new Error(`Enterprise market request failed (${response.status}).`), {
          status: response.status,
          ...(code ? { code } : {})
        })
      }
      const limit = request.binary ? 512 * 1024 * 1024 : 16 * 1024 * 1024
      const chunks: Uint8Array[] = []
      let length = 0
      if (response.body) for await (const chunk of response.body) {
        assertConnection()
        length += chunk.length
        if (length > limit) throw Object.assign(new Error('Market response exceeds the allowed size.'), { status: 413 })
        chunks.push(chunk)
      }
      assertConnection()
      return { bytes: Buffer.concat(chunks), binary: request.binary }
    }
    throw Object.assign(new Error('Enterprise login required.'), { status: 401 })
  }

  async workSkills(input: unknown, signal?: AbortSignal): Promise<{ bytes: Buffer; binary: boolean }> {
    const request = parseWorkSkillRequest(input)
    const epoch = this.epoch
    const assertCurrent = () => {
      signal?.throwIfAborted()
      if (!this.snapshot().connected || this.connectionKey() !== request.connectionKey || this.epoch !== epoch) {
        throw Object.assign(new Error('Enterprise account changed. Select skills again.'), { status: 409 })
      }
    }
    assertCurrent()
    const credential = await this.webSession(request.connectionKey)
    assertCurrent()
    const binary = request.operation === 'bundle'
    const path = binary ? `/api/v1/linsight/skill/runtime/${request.id}/bundle?version=${request.version}`
      : request.operation === 'dependencies' ? `/api/v1/dsh/work/skills/${request.id}/dependencies?version=${request.version}`
      : '/api/v1/linsight/skill/runtime/catalog'
    const { endpoint } = await resolveEnterpriseEndpoint(credential.base, path,
      this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
    assertCurrent()
    const timeout = AbortSignal.timeout(120_000)
    const response = await createEnterpriseFetch(this.options.fetchImpl)(endpoint.toString(), {
      method: 'GET', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { cookie: `${credential.cookieName}=${credential.cookie}` }
    })
    const bytes = await readSkillBytes(response, binary ? 256 * 1024 * 1024 : 4 * 1024 * 1024)
    assertCurrent()
    if (binary) {
      if (!response.headers.get('content-type')?.includes('application/zip') ||
          createHash('sha256').update(bytes).digest('hex') !== response.headers.get('x-skill-archive-sha256')) throw new Error('Skill bundle verification failed.')
    } else {
      const result = JSON.parse(bytes.toString('utf8'))
      if (result?.status_code !== 200 || !Array.isArray(result.data)) throw new Error('Skill catalog unavailable.')
      return { bytes: Buffer.from(JSON.stringify(result.data)), binary }
    }
    this.options.note?.({ event: 'work_skill_bundle_read', status: 200 })
    return { bytes, binary }
  }

  async workMcp(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = parseWorkMcpRequest(input)
    const epoch = this.epoch
    const controller = new AbortController()
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const assertCurrent = () => {
      combined.throwIfAborted()
      if (!this.snapshot().connected || this.connectionKey() !== request.connectionKey || this.epoch !== epoch) {
        throw Object.assign(new Error('Enterprise account changed. Refresh Work capabilities.'), { status: 409 })
      }
    }
    assertCurrent()
    this.authenticatedControllers.add(controller)
    try {
      // webSession performs the verified Desktop exchange and access refresh.
      const credential = await this.webSession(request.connectionKey)
      assertCurrent()
      const result = await sendWorkMcp({ request, credential, assertCurrent,
        fetchImpl: this.options.fetchImpl, allowInsecureLoopback: this.options.allowInsecureLoopback,
        allowInsecurePrivateHttp: this.platformRequestOptions().allowInsecurePrivateHttp, signal: combined })
      this.options.note?.({ event: 'work_mcp_request', status: 200 })
      return result
    } finally { this.authenticatedControllers.delete(controller) }
  }

  async workResources(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const request = parseWorkResourceRequest(input)
    const epoch = this.epoch
    const assertCurrent = () => {
      signal?.throwIfAborted()
      if (!this.snapshot().connected || this.connectionKey() !== request.connectionKey || this.epoch !== epoch) {
        throw Object.assign(new Error('Enterprise account changed. Select knowledge spaces again.'), { status: 409 })
      }
    }
    assertCurrent()
    const credential = await this.webSession(request.connectionKey)
    assertCurrent()
    const call = async (path: string, body?: unknown) => {
      const { endpoint } = await resolveEnterpriseEndpoint(credential.base, path,
        this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
      assertCurrent()
      const timeout = AbortSignal.timeout(60_000)
      const response = await createEnterpriseFetch(this.options.fetchImpl)(endpoint.toString(), {
        method: body === undefined ? 'GET' : 'POST',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: { cookie: `${credential.cookieName}=${credential.cookie}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      const data = await readResourceJson(response)
      assertCurrent()
      return data
    }
    if (request.operation === 'retrieve') {
      const data = await call('/api/v1/knowledge/space/retrieve', { query: request.query, space_ids: request.spaceIds })
      this.options.note?.({ event: 'work_knowledge_retrieved', status: 200 })
      return data
    }
    const spaces: { id: number, name: string, description: string, group: string, updatedAt: string }[] = []
    const seen = new Set<number>()
    for (const group of ['department', 'mine', 'joined']) {
      const data = await call(`/api/v1/knowledge/space/${group}`)
      if (!Array.isArray(data)) throw new Error('Knowledge space list is invalid.')
      for (const row of data) {
        if (!Number.isSafeInteger(row.id) || row.id <= 0 || typeof row.name !== 'string') continue
        if (seen.has(row.id)) continue
        seen.add(row.id)
        spaces.push({ id: row.id, name: row.name, description: typeof row.description === 'string' ? row.description : '', group, updatedAt: typeof row.update_time === 'string' ? row.update_time : '' })
      }
    }
    const available = []
    for (let offset = 0; offset < spaces.length; offset += 10) {
      const batch = spaces.slice(offset, offset + 10)
      const allowed = await Promise.all(batch.map(async space => {
        const result = await call('/api/v1/permissions/check', {
          resource_type: 'knowledge_space', resource_id: String(space.id), action: 'visible'
        })
        if (typeof result !== 'object' || result === null || !('allowed' in result) || typeof result.allowed !== 'boolean') {
          throw new Error('Knowledge space permission response is invalid.')
        }
        return result.allowed
      }))
      available.push(...batch.filter((_space, index) => allowed[index]))
    }
    return { spaces: available }
  }

  /** Host-only exchange. Credentials never cross the renderer or Harness Broker. */
  async webSession(connectionKey: string): Promise<EnterpriseWebSession> {
    const epoch = this.epoch
    const assertCurrent = () => {
      if (!this.snapshot().connected || this.connectionKey() !== connectionKey || this.epoch !== epoch) {
        throw new Error('Enterprise account changed.')
      }
    }
    assertCurrent()
    let accessToken = await this.ensureAccess(epoch)
    assertCurrent()
    const base = this.session?.base
    if (!base) throw new Error('Enterprise login required.')
    const exchange = () => requestEnterpriseJson(this.options.fetchImpl, base, '/api/v1/dsh/web-session', {
      ...this.platformRequestOptions(), method: 'POST', body: {}, accessToken
    })
    let result
    try { result = await exchange() }
    catch (error) {
      if (!(error instanceof EnterprisePlatformError) || error.status !== 401) throw error
      await this.refresh()
      assertCurrent()
      accessToken = await this.ensureAccess(epoch)
      result = await exchange()
    }
    assertCurrent()
    this.options.note?.({ event: 'web_session_created', status: result.status })
    return parseWebSession(result.body, base, connectionKey, this.now())
  }

  async cloudRequest(input: unknown): Promise<unknown> {
    if (!this.options.cloudRoot) throw new Error('Cloud workbench storage is unavailable.')
    this.cloudService ??= new CloudWorkbenchService(async (path, init = {}, expectedConnectionKey) => {
      const epoch = this.epoch
      const connectionKey = this.connectionKey()
      if (expectedConnectionKey !== undefined && expectedConnectionKey !== connectionKey) throw new Error('Enterprise account changed.')
      const accessToken = await this.ensureAccess(epoch)
      const base = this.session?.base
      if (!base || !this.snapshot().connected || this.epoch !== epoch) throw new Error('Enterprise login required.')
      const { endpoint } = await resolveEnterpriseEndpoint(base, path, this.options.allowInsecureLoopback,
        this.platformRequestOptions().allowInsecurePrivateHttp)
      if (endpoint.origin !== new URL(base).origin) throw new Error('Invalid enterprise cloud endpoint.')
      if (this.epoch !== epoch || this.connectionKey() !== connectionKey) throw new Error('Enterprise account changed.')
      const controller = new AbortController()
      this.chatControllers.add(controller)
      try {
        const response = await createEnterpriseFetch(this.options.fetchImpl)(endpoint.toString(), {
          ...init, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
          headers: { authorization: `Bearer ${accessToken}` }
        })
        if (this.epoch !== epoch || this.connectionKey() !== connectionKey) {
          await response.body?.cancel()
          throw new Error('Enterprise account changed.')
        }
        // Pull one chunk at a time; bounded consumers can cancel before a
        // large source response is buffered in the privileged process.
        const reader = response.body?.getReader()
        const owner = this
        if (!reader) this.chatControllers.delete(controller)
        const stream = reader ? new ReadableStream<Uint8Array>({
          async pull(sink) {
            try {
              const chunk = await reader.read()
              if (owner.epoch !== epoch) throw new Error('Enterprise account changed.')
              if (chunk.done) { sink.close(); owner.chatControllers.delete(controller); reader.releaseLock() }
              else sink.enqueue(chunk.value)
            } catch (error) {
              sink.error(error)
              owner.chatControllers.delete(controller)
              await reader.cancel().catch(() => undefined)
            }
          },
          async cancel() {
            controller.abort()
            owner.chatControllers.delete(controller)
            await reader.cancel().catch(() => undefined)
          }
        }) : null
        return { response: new Response(stream, { status: response.status, headers: response.headers }), base, connectionKey }
      } catch (error) {
        this.chatControllers.delete(controller)
        throw error
      }
    }, this.options.cloudRoot, this.options.confirmCloudEffect)
    return this.cloudService.request(input)
  }

  async verifyWorkbenchArtifact(input: unknown): Promise<{ ok: boolean, stage?: string, error?: string }> {
    const result = await this.transferWorkbenchArtifact(input, false)
    if (result.path) await discardWorkbenchArtifact(result.path)
    return result.ok ? { ok: true } : { ok: false, stage: result.stage, error: result.error }
  }

  async materializeWorkbenchArtifact(input: unknown): Promise<{ ok: boolean, path?: string, ticket?: string, connectionKey?: string, stage?: string, error?: string }> {
    const result = await this.transferWorkbenchArtifact(input, true)
    if (!result.ok || !result.path) {
      if (result.path) await discardWorkbenchArtifact(result.path)
      return { ok: false, stage: result.stage, error: result.error }
    }
    const connectionKey = (input as { connectionKey?: unknown }).connectionKey
    if (typeof connectionKey !== 'string' || this.connectionKey() !== connectionKey || !this.snapshot().connected) {
      await discardWorkbenchArtifact(result.path)
      return { ok: false, stage: 'account', error: 'Enterprise account changed.' }
    }
    return { ok: true, path: result.path, ticket: rememberWorkbenchArtifact(result.path, connectionKey), connectionKey }
  }

  async releaseWorkbenchArtifact(input: unknown): Promise<{ ok: true }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: true }
    const value = input as Record<string, unknown>
    if (typeof value.ticket === 'string' && typeof value.connectionKey === 'string') {
      await releaseRetainedWorkbenchArtifact(value.ticket, value.connectionKey)
    }
    return { ok: true }
  }

  private async transferWorkbenchArtifact(input: unknown, retain: boolean): Promise<{ ok: boolean, path?: string, stage?: string, error?: string }> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, stage: 'detail', error: 'Workbench artifact metadata is not verifiable.' }
    }
    const value = input as Record<string, unknown>
    const id = value.id
    const versionId = value.versionId
    const sha256 = value.sha256
    const sizeBytes = value.sizeBytes
    const connectionKey = value.connectionKey
    if (typeof id !== 'string' || typeof versionId !== 'string' || typeof sha256 !== 'string' || typeof connectionKey !== 'string' ||
        !/^[a-f0-9]{32}$/u.test(id) || !/^[a-f0-9]{32}$/u.test(versionId) || !/^[a-f0-9]{64}$/u.test(sha256) ||
        !Number.isSafeInteger(sizeBytes) || (sizeBytes as number) <= 0 || (sizeBytes as number) > WORKBENCH_ARTIFACT_LIMIT) {
      return { ok: false, stage: 'detail', error: 'Workbench artifact metadata is not verifiable.' }
    }
    const epoch = this.epoch
    const assertConnection = () => {
      if (!this.session?.base || !this.snapshot().connected || this.epoch !== epoch || this.connectionKey() !== connectionKey) {
        throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      }
    }
    try {
      assertConnection()
      const accessToken = await this.ensureAccess(epoch)
      assertConnection()
      const base = this.session?.base
      if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      const path = `/api/v1/dsh/market/workbenches/${id}/versions/${versionId}/artifact`
      const { endpoint } = await resolveEnterpriseEndpoint(base, path,
        this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
      const signal = AbortSignal.timeout(120_000)
      const response = await createEnterpriseFetch(this.options.fetchImpl)(endpoint.toString(), {
        method: 'GET',
        signal,
        headers: { authorization: `Bearer ${accessToken}` }
      })
      assertConnection()
      return await verifyWorkbenchArtifactResponse(response, {
        expectedSha256: sha256,
        expectedSize: sizeBytes as number,
        retain,
        signal,
        assertConnection
      })
    } catch (error) {
      const status = Number((error as { status?: number }).status)
      if (status === 409) return { ok: false, stage: 'account', error: 'Enterprise account changed.' }
      return { ok: false, stage: 'download', error: error instanceof Error ? error.message : 'Workbench artifact verification failed.' }
    }
  }

  private async ensureAccess(epoch: number): Promise<string> {
    if (!this.session?.base || !this.session.access_token) {
      throw Object.assign(new Error('Enterprise models are unavailable.'), { status: 409 })
    }
    const contract = await loadEnterpriseContract()
    if (
      this.session.access_expires_at &&
      contract.accessNeedsRefresh(this.session as { access_expires_at: string }, this.now())
    ) {
      await this.refresh()
    }
    if (this.epoch !== epoch || !this.session?.access_token) {
      throw Object.assign(new Error('Enterprise models are unavailable.'), { status: 409 })
    }
    return this.session.access_token
  }

  private handleChatStatus(status: number, text: string, model: string, epoch: number): void {
    let code: string | undefined
    try {
      const payload = JSON.parse(text) as { error?: { code?: string } }
      code = payload.error?.code
    } catch {
      code = undefined
    }
    if (status === 403 && code === 'model_not_allowed') {
      void this.syncCatalog(epoch, { includeUsage: false })
    }
    if (status === 429) {
      void this.syncUsage(epoch, model)
    }
    this.note('chat_upstream', { status })
  }

  private async readUsage(path: string) {
    const contract = await loadEnterpriseContract()
    const usageResult = await requestEnterpriseJson(
      this.options.fetchImpl,
      this.session!.base!,
      path,
      {
        accessToken: this.session!.access_token,
        ...this.platformRequestOptions()
      }
    )
    return contract.parseUsageLenient(usageResult.body)
  }

  private async refreshUsageCatalog(expectedEpoch: number): Promise<void> {
    if (this.epoch !== expectedEpoch || !this.session?.base || !this.session.access_token) return
    const contract = await loadEnterpriseContract()
    try {
      this.usage = await this.readUsage(contract.API_PATHS.usage)
    } catch {
      this.usage = contract.unavailableUsage()
    }
    if (this.epoch !== expectedEpoch) return
    const nextModelUsage = { ...this.modelUsage }
    await Promise.all(this.models.map(async (model) => {
      try {
        const next = await this.readUsage(
          `${contract.API_PATHS.usage}?model=${encodeURIComponent(model.id)}`
        )
        if (next.used !== null || next.limit !== null || !nextModelUsage[model.id]) {
          nextModelUsage[model.id] = next
        }
      } catch {
        if (!nextModelUsage[model.id]) nextModelUsage[model.id] = contract.unavailableUsage()
      }
    }))
    if (this.epoch !== expectedEpoch) return
    this.modelUsage = nextModelUsage
  }

  private async syncUsage(expectedEpoch: number, modelId?: string): Promise<void> {
    if (this.epoch !== expectedEpoch || !this.session?.base || !this.session.access_token) return
    const contract = await loadEnterpriseContract()
    try {
      this.usage = await this.readUsage(contract.API_PATHS.usage)
    } catch {
      this.usage = contract.unavailableUsage()
    }
    if (this.epoch !== expectedEpoch) return
    if (modelId) {
      try {
        this.modelUsage = {
          ...this.modelUsage,
          [modelId]: await this.readUsage(
            `${contract.API_PATHS.usage}?model=${encodeURIComponent(modelId)}`
          )
        }
      } catch {
        // Keep the last known per-model usage.
      }
    }
    if (this.epoch === expectedEpoch) this.publish()
  }

  private writeForwarded(response: ServerResponse, upstream: Response, text: string): void {
    if (response.headersSent) return
    const requestId = sanitizeRequestId(upstream.headers.get('x-request-id') ?? undefined)
    const traceId = safeEnterpriseTraceId(upstream.headers.get('x-trace-id')) ?? enterpriseResponseTrace(upstream)?.traceId
    const contentType = upstream.headers.get('content-type') ?? 'application/json; charset=utf-8'
    response.writeHead(upstream.status, {
      'content-type': contentType,
      'cache-control': 'no-store',
      ...(requestId ? { 'x-request-id': requestId } : {}),
      ...(traceId ? { 'x-trace-id': traceId } : {})
    })
    response.end(text)
  }

  private async boundedResponseText(upstream: Response): Promise<string> {
    if (!upstream.body) return ''
    const reader = upstream.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 2 * 1024 * 1024) throw new Error('Enterprise error response is too large.')
        chunks.push(value)
      }
      return Buffer.concat(chunks).toString('utf8')
    } finally {
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
  }

  private async pipeSse(upstream: Response, response: ServerResponse, signal: AbortSignal, native = false, report: (event: string, details: Omit<EnterpriseServiceNote, 'event'>) => void, callerSignal: AbortSignal, ids?: { requestId: string, traceId: string }, totalSignal?: AbortSignal): Promise<boolean> {
    if (response.headersSent) return false
    const serverRequestId = sanitizeRequestId(upstream.headers.get('x-request-id') ?? undefined)
    const requestId = serverRequestId ?? ids?.requestId
    const traceId = ids?.traceId ?? safeEnterpriseTraceId(upstream.headers.get('x-trace-id')) ?? enterpriseResponseTrace(upstream)?.traceId
    const upstreamTraceId = safeEnterpriseTraceId(upstream.headers.get('x-trace-id'))
    response.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
      'cache-control': 'no-store',
      // A synthetic x-request-id would outrank a real request_id in a later SSE error.
      ...(serverRequestId ? { 'x-request-id': serverRequestId } : {}),
      ...(!serverRequestId && requestId ? { 'x-dsh-client-request-id': requestId } : {}),
      ...(traceId ? { 'x-trace-id': traceId } : {})
    })
    if (!upstream.body) {
      response.end()
      report('chat_finished', { outcome: 'body_eof', phase: 'first_chunk', requestId, traceId, upstreamTraceId, bytes: 0, status: upstream.status })
      return true
    }
    const reader = upstream.body.getReader()
    const stopped = new AbortController()
    const readSignal = AbortSignal.any([signal, stopped.signal])
    let totalBytes = 0
    let settled = false
    let completed = false
    let boundary = true
    let lineBytes = 0
    let previousCR = false
    let stage: EnterpriseServiceNote['phase'] = 'first_chunk'
    // Track only SSE line delimiters, without buffering or decoding sensitive payloads.
    const trackBoundary = (chunk: Uint8Array) => {
      for (const byte of chunk) {
        if (byte === 10 && previousCR) { previousCR = false; continue }
        previousCR = byte === 13
        if (byte === 10 || byte === 13) { boundary = lineBytes === 0; lineBytes = 0 }
        else { lineBytes += 1; boundary = false }
      }
    }
    const cancelReader = () => { void reader.cancel().catch(() => undefined) }
    const fail = (code: string, phase: EnterpriseServiceNote['phase'], timeoutMs?: number, error?: unknown) => {
      if (settled) return
      settled = true
      clearTimeout(idle)
      const errorEventWritten = boundary && !response.destroyed && !response.writableEnded && !callerSignal.aborted
      // This records a write attempt, not proof the remote caller received the event.
      // A partial event cannot safely be followed by a synthetic event: it would corrupt the frame.
      if (errorEventWritten) {
        response.end('event: error\ndata: ' + JSON.stringify({
          error: { code, message: code === 'upstream_timeout' ? 'Enterprise model response timed out.' : 'Enterprise model stream interrupted.' },
          ...(requestId ? { request_id: requestId } : {}), ...(traceId ? { trace_id: traceId } : {})
        }) + '\n\n')
      } else if (!response.writableEnded) response.destroy()
      report('chat_failed', { phase, code, requestId, traceId, upstreamTraceId, bytes: totalBytes, status: upstream.status, errorEventWritten, ...enterpriseNetworkFailure(error) })
      if (timeoutMs !== undefined) report('chat_timeout', { phase, code: phase, timeoutMs, requestId, traceId, bytes: totalBytes, status: upstream.status, errorEventWritten })
      stopped.abort()
      cancelReader()
    }
    let idle = setTimeout(() => fail('upstream_timeout', 'first_chunk', CHAT_FIRST_CHUNK_TIMEOUT_MS), CHAT_FIRST_CHUNK_TIMEOUT_MS)
    const onAbort = () => {
      if (settled) return
      if (!callerSignal.aborted && totalSignal?.aborted && signal.reason === totalSignal.reason) { fail('upstream_timeout', 'total', CHAT_TOTAL_TIMEOUT_MS); return }
      settled = true
      report(callerSignal.aborted ? 'chat_caller_aborted' : 'chat_cancelled', { phase: stage, requestId, traceId, bytes: totalBytes, status: upstream.status })
      stopped.abort()
      cancelReader()
      if (!response.writableEnded) response.destroy()
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      if (signal.aborted) onAbort()
      while (!settled) {
        const { value, done } = await reader.read()
        if (settled) break
        if (done) {
          if (!boundary) fail('network_error', stage)
          else {
            settled = true
            completed = true
            if (!response.writableEnded) response.end()
            report('chat_finished', { outcome: 'body_eof', phase: stage, requestId, traceId, upstreamTraceId, bytes: totalBytes, status: upstream.status })
          }
          break
        }
        clearTimeout(idle)
        stage = 'stream'
        totalBytes += value.byteLength
        if (native && totalBytes > 32 * 1024 * 1024) { fail('invalid_response', stage); break }
        trackBoundary(value)
        idle = setTimeout(() => fail('upstream_timeout', 'stream_idle', CHAT_IDLE_TIMEOUT_MS), CHAT_IDLE_TIMEOUT_MS)
        if (!response.write(Buffer.from(value))) await waitForDrain(response, readSignal)
      }
    } catch (error) {
      if (signal.aborted) onAbort()
      else fail('network_error', stage, undefined, error)
    } finally {
      clearTimeout(idle)
      signal.removeEventListener('abort', onAbort)
      await reader.cancel().catch(() => undefined)
      reader.releaseLock()
    }
    return completed
  }

  private async endSessionKeepingError(phase: EnterprisePhase, error?: unknown): Promise<void> {
    if (error !== undefined) this.rememberRequest(error)
    const message = this.error
    const code = this.errorCode
    const requestId = this.requestId
    await this.clearLocalSession(phase)
    if (this.phase === 'error') return
    this.error = message
    this.errorCode = code
    this.requestId = requestId
    this.publish()
  }

  private async clearLocalSession(phase: EnterprisePhase): Promise<void> {
    this.invalidateAuthSession()
    this.revokeAuditCapability()
    this.epoch += 1
    for (const controller of this.chatControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.chatControllers.clear()
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authenticatedControllers.clear()
    await this.cancelPendingLogin()
    this.session = null
    this.allowPrivateHttpForSession = false
    this.models = []
    this.modelsAvailable = false
    this.usage = undefined
    this.modelUsage = {}
    this.phase = this.options.vault.available ? phase : 'disabled'
    this.clearError()
    try {
      if (this.options.vault.available) {
        const cleared = await this.options.vault.clear()
        this.vaultGeneration = cleared.generation
      }
    } catch {
      this.phase = 'error'
      this.error = 'Enterprise credentials could not be cleared.'
      this.errorCode = undefined
    }
    this.publish()
  }

  private platformRequestOptions() {
    return {
      allowInsecureLoopback: this.options.allowInsecureLoopback,
      allowInsecurePrivateHttp: this.allowPrivateHttpForSession
    }
  }

  private pauseSessionForRelogin(): void {
    this.revokeAuditCapability()
    this.modelsAvailable = false
    this.publish()
  }

  /** Drop optional audit authorization. Callers publish when the snapshot must move. */
  private revokeAuditCapability(): void {
    this.auditFields = []
    this.auditTitleAvailable = false
    this.auditFeedbackAvailable = false
    this.usageTelemetryAvailable = false
  }

  private auditRefreshStillCurrent(generation: number, epoch: number, base: string | undefined, connectionKey: string): boolean {
    if (generation !== this.auditRefreshGeneration || epoch !== this.epoch || base !== this.session?.base) return false
    const currentKey = this.session?.access_token ? this.connectionKey() : ''
    return connectionKey === currentKey
  }

  private async cancelPendingLogin(): Promise<void> {
    this.clearLoginExpiryTimer()
    const pending = this.pendingLogin
    this.pendingLogin = undefined
    if (pending) await pending.callback.close()
  }

  async refreshAuditCapability(): Promise<void> {
    // Keep the previous capability until this request settles. Clearing it first makes
    // in-flight feedback uploads fail with 409 and looks like an account change to the plugin.
    const generation = ++this.auditRefreshGeneration
    const epoch = this.epoch
    const base = this.session?.base
    const connectionKey = this.session?.access_token ? this.connectionKey() : ''
    if (!base || !this.session?.access_token) {
      if (generation === this.auditRefreshGeneration && epoch === this.epoch) {
        this.revokeAuditCapability()
        this.publish()
      }
      return
    }
    try {
      const contract = await loadEnterpriseContract()
      const config = contract.parseConfig((await requestEnterpriseJson(
        this.options.fetchImpl, base, contract.API_PATHS.config, this.platformRequestOptions()
      )).body)
      if (!this.auditRefreshStillCurrent(generation, epoch, base, connectionKey)) return
      this.auditFields = config.enabled ? config.audit_context?.fields ?? [] : []
      this.auditTitleAvailable = config.enabled && config.audit_conversation_title?.version === 1
      this.auditFeedbackAvailable = config.enabled && config.audit_message_feedback?.version === 1
      this.usageTelemetryAvailable = config.enabled && config.usage_telemetry?.version === 1
    } catch {
      // Only optional audit capability is lost; do not replay or reject model calls.
      if (!this.auditRefreshStillCurrent(generation, epoch, base, connectionKey)) return
      this.revokeAuditCapability()
      this.note('audit_capability_unavailable')
    }
    if (this.auditRefreshStillCurrent(generation, epoch, base, connectionKey)) this.publish()
  }

  private scheduleLoginExpiry(epoch: number): void {
    this.clearLoginExpiryTimer()
    const pending = this.pendingLogin
    if (!pending || pending.epoch !== epoch) return
    const delay = Math.max(0, pending.expiresAt - this.now())
    this.loginExpiryTimer = setTimeout(() => {
      void this.expirePendingLoginIfDue()
    }, delay)
    this.loginExpiryTimer.unref?.()
  }

  private clearLoginExpiryTimer(): void {
    if (this.loginExpiryTimer) clearTimeout(this.loginExpiryTimer)
    this.loginExpiryTimer = undefined
  }

  private async expirePendingLoginIfDue(): Promise<void> {
    const pending = this.pendingLogin
    if (!pending || this.phase !== 'authorizing' || pending.expiresAt > this.now()) return
    const epoch = pending.epoch
    await this.enqueueMutation(async () => {
      const current = this.pendingLogin
      if (!current || current.epoch !== epoch || this.phase !== 'authorizing' || current.expiresAt > this.now()) return
      await this.completeLoginLocked(epoch, {
        authId: current.authId ?? '',
        state: current.state,
        error: 'authorization_expired'
      })
    })
  }

  private enqueueMutation<T>(work: () => Promise<T>): Promise<T> {
    const run = this.mutation.then(work, work)
    this.mutation = run.then(() => undefined, () => undefined)
    return run
  }

  private publish(): void {
    // Credential changes are independent of the token-free public signature.
    this.publishMobileAccessAccount()
    const snapshot = this.snapshot()
    const signature = publicStateSignature(snapshot)
    if (signature === this.lastPublicSignature) return
    this.revision += 1
    this.lastPublicSignature = publicStateSignature({ ...snapshot, revision: this.revision })
    const previous = this.lastDiagnosticState
    const current = { phase: snapshot.phase, modelsAvailable: snapshot.modelsAvailable, modelCount: snapshot.models.length }
    if (!previous || previous.phase !== current.phase || previous.modelsAvailable !== current.modelsAvailable || previous.modelCount !== current.modelCount) {
      this.lastDiagnosticState = current
      this.note('enterprise_state_transition', {
        oldPhase: previous?.phase, newPhase: current.phase,
        oldModelsAvailable: previous?.modelsAvailable, newModelsAvailable: current.modelsAvailable,
        oldModelCount: previous?.modelCount, newModelCount: current.modelCount,
        revision: this.revision, requestId: snapshot.requestId, errorCode: snapshot.errorCode
      })
    }
    this.options.onStateChange?.(this.snapshot())
  }

  private clearError(): void {
    this.error = undefined
    this.errorCode = undefined
    this.requestId = undefined
  }

  private rememberRequest(error?: unknown, requestId?: string): void {
    if (error instanceof EnterprisePlatformError) {
      this.error = error.message
      this.errorCode = typeof error.code === 'string' && error.code.length > 0 ? error.code : undefined
      this.requestId = sanitizeRequestId(error.requestId)
      return
    }
    if (error instanceof Error) {
      this.error = error.message
      this.errorCode = undefined
    }
    if (requestId) this.requestId = sanitizeRequestId(requestId)
  }

  private note(event: string, details: Omit<EnterpriseServiceNote, 'event'> = {}): void {
    try {
      this.options.note?.({
      event,
      ...(details.status ? { status: details.status } : {}),
      ...(typeof details.code === 'string' && details.code.length > 0 && details.code.length <= 64 ? { code: details.code } : {}),
      ...(sanitizeRequestId(details.requestId) ? { requestId: sanitizeRequestId(details.requestId) } : {}),
      ...(details.originHash ? { originHash: details.originHash } : {}),
      ...(details.pluginId ? { pluginId: details.pluginId } : {}),
      ...(details.path ? { path: details.path } : {}),
      ...(details.duration !== undefined ? { duration: details.duration } : {}),
      ...(details.protocol ? { protocol: details.protocol } : {}),
      ...(details.model ? { model: details.model } : {}),
      ...(details.timeoutMs !== undefined ? { timeoutMs: details.timeoutMs } : {}),
      ...(safeEnterpriseTraceId(details.upstreamTraceId) ? { upstreamTraceId: safeEnterpriseTraceId(details.upstreamTraceId) } : {}),
      ...(details.outcome === 'body_eof' ? { outcome: details.outcome } : {}),
      ...(safeEnterpriseTraceId(details.traceId) ? { traceId: safeEnterpriseTraceId(details.traceId) } : {}),
      ...(details.networkCode && enterpriseNetworkFailure({ code: details.networkCode }).networkCode ? { networkCode: details.networkCode } : {}),
      ...(Number.isSafeInteger(details.attempt) && (details.attempt ?? 0) > 0 ? { attempt: details.attempt } : {}),
      ...(['response_headers', 'first_chunk', 'stream', 'stream_idle', 'total'].includes(details.phase ?? '') ? { phase: details.phase } : {}),
      ...(typeof details.errorEventWritten === 'boolean' ? { errorEventWritten: details.errorEventWritten } : {}),
      ...(sanitizeRequestId(details.clientRequestId) ? { clientRequestId: sanitizeRequestId(details.clientRequestId) } : {}),
      ...(details.conversationId && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(details.conversationId) ? { conversationId: details.conversationId } : {}),
      ...(['chat', 'compaction', 'session-title'].includes(details.purpose ?? '') ? { purpose: details.purpose } : {}),
      ...(details.bytes !== undefined ? { bytes: details.bytes } : {}),
      ...(details.revision !== undefined ? { revision: details.revision } : {}),
      ...(typeof details.errorCode === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(details.errorCode) ? { errorCode: details.errorCode } : {}),
      ...(details.oldPhase !== undefined ? { oldPhase: details.oldPhase } : {}),
      ...(details.newPhase !== undefined ? { newPhase: details.newPhase } : {}),
      ...(details.oldModelsAvailable !== undefined ? { oldModelsAvailable: details.oldModelsAvailable } : {}),
      ...(details.newModelsAvailable !== undefined ? { newModelsAvailable: details.newModelsAvailable } : {}),
      ...(details.oldModelCount !== undefined ? { oldModelCount: details.oldModelCount } : {}),
      ...(details.newModelCount !== undefined ? { newModelCount: details.newModelCount } : {})
      })
    } catch {
      // Diagnostic sinks must not interrupt state publication or authenticated requests.
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }
}

async function readMarketErrorCode(response: Response): Promise<string | undefined> {
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    if (response.body) {
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
        length += chunk.byteLength
        if (length > 4096) break
        chunks.push(chunk)
      }
    }
  } catch {
    return undefined
  } finally {
    await response.body?.cancel().catch(() => undefined)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { data?: { code?: unknown }, detail?: { code?: unknown } }
    const candidate = parsed.data?.code ?? parsed.detail?.code
    return typeof candidate === 'string' && /^[a-z0-9_]{1,64}$/u.test(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

function publicIdentity(value?: EnterprisePublicIdentity): EnterprisePublicIdentity | undefined {
  if (!value) return undefined
  const identity: EnterprisePublicIdentity = {
    ...(value.avatar === undefined ? {} : { avatar: value.avatar }),
    ...(value.external_id ? { external_id: value.external_id } : {}),
    ...(value.id ? { id: value.id } : {}),
    ...(value.username ? { username: value.username } : {}),
    ...(value.display_name ? { display_name: value.display_name } : {}),
    ...(value.name ? { name: value.name } : {})
  }
  return Object.keys(identity).length > 0 ? identity : undefined
}

function publicStateSignature(state: EnterprisePublicState): string {
  return JSON.stringify({
    connected: state.connected,
    secureStorageAvailable: state.secureStorageAvailable,
    phase: state.phase,
    models: state.models,
    modelsAvailable: state.modelsAvailable,
    audit_context: state.audit_context,
    audit_conversation_title: state.audit_conversation_title,
    auditTitleEpoch: state.auditTitleEpoch,
    audit_message_feedback: state.audit_message_feedback,
    auditFeedbackEpoch: state.auditFeedbackEpoch,
    usage_telemetry: state.usage_telemetry,
    usageTelemetryEpoch: state.usageTelemetryEpoch,
    base: state.base,
    user: state.user,
    tenant: state.tenant,
    usage: state.usage,
    modelUsage: state.modelUsage,
    desktopVersion: state.desktopVersion,
    connectionKey: state.connectionKey,
    sessionExpiresAt: state.sessionExpiresAt,
    error: state.error,
    errorCode: state.errorCode,
    requestId: state.requestId
  })
}

function sanitizeRequestId(value?: string): string | undefined {
  if (!value || !/^[A-Za-z0-9._:-]{1,64}$/u.test(value)) return undefined
  return value
}

function waitForDrain(response: ServerResponse, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      response.off('drain', onDrain)
      response.off('error', onError)
      signal.removeEventListener('abort', onAbort)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onError = (error: Error) => {
      cleanup()
      reject(error)
    }
    const onAbort = () => {
      cleanup()
      reject(signal.reason ?? new Error('aborted'))
    }
    response.once('drain', onDrain)
    response.once('error', onError)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function noteFromError(error: unknown): Omit<EnterpriseServiceNote, 'event'> {
  if (error instanceof EnterprisePlatformError) {
    return {
      ...(error.status ? { status: error.status } : {}),
      ...(sanitizeRequestId(error.requestId) ? { requestId: sanitizeRequestId(error.requestId) } : {}),
      ...(typeof error.code === 'string' && error.code.length > 0 && error.code.length <= 64 ? { code: error.code } : {})
    }
  }
  return {}
}
