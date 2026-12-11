import type { EnterpriseDesktopRuntime } from './enterprise-desktop'
import type { AuthGateState } from './auth-gate'

export interface LoginGatePresentation {
  gateState: AuthGateState
  phase: string
  canRetry: boolean
  base?: string
  error?: string
}

/** Owns login actions independently of the Harness document and its reloads. */
export class LoginGateController {
  private disposed = false
  private generation = 0
  private authorizationUrl: string | undefined
  private base: string | undefined
  private error: string | undefined
  private busyAction: string | undefined
  private hadSession = false
  private readonly unsubscribe: Array<() => void>
  private readonly waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>()

  constructor(
    private readonly desktop: EnterpriseDesktopRuntime,
    private readonly render: (state: LoginGatePresentation) => void,
    private readonly openBrowser: (url: string) => Promise<void>
  ) {
    this.unsubscribe = [desktop.subscribe(() => this.publish()), desktop.subscribeAuthGateState(() => this.publish())]
    this.publish()
  }

  setBase(base: string): void {
    this.base = base
    this.publish()
  }

  waitForAccess(signal?: AbortSignal): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('Enterprise login gate is stopping.'))
    if (signal?.aborted) return Promise.reject(new Error('Enterprise login wait cancelled.'))
    if (this.desktop.authGateState() === 'open') return Promise.resolve()
    return new Promise((resolve, reject) => {
      const cleanup = (): void => {
        this.waiters.delete(waiter)
        signal?.removeEventListener('abort', abort)
      }
      const waiter = {
        resolve: () => { cleanup(); resolve() },
        reject: (error: Error) => { cleanup(); reject(error) }
      }
      const abort = (): void => waiter.reject(new Error('Enterprise login wait cancelled.'))
      this.waiters.add(waiter)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  async action(action: string, value?: string): Promise<void> {
    if (this.disposed) return
    if (action === 'retry' && (this.busyAction || this.desktop.authGateState() === 'checking')) return
    const generation = ++this.generation
    this.error = undefined
    this.busyAction = ['login', 'manual', 'retry'].includes(action) ? action : undefined
    if (this.busyAction) this.publish()
    try {
      switch (action) {
        case 'login': {
          if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw new Error('Invalid enterprise server address.')
          this.base = value.trim()
          this.authorizationUrl = undefined
          const result = await this.desktop.startLogin(this.base)
          if (this.disposed || generation !== this.generation) return
          // startLogin parses this URL through the platform contract before returning it.
          this.authorizationUrl = result.authorizationUrl
          await this.openBrowser(result.authorizationUrl)
          break
        }
        case 'reopen':
          if (!this.authorizationUrl || this.desktop.snapshot().phase !== 'authorizing') throw new Error('No browser authorization is pending.')
          await this.openBrowser(this.authorizationUrl)
          break
        case 'cancel':
          this.authorizationUrl = undefined
          await this.desktop.cancelLogin()
          break
        case 'retry': {
          if (!this.hasRetrySession()) {
            this.error = 'login_required'
            break
          }
          const result = await this.desktop.retryAuthGate()
          if (this.disposed || generation !== this.generation) return
          if (result !== 'open') this.error = this.hasRetrySession() ? 'login_verification_failed' : 'login_required'
          break
        }
        case 'manual':
          if (typeof value !== 'string' || !value.trim() || value.length > 32768) throw new Error('Invalid one-time login code.')
          await this.desktop.submitManualTicket(value.trim())
          break
        default: throw new Error('Unknown login action.')
      }
    } catch {
      if (!this.disposed && generation === this.generation) {
        this.error = action === 'retry'
          ? this.hasRetrySession() ? 'login_verification_failed' : 'login_required'
          : 'login_action_failed'
      }
    }
    if (!this.disposed && generation === this.generation) {
      this.busyAction = undefined
      this.publish()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    ++this.generation
    for (const unsubscribe of this.unsubscribe) unsubscribe()
    for (const waiter of this.waiters) waiter.reject(new Error('Enterprise login gate is stopping.'))
    this.waiters.clear()
  }

  private hasRetrySession(): boolean {
    const state = this.desktop.snapshot()
    return state.connected === true && ['connected', 'degraded', 'refreshing'].includes(state.phase)
  }

  private publish(): void {
    if (this.disposed) return
    const state = this.desktop.snapshot()
    const gateState = this.desktop.authGateState()
    // Initial idle publications also occur during startLogin; only end an
    // observed session, so a first-time authorization keeps its generation.
    if (this.hadSession && gateState !== 'open' && !state.connected && state.phase === 'idle' && !state.error) {
      this.hadSession = false
      ++this.generation
      this.error = undefined
      this.busyAction = undefined
      this.authorizationUrl = undefined
    }
    if (state.connected || gateState === 'open') this.hadSession = true
    if (gateState === 'open') {
      this.error = undefined
      this.authorizationUrl = undefined
      for (const waiter of this.waiters) waiter.resolve()
      this.waiters.clear()
    }
    this.render({
      gateState: this.busyAction ? 'checking' : gateState,
      phase: this.busyAction === 'login' && state.phase !== 'authorizing' ? 'starting' : state.phase,
      canRetry: this.hasRetrySession(),
      base: this.base ?? state.base,
      error: this.error ?? state.error
    })
  }
}
