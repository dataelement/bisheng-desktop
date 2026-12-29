import { bindUpdateSession } from './enterprise-updates'
import type { MobileAccessAccount } from './mobile/mobile-access-protocol'
import type { EnterpriseWebSession, EnterpriseWebSessionOptions } from './web-session'
import type { PublishProgress } from './cloud-publish'
import { join } from 'node:path'
import { AuthGate, type AuthGateRefreshResult, type AuthGateState } from './auth-gate'
import { parseThirdPartyPolicy } from 'dsh-desktop-enterprise/contract'
import { sweepWorkbenchVerifyDirectory } from './workbench-artifact'
import {
  startEnterpriseCredentialBroker,
  type EnterpriseCredentialBroker
} from './credential-broker'
import { EnterpriseService, type EnterprisePublicState } from './enterprise-service'
import type { EnterpriseFetch } from './platform-fetch'
import {
  ENTERPRISE_VAULT_FILENAME,
  type SafeStorageCryptoAdapter,
  SecureEnterpriseCredentialVault
} from './secure-credential-vault'

export interface EnterpriseDesktopRuntime {
  readMobileAccessAccount(): MobileAccessAccount
  subscribeMobileAccessAccount(listener: (account: MobileAccessAccount) => void): () => void
  /** F009: publish-tool actions and the development-instruction facts, for the link handler. */
  cloudPublish(input: unknown, signal?: AbortSignal): Promise<unknown>
  workbenchCloudContext(input: unknown): Promise<unknown>
  onCloudPublish(listener: (event: { path: string; progress: PublishProgress }) => void): () => void
  profileUpdated(connectionKey: string): Promise<void>
  profileWindowFocused(): Promise<void>
  snapshot(): EnterprisePublicState
  authGateState(): AuthGateState
  subscribeAuthGateState(listener: (state: AuthGateState) => void): () => void
  retryAuthGate(): Promise<AuthGateState>
  startLogin: EnterpriseService['startLogin']
  passwordLogin: EnterpriseService['passwordLogin']
  loadCaptcha: EnterpriseService['loadCaptcha']
  invalidateCaptcha(): void
  abandonLoginAttempt(): void
  refreshIfExpiring(): Promise<EnterprisePublicState>
  submitManualTicket(ticket: string): Promise<EnterprisePublicState>
  cancelLogin(): Promise<EnterprisePublicState>
  libraryRoute?(id: string): string | undefined
  webSession(connectionKey: string, options?: EnterpriseWebSessionOptions): Promise<EnterpriseWebSession>
  subscribe(listener: (state: EnterprisePublicState) => void): () => void
  readThirdPartyPolicy(): Promise<{ allowThirdPartyPlugins: boolean, allowThirdPartyWorkbenches: boolean }>
  harnessEnvironment(): NodeJS.ProcessEnv
  rotateCapability(): void
  stop(): Promise<void>
}

/** Keep metadata publications from recursively starting credential refreshes. */
export function createEnterpriseDesktopAuthGate(refresh: () => Promise<AuthGateRefreshResult>) {
  const gate = new AuthGate(refresh)
  let loginPending = false
  let loginAttempt: number | undefined
  let stopped = false
  const retry = async (): Promise<AuthGateState> => {
    if (stopped) return gate.snapshot()
    return gate.retry()
  }
  return {
    snapshot: () => gate.snapshot(),
    subscribe: (listener: (state: AuthGateState) => void) => gate.subscribe(listener),
    retry,
    onStateChange(state: AuthGateRefreshResult) {
      if (stopped) return
      if (state.phase === 'authorizing' || state.phase === 'signingIn') {
        loginAttempt = state.loginAttempt
        loginPending = true
        gate.lock()
      } else if (state.phase === 'connected' && state.connected) {
        const sameAttempt = state.loginAttempt === undefined || state.loginAttempt === loginAttempt
        const completedLogin = loginPending && sameAttempt
        loginPending = false
        // Consume the login transition before refresh publishes connected again.
        if (completedLogin) void retry()
      } else if (state.phase === 'refreshing') {
        // An expired credential may become valid during this controlled refresh.
        // Its final auth validity check decides access; do not invalidate that retry.
        if (!state.connected && gate.snapshot() === 'open') gate.lock()
      } else {
        const ownsAttempt = state.loginAttempt !== undefined && state.loginAttempt === loginAttempt
        const legacy = state.loginAttempt === undefined && loginAttempt === undefined
        if (ownsAttempt || legacy) loginPending = false
        // Server-rejected credentials are diverted to idle before this phase.
        // Degraded means the platform did not accept the last catalog or refresh
        // attempt; keep an already-open gate when the local session is still valid.
        const keepOpen = state.phase === 'degraded' && state.connected && gate.snapshot() === 'open'
        if (!keepOpen) gate.lock()
      }
    },
    dispose() {
      stopped = true
      loginPending = false
      gate.dispose()
    }
  }
}

