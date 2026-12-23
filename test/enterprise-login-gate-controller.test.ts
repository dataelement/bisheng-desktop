import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AuthGateState } from '../packages/dsh-desktop-enterprise/desktop/auth-gate'
import type { EnterpriseDesktopRuntime } from '../packages/dsh-desktop-enterprise/desktop/enterprise-desktop'
import type { EnterpriseLoginStartResult, EnterprisePublicState } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { LoginGateController, type LoginGatePresentation } from '../packages/dsh-desktop-enterprise/desktop/login-gate-controller'

const BASE = 'https://enterprise.example'
const AUTHORIZATION_URL = `${BASE}/authorize?state=fixture-browser-secret`
const loginResult = { authorizationUrl: AUTHORIZATION_URL, expiresIn: 300, base: BASE }

function deferred<T>() {
  let resolve: (value: T) => void = () => {}
  let reject: (reason: Error) => void = () => {}
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

const controllers: LoginGateController[] = []
afterEach(() => { for (const controller of controllers.splice(0)) controller.dispose() })

function setup(
  initialGate: AuthGateState = 'locked',
  passwordBridge: {
    takePasswordSubmission?: (id: string) => Promise<unknown>
    clearPasswordSubmissions?: () => void
  } = {}
) {
  let gate = initialGate
  let state: EnterprisePublicState = {
    connected: false, secureStorageAvailable: true, phase: 'idle', revision: 0,
    models: [], modelsAvailable: false, base: BASE
  }
  const stateListeners = new Set<(state: EnterprisePublicState) => void>()
  const gateListeners = new Set<(state: AuthGateState) => void>()
  const unsubscribeState = vi.fn()
  const unsubscribeGate = vi.fn()
  // Unused runtime capabilities fail loudly if the controller expands its dependencies.
  const unused = () => { throw new Error('Unexpected runtime capability') }
  const startLogin = vi.fn<EnterpriseDesktopRuntime['startLogin']>().mockResolvedValue(loginResult)
  const cancelLogin = vi.fn<EnterpriseDesktopRuntime['cancelLogin']>().mockImplementation(async () => state)
  const submitManualTicket = vi.fn<EnterpriseDesktopRuntime['submitManualTicket']>().mockImplementation(async () => state)
  const retryAuthGate = vi.fn<EnterpriseDesktopRuntime['retryAuthGate']>().mockImplementation(async () => gate)
  const passwordLogin = vi.fn<EnterpriseDesktopRuntime['passwordLogin']>(async () => state)
  const loadCaptcha = vi.fn<EnterpriseDesktopRuntime['loadCaptcha']>(async () => ({ required: false }))
  const invalidateCaptcha = vi.fn()
  const abandonLoginAttempt = vi.fn()
  const desktop: EnterpriseDesktopRuntime = {
    snapshot: () => state, authGateState: () => gate, startLogin, cancelLogin, submitManualTicket, retryAuthGate,
    subscribe(listener) {
      stateListeners.add(listener)
      return () => { unsubscribeState(); stateListeners.delete(listener) }
    },
    subscribeAuthGateState(listener) {
      gateListeners.add(listener)
      return () => { unsubscribeGate(); gateListeners.delete(listener) }
    },
    passwordLogin, loadCaptcha,
    invalidateCaptcha, abandonLoginAttempt,
    refreshIfExpiring: unused,
    readMobileAccessAccount: unused, subscribeMobileAccessAccount: unused, cloudPublish: unused,
    workbenchCloudContext: unused, onCloudPublish: unused, profileUpdated: unused, profileWindowFocused: unused,
    webSession: unused, readThirdPartyPolicy: unused, harnessEnvironment: unused, rotateCapability: unused, stop: unused
  }
  const render = vi.fn<(state: LoginGatePresentation) => void>()
  const openBrowser = vi.fn<(url: string) => Promise<void>>().mockResolvedValue(undefined)
  const controller = new LoginGateController(desktop, render, openBrowser, passwordBridge)
  controllers.push(controller)
  return {
    controller, render, openBrowser, startLogin, cancelLogin, submitManualTicket, retryAuthGate,
    passwordLogin, loadCaptcha, invalidateCaptcha, abandonLoginAttempt,
    unsubscribeState, unsubscribeGate, stateListeners, gateListeners,
    publishState(patch: Partial<EnterprisePublicState>) {
      state = { ...state, ...patch }
      for (const listener of stateListeners) listener(state)
    },
    publishGate(next: AuthGateState) {
      gate = next
      for (const listener of gateListeners) listener(gate)
    },
    logoutThroughGate() {
      state = { ...state, connected: false, phase: 'idle', error: undefined }
      gate = 'locked'
      for (const listener of gateListeners) listener(gate)
      for (const listener of stateListeners) listener(state)
    }
  }
}

describe('LoginGateController', () => {
  it('requires one explicit confirmation for the normalized HTTP address before starting login', async () => {
    const f = setup()
    const base = 'http://192.168.1.20:3006/platform'
    await f.controller.action('login', '  ' + base + '/  ')
    const prompt = f.render.mock.lastCall?.[0]
    expect(prompt).toMatchObject({ base, gateState: 'locked', canRetry: false, confirmationId: expect.any(String) })
    expect(f.startLogin).not.toHaveBeenCalled()
    expect(f.openBrowser).not.toHaveBeenCalled()
    await f.controller.action('confirmHttp', 'wrong')
    expect(f.startLogin).not.toHaveBeenCalled()
    const started = f.controller.action('confirmHttp', prompt?.confirmationId)
    await f.controller.action('confirmHttp', prompt?.confirmationId)
    await started
    expect(f.startLogin).toHaveBeenCalledExactlyOnceWith(base, { confirmInsecurePrivateHttp: true })
    expect(f.openBrowser).toHaveBeenCalledExactlyOnceWith(AUTHORIZATION_URL)
    expect(f.render.mock.lastCall?.[0].confirmationId).toBeUndefined()
    await f.controller.action('login', base)
    expect(f.render.mock.lastCall?.[0].confirmationId).toBeTruthy()
    expect(f.startLogin).toHaveBeenCalledOnce()
  })

  it('dismisses locally, preserves the address and rejects stale decisions after an address change', async () => {
    const f = setup()
    const base = 'http://enterprise.example'
    await f.controller.action('login', base)
    const id = f.render.mock.lastCall?.[0].confirmationId
    await f.controller.action('dismissHttp', id)
    expect(f.render.mock.lastCall?.[0]).toMatchObject({ gateState: 'locked', base, error: undefined })
    expect(f.render.mock.lastCall?.[0].confirmationId).toBeUndefined()
    expect(f.cancelLogin).not.toHaveBeenCalled()
    await f.controller.action('confirmHttp', id)
    await f.controller.action('login', base)
    const next = f.render.mock.lastCall?.[0].confirmationId
    expect(next).not.toBe(id)
    await f.controller.action('confirmHttp', id)
    f.controller.setBase('http://other.example')
    await f.controller.action('confirmHttp', next)
    expect(f.startLogin).not.toHaveBeenCalled()
    expect(f.openBrowser).not.toHaveBeenCalled()
  })

  it.each(['https://enterprise.example', 'http://127.0.0.1:8080', 'http://[::1]:8080'])('starts %s without HTTP consent', async base => {
    const f = setup()
    await f.controller.action('login', base)
    expect(f.startLogin).toHaveBeenCalledExactlyOnceWith(base)
    expect(f.render.mock.calls.some(([state]) => state.confirmationId)).toBe(false)
  })

  it('does not display credentials or accept a confirmation for an invalid address', async () => {
    const f = setup()
    await f.controller.action('login', 'http://private:secret@enterprise.example')
    expect(f.render.mock.lastCall?.[0].error).toBe('login_action_failed')
    expect(JSON.stringify(f.render.mock.calls)).not.toContain('secret')
    await f.controller.action('confirmHttp')
    expect(f.startLogin).not.toHaveBeenCalled()
  })

  it('clears verification errors on successful access and clean logout', async () => {
    const f = setup()
    f.publishState({ connected: true, phase: 'degraded' })
    await f.controller.action('retry')
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'login_verification_failed' }))
    f.publishState({ connected: true, phase: 'connected' })
    f.publishGate('open')
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: undefined }))
    const start = f.render.mock.calls.length
    f.logoutThroughGate()
    for (const [state] of f.render.mock.calls.slice(start)) expect(state).toMatchObject({ error: undefined, canRetry: false, gateState: 'locked' })
  })

  it.each(['resolve', 'reject'] as const)('does not restore a retry error when it %ss after logout', async outcome => {
    const f = setup()
    f.publishState({ connected: true, phase: 'degraded' })
    const result = deferred<AuthGateState>()
    f.retryAuthGate.mockReturnValue(result.promise)
    const retrying = f.controller.action('retry')
    f.logoutThroughGate()
    const count = f.render.mock.calls.length
    if (outcome === 'resolve') result.resolve('locked')
    else result.reject(new Error('private retry error'))
    await retrying
    expect(f.render).toHaveBeenCalledTimes(count)
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: undefined, canRetry: false, gateState: 'locked' }))
  })

  it('keeps first-time login alive through a clean idle publication', async () => {
    const f = setup()
    f.startLogin.mockImplementation(async () => {
      f.publishState({ phase: 'idle', connected: false, error: undefined })
      return loginResult
    })
    await f.controller.action('login', BASE)
    expect(f.openBrowser).toHaveBeenCalledExactlyOnceWith(AUTHORIZATION_URL)
  })

  it('retains service errors when a session ends with an error', () => {
    const f = setup()
    f.publishState({ connected: true, phase: 'connected' })
    f.publishState({ connected: false, phase: 'idle', error: 'authorization_expired' })
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'authorization_expired', canRetry: false }))
  })

  it('rejects retry without a session initially and after logout', async () => {
    const f = setup()
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ canRetry: false }))
    await f.controller.action('retry')
    expect(f.retryAuthGate).not.toHaveBeenCalled()
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'login_required' }))
    f.publishState({ connected: true, phase: 'degraded' })
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ canRetry: true }))
    f.publishState({ connected: false, phase: 'idle' })
    await f.controller.action('retry')
    expect(f.retryAuthGate).not.toHaveBeenCalled()
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ canRetry: false, error: 'login_required' }))
  })

  it('disallows retry during browser authorization even with an older session', async () => {
    const f = setup()
    f.publishState({ connected: true, phase: 'authorizing' })
    await f.controller.action('retry')
    expect(f.retryAuthGate).not.toHaveBeenCalled()
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ canRetry: false, error: 'login_required' }))
  })

  it('retries a degraded session once and displays a locked result', async () => {
    const f = setup()
    f.publishState({ connected: true, phase: 'degraded' })
    const result = deferred<AuthGateState>()
    f.retryAuthGate.mockReturnValue(result.promise)
    const retrying = f.controller.action('retry')
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ canRetry: true, gateState: 'checking' }))
    await f.controller.action('retry')
    expect(f.retryAuthGate).toHaveBeenCalledOnce()
    result.resolve('locked')
    await retrying
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', error: 'login_verification_failed' }))
  })

  it('ignores an old retry result after a new browser login starts', async () => {
    const f = setup()
    f.publishState({ connected: true, phase: 'degraded' })
    const result = deferred<AuthGateState>()
    f.retryAuthGate.mockReturnValue(result.promise)
    const retrying = f.controller.action('retry')
    await f.controller.action('login', BASE)
    const count = f.render.mock.calls.length
    result.resolve('locked')
    await retrying
    expect(f.render).toHaveBeenCalledTimes(count)
    expect(f.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: undefined }))
  })

  it('cancels one startup wait without cancelling login or other waiters', async () => {
    const { controller, publishGate } = setup()
    const abort = new AbortController()
    const remove = vi.spyOn(abort.signal, 'removeEventListener')
    const cancelled = expect(controller.waitForAccess(abort.signal)).rejects.toThrow('cancelled')
    const remaining = controller.waitForAccess()
    abort.abort()
    await cancelled
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
    publishGate('open')
    await remaining
    await expect(controller.waitForAccess(abort.signal)).rejects.toThrow('cancelled')
    controller.dispose()
  })

  it('renders the initial state and immediately grants access when already open', async () => {
    const { controller, render } = setup('open')
    expect(render).toHaveBeenCalledExactlyOnceWith({ gateState: 'open', phase: 'idle', canRetry: false, base: BASE, error: undefined, mode: 'password' })
    await expect(controller.waitForAccess()).resolves.toBeUndefined()
  })

  it('waits for the gate to open, including multiple waiters and later relocking', async () => {
    const { controller, publishState, publishGate, render } = setup()
    const granted = vi.fn()
    const first = controller.waitForAccess().then(granted)
    const second = controller.waitForAccess().then(granted)
    publishState({ phase: 'connected', connected: true })
    publishGate('checking')
    await Promise.resolve()
    expect(granted).not.toHaveBeenCalled()
    expect(render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'checking', phase: 'connected' }))
    publishGate('open')
    await Promise.all([first, second])
    expect(granted).toHaveBeenCalledTimes(2)
    publishGate('locked')
    const next = controller.waitForAccess().then(granted)
    await Promise.resolve()
    expect(granted).toHaveBeenCalledTimes(2)
    publishGate('open')
    await next
    expect(granted).toHaveBeenCalledTimes(3)
  })

  it('rejects pending and future access waits and unsubscribes exactly once on disposal', async () => {
    const fixture = setup()
    const first = expect(fixture.controller.waitForAccess()).rejects.toThrow('stopping')
    const second = expect(fixture.controller.waitForAccess()).rejects.toThrow('stopping')
    fixture.controller.dispose()
    fixture.controller.dispose()
    await Promise.all([first, second])
    await expect(fixture.controller.waitForAccess()).rejects.toThrow('stopping')
    expect(fixture.unsubscribeState).toHaveBeenCalledTimes(1)
    expect(fixture.unsubscribeGate).toHaveBeenCalledTimes(1)
    expect(fixture.stateListeners.size).toBe(0)
    expect(fixture.gateListeners.size).toBe(0)
    const count = fixture.render.mock.calls.length
    fixture.publishGate('open')
    fixture.publishState({ phase: 'connected' })
    fixture.controller.setBase('https://changed.example')
    await fixture.controller.action('login', BASE)
    expect(fixture.render).toHaveBeenCalledTimes(count)
    expect(fixture.startLogin).not.toHaveBeenCalled()
  })

  it('keeps an in-flight browser login when the return link only restates the server', async () => {
    const fixture = setup()
    await fixture.controller.action('login', BASE)
    fixture.publishState({ phase: 'authorizing' })
    fixture.controller.setBase(BASE)
    expect(fixture.abandonLoginAttempt).not.toHaveBeenCalled()
    fixture.publishState({ phase: 'refreshing' })
    fixture.controller.setBase(BASE)
    expect(fixture.abandonLoginAttempt).not.toHaveBeenCalled()
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ base: BASE, phase: 'refreshing' }))
  })

  it('abandons an in-flight browser login when the return link names another server', async () => {
    const fixture = setup()
    await fixture.controller.action('login', BASE)
    fixture.publishState({ phase: 'authorizing', base: BASE })
    fixture.controller.setBase('https://other.example')
    expect(fixture.abandonLoginAttempt).toHaveBeenCalledOnce()
  })

  it('starts browser login with a trimmed base and reopens only while authorizing', async () => {
    const fixture = setup()
    fixture.controller.setBase('https://configured.example')
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ base: 'https://configured.example' }))
    await fixture.controller.action('login', `  ${BASE}  `)
    expect(fixture.startLogin).toHaveBeenCalledExactlyOnceWith(BASE)
    expect(fixture.openBrowser).toHaveBeenCalledExactlyOnceWith(AUTHORIZATION_URL)
    fixture.publishState({ phase: 'authorizing' })
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).toHaveBeenCalledTimes(2)
    fixture.publishState({ phase: 'idle' })
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).toHaveBeenCalledTimes(2)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'login_action_failed', gateState: 'locked' }))
  })

  it('cancels browser login and discards the saved authorization URL', async () => {
    const fixture = setup()
    await fixture.controller.action('login', BASE)
    fixture.publishState({ phase: 'authorizing' })
    await fixture.controller.action('cancel')
    expect(fixture.cancelLogin).toHaveBeenCalledExactlyOnceWith()
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).toHaveBeenCalledTimes(1)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'login_action_failed' }))
  })

  it('forwards manual codes and retry without granting access from their return values', async () => {
    const fixture = setup()
    fixture.publishState({ connected: true, phase: 'degraded' })
    const granted = vi.fn()
    const waiting = fixture.controller.waitForAccess().then(granted)
    fixture.retryAuthGate.mockResolvedValue('open')
    await fixture.controller.action('manual', '  fixture-one-time-ticket  ')
    expect(fixture.submitManualTicket).toHaveBeenCalledExactlyOnceWith('fixture-one-time-ticket')
    await fixture.controller.action('retry')
    expect(fixture.retryAuthGate).toHaveBeenCalledExactlyOnceWith()
    expect(granted).not.toHaveBeenCalled()
    fixture.publishGate('open')
    await waiting
    expect(granted).toHaveBeenCalledTimes(1)
  })

  it('does not open the browser when an old start completes after cancellation', async () => {
    const fixture = setup()
    const pending = deferred<EnterpriseLoginStartResult>()
    fixture.startLogin.mockReturnValue(pending.promise)
    const starting = fixture.controller.action('login', BASE)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'checking', phase: 'starting' }))
    fixture.publishState({ phase: 'idle' })
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'checking', phase: 'starting' }))
    await fixture.controller.action('cancel')
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', phase: 'idle' }))
    const count = fixture.render.mock.calls.length
    pending.resolve(loginResult)
    await starting
    expect(fixture.openBrowser).not.toHaveBeenCalled()
    expect(fixture.render).toHaveBeenCalledTimes(count)
    fixture.publishState({ phase: 'authorizing' })
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).not.toHaveBeenCalled()
  })

  it('ignores an older login result after a newer login starts', async () => {
    const fixture = setup()
    const old = deferred<EnterpriseLoginStartResult>()
    fixture.startLogin.mockReturnValueOnce(old.promise)
    const starting = fixture.controller.action('login', BASE)
    const currentUrl = 'https://new.example/authorize'
    fixture.startLogin.mockResolvedValueOnce({ ...loginResult, authorizationUrl: currentUrl })
    await fixture.controller.action('login', 'https://new.example')
    old.resolve(loginResult)
    await starting
    expect(fixture.openBrowser).toHaveBeenCalledExactlyOnceWith(currentUrl)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ base: 'https://new.example' }))
  })

  it.each(['resolve', 'reject'] as const)('ignores a pending start that %ss after disposal', async outcome => {
    const fixture = setup()
    const pending = deferred<EnterpriseLoginStartResult>()
    fixture.startLogin.mockReturnValue(pending.promise)
    const starting = fixture.controller.action('login', BASE)
    fixture.controller.dispose()
    const count = fixture.render.mock.calls.length
    if (outcome === 'resolve') pending.resolve(loginResult)
    else pending.reject(new Error('fixture-sensitive-start-error'))
    await starting
    expect(fixture.openBrowser).not.toHaveBeenCalled()
    expect(fixture.render).toHaveBeenCalledTimes(count)
  })

  it('does not publish browser completion errors after disposal', async () => {
    const fixture = setup()
    const pending = deferred<void>()
    fixture.openBrowser.mockReturnValue(pending.promise)
    const starting = fixture.controller.action('login', BASE)
    await Promise.resolve()
    expect(fixture.openBrowser).toHaveBeenCalledTimes(1)
    fixture.controller.dispose()
    const count = fixture.render.mock.calls.length
    pending.reject(new Error('browser failed'))
    await starting
    expect(fixture.render).toHaveBeenCalledTimes(count)
  })

  it('keeps the gate locked on browser failure and supports reopening the same authorization', async () => {
    const fixture = setup()
    fixture.openBrowser.mockRejectedValueOnce(new Error('fixture-browser-private-detail'))
    await fixture.controller.action('login', BASE)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', error: 'login_action_failed' }))
    expect(JSON.stringify(fixture.render.mock.calls)).not.toContain('fixture-browser-private-detail')
    fixture.publishState({ phase: 'authorizing' })
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).toHaveBeenNthCalledWith(2, AUTHORIZATION_URL)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: undefined }))
    fixture.publishGate('open')
    fixture.publishGate('locked')
    await fixture.controller.action('reopen')
    expect(fixture.openBrowser).toHaveBeenCalledTimes(2)
  })

  it('never includes manual tickets, authorization URLs, or thrown error details in presentations', async () => {
    const fixture = setup()
    const ticket = 'fixture-sensitive-manual-ticket'
    const secret = 'fixture-sensitive-backend-detail'
    await fixture.controller.action('login', BASE)
    fixture.submitManualTicket.mockRejectedValue(new Error(`${ticket}: ${secret}`))
    await fixture.controller.action('manual', ticket)
    const output = JSON.stringify(fixture.render.mock.calls)
    expect(output).not.toContain(ticket)
    expect(output).not.toContain(secret)
    expect(output).not.toContain(AUTHORIZATION_URL)
    expect(output).not.toContain('authorizationUrl')
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'login_action_failed', gateState: 'locked' }))
  })

  it.each(['login', 'reopen', 'cancel', 'manual', 'retry'])('keeps access locked when %s fails and allows recovery', async action => {
    const fixture = setup()
    fixture.publishState({ connected: true, phase: 'degraded' })
    const failure = new Error('fixture-private-failure')
    fixture.startLogin.mockRejectedValue(failure)
    fixture.cancelLogin.mockRejectedValue(failure)
    fixture.submitManualTicket.mockRejectedValue(failure)
    fixture.retryAuthGate.mockRejectedValue(failure)
    const granted = vi.fn()
    const waiting = fixture.controller.waitForAccess().then(granted)
    await expect(fixture.controller.action(action, action === 'login' ? BASE : 'fixture-ticket')).resolves.toBeUndefined()
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', error: action === 'retry' ? 'login_verification_failed' : 'login_action_failed' }))
    expect(granted).not.toHaveBeenCalled()
    fixture.retryAuthGate.mockResolvedValue('locked')
    await fixture.controller.action('retry')
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', error: 'login_verification_failed' }))
    fixture.publishGate('open')
    await waiting
  })

  it.each([
    ['login', undefined], ['login', '   '], ['login', 'x'.repeat(2049)],
    ['manual', undefined], ['manual', '   '], ['manual', 'x'.repeat(32769)], ['unknown', 'value']
  ])('rejects invalid %s input without invoking runtime actions', async (action, value) => {
    const fixture = setup()
    await fixture.controller.action(action ?? '', value)
    expect(fixture.startLogin).not.toHaveBeenCalled()
    expect(fixture.submitManualTicket).not.toHaveBeenCalled()
    expect(fixture.openBrowser).not.toHaveBeenCalled()
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ gateState: 'locked', error: 'login_action_failed' }))
  })

  it('accepts a password whose stashed address only differs by slash and host case', async () => {
    const submissionId = 'a'.repeat(32)
    const fixture = setup('locked', {
      takePasswordSubmission: async () => ({
        submissionId, base: 'https://Enterprise.Example/', username: 'alice', password: 'secret'
      })
    })
    await fixture.controller.action('passwordLogin', { submissionId, base: 'https://Enterprise.Example/' })
    expect(fixture.passwordLogin).toHaveBeenCalledWith(expect.objectContaining({
      base: 'https://enterprise.example', username: 'alice', password: 'secret'
    }))
  })

  it('loads a captcha after HTTP confirmation instead of starting browser login', async () => {
    const fixture = setup()
    const base = 'http://192.168.1.20:3006/platform'
    await fixture.controller.action('captcha', { base })
    const confirmationId = fixture.render.mock.lastCall?.[0].confirmationId
    await fixture.controller.action('confirmHttp', { confirmationId })
    expect(fixture.startLogin).not.toHaveBeenCalled()
    expect(fixture.loadCaptcha).toHaveBeenCalledWith(base, { confirmInsecurePrivateHttp: true })
  })

  it('drops the used captcha after a failed password login', async () => {
    const submissionId = 'b'.repeat(32)
    const fixture = setup('locked', {
      takePasswordSubmission: async () => ({
        submissionId, base: BASE, username: 'alice', password: 'secret', captcha: 'abcd'
      })
    })
    fixture.passwordLogin.mockResolvedValue({
      connected: false, secureStorageAvailable: true, phase: 'idle', revision: 0,
      models: [], modelsAvailable: false, errorCode: 'password_invalid'
    })
    await fixture.controller.action('passwordLogin', { submissionId, base: BASE })
    expect(fixture.invalidateCaptcha).toHaveBeenCalled()
    expect(fixture.loadCaptcha).toHaveBeenCalledWith(BASE, { confirmInsecurePrivateHttp: false })
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'password_invalid' }))
  })

  it('loads a captcha when the first password attempt is rejected for a missing code', async () => {
    const submissionId = 'c'.repeat(32)
    const image = 'data:image/png;base64,AAAA'
    const fixture = setup('locked', {
      takePasswordSubmission: async () => ({
        submissionId, base: BASE, username: 'alice', password: 'secret'
      })
    })
    fixture.passwordLogin.mockResolvedValue({
      connected: false, secureStorageAvailable: true, phase: 'idle', revision: 0,
      models: [], modelsAvailable: false, errorCode: 'captcha_invalid'
    })
    fixture.loadCaptcha.mockResolvedValue({ required: true, image })
    await fixture.controller.action('passwordLogin', { submissionId, base: BASE })
    expect(fixture.invalidateCaptcha).toHaveBeenCalled()
    expect(fixture.loadCaptcha).toHaveBeenCalledWith(BASE, { confirmInsecurePrivateHttp: false })
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({
      error: 'captcha_invalid', captchaImage: image
    }))
  })

  it('reloads a captcha after the server turns it on', async () => {
    const submissionId = 'd'.repeat(32)
    const image = 'data:image/png;base64,BBBB'
    const fixture = setup('locked', {
      takePasswordSubmission: async () => ({
        submissionId, base: BASE, username: 'alice', password: 'secret'
      })
    })
    fixture.loadCaptcha.mockResolvedValueOnce({ required: false })
    await fixture.controller.action('captcha', { base: BASE })
    expect(fixture.render.mock.lastCall?.[0].captchaImage).toBeUndefined()
    fixture.passwordLogin.mockResolvedValue({
      connected: false, secureStorageAvailable: true, phase: 'idle', revision: 0,
      models: [], modelsAvailable: false, errorCode: 'captcha_invalid'
    })
    fixture.loadCaptcha.mockResolvedValueOnce({ required: true, image })
    await fixture.controller.action('passwordLogin', { submissionId, base: BASE })
    expect(fixture.loadCaptcha).toHaveBeenCalledTimes(2)
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({
      error: 'captcha_invalid', captchaImage: image
    }))
  })

  it('does not fetch a captcha after a password failure that did not ask for one', async () => {
    const submissionId = 'e'.repeat(32)
    const fixture = setup('locked', {
      takePasswordSubmission: async () => ({
        submissionId, base: BASE, username: 'alice', password: 'secret'
      })
    })
    fixture.passwordLogin.mockResolvedValue({
      connected: false, secureStorageAvailable: true, phase: 'idle', revision: 0,
      models: [], modelsAvailable: false, errorCode: 'password_invalid'
    })
    await fixture.controller.action('passwordLogin', { submissionId, base: BASE })
    expect(fixture.loadCaptcha).not.toHaveBeenCalled()
    expect(fixture.invalidateCaptcha).not.toHaveBeenCalled()
    expect(fixture.render).toHaveBeenLastCalledWith(expect.objectContaining({ error: 'password_invalid' }))
  })

  it('does not abandon a password attempt while it is signing in', async () => {
    const fixture = setup()
    fixture.publishState({ phase: 'signingIn' })
    await fixture.controller.action('mode', { mode: 'browser' })
    expect(fixture.abandonLoginAttempt).not.toHaveBeenCalled()
  })
})
