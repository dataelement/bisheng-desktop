import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { EnterpriseService, type EnterpriseServiceOptions } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { createEnterpriseFetch, type EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import { startLoginCallbackServer } from '../packages/dsh-desktop-enterprise/desktop/login-callback-server'
import { ENTERPRISE_VAULT_FILENAME, SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { createMockEnterpriseServer } from '../scripts/mock-bisheng-enterprise.mjs'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

async function createService(fetchImpl: EnterpriseFetch, options: Pick<EnterpriseServiceOptions, 'startCallback'> = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-login-cancel-'))
  const vault = new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: plainText => Buffer.from(plainText, 'utf8'),
    decryptString: encrypted => Buffer.from(encrypted as Buffer).toString('utf8')
  })
  const service = new EnterpriseService({ ...options, vault, fetchImpl, allowInsecureLoopback: true })
  await service.restore()
  cleanups.push(async () => { await service.stop(); await rm(directory, { recursive: true, force: true }) })
  return { service, vault }
}

async function completeBrowserLogin(origin: string, authorizationUrl: string) {
  const response = await fetch(`${origin}/__mock/authorize`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      auth_id: new URL(authorizationUrl).searchParams.get('auth_id') ?? '',
      email: 'alice@demo.bisheng.local', password: 'WorkBuddy123!', decision: 'allow'
    })
  })
  const literal = /location\.replace\((".*?")\)/u.exec(await response.text())?.[1]
  if (!literal) throw new Error('Mock authorization did not return a callback.')
  const callbackResponse = await fetch(new URL(JSON.parse(literal)), { headers: { connection: 'close' } })
  expect(callbackResponse.status).toBe(200)
  await callbackResponse.text()
}

it('closes a cancelled callback, rejects its late result and allows a new login without logout', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  const requests: string[] = []
  const callbacks: Array<Parameters<typeof startLoginCallbackServer>[0]> = []
  const closed = vi.fn()
  const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => {
    requests.push(new URL(input).pathname)
    return fetch(input, init)
  }), {
    startCallback: async options => {
      callbacks.push(options)
      const callback = await startLoginCallbackServer(options)
      return { ...callback, async close() { closed(); await callback.close() } }
    }
  })
  await service.startLogin(origin)
  const old = callbacks[0]
  if (!old) throw new Error('Missing callback fixture.')
  expect(service.snapshot().phase).toBe('authorizing')
  expect(await service.cancelLogin()).toMatchObject({ phase: 'idle', connected: false, modelsAvailable: false })
  expect(service.snapshot().loginExpiresAt).toBeUndefined()
  expect(service.authState().connected).toBe(false)
  expect(closed).toHaveBeenCalledOnce()
  old.onAccepted({ authId: old.expectedAuthId() ?? '', state: old.expectedState, identityTicket: 'late-ticket' })
  await service['mutation']
  expect(requests.filter(path => path.endsWith('/token'))).toEqual([])
  expect((await vault.read()).session).toBeNull()
  await expect(service.submitManualTicket('late-ticket')).rejects.toMatchObject({ status: 409 })
  const next = await service.startLogin(origin)
  old.onAccepted({ authId: old.expectedAuthId() ?? '', state: old.expectedState, identityTicket: 'late-ticket' })
  await service['mutation']
  expect(service.snapshot().phase).toBe('authorizing')
  expect(requests.filter(path => path.endsWith('/token'))).toEqual([])
  await completeBrowserLogin(origin, next.authorizationUrl)
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('connected'))
  expect(service.authState().connected).toBe(true)
  expect(requests.filter(path => path.endsWith('/logout'))).toEqual([])
})

it('leaves the verifying state when a ticket exchange is abandoned', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let release: (() => void) | undefined
  const { service } = await createService(createEnterpriseFetch(async (input, init) => {
    const response = await fetch(input, init)
    if (new URL(input).pathname.endsWith('/token')) await new Promise<void>(resolve => { release = resolve })
    return response
  }))
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  expect(service.snapshot().phase).toBe('refreshing')
  service.abandonLoginAttempt()
  expect(service.snapshot().phase).not.toBe('refreshing')
  release?.()
  await service['mutation']
  expect(service.snapshot().phase).not.toBe('refreshing')
  expect(service.authState().connected).toBe(false)
})

it('finishes login when the ticket exchange is left running', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let release: (() => void) | undefined
  const { service } = await createService(createEnterpriseFetch(async (input, init) => {
    const response = await fetch(input, init)
    if (new URL(input).pathname.endsWith('/token')) await new Promise<void>(resolve => { release = resolve })
    return response
  }))
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  expect(service.snapshot().phase).toBe('refreshing')
  release?.()
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('connected'))
  expect(service.authState().connected).toBe(true)
})

