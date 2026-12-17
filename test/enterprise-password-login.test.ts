import { generateKeyPairSync, privateDecrypt, constants } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { EnterpriseService } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import type { EnterpriseFetch } from '../packages/dsh-desktop-enterprise/desktop/platform-fetch'
import {
  adaptPlatformLogin,
  encryptLoginPassword,
  passwordFailureCode,
  readCaptcha,
  readPlatformEnvelope,
  wireId
} from '../packages/dsh-desktop-enterprise/desktop/password-login'
import { ENTERPRISE_VAULT_FILENAME, SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.()
})

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString()

it('encrypts a password the server key can read and does not trim it', () => {
  const cipher = encryptLoginPassword(publicPem, ' secret ')
  const plain = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(cipher, 'base64')
  ).toString('utf8')
  expect(plain).toBe(' secret ')
})

it('keeps numeric identity ids as strings and rejects a session without a lifetime', () => {
  expect(wireId(7)).toBe('7')
  expect(wireId('undefined')).toBeUndefined()
  const adapted = adaptPlatformLogin({
    token_type: 'Bearer',
    access_token: 'access',
    refresh_token: 'refresh',
    expires_in: 3600,
    refresh_expires_in: 7200,
    session_id: 'session',
    session_expires_at: '2099-01-01T00:00:00.000Z',
    user: { id: 7, user_name: 'alice' },
    tenant: { id: 3, name: 'team' }
  })
  expect(adapted.user).toMatchObject({ id: '7', username: 'alice', display_name: 'alice' })
  expect(adapted.tenant).toMatchObject({ id: '3', name: 'team' })
  expect(() => adaptPlatformLogin({ ...adapted, tenant: { id: '3' } })).toThrow('unsupported_session')
})

it('treats an HTTP 200 platform error as a failure and only accepts a real captcha image', () => {
  expect(readPlatformEnvelope(200, { status_code: 10600, status_message: 'no', data: {} }).ok).toBe(false)
  expect(passwordFailureCode(10655, 200)).toBe('tenant_invalid')
  expect(passwordFailureCode(10659, 200)).toBe('auth_unavailable')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString('base64')
  expect(readCaptcha({ status_code: 200, data: { user_captcha: true, captcha_key: 'key', captcha: png } })).toMatchObject({ state: 'required', key: 'key' })
  expect(readCaptcha({ status_code: 200, data: { user_capthca: false } })).toEqual({ state: 'off' })
  expect(readCaptcha({ status_code: 200, data: { user_captcha: true, captcha_key: 'key', captcha: Buffer.from('not-an-image').toString('base64') } }).state).toBe('invalid')
})

async function createService(fetchImpl: EnterpriseFetch) {
  const directory = await mkdtemp(join(tmpdir(), 'enterprise-password-login-'))
  const vault = new SecureEnterpriseCredentialVault(join(directory, ENTERPRISE_VAULT_FILENAME), {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: plainText => Buffer.from(plainText, 'utf8'),
    decryptString: encrypted => Buffer.from(encrypted as Buffer).toString('utf8')
  })
  const service = new EnterpriseService({ vault, fetchImpl, allowInsecureLoopback: true, productName: 'BISHENG', desktopVersion: '0.0.0-test' })
  await service.restore()
  cleanups.push(async () => { await service.stop(); await rm(directory, { recursive: true, force: true }) })
  return { service, vault }
}

function configBody(enabled: boolean) {
  return { enabled, ...(enabled ? { client_id: 'dsh-desktop', contract_version: '0.4.0' } : {}) }
}

it('returns to idle when a password attempt is abandoned while signing in', async () => {
  let release: () => void = () => {}
  const { service } = await createService(async input => {
    if (new URL(input).pathname.endsWith('/dsh/config')) {
      await new Promise<void>(resolve => { release = resolve })
    }
    return Response.json(configBody(false))
  })
  const pending = service.passwordLogin({ base: 'https://platform.example', username: 'alice', password: 'secret' })
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('signingIn'))
  service.abandonLoginAttempt()
  release()
  await pending
  expect(service.snapshot().phase).toBe('idle')
})

