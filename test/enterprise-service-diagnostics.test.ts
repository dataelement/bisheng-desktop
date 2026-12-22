import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { ServerResponse } from 'node:http'
import { EnterpriseService, type EnterpriseServiceNote } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { createEnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

it.each(['json', 'sse'] as const)('forwards independent trace and request IDs through %s responses', async protocol => {
  const directory = await mkdtemp(join(tmpdir(), 'trace-forwarding-'))
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'credentials'), {
    isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => ''
  })
  const service = new EnterpriseService({ vault, allowInsecureLoopback: true, fetchImpl: async () => new Response() })
  try {
    for (const upstreamTrace of ['upstream-trace', undefined, 'invalid trace']) {
      const fetcher = createEnterpriseFetch(async () => new Response(null, {
        headers: { 'x-request-id': 'backend-request', ...(upstreamTrace ? { 'x-trace-id': upstreamTrace } : {}) }
      }), () => {})
      const upstream = await fetcher('https://enterprise.test/models', { headers: { 'x-trace-id': 'local-trace' } })
      const writeHead = vi.fn()
      const response = { headersSent: false, writeHead, end: vi.fn() } as unknown as ServerResponse
      const caller = new AbortController()
      if (protocol === 'json') service['writeForwarded'](response, upstream, '{}')
      else await service['pipeSse'](upstream, response, caller.signal, false, () => {}, caller.signal)
      expect(writeHead).toHaveBeenCalledWith(200, expect.objectContaining({
        'x-request-id': 'backend-request', 'x-trace-id': upstreamTrace === 'upstream-trace' ? upstreamTrace : 'local-trace'
      }))
    }
  } finally {
    await service.stop()
    await rm(directory, { recursive: true, force: true })
  }
})

it('correlates failed refreshes and recovery without dropping the last catalog or logging private state', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-diagnostics-'))
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  const entries: EnterpriseServiceNote[] = []
  let failModels: false | 'http' | 'network' = false
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'credentials'), {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: text => Buffer.from(text),
    decryptString: bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString()
  })
  const service = new EnterpriseService({
    vault, allowInsecureLoopback: true,
    fetchImpl: createEnterpriseFetch(async (input, init) => {
      if (failModels && new URL(input).pathname === '/api/v1/dsh/models') {
        if (failModels === 'network') throw new TypeError('secret-network-detail')
        return Response.json({ error: { code: 'catalog_down', message: 'secret-error-body' } }, {
          status: 503, headers: { 'x-request-id': 'req-catalog-down' }
        })
      }
      return fetch(input, init)
    }),
    note: entry => entries.push(entry)
  })
  try {
    const login = await service.startLogin(origin)
    const authId = new URL(login.authorizationUrl).searchParams.get('auth_id') ?? ''
    const html = await fetch(origin + '/__mock/authorize', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ auth_id: authId, email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow' })
    }).then(response => response.text())
    const callbackLiteral = /location\.replace\((".*?")\)/u.exec(html)?.[1]
    if (!callbackLiteral) throw new Error('Missing mock callback')
    await fetch(JSON.parse(callbackLiteral))
    await expect.poll(() => service.snapshot().phase === 'connected' && service.snapshot().modelsAvailable, { timeout: 5_000 }).toBe(true)
    const transitions = () => entries.filter(entry => entry.event === 'enterprise_state_transition')
    const initialCount = transitions().length
    await service.refreshModels()
    await service.refreshModels()
    expect(transitions()).toHaveLength(initialCount)
    const models = service.snapshot().models
    failModels = 'http'
    const degraded = await service.refreshModels()
    expect(degraded).toMatchObject({ phase: 'degraded', connected: true, modelsAvailable: true, models })
    expect(transitions().at(-1)).toMatchObject({
      oldPhase: 'connected', newPhase: 'degraded', oldModelsAvailable: true, newModelsAvailable: true,
      oldModelCount: degraded.models.length, newModelCount: degraded.models.length,
      revision: degraded.revision, requestId: 'req-catalog-down', errorCode: 'catalog_down'
    })
    expect(entries).toContainEqual(expect.objectContaining({ event: 'catalog_unavailable', status: 503, requestId: 'req-catalog-down', code: 'catalog_down' }))
    const failedCount = transitions().length
    await service.refreshModels()
    expect(transitions()).toHaveLength(failedCount)
    failModels = false
    const recovered = await service.refreshModels()
    expect(recovered.modelsAvailable).toBe(true)
    expect(transitions().at(-1)).toMatchObject({ oldPhase: 'degraded', newPhase: 'connected', oldModelsAvailable: true, newModelsAvailable: true, revision: recovered.revision })
    failModels = 'network'
    const offline = await service.refreshModels()
    expect(offline).toMatchObject({ phase: 'degraded', connected: true, modelsAvailable: true, models })
    expect(offline.requestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(entries.at(-1)).toMatchObject({ event: 'catalog_unavailable', requestId: offline.requestId })
    expect(transitions().at(-1)).toMatchObject({ revision: offline.revision, requestId: offline.requestId })
    const diagnosticEntries = entries.filter(entry => ['enterprise_state_transition', 'catalog_unavailable'].includes(entry.event))
    expect(JSON.stringify(diagnosticEntries)).not.toMatch(/secret-error-body|secret-network-detail|access_token|refresh_token|connectionKey|alice|WorkBuddy|127\.0\.0\.1/)
    await service.logout()
    expect(transitions().at(-1)).toMatchObject({ newPhase: 'idle', newModelsAvailable: false, newModelCount: 0 })
  } finally {
    await service.stop()
    await platform.close()
    await rm(directory, { recursive: true, force: true })
  }
})
