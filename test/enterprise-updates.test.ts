import { expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EnterpriseService } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'
import { bindUpdateSession, enterpriseUpdates, enterprisePolicy } from '../packages/dsh-desktop-enterprise/desktop/enterprise-updates'

const base = 'https://example.invalid/site'
const path = 'api/v1/dsh/updates/feed/windows/x64/'
const resolvePolicy = (data: object, origin = base, edition = 'standard') => {
  const request = vi.fn(async () => Response.json({ status_code: 200, data: {
    source: 'local', auto_check: false, edition, revision: '1', feed_path: path, ...data
  } }))
  const result = enterprisePolicy(request, origin, 'fixture', new AbortController().signal, '1.7.0', 'win32', 'x64')
  return { request, result }
}

it('retains the login prefix and sends credentials only to authenticated local paths', async () => {
  const { request, result } = resolvePolicy({})
  expect(await result).toEqual({ root: base + '/' + path, authorization: 'Bearer fixture', auto: false, edition: 'standard' })
  expect(request).toHaveBeenCalledWith(base + '/api/v1/dsh/update-settings?edition=standard&version=1.7.0&platform=windows&arch=x64',
    expect.objectContaining({ headers: { authorization: 'Bearer fixture' }, redirect: 'error', credentials: 'omit' }))
})
it('never inherits credentials or a custom source for official downloads', async () => {
  expect(await resolvePolicy({ source: 'official' }).result).toEqual({ root: 'https://dshdesktop.com/work/updates/', auto: false })
  expect(await resolvePolicy({ source: 'official' }, base, 'custom').result).toBe('unmatched')
  expect(await resolvePolicy({ source: null }).result).toEqual({ root: 'https://dshdesktop.com/work/updates/', auto: false })
  expect(await resolvePolicy({ source: null, auto_check: true }).result).toEqual({ root: 'https://dshdesktop.com/work/updates/', auto: true })
  expect(await resolvePolicy({ source: null, edition: 'other' }).result).toBe('unmatched')
  await expect(resolvePolicy({ source: undefined }).result).rejects.toThrow()
  expect(await resolvePolicy({ edition: 'other' }).result).toBe('unmatched')
})
it('rejects alternate paths and insecure origins before sending credentials', async () => {
  await expect(resolvePolicy({ feed_path: '//other.invalid' }).result).rejects.toThrow()
  const { request, result } = resolvePolicy({}, 'http://example.invalid')
  await expect(result).rejects.toThrow()
  expect(request).not.toHaveBeenCalled()
})

it('rejects HTTP settings before sending a token if confirmation is missing or belongs to another deployment', async () => {
  const origin = 'http://enterprise.invalid:13001/site'
  const request = vi.fn(async () => Response.json({}))
  for (const confirmedHttpBase of [undefined, origin + '-other', 'http://enterprise.invalid:13002/site', 'http://other.invalid:13001/site']) {
    await expect(enterprisePolicy(request, origin, { token: 'fixture', confirmedHttpBase },
      new AbortController().signal, '1.7.0', 'win32', 'x64')).rejects.toThrow('Invalid update service')
  }
  expect(request).not.toHaveBeenCalled()
})

