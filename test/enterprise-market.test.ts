import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { isolatePackage } from './enterprise-isolated-package-tree.mjs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { applyEnterpriseMarket, createMarketController, hostDshEntryPath, isMarketVersionCompatible } from '../packages/dsh-desktop-enterprise/market.js'
import { installOfflineBundle, readBundleZip, sha256, validateOfflineBundle, verifyInstalledBundle } from '../packages/dsh-desktop-enterprise/offline-bundle.js'
import { acceptMarketSnapshot } from '../packages/dsh-desktop-enterprise/market-policy.js'
import { zipEntries } from './enterprise-bundle-fixture.mjs'

const paths: string[] = [], controllers: Array<{ stop: () => Promise<void> }> = []
async function removeTemporary(path: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(path, { recursive: true, force: true })
      return
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
      if (attempt >= 4 || (code !== 'ENOTEMPTY' && code !== 'EBUSY' && code !== 'EPERM')) throw error
      await new Promise(resolve => setTimeout(resolve, 200 * (attempt + 1)))
    }
  }
}
afterEach(async () => {
  for (const controller of controllers.splice(0)) await controller.stop()
  for (const path of paths.splice(0)) await removeTemporary(path)
  vi.useRealTimers()
}, 120_000)
const pluginId = 'a'.repeat(32), versionId = 'b'.repeat(32), target = `${process.platform}-${process.arch}`
const account = { connected: true, desktopVersion: '0.9.2', base: 'https://enterprise.example/bisheng', user: { id: '20' }, tenant: { id: '2', name: 'Company' }, sessionExpiresAt: new Date(Date.now() + 86400000).toISOString() }
function bundle(version = '1.0.0', source = 'export function apply(ctx) { ctx.effect(() => () => {}, "test plugin") }') {
  const files = { 'node_modules/company-demo/package.json': Buffer.from(JSON.stringify({ name: 'company-demo', version, type: 'module', main: 'index.js' })), 'node_modules/company-demo/index.js': Buffer.from(source) }
  const manifest = { schema_version: 1, plugin: { name: 'company-demo', version, display_name: 'Company Demo', description: 'Internal reporting', publisher: 'Company', license: 'MIT', desktop_min: '0.9.1', permissions: [], services: [] }, targets: { [target]: Object.fromEntries(Object.entries(files).map(([path, value]) => [path, sha256(value)])) } }
  const bytes = zipEntries({ 'manifest.json': Buffer.from(JSON.stringify(manifest)), ...Object.fromEntries(Object.entries(files).map(([path, value]) => [`bundles/${target}/${path}`, value])) })
  return { bytes, manifest, expected: { name: 'company-demo', version, digest: sha256(bytes) } }
}
async function home() { const directory = await realpath(await mkdtemp(join(tmpdir(), 'enterprise-market-'))); paths.push(directory); await mkdir(join(directory, 'profiles/node_modules'), { recursive: true }); return directory }

