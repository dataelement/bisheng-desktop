import { randomBytes } from 'node:crypto'
import { isInsecurePrivateHttpOrigin, normalizeEnterpriseServerUrl } from 'dsh-desktop-enterprise/deep-link'
import type { EnterpriseDesktopRuntime } from './enterprise-desktop'
import type { AuthGateState } from './auth-gate'

export interface LoginGatePresentation {
  gateState: AuthGateState
  phase: string
  canRetry: boolean
  base?: string
  confirmationId?: string
  error?: string
  errorCode?: string
  mode?: 'browser' | 'password'
  captchaImage?: string
}

/** Owns login actions independently of the Harness document and its reloads. */
export class LoginGateController {
  private disposed = false
  private generation = 0
  private authorizationUrl: string | undefined
  private base: string | undefined
  private httpConfirmation: { id: string; base: string; purpose: 'browser' | 'captcha' | 'password' } | undefined
  private error: string | undefined
  private busyAction: string | undefined
  private hadSession = false
  // An untouched default tab must not block recovery of a saved session.
  private mode: 'browser' | 'password' | undefined
  private captchaImage: string | undefined
  private pendingPassword: { submissionId: string, base: string } | undefined
  private readonly unsubscribe: Array<() => void>
  private readonly waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>()

  constructor(
    private readonly desktop: EnterpriseDesktopRuntime,
    private readonly render: (state: LoginGatePresentation) => void,
    private readonly openBrowser: (url: string) => Promise<void>,
    private readonly passwordBridge: {
      takePasswordSubmission?: (id: string) => Promise<unknown>
      clearPasswordSubmissions?: () => void
    } = {}
  ) {
    this.unsubscribe = [desktop.subscribe(() => this.publish()), desktop.subscribeAuthGateState(() => this.publish())]
    this.publish()
  }

  setBase(base: string): void {
    const previous = this.base
    this.httpConfirmation = undefined
    this.pendingPassword = undefined
    this.captchaImage = undefined
    this.base = base
    this.passwordBridge.clearPasswordSubmissions?.()
    this.desktop.invalidateCaptcha()
    // The browser return link restates the server already being authorized.
    // Abandoning that attempt invalidates the ticket exchange and leaves the
    // gate on the checking screen. A different server still replaces it.
    const state = this.desktop.snapshot()
    const phase = state.phase
    const inFlight = phase === 'authorizing' || phase === 'refreshing' || phase === 'signingIn'
    const sameServer = base === previous || base === state.base
    if (!inFlight || !sameServer) this.desktop.abandonLoginAttempt()
    this.publish()
  }

