import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthGateRefreshResult } from '../packages/dsh-desktop-enterprise/desktop/auth-gate'

const mocks = vi.hoisted(() => ({
  restore: vi.fn(), refresh: vi.fn(), stop: vi.fn(), brokerStop: vi.fn(), brokerStart: vi.fn(),
  authState: vi.fn(), startLogin: vi.fn(), submitManualTicket: vi.fn(), cancelLogin: vi.fn(),
  serviceSignal: undefined as AbortSignal | undefined,
  publish: (_state: AuthGateRefreshResult) => {}
}))
vi.mock('../packages/dsh-desktop-enterprise/desktop/enterprise-service', () => ({
  EnterpriseService: class {
    constructor(options: { onStateChange: (state: AuthGateRefreshResult) => void; signal?: AbortSignal }) {
      mocks.publish = options.onStateChange
      mocks.serviceSignal = options.signal
    }
    restore = mocks.restore
    refresh = mocks.refresh
    authState = mocks.authState
    startLogin = mocks.startLogin
    submitManualTicket = mocks.submitManualTicket
    cancelLogin = mocks.cancelLogin
    stop = mocks.stop
    webSession = vi.fn(async () => undefined)
  }
}))
vi.mock('../packages/dsh-desktop-enterprise/desktop/secure-credential-vault', () => ({
  ENTERPRISE_VAULT_FILENAME: 'fixture-vault',
  SecureEnterpriseCredentialVault: class {}
}))
vi.mock('../packages/dsh-desktop-enterprise/desktop/credential-broker', () => ({
  startEnterpriseCredentialBroker: mocks.brokerStart
}))
vi.mock('../packages/dsh-desktop-enterprise/desktop/workbench-artifact', () => ({
  sweepWorkbenchVerifyDirectory: async () => {}
}))

import { createEnterpriseDesktopAuthGate, startEnterpriseDesktop } from '../packages/dsh-desktop-enterprise/desktop/enterprise-desktop'

const connected = { connected: true, phase: 'connected' }
function deferred() {
  let resolve: (value: AuthGateRefreshResult) => void = () => {}
  const promise = new Promise<AuthGateRefreshResult>(done => { resolve = done })
  return { promise, resolve }
}
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
const start = (signal?: AbortSignal) => startEnterpriseDesktop({
  signal,
  userDataPath: '/fixture/product',
  safeStorage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString() },
  fetchImpl: vi.fn(),
  allowInsecureLoopback: false
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.restore.mockImplementation(async () => { mocks.publish(connected) })
  mocks.refresh.mockResolvedValue(connected)
  mocks.authState.mockReturnValue({ connected: true })
  mocks.startLogin.mockResolvedValue({ authorizationUrl: 'https://enterprise.example/login' })
  mocks.submitManualTicket.mockResolvedValue(connected)
  mocks.cancelLogin.mockResolvedValue({ connected: false, phase: 'idle' })
  mocks.stop.mockResolvedValue(undefined)
  mocks.brokerStop.mockResolvedValue(undefined)
  mocks.brokerStart.mockResolvedValue({ stop: mocks.brokerStop })
})

afterEach(() => { vi.useRealTimers() })

