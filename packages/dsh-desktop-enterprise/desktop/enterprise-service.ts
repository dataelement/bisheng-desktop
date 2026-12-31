import { createHash } from 'node:crypto'
import { createEnterpriseAppTokenCache, resolveEnterpriseAppAccess } from 'dsh-desktop-enterprise/auth-apps-host'
import { EnterpriseAuthError as AppAuthError } from 'dsh-desktop-enterprise/auth'
import { EnterpriseProfileState, type ProfileRefreshReason } from './profile-state'
import type { MobileAccessAccount } from './shared/mobile-access-account'
import { parseWorkSkillRequest, readSkillBytes } from './work-skills'
import { WorkFiles, workFileRequest } from './work-files'
import { mobileAccessStorePath, readMobileAccessRecord } from './mobile/mobile-access-store'
import { parseWorkResourceRequest, readResourceJson } from './work-resources'
import { parseWorkMcpRequest, sendWorkMcp } from './work-mcp'
import { NativeSessionProbe } from '../native-session.js'
import { businessHeaders, hostedCookie, parseWebSession, type EnterpriseWebSession } from './web-session'
import { parseMarketRequest } from './enterprise-market'
import { parseEnterpriseResponsesPayload } from './enterprise-responses'
import { discardWorkbenchArtifact, rememberWorkbenchArtifact, releaseWorkbenchArtifact as releaseRetainedWorkbenchArtifact, verifyWorkbenchArtifactResponse, WORKBENCH_ARTIFACT_LIMIT } from './workbench-artifact'
import { randomUUID } from 'node:crypto'
import { EnterpriseAuthError, EnterpriseAuthTransport, type EnterpriseAuthState } from './enterprise-auth'
import {
  parseWorkbenchCloudContext, parseWorkbenchCloudEnvelope, workbenchServicePath, WorkbenchSlugCache,
  WORKBENCH_CLOUD_IDLE_TIMEOUT_MS, WORKBENCH_CLOUD_MAX_RESPONSE_BYTES, WORKBENCH_CLOUD_SESSION_MARGIN_MS, WORKBENCH_CLOUD_TOTAL_TIMEOUT_MS,
  resolveCloudAppBySlug, type OwnCloudApp
} from './workbench-cloud'
import { createEnterpriseFetch, enterpriseNetworkFailure, enterpriseResponseTrace, safeEnterpriseTraceId } from './platform-fetch'
import { resolveEnterpriseEndpoint } from './enterprise-request'
import { tmpdir } from 'node:os'
import { rm } from 'node:fs/promises'
import {
  CLOUD_MENU_KEY, CloudPublishError, inspectCloudProject, packCloudProject, publishStateOf,
  readPublishProgress, temporaryArchivePath, validDeploymentIdentity, writePublishProgress, type PublishProgress
} from './cloud-publish'
import { LocalCloudServices, packWorkbenchPackage, resolveStartupCommand } from './cloud-dev'
import { join, resolve as resolvePath } from 'node:path'
import type { ServerResponse } from 'node:http'
import type { AuditContextField } from 'dsh-desktop-enterprise/contract'
import type { DefaultModelState } from 'dsh-desktop-enterprise/default-model'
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
  PasswordLoginError,
  adaptPlatformLogin,
  encryptLoginPassword,
  fetchCredentialFree,
  passwordFailureCode,
  readCaptcha,
  readPlatformEnvelope
} from './password-login'
import {
  ENTERPRISE_CALLBACK_FLOW_TIMEOUT_MS,
  startLoginCallbackServer,
  type EnterpriseLoginCallbackServer,
  type LoginCallbackAccepted
} from './login-callback-server'
import type { EnterpriseFetch } from './platform-fetch'
import { isActivePublishState } from './publish-tracker'
import {
  EnterpriseVaultError,
  type EnterpriseCredentialSession,
  type SecureEnterpriseCredentialVault
} from './secure-credential-vault'

export type EnterprisePhase =
  | 'disabled'
  | 'idle'
  | 'authorizing'
  | 'signingIn'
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
  loginAttempt?: number
  audit_context?: { fields: AuditContextField[] }
  audit_conversation_title?: { version: 1 }
  auditTitleEpoch?: number
  audit_message_feedback?: { version: 1 }
  auditFeedbackEpoch?: number
  usage_telemetry?: { version: 1 }
  usageTelemetryEpoch?: number
  /** Present only when the server declares default_model and /dsh/models carries a valid state. */
  defaultModel?: DefaultModelState
  /** Login epoch a default-model save must be bound to. */
  defaultModelEpoch?: number
  /** The platform declares default_model, even while this account's state has not arrived. */
  defaultModelSupported?: true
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
  userDataPath?: string
  productName?: string
  desktopVersion?: string
  activateDesktop?: () => Promise<void> | void
  vault: SecureEnterpriseCredentialVault
  fetchImpl: EnterpriseFetch
  /** Product lifetime cancellation; it never clears persisted credentials. */
  signal?: AbortSignal
  allowInsecureLoopback: boolean
  note?: (entry: EnterpriseServiceNote) => void
  onStateChange?: (state: EnterprisePublicState) => void
  now?: () => number
  startCallback?: typeof startLoginCallbackServer
}

interface PendingLogin {
  epoch: number
  loginGeneration: number
  authEpoch: number
  base: string
  allowPrivateHttp: boolean
  codeVerifier: string
  state: string
  authId?: string
  expiresAt: number
  callback: EnterpriseLoginCallbackServer
  /** default_model as declared by the config this sign-in started with. */
  defaultModelSupported: boolean
}

// The permission cannot be applied for from the client (plan change 2026-12-11): the employee asks an administrator.
const NEED_PERMISSION_MESSAGE = '当前账号没有「插件和工作台 → 使用云端服务」权限，这次没有提交。请联系企业管理员：在管理后台「系统 → 角色管理」里找到你所在的角色，勾上「插件和工作台 → 使用云端服务」并保存；开通后再试。'

const hasDefaultModelField = (body: unknown): boolean => Boolean(body && typeof body === 'object' && 'default_model' in body)
const DEFAULT_MODEL_RECHECK_MS = 2 * 60_000
const USAGE_BATCH_MS = 200

type Renewal = { catalog: Promise<void> } | undefined
type UsageRead = { promise: Promise<void>, trailing?: Promise<void> }

export class EnterpriseService {
  private mutation: Promise<unknown> = Promise.resolve()
  private readonly profile = new EnterpriseProfileState()
  private profileInFlight: Promise<EnterprisePublicState> | undefined
  private profileReadRevision = 0
  private refreshInFlight: { owner: string, promise: Promise<Renewal> } | undefined
  private epoch = 0
  private loginGeneration = 0
  private activeLoginAttempt: number | undefined
  private candidateBase: string | undefined
  private passwordAbort: AbortController | undefined
  private captchaGeneration = 0
  private captchaAbort: AbortController | undefined
  private captchaKey: { base: string, key: string } | undefined
  private keepaliveRefreshedAt = 0
  private keepaliveCooldownUntil = 0
  private revision = 0
  private phase: EnterprisePhase
  private session: EnterpriseCredentialSession | null = null
  private vaultGeneration = 0
  private models: EnterprisePublicModel[] = []
  private modelsAvailable = false
  private usage: EnterprisePublicUsage | undefined
  private modelUsage: Record<string, EnterprisePublicUsage> = {}
  private readonly usageReads = new Map<string, UsageRead>()
  private readonly pendingUsageModels = new Set<string>()
  private usageTimer?: NodeJS.Timeout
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
  // F009: the cloud workbench channel has its own in-flight set so a logout cuts hosted-service streams too.
  private readonly workbenchCloudTransport = new EnterpriseAuthTransport()
  private readonly workbenchSlugs = new WorkbenchSlugCache(() => this.now())
  // F009 E1: cloud services started for a local trial, keyed by the development package they serve.
  private readonly cloudDev = new LocalCloudServices()
  private readonly nativeProbe = new NativeSessionProbe()
  private nativeSession = false
  private pendingNativeSave?: EnterpriseCredentialSession
  private workbenchWebSession: { connectionKey: string; epoch: number; session?: EnterpriseWebSession; inFlight?: Promise<EnterpriseWebSession> } | undefined
  // F009 F1: every progress record this service writes is announced so the tracker and notifications can follow.
  private readonly cloudPublishListeners = new Set<(event: { path: string; progress: PublishProgress }) => void>()
  private readonly authVersionPrefix = randomUUID()
  private authEpoch = 0
  private authEnabled = false
  private resumeAfterLogin = false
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
  private defaultModelAvailable = false
  // Whether defaultModelAvailable is a config answer for this login (false = not known yet, for
  // example a failed config read at start-up): catalog reads ask again until it is.
  private defaultModelKnown = false
  private defaultModelProbe: { owner: string, present: boolean, retryAt: number } | undefined
  private defaultModel: DefaultModelState | undefined
  // Bumped by every save; a catalog read started before it must not overwrite the saved default.
  private defaultModelGeneration = 0
  // The account the default belongs to; a snapshot never shows one account's default for another.
  private defaultModelKey = ''
  private defaultModelSaves: Promise<unknown> = Promise.resolve()
  // The unversioned list follows request order. The personal setting has its own version.
  private catalogRequestSeq = 0
  private catalogAppliedSeq = 0
  // Conflict GETs share the catalog's request counter but only supersede its default model.
  private defaultModelAppliedSeq = 0

