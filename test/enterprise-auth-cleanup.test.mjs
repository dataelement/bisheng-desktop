import { afterEach, expect, it, vi } from 'vitest'
import { createWebEnterpriseAuth } from '../packages/dsh-desktop-enterprise/web-auth.js'
import { EnterpriseAuthTransport } from '../packages/dsh-desktop-enterprise/desktop/enterprise-auth'

const plugin = { pluginId: 'a'.repeat(32), instanceId: 'upload-fixture' }
const base = 'https://enterprise.example.test'
const user = { id: 'synthetic-user' }, tenant = { id: 'synthetic-tenant' }
afterEach(() => vi.useRealTimers())

it.each(['abort', 'revoke', 'timeout'])('cancels a late Web fetch response after %s and removes request timers', async action => {
  vi.useFakeTimers()
  let release, entered
  const started = new Promise(resolve => { entered = resolve })
  const host = createWebEnterpriseAuth({
    getAccount: () => ({ connected: true, connectionKey: 'v1', base, user, tenant }),
    getSessionAuth: async () => ({ base, user, tenant, tokens: { access_token: 'synthetic-token' } }),
    fetchImpl: () => { entered(); return new Promise(resolve => { release = resolve }) }
  })
  const transport = await host.grant(plugin)
  const caller = new AbortController()
  const removed = vi.spyOn(caller.signal, 'removeEventListener')
  const cancel = vi.fn()
  try {
    const pending = transport.request('/api/upload', { method: 'POST', body: 'synthetic body', sessionVersion: 'v1', signal: caller.signal })
    const rejected = expect(pending).rejects.toMatchObject({ errorCode: action === 'timeout' ? 'request_timeout' : action === 'revoke' ? 'authorization_denied' : 'request_aborted' })
    await started
    if (action === 'timeout') await vi.advanceTimersByTimeAsync(15000)
    else if (action === 'revoke') await host.revoke(transport)
    else caller.abort()
    await rejected
    release(new Response(new ReadableStream({ cancel }, { highWaterMark: 0 })))
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  } finally { host.invalidate() }
})

it('releases the Desktop reader even when upstream cancellation rejects', async () => {
  vi.useFakeTimers()
  const caller = new AbortController()
  const removed = vi.spyOn(caller.signal, 'removeEventListener')
  const cancel = vi.fn(async () => { throw new Error('synthetic cancellation failure') })
  const source = new ReadableStream({ cancel }, { highWaterMark: 0 })
  const transport = new EnterpriseAuthTransport()
  const audit = vi.fn()
  const response = await transport.request(plugin, { path: '/api/upload', method: 'POST', body: 'synthetic body', sessionVersion: 'v1' }, caller.signal, {
    assertSession() {},
    access: async () => ({ endpoint: base + '/api/upload', accessToken: 'synthetic-token' }),
    refresh: async () => {},
    fetch: async () => new Response(source),
    audit
  })
  try {
    expect(source.locked).toBe(true)
    await response.body.cancel()
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledOnce()
    expect(source.locked).toBe(false)
    expect(transport.active.size).toBe(0)
    expect(audit).toHaveBeenCalledOnce()
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  } finally { transport.invalidate() }
})