it('keeps a confirmed private HTTP login when the write is abandoned', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  const base = 'http://10.0.0.8'
  let releaseWrite: (() => void) | undefined
  const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => {
    const url = new URL(input)
    const target = url.hostname === '10.0.0.8' ? new URL(url.pathname + url.search, origin).toString() : input
    const response = await fetch(target, init)
    if (!new URL(target).pathname.endsWith('/authorizations')) return response
    const body = await response.json() as { authorize_url?: unknown }
    if (typeof body.authorize_url === 'string') {
      const authorize = new URL(body.authorize_url)
      body.authorize_url = `${base}${authorize.pathname}${authorize.search}`
    }
    return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } })
  }))
  const replace = vault.replace.bind(vault)
  vault.replace = async (expectedGeneration, session) => {
    await new Promise<void>(resolve => { releaseWrite = resolve })
    return replace(expectedGeneration, session)
  }
  await completeBrowserLogin(origin, (await service.startLogin(base, { confirmInsecurePrivateHttp: true })).authorizationUrl)
  await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'))
  service.abandonLoginAttempt()
  releaseWrite?.()
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('connected'))
  expect(service.authState().connected).toBe(true)
  expect(service['allowPrivateHttpForSession']).toBe(true)
})

it('does not reopen a login cancelled while its session write is in progress', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let releaseWrite: (() => void) | undefined
  const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => fetch(input, init)))
  const replace = vault.replace.bind(vault)
  vault.replace = async (expectedGeneration, session) => {
    await new Promise<void>(resolve => { releaseWrite = resolve })
    return replace(expectedGeneration, session)
  }
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'))
  const cancelling = service.cancelLogin()
  releaseWrite?.()
  expect(await cancelling).toMatchObject({ phase: 'idle', connected: false, modelsAvailable: false })
  expect(service.authState().connected).toBe(false)
  expect(service['authEnabled']).toBe(false)
})

it('does not reopen a login when logout arrives during the session write', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let releaseWrite: (() => void) | undefined
  let releaseLogout: (() => void) | undefined
  const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => {
    if (new URL(input).pathname.endsWith('/logout')) await new Promise<void>(resolve => { releaseLogout = resolve })
    return fetch(input, init)
  }))
  const replace = vault.replace.bind(vault)
  vault.replace = async (expectedGeneration, session) => {
    await new Promise<void>(resolve => { releaseWrite = resolve })
    return replace(expectedGeneration, session)
  }
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'))
  const loggingOut = service.logout()
  releaseWrite?.()
  await vi.waitFor(() => expect(releaseLogout).toBeTypeOf('function'))
  expect(service.snapshot().connected).toBe(false)
  expect(service['authEnabled']).toBe(false)
  releaseLogout?.()
  expect(await loggingOut).toMatchObject({ phase: 'idle', connected: false })
  expect(service.authState().connected).toBe(false)
})

it('leaves an enabled session refresh running when a login attempt is abandoned', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  let holdRefresh = false
  let release: (() => void) | undefined
  const { service } = await createService(createEnterpriseFetch(async (input, init) => {
    const response = await fetch(input, init)
    if (holdRefresh && new URL(input).pathname.endsWith('/token')) await new Promise<void>(resolve => { release = resolve })
    return response
  }))
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('connected'))
  holdRefresh = true
  const pending = service.refresh()
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  expect(service.snapshot().phase).toBe('refreshing')
  service.abandonLoginAttempt()
  expect(service.snapshot().phase).toBe('refreshing')
  expect(service.authState().connected).toBe(true)
  release?.()
  await pending
  expect(service.snapshot().phase).toBe('connected')
  expect(service.authState().connected).toBe(true)
})

it('keeps the original vault session and rejects an in-flight token exchange immediately on cancel', async () => {
  const platform = createMockEnterpriseServer({ port: 0 })
  const origin = await platform.listen()
  cleanups.push(() => platform.close())
  const requests: string[] = []
  let holdToken = false
  let release: (() => void) | undefined
  const { service, vault } = await createService(createEnterpriseFetch(async (input, init) => {
    const path = new URL(input).pathname
    requests.push(path)
    const response = await fetch(input, init)
    if (holdToken && path.endsWith('/token')) await new Promise<void>(resolve => { release = resolve })
    return response
  }))
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('connected'))
  const original = await vault.read()
  const replace = vi.spyOn(vault, 'replace')
  const clear = vi.spyOn(vault, 'clear')
  holdToken = true
  await completeBrowserLogin(origin, (await service.startLogin(origin)).authorizationUrl)
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  const epoch = service['epoch']
  const generation = service['loginGeneration']
  const cancelling = service.cancelLogin()
  expect(service['loginGeneration']).toBeGreaterThan(generation)
  expect(service['epoch']).toBe(epoch)
  expect(service.authState().connected).toBe(false)
  release?.()
  expect(await cancelling).toMatchObject({ phase: 'idle', connected: false, modelsAvailable: false })
  expect(service.snapshot().loginExpiresAt).toBeUndefined()
  expect(await vault.read()).toEqual(original)
  expect(replace).not.toHaveBeenCalled()
  expect(clear).not.toHaveBeenCalled()
  expect(requests.filter(path => path.endsWith('/logout'))).toEqual([])
})
