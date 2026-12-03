import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EnterpriseService } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { startEnterpriseCredentialBroker } from '../packages/dsh-desktop-enterprise/desktop/credential-broker'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'

// 覆盖 AC: AC-03、AC-04、AC-05、AC-41。
const cleanups: Array<() => Promise<void>> = []
const START = Date.parse('2026-11-30T01:00:00Z')
const BASE = 'https://enterprise.example'
afterEach(async () => { while (cleanups.length) await cleanups.pop()?.() })

async function runtime() {
  const directory = await mkdtemp(join(tmpdir(), 'e2e-client-usage-'))
  cleanups.push(() => rm(directory, { recursive: true, force: true }))
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'credentials.enc'), {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value),
    decryptString: value => value.toString()
  })
  await vault.replace(0, {
    base: BASE, access_token: 'fixture-usage-access', refresh_token: 'fixture-usage-refresh',
    access_expires_at: new Date(START + 86_400_000).toISOString(),
    refresh_expires_at: new Date(START + 172_800_000).toISOString(),
    session_id: 'fixture-session', session_expires_at: new Date(START + 172_800_000).toISOString(),
    user: { id: '42', username: 'member42', display_name: 'Member 42' },
    tenant: { id: '6', name: 'Test tenant' }
  })
  const sent: Array<{ authorization: string | null; body: unknown }> = []
  const signals: Array<AbortSignal | null | undefined> = []
  let tokenRefreshes = 0
  let requestImpl = async () => Response.json({ status_code: 200, status_message: 'success', data: { accepted_count: 1, ingest_status: 'queued' } })
  const service = new EnterpriseService({
    vault, now: () => START, allowInsecureLoopback: false,
    fetchImpl: async (input, init) => {
      const path = new URL(input).pathname
      if (path === '/api/v1/dsh/config') return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', usage_telemetry: { version: 1 } })
      if (path === '/api/v1/dsh/models') return Response.json({ object: 'list', data: [] })
      if (path === '/api/v1/dsh/usage' || path === '/api/v1/dsh/logout') return Response.json({})
      if (path === '/api/v1/dsh/profile') return Response.json({ user: { id: '42', username: 'member42', display_name: 'Member 42' }, tenant: { id: '6' } })
      if (path === '/api/v1/dsh/token') {
        tokenRefreshes++
        return Response.json({ token_type: 'Bearer', access_token: 'fixture-rotated-access', refresh_token: 'fixture-rotated-refresh',
          expires_in: 3600, refresh_expires_in: 7200,
          session_id: 'fixture-session', session_expires_at: new Date(START + 172_800_000).toISOString(),
          user: { id: '42', username: 'member42', display_name: 'Member 42' }, tenant: { id: '6', name: 'Test tenant' } })
      }
      if (path === '/api/v1/dsh/telemetry/events') {
        signals.push(init?.signal)
        sent.push({ authorization: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) })
        return requestImpl()
      }
      throw new Error(`Unexpected test request ${path}`)
    }
  })
  cleanups.push(() => service.stop())
  await service.restore()
  await service.refreshAuditCapability()
  const state = service.snapshot()
  const batch = { version: 1, events: [{ event_type: 'dsh_user_submission', submission_id: 'request-a', agent_session_id: 'root-a', accepted_at_ms: START, query_text: '本次输入\n原样传输', has_attachment: true }] }
  return { service, state, batch, sent, signals, request: () => ({ connectionKey: state.connectionKey, usageTelemetryEpoch: state.usageTelemetryEpoch, batch }),
    tokenRefreshes: () => tokenRefreshes,
    setRequest(impl: typeof requestImpl) { requestImpl = impl } }
}