export async function startEnterpriseDesktop(options: {
  updateAppPath?: string
  signal?: AbortSignal
  desktopVersion?: string
  productName?: string
  pickLibraryDestination?: (name: string) => Promise<string | undefined>
  activateDesktop?: () => Promise<void> | void
  onAccountPoll?: () => void
  userDataPath: string
  safeStorage: SafeStorageCryptoAdapter
  fetchImpl: EnterpriseFetch
  allowInsecureLoopback: boolean
  note?: (line: string) => void
}): Promise<EnterpriseDesktopRuntime> {
  options.signal?.throwIfAborted()
  await sweepWorkbenchVerifyDirectory().catch(() => undefined)
  options.signal?.throwIfAborted()
  const lifetime = new AbortController()
  const abort = (): void => lifetime.abort(options.signal?.reason)
  const duringStartup = async <T>(operation: () => Promise<T>): Promise<T> => {
    lifetime.signal.throwIfAborted()
    let rejectAbort: () => void = () => {}
    const cancelled = new Promise<never>((_resolve, reject) => {
      rejectAbort = () => reject(lifetime.signal.reason)
      lifetime.signal.addEventListener('abort', rejectAbort, { once: true })
    })
    try { return await Promise.race([operation(), cancelled]) }
    finally { lifetime.signal.removeEventListener('abort', rejectAbort) }
  }
  const vault = new SecureEnterpriseCredentialVault(
    join(options.userDataPath, ENTERPRISE_VAULT_FILENAME),
    options.safeStorage
  )
  const listeners = new Set<(state: EnterprisePublicState) => void>()
  const authGate = createEnterpriseDesktopAuthGate(async () => {
    const state = await service.refresh()
    return { connected: service.authState().connected && state.connected, phase: state.phase }
  })
  // Exchange the web cookie once the login is connected, so the first Chat or Work request does not wait for it.
  let prefetchedKey: string | undefined
  const service = new EnterpriseService({
    userDataPath: options.userDataPath,
    onStateChange: (state) => {
      if (state.connected && state.connectionKey && state.connectionKey !== prefetchedKey) {
        prefetchedKey = state.connectionKey
        void service.webSession(state.connectionKey).catch(() => undefined)
      } else if (!state.connected) prefetchedKey = undefined
      authGate.onStateChange({ ...state, connected: state.connected && service.authState().connected })
      for (const listener of listeners) {
        try { listener(state) }
        catch { options.note?.('[enterprise] state_listener_failed') }
      }
    },
    desktopVersion: options.desktopVersion,
    productName: options.productName,
    activateDesktop: options.activateDesktop,
    pickLibraryDestination: options.pickLibraryDestination,
    vault,
    fetchImpl: options.fetchImpl,
    signal: lifetime.signal,
    allowInsecureLoopback: options.allowInsecureLoopback,
    note: (entry) => {
      const parts = [`[enterprise] ${entry.event}`]
      if (entry.status) parts.push(`status=${entry.status}`)
      if (entry.requestId) parts.push(`requestId=${entry.requestId}`)
      for (const key of ['traceId', 'upstreamTraceId', 'networkCode', 'attempt', 'phase', 'errorEventWritten', 'outcome'] as const) {
        if (entry[key] !== undefined) parts.push(`${key}=${entry[key]}`)
      }
      if (entry.clientRequestId) parts.push(`clientRequestId=${entry.clientRequestId}`)
      if (entry.conversationId) parts.push(`conversationId=${entry.conversationId}`)
      if (entry.purpose) parts.push(`purpose=${entry.purpose}`)
      if (entry.originHash) parts.push(`origin=${entry.originHash}`)
      if (entry.pluginId) parts.push(`plugin=${JSON.stringify(entry.pluginId)}`)
      if (entry.path) parts.push(`path=${JSON.stringify(entry.path)}`)
      if (entry.duration !== undefined) parts.push(`durationMs=${entry.duration}`)
      if (entry.code) parts.push(`stage=${entry.code}`)
      if (entry.protocol) parts.push(`protocol=${entry.protocol}`)
      if (entry.model) parts.push(`model=${entry.model}`)
      if (entry.timeoutMs !== undefined) parts.push(`timeoutMs=${entry.timeoutMs}`)
      if (entry.bytes !== undefined) parts.push(`bytes=${entry.bytes}`)
      for (const key of ['revision', 'errorCode', 'oldPhase', 'newPhase', 'oldModelsAvailable', 'newModelsAvailable', 'oldModelCount', 'newModelCount'] as const) {
        if (entry[key] !== undefined) parts.push(`${key}=${entry[key]}`)
      }
      options.note?.(parts.join(' '))
    }
  })
  let updates: ReturnType<typeof bindUpdateSession> | undefined
  let broker: EnterpriseCredentialBroker | undefined
  options.signal?.addEventListener('abort', abort, { once: true })
  if (options.signal?.aborted) abort()
  try {
    await duringStartup(() => service.restore())
    await duringStartup(() => authGate.retry())
    lifetime.signal.throwIfAborted()
    try {
      broker = await startEnterpriseCredentialBroker(service, {
        onAccountPoll: options.onAccountPoll,
        allowInsecureLoopback: options.allowInsecureLoopback
      })
    } catch {
      lifetime.signal.throwIfAborted()
      options.note?.('[enterprise] broker_start_failed')
    }
    lifetime.signal.throwIfAborted()
    if (options.updateAppPath && options.desktopVersion) {
      updates = bindUpdateSession(service, options.fetchImpl, options.desktopVersion, options.updateAppPath, options.userDataPath)
    }
  } catch (error) {
    lifetime.abort(error)
    options.signal?.removeEventListener('abort', abort)
    authGate.dispose()
    listeners.clear()
    const cleanup = await Promise.allSettled([broker?.stop(), service.stop()])
    const failures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length) throw new AggregateError([error, ...failures], 'Enterprise startup and cleanup failed.')
    throw error
  }
  // Session expiry does not necessarily publish a service state change.
  const authExpiryTimer = setInterval(() => {
    if (authGate.snapshot() === 'open' && !service.authState().connected) {
      updates?.signedOut()
      authGate.onStateChange({ connected: false, phase: 'idle' })
    }
  }, 1000)
  authExpiryTimer.unref()

  return {
    readMobileAccessAccount: () => service.readMobileAccessAccount(),
    subscribeMobileAccessAccount: listener => service.subscribeMobileAccessAccount(listener),
    cloudPublish: (input, signal) => service.cloudPublish(input, signal),
    onCloudPublish: listener => service.onCloudPublish(listener),
    workbenchCloudContext: input => service.workbenchCloudContext(input),
    profileUpdated: key => service.profileUpdated(key),
    profileWindowFocused: () => service.profileWindowFocused(),
    snapshot: () => service.snapshot(),
    authGateState: () => authGate.snapshot(),
    subscribeAuthGateState: listener => authGate.subscribe(listener),
    retryAuthGate: () => authGate.retry(),
    startLogin(...args) {
      authGate.onStateChange({ connected: false, phase: 'authorizing' })
      return service.startLogin(...args)
    },
    passwordLogin(input) {
      return service.passwordLogin(input)
    },
    loadCaptcha(base, options) {
      return service.loadCaptcha(base, options)
    },
    invalidateCaptcha() {
      service.invalidateCaptcha()
    },
    abandonLoginAttempt() {
      service.abandonLoginAttempt()
    },
    refreshIfExpiring() {
      return service.refreshIfExpiring()
    },
    submitManualTicket: ticket => service.submitManualTicket(ticket),
    cancelLogin() {
      authGate.onStateChange({ connected: false, phase: 'idle' })
      return service.cancelLogin()
    },
    libraryRoute: id => service.libraryRoute(id),
    webSession: (key, options) => service.webSession(key, options),
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async readThirdPartyPolicy() {
      const closed = { allowThirdPartyPlugins: false, allowThirdPartyWorkbenches: false }
      const state = service.snapshot()
      if (!state.connected || !state.connectionKey) return closed
      try {
        const result = await service.marketRequest({
          path: '/api/v1/dsh/market/capabilities',
          connectionKey: state.connectionKey
        })
        const envelope = JSON.parse(result.bytes.toString('utf8')) as { status_code?: unknown, data?: unknown }
        return parseThirdPartyPolicy(envelope?.status_code === 200 ? envelope.data : undefined)
      } catch {
        return closed
      }
    },
    harnessEnvironment: () => broker?.environment() ?? {},
    rotateCapability() {
      broker?.rotateCapability()
    },
    async stop() {
      updates?.dispose()
      lifetime.abort()
      options.signal?.removeEventListener('abort', abort)
      clearInterval(authExpiryTimer)
      authGate.dispose()
      listeners.clear()
      try { await broker?.stop() }
      finally { await service.stop() }
    }
  }
}
