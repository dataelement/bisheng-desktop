import { expect, it, vi } from 'vitest'
import { createWebEnterpriseAuth } from '../packages/dsh-desktop-enterprise/web-auth.js'

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

it('does not refresh new host credentials when only an older parallel exchange returned 401', async () => {
  const base = 'https://enterprise.example.test'
  const user = { id: 'user-one' }, tenant = { id: 'tenant-one' }
  const account = { connected: true, connectionKey: 'session-one', base, user, tenant }
  let session = { base, user, tenant, tokens: { access_token: 'old-host' } }
  const gate = deferred(), started = deferred()
  const credentials = []
  let refreshes = 0
  const refreshSession = vi.fn(async failedToken => {
    if (session.tokens.access_token === failedToken) {
      refreshes++
      session = { ...session, tokens: { access_token: 'unnecessarily-refreshed-host' } }
    }
    return session
  })
  const fetchImpl = vi.fn(async (url, init) => {
    if (String(url).endsWith('/oauth2/token')) {
      const credential = new URLSearchParams(init.body).get('subject_token')
      credentials.push(credential)
      if (credential === 'old-host') {
        started.resolve()
        await gate.promise
        return new Response(null, { status: 401 })
      }
      return Response.json({
        issued_token_type: 'urn:ietf:params:oauth:token-type:access_token', token_type: 'Bearer',
        access_token: 'synthetic.app.token', expires_in: 300, scope: 'openid profile'
      })
    }
    expect(init.headers.get('authorization')).toBe('Bearer synthetic.app.token')
    return new Response('business result')
  })
  const host = createWebEnterpriseAuth({ getAccount: () => account, getSessionAuth: async () => session, refreshSession, fetchImpl })
  const transport = await host.grant({ pluginId: '1'.repeat(32), instanceId: 'instance-one' })
  const init = { appBaseUrl: 'https://app.example.test', sessionVersion: 'session-one' }
  const first = transport.requestApp('project-hub', '/first', init)
  const firstResult = first.then(value => ({ value }), error => ({ error }))
  await started.promise
  session = { ...session, tokens: { access_token: 'new-host' } }
  const second = transport.requestApp('project-hub', '/second', init)
  const secondResult = second.then(value => ({ value }), error => ({ error }))
  try {
    // Drain queued request continuations while keeping the old exchange unresolved.
    await new Promise(setImmediate)
    expect(credentials).toEqual(['old-host', 'new-host'])
    const fresh = await secondResult
    expect(fresh.error).toBeUndefined()
    expect(await fresh.value.text()).toBe('business result')
    expect(refreshSession).not.toHaveBeenCalled()
    gate.resolve()
    const original = await firstResult
    expect(original.error).toBeUndefined()
    expect(await original.value.text()).toBe('business result')
    expect(refreshSession.mock.calls.map(([token]) => token)).toEqual(['old-host'])
    expect(refreshes).toBe(0)
    session = { ...session, tokens: { access_token: 'later-host-refresh' } }
    expect(await (await transport.requestApp('project-hub', '/third', init)).text()).toBe('business result')
    expect(credentials).toEqual(['old-host', 'new-host'])
  } finally {
    gate.resolve()
    host.invalidate()
    const remaining = await Promise.all([firstResult, secondResult])
    for (const result of remaining) await result.value?.body?.cancel().catch(() => undefined)
  }
})