it('keeps the current epoch when browser login fails before a new account is stored', async () => {
  const { service } = await createService(async () => Response.json({ enabled: false }))
  const epoch = service['epoch']
  await expect(service.startLogin('https://platform.example')).rejects.toThrow('disabled')
  expect(service['epoch']).toBe(epoch)
})

it('does not request captcha, key, or login before an insecure HTTP address is confirmed', async () => {
  const paths: string[] = []
  const { service } = await createService(async input => {
    paths.push(new URL(input).pathname)
    return new Response('{}', { status: 200 })
  })
  await expect(service.passwordLogin({
    base: 'http://10.0.0.8',
    username: 'alice',
    password: 'secret'
  })).resolves.toMatchObject({ errorCode: 'network' })
  expect(paths).toEqual([])
})

it('stops after a disabled desktop contract and never posts the password', async () => {
  const paths: string[] = []
  const { service, vault } = await createService(async input => {
    paths.push(new URL(input).pathname)
    return Response.json(configBody(false))
  })
  const state = await service.passwordLogin({
    base: 'https://platform.example',
    username: 'alice',
    password: 'secret'
  })
  expect(state.errorCode).toBe('auth_unavailable')
  expect(paths.some(path => path.endsWith('/auth/login'))).toBe(false)
  expect((await vault.read()).session).toBeNull()
})

it('stores a password login as the shared desktop session and omits cookies', async () => {
  const calls: Array<{ path: string, credentials?: RequestCredentials }> = []
  const { service, vault } = await createService(async (input, init) => {
    const path = new URL(input).pathname
    calls.push({ path, credentials: init?.credentials })
    if (path.endsWith('/dsh/config')) return Response.json(configBody(true))
    if (path.endsWith('/public_key')) return Response.json({ status_code: 200, data: { public_key: publicPem } })
    if (path.endsWith('/dsh/models')) return Response.json({ object: 'list', data: [] })
    if (path.endsWith('/auth/login')) {
      const body = JSON.parse(String(init?.body)) as { client_id?: string, password?: string, user_name?: string }
      expect(body.client_id).toBe('bisheng-desktop')
      expect(body.user_name).toBe('alice')
      expect(body.password).not.toBe('secret')
      return Response.json({
        status_code: 200,
        data: {
          token_type: 'Bearer',
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          refresh_expires_in: 7200,
          session_id: 'session-1',
          session_expires_at: '2099-01-01T00:00:00.000Z',
          user: { id: 7, user_name: 'alice' },
          tenant: { id: 3, name: 'team' }
        }
      })
    }
    return new Response('{}', { status: 404 })
  })
  const state = await service.passwordLogin({
    base: 'https://platform.example',
    username: ' alice ',
    password: 'secret'
  })
  expect(state.phase === 'connected' || state.phase === 'degraded').toBe(true)
  expect(state.user).toMatchObject({ id: '7', username: 'alice', display_name: 'alice' })
  await vi.waitFor(() => {
    expect(calls.some(call => call.path.endsWith('/dsh/profile'))).toBe(true)
  })
  expect(calls.slice(0, 3).map(call => `${call.path}:${call.credentials ?? ''}`)).toEqual([
    '/api/v1/dsh/config:omit',
    '/api/v1/user/public_key:omit',
    '/api/v1/auth/login:omit'
  ])
  const stored = await vault.read()
  expect(stored.session?.user?.id).toBe('7')
  expect(stored.session?.tenant?.id).toBe('3')
  expect(stored.session?.access_lifetime_seconds).toBe(3600)
  expect(JSON.stringify(stored)).not.toContain('secret')
  expect(service['activeLoginAttempt']).toBeUndefined()
})