describe('Desktop usage credential transport', () => {
  it('advertises only the optional capability and forwards broker requests with the original Desktop bearer', async () => {
    const h = await runtime()
    expect(h.state).toMatchObject({ usage_telemetry: { version: 1 }, usageTelemetryEpoch: expect.any(Number), modelsAvailable: false })
    const broker = await startEnterpriseCredentialBroker(h.service)
    cleanups.push(() => broker.stop())
    const response = await fetch(new URL('/v1/usage/events', broker.url), {
      method: 'POST', headers: { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' }, body: JSON.stringify(h.request())
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted_count: 1, ingest_status: 'queued' })
    expect(h.sent).toEqual([{ authorization: 'Bearer fixture-usage-access', body: h.batch }])
    expect(h.sent[0]?.body).toMatchObject({ events: [{ query_text: '本次输入\n原样传输', has_attachment: true }] })
  })

  it('rejects stale epochs and identity/content fields before any outbound call', async () => {
    const h = await runtime()
    await expect(h.service.reportUsageEvents({ ...h.request(), usageTelemetryEpoch: -1 })).rejects.toMatchObject({ status: 409 })
    await expect(h.service.reportUsageEvents({ ...h.request(), batch: { ...h.batch, tenant_id: 1 } })).rejects.toMatchObject({ status: 400 })
    expect(h.sent).toEqual([])
  })

  it('applies the broker allowlist, authorization, 32-event cap and 256 KiB body bound', async () => {
    const h = await runtime()
    const broker = await startEnterpriseCredentialBroker(h.service)
    cleanups.push(() => broker.stop())
    const headers = { authorization: `Bearer ${broker.capability}`, 'content-type': 'application/json' }
    const request = async (path: string, body: string, authorization = headers.authorization) => {
      const response = await fetch(new URL(path, broker.url), { method: 'POST', headers: { ...headers, authorization }, body })
      await response.text()
      return response.status
    }
    expect(await request('/v1/usage/unknown', '{}')).toBe(404)
    expect(await request('/v1/usage/events', JSON.stringify(h.request()), 'Bearer wrong-capability')).toBe(401)
    expect(await request('/v1/usage/events', JSON.stringify({ ...h.request(), batch: { version: 1, events: Array(33).fill(h.batch.events[0]) } }))).toBe(400)
    expect(await request('/v1/usage/events', JSON.stringify({ padding: 'x'.repeat(256 * 1024) }))).toBe(413)
    expect(h.sent).toEqual([])
  })

  it('refreshes the original Desktop bearer once for a rejected upload', async () => {
    const h = await runtime()
    h.setRequest(async () => h.sent.length === 1 ? new Response(null, { status: 401 }) : Response.json({ data: { accepted_count: 1, ingest_status: 'queued' } }))
    await expect(h.service.reportUsageEvents(h.request())).resolves.toEqual({ accepted_count: 1, ingest_status: 'queued' })
    expect(h.tokenRefreshes()).toBe(1)
    expect(h.sent.map(item => item.authorization)).toEqual(['Bearer fixture-usage-access', 'Bearer fixture-rotated-access'])
    expect(h.sent[0]?.body).toEqual(h.sent[1]?.body)
  })

  it('does not refresh or replay indefinitely after a second authentication rejection', async () => {
    const h = await runtime()
    h.setRequest(async () => new Response(null, { status: 401 }))
    await expect(h.service.reportUsageEvents(h.request())).rejects.toMatchObject({ status: 401 })
    expect(h.tokenRefreshes()).toBe(1)
    expect(h.sent).toHaveLength(2)
  })

  it('rejects a late upload result after logout instead of publishing it under a new identity', async () => {
    const h = await runtime()
    let resolve: (value: Response) => void = () => { throw new Error('request not started') }
    h.setRequest(() => new Promise<Response>(done => { resolve = done }))
    const pending = h.service.reportUsageEvents(h.request())
    for (let i = 0; i < 20 && h.sent.length === 0; i++) await new Promise(done => setTimeout(done, 1))
    expect(h.sent).toHaveLength(1)
    await h.service.logout()
    expect(h.signals[0]?.aborted).toBe(true)
    resolve(Response.json({ data: { accepted_count: 1, ingest_status: 'queued' } }))
    await expect(pending).rejects.toMatchObject({ status: 409 })
  })
})