it('switches one standard client between signed-out, enterprise and signed-out checks without sharing credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'standard-update-'))
  const root = 'https://dshdesktop.com/work/updates/'
  const fetchImpl = vi.fn(async () => Response.json({ status_code: 200, data: {
    source: 'local', edition: 'standard', revision: '1', auto_check: true,
    feed_path: 'api/v1/dsh/updates/feed/macos/arm64/'
  } }))
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'vault'), {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'keychain',
    encryptString: text => Buffer.from(text),
    decryptString: bytes => bytes.toString()
  })
  const service = new EnterpriseService({ vault, fetchImpl, allowInsecureLoopback: false })
  const subscribe = vi.spyOn(service, 'subscribeMobileAccessAccount')
  const auth = vi.spyOn(service, 'authState')
  const access = vi.spyOn(service, 'updateAccess').mockResolvedValue({ token: 'private-token', confirmedHttpBase: undefined })
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' }, arch: { value: 'arm64' } }))
  const binding = bindUpdateSession(service, fetchImpl, '1.7.0', directory, directory)
  try {
    await writeFile(join(directory, 'package.json'), JSON.stringify({ dshDesktopUpdates: { strategy: 'feed', updatesBaseUrl: root } }))
    const resolve = () => enterpriseUpdates.current()?.resolve(new AbortController().signal)
    const notify = subscribe.mock.calls[0]![0]
    const guest = enterpriseUpdates.current()
    expect(await resolve()).toEqual({ root, auto: false })
    expect(fetchImpl).not.toHaveBeenCalled()
    auth.mockReturnValue({ connected: true, sessionVersion: 'account-a' })
    notify({ base, accessToken: 'private-token' })
    const signedIn = enterpriseUpdates.current()
    expect(signedIn).not.toBe(guest)
    expect(await resolve()).toEqual({ root: base + '/api/v1/dsh/updates/feed/macos/arm64/', auto: true,
      authorization: 'Bearer private-token', edition: 'standard' })
    notify({ base, accessToken: 'rotated' })
    expect(enterpriseUpdates.current()).toBe(signedIn)
    auth.mockReturnValue({ connected: false, sessionVersion: 'logged-out' })
    binding.signedOut() // Expiry can precede the next account notification.
    const expired = enterpriseUpdates.current()
    expect(expired).not.toBe(guest)
    expect(expired).not.toBe(signedIn)
    notify({})
    expect(enterpriseUpdates.current()).toBe(expired)
    expect(await resolve()).toEqual({ root, auto: false })
    expect(access).toHaveBeenCalledOnce()
    expect(fetchImpl).toHaveBeenCalledOnce()
  } finally {
    binding.dispose()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    await service.stop()
    await rm(directory, { recursive: true, force: true })
  }
  expect(enterpriseUpdates.current()).toBeUndefined()
})

it('limits a restored HTTP login to its own settings endpoint and keeps every feed on HTTPS', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'update-http-'))
  const origin = 'http://enterprise.invalid:13001/site'
  const root = 'https://dshdesktop.com/work/updates/'
  const vault = new SecureEnterpriseCredentialVault(join(directory, 'vault'), {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
    encryptString: text => Buffer.from(text), decryptString: bytes => bytes.toString()
  })
  const expires = new Date(Date.now() + 86_400_000).toISOString()
  await vault.replace(0, {
    base: origin, access_token: 'fixture', refresh_token: 'refresh',
    access_expires_at: expires, refresh_expires_at: expires, session_id: 'session', session_expires_at: expires,
    user: { id: '42', username: 'member', display_name: 'Member' }, tenant: { id: '6', name: 'Test' }
  })
  const service = new EnterpriseService({ vault, allowInsecureLoopback: false, fetchImpl: async () => Response.json({}) })
  const settings = (source: string | null) => Response.json({ status_code: 200, data: {
    source, edition: 'standard', revision: '1', auto_check: true, feed_path: 'api/v1/dsh/updates/feed/macos/arm64/'
  } })
  const request = vi.fn(async () => settings(null))
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' }, arch: { value: 'arm64' } }))
  const binding = bindUpdateSession(service, request, '1.7.0-test4', directory, directory)
  try {
    await writeFile(join(directory, 'package.json'), JSON.stringify({ dshDesktopUpdates: { strategy: 'feed', updatesBaseUrl: root } }))
    await service.restore()
    const session = enterpriseUpdates.current()
    if (!session || session.scope === 'signed-out') throw new Error('Expected a restored enterprise session')
    const resolve = () => session.resolve(new AbortController().signal)
    expect(await resolve()).toEqual({ root, auto: true })
    expect(request).toHaveBeenCalledWith(origin + '/api/v1/dsh/update-settings?edition=standard&version=1.7.0-test4&platform=macos&arch=arm64',
      expect.objectContaining({ headers: { authorization: 'Bearer fixture' }, redirect: 'error', credentials: 'omit', cache: 'no-store' }))
    request.mockResolvedValueOnce(settings('official'))
    expect(await resolve()).toEqual({ root, auto: true })
    request.mockResolvedValueOnce(settings('local'))
    expect(await resolve()).toBe('unmatched')
    request.mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
    expect(await resolve()).toBe('unmatched')
    for (const status of [302, 401, 503]) {
      request.mockResolvedValueOnce(new Response(null, { status }))
      await expect(resolve()).rejects.toThrow('Update service unavailable')
    }
    const { sessionVersion } = service.authState()
    await expect(service.updateAccess(sessionVersion, origin + '-other')).rejects.toThrow()
    await expect(service.updateAccess(sessionVersion, 'http://other.invalid/site')).rejects.toThrow()
    await service.logout()
    await expect(resolve()).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(7)
  } finally {
    binding.dispose()
    vi.unstubAllGlobals()
    await service.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
