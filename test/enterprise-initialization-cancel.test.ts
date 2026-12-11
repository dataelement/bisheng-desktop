import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { EnterpriseService } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'

it.each(['restore', 'refresh'] as const)('aborts the real %s request without clearing saved credentials', async stage => {
  const root = await mkdtemp(join(tmpdir(), 'enterprise-init-abort-'))
  const filename = join(root, 'fixture-vault')
  const vault = new SecureEnterpriseCredentialVault(filename, {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
    encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString()
  })
  await vault.replace(0, {
    base: 'https://enterprise.example', access_token: 'synthetic-access', refresh_token: 'synthetic-refresh',
    access_expires_at: '2099-01-01T00:00:00Z', refresh_expires_at: '2099-02-01T00:00:00Z'
  })
  const original = await readFile(filename)
  const cancellation = new AbortController()
  let entered: () => void = () => {}
  const requested = new Promise<void>(resolve => { entered = resolve })
  let observed: AbortSignal | null | undefined
  const service = new EnterpriseService({
    vault, allowInsecureLoopback: false, signal: cancellation.signal,
    fetchImpl: async (_input, init) => {
      observed = init?.signal
      entered()
      return new Promise<Response>((_resolve, reject) => {
        if (!observed) throw new Error('Missing request cancellation')
        if (observed.aborted) reject(observed.reason)
        else observed.addEventListener('abort', () => reject(observed?.reason), { once: true })
      })
    }
  })
  try {
    vi.spyOn(service, 'refreshModels').mockImplementation(async () => service.snapshot())
    vi.spyOn(service, 'refreshProfile').mockImplementation(async () => service.snapshot())
    if (stage === 'refresh') {
      const audit = vi.spyOn(service, 'refreshAuditCapability').mockResolvedValue(undefined)
      await service.restore()
      audit.mockRestore()
    }
    const operation = stage === 'restore' ? service.restore() : service.refresh()
    const failed = expect(operation).rejects.toMatchObject({ name: 'AbortError' })
    await requested
    cancellation.abort()
    await service.stop()
    await failed
    expect(observed?.aborted).toBe(true)
    expect(await readFile(filename)).toEqual(original)
    expect((await vault.read()).session?.refresh_token).toBe('synthetic-refresh')
  } finally {
    await service.stop()
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  }
})