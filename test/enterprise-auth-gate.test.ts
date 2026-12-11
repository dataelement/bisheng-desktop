import { describe, expect, it, vi } from 'vitest'
import { AuthGate, type AuthGateRefreshResult } from '../packages/dsh-desktop-enterprise/desktop/auth-gate'

function deferred() {
  let resolve: (value: AuthGateRefreshResult) => void = () => {}
  const promise = new Promise<AuthGateRefreshResult>((done) => { resolve = done })
  return { promise, resolve }
}

describe('AuthGate', () => {
  it('starts locked and opens only after an explicit successful refresh', async () => {
    const pending = deferred()
    const gate = new AuthGate(() => pending.promise)
    const listener = vi.fn()
    gate.subscribe(listener)
    expect(gate.snapshot()).toBe('locked')
    const checking = gate.retry()
    expect(gate.snapshot()).toBe('checking')
    pending.resolve({ connected: true, phase: 'connected' })
    await checking
    expect(gate.snapshot()).toBe('open')
    expect(listener.mock.calls).toEqual([['checking'], ['open']])
  })

  it('locks on degraded, invalid, and rejected refresh and permits retry', async () => {
    const refresh = vi.fn()
      .mockResolvedValueOnce({ connected: true, phase: 'degraded' })
      .mockResolvedValueOnce({ connected: false, phase: 'idle' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ connected: true, phase: 'connected' })
    const gate = new AuthGate(refresh)
    for (let i = 0; i < 3; i++) expect(await gate.retry()).toBe('locked')
    expect(await gate.retry()).toBe('open')
    gate.lock()
    expect(gate.snapshot()).toBe('locked')
  })

  it('ignores outdated success after lock or a newer retry', async () => {
    const first = deferred()
    const second = deferred()
    const refresh = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const gate = new AuthGate(refresh)
    const old = gate.retry()
    const current = gate.retry()
    second.resolve({ connected: false, phase: 'idle' })
    await current
    first.resolve({ connected: true, phase: 'connected' })
    await old
    expect(gate.snapshot()).toBe('locked')
    const third = deferred()
    refresh.mockReturnValueOnce(third.promise)
    const waiting = gate.retry()
    gate.lock()
    third.resolve({ connected: true, phase: 'connected' })
    await waiting
    expect(gate.snapshot()).toBe('locked')
  })

  it('disposes without publishing or accepting late results', async () => {
    const pending = deferred()
    const refresh = vi.fn(() => pending.promise)
    const gate = new AuthGate(refresh)
    const listener = vi.fn()
    const unsubscribe = gate.subscribe(listener)
    const waiting = gate.retry()
    gate.dispose()
    pending.resolve({ connected: true, phase: 'connected' })
    await waiting
    expect(gate.snapshot()).toBe('locked')
    expect(listener).toHaveBeenCalledTimes(1)
    await gate.retry()
    expect(refresh).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