async function installHost(root: string) {
  const reactDom = join(root, 'node_modules/react-dom')
  const dshLib = join(root, 'node_modules/@deepseek-ai/dsh/lib')
  await mkdir(reactDom, { recursive: true })
  await mkdir(dshLib, { recursive: true })
  await writeFile(join(reactDom, 'package.json'), JSON.stringify({ name: 'react-dom', main: 'index.js' }))
  await writeFile(join(reactDom, 'index.js'), 'module.exports = {}\n')
  await writeFile(join(dshLib, '..', 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', bin: { dsh: 'lib/bin.js' } }))
  await writeFile(join(dshLib, 'bin.js'), 'process.exit(0)\n')
  return join(dshLib, 'bin.js')
}

function namedBundle(name: string, fields: Record<string, unknown>) {
  const files = {
    [`node_modules/${name}/package.json`]: Buffer.from(JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js', ...fields })),
    [`node_modules/${name}/index.js`]: Buffer.from('export function apply() {}')
  }
  const manifest = {
    ...bundle().manifest,
    plugin: { ...bundle().manifest.plugin, name },
    targets: { [target]: Object.fromEntries(Object.entries(files).map(([path, value]) => [path, sha256(value)])) }
  }
  const bytes = zipEntries({
    'manifest.json': Buffer.from(JSON.stringify(manifest)),
    ...Object.fromEntries(Object.entries(files).map(([path, value]) => [`bundles/${target}/${path}`, value]))
  })
  return { bytes, expected: { name, version: '1.0.0', digest: sha256(bytes) } }
}

describe('offline bundles', () => {
  it('uses native root composition and ESM resolution with revocable instance credentials', async () => {
    const root = await home()
    const { stdout } = await promisify(execFile)(process.execPath, ['--expose-internals', join(process.cwd(), 'test/enterprise-root-smoke.mjs'), root], {
      cwd: root, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }, timeout: 30000
    })
    expect(stdout.trim()).toBe('PASS')
  })
  it('installs a verified generation without package manager or network access', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'))
    try {
      const data = bundle(), root = await home()
      const result = await installOfflineBundle(root, data.bytes, data.expected, target)
      expect(await readFile(join(result.directory, 'node_modules/company-demo/index.js'), 'utf8')).toContain('apply')
      await expect(verifyInstalledBundle({ ...result, ...data.expected }, target)).resolves.toHaveProperty('manifest')
      expect(fetch).not.toHaveBeenCalled()
    } finally { fetch.mockRestore() }
  })
  it('rejects corrupt artifacts, unlisted files and path traversal', () => {
    const data = bundle()
    expect(() => validateOfflineBundle(Buffer.from('corrupt'), data.expected, target)).toThrow(/checksum/)
    expect(() => readBundleZip(zipEntries({ '../escape': Buffer.from('bad') }))).toThrow(/Unsafe/)
    expect(() => readBundleZip(zipEntries({ 'NUL.txt': Buffer.from('bad') }))).toThrow(/Unsafe/)
    expect(() => readBundleZip(zipEntries({ 'case/file': Buffer.from('1'), 'CASE/FILE': Buffer.from('2') }))).toThrow(/Unsafe/)
  })
  it('detects installed code tampering before activation', async () => {
    const data = bundle(), root = await home()
    const result = await installOfflineBundle(root, data.bytes, data.expected, target)
    await writeFile(join(result.directory, 'node_modules/company-demo/index.js'), 'tampered')
    await expect(verifyInstalledBundle({ ...result, ...data.expected }, target)).rejects.toThrow(/changed/)
  })

  it('accepts react-dom from the current host entry without a profile link', async () => {
    const root = await home()
    const entry = await installHost(root)
    const data = namedBundle('company-ui', { peerDependencies: { 'react-dom': '*' } })
    const generation = await installOfflineBundle(root, data.bytes, data.expected, target, { dshEntryPath: entry })
    expect(generation.pluginName).toBe('company-ui')
    await expect(lstat(join(root, 'profiles/node_modules/react-dom'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('verifies absent Profile host peers from a separate current installation without accepting ordinary dependencies', async () => {
    const root = await home(), installation = await home()
    const entry = await installHost(installation)
    const host = join(installation, 'node_modules/@deepseek-ai/test-peer')
    await mkdir(host, { recursive: true })
    await writeFile(join(host, 'package.json'), JSON.stringify({ name: '@deepseek-ai/test-peer', main: 'index.js' }))
    await writeFile(join(host, 'index.js'), 'module.exports = {}')
    const data = namedBundle('company-host-peer', { peerDependencies: { '@deepseek-ai/test-peer': '*' } })
    await expect(installOfflineBundle(root, data.bytes, data.expected, target, { dshEntryPath: entry })).resolves.toHaveProperty('directory')
    await expect(lstat(join(root, 'profiles/node_modules/@deepseek-ai/test-peer'))).rejects.toMatchObject({ code: 'ENOENT' })
    const ordinary = join(installation, 'node_modules/ordinary-only-in-host')
    await mkdir(ordinary, { recursive: true })
    await writeFile(join(ordinary, 'package.json'), JSON.stringify({ name: 'ordinary-only-in-host', main: 'index.js' }))
    await writeFile(join(ordinary, 'index.js'), 'module.exports = {}')
    const missing = namedBundle('company-missing-dependency', { dependencies: { 'ordinary-only-in-host': '*' } })
    await expect(installOfflineBundle(root, missing.bytes, missing.expected, target, { dshEntryPath: entry })).rejects.toThrow('ordinary-only-in-host')
    const missingPeer = namedBundle('company-missing-host', { peerDependencies: { '@deepseek-ai/unavailable-peer': '*' } })
    await expect(installOfflineBundle(root, missingPeer.bytes, missingPeer.expected, target, { dshEntryPath: entry })).rejects.toThrow('@deepseek-ai/unavailable-peer')
  })

  it('keeps the missing host entry path when installation cannot be anchored', async () => {
    const root = await home()
    await installHost(root)
    const data = namedBundle('company-ui', { peerDependencies: { 'react-dom': '*' } })
    const missing = join(root, 'missing-host', 'bin.js')
    await expect(installOfflineBundle(root, data.bytes, data.expected, target, { dshEntryPath: missing })).rejects.toThrow(missing)
    await expect(lstat(join(root, 'profiles/.enterprise-generations'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not accept an ordinary dependency from the host tree when the anchor is set', async () => {
    const root = await home()
    const entry = await installHost(root)
    const unrelated = join(root, 'node_modules/unrelated')
    await mkdir(unrelated, { recursive: true })
    await writeFile(join(unrelated, 'package.json'), JSON.stringify({ name: 'unrelated', main: 'index.js' }))
    await writeFile(join(unrelated, 'index.js'), 'module.exports = {}\n')
    const data = namedBundle('company-extra', {
      peerDependencies: { 'react-dom': '*' },
      dependencies: { unrelated: '*' }
    })
    await expect(installOfflineBundle(root, data.bytes, data.expected, target, { dshEntryPath: entry }))
      .rejects.toThrow(/unrelated resolves outside the generation and installation closure/)
  })

  it('resolves the enterprise host entry to the current DSH installation', async () => {
    expect(await realpath(hostDshEntryPath())).toBe(await realpath(join(process.cwd(), 'node_modules/@deepseek-ai/dsh/lib/bin.js')))
  })
})

describe('enterprise policy', () => {
  it('binds unsigned snapshots to tenant, user, device and freshness', () => {
    const now = Date.now()
    const snapshot = { tenant_id: '2', user_id: '20', device_id: 'device', synced_at: Math.floor(now / 1000), policies: [] }
    expect(acceptMarketSnapshot(snapshot, account, 'device', now)).toMatchObject({ tenant_id: '2' })
    expect(() => acceptMarketSnapshot(snapshot, { ...account, tenant: { id: '3' } }, 'device', now)).toThrow()
    expect(() => acceptMarketSnapshot(snapshot, account, 'other', now)).toThrow()
    expect(() => acceptMarketSnapshot(snapshot, account, 'device', now + 6 * 60_000)).toThrow(/stale/)
    expect(() => acceptMarketSnapshot({ ...snapshot, policies: [{ plugin_id: pluginId, name: 'company-demo', disabled: false, revision: 1, current_version_id: versionId, versions: [{ id: versionId, digest: 'not-a-digest' }] }] }, account, 'device', now)).toThrow(/digest/)
  })

  it.each([100, 101, 1001])('accepts all %i versions and still validates every entry', count => {
    const now = Date.now()
    const versions = Array.from({ length: count }, (_, index) => ({
      id: index.toString(16).padStart(32, '0'), digest: 'd'.repeat(64)
    }))
    const policy = {
      plugin_id: pluginId, name: 'company-demo', disabled: false, revision: 1,
      current_version_id: versions[0]?.id, versions
    }
    const snapshot = { tenant_id: '2', user_id: '20', device_id: 'device', synced_at: Math.floor(now / 1000), policies: [policy] }
    expect(acceptMarketSnapshot(snapshot, account, 'device', now)).toBe(snapshot)
    expect(policy.versions).toHaveLength(count)
    const last = versions[count - 1]
    if (!last) throw new Error('Missing test version.')
    last.digest = 'not-a-digest'
    expect(() => acceptMarketSnapshot(snapshot, account, 'device', now)).toThrow(/digest/)
    last.digest = 'd'.repeat(64)
    last.id = versions[0]?.id ?? ''
    expect(() => acceptMarketSnapshot(snapshot, account, 'device', now)).toThrow(/Duplicate market version/)
  })

})

async function fixture(options: { authorizationAvailable?: boolean; community?: boolean } = {}) {
  const root = await home(), ctx = new Context()
  let current = bundle(), currentId = versionId, disabled = false, online = true, revision = 2, connected = true
  if (options.community) {
    const bytes = zipEntries({
      'package.json': Buffer.from(JSON.stringify({ name: 'company-demo', version: '1.0.0', type: 'module', main: 'index.js' })),
      'index.js': Buffer.from('export function apply(ctx) { ctx.effect(() => () => {}, "community test") }')
    })
    current = { ...current, bytes, expected: { ...current.expected, digest: sha256(bytes) } }
  }
  let identity = account
  const approved = new Map([[versionId, current.expected.digest]])
  const request = vi.fn(async (path: string, body?: { device_id: string }) => {
    if (!online) throw new Error('Network unavailable')
    if (path.endsWith('/artifact')) return current.bytes
    let data: unknown
    if (path.endsWith('/capabilities')) data = { enabled: true, contract_version: 2, tenant_id: '2', sync_seconds: 60 }
    else if (path.endsWith('/sync')) data = { tenant_id: '2', user_id: identity.user.id, device_id: body!.device_id, synced_at: Math.floor(Date.now() / 1000),
      policies: [{ plugin_id: pluginId, name: 'company-demo', disabled, revision, current_version_id: disabled ? null : currentId, versions: [...approved].map(([id, digest]) => ({ id, digest })) }] }
    else data = { total: disabled ? 0 : 1, data: disabled ? [] : [{ id: pluginId, name: 'company-demo', display_name: 'Company Demo', current_version_id: currentId, revision,
      versions: [{ id: currentId, version: current.expected.version, digest: current.expected.digest, manifest: current.manifest }] }] }
    return { status_code: 200, data }
  })
  const active = new Set<string>()
  const market = createMarketController(ctx, { state: () => ({ ...identity, connected }), marketRequest: request }, { home: root, target, ...options,
    load: async (record: { directory: string; version: string; config?: Record<string, unknown> }) => {
      const module = await import(pathToFileURL(join(record.directory, 'node_modules/company-demo/index.js')).href)
      const fiber = ctx.plugin(module, record.config)
      await fiber
      active.add(record.version)
      return { get state() { return active.has(record.version) ? fiber.state : 0 }, dispose: async () => { active.delete(record.version); await fiber.dispose() } }
    } })
  controllers.push(market)
  return { root, market, request, active, setDesktopVersion: (value: string) => { identity = { ...identity, desktopVersion: value } }, swap: () => { identity = { ...account, user: { id: '21' } } }, disconnect: () => { connected = false }, offline: () => { online = false }, reconnect: () => { online = true }, disable: () => { disabled = true; revision++ }, update: (source?: string) => {
    current = bundle('1.1.0', source); currentId = 'c'.repeat(32); approved.set(currentId, current.expected.digest); revision++
  } }
}

describe('account-bound plugin references', () => {
  it.each(['keep', 'revoke', 'swap', 'timeout'])('uses only the freshly synchronized policy during a timer tick (%s)', async mode => {
    const { market, request, disable, swap } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    const ref = (await market.listReferences())[0]!.ref
    const original = request.getMockImplementation()!
    let release!: () => void, notify!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const started = new Promise<void>(resolve => { notify = resolve })
    request.mockImplementation(async (path, body) => {
      if (path.endsWith('/sync')) { notify(); await gate }
      return original(path, body)
    })
    const sync = market.tick()
    await started
    try {
      if (mode === 'timeout') vi.useFakeTimers()
      const result = market.resolveReferences([ref])
      if (mode === 'timeout') {
        const check = expect(result).rejects.toMatchObject({ code: 'market_unavailable' })
        await vi.advanceTimersByTimeAsync(5_001)
        await check
      } else {
        if (mode === 'revoke') disable()
        if (mode === 'swap') swap()
        release()
        if (mode === 'swap') await expect(result).rejects.toMatchObject({ code: 'market_unavailable' })
        else if (mode === 'revoke') expect(await result).toEqual([{ ref, unavailable: true }])
        else expect(await result).toMatchObject([{ ref, name: 'company-demo' }])
      }
    } finally {
      vi.useRealTimers()
      release()
      if (mode === 'swap') await expect(sync).rejects.toThrow(/account changed/)
      else await sync
    }
  })

  it('projects only the live, authorized metadata and preserves order without fetching or activating', async () => {
    const { market, request, active, update, disable } = await fixture()
    const state = await market.act({ action: 'install', plugin_id: pluginId, config: { secret: 'private-value' } })
    request.mockClear()
    const [item] = await market.listReferences()
    expect(item).toEqual({ ref: expect.stringMatching(/^[a-f0-9]{64}$/), title: 'Company Demo', name: 'company-demo', version: '1.0.0' })
    const ref = item!.ref, missing = 'f'.repeat(64)
    expect(ref).not.toBe(state.accountKey)
    const resolved = { ...item, bundle: `enterprise:${state.accountKey}:${pluginId}` }
    expect(await market.resolveReferences([missing, ref])).toEqual([{ ref: missing, unavailable: true }, resolved])
    active.clear()
    expect(await market.listReferences()).toEqual([])
    expect(request).not.toHaveBeenCalled()
    active.add('1.0.0')
    update()
    await market.act({ action: 'install', plugin_id: pluginId })
    expect(await market.resolveReferences([ref])).toEqual([{ ...resolved, version: '1.1.0' }])
    disable()
    await market.synchronize()
    expect(await market.resolveReferences([ref])).toEqual([{ ref, unavailable: true }])
  })

  it('never rebinds an old reference to the same enterprise plugin installed by another account', async () => {
    const { market, swap } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    const oldRef = (await market.listReferences())[0]!.ref
    swap()
    await market.act({ action: 'install', plugin_id: pluginId })
    const newRef = (await market.listReferences())[0]!.ref
    expect(newRef).not.toBe(oldRef)
    expect(await market.resolveReferences([oldRef, newRef])).toMatchObject([
      { ref: oldRef, unavailable: true }, { ref: newRef, name: 'company-demo' }
    ])
    await market.act({ action: 'uninstall', plugin_id: pluginId })
    expect(await market.resolveReferences([newRef])).toEqual([{ ref: newRef, unavailable: true }])
  })

  it('rechecks snapshot age, account, logout and availability at resolution time', async () => {
    const { market, swap, disconnect, offline, reconnect } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    const ref = (await market.listReferences())[0]!.ref
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 6 * 60_000)
    await expect(market.resolveReferences([ref])).rejects.toMatchObject({ code: 'market_unavailable' })
    vi.useRealTimers()
    offline()
    await market.synchronize()
    await expect(market.listReferences()).rejects.toMatchObject({ code: 'market_unavailable' })
    reconnect()
    await market.synchronize()
    expect(await market.listReferences()).toMatchObject([{ ref }])
    swap()
    await expect(market.resolveReferences([ref])).rejects.toMatchObject({ code: 'market_unavailable' })
    disconnect()
    await expect(market.resolveReferences([ref])).rejects.toMatchObject({ code: 'session_expired' })
  })

  it('uses the same authorization at both read-only endpoints and rejects forged input or an in-flight swap', async () => {
    const { root, request } = await fixture()
    const ctx = new Context()
    const routes = new Map<string, (request: Request) => Promise<Response>>()
    ctx.provide('connection', { fetch: { register(config: { path: string; fetch: (request: Request) => Promise<Response> }) {
      routes.set(config.path, config.fetch)
      return () => undefined
    } } })
    let current = account
    const refreshState = vi.fn(async () => {})
    const readReferenceIdentity = vi.fn(async () => current)
    const call = (body?: string) => {
      const path = '/api/enterprise.market.references' + (body === undefined ? '' : '/resolve')
      const handler = routes.get(path)
      if (!handler) throw new Error('Reference route missing')
      return handler(new Request('http://localhost' + path, { method: body === undefined ? 'GET' : 'POST', body }))
    }
    try {
      const market = applyEnterpriseMarket(ctx, { state: () => current, marketRequest: request, refreshState, readReferenceIdentity },
        { home: root, target, load: async () => ({ state: 2, dispose: async () => {} }) })
      await market.act({ action: 'install', plugin_id: pluginId })
      refreshState.mockClear()
      const listing = await call()
      expect(listing.status).toBe(200)
      expect(listing.headers.get('cache-control')).toBe('no-store')
      const { items } = await listing.json()
      expect(items).toMatchObject([{ title: 'Company Demo' }])
      const body = JSON.stringify({ refs: [items[0].ref] })
      expect(items[0]).not.toHaveProperty('bundle')
      expect(await (await call(body)).json()).toEqual({ items: [{ ...items[0], bundle: `enterprise:${market.state().accountKey}:${pluginId}` }] })
      for (const input of ['{', '{}', '{"refs":["bad"]}', '{"refs":[],"accountKey":"forged"}']) {
        const response = await call(input)
        expect(response.status).toBe(400)
        expect(await response.json()).toMatchObject({ errorCode: 'invalid_references' })
      }
      expect(refreshState).not.toHaveBeenCalled()
      readReferenceIdentity.mockResolvedValueOnce({ ...account, user: { id: '21' } })
      expect((await call(body)).status).toBe(503)
      readReferenceIdentity.mockResolvedValueOnce({ ...account, sessionExpiresAt: new Date(0).toISOString() })
      expect((await call(body)).status).toBe(401)
      readReferenceIdentity.mockImplementationOnce(async () => { current = { ...account, user: { id: '21' } }; return account })
      expect((await call(body)).status).toBe(503)
      current = { ...account, connected: false }
      expect((await call()).status).toBe(401)
    } finally { await ctx.fiber.dispose() }
  })
})

describe('account-bound lifecycle', () => {
  it('installs and re-enables a community generation through the enterprise controller', async () => {
    const { market, active } = await fixture({ community: true })
    const state = await market.act({ action: 'install', plugin_id: pluginId })
    expect(state.installed[0]?.status).toBe('enabled')
    expect(active.has('1.0.0')).toBe(true)
    await market.act({ action: 'disable', plugin_id: pluginId })
    expect(active.size).toBe(0)
    await market.act({ action: 'enable', plugin_id: pluginId })
    expect(active.has('1.0.0')).toBe(true)
  })

  it('restores a missing exact version after restart without losing its config', async () => {
    const { market, root, request, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId, config: { endpoint: 'https://xpie.example.test' } })
    await market.stop()
    const document = JSON.parse(await readFile(join(root, 'enterprise-market', sha256(`${account.base}|${account.tenant.id}|${account.user.id}`) + '.json'), 'utf8'))
    const installed = document.installed[0]
    await rm(installed.directory, { recursive: true })
    await market.synchronize()
    const recovered = JSON.parse(await readFile(join(root, 'enterprise-market', sha256(`${account.base}|${account.tenant.id}|${account.user.id}`) + '.json'), 'utf8')).installed[0]
    expect(recovered).toMatchObject({ version_id: installed.version_id, digest: installed.digest, config: installed.config, status: 'enabled' })
    expect(recovered.directory).not.toBe(installed.directory)
    expect(active.has('1.0.0')).toBe(true)
    expect(request.mock.calls.filter(([path]) => String(path).endsWith('/artifact'))).toHaveLength(2)
  })

  it('fails closed before catalog or activation without the desktop authorization service', async () => {
    const { market, request, active } = await fixture({ authorizationAvailable: false })
    await market.synchronize()
    expect(market.state()).toMatchObject({ connected: true, online: true })
    expect(await market.catalog()).toMatchObject({ total: 1, installReady: false, failureCode: 'authorization_unavailable', error: 'Enterprise plugins require the desktop authorization service. Open the market in the desktop app or contact your administrator.' })
    await expect(market.act({ action: 'install', plugin_id: pluginId })).rejects.toMatchObject({ code: 'authorization_unavailable' })
    expect(request.mock.calls.some(([path]) => path.endsWith('/artifact'))).toBe(false)
    expect(active.size).toBe(0)
  })
  it('installs from an unsigned enterprise market without a deployment signing key', async () => {
    const { market, active } = await fixture()
    expect(await market.catalog()).toMatchObject({ connected: true, installReady: true, total: 1, user: { id: '20' } })
    await market.act({ action: 'install', plugin_id: pluginId })
    expect(active.size).toBe(1)
  })
  it('returns an empty catalog after logout and rejects a previous account response', async () => {
    const { market, request, swap, disconnect } = await fixture()
    let release!: () => void
    const waiting = new Promise<void>(resolve => { release = resolve })
    request.mockImplementationOnce(async () => { await waiting; return { status_code: 200, data: { enabled: true, contract_version: 2, tenant_id: '2', sync_seconds: 60 } } })
    const result = market.catalog()
    await vi.waitFor(() => expect(request).toHaveBeenCalled())
    swap(); release()
    await expect(result).rejects.toThrow(/account changed/)
    disconnect()
    expect(await market.catalog()).toMatchObject({ connected: false, total: 0, data: [] })
  })
  it('blocks cross-tenant capability responses before fetching a catalog', async () => {
    const { market, request } = await fixture()
    request.mockImplementationOnce(async () => ({ status_code: 200, data: { enabled: true, contract_version: 2, tenant_id: 'other', sync_seconds: 60 } }))
    await expect(market.catalog()).rejects.toThrow(/tenant mismatch/)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('installs, disables, enables, and uninstalls a real Cordis plugin', async () => {
    const { market, active, request } = await fixture()
    const state = await market.act({ action: 'install', plugin_id: pluginId })
    expect(state.installed[0]?.status).toBe('enabled'); expect(active.has('1.0.0')).toBe(true)
    await market.act({ action: 'disable', plugin_id: pluginId }); expect(active.size).toBe(0)
    await market.act({ action: 'enable', plugin_id: pluginId }); expect(active.size).toBe(1)
    await market.act({ action: 'uninstall', plugin_id: pluginId }); expect(active.size).toBe(0)
    expect(market.state().installed).toHaveLength(0)
    expect(request.mock.calls.every(([path]) => path.startsWith('/api/v1/dsh/market/'))).toBe(true)
  })
  it('retains the prior generation when an updated plugin throws during loading', async () => {
    const { market, update, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    update('export function apply() { throw new Error("bad update") }')
    await expect(market.act({ action: 'install', plugin_id: pluginId })).rejects.toThrow(/bad update/)
    expect(market.state().installed[0]?.version).toBe('1.0.0'); expect(active.has('1.0.0')).toBe(true)
  })
  it('unloads all versions on policy disable and clears authorization on logout', async () => {
    const { market, disable, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId }); disable(); await market.synchronize()
    expect(active.size).toBe(0); expect(market.state().installed[0]?.status).toBe('disabled')
    await expect(market.act({ action: 'enable', plugin_id: pluginId })).rejects.toThrow(/authorization/)
    await market.stop(); expect(active.size).toBe(0)
  })
  it('keeps the enable preference across a brief outage and restores it after reconnect', async () => {
    const { market, update, offline, reconnect, active } = await fixture()
    update('export function apply(ctx, config) { if (config.service !== "intranet") throw new Error("service required") }')
    await expect(market.act({ action: 'install', plugin_id: pluginId })).rejects.toThrow(/service required/)
    await market.act({ action: 'install', plugin_id: pluginId, config: { service: 'intranet' } })
    await expect(market.act({ action: 'configure', plugin_id: pluginId, config: { service: 'wrong' } })).rejects.toThrow(/service required/)
    expect(active.has('1.1.0')).toBe(true)
    await market.stop(); expect(active.size).toBe(0)
    offline(); await market.synchronize()
    expect(active.size).toBe(0)
    expect(market.state().installed[0]).toMatchObject({ enabled: true, status: 'failed' })
    expect(market.state().installed[0]?.error).toBe('Network unavailable')
    reconnect(); await market.synchronize()
    expect(active.has('1.1.0')).toBe(true)
    expect(market.state().installed[0]?.status).toBe('enabled')
    expect(market.state().installed[0]).not.toHaveProperty('error')
    expect((await market.catalog()).installed[0]).not.toHaveProperty('error')
  })
  it('clears visible installations immediately on account change and unloads on disconnect', async () => {
    const { market, swap, disconnect, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    swap(); expect(market.state().installed).toEqual([])
    disconnect(); await market.tick()
    expect(active.size).toBe(0)
  })
  it('stops a running plugin when synchronization fails and keeps the user switch', async () => {
    const { market, offline, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId })
    offline(); await market.synchronize()
    expect(active.size).toBe(0)
    expect(market.state().installed[0]).toMatchObject({ enabled: true, status: 'failed' })
  })
  it('stops plugins while offline and blocks new activation', async () => {
    const { market, offline, active } = await fixture()
    await market.act({ action: 'install', plugin_id: pluginId }); offline(); await market.synchronize()
    expect(active.size).toBe(0)
    expect(market.state().installed[0]?.enabled).toBe(true)
    await market.act({ action: 'disable', plugin_id: pluginId })
    await expect(market.act({ action: 'enable', plugin_id: pluginId })).rejects.toThrow(/Network unavailable/)
    expect(active.size).toBe(0)
  })
})

describe('review regressions', () => {
  it('uses actual release and prerelease versions, and rejects missing version metadata', () => {
    expect(isMarketVersionCompatible('0.9.2', '0.9.2')).toBe(true)
    expect(isMarketVersionCompatible('0.9.2-test.1', '0.9.1')).toBe(true)
    expect(isMarketVersionCompatible('0.9.2-test.1', '0.9.2')).toBe(false)
    expect(isMarketVersionCompatible('0.9.2-beta.1', '0.9.2')).toBe(false)
    expect(isMarketVersionCompatible('0.9.2', '0.9.2-beta.1')).toBe(true)
    expect(isMarketVersionCompatible('', '0.9.2')).toBe(false)
    expect(isMarketVersionCompatible('0.9.2', 'invalid')).toBe(false)
  })

  it('keeps catalog browsing available but disables installation on an unpatched Manager', async () => {
    const { root, request } = await fixture()
    const ctx = new Context()
    const registrations = new Map<string, (request: { url: string }) => Promise<Response>>()
    ctx.provide('connection', { fetch: { register(config: { path: string; fetch: (request: { url: string }) => Promise<Response> }) { registrations.set(config.path, config.fetch); return () => undefined } } })
    const manager = { managedBundleSourceContract: 0 }
    ctx.provide('pluginManager', manager)
    try {
      applyEnterpriseMarket(ctx, { state: () => account, marketRequest: request }, { home: root, target })
      const fetchCatalog = registrations.get('/api/enterprise.market.catalog')
      if (!fetchCatalog) throw new Error('Catalog route was not registered.')
      const browse = async () => (await fetchCatalog({ url: 'http://localhost/api/enterprise.market.catalog' })).json()
      expect(await browse()).toMatchObject({ connected: true, total: 1, installReady: false })
      manager.managedBundleSourceContract = 1
      expect(await browse()).toMatchObject({ connected: true, total: 1, installReady: true })
    } finally { await ctx.fiber.dispose() }
  })

  it('returns a market failure code to the settings page', async () => {
    const root = await home()
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = root
    const ctx = new Context()
    const registrations = new Map<string, (request: { url: string }) => Promise<Response>>()
    ctx.provide('connection', {
      fetch: {
        register(config: { path: string; fetch: (request: { url: string }) => Promise<Response> }) {
          registrations.set(config.path, config.fetch)
          return () => undefined
        }
      }
    })
    const accountController = {
      state: () => account,
      refreshState: async () => {},
      marketRequest: async () => { throw Object.assign(new Error('The seat was revoked.'), { code: 'seat_revoked' }) }
    }
    try {
      applyEnterpriseMarket(ctx, accountController)
      const fetchCatalog = registrations.get('/api/enterprise.market.catalog')
      if (!fetchCatalog) throw new Error('Catalog route was not registered.')
      const response = await fetchCatalog({ url: 'http://127.0.0.1/api/enterprise.market.catalog?page=1' })
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'The seat was revoked.', errorCode: 'seat_revoked' })
    } finally {
      await ctx.fiber.dispose()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    }
  })

  it('reports a protocol mismatch and does not persist a signing key', async () => {
    const { market, request, root } = await fixture()
    await market.synchronize()
    request.mockImplementationOnce(async () => ({ status_code: 200, data: { enabled: true, contract_version: 1, tenant_id: '2', public_key: 'retired' } }))
    await market.synchronize()
    expect(market.state()).toMatchObject({ online: false, failureCode: 'protocol_mismatch' })
    const saved = JSON.parse(await readFile(join(root, 'enterprise-market', `${sha256(`${account.base}|2|20`)}.json`), 'utf8'))
    expect(saved.public_key).toBeUndefined()
    expect(saved.lease).toBeUndefined()
    expect(saved.device_id).toEqual(expect.any(String))
  })

  it('cancels an in-flight install before serialized logout clears the account', async () => {
    const { market, request, active } = await fixture()
    const original = request.getMockImplementation()!
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let downloading = false
    request.mockImplementation(async (path, body) => {
      if (path.endsWith('/artifact')) { downloading = true; await gate }
      return original(path, body)
    })
    const installing = market.act({ action: 'install', plugin_id: pluginId })
    const rejected = expect(installing).rejects.toThrow(/account changed/)
    await vi.waitFor(() => expect(downloading).toBe(true))
    const queued = market.act({ action: 'enable', plugin_id: pluginId })
    const queuedRejected = expect(queued).rejects.toThrow(/account changed/)
    const stopped = market.stop()
    release()
    await Promise.all([rejected, queuedRejected, stopped])
    expect(active.size).toBe(0)
    expect(market.state().installed).toEqual([])
  })

  it('rejects malformed catalog pagination and releases the queue for the next request', async () => {
    const { market, request } = await fixture()
    const original = request.getMockImplementation()!
    request.mockImplementation(async (path, body) => path.includes('/catalog')
      ? { status_code: 200, data: { data: [] } } : original(path, body))
    await expect(market.act({ action: 'install', plugin_id: pluginId })).rejects.toThrow(/pagination/)
    request.mockImplementation(original)
    const catalog = await market.catalog()
    expect(catalog).toMatchObject({ desktopVersion: '0.9.2', installReady: true })
    expect(catalog.data[0]).toMatchObject({ versions: [{ compatible: true }] })
  })
})

 it('loads its declared closure from a physical isolated Profile and exercises the real Loader lifecycle', async () => {
   // Keep the 22k-file closure on the checkout volume. %TEMP% on Windows CI is
   // another drive, and a cross-volume copy does not finish inside the default timeout.
   const parent = join(process.cwd(), '.build', 'enterprise-market-tests')
   await mkdir(parent, { recursive: true })
   const root = await mkdtemp(join(parent, 'closure-'))
   paths.push(root)
   await mkdir(join(root, 'profiles/node_modules'), { recursive: true })
   const isolated = await isolatePackage(join(process.cwd(), 'packages/dsh-desktop-enterprise'), join(root, 'installation'))
   const good = bundle(), bad = bundle('1.1.0', 'export function apply() { throw new Error("smoke bad update") }')
   const fixtureFile = join(root, 'fixtures.json')
   const shape = (value: ReturnType<typeof bundle>, id: string) => ({ ...value.expected, id, bytes: value.bytes.toString('base64'), manifest: value.manifest })
   await writeFile(fixtureFile, JSON.stringify({ pluginId, good: shape(good, versionId), bad: shape(bad, 'c'.repeat(32)) }))
   const { stdout } = await promisify(execFile)(process.execPath, ['--expose-internals', join(process.cwd(), 'test/enterprise-profile-smoke.mjs'), isolated.entry, root, fixtureFile], {
     cwd: root, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' }, timeout: 90000
   })
   expect(JSON.parse(stdout)).toMatchObject({ isolatedImport: 'PASS', managerLifecycle: 'PASS', install: 'PASS', disableEnable: 'PASS', failedUpdateRollback: 'PASS', stop: 'PASS' })
 }, 180_000)

 it('blocks installs below the actual Desktop minimum and exposes the same verdict to the list', async () => {
   const { market, setDesktopVersion } = await fixture()
   setDesktopVersion('0.9.0')
   expect((await market.catalog()).data[0]).toMatchObject({ versions: [{ compatible: false }] })
   await expect(market.act({ action: 'install', plugin_id: pluginId })).rejects.toThrow(/incompatible/)
   setDesktopVersion('0.9.2-test.1')
   expect((await market.catalog()).data[0]).toMatchObject({ versions: [{ compatible: true }] })
   await expect(market.act({ action: 'install', plugin_id: pluginId })).resolves.toMatchObject({ installed: [{ status: 'enabled' }] })
   await Promise.all([market.stop(), market.stop()])
 })

 it('rejects Windows device names, drive paths, alternate streams and trailing-dot aliases', () => {
   for (const name of ['C:/escape', 'node_modules/demo/CON.txt', 'node_modules/demo/COM1', 'node_modules/demo/file:stream', 'node_modules/demo/alias.', 'node_modules/demo/alias ']) {
     expect(() => readBundleZip(zipEntries({ [name]: Buffer.from('unsafe') })), name).toThrow(/Unsafe/)
   }
 })