  constructor(private readonly options: EnterpriseServiceOptions) {
    if (options.signal) {
      const lifetime = options.signal
      this.options = {
        ...options,
        fetchImpl: async (input, init) => {
          const signal = init?.signal ? AbortSignal.any([lifetime, init.signal]) : lifetime
          signal.throwIfAborted()
          const response = await options.fetchImpl(input, { ...init, signal })
          signal.throwIfAborted()
          return response
        }
      }
    }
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

  async readState(): Promise<EnterprisePublicState & { sessionVersion: string }> {
    await this.expirePendingLoginIfDue()
    return { ...this.snapshot(), sessionVersion: this.authState().sessionVersion }
  }

  snapshot(): EnterprisePublicState {
    // The platform being authorized has no access to the previous identity or catalog.
    if (!this.authEnabled && (this.phase === 'authorizing' || this.phase === 'refreshing')) {
      return {
        connected: false, phase: this.phase, revision: this.revision, secureStorageAvailable: this.options.vault.available,
        models: [], modelsAvailable: false, desktopVersion: this.options.desktopVersion,
        ...(this.activeLoginAttempt === undefined ? {} : { loginAttempt: this.activeLoginAttempt }),
        ...(this.pendingLogin ? { base: this.pendingLogin.base, loginExpiresAt: new Date(this.pendingLogin.expiresAt).toISOString() } : this.candidateBase ? { base: this.candidateBase } : {})
      }
    }
    const connected = this.authState().connected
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
      ...(connected ? { connectionKey: this.connectionKey() } : {}),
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
      modelsAvailable: connected && this.modelsAvailable,
      ...(this.session?.base ? { base: this.session.base } : this.candidateBase ? { base: this.candidateBase } : {}),
      ...(this.activeLoginAttempt === undefined ? {} : { loginAttempt: this.activeLoginAttempt }),
      ...(connected && this.defaultModelAvailable && this.defaultModel && this.defaultModelKey === this.connectionKey()
        ? { defaultModel: structuredClone(this.defaultModel), defaultModelEpoch: this.epoch } : {}),
      ...(connected && this.defaultModelAvailable ? { defaultModelSupported: true as const } : {}),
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
    this.options.signal?.throwIfAborted()
    if (!this.options.vault.available) return
    try {
      const stored = await this.options.vault.read()
      this.options.signal?.throwIfAborted()
      this.vaultGeneration = stored.generation
      if (!stored.session) return
      this.session = stored.session
      this.authEnabled = true
      const { isInsecurePrivateHttpOrigin } = await import('dsh-desktop-enterprise/deep-link')
      this.allowPrivateHttpForSession = isInsecurePrivateHttpOrigin(stored.session.base ?? '')
      this.phase = 'connected'
      await this.refreshAuditCapability()
      this.options.signal?.throwIfAborted()
      this.clearError()
      this.publish()
      void this.refreshModels(true)
      void this.refreshProfile()
    } catch (error) {
      this.options.signal?.throwIfAborted()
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

  private stopCaptchaRequest(): void {
    this.captchaAbort?.abort()
    this.captchaAbort = undefined
  }

  invalidateCaptcha(): void {
    this.captchaGeneration += 1
    this.captchaKey = undefined
    this.stopCaptchaRequest()
  }

  async loadCaptcha(
    baseValue: string,
    options: { confirmInsecurePrivateHttp?: boolean } = {}
  ): Promise<{ required: boolean, image?: string }> {
    const generation = ++this.captchaGeneration
    this.stopCaptchaRequest()
    const abort = new AbortController()
    this.captchaAbort = abort
    try {
      const inspected = await this.inspectBase(baseValue)
      if (abort.signal.aborted || this.captchaGeneration !== generation) return { required: false }
      if (inspected.insecurePrivateHttp && options.confirmInsecurePrivateHttp !== true) {
        throw Object.assign(new Error('HTTP addresses require explicit confirmation.'), { status: 400 })
      }
      const endpoint = await resolveEnterpriseEndpoint(
        inspected.base, '/api/v1/user/get_captcha', this.options.allowInsecureLoopback,
        options.confirmInsecurePrivateHttp === true
      )
      const response = await fetchCredentialFree(this.options.fetchImpl, endpoint.endpoint.toString(), { signal: abort.signal })
      if (abort.signal.aborted || this.captchaGeneration !== generation) return { required: false }
      if (response.httpStatus < 200 || response.httpStatus >= 300) throw new PasswordLoginError('network')
      const captcha = readCaptcha(response.body)
      if (captcha.state === 'invalid') throw new PasswordLoginError('network')
      if (captcha.state === 'off') {
        this.captchaKey = undefined
        return { required: false }
      }
      this.captchaKey = { base: inspected.base, key: captcha.key }
      return { required: true, image: captcha.image }
    } catch (error) {
      if (abort.signal.aborted || this.captchaGeneration !== generation) return { required: false }
      throw error
    } finally {
      if (this.captchaAbort === abort) this.captchaAbort = undefined
    }
  }

  async passwordLogin(input: {
    base: string
    username: string
    password: string
    captcha?: string
    confirmInsecurePrivateHttp?: boolean
  }): Promise<EnterprisePublicState> {
    const attempt = ++this.loginGeneration
    this.passwordAbort?.abort()
    const abort = new AbortController()
    this.passwordAbort = abort
    return this.enqueueMutation(async () => {
      if (this.loginGeneration !== attempt) return this.snapshot()
      const previousHttp = this.allowPrivateHttpForSession
      try {
        const { isInsecurePrivateHttpOrigin, normalizeEnterpriseServerUrl } = await import('dsh-desktop-enterprise/deep-link')
        const preview = normalizeEnterpriseServerUrl(input.base, { ...this.platformRequestOptions(), allowInsecurePrivateHttp: true })
        if (isInsecurePrivateHttpOrigin(preview) && input.confirmInsecurePrivateHttp !== true) {
          throw Object.assign(new Error('HTTP addresses require explicit confirmation.'), { status: 400 })
        }
        const base = normalizeEnterpriseServerUrl(input.base, {
          ...this.platformRequestOptions(),
          allowInsecurePrivateHttp: input.confirmInsecurePrivateHttp === true
        })
        const username = input.username.trim()
        if (!username || !input.password) throw new PasswordLoginError('password_invalid')
        this.candidateBase = base
        this.activeLoginAttempt = attempt
        this.phase = 'signingIn'
        this.clearError()
        this.publish()
        const contract = await loadEnterpriseContract()
        const allowHttp = input.confirmInsecurePrivateHttp === true
        const configEndpoint = await resolveEnterpriseEndpoint(base, contract.API_PATHS.config, this.options.allowInsecureLoopback, allowHttp)
        const configResponse = await fetchCredentialFree(this.options.fetchImpl, configEndpoint.endpoint.toString(), { signal: abort.signal })
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        if (configResponse.httpStatus < 200 || configResponse.httpStatus >= 300) throw new PasswordLoginError('network')
        const config = contract.parseConfig(configResponse.body)
        if (!config.enabled) throw new PasswordLoginError('auth_unavailable')
        const keyEndpoint = await resolveEnterpriseEndpoint(base, '/api/v1/user/public_key', this.options.allowInsecureLoopback, allowHttp)
        const keyResponse = await fetchCredentialFree(this.options.fetchImpl, keyEndpoint.endpoint.toString(), { signal: abort.signal })
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        const keyEnvelope = readPlatformEnvelope(keyResponse.httpStatus, keyResponse.body)
        const publicKey = keyEnvelope.ok && keyEnvelope.data && typeof keyEnvelope.data === 'object'
          ? (keyEnvelope.data as { public_key?: unknown }).public_key
          : undefined
        if (!keyEnvelope.ok || typeof publicKey !== 'string' || !publicKey.includes('PUBLIC KEY')) {
          throw new PasswordLoginError(keyEnvelope.ok ? 'auth_unavailable' : passwordFailureCode(keyEnvelope.statusCode, keyResponse.httpStatus))
        }
        const encrypted = encryptLoginPassword(publicKey, input.password)
        const loginEndpoint = await resolveEnterpriseEndpoint(base, '/api/v1/auth/login', this.options.allowInsecureLoopback, allowHttp)
        const loginBody: Record<string, string> = {
          user_name: username,
          password: encrypted,
          client_id: 'bisheng-desktop',
          device_label: this.options.productName?.trim() ? this.options.productName : 'BISHENG',
          ...(this.options.desktopVersion ? { client_version: this.options.desktopVersion } : {})
        }
        if (input.captcha && this.captchaKey?.base === base) {
          loginBody.captcha = input.captcha
          loginBody.captcha_key = this.captchaKey.key
        }
        const loginResponse = await fetchCredentialFree(this.options.fetchImpl, loginEndpoint.endpoint.toString(), {
          method: 'POST', body: loginBody, signal: abort.signal
        })
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        const loginEnvelope = readPlatformEnvelope(loginResponse.httpStatus, loginResponse.body)
        if (!loginEnvelope.ok) throw new PasswordLoginError(passwordFailureCode(loginEnvelope.statusCode, loginResponse.httpStatus))
        let token: ReturnType<typeof contract.parseToken>
        try {
          token = contract.parseToken(adaptPlatformLogin(loginEnvelope.data), base, this.now())
        } catch (error) {
          if (error instanceof PasswordLoginError) throw error
          throw new PasswordLoginError('unsupported_session')
        }
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        const committed = await this.commitSession(token as EnterpriseCredentialSession, this.epoch, this.vaultGeneration, 'login')
        // The write has the new account. Cancelling now must not mark that account degraded.
        if (committed !== 'committed') return this.finishStalePasswordAttempt()
        this.advanceLoginEpoch()
        this.revokeAuditCapability()
        this.resetLoginCatalog(config.default_model?.version === 1)
        this.activeLoginAttempt = undefined
        this.invalidateAuthSession()
        this.authEnabled = true
        this.allowPrivateHttpForSession = isInsecurePrivateHttpOrigin(base)
        this.candidateBase = undefined
        this.phase = 'refreshing'
        await this.syncCatalog(this.epoch, { includeUsage: true })
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        void this.refreshProfile()
        this.note('login_committed', { originHash: hashEnterpriseOrigin(base) })
        try {
          await this.options.activateDesktop?.()
        } catch {
          this.note('desktop_activation_failed')
        }
        this.keepaliveRefreshedAt = this.now()
        return this.snapshot()
      } catch (error) {
        if (this.loginGeneration !== attempt) return this.finishStalePasswordAttempt()
        this.candidateBase = undefined
        this.activeLoginAttempt = undefined
        this.allowPrivateHttpForSession = previousHttp
        if (error instanceof PasswordLoginError) {
          this.error = error.code
          this.errorCode = error.code
        } else {
          this.error = 'network'
          this.errorCode = 'network'
        }
        this.restoreHeldSession()
        if (!this.session?.access_token) this.phase = this.options.vault.available ? 'idle' : 'disabled'
        this.publish()
        return this.snapshot()
      } finally {
        if (this.passwordAbort === abort) this.passwordAbort = undefined
      }
    })
  }

  /** Focus and wake refresh. Does not replace ensureAccess on real requests. */
  async refreshIfExpiring(): Promise<EnterprisePublicState> {
    if (this.pendingLogin || this.phase === 'signingIn' || this.phase === 'authorizing' || this.phase === 'reauthRequired' || this.phase === 'disabled') {
      return this.snapshot()
    }
    if (!this.authEnabled || !this.session?.access_token || !this.session.access_expires_at) return this.snapshot()
    const now = this.now()
    if (now < this.keepaliveCooldownUntil) return this.snapshot()
    if (now - this.keepaliveRefreshedAt < 60_000) return this.snapshot()
    const lifetime = this.session.access_lifetime_seconds
    const quarter = typeof lifetime === 'number' && lifetime > 0 ? lifetime * 1000 / 4 : 0
    if (Date.parse(this.session.access_expires_at) - now >= Math.max(60_000, quarter)) return this.snapshot()
    try {
      await this.renewAccess()
      this.keepaliveRefreshedAt = this.now()
      return this.snapshot()
    } catch {
      this.keepaliveCooldownUntil = this.now() + 30_000
      return this.snapshot()
    }
  }

  async startLogin(
    baseValue: string,
    options: { confirmInsecurePrivateHttp?: boolean } = {}
  ): Promise<EnterpriseLoginStartResult> {
    const attempt = ++this.loginGeneration
    this.invalidateAuthSession(true)
    const authEpoch = this.authEpoch
    return this.enqueueMutation(async () => {
      await this.cancelPendingLogin()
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
      this.candidateBase = base
      const allowPrivateHttp = isInsecurePrivateHttpOrigin(base)
      const loginOptions = { ...this.platformRequestOptions(), allowInsecurePrivateHttp: allowPrivateHttp }
      const contract = await loadEnterpriseContract()
      this.pauseSessionForRelogin()
      const config = contract.parseConfig((await requestEnterpriseJson(
        this.options.fetchImpl, base, contract.API_PATHS.config, loginOptions
      )).body)
      if (!config.enabled) throw Object.assign(new Error('Enterprise login is disabled.'), { status: 503 })
      this.advanceLoginEpoch()
      const loginEpoch = this.epoch
      const pkce = contract.createPkceTransaction()
      let expectedAuthId: string | undefined
      const callback = await (this.options.startCallback ?? startLoginCallbackServer)({
        expectedState: pkce.state,
        productName: this.options.productName,
        expectedAuthId: () => expectedAuthId,
        timeoutMs: ENTERPRISE_CALLBACK_FLOW_TIMEOUT_MS,
        onAccepted: (result) => {
          void this.completeLogin(loginEpoch, attempt, result)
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
              ...loginOptions,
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
          loginGeneration: attempt,
          authEpoch,
          base,
          allowPrivateHttp,
          codeVerifier: pkce.codeVerifier,
          state: pkce.state,
          authId: authorization.auth_id,
          expiresAt,
          callback,
          defaultModelSupported: config.default_model?.version === 1
        }
        this.scheduleLoginExpiry(loginEpoch)
        this.phase = 'authorizing'
        this.activeLoginAttempt = attempt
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
        throw error
      }
    }).catch(error => {
      if (this.authEpoch === authEpoch) this.rememberRequest(error)
      this.resumeLoginAccount(authEpoch)
      throw error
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
      await this.completeLoginLocked(pending.epoch, pending.loginGeneration, {
        authId: pending.authId,
        state: pending.state,
        identityTicket: ticket
      })
      return this.snapshot()
    })
  }

  async refresh(): Promise<EnterprisePublicState> {
    // Only an explicit full refresh waits for metadata. Never hold the credential queue on it.
    const renewal = await this.renewAccess(true)
    await renewal?.catalog
    return this.snapshot()
  }

  private async renewAccess(explicit = false): Promise<Renewal> {
    const owner = this.catalogOwner()
    if (this.refreshInFlight?.owner === owner) return this.refreshInFlight.promise
    // Profile and catalog both refresh on restore. Share the renewal, but never queue one
    // for a different login if a sign-in or logout overtook it.
    const token = this.session?.access_token
    const promise = this.enqueueMutation(async () => {
      if (this.catalogOwner() === owner && this.session?.access_token === token) return this.refreshLocked(explicit)
    })
    this.refreshInFlight = { owner, promise }
    try {
      return await promise
    } finally {
      if (this.refreshInFlight?.promise === promise) this.refreshInFlight = undefined
    }
  }

  /** A delayed rejection for an already renewed token can retry without another renewal. */
  private async refreshFor(owner: string, accessToken: string): Promise<boolean> {
    if (this.catalogOwner() !== owner) return false
    if (this.session?.access_token === accessToken) await this.renewAccess()
    return !this.pendingNativeSave && this.catalogOwner() === owner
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

  /** Drop a candidate login without touching an in-flight refresh of the current account. */
  abandonLoginAttempt(): void {
    this.loginGeneration += 1
    this.passwordAbort?.abort()
    this.passwordAbort = undefined
    this.stopCaptchaRequest()
    this.activeLoginAttempt = undefined
    this.finishStalePasswordAttempt()
    this.releaseRefreshingLogin()
  }

  async cancelLogin(): Promise<EnterprisePublicState> {
    // Invalidate a callback even when its token exchange currently owns the queue.
    // Login generation, not the session epoch: a refresh already accepted by the
    // server must still be stored.
    this.loginGeneration += 1
    this.passwordAbort?.abort()
    this.stopCaptchaRequest()
    this.invalidateAuthSession()
    return this.enqueueMutation(async () => {
      await this.cancelPendingLogin()
      this.activeLoginAttempt = undefined
      this.candidateBase = undefined
      this.revokeAuditCapability()
      this.modelsAvailable = false
      this.phase = this.options.vault.available ? 'idle' : 'disabled'
      this.clearError()
      this.publish()
      this.note('login_cancelled')
      return this.snapshot()
    })
  }

  logout(): Promise<EnterprisePublicState> {
    return this.finishLogout(true)
  }

  private async finishLogout(revoke: boolean): Promise<EnterprisePublicState> {
    const pending = this.pendingNativeSave
    this.invalidateAuthSession()
    // Keep the credential for the remote logout, but revoke local views synchronously.
    this.publishPublicState()
    return this.enqueueMutation(async () => {
      const current = pending ?? this.session
      await this.cancelPendingLogin()
      if (revoke && current?.base && (current.access_token || current.refresh_token)) {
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

  async proxyChat(payload: unknown, response: ServerResponse, signal: AbortSignal, requestId?: string): Promise<void> {
    const parsed = parseEnterpriseChatPayload(payload, this.auditFields)
    await this.proxyModel(parsed, response, signal, requestId)
  }

  async proxyResponses(payload: unknown, response: ServerResponse, signal: AbortSignal, requestId?: string): Promise<void> {
    const parsed = parseEnterpriseResponsesPayload(payload, this.auditFields)
    if (parsed.connectionKey !== this.connectionKey()) {
      throw Object.assign(new Error('Enterprise session changed.'), { status: 409 })
    }
    if (!this.models.some((model) => model.id === parsed.model && model.capabilities.responses === true)) {
      throw Object.assign(new Error('Native Responses is unavailable for this model.'), { status: 403 })
    }
    await this.proxyModel(parsed, response, signal, requestId)
  }

  private async proxyModel(parsed: ReturnType<typeof parseEnterpriseChatPayload> | ReturnType<typeof parseEnterpriseResponsesPayload>, response: ServerResponse, signal: AbortSignal, requestId?: string): Promise<void> {
    if (!this.authEnabled || !this.session?.base || !this.session.access_token || !this.modelsAvailable) {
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
      await this.runChat(parsed, response, signal, sessionController.signal, epoch, false, requestId)
    } finally {
      this.chatControllers.delete(sessionController)
      this.chatInFlight -= 1
    }
  }

  async stop(): Promise<void> {
    // Invalidate pending restore/refresh work before awaiting resource cleanup.
    this.epoch += 1
    this.invalidateAuthSession()
    this.revokeAuditCapability()
    await this.cancelPendingLogin()
    for (const controller of this.chatControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.chatControllers.clear()
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authenticatedControllers.clear()
    await this.cloudDev.stopAll().catch(() => undefined)
  }

  private async completeLogin(expectedEpoch: number, expectedAttempt: number, result: LoginCallbackAccepted): Promise<void> {
    await this.enqueueMutation(async () => {
      await this.completeLoginLocked(expectedEpoch, expectedAttempt, result)
    })
  }

  private async completeLoginLocked(expectedEpoch: number, expectedAttempt: number, result: LoginCallbackAccepted): Promise<void> {
    const pending = this.pendingLogin
    if (!pending || pending.epoch !== expectedEpoch || this.epoch !== expectedEpoch) return
    if (pending.loginGeneration !== expectedAttempt || this.loginGeneration !== expectedAttempt) return
    this.clearLoginExpiryTimer()
    this.pendingLogin = undefined
    await pending.callback.close().catch(() => undefined)
    if (result.error || !result.identityTicket) {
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
      this.resumeLoginAccount(pending.authEpoch)
      this.note('login_cancelled')
      return
    }
    this.phase = 'refreshing'
    this.publish()
    let stored = false
    try {
      const contract = await loadEnterpriseContract()
      const token = contract.parseToken(
        (
          await requestEnterpriseJson(this.options.fetchImpl, pending.base, contract.API_PATHS.token, {
            method: 'POST',
            ...this.platformRequestOptions(),
            allowInsecurePrivateHttp: pending.allowPrivateHttp,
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
      if (this.epoch !== expectedEpoch || this.loginGeneration !== expectedAttempt || this.authEpoch !== pending.authEpoch) {
        this.releaseRefreshingLogin()
        return
      }
      const previousSession = this.session
      const committed = await this.commitSession(token as EnterpriseCredentialSession, expectedEpoch, this.vaultGeneration, 'login')
      stored = this.session !== previousSession && Boolean(this.session?.access_token)
      if (committed === 'storageFailed') {
        this.releaseRefreshingLogin()
        return
      }
      // Cancel and logout invalidate the account before their cleanup runs. A stored
      // token from this attempt must not sign that account back in.
      const keepStoredLogin = stored && this.authEpoch === pending.authEpoch
      if (keepStoredLogin) this.allowPrivateHttpForSession = pending.allowPrivateHttp
      if (committed !== 'committed' || this.loginGeneration !== expectedAttempt) {
        if (keepStoredLogin) await this.openStoredLogin()
        else this.releaseRefreshingLogin()
        return
      }
      // Logout changes the account epoch without changing the login generation.
      if (!keepStoredLogin) {
        this.releaseRefreshingLogin()
        return
      }
      this.candidateBase = undefined
      // The previous catalog was hidden while suspended. Discard it only once the replacement
      // credentials are committed, so cancellation restores a consistent session immediately.
      this.resetLoginCatalog(pending.defaultModelSupported)
      this.resumeAfterLogin = false
      this.authEnabled = true
      await this.syncCatalog(expectedEpoch, { includeUsage: true })
      if (this.epoch !== expectedEpoch || this.loginGeneration !== expectedAttempt || this.authEpoch !== pending.authEpoch) {
        if (this.authEpoch !== pending.authEpoch) this.releaseRefreshingLogin()
        else if (this.phase === 'refreshing') {
          this.phase = 'connected'
          this.publish()
        }
        return
      }
      void this.refreshProfile()
      this.note('login_committed', { originHash: hashEnterpriseOrigin(pending.base) })
      try {
        await this.options.activateDesktop?.()
      } catch {
        // A window activation failure must not invalidate a committed login.
        this.note('desktop_activation_failed')
      }
    } catch (error) {
      if (this.epoch !== expectedEpoch || this.loginGeneration !== expectedAttempt) {
        if (stored && this.authEpoch === pending.authEpoch) await this.openStoredLogin()
        else this.releaseRefreshingLogin()
        return
      }
      this.rememberRequest(error)
      this.resumeLoginAccount(pending.authEpoch)
      this.note('login_failed', noteFromError(error))
    }
  }

  private async refreshLocked(explicit = false): Promise<Renewal> {
    this.options.signal?.throwIfAborted()
    if (this.pendingLogin || this.resumeAfterLogin) throw Object.assign(new Error('Enterprise sign-in is in progress.'), { status: 409 })
    if (!this.session?.base || !this.session.refresh_token) {
      throw Object.assign(new Error('No enterprise session is available to refresh.'), { status: 409 })
    }
    if (this.phase === 'disabled' || this.phase === 'reauthRequired') {
      throw Object.assign(new Error(this.error ?? 'Enterprise login is disabled.'), { status: 503 })
    }
    const epoch = this.epoch
    const generation = this.vaultGeneration
    const authEpoch = this.authEpoch
    this.phase = 'refreshing'
    this.clearError()
    this.publish()
    try {
      const contract = await loadEnterpriseContract()
      const token = this.pendingNativeSave ?? contract.parseToken(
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
      if (this.epoch !== epoch) return
      this.options.signal?.throwIfAborted()
      const rotated = token as EnterpriseCredentialSession
      if (this.session.session_id && this.session.session_id !== rotated.session_id ||
          this.session.user?.id && this.session.user.id !== rotated.user?.id ||
          this.session.tenant?.id && this.session.tenant.id !== rotated.tenant?.id) {
        throw new EnterprisePlatformError('Desktop refresh changed identity.', { code: 'invalid_refresh_token', status: 401 })
      }
      const committed = await this.commitSession(rotated, epoch, generation, 'refresh')
      if (committed !== 'committed' || this.authEpoch !== authEpoch) return
      this.keepaliveRefreshedAt = this.now()
      if (!explicit) {
        this.phase = 'connected'
        this.publish()
      }
      // On restore the catalog poll already owns the model and usage reads.
      const catalog = !explicit && this.modelsRefresh?.epoch === epoch
        ? this.refreshAuditCapability()
        : this.syncCatalog(epoch, { includeUsage: true })
      this.note('refresh_committed')
      return { catalog: catalog.catch(error => this.note('catalog_unavailable', noteFromError(error))) }
    } catch (error) {
      this.options.signal?.throwIfAborted()
      if (this.epoch !== epoch) return
      this.rememberRequest(error)
      if (isInvalidRefreshError(error)) {
        await this.endSessionKeepingError('idle')
        this.note('refresh_invalid', noteFromError(error))
        return
      }
      if (isTransientPlatformError(error)) {
        this.phase = this.session ? 'degraded' : 'idle'
        this.modelsAvailable = false
        this.publish()
        this.note('refresh_degraded', noteFromError(error))
        return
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
    expectedGeneration = this.vaultGeneration,
    kind: 'login' | 'refresh' = 'refresh'
  ): Promise<'committed' | 'cancelled' | 'storageFailed'> {
    if (this.epoch !== expectedEpoch) return 'cancelled'
    try {
      const stored = await this.options.vault.replace(expectedGeneration, session)
      // A write that already finished stays on disk. Memory follows it.
      this.vaultGeneration = stored.generation
      this.session = stored.session
      this.pendingNativeSave = undefined
      this.usageReads.clear()
      this.publishMobileAccessAccount()
      this.clearError()
      if (this.epoch !== expectedEpoch) return 'cancelled'
      return 'committed'
    } catch (error) {
      // Rotation can precede the first workspace probe on cold start. Retry only the atomic write.
      if (kind === 'refresh' && (!this.authEnabled || this.epoch !== expectedEpoch || this.vaultGeneration !== expectedGeneration)) return 'cancelled'
      if (kind === 'refresh' && (!(error instanceof EnterpriseVaultError) || error.code === 'unavailable')) {
        this.pendingNativeSave = session
        this.phase = 'degraded'
        this.error = this.errorCode = 'storage_failed'
        this.publish()
        this.note('vault_write_failed')
        return 'storageFailed'
      }
      if (kind === 'login' && this.session?.access_token && this.session.refresh_token) {
        this.resumeAfterLogin = false
        this.candidateBase = undefined
        this.activeLoginAttempt = undefined
        this.error = 'storage_failed'
        this.errorCode = 'storage_failed'
        this.restoreHeldSession()
        this.publish()
        this.note('vault_write_failed')
        return 'storageFailed'
      }
      this.clearSessionAuthorization()
      this.session = null
      this.revokeAuditCapability()
      this.allowPrivateHttpForSession = false
      this.models = []
      this.modelsAvailable = false
      this.defaultModelAvailable = false
      this.defaultModelKnown = false
      this.defaultModel = undefined
      this.usage = undefined
      this.modelUsage = {}
      this.phase = 'reauthRequired'
      this.error = 'storage_failed'
      this.errorCode = 'storage_failed'
      this.publish()
      try {
        if (error instanceof EnterpriseVaultError && error.code === 'stale') {
          // A competing login owns the new generation. Never erase its credentials.
          this.vaultGeneration = (await this.options.vault.read()).generation
        } else if (this.options.vault.available) {
          const cleared = await this.options.vault.clear()
          this.vaultGeneration = cleared.generation
        }
      } catch {
        // Isolation of the previous vault is best-effort.
      }
      this.note('vault_write_failed')
      return 'storageFailed'
    }
  }

  /**
   * Process a reply for the current login. Only the newest catalog can replace models and usage,
   * but even an earlier request can carry a higher personal setting version.
   */
  private applyCatalog(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, body: unknown, ownerKey: string,
    seq: number, generation: number, seedUsage: boolean): boolean {
    const parsedModels = contract.parseModelCatalog(body)
    if (!parsedModels) throw new EnterprisePlatformError('Enterprise model catalog is invalid.', { status: 502 })
    this.applyDefaultRead(contract, this.nextDefaultModel(contract, body, ownerKey), ownerKey, seq, generation)
    if (seq < this.catalogAppliedSeq) return false
    this.catalogAppliedSeq = seq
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
    if (seedUsage) {
      const seededUsage: Record<string, EnterprisePublicUsage> = {}
      for (const model of parsedModels) {
        if (model.usage) seededUsage[model.id] = model.usage
      }
      if (Object.keys(seededUsage).length > 0) {
        this.modelUsage = { ...this.modelUsage, ...seededUsage }
      }
    }
    return true
  }

  private async syncCatalog(expectedEpoch: number, options: { includeUsage: boolean }): Promise<void> {
    if (this.epoch !== expectedEpoch || !this.session?.base || !this.session.access_token) return
    const owner = this.catalogOwner()
    const session = this.session
    const current = () => !this.pendingNativeSave && this.session === session && this.catalogOwner() === owner
    const contract = await loadEnterpriseContract()
    if (!current()) return
    await this.refreshAuditCapability()
    if (!current()) return
    const defaultModelGeneration = this.defaultModelGeneration
    const ownerKey = this.connectionKey()
    const seq = ++this.catalogRequestSeq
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
      if (!current()) return
      if (this.applyCatalog(contract, modelsResult.body, ownerKey, seq, defaultModelGeneration, true)) {
        this.rememberRequest(undefined, modelsResult.requestId)
      }
      this.publish()
    } catch (error) {
      if (!current()) return
      if (seq >= this.catalogAppliedSeq) {
        this.rememberRequest(error)
        this.phase = 'degraded'
      }
    }
    if (options.includeUsage) await this.refreshUsageCatalog(expectedEpoch)
    if (!current()) return
    if (this.phase === 'refreshing') this.phase = 'connected'
    this.publish()
  }

  private async tickModels(accessRetried = false): Promise<void> {
    if (!this.session?.base || !this.session.access_token) return
    // The pending login is consumed before exchanging its ticket. Authorization remains suspended
    // through that interval, even when the public phase has already advanced to refreshing.
    if (!this.authEnabled || this.phase === 'authorizing' || this.pendingLogin) return
    const epoch = this.epoch
    // Every outcome of this read, success or failure, applies only to the login it was made for.
    const owner = this.catalogOwner()
    const ownerKey = this.connectionKey()
    let seq = Number.MAX_SAFE_INTEGER
    let accessToken = this.session.access_token
    try {
      const contract = await loadEnterpriseContract()
      if (this.pendingNativeSave || contract.accessNeedsRefresh(this.session as { access_expires_at: string }, this.now())) {
        if (!await this.refreshFor(owner, accessToken)) return
        if (this.epoch !== epoch || this.catalogOwner() !== owner || !this.session?.access_token) return
        accessToken = this.session.access_token
      }
      const defaultModelGeneration = this.defaultModelGeneration
      seq = ++this.catalogRequestSeq
      const modelsResult = await requestEnterpriseJson(
        this.options.fetchImpl,
        this.session.base,
        contract.API_PATHS.models,
        {
          accessToken,
          ...this.platformRequestOptions()
        }
      )
      if (this.catalogOwner() !== owner) return
      if (seq >= this.catalogAppliedSeq) await this.checkDefaultModelCapability(contract, owner, hasDefaultModelField(modelsResult.body))
      // Applied only for the login and credentials it was read with.
      if (this.epoch !== epoch || this.catalogOwner() !== owner) return
      if (this.applyCatalog(contract, modelsResult.body, ownerKey, seq, defaultModelGeneration, false)) {
        if (this.phase === 'degraded') this.phase = 'connected'
        this.clearError()
      }
      this.publish()
    } catch (error) {
      if (this.epoch !== epoch || this.catalogOwner() !== owner || seq < this.catalogAppliedSeq) return
      if (!accessRetried && error instanceof EnterprisePlatformError && error.code === 'invalid_access_token') {
        try {
          if (!await this.refreshFor(owner, accessToken)) return
        } catch {
          return
        }
        if (this.epoch !== epoch || this.catalogOwner() !== owner || !this.session?.access_token) return
        await this.tickModels(true)
        return
      }
      if (isInvalidRefreshError(error)) {
        await this.enqueueMutation(async () => {
          // The queue may have switched accounts meanwhile: never sign out the next one.
          if (this.epoch === epoch && this.catalogOwner() === owner) await this.endSessionKeepingError('idle', error)
        })
        return
      }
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
    clientRequestId: string = randomUUID(),
    logicalTraceId?: string
  ): Promise<void> {
    if (this.epoch !== epoch) throw enterpriseSessionChangedAbortReason()
    const owner = this.catalogOwner()
    const accessToken = await this.ensureAccess(epoch)
    const contract = await loadEnterpriseContract()
    if (this.catalogOwner() !== owner) throw enterpriseSessionChangedAbortReason()
    const totalController = new AbortController()
    const totalTimer = setTimeout(() => totalController.abort(Object.assign(new Error('Enterprise model response timed out.'), { code: 'upstream_timeout' })), CHAT_TOTAL_TIMEOUT_MS)
    const headerController = new AbortController()
    const startedAt = Date.now()
    const protocol = 'protocol' in parsed ? 'responses' : 'chat_completions'
    const model = /^[A-Za-z0-9._:-]{1,128}$/.test(parsed.model) ? parsed.model : undefined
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
        if (completed && this.catalogOwner() === owner) this.queueUsage(epoch, parsed.model)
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
      if (!await this.refreshFor(owner, accessToken)) throw enterpriseSessionChangedAbortReason()
      if (this.session?.access_token === accessToken) {
        throw new EnterprisePlatformError('Enterprise credential renewal failed.', { status: 503 })
      }
    } catch (error) {
      // Concurrent chats may share this refresh rejection. Correlate each trace in its own note.
      report('chat_failed', noteFromError(error))
      throw error
    }
    if (this.epoch !== epoch) throw enterpriseSessionChangedAbortReason()
    return this.runChat(parsed, response, callerSignal, sessionSignal, epoch, true, randomUUID(), traceId)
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

  private invalidateAuthSession(forLogin = false): void {
    this.resumeAfterLogin = forLogin && (this.resumeAfterLogin || this.authState().connected)
    // Hand off the latest still-authorized cleanup credential before hiding it.
    // The getter remains authoritative: expired or already-revoked sessions emit {}.
    this.publishMobileAccessAccount()
    this.authEpoch += 1
    this.auditRefreshGeneration += 1
    clearTimeout(this.usageTimer)
    this.usageTimer = undefined
    this.pendingUsageModels.clear()
    this.usageReads.clear()
    this.profile.clear()
    this.profileInFlight = undefined
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authEnabled = false
    this.appTokenCache.clear()
    this.authTransport.invalidate()
    this.workbenchCloudTransport.invalidate()
    this.workbenchSlugs.clear()
    this.nativeProbe.clear()
    this.nativeSession = false
    this.pendingNativeSave = undefined
    this.workbenchWebSession = undefined
    this.publishMobileAccessAccount()
  }

  revokeAuthPlugin(plugin: { pluginId: string; instanceId: string }): void {
    this.appTokenCache.clearPlugin(plugin)
  }

  /**
   * F009 A1: a workbench package calls the hosted service of its own cloud workbench
   * as the signed-in employee. The main process resolves the slug from the package
   * name, attaches the employee's web session and streams the answer back.
   */
  async workbenchCloud(input: unknown, signal: AbortSignal): Promise<Response> {
    const envelope = parseWorkbenchCloudEnvelope(input)
    const epoch = this.epoch
    const assertAccount = () => {
      if (!this.authState().connected || !this.snapshot().connected) throw new EnterpriseAuthError('not_connected', 401)
      if (this.epoch !== epoch || this.connectionKey() !== envelope.connectionKey) throw new EnterpriseAuthError('session_changed', 409)
    }
    assertAccount()
    const sessionVersion = this.authState().sessionVersion
    const assertSession = (version: string) => {
      if (version !== sessionVersion) throw new EnterpriseAuthError('session_changed', 409)
      assertAccount()
    }
    const plugin = { pluginId: `workbench:${envelope.packageName}`, instanceId: envelope.packageName }
    let freshSession = false
    let native: EnterpriseWebSession | undefined
    return this.workbenchCloudTransport.request(plugin, { ...envelope.request, sessionVersion }, signal, {
      assertSession,
      access: async request => {
        // E1: a package installed by a local trial talks to the service this Desktop started, with the identity headers the entrance would inject.
        const trial = this.cloudDev.lookup(envelope.packageName)
        if (trial) {
          const path = workbenchServicePath(trial.slug, request.path).slice(`/apps/${trial.slug}`.length)
          const user = this.session?.user
          const name = user?.display_name || user?.name || user?.username || ''
          const headers: Record<string, string> = {
            'x-bisheng-user-id': String(user?.id ?? ''), 'x-bisheng-user-name': encodeURIComponent(name),
            'x-bisheng-subject-kind': 'human', 'x-bisheng-access-level': 'owner', 'x-bisheng-app-id': `dev:${trial.slug}`, 'x-bisheng-request-id': randomUUID()
          }
          if (this.session?.tenant?.id) headers['x-bisheng-tenant-id'] = String(this.session.tenant.id)
          if (trial.accessToken) headers['x-bisheng-access-token'] = trial.accessToken
          return { endpoint: new URL(path, `${trial.url}/`).toString(), accessToken: '', headers }
        }
        const slug = await this.workbenchSlugs.resolve(envelope.connectionKey, envelope.packageName, {
          page: (page, size) => this.listEnterpriseWorkbenches(epoch, envelope.connectionKey, page, size, signal)
        })
        assertAccount()
        const path = workbenchServicePath(slug, request.path)
        const session = native ?? await this.workbenchSession(epoch, envelope.connectionKey, freshSession)
        if (session.native) native = session
        assertAccount()
        const { endpoint } = await resolveEnterpriseEndpoint(session.base, path,
          this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
        if (endpoint.origin !== new URL(session.base).origin) throw new EnterpriseAuthError('invalid_request', 400)
        // Only the entrance sees the platform cookies. Never inject a native Bearer into a hosted application.
        return { endpoint: endpoint.toString(), accessToken: session.native ? '' : session.cookie, headers: { cookie: hostedCookie(session) } }
      },
      // "Sign in again" from the entrance: the web session expired early or was revoked. The transport retries once; exchange afresh for it.
      refresh: async request => {
        if (!native) { freshSession = true; return }
        if (request.method !== 'GET' && request.method !== 'HEAD') throw new EnterpriseAuthError('authorization_denied', 401)
        const fresh = await this.webSession(envelope.connectionKey, native)
        if (fresh.cookie === native.cookie) throw new EnterpriseAuthError('authorization_denied', 401)
        native = fresh
      },
      fetch: this.options.fetchImpl,
      audit: entry => this.note('workbench_cloud_request', entry),
      limits: {
        totalTimeoutMs: WORKBENCH_CLOUD_TOTAL_TIMEOUT_MS,
        idleTimeoutMs: WORKBENCH_CLOUD_IDLE_TIMEOUT_MS,
        maxResponseBytes: WORKBENCH_CLOUD_MAX_RESPONSE_BYTES
      }
    })
  }

  onCloudPublish(listener: (event: { path: string; progress: PublishProgress }) => void): () => void {
    this.cloudPublishListeners.add(listener)
    return () => { this.cloudPublishListeners.delete(listener) }
  }

  private async recordPublishProgress(path: string, progress: PublishProgress): Promise<void> {
    await writePublishProgress(path, progress)
    for (const listener of this.cloudPublishListeners) {
      try { listener({ path, progress }) } catch { /* a listener must not break the publish */ }
    }
  }

  /**
   * F009 C1: the publish tool's actions. The confirmation already happened in the
   * conversation (owner plugin); this side reads the project, packs it, submits as
   * the employee and keeps `.bisheng/desktop-publish.json` current.
   */
  async cloudPublish(input: unknown, signal?: AbortSignal): Promise<unknown> {
    const invalid = (message: string) => new CloudPublishError(message, 'invalid_request', 400)
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Invalid cloud publish request.')
    const request = input as Record<string, unknown>
    const keys = ['action', 'connectionKey', 'path', 'notes', 'ticket', 'application', 'rebaseOnline', 'startup']
    if (Object.keys(request).some(key => !keys.includes(key)) || typeof request.connectionKey !== 'string' || !request.connectionKey) throw invalid('Invalid cloud publish request.')
    const action = request.action
    if (!['guide', 'inspect', 'publish', 'status', 'try', 'tryInstalled', 'stopTry', 'claimTry', 'trials'].includes(String(action))) throw invalid('Unsupported cloud publish action.')
    if (request.notes !== undefined && (typeof request.notes !== 'string' || request.notes.length > 2000)) throw invalid('The release note must be a short text.')
    if (request.startup !== undefined && typeof request.startup !== 'boolean') throw invalid('Invalid cloud publish request.')
    const connectionKey = request.connectionKey
    const epoch = this.epoch
    const assertCurrent = () => {
      if (!this.snapshot().connected || this.connectionKey() !== connectionKey || this.epoch !== epoch) {
        throw new CloudPublishError('Enterprise account changed.', 'session_changed', 409)
      }
      signal?.throwIfAborted()
    }
    assertCurrent()
    const base = this.session?.base
    if (!base) throw new CloudPublishError('Enterprise login required.', 'not_connected', 401)
    const options = this.platformRequestOptions()
    const fetchEnterprise = createEnterpriseFetch(this.options.fetchImpl)
    const endpointOf = async (path: string) => {
      const { endpoint } = await resolveEnterpriseEndpoint(base, path, this.options.allowInsecureLoopback, options.allowInsecurePrivateHttp)
      return endpoint.toString()
    }
    // The body is read after the headers, and the account may change or the caller cancel meanwhile:
    // a cancelled or timed-out read surfaces as such, an unparsable body is just an empty one, and the
    // session is checked again once the body is in hand so nothing is decided on a stale account's answer.
    const readJson = async (response: Response): Promise<Record<string, unknown>> => {
      let body: Record<string, unknown>
      try {
        const parsed: unknown = await response.json()
        body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}
      } catch (error) {
        if (signal?.aborted || (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))) throw error
        body = {}
      }
      assertCurrent()
      return body
    }
    const bearerJson = async (path: string, init: RequestInit = {}) => {
      const accessToken = await this.ensureAccess(epoch)
      assertCurrent()
      const response = await fetchEnterprise(await endpointOf(path), {
        ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
        headers: { accept: 'application/json', 'x-request-id': randomUUID(), ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${accessToken}` }
      })
      assertCurrent()
      return { status: response.status, body: await readJson(response) }
    }
    // Approval-center routes take the employee's web login, the same session the cloud channel uses.
    const webJson = async (path: string, body?: unknown) => {
      const session = await this.workbenchSession(epoch, connectionKey, false)
      assertCurrent()
      const response = await this.businessRequest(session, await endpointOf(path), {
        method: body === undefined ? 'GET' : 'POST', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
        headers: { accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      })
      assertCurrent()
      return { status: response.status, body: await readJson(response) }
    }
    const envelopeData = (answer: { status: number; body: Record<string, unknown> }, what: string) => {
      const body = answer.body
      if (answer.status === 200 && body.status_code === 200 && body.data && typeof body.data === 'object') return body.data as Record<string, unknown>
      const error = body.error && typeof body.error === 'object' ? body.error as Record<string, unknown> : undefined
      const code = typeof body.status_code === 'number' && body.status_code !== 200 ? String(body.status_code) : typeof error?.code === 'string' ? error.code : `http_${answer.status}`
      const message = typeof body.status_message === 'string' ? body.status_message : typeof error?.message === 'string' ? error.message : `${what} failed (${answer.status}).`
      throw new CloudPublishError(message, code, answer.status >= 400 ? answer.status : 400)
    }
    const now = () => new Date(this.now()).toISOString()
    const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
    const platformError = (error: unknown): CloudPublishError => error instanceof CloudPublishError ? error
      : error instanceof EnterpriseAuthError ? new CloudPublishError(error.message, error.code, error.status)
      : new CloudPublishError(error instanceof Error ? error.message : 'Cloud publish failed.', 'request_failed', 502)

    if (action === 'guide') {
      const response = await fetchEnterprise(await endpointOf('/api/v1/dev-toolkit/cloud-workbench-guide.md'), {
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000), headers: { accept: 'text/markdown, text/plain' }
      })
      assertCurrent()
      const markdown = await response.text()
      if (!response.ok || !/^(?:text\/markdown|text\/plain)(?:;|$)/iu.test(response.headers.get('content-type') || '') || !markdown.trim()) {
        throw new CloudPublishError(`The cloud workbench guide is not available on this server (HTTP ${response.status}).`, 'guide_unavailable', 502)
      }
      if (Buffer.byteLength(markdown) > 2 * 1024 * 1024) throw new CloudPublishError('The cloud workbench guide is too large.', 'guide_unavailable', 502)
      const version = /^版本：\s*(.+?)\s*$/mu.exec(markdown)?.[1] ?? /^Version:\s*(.+?)\s*$/mu.exec(markdown)?.[1] ?? null
      this.note('cloud_guide_read', { status: response.status })
      return { url: await endpointOf('/api/v1/dev-toolkit/cloud-workbench-guide.md'), version, markdown, sha256: createHash('sha256').update(markdown).digest('hex') }
    }
    if (action === 'claimTry') {
      const payload = this.cloudDev.claim(request.ticket)
      if (!payload) throw new CloudPublishError('The local trial ticket is unknown or expired.', 'invalid_ticket', 404)
      return payload
    }
    if (action === 'trials') {
      // The Harness forgets which packages came from a local trial when it restarts (a replaced
      // package needs exactly that restart); the services this Desktop still runs are the truth.
      return { trials: this.cloudDev.list().map(item => ({ packageName: item.packageName, slug: item.slug, projectPath: item.projectPath, localUrl: item.url })) }
    }
    const project = await inspectCloudProject(request.path)
    assertCurrent()
    // Only a record made against this server says anything about the application here.
    const storedRecord = await readPublishProgress(project.path).catch(() => null)
    const previousRecord = storedRecord && storedRecord.server === base ? storedRecord : null
    // F009: a project without a local publish record may still be the employee's own, already
    // published cloud workbench (a fresh checkout, a copy made by the Agent); the platform refuses a
    // second application under the same slug, so publishing must address the existing one.
    // Also consulted when the record names the application but not the deployment the online
    // version came from (a failed attempt leaves it that way): the base version then comes from the catalog.
    const existing = (action === 'inspect' || action === 'publish') && typeof project.manifest.slug === 'string'
      && (!previousRecord?.appId || !validDeploymentIdentity(previousRecord.deploymentId))
      ? await this.findCloudAppBySlug(epoch, connectionKey, project.manifest.slug, signal ?? new AbortController().signal)
      : undefined
    if (action === 'inspect') {
      // A trial's confirmation box shows exactly what would execute; resolve it here, before anything runs. Only a
      // trial asks (`startup: true`): resolving runs candidate interpreters, which a publish or status has no use for.
      const cwd = resolvePath(project.path, project.manifest.service)
      const startup = request.startup === true
        ? await resolveStartupCommand(project.manifest.runtime, cwd, { manifestCommand: project.startupCommand, env: process.env, ...(signal ? { signal } : {}) })
          .then(found => ({ ...found, cwd }))
          .catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error), ...(error instanceof CloudPublishError ? { code: error.code } : {}), cwd }))
        : undefined
      return { project, server: base, connectionKey, localTrial: this.cloudDev.forProject(project.path) ?? null, existing: existing ?? null, ...(startup ? { startup } : {}) }
    }
    if (action === 'stopTry') {
      const running = this.cloudDev.forProject(project.path)
      if (running) await this.cloudDev.stop(running.packageName)
      return { state: 'stopped', wasRunning: Boolean(running) }
    }
    if (action === 'try' || action === 'tryInstalled') {
      if (!project.packageName || !project.packageVersion) throw new CloudPublishError('The workbench package.json needs a name and a version.', 'invalid_project')
      const trialProgress = (state: string, extra: Record<string, unknown> = {}): PublishProgress => ({
        action: 'try', state, stage: null, approvers: [], server: base, slug: project.manifest.slug, packageVersion: project.packageVersion, packageName: project.packageName,
        application: null, rejectReason: null, failure: null, ...extra, updatedAt: now()
      })
      if (action === 'tryInstalled') {
        const running = this.cloudDev.forProject(project.path)
        const application = typeof request.application === 'string' ? request.application : null
        const saved = trialProgress('installed', { application, ...(running ? { localUrl: running.url, logs: running.logPath } : {}) })
        await this.recordPublishProgress(project.path, saved)
        this.note('cloud_trial_installed', { code: application ?? undefined })
        return saved
      }
      // try: a development credential when the manifest declares platform capabilities (F006), then the service, then the package.
      let credentialEnv: Record<string, string> = {}
      let accessToken: string | undefined
      const declared = project.capabilities && Object.values(project.capabilities).some(value => Array.isArray(value) && value.length > 0)
      if (declared) {
        const answer = await bearerJson('/api/v1/dsh/apps/dev-credential', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug: project.manifest.slug ?? 'dev', capabilities: project.capabilities })
        })
        const code = typeof answer.body.status_code === 'number' && answer.body.status_code !== 200 ? answer.body.status_code
          : answer.body.error && typeof answer.body.error === 'object' ? (answer.body.error as Record<string, unknown>).code : undefined
        // A 5xx carrying the code is the platform failing, not a judged refusal: envelopeData reports it as a failure.
        if ((code === 16234 || code === 'cloud_workbench_permission') && answer.status < 500) {
          await writePublishProgress(project.path, trialProgress('need_permission'))
          return { state: 'need_permission', menuKey: CLOUD_MENU_KEY, server: base, message: NEED_PERMISSION_MESSAGE }
        }
        const data = envelopeData(answer, 'Development credential')
        credentialEnv = Object.fromEntries(Object.entries(record(data.env)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
        if (typeof data.access_token === 'string') accessToken = data.access_token
        this.note('cloud_dev_credential_issued', { status: answer.status })
      }
      let service
      try {
        service = await this.cloudDev.start(project, { packageName: project.packageName, credentialEnv, ...(accessToken ? { accessToken } : {}) })
      } catch (error) {
        const failure = platformError(error)
        // The record file (often committed with the project) keeps the first line only; the log tail — the service's own
        // output, which may echo whatever the project put in its environment — goes back to the Agent and nowhere else.
        await writePublishProgress(project.path, trialProgress('failed', { failure: { code: failure.code, message: failure.message.split('\n')[0] ?? failure.message } }))
        // The log of this very start, when there was one (a missing Python or a busy port fails before any log exists).
        const logs = error && typeof error === 'object' && typeof (error as { logPath?: unknown }).logPath === 'string' ? (error as { logPath: string }).logPath : undefined
        return { state: 'failed', reason: failure.code, message: failure.message, ...(logs ? { logs } : {}) }
      }
      assertCurrent()
      const packed = await packWorkbenchPackage(project)
      const payload = { packageName: packed.name, version: packed.version, spec: packed.spec, projectPath: project.path, localUrl: service.url, logs: service.logPath }
      this.note('cloud_trial_started', { code: service.command.source })
      return { state: 'started', ...payload, ticket: this.cloudDev.mint(payload), port: service.port }
    }
    // A record made against another server says nothing about this one: no application, no base, no deployment to follow.
    const stored = await readPublishProgress(project.path)
    const previous = stored && stored.server === base ? stored : null
    const progress = (state: string, extra: Partial<PublishProgress> = {}): PublishProgress => ({
      action: 'publish', state, stage: null, approvers: [], server: base, slug: project.manifest.slug, packageVersion: project.packageVersion, packageName: project.packageName,
      ...(previous?.appId ? { appId: previous.appId } : {}), application: null, rejectReason: null, failure: null, ...extra, updatedAt: now()
    })
    const readStatus = async (appId: string, deploymentId: string) => {
      const data = envelopeData(await bearerJson(`/api/v1/dsh/apps/${appId}/deployments/${deploymentId}`), 'Deployment status')
      return { data, mapped: publishStateOf(data) }
    }
    if (action === 'status') {
      if (!previous) return { state: 'none', server: base, slug: project.manifest.slug, packageVersion: project.packageVersion }
      if (previous.action === 'apply' && Number.isSafeInteger(previous.instanceId)) {
        try {
          const detail = envelopeData(await webJson(`/api/v1/approval/instances/${previous.instanceId}`), 'Approval status')
          const status = typeof detail.status === 'string' ? detail.status : 'pending'
          const state = status === 'pending' ? 'pending' : ['approved', 'executing', 'executed'].includes(status) ? 'approved' : status === 'rejected' ? 'rejected' : ['withdrawn', 'cancelled'].includes(status) ? 'cancelled' : 'failed'
          const names = typeof detail.current_approver_names === 'string' ? detail.current_approver_names.split('、').filter(Boolean) : previous.approvers
          const reason = Array.isArray(detail.tasks) ? (detail.tasks as Array<Record<string, unknown>>).map(task => typeof task.comment === 'string' && task.status === 'rejected' ? task.comment : '').find(Boolean) ?? null : null
          const next = { ...previous, state, approvers: names, rejectReason: reason, updatedAt: now() }
          if (next.state !== previous.state || next.rejectReason !== previous.rejectReason) await this.recordPublishProgress(project.path, next)
          return next
        } catch (error) {
          const failure = platformError(error)
          if (failure.code === 'session_changed') throw failure
          return { ...previous, serverError: failure.message, serverErrorCode: failure.code }
        }
      }
      if (previous.action === 'publish' && validDeploymentIdentity(previous.appId) && validDeploymentIdentity(previous.deploymentId)) {
        try {
          const { data, mapped } = await readStatus(previous.appId, previous.deploymentId)
          const versionId = typeof data.version_id === 'string' ? data.version_id : previous.versionId
          // Once our own release is online, the project's content is based on it.
          const next = { ...previous, ...mapped, versionId, ...(mapped.state === 'online' && versionId ? { baseVersionId: versionId } : {}), updatedAt: now() }
          if (next.state !== previous.state || next.stage !== previous.stage) await this.recordPublishProgress(project.path, next)
          else await writePublishProgress(project.path, next)
          return { ...next, entryUrl: typeof data.entry_url === 'string' ? data.entry_url : null }
        } catch (error) {
          const failure = platformError(error)
          if (failure.code === 'session_changed') throw failure
          return { ...previous, serverError: failure.message, serverErrorCode: failure.code }
        }
      }
      return previous
    }
    // publish
    const archive = temporaryArchivePath(tmpdir())
    try {
      const packed = await packCloudProject(project, archive)
      assertCurrent()
      const form = new FormData()
      form.set('package', new Blob([new Uint8Array(packed.bytes)]), 'workbench.tar.gz')
      if (typeof request.notes === 'string' && request.notes.trim()) form.set('release_notes', request.notes.trim())
      // The record's application may be gone (an administrator deleted it): then this is a new application again.
      let recordedApp = previous?.appId && validDeploymentIdentity(previous.appId) ? previous.appId : undefined
      let forgetIdentity = false
      // Once the platform said the recorded application is gone, nothing of its identity may be carried forward.
      const forgotten = () => (forgetIdentity ? { appId: undefined, baseVersionId: undefined, versionId: undefined, deploymentId: undefined } : {})
      // Two different versions: the one this project's content is based on (remembered in the record, carried
      // across trials and failed attempts), and the one the platform has online now. The base sent is the
      // former — that is what lets the server notice a colleague's newer release. When the platform's current
      // version is this project's own last release (it went online meanwhile), that is the base. When the record
      // does not know its base (a project never online from here) the platform's current version is used.
      // '' records "based on nothing online" (the first release of an application); absent means unknown.
      const localBase = typeof previous?.baseVersionId === 'string' ? previous.baseVersionId
        : previous?.state === 'online' && typeof previous.versionId === 'string' ? previous.versionId : undefined
      const ownLast = typeof previous?.versionId === 'string' && previous.versionId ? previous.versionId : undefined
      const rebaseOnline = request.rebaseOnline === true
      let baseVersion: string | undefined
      let conflict: { localBase: string | null; platformCurrent: string } | undefined
      let unknownOnline = false
      if (recordedApp) {
        let known = false
        let platformCurrent: string | null | undefined
        try {
          const detail = envelopeData(await bearerJson(`/api/v1/dsh/apps/${recordedApp}`, { method: 'GET' }), 'Application')
          known = true
          platformCurrent = typeof detail.current_version_id === 'string' && detail.current_version_id ? detail.current_version_id : null
        } catch (error) {
          const failure = platformError(error)
          if (failure.code === 'session_changed') throw failure
          // 16101 is the platform saying the application does not exist; a plain 404 is a server without the route.
          if (failure.code === '16101') { recordedApp = undefined; forgetIdentity = true; this.note('cloud_publish_record_stale', { code: failure.code }) }
        }
        if (recordedApp && !known && existing?.appId === recordedApp) { known = true; platformCurrent = existing.currentVersionId ?? null }
        const recordedDeployment = previous?.deploymentId
        if (recordedApp && !known && typeof recordedDeployment === 'string' && validDeploymentIdentity(recordedDeployment)) {
          try {
            const { data } = await readStatus(recordedApp, recordedDeployment)
            if (typeof data.version_id === 'string' && (data.status === 'succeeded' || data.stage === 'online')) platformCurrent = data.version_id
          } catch (error) { if (platformError(error).code === 'session_changed') throw error }
        }
        if (recordedApp) {
          if (platformCurrent === null) baseVersion = undefined // nothing online: the platform expects no base
          else if (platformCurrent === undefined) {
            // Unknown: send what the content is based on and let the server check. Publishing "on top of the online
            // version" needs to know which version that is, so it cannot be honoured here.
            if (rebaseOnline) unknownOnline = true
            else baseVersion = localBase || undefined
          } else if (localBase === undefined || platformCurrent === localBase || platformCurrent === ownLast) baseVersion = platformCurrent
          // On top of the online version only if it is still the one the employee was shown and merged.
          else if (rebaseOnline && previous?.conflictVersionId === platformCurrent) baseVersion = platformCurrent
          else conflict = { localBase: localBase || null, platformCurrent }
        }
      }
      const versionConflict = async (found: { localBase: string | null; platformCurrent: string | null }) => {
        const message = '企业里这个工作台已经有更新的版本（可能是同事发布的），本机的内容不是基于它改的，这次没有提交。先在管理后台「构建 → 插件和工作台」看线上版本改了什么、合并进本机项目；合并好后告诉 AI「已合并，按线上最新版本发布」，它会以 rebaseOnline 重新提交（确认卡片会写明）。合并期间线上如果又有新版本，会再提示一次。'
        // The version shown here is the only one a later rebaseOnline may build on. When it is not known, what an
        // earlier conflict showed is kept (carried across records), never replaced by "nothing".
        const shown = found.platformCurrent ? { conflictVersionId: found.platformCurrent } : {}
        if (previous && !forgetIdentity && isActivePublishState('publish', previous.state)) {
          // Our own earlier release is still in flight: keep tracking it; only remember what was shown.
          await writePublishProgress(project.path, { ...previous, ...shown, updatedAt: now() })
        } else {
          await this.recordPublishProgress(project.path, progress('version_conflict', { failure: { code: 'version_conflict', message }, ...shown, ...forgotten() }))
        }
        this.note('cloud_publish_refused', { code: 'version_conflict' })
        return { state: 'version_conflict', message, server: base, slug: project.manifest.slug, packageVersion: project.packageVersion, ...found }
      }
      if (unknownOnline) {
        return { state: 'failed', reason: 'version_unknown', message: '现在确认不了企业里线上是哪个版本（服务器没有返回应用信息），没法「以线上版本为基准」提交，这次没有提交。稍后再试，或不带这个选项正常发布让服务器检查。', server: base }
      }
      if (conflict) return await versionConflict(conflict)
      if (recordedApp) {
        form.set('app_id', recordedApp)
        if (baseVersion) form.set('base_version_id', baseVersion)
      } else if (existing?.mine && validDeploymentIdentity(existing.appId)) {
        // The employee's own application: a new version of it. A draft whose first attempt
        // failed has no online version yet, and the platform expects no base in that case.
        form.set('app_id', existing.appId)
        if (existing.currentVersionId) form.set('base_version_id', existing.currentVersionId)
      }
      const accessToken = await this.ensureAccess(epoch)
      assertCurrent()
      const deployUrl = await endpointOf('/api/v1/dsh/apps/deploy')
      let response: Response
      let body: Record<string, unknown>
      try {
        response = await fetchEnterprise(deployUrl, {
          method: 'POST', body: form, headers: { accept: 'application/json', authorization: `Bearer ${accessToken}`, 'x-request-id': randomUUID() },
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000)
        })
        assertCurrent()
        // Same rule as every other answer here: a cancelled / timed-out read surfaces, and the session is checked
        // again once the body is in hand — a deploy the server already accepted must not be recorded as failed.
        body = await readJson(response)
      } catch (error) {
        // The employee cancelled, or the account changed: that is what they see. Anything else on the way (the
        // 5-minute timeout, a dropped connection) leaves the package possibly taken: the outcome is unknown, not "failed".
        if (signal?.aborted || error instanceof EnterpriseAuthError || error instanceof CloudPublishError) throw error
        if (error instanceof Error && error.message === 'Enterprise account changed.') throw error
        throw new CloudPublishError(`No answer arrived for the publish request (${error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'connection lost'}); it may have been received — nothing was recorded, check the status before publishing again.`, 'invalid_response', 502)
      }
      // An `error` counts only as an object carrying a real business code: `{}`, `[]` or `{code: ''}` say nothing.
      const errorBody = body.error !== null && typeof body.error === 'object' && !Array.isArray(body.error) ? body.error as Record<string, unknown> : undefined
      const errorCode = errorBody && ((typeof errorBody.code === 'string' && errorBody.code.trim() !== '') || (typeof errorBody.code === 'number' && Number.isFinite(errorBody.code))) ? errorBody.code as string | number : undefined
      const code = typeof body.status_code === 'number' && body.status_code !== 200 ? body.status_code : errorCode
      // No usable receipt: the client only knows it got no answer it can read, not that the server refused —
      // nothing is recorded, the previous (still trackable) record stays.
      // Whatever the HTTP status (a gateway's 502 page, a 202 with an empty body, `{status_code: 200, data: null}`),
      // an answer without a platform verdict says nothing about the deployment: the server may well have accepted it.
      const verdict = typeof body.status_code === 'number' || errorCode !== undefined
      const receipt = body.data !== null && typeof body.data === 'object'
      // A 5xx is the platform failing, not refusing: it may have taken the deployment before it failed. The platform
      // wraps an HTTPException as HTTP 200 with the code in the body, so a 5xx `status_code` counts the same.
      const serverFailure = response.status >= 500 || (typeof body.status_code === 'number' && body.status_code >= 500 && body.status_code < 600)
      if (!verdict || (body.status_code === 200 && !receipt) || serverFailure) {
        const said = typeof body.status_message === 'string' ? body.status_message
          : body.error && typeof body.error === 'object' && typeof (body.error as Record<string, unknown>).message === 'string' ? (body.error as Record<string, unknown>).message as string : ''
        throw new CloudPublishError(`The server returned no usable publish receipt (HTTP ${response.status}${said ? `: ${said.slice(0, 200)}` : ''}); nothing was recorded — check the status before publishing again.`, 'invalid_response', 502)
      }
      // Only a verdict that can be judged (not a 5xx, see above) may say "no permission" and replace the record.
      if (code === 16234 || code === 'cloud_workbench_permission') {
        await this.recordPublishProgress(project.path, progress('need_permission', { failure: { code: 'need_permission', message: '需要「插件和工作台 → 使用云端服务」权限' }, ...forgotten() }))
        this.note('cloud_publish_refused', { code: 'need_permission' })
        return { state: 'need_permission', menuKey: CLOUD_MENU_KEY, server: base, message: NEED_PERMISSION_MESSAGE }
      }
      let accepted: Record<string, unknown>
      try { accepted = envelopeData({ status: response.status, body }, 'Publish') } catch (error) {
        const failure = platformError(error)
        // The server's own check found the platform moved past the base this content declared.
        if (failure.code === '16102') {
          // Look the online version up once, so the next rebaseOnline can build on exactly it.
          const sentApp = form.get('app_id')
          let current: string | null = null
          if (typeof sentApp === 'string' && validDeploymentIdentity(sentApp)) {
            try {
              const detail = envelopeData(await bearerJson(`/api/v1/dsh/apps/${sentApp}`, { method: 'GET' }), 'Application')
              current = typeof detail.current_version_id === 'string' ? detail.current_version_id : null
            } catch (lookup) { if (platformError(lookup).code === 'session_changed') throw lookup }
          }
          return await versionConflict({ localBase: forgetIdentity ? null : localBase || null, platformCurrent: current })
        }
        await this.recordPublishProgress(project.path, progress('failed', { failure: { code: failure.code, message: failure.message }, ...forgotten() }))
        this.note('cloud_publish_refused', { code: failure.code })
        return { state: 'failed', reason: failure.code, message: failure.message, server: base }
      }
      if (!validDeploymentIdentity(accepted.app_id) || !validDeploymentIdentity(accepted.deployment_id)) throw new CloudPublishError('The server returned an invalid publish receipt.', 'invalid_response', 502)
      const sentBase = form.get('base_version_id')
      let next = progress('submitted', { appId: accepted.app_id, deploymentId: accepted.deployment_id, versionId: typeof accepted.version_id === 'string' ? accepted.version_id : undefined, stage: 'received', baseVersionId: typeof sentBase === 'string' ? sentBase : '', conflictVersionId: undefined })
      await this.recordPublishProgress(project.path, next)
      this.note('cloud_publish_submitted', { status: response.status })
      try {
        const { mapped } = await readStatus(accepted.app_id, accepted.deployment_id)
        next = { ...next, ...mapped, ...(mapped.state === 'online' && typeof next.versionId === 'string' ? { baseVersionId: next.versionId } : {}), updatedAt: now() }
        await this.recordPublishProgress(project.path, next)
      } catch (error) { if (platformError(error).code === 'session_changed') throw error }
      return { ...next, digest: packed.digest, entries: packed.entries }
    } finally { await rm(archive, { force: true }) }
  }

  /** F009: whether this employee may build cloud workbenches here, for the development instruction. */
  async workbenchCloudContext(input: unknown): Promise<unknown> {
    const invalid = () => Object.assign(new Error('Invalid workbench cloud context request.'), { status: 400 })
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid()
    const request = input as Record<string, unknown>
    if (Object.keys(request).some(key => key !== 'connectionKey') || typeof request.connectionKey !== 'string' || !request.connectionKey) throw invalid()
    const connectionKey = request.connectionKey
    const epoch = this.epoch
    const assertCurrent = () => {
      if (!this.snapshot().connected || this.connectionKey() !== connectionKey || this.epoch !== epoch) {
        throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      }
    }
    assertCurrent()
    const accessToken = await this.ensureAccess(epoch)
    assertCurrent()
    const base = this.session?.base
    if (!base) throw Object.assign(new Error('Enterprise login required.'), { status: 401 })
    const result = await requestEnterpriseJson(this.options.fetchImpl, base, '/api/v1/dsh/workbench-cloud/context', {
      ...this.platformRequestOptions(), accessToken, timeoutMs: 15_000
    })
    assertCurrent()
    return { ...parseWorkbenchCloudContext(result.body), base, connectionKey }
  }

  private async workbenchSession(epoch: number, connectionKey: string, fresh: boolean): Promise<EnterpriseWebSession> {
    const cached = this.workbenchWebSession
    if (cached && cached.connectionKey === connectionKey && cached.epoch === epoch) {
      if (!fresh && cached.session && cached.session.expiresAt - this.now() > WORKBENCH_CLOUD_SESSION_MARGIN_MS) return cached.session
      if (cached.inFlight) return cached.inFlight
    }
    const entry: NonNullable<typeof this.workbenchWebSession> = { connectionKey, epoch }
    entry.inFlight = this.webSession(connectionKey).then(session => {
      if (session.native) {
        if (this.workbenchWebSession === entry) this.workbenchWebSession = undefined
      } else entry.session = session
      entry.inFlight = undefined
      return session
    }, (error: unknown) => {
      if (this.workbenchWebSession === entry) this.workbenchWebSession = undefined
      if (error instanceof EnterpriseAuthError) throw error
      if (error instanceof Error && error.message === 'Enterprise account changed.') throw new EnterpriseAuthError('session_changed', 409)
      if (error instanceof EnterprisePlatformError && error.status === 401) throw new EnterpriseAuthError('not_connected', 401)
      throw new EnterpriseAuthError('request_failed', 502)
    })
    this.workbenchWebSession = entry
    return entry.inFlight
  }

  /** The cloud workbench already published under `slug`, tagged with whether the signed-in employee published it. Best effort. */
  private async findCloudAppBySlug(epoch: number, connectionKey: string, slug: string, signal: AbortSignal): Promise<(OwnCloudApp & { mine: boolean }) | undefined> {
    try {
      const found = await resolveCloudAppBySlug(slug, { page: (page, size) => this.listEnterpriseWorkbenches(epoch, connectionKey, page, size, signal) })
      if (!found) return undefined
      const me = this.session?.user?.id
      return { ...found, mine: found.publisherUserId !== null && me !== undefined && me !== null && String(found.publisherUserId) === String(me) }
    } catch (error) {
      if (error instanceof EnterpriseAuthError && error.code === 'session_changed') throw error
      this.note('cloud_publish_lookup_failed', { code: error instanceof Error ? error.message : String(error) })
      return undefined
    }
  }

  private async listEnterpriseWorkbenches(epoch: number, connectionKey: string, page: number, size: number, signal: AbortSignal): Promise<unknown> {
    const accessToken = await this.ensureAccess(epoch)
    const base = this.session?.base
    if (!base || this.epoch !== epoch || this.connectionKey() !== connectionKey) throw new EnterpriseAuthError('session_changed', 409)
    const result = await requestEnterpriseJson(this.options.fetchImpl, base, `/api/v1/dsh/market/workbenches?page=${page}&size=${size}`, {
      ...this.platformRequestOptions(), accessToken, signal, timeoutMs: 15_000
    })
    return result.body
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
    const owner = this.catalogOwner()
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
            if (!await this.refreshFor(owner, accessToken)) throw enterpriseSessionChangedAbortReason()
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

  /** Advisory only. Never accept a target account or expose the platform response verbatim. */
  async readAuditPolicy(signal?: AbortSignal) {
    const base = this.session?.base
    if (!base || !this.authState().connected) return { connected: false }
    const epoch = this.epoch
    const connectionKey = this.connectionKey()
    const controller = new AbortController()
    this.authenticatedControllers.add(controller)
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const current = () => !combined.aborted && this.epoch === epoch &&
      this.connectionKey() === connectionKey && this.authState().connected
    try {
      const contract = await loadEnterpriseContract()
      if (!current()) return { connected: false }
      const accessToken = await this.ensureAccess(epoch)
      if (!current()) return { connected: false }
      const { body } = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.auditPolicy, {
        ...this.platformRequestOptions(), accessToken, timeoutMs: 5000, signal: combined
      })
      if (!current()) return { connected: false }
      const mode = body && typeof body === 'object' && 'effective_mode' in body ? body.effective_mode : undefined
      if (mode === 'OFF' || mode === 'METADATA' || mode === 'CONTENT') {
        return { connected: true, connectionKey, effective_mode: mode }
      }
    } catch (error) {
      if (!current()) return { connected: false }
      // An older platform may not implement this endpoint.
      if (error instanceof EnterprisePlatformError && (error.status === 404 || error.status === 405)) {
        return { connected: true, connectionKey, unsupported: true }
      }
    } finally {
      this.authenticatedControllers.delete(controller)
    }
    throw Object.assign(new Error('Enterprise audit policy unavailable.'), { status: 503 })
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
    const owner = this.catalogOwner()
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
            if (!await this.refreshFor(owner, accessToken)) throw enterpriseSessionChangedAbortReason()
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
    const owner = this.catalogOwner()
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
            if (!await this.refreshFor(owner, accessToken)) throw enterpriseSessionChangedAbortReason()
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

  /**
   * Save the employee's default model (PUT /dsh/me/default-model) for the account the settings
   * page showed (connectionKey and login epoch), re-checked before sending and after the reply.
   */
  async setDefaultModel(input: unknown): Promise<EnterprisePublicState> {
    // Saves run one after another, so the last one chosen is the last one applied.
    const saving = this.defaultModelSaves.then(() => this.saveDefaultModel(input), () => this.saveDefaultModel(input))
    this.defaultModelSaves = saving.catch(() => undefined)
    return saving
  }

  private async saveDefaultModel(input: unknown): Promise<EnterprisePublicState> {
    const contract = await loadEnterpriseContract()
    const command = contract.parseDefaultModelCommand(input)
    if (!command) throw Object.assign(new Error('Invalid default model request.'), { status: 400 })
    const epoch = this.epoch
    const controller = new AbortController()
    const owner = this.catalogOwner()
    const ownerKey = this.connectionKey()
    const assertConnection = () => {
      if (!this.session?.base || !this.authState().connected || !this.defaultModelAvailable || epoch !== this.epoch || this.catalogOwner() !== owner ||
          command.epoch !== epoch || command.connectionKey !== this.connectionKey() || controller.signal.aborted) {
        throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
      }
    }
    assertConnection()
    this.authenticatedControllers.add(controller)
    this.defaultModelGeneration += 1
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const accessToken = await this.ensureAccess(epoch)
        assertConnection()
        const base = this.session?.base
        if (!base) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
        try {
          const result = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.defaultModel, {
            ...this.platformRequestOptions(), method: 'PUT', body: command.request, accessToken, timeoutMs: 10_000, signal: controller.signal
          })
          assertConnection()
          const reply = contract.parseDefaultModelResponse(result.body)
          if (reply.failure) {
            // The envelope reports token failures with HTTP 200; refresh once like an HTTP 401.
            throw new EnterprisePlatformError('Default model could not be saved.', { status: reply.failure.status, code: reply.failure.code })
          }
          this.defaultModelGeneration += 1
          const current = this.defaultModelKey === ownerKey ? this.defaultModel : undefined
          if (contract.acceptsDefaultModel(reply.state, current, { save: true })) this.setDefaultModelState(reply.state, ownerKey)
          this.publish()
          return this.snapshot()
        } catch (error) {
          assertConnection()
          if (error instanceof EnterprisePlatformError && error.status === 401 && attempt === 0) {
            if (!await this.refreshFor(owner, accessToken)) throw Object.assign(new Error('Enterprise account changed.'), { status: 409 })
            assertConnection()
            continue
          }
          this.note('default_model_save_failed', noteFromError(error))
          if (error instanceof EnterprisePlatformError && error.code === contract.DEFAULT_MODEL_CONFLICT) {
            // Changed elsewhere: read the setting again now, so the page cannot be handed a
            // catalog read that was already in flight with the older setting.
            await this.reloadDefaultModel(contract, base, accessToken, controller.signal, assertConnection, ownerKey)
          }
          if (error instanceof EnterprisePlatformError) {
            throw Object.assign(new Error('Default model could not be saved.'), { status: error.status ?? 503, ...(error.code ? { code: error.code } : {}) })
          }
          throw error
        }
      }
      throw Object.assign(new Error('Default model could not be saved.'), { status: 503 })
    } finally {
      this.authenticatedControllers.delete(controller)
    }
  }

  private async reloadDefaultModel(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, base: string, accessToken: string,
    signal: AbortSignal, assertConnection: () => void, ownerKey: string): Promise<void> {
    const seq = ++this.catalogRequestSeq
    try {
      const result = await requestEnterpriseJson(this.options.fetchImpl, base, contract.API_PATHS.defaultModel, {
        ...this.platformRequestOptions(), accessToken, timeoutMs: 10_000, signal
      })
      assertConnection()
      const reply = contract.parseDefaultModelResponse(result.body)
      if (!reply.state) return
      this.applyDefaultRead(contract, reply.state, ownerKey, seq)
      this.publish()
    } catch {
      // The conflict is still reported; the next catalog read brings the setting.
    }
  }

  async marketRequest(input: unknown): Promise<{ bytes: Buffer, binary: boolean }> {
    const request = parseMarketRequest(input)
    const epoch = this.epoch
    const owner = this.catalogOwner()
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
        if (!await this.refreshFor(owner, accessToken)) throw enterpriseSessionChangedAbortReason()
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

  /** Retry only reads, before returning a response stream, and only under the original login. */
  private async businessRequest(session: EnterpriseWebSession, url: string, init: RequestInit): Promise<Response> {
    const owner = this.catalogOwner()
    const fetch = createEnterpriseFetch(this.options.fetchImpl)
    const send = (credential: EnterpriseWebSession) => {
      init.signal?.throwIfAborted()
      const headers = new Headers(init.headers)
      headers.delete('cookie')
      headers.delete('authorization')
      for (const [name, value] of Object.entries(businessHeaders(credential))) headers.set(name, value)
      return fetch(url, { ...init, credentials: 'omit', headers })
    }
    const response = await send(session)
    if (!session.native || response.status !== 401 || init.method !== 'GET') return response
    await response.body?.cancel()
    if (this.catalogOwner() !== owner) throw enterpriseSessionChangedAbortReason()
    init.signal?.throwIfAborted()
    const fresh = await this.webSession(session.connectionKey, session)
    if (!fresh.native || this.catalogOwner() !== owner) throw enterpriseSessionChangedAbortReason()
    if (fresh.cookie === session.cookie) throw new EnterprisePlatformError('Enterprise request denied.', { status: 401 })
    return send(fresh)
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
      : request.operation === 'selectable' ? '/api/v1/linsight/skill/selectable'
      : '/api/v1/linsight/skill/runtime/catalog'
    const { endpoint } = await resolveEnterpriseEndpoint(credential.base, path,
      this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
    assertCurrent()
    const timeout = AbortSignal.timeout(120_000)
    const response = await this.businessRequest(credential, endpoint.toString(), {
      method: 'GET', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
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
      // A tool call cannot be replayed after a rejected response.
      const credential = await this.webSession(request.connectionKey)
      assertCurrent()
      const result = await sendWorkMcp({ request, credential, assertCurrent,
        fetchImpl: this.options.fetchImpl, allowInsecureLoopback: this.options.allowInsecureLoopback,
        allowInsecurePrivateHttp: this.platformRequestOptions().allowInsecurePrivateHttp, signal: combined })
      this.options.note?.({ event: 'work_mcp_request', status: 200 })
      return result
    } finally { this.authenticatedControllers.delete(controller) }
  }

  private readonly files = new WorkFiles()

  async workFiles(input: unknown, signal: AbortSignal): Promise<unknown> {
    if (!input || typeof input !== 'object' || !('connectionKey' in input)) throw new Error('Missing account.')
    const { connectionKey, ...body } = input
    const request = workFileRequest.parse(body)
    const epoch = this.authEpoch
    const controller = new AbortController()
    const transfer = AbortSignal.any([controller.signal, AbortSignal.timeout(120_000)])
    let lifetime = AbortSignal.any([signal, transfer])
    let background = false
    const check = () => {
      lifetime.throwIfAborted()
      if (!this.authState().connected || epoch !== this.authEpoch || connectionKey !== this.connectionKey()) {
        throw Object.assign(new Error('Enterprise account changed.'), { status: 401 })
      }
    }
    check()
    this.authenticatedControllers.add(controller)
    try {
      if (request.operation === 'compare') {
        const result = await this.files.compare(request, check)
        check()
        return result
      }
      const desktopId = this.options.userDataPath
        ? readMobileAccessRecord(mobileAccessStorePath(this.options.userDataPath)).desktopId : undefined
      // Listing a paired device's local files needs the active login, not a web cookie per snapshot.
      if (request.operation === 'describe') return await this.files.describe(request, desktopId, check)
      let credential = await this.webSession(this.connectionKey())
      const result = await this.files.run(request, {
        account: this.connectionKey() + ':' + epoch, desktopId: desktopId ?? '', check,
        track: task => {
          background = true
          lifetime = transfer
          void task.catch(() => console.warn('[work-files] Mobile transfer failed'))
            .finally(() => this.authenticatedControllers.delete(controller))
        },
        enterprise: this.snapshot().tenant?.name || new URL(credential.base).host,
        call: async (path, method = 'GET', payload, headers) => {
          if (credential.native && !credential.native.current()) credential = await this.webSession(credential.connectionKey)
          check()
          const { endpoint } = await resolveEnterpriseEndpoint(credential.base, path,
            this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
          check()
          const binary = payload instanceof Blob
          const response = await this.businessRequest(credential, endpoint.toString(), {
            method, signal: lifetime, headers: {
              ...headers,
              ...(payload ? { 'content-type': binary ? 'application/octet-stream' : 'application/json' } : {})
            },
            body: binary ? payload : payload ? JSON.stringify(payload) : undefined
          })
          const data = await readResourceJson(response, true)
          check()
          return data
        }
      })
      check()
      return result
    } finally { if (!background) this.authenticatedControllers.delete(controller) }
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
    let credential = await this.webSession(request.connectionKey)
    assertCurrent()
    const call = async (path: string, body?: unknown) => {
      if (credential.native && !credential.native.current()) credential = await this.webSession(request.connectionKey)
      assertCurrent()
      const { endpoint } = await resolveEnterpriseEndpoint(credential.base, path,
        this.options.allowInsecureLoopback, this.platformRequestOptions().allowInsecurePrivateHttp)
      assertCurrent()
      const timeout = AbortSignal.timeout(60_000)
      const response = await this.businessRequest(credential, endpoint.toString(), {
        method: body === undefined ? 'GET' : 'POST',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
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
    // The picker and remote Work clients consume one flat, server-filtered catalog.
    const cursors = new Set<string>()
    const params = new URLSearchParams({ page_size: '200' })
    while (true) {
      const page = await call(`/api/v1/knowledge/space/list?${params}`)
      if (!page || typeof page !== 'object' || !('data' in page) || !Array.isArray(page.data) ||
          !('has_more' in page) || typeof page.has_more !== 'boolean') throw new Error('Knowledge space list is invalid.')
      for (const row of page.data) {
        if (!Number.isSafeInteger(row?.id) || row.id <= 0 || typeof row.name !== 'string') continue
        if (seen.has(row.id)) continue
        seen.add(row.id)
        spaces.push({ id: row.id, name: row.name, description: typeof row.description === 'string' ? row.description : '', group: 'visible', updatedAt: typeof row.update_time === 'string' ? row.update_time : '' })
      }
      if (!page.has_more) return { spaces }
      if (!('next_cursor' in page) || typeof page.next_cursor !== 'string' || !page.next_cursor || cursors.has(page.next_cursor)) {
        throw new Error('Knowledge space list is invalid.')
      }
      cursors.add(page.next_cursor)
      params.set('cursor', page.next_cursor)
    }
  }

  /** Select the native credential or the installed bridge only after an explicit compatibility decision. */
  async webSession(connectionKey: string, rejected?: EnterpriseWebSession, use: 'work' | 'workspace' | 'recheck' = 'work'): Promise<EnterpriseWebSession> {
    const epoch = this.epoch
    const owner = this.catalogOwner()
    const assertCurrent = () => {
      if (!this.snapshot().connected || this.connectionKey() !== connectionKey || this.catalogOwner() !== owner) {
        throw new Error('Enterprise account changed.')
      }
    }
    assertCurrent()
    if (rejected?.native) {
      if (rejected.native.sid !== this.session?.session_id || rejected.connectionKey !== connectionKey) throw new Error('Enterprise account changed.')
    }
    const original = rejected?.cookie ?? this.session?.access_token
    let accessToken = await this.ensureAccess(epoch)
    assertCurrent()
    const base = this.session?.base
    if (!base) throw new Error('Enterprise login required.')
    const probe = () => this.nativeProbe.check({ ...this.session, base, access_token: accessToken },
      createEnterpriseFetch(this.options.fetchImpl), use !== 'work' || rejected?.cookie === accessToken)
    let enabled: boolean
    let recovering = false
    try {
      enabled = await probe()
    } catch (error) {
      // Wakeup can race access expiry. A failed second probe must not loop or switch protocols.
      assertCurrent()
      if (accessToken !== original || !(error instanceof Error) || !('code' in error) || error.code !== 10651) throw error
      recovering = true
      await this.refreshFor(owner, accessToken)
      assertCurrent()
      if (!this.session?.access_token || this.session.access_token === accessToken) throw error
      accessToken = this.session.access_token
      enabled = await probe()
    }
    assertCurrent()
    const session = this.session
    if (session?.access_token !== accessToken) return this.webSession(connectionKey, rejected, use)
    if ((recovering || rejected?.native) && !enabled) throw new EnterprisePlatformError('Desktop session verification failed.', { status: 401 })
    if (enabled !== this.nativeSession) this.workbenchWebSession = undefined
    this.nativeSession = enabled
    // The original SPA owns /workspace and resolves its auth endpoints at the origin root.
    const compatiblePath = use !== 'workspace' || new URL(base).pathname === '/'
    if (enabled && compatiblePath) {
      const sid = session.session_id!
      const expiresAt = Date.parse(session.access_expires_at!)
      if (!(expiresAt > this.now())) throw new EnterprisePlatformError('Desktop access expired.', { status: 401 })
      const current = () => !this.pendingNativeSave && this.nativeSession && this.authState().connected && this.catalogOwner() === owner &&
        this.session?.access_token === accessToken && expiresAt > this.now()
      return { base, connectionKey, cookie: accessToken, cookieName: 'platform_access_' + sid, expiresAt,
        native: {
          sid, userId: session.user!.id!, tenantId: session.tenant!.id!, current,
          loggedOut: async () => { assertCurrent(); await this.finishLogout(false) }
        } }
    }
    const exchange = () => requestEnterpriseJson(this.options.fetchImpl, base, '/api/v1/dsh/web-session', {
      ...this.platformRequestOptions(), method: 'POST', body: {}, accessToken
    })
    let result
    try { result = await exchange() }
    catch (error) {
      if (!(error instanceof EnterprisePlatformError) || error.status !== 401) throw error
      await this.refreshFor(owner, accessToken)
      assertCurrent()
      accessToken = await this.ensureAccess(epoch)
      result = await exchange()
    }
    assertCurrent()
    if (this.nativeSession && compatiblePath) return this.webSession(connectionKey, undefined, use)
    this.options.note?.({ event: 'web_session_created', status: result.status })
    return parseWebSession(result.body, base, connectionKey, this.now())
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

  async updateAccess(sessionVersion: string): Promise<string> {
    const valid = () => this.authState().connected && this.authState().sessionVersion === sessionVersion
    if (!valid()) throw new EnterpriseAuthError('session_changed', 409)
    const token = await this.ensureAccess(this.epoch)
    if (!valid()) throw new EnterpriseAuthError('session_changed', 409)
    return token
  }

  private async ensureAccess(epoch: number): Promise<string> {
    if (!this.session?.base || !this.session.access_token) {
      throw Object.assign(new Error('Enterprise models are unavailable.'), { status: 409 })
    }
    const contract = await loadEnterpriseContract()
    if (this.pendingNativeSave || (this.session.access_expires_at &&
      contract.accessNeedsRefresh(this.session as { access_expires_at: string }, this.now()))) {
      await this.renewAccess()
    }
    if (this.pendingNativeSave) throw new EnterprisePlatformError('Desktop credential storage unavailable.', { status: 503 })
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
      this.queueUsage(epoch, model)
    }
    this.note('chat_upstream', { status })
  }

  private queueUsage(epoch: number, model: string): void {
    if (this.epoch !== epoch || !this.authEnabled) return
    this.pendingUsageModels.add(model)
    if (this.usageTimer) return
    // A fixed window also flushes during continuous traffic.
    this.usageTimer = setTimeout(() => {
      this.usageTimer = undefined
      const models = [...this.pendingUsageModels]
      this.pendingUsageModels.clear()
      void this.refreshUsageCatalog(epoch, models).catch(error => this.note('usage_unavailable', noteFromError(error)))
    }, USAGE_BATCH_MS)
    this.usageTimer.unref()
  }

  private async refreshUsageCatalog(epoch: number, completedModels?: string[]): Promise<void> {
    const session = this.session
    if (this.epoch !== epoch || !this.authEnabled || !session?.base || !session.access_token || this.pendingNativeSave) return
    const owner = this.catalogOwner()
    const models = completedModels ?? this.models.map(model => model.id)
    await Promise.all(['', ...models].map(id => this.readUsage(id, completedModels !== undefined)))
    if (this.session === session && this.catalogOwner() === owner) this.publish()
  }

  private async readUsage(modelId: string, afterCompletion = false): Promise<void> {
    const pending = this.usageReads.get(modelId)
    if (pending) {
      if (!afterCompletion) return pending.promise
      // An older read may predate the charge. Merge later completions into one trailing read.
      const session = this.session
      const authEpoch = this.authEpoch
      pending.trailing ??= pending.promise.then(() => {
        if (this.session === session && this.authEpoch === authEpoch && !this.pendingNativeSave) return this.readUsage(modelId)
      })
      return pending.trailing
    }
    const base = this.session?.base
    const accessToken = this.session?.access_token
    if (!base || !accessToken) return
    // Rotation and logout detach outstanding reads before accepting another account's data.
    const promise: Promise<void> = loadEnterpriseContract().then(async contract => {
      if (this.usageReads.get(modelId)?.promise !== promise) return
      const path = contract.API_PATHS.usage + (modelId ? '?model=' + encodeURIComponent(modelId) : '')
      let usage: EnterprisePublicUsage
      try {
        const result = await requestEnterpriseJson(this.options.fetchImpl, base, path, {
          accessToken, ...this.platformRequestOptions()
        })
        usage = contract.parseUsageLenient(result.body)
      } catch {
        usage = contract.unavailableUsage()
      }
      if (this.usageReads.get(modelId)?.promise !== promise) return
      if (!modelId) this.usage = usage
      else if (usage.used !== null || usage.limit !== null || !this.modelUsage[modelId]) this.modelUsage[modelId] = usage
    }).finally(() => {
      if (this.usageReads.get(modelId)?.promise === promise) this.usageReads.delete(modelId)
    })
    this.usageReads.set(modelId, { promise })
    return promise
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
    response.flushHeaders?.()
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
          ...(native ? { type: 'error' } : {}),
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
        if (stage === 'first_chunk') report('chat_first_chunk', { phase: stage, requestId, status: upstream.status })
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

  private clearSessionAuthorization(): void {
    // Logout and login revoke access before entering the mutation queue. Advancing authEpoch
    // again during cleanup would invalidate a newer login already waiting behind this one.
    if (this.authEnabled) this.invalidateAuthSession()
    this.resumeAfterLogin = false
  }

  private async clearLocalSession(phase: EnterprisePhase): Promise<void> {
    this.clearSessionAuthorization()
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
    this.defaultModelAvailable = false
    this.defaultModelKnown = false
    this.defaultModel = undefined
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

  /** A cancelled ticket exchange must not leave the gate on the verifying screen. */
  private releaseRefreshingLogin(): void {
    // An enabled session owns this refreshing phase, including token refresh.
    if (this.phase !== 'refreshing' || this.pendingLogin || this.authEnabled) return
    this.activeLoginAttempt = undefined
    this.candidateBase = undefined
    this.authEnabled = false
    this.phase = this.options.vault.available ? 'idle' : 'disabled'
    this.publish()
  }

  /** The vault already has this login. Open it instead of showing signed out. */
  private async openStoredLogin(): Promise<void> {
    this.resumeAfterLogin = false
    this.candidateBase = undefined
    this.activeLoginAttempt = undefined
    this.authEnabled = true
    // Abandoning during the vault write can already have released the verifying phase.
    if (this.phase === 'idle' || this.phase === 'disabled') {
      this.phase = 'refreshing'
      this.publish()
    }
    const epoch = this.epoch
    await this.syncCatalog(epoch, { includeUsage: true })
    if (this.phase === 'refreshing') {
      this.phase = 'connected'
      this.publish()
    }
    void this.refreshProfile()
  }

  /** Leave signingIn when this password attempt is no longer current. */
  private finishStalePasswordAttempt(): EnterprisePublicState {
    if (this.phase === 'signingIn') {
      this.candidateBase = undefined
      this.activeLoginAttempt = undefined
      this.restoreHeldSession()
      if (!this.session?.access_token) this.phase = this.options.vault.available ? 'idle' : 'disabled'
      this.publish()
    }
    return this.snapshot()
  }

  private resetLoginCatalog(defaultModelSupported: boolean): void {
    this.models = []
    this.modelsAvailable = false
    this.usage = undefined
    this.modelUsage = {}
    this.setDefaultModelState(undefined)
    this.defaultModelAvailable = defaultModelSupported
    this.defaultModelKnown = true
  }

  /** A new sign-in invalidates old model choices even when the account is unchanged. */
  private advanceLoginEpoch(): void {
    this.epoch += 1
    for (const controller of this.chatControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.chatControllers.clear()
    for (const controller of this.authenticatedControllers) controller.abort(enterpriseSessionChangedAbortReason())
    this.authenticatedControllers.clear()
  }

  /** Make a still-stored session verifiable again without opening the gate. */
  private restoreHeldSession(): void {
    if (!this.session?.access_token || !this.session.refresh_token) return
    if (this.phase === 'disabled' || this.phase === 'reauthRequired') return
    this.authEnabled = true
    this.phase = 'degraded'
  }

  private platformRequestOptions() {
    return {
      allowInsecureLoopback: this.options.allowInsecureLoopback,
      allowInsecurePrivateHttp: this.allowPrivateHttpForSession
    }
  }

  /** The account the state was requested for: a late reply is marked with that account, not the current one. */
  private setDefaultModelState(state: DefaultModelState | undefined, ownerKey = this.connectionKey()): void {
    this.defaultModel = state
    this.defaultModelKey = state ? ownerKey : ''
  }

  private applyDefaultRead(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, next: DefaultModelState | undefined,
    ownerKey: string, seq: number, generation = this.defaultModelGeneration): void {
    if (!this.defaultModelAvailable) {
      this.setDefaultModelState(undefined)
      return
    }
    const current = this.defaultModelKey === ownerKey ? this.defaultModel : undefined
    if (!contract.acceptsDefaultModel(next, current, {
      inOrder: seq > this.defaultModelAppliedSeq && seq >= this.catalogAppliedSeq,
      savedSince: generation !== this.defaultModelGeneration
    })) return
    this.defaultModelAppliedSeq = seq
    this.setDefaultModelState(next, ownerKey)
  }

  /**
   * The default carried by a catalog reply. A reply of the same account that simply lacks the
   * field (the server's fallback when it cannot read the setting) keeps the last valid default.
   */
  private nextDefaultModel(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, body: unknown, ownerKey: string): DefaultModelState | undefined {
    const parsed = readDefaultModel(contract, body)
    if (parsed) return parsed
    const missing = !hasDefaultModelField(body)
    return missing && this.defaultModelAvailable && this.defaultModelKey === ownerKey ? this.defaultModel : undefined
  }

  // An optional field may be missing for many consecutive reads. Probe once per mismatch,
  // then occasionally retry so a real withdrawal or re-enable cannot go unnoticed forever.
  private async checkDefaultModelCapability(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, owner: string, present: boolean): Promise<void> {
    const base = this.session?.base
    if (!base) return
    if (this.defaultModelKnown && this.defaultModelAvailable === present) {
      this.defaultModelProbe = undefined
      return
    }
    const probe = this.defaultModelProbe
    if (probe?.owner === owner && probe.present === present && this.now() < probe.retryAt) return
    // A failed startup config left *all* capabilities unknown, not just default_model.
    if (!this.defaultModelKnown) {
      await this.refreshAuditCapability()
      return
    }
    this.defaultModelProbe = { owner, present, retryAt: this.now() + DEFAULT_MODEL_RECHECK_MS }
    // Never supersede a real audit refresh or change its grants on a model-only probe.
    const generation = this.auditRefreshGeneration
    try {
      const config = contract.parseConfig((await requestEnterpriseJson(
        this.options.fetchImpl, base, contract.API_PATHS.config, { ...this.platformRequestOptions(), timeoutMs: 3_000 }
      )).body)
      if (this.catalogOwner() !== owner || this.auditRefreshGeneration !== generation) return
      this.defaultModelAvailable = config.enabled && config.default_model?.version === 1
      this.defaultModelKnown = true
      if (this.defaultModelAvailable === present) this.defaultModelProbe = undefined
    } catch {
      this.note('default_model_capability_unavailable')
    }
  }

  /** Login generation, credential session and platform account a catalog or default request speaks for. */
  private catalogOwner(): string {
    return JSON.stringify([this.epoch, this.authEpoch, this.phase === 'authorizing', this.session?.base, this.session?.user?.id, this.session?.tenant?.id, this.session?.session_id])
  }

  private resumeLoginAccount(authEpoch: number): void {
    if (this.authEpoch !== authEpoch) return
    this.activeLoginAttempt = undefined
    this.candidateBase = undefined
    this.authEnabled = this.resumeAfterLogin && Boolean(this.session?.access_token)
    this.resumeAfterLogin = false
    this.phase = this.authEnabled ? 'connected' : this.options.vault.available ? 'idle' : 'disabled'
    if (this.authEnabled && !this.authState().connected) {
      this.authEnabled = false
      this.phase = 'reauthRequired'
    }
    this.publish()
    if (this.authEnabled) void this.refreshAuditCapability()
  }

  private pauseSessionForRelogin(): void {
    this.revokeAuditCapability()
    this.defaultModelGeneration += 1
    this.phase = 'authorizing'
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
      // Unlike audit, a transient config failure keeps the last answer: new sessions must not flip rules.
      this.defaultModelAvailable = config.enabled && config.default_model?.version === 1
      this.defaultModelKnown = true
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
      await this.completeLoginLocked(epoch, current.loginGeneration, {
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
    this.publishPublicState()
  }

  private publishPublicState(): void {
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

function readDefaultModel(contract: Awaited<ReturnType<typeof loadEnterpriseContract>>, body: unknown): DefaultModelState | undefined {
  // The state rides next to `data`; older servers omit it and keep the previous behavior.
  return body && typeof body === 'object' && 'default_model' in body
    ? contract.parseDefaultModelState((body as { default_model?: unknown }).default_model)
    : undefined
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
    defaultModel: state.defaultModel,
    defaultModelSupported: state.defaultModelSupported,
    defaultModelEpoch: state.defaultModelEpoch,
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
    loginAttempt: state.loginAttempt,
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
