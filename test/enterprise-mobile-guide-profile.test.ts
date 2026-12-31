import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import QRCode from 'qrcode'
import { describe, expect, it, vi } from 'vitest'
import { EnterpriseService } from '../packages/dsh-desktop-enterprise/desktop/enterprise-service'
import { EnterpriseProfileState } from '../packages/dsh-desktop-enterprise/desktop/profile-state'
import { SecureEnterpriseCredentialVault } from '../packages/dsh-desktop-enterprise/desktop/secure-credential-vault'

const base = 'https://enterprise.example'
const download = 'https://download.example/app#mobile'
const identity = { user: { id: 'u1', username: 'alice', display_name: 'Alice' }, tenant: { id: 't1', name: 'Team' } }

function apply(state: EnterpriseProfileState, mobile_app?: unknown) {
  state.apply({ ...identity, mobile_app }, base, 'u1', 't1', 0)
  return state.mobileApp(0)
}

function verifyImage(image: string, url: string) {
  expect(image).toMatch(/^data:image\/svg\+xml;base64,/u)
  const svg = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64').toString()
  expect(svg).not.toContain(url)
  const matrix = QRCode.create(url, { errorCorrectionLevel: 'M' }).modules
  const side = matrix.size + 8
  expect(svg).toContain('viewBox="0 0 ' + side + ' ' + side + '"')
  const pixels = new Uint8Array(side * side)
  for (const [, x, y, width] of svg.matchAll(/M(\d+) (\d+)\.5h(\d+)/gu)) {
    const start = Number(y) * side + Number(x)
    pixels.fill(1, start, start + Number(width))
  }
  const expected = new Uint8Array(side * side)
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) expected[(y + 4) * side + x + 4] = Number(matrix.get(y, x))
  }
  expect(pixels).toEqual(expected)
}

describe('enterprise mobile app download profile', () => {
  it.each(['BISHENG', 'BISHENG Dev'])('keeps the official download manual on legacy %s accounts', product => {
    const state = new EnterpriseProfileState(product)
    expect(state.mobileApp(0)).toBeUndefined()
    state.fail()
    expect(state.mobileApp(0)).toBeUndefined()
    state.fail(true)
    expect(state.mobileApp(0)).not.toHaveProperty('used')
    state.clear()
    const app = apply(state)
    expect(app).not.toHaveProperty('used')
    verifyImage(app!.qr, 'https://dshdesktop.com/zh/enterprise/#mobile-access')
    expect(apply(state, { used: false })?.used).toBe(false)
    expect(apply(state, { used: null })).toEqual(app)
    expect(apply(state, { used: 'false' })).toEqual(app)
    expect(apply(state, null)).toBeUndefined()
    state.fail(true)
    expect(state.mobileApp(0)).toBeUndefined()
  })

  it.each([undefined, 'Custom', 'BISHENG Pro'])('requires explicit download configuration on %s', product => {
    const state = new EnterpriseProfileState(product)
    expect(apply(state, { used: false })).toBeUndefined()
    const app = apply(state, { used: true, download_url: download })
    expect(app?.used).toBe(true)
    verifyImage(app!.qr, download)
    expect(apply(state)).toBeUndefined()
  })

  it.each([null, false, '', 'http://insecure.example', 'https://alice:pass@example.org', 'data:text/plain,a',
    'https:///bad', 'https://bad\nhost', 'https://example.org/' + '大'.repeat(1000)])('fails closed on invalid configuration %#', url => {
    const state = new EnterpriseProfileState('BISHENG')
    expect(apply(state, { used: false, download_url: url })).toBeUndefined()
    expect(state.user?.id).toBe('u1')
  })

  it('reuses only the image within one session and drops expired or failed usage evidence', () => {
    const spy = vi.spyOn(QRCode, 'create')
    try {
      const state = new EnterpriseProfileState('Custom')
      const app = apply(state, { used: true, download_url: download })
      expect(apply(state, { used: false, download_url: download })).toEqual({ qr: app?.qr, used: false })
      expect(state.mobileApp(60_000)).toEqual({ qr: app?.qr })
      expect(spy).toHaveBeenCalledTimes(1)
      state.fail()
      expect(state.mobileApp(100)).toEqual({ qr: app?.qr })
      state.clear()
      expect(state.mobileApp(100)).toBeUndefined()
      apply(state, { download_url: download })
      expect(spy).toHaveBeenCalledTimes(2)
    } finally { spy.mockRestore() }
  })

  it('publishes profile-only changes, rejects mismatched tenants and clears on logout without persisting metadata', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'enterprise-mobile-guide-'))
    const file = join(dir, 'vault')
    const vault = new SecureEnterpriseCredentialVault(file, {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'keychain',
      encryptString: value => Buffer.from(value), decryptString: value => Buffer.from(value as Buffer).toString()
    })
    const now = Date.now()
    let used = false
    let tenant = identity.tenant
    const service = new EnterpriseService({
      vault, now: () => now, allowInsecureLoopback: false, productName: 'Custom',
      fetchImpl: async input => {
        const path = new URL(String(input)).pathname
        if (path === '/api/v1/dsh/profile') return Response.json({ ...identity, tenant, mobile_app: { used, download_url: download } })
        if (path === '/api/v1/dsh/models') return Response.json({ object: 'list', data: [] })
        return Response.json({})
      }
    })
    try {
      await vault.replace(0, {
        ...identity, base, access_token: 'test-access', refresh_token: 'test-refresh',
        access_expires_at: new Date(now + 86_400_000).toISOString(), refresh_expires_at: new Date(now + 172_800_000).toISOString()
      })
      const stored = await readFile(file)
      await service.restore()
      await service.refreshProfile()
      const before = await service.readState()
      expect(before.mobileApp?.used).toBe(false)
      expect(before.mobileApp).not.toHaveProperty('url')
      used = true
      const after = await service.refreshProfile('profile-update')
      expect(after.revision).toBeGreaterThan(before.revision)
      expect(after.mobileApp).toEqual({ qr: before.mobileApp?.qr, used: true })
      tenant = { ...identity.tenant, id: 't2' }
      used = false
      const failed = await service.refreshProfile('profile-update')
      expect(failed.connected).toBe(true)
      expect(failed.mobileApp).toEqual({ qr: before.mobileApp?.qr })
      expect(failed.revision).toBeGreaterThan(after.revision)
      expect(await readFile(file)).toEqual(stored)
      await service.logout()
      expect(await service.readState()).not.toHaveProperty('mobileApp')
    } finally {
      await service.stop()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