  blocksRecovery(): boolean {
    return this.mode === 'password' || this.httpConfirmation !== undefined || this.busyAction !== undefined || this.pendingPassword !== undefined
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

  async action(action: string, value?: string | { base?: string, identityTicket?: string, confirmationId?: string, submissionId?: string, mode?: string }): Promise<void> {
    if (this.disposed) return
    const field = (key: 'base' | 'identityTicket' | 'confirmationId' | 'submissionId' | 'mode'): string | undefined => {
      if (typeof value === 'string') return key === 'mode' || key === 'submissionId' ? undefined : value
      return value?.[key]
    }
    if (action === 'retry' && (this.busyAction || this.desktop.authGateState() === 'checking')) return
    // Only the current prompt can approve its displayed address, once.
    const pending = this.httpConfirmation
    if ((action === 'confirmHttp' || action === 'dismissHttp') && (!pending || field('confirmationId') !== pending.id)) return
    this.httpConfirmation = undefined
    const generation = ++this.generation
    this.error = undefined
    this.busyAction = ['manual', 'retry'].includes(action) ? action : undefined
    if (this.busyAction) this.publish()
    try {
      switch (action) {
        case 'dismissHttp':
          this.pendingPassword = undefined
          this.passwordBridge.clearPasswordSubmissions?.()
          break
        case 'confirmHttp':
        case 'login': {
          if (action === 'confirmHttp' && pending?.purpose === 'password' && this.pendingPassword) {
            const queued = this.pendingPassword
            this.pendingPassword = undefined
            await this.submitPassword(queued.submissionId, queued.base, true, generation)
            break
          }
          if (action === 'confirmHttp' && pending?.purpose === 'captcha') {
            await this.refreshCaptcha(pending.base, true, generation)
            break
          }
          const confirmed = action === 'confirmHttp' ? pending : undefined
          this.mode = 'browser'
          const base = confirmed?.base ?? previewLoginBase(field('base'))
          this.base = base
          this.authorizationUrl = undefined
          if (!confirmed && isInsecurePrivateHttpOrigin(base)) {
            this.httpConfirmation = { id: randomBytes(16).toString('hex'), base, purpose: 'browser' }
            break
          }
          this.busyAction = 'login'
          this.publish()
          const result = confirmed
            ? await this.desktop.startLogin(base, { confirmInsecurePrivateHttp: true })
            : await this.desktop.startLogin(base)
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
        case 'manual': {
          const ticket = field('identityTicket')
          if (!ticket || !ticket.trim() || ticket.length > 32768) throw new Error('Invalid one-time login code.')
          await this.desktop.submitManualTicket(ticket.trim())
          break
        }
        case 'mode': {
          const next = field('mode')
          if (next !== 'browser' && next !== 'password') break
          if (next === this.mode || this.desktop.snapshot().phase === 'signingIn') break
          this.mode = next
          this.pendingPassword = undefined
          this.captchaImage = undefined
          this.passwordBridge.clearPasswordSubmissions?.()
          this.desktop.invalidateCaptcha()
          this.desktop.abandonLoginAttempt()
          if (next === 'password' && this.base && !isInsecurePrivateHttpOrigin(this.base)) {
            // Start expanding the form without waiting for the captcha request.
            this.publish()
            await this.refreshCaptcha(this.base, false, generation)
          }
          break
        }
        case 'captcha': {
          const base = previewLoginBase(field('base'))
          this.base = base
          if (isInsecurePrivateHttpOrigin(base)) {
            this.httpConfirmation = { id: randomBytes(16).toString('hex'), base, purpose: 'captcha' }
            break
          }
          await this.refreshCaptcha(base, false, generation)
          break
        }
        case 'passwordLogin': {
          const submissionId = field('submissionId')
          const base = previewLoginBase(field('base'))
          if (!submissionId || !/^[a-f0-9]{32}$/u.test(submissionId)) break
          this.base = base
          this.mode = 'password'
          if (isInsecurePrivateHttpOrigin(base)) {
            this.pendingPassword = { submissionId, base }
            this.httpConfirmation = { id: randomBytes(16).toString('hex'), base, purpose: 'password' }
            break
          }
          await this.submitPassword(submissionId, base, false, generation)
          break
        }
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
    this.httpConfirmation = undefined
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
    if (gateState !== 'locked' || state.phase === 'authorizing') this.httpConfirmation = undefined
    // Initial idle publications also occur during startLogin; only end an
    // observed session, so a first-time authorization keeps its generation.
    if (this.hadSession && gateState !== 'open' && !state.connected && state.phase === 'idle' && !state.error) {
      this.hadSession = false
      ++this.generation
      this.error = undefined
      this.busyAction = undefined
      this.authorizationUrl = undefined
      this.httpConfirmation = undefined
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
      canRetry: !this.httpConfirmation && this.hasRetrySession(),
      base: this.base ?? state.base,
      ...(this.httpConfirmation ? { confirmationId: this.httpConfirmation.id } : {}),
      error: this.httpConfirmation ? undefined : this.error ?? state.errorCode ?? state.error,
      mode: this.mode ?? (state.phase === 'authorizing' ? 'browser' : 'password'),
      ...(this.captchaImage ? { captchaImage: this.captchaImage } : {})
    })
  }

  private async refreshCaptcha(base: string, confirmed: boolean, generation: number): Promise<void> {
    try {
      const captcha = await this.desktop.loadCaptcha(base, { confirmInsecurePrivateHttp: confirmed })
      if (this.disposed || generation !== this.generation) return
      this.captchaImage = captcha.image
    } catch {
      if (!this.disposed && generation === this.generation) this.error = 'network'
    }
  }

  private async submitPassword(submissionId: string, base: string, confirmed: boolean, generation: number): Promise<void> {
    const taken = await this.passwordBridge.takePasswordSubmission?.(submissionId)
    if (this.disposed || generation !== this.generation) return
    if (!taken || typeof taken !== 'object') {
      this.error = 'login_action_failed'
      return
    }
    const submission = taken as { submissionId?: unknown, base?: unknown, username?: unknown, password?: unknown, captcha?: unknown }
    let submittedBase = ''
    try {
      submittedBase = typeof submission.base === 'string'
        ? normalizeEnterpriseServerUrl(submission.base, { allowInsecurePrivateHttp: true })
        : ''
    } catch {
      submittedBase = ''
    }
    if (submission.submissionId !== submissionId || submittedBase !== base) {
      this.error = 'login_action_failed'
      return
    }
    if (typeof submission.username !== 'string' || typeof submission.password !== 'string') {
      this.error = 'password_invalid'
      return
    }
    this.busyAction = 'password'
    this.publish()
    const state = await this.desktop.passwordLogin({
      base,
      username: submission.username,
      password: submission.password,
      ...(typeof submission.captcha === 'string' && submission.captcha ? { captcha: submission.captcha } : {}),
      ...(confirmed ? { confirmInsecurePrivateHttp: true } : {})
    })
    if (this.disposed || generation !== this.generation) return
    const failed = state.phase !== 'connected' && state.phase !== 'refreshing'
    if (failed && state.errorCode) this.error = state.errorCode
    const submittedCaptcha = typeof submission.captcha === 'string' && submission.captcha
    // captcha_invalid also means the server started requiring a code the form never loaded.
    if (failed && (this.captchaImage || submittedCaptcha || state.errorCode === 'captcha_invalid')) {
      this.captchaImage = undefined
      this.desktop.invalidateCaptcha()
      await this.refreshCaptcha(base, confirmed, generation)
    }
  }
}

function previewLoginBase(value?: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) throw new Error('Invalid enterprise server address.')
  // Permit HTTP only for local inspection. The service still requires explicit consent.
  const base = normalizeEnterpriseServerUrl(value.trim(), { allowInsecurePrivateHttp: true })
  if (base.length > 2048) throw new Error('Enterprise server address is too long to display.')
  return base
}