it('keeps a password login that was abandoned after the session write started', async () => {
  let releaseWrite: (() => void) | undefined
  const { service, vault } = await createService(async input => {
    const path = new URL(input).pathname
    if (path.endsWith('/dsh/config')) return Response.json(configBody(true))
    if (path.endsWith('/public_key')) return Response.json({ status_code: 200, data: { public_key: publicPem } })
    if (path.endsWith('/dsh/models')) return Response.json({ object: 'list', data: [] })
    if (path.endsWith('/auth/login')) {
      return Response.json({
        status_code: 200,
        data: {
          token_type: 'Bearer',
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          refresh_expires_in: 7200,
          session_id: 'session-1',
          session_expires_at: '2099-01-01T00:00:00.000Z',
          user: { id: 7, user_name: 'alice' },
          tenant: { id: 3, name: 'team' }
        }
      })
    }
    return new Response('{}', { status: 404 })
  })
  const replace = vault.replace.bind(vault)
  vault.replace = async (expectedGeneration, session) => {
    await new Promise<void>(resolve => { releaseWrite = resolve })
    return replace(expectedGeneration, session)
  }
  const pending = service.passwordLogin({ base: 'https://platform.example', username: 'alice', password: 'secret' })
  await vi.waitFor(() => expect(releaseWrite).toBeTypeOf('function'))
  service.abandonLoginAttempt()
  releaseWrite?.()
  const state = await pending
  expect(state.phase === 'connected' || state.phase === 'degraded').toBe(true)
  expect(state.user).toMatchObject({ id: '7', username: 'alice' })
  expect(service['activeLoginAttempt']).toBeUndefined()
})

function hangUntilAborted(init?: RequestInit): Promise<Response> {
  const signal = init?.signal
  return new Promise((_resolve, reject) => {
    if (!signal) return
    const fail = (): void => {
      const reason = signal.reason
      reject(reason instanceof Error ? reason : Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
    }
    if (signal.aborted) fail()
    else signal.addEventListener('abort', fail, { once: true })
  })
}

function armImmediateCredentialTimeout(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    expect(ms).toBe(15_000)
    return AbortSignal.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
  })
}

it('returns to idle when a credential-free login request hits the 15s timeout', async () => {
  const timeout = armImmediateCredentialTimeout()
  try {
    const { service } = await createService((_input, init) => hangUntilAborted(init))
    await expect(service.passwordLogin({
      base: 'https://platform.example', username: 'alice', password: 'secret'
    })).resolves.toMatchObject({ phase: 'idle', errorCode: 'network' })
    expect(timeout).toHaveBeenCalledWith(15_000)
  } finally {
    timeout.mockRestore()
  }
})

it('stops a silent captcha request at the same 15s timeout', async () => {
  const timeout = armImmediateCredentialTimeout()
  try {
    const { service } = await createService((_input, init) => hangUntilAborted(init))
    await expect(service.loadCaptcha('https://platform.example')).rejects.toMatchObject({ code: 'network' })
    expect(timeout).toHaveBeenCalledWith(15_000)
  } finally {
    timeout.mockRestore()
  }
})

it('cancels a silent password request without treating it as a timeout', async () => {
  let signal: AbortSignal | null | undefined
  const { service } = await createService((_input, init) => {
    signal = init?.signal
    return hangUntilAborted(init)
  })
  const pending = service.passwordLogin({ base: 'https://platform.example', username: 'alice', password: 'secret' })
  await vi.waitFor(() => expect(service.snapshot().phase).toBe('signingIn'))
  service.abandonLoginAttempt()
  await expect(pending).resolves.toMatchObject({ phase: 'idle' })
  expect(signal?.aborted).toBe(true)
  expect(service.snapshot().errorCode).toBeUndefined()
})

it('cancels an in-flight captcha request when the password attempt is abandoned', async () => {
  let signal: AbortSignal | null | undefined
  const { service } = await createService((_input, init) => {
    signal = init?.signal
    return hangUntilAborted(init)
  })
  const pending = service.loadCaptcha('https://platform.example')
  await vi.waitFor(() => expect(signal).toBeInstanceOf(AbortSignal))
  service.abandonLoginAttempt()
  await expect(pending).resolves.toEqual({ required: false })
  expect(signal?.aborted).toBe(true)
})