describe('enterprise desktop auth gate', () => {
  it.each(['restore', 'refresh'] as const)('cancels pending %s initialization and releases the partial service', async stage => {
    const pending = deferred()
    mocks[stage].mockReturnValueOnce(pending.promise)
    const cancellation = new AbortController()
    const starting = start(cancellation.signal)
    const failed = expect(starting).rejects.toMatchObject({ name: 'AbortError' })
    await tick()
    expect(mocks[stage]).toHaveBeenCalledOnce()
    cancellation.abort()
    await failed
    expect(mocks.serviceSignal?.aborted).toBe(true)
    expect(mocks.stop).toHaveBeenCalledOnce()
    expect(mocks.brokerStart).not.toHaveBeenCalled()
    pending.resolve(connected)
    await tick()
    expect(mocks.brokerStart).not.toHaveBeenCalled()
  })

  it('aborts and releases service initialization when restore fails', async () => {
    mocks.restore.mockRejectedValueOnce(new Error('restore failed'))
    await expect(start()).rejects.toThrow('restore failed')
    expect(mocks.serviceSignal?.aborted).toBe(true)
    expect(mocks.stop).toHaveBeenCalledOnce()
    expect(mocks.brokerStart).not.toHaveBeenCalled()
  })

  it('opens on the first successful refresh of an expired restored session', async () => {
    mocks.authState.mockReturnValue({ connected: false })
    mocks.refresh.mockImplementation(async () => {
      mocks.publish({ connected: true, phase: 'refreshing' })
      mocks.authState.mockReturnValue({ connected: true })
      mocks.publish(connected)
      return connected
    })
    const runtime = await start()
    expect(runtime.authGateState()).toBe('open')
    expect(mocks.refresh).toHaveBeenCalledOnce()
    await runtime.stop()
  })

  it('requires authoritative auth validity even when refresh reports connected', async () => {
    mocks.authState.mockReturnValue({ connected: false })
    const runtime = await start()
    expect(runtime.authGateState()).toBe('locked')
    await runtime.stop()
  })

  it('locks on session expiry without a service publication and clears its timer on stop', async () => {
    vi.useFakeTimers()
    const runtime = await start()
    expect(runtime.authGateState()).toBe('open')
    mocks.authState.mockReturnValue({ connected: false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(runtime.authGateState()).toBe('locked')
    await runtime.stop()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the open gate when a still-valid session degrades after startup', async () => {
    const runtime = await start()
    expect(runtime.authGateState()).toBe('open')
    mocks.publish({ connected: true, phase: 'degraded' })
    expect(runtime.authGateState()).toBe('open')
    mocks.publish(connected)
    expect(runtime.authGateState()).toBe('open')
    await runtime.stop()
  })

  it('locks a degraded publication when authoritative auth validity is gone', async () => {
    const runtime = await start()
    expect(runtime.authGateState()).toBe('open')
    mocks.authState.mockReturnValue({ connected: false })
    mocks.publish({ connected: true, phase: 'degraded' })
    expect(runtime.authGateState()).toBe('locked')
    await runtime.stop()
  })

  it('proxies the login flow through the service', async () => {
    const runtime = await start()
    const login = runtime.startLogin('https://enterprise.example')
    expect(runtime.authGateState()).toBe('locked')
    await login
    await runtime.submitManualTicket('fixture-ticket')
    await runtime.cancelLogin()
    expect(mocks.startLogin).toHaveBeenCalledWith('https://enterprise.example')
    expect(mocks.submitManualTicket).toHaveBeenCalledWith('fixture-ticket')
    expect(mocks.cancelLogin).toHaveBeenCalledOnce()
    await runtime.stop()
  })

  it('locks immediately when a connected publication has revoked authentication', async () => {
    const runtime = await start()
    mocks.authState.mockReturnValue({ connected: false })
    mocks.publish(connected)
    expect(runtime.authGateState()).toBe('locked')
    await runtime.stop()
  })
  it('awaits online validation after restore and before starting the broker', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const starting = start()
    await tick()
    expect(mocks.restore).toHaveBeenCalledOnce()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.brokerStart).not.toHaveBeenCalled()
    pending.resolve(connected)
    const runtime = await starting
    expect(runtime.authGateState()).toBe('open')
    expect(mocks.brokerStart).toHaveBeenCalledOnce()
    await runtime.stop()
  })

  it('keeps startup usable and locked when online validation rejects, then permits retry', async () => {
    mocks.refresh.mockRejectedValueOnce(new Error('offline'))
    const runtime = await start()
    expect(runtime.authGateState()).toBe('locked')
    expect(mocks.brokerStart).toHaveBeenCalledOnce()
    const listener = vi.fn()
    const unsubscribe = runtime.subscribeAuthGateState(listener)
    expect(await runtime.retryAuthGate()).toBe('open')
    expect(listener.mock.calls).toEqual([['checking'], ['open']])
    unsubscribe()
    await runtime.stop()
  })

  it.each(['idle', 'disabled', 'reauthRequired', 'error', 'authorizing'])(
    'locks on %s and cannot reopen from an ordinary connected publication', async phase => {
      const refresh = vi.fn(async () => connected)
      const gate = createEnterpriseDesktopAuthGate(refresh)
      await gate.retry()
      gate.onStateChange({ connected: false, phase })
      expect(gate.snapshot()).toBe('locked')
      if (phase !== 'authorizing') {
        gate.onStateChange(connected)
        expect(gate.snapshot()).toBe('locked')
        expect(refresh).toHaveBeenCalledOnce()
      }
      gate.dispose()
    }
  )

  it('keeps an already-open gate open when a valid session degrades', async () => {
    const refresh = vi.fn(async () => connected)
    const gate = createEnterpriseDesktopAuthGate(refresh)
    await gate.retry()
    expect(gate.snapshot()).toBe('open')
    gate.onStateChange({ connected: true, phase: 'degraded' })
    expect(gate.snapshot()).toBe('open')
    gate.onStateChange(connected)
    expect(gate.snapshot()).toBe('open')
    expect(refresh).toHaveBeenCalledOnce()
    gate.dispose()
  })

  it('locks a degraded session that is no longer connected', async () => {
    const refresh = vi.fn(async () => connected)
    const gate = createEnterpriseDesktopAuthGate(refresh)
    await gate.retry()
    gate.onStateChange({ connected: false, phase: 'degraded' })
    expect(gate.snapshot()).toBe('locked')
    gate.onStateChange(connected)
    expect(gate.snapshot()).toBe('locked')
    expect(refresh).toHaveBeenCalledOnce()
    gate.dispose()
  })

  it('keeps a locked gate locked when startup validation reports degraded', async () => {
    const refresh = vi.fn(async () => connected)
    const gate = createEnterpriseDesktopAuthGate(refresh)
    expect(gate.snapshot()).toBe('locked')
    gate.onStateChange({ connected: true, phase: 'degraded' })
    expect(gate.snapshot()).toBe('locked')
    gate.onStateChange(connected)
    expect(gate.snapshot()).toBe('locked')
    expect(refresh).not.toHaveBeenCalled()
    gate.dispose()
  })

  it.each([undefined, 7])('clears a pending login when degraded arrives so a later connected publication cannot retry (loginAttempt: %s)', async loginAttempt => {
    const refresh = vi.fn(async () => connected)
    const gate = createEnterpriseDesktopAuthGate(refresh)
    const attempt = loginAttempt === undefined ? {} : { loginAttempt }
    await gate.retry()
    gate.onStateChange({ connected: false, phase: 'authorizing', ...attempt })
    expect(gate.snapshot()).toBe('locked')
    gate.onStateChange({ connected: true, phase: 'degraded', ...attempt })
    expect(gate.snapshot()).toBe('locked')
    gate.onStateChange({ ...connected, ...attempt })
    expect(gate.snapshot()).toBe('locked')
    expect(refresh).toHaveBeenCalledOnce()
    gate.dispose()
  })

  it('verifies a completed login once without recursion from refresh publications', async () => {
    const pending = deferred()
    const refresh = vi.fn(() => {
      gate.onStateChange({ connected: true, phase: 'refreshing' })
      gate.onStateChange(connected)
      return pending.promise
    })
    const gate = createEnterpriseDesktopAuthGate(refresh)
    gate.onStateChange({ connected: false, phase: 'authorizing' })
    gate.onStateChange({ connected: false, phase: 'refreshing' })
    gate.onStateChange(connected)
    expect(gate.snapshot()).toBe('checking')
    for (let i = 0; i < 4; i++) gate.onStateChange(connected)
    expect(refresh).toHaveBeenCalledOnce()
    pending.resolve(connected)
    await tick()
    expect(gate.snapshot()).toBe('open')
    gate.dispose()
  })

  it('does not accept a late validation after account invalidation', async () => {
    const pending = deferred()
    const gate = createEnterpriseDesktopAuthGate(() => pending.promise)
    const retry = gate.retry()
    gate.onStateChange({ connected: false, phase: 'idle' })
    pending.resolve(connected)
    await retry
    expect(gate.snapshot()).toBe('locked')
    gate.dispose()
  })

  it('validates a new login even when an invalidated older retry is still pending', async () => {
    const old = deferred()
    const login = deferred()
    const refresh = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(login.promise)
    const gate = createEnterpriseDesktopAuthGate(refresh)
    const oldRetry = gate.retry()
    gate.onStateChange({ connected: false, phase: 'authorizing' })
    gate.onStateChange({ connected: false, phase: 'refreshing' })
    gate.onStateChange(connected)
    expect(refresh).toHaveBeenCalledTimes(2)
    login.resolve(connected)
    await tick()
    expect(gate.snapshot()).toBe('open')
    old.resolve({ connected: false, phase: 'idle' })
    await oldRetry
    expect(gate.snapshot()).toBe('open')
    gate.dispose()
  })

  it('clears subscriptions and ignores pending validation and publications after stop', async () => {
    const runtime = await start()
    const accountListener = vi.fn()
    const gateListener = vi.fn()
    runtime.subscribe(accountListener)
    runtime.subscribeAuthGateState(gateListener)
    const pending = deferred()
    mocks.refresh.mockReturnValueOnce(pending.promise)
    const retry = runtime.retryAuthGate()
    gateListener.mockClear()
    await runtime.stop()
    mocks.publish({ connected: false, phase: 'authorizing' })
    pending.resolve(connected)
    await retry
    expect(runtime.authGateState()).toBe('locked')
    expect(accountListener).not.toHaveBeenCalled()
    expect(gateListener).not.toHaveBeenCalled()
    expect(await runtime.retryAuthGate()).toBe('locked')
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(mocks.stop).toHaveBeenCalledOnce()
    expect(mocks.brokerStop).toHaveBeenCalledOnce()
  })

  it('stops the service even if broker cleanup rejects', async () => {
    const runtime = await start()
    mocks.brokerStop.mockRejectedValueOnce(new Error('broker cleanup failed'))
    await expect(runtime.stop()).rejects.toThrow('broker cleanup failed')
    expect(runtime.authGateState()).toBe('locked')
    expect(mocks.stop).toHaveBeenCalledOnce()
  })
})
