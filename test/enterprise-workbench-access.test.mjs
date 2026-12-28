// F022: installed enterprise workbenches follow the administrator's grants.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkbenchMarketController } from '../packages/dsh-desktop-enterprise/workbench-market.js'
import { applyEnterpriseWorkbenchAccess, adoptEnterpriseInstalls, checkEnterpriseWorkbenchAccess, createEnterpriseInstallStore } from '../packages/dsh-desktop-enterprise/workbench-access.js'

const A = 'a'.repeat(32)
const B = 'b'.repeat(32)
const roots = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })
async function store() {
  const root = await mkdtemp(join(tmpdir(), 'enterprise-access-'))
  roots.push(root)
  return { root, installs: createEnterpriseInstallStore(root) }
}
// The host-side Plugin Manager service answers plain values; by default every
// recorded package is still installed.
function manager(installed = ['kept', 'revoked']) {
  return {
    listBundles: vi.fn(async () => installed.map(name => ({ name, installed: true }))),
    setBundleEnabled: vi.fn(async () => ({ application: 'applied' }))
  }
}

describe('installed workbench access request', () => {
  const account = (marketRequest) => ({ state: () => ({ connected: true, connectionKey: 'account-a' }), marketRequest })

  it('posts the installed ids and returns one boolean per id', async () => {
    const marketRequest = vi.fn(async () => ({ status_code: 200, data: { [A]: true, [B]: false } }))
    const result = await createWorkbenchMarketController(account(marketRequest)).checkAccess([A, B])
    expect(result).toEqual({ [A]: true, [B]: false })
    expect(marketRequest).toHaveBeenCalledWith('/api/v1/dsh/market/workbenches/access', { workbench_ids: [A, B] })
  })

  it('rejects malformed ids and oversized requests before asking the server', async () => {
    const marketRequest = vi.fn()
    const controller = createWorkbenchMarketController(account(marketRequest))
    await expect(controller.checkAccess(['../etc'])).rejects.toThrow(/identifier/)
    await expect(controller.checkAccess(Array.from({ length: 501 }, (_, index) => index.toString(16).padStart(32, '0')))).rejects.toThrow(/at most/)
    expect(marketRequest).not.toHaveBeenCalled()
  })

  it('treats any answer without a boolean for every id as a failure', async () => {
    for (const data of [{ [A]: true }, { [A]: 'yes', [B]: false }, null]) {
      const controller = createWorkbenchMarketController(account(async () => ({ status_code: 200, data })))
      await expect(controller.checkAccess([A, B])).rejects.toThrow(/access/)
    }
    const failing = createWorkbenchMarketController(account(async () => { throw new Error('Enterprise market request failed (404).') }))
    await expect(failing.checkAccess([A])).rejects.toThrow()
  })
})

describe('enterprise install records', () => {
  it('persists each installed enterprise workbench by its catalog id', async () => {
    const { root, installs } = await store()
    await installs.record({ id: A, pluginName: 'mind-workbench', version: '1.0.0' })
    expect(await installs.read()).toMatchObject({ [A]: { id: A, pluginName: 'mind-workbench', version: '1.0.0' } })
    expect(JSON.parse(await readFile(join(root, 'enterprise-installs.json'), 'utf8'))[A].pluginName).toBe('mind-workbench')
  })

  it('creates the workbench data directory on a fresh profile', async () => {
    const { root } = await store()
    const fresh = createEnterpriseInstallStore(join(root, 'not-created-yet', 'desktop-workbenches'))
    await fresh.record({ id: A, pluginName: 'mind-workbench', version: '1.0.0' })
    expect(Object.keys(await fresh.read())).toEqual([A])
  })

  it('preserves a damaged record file and refuses destructive overwrite', async () => {
    const { root, installs } = await store()
    await writeFile(join(root, 'enterprise-installs.json'), '{ not json')
    await expect(installs.read()).rejects.toThrow()
    await expect(installs.record({ id: A, pluginName: 'new', version: '1.0.0' })).rejects.toThrow()
    expect(await readFile(join(root, 'enterprise-installs.json'), 'utf8')).toBe('{ not json')
    await writeFile(join(root, 'enterprise-installs.json'), JSON.stringify({ [A]: { id: B, pluginName: 'x' }, bad: 1 }))
    expect(await installs.read()).toEqual({})
  })
})

describe('installed workbench access check', () => {
  it('disables a revoked workbench without uninstalling it and remembers why', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'kept', version: '1.0.0' })
    await installs.record({ id: B, pluginName: 'revoked', version: '1.0.0' })
    const plugins = manager()
    const result = await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [A]: true, [B]: false }), manager: plugins })
    expect(result).toEqual({ status: 'checked', revoked: ['revoked'], restored: [] })
    expect(plugins.setBundleEnabled).toHaveBeenCalledTimes(1)
    expect(plugins.setBundleEnabled).toHaveBeenCalledWith('revoked', false)
    expect((await installs.read())[B]).toMatchObject({ pluginName: 'revoked', revoked: true })
  })

  it('clears the reason when access returns but leaves the workbench off for the employee to enable', async () => {
    const { installs } = await store()
    await installs.record({ id: B, pluginName: 'revoked', version: '1.0.0' })
    const plugins = manager()
    await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [B]: false }), manager: plugins })
    const result = await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [B]: true }), manager: plugins })
    expect(result).toEqual({ status: 'checked', revoked: [], restored: [] })
    expect(plugins.setBundleEnabled).toHaveBeenCalledTimes(1)
    expect((await installs.read())[B]).not.toHaveProperty('revoked')
  })

  it('names the workbenches whose access is back but which are still switched off (F009)', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'kept', version: '1.0.0' })
    await installs.record({ id: B, pluginName: 'revoked', version: '1.0.0' })
    const plugins = manager()
    plugins.listBundles = vi.fn(async () => [{ name: 'kept', installed: true, enabled: true }, { name: 'revoked', installed: true, enabled: false }])
    await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [A]: true, [B]: false }), manager: plugins })
    const result = await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [A]: true, [B]: true }), manager: plugins })
    expect(result).toEqual({ status: 'checked', revoked: [], restored: ['revoked'] })   // only the one that is off
    expect(plugins.setBundleEnabled).not.toHaveBeenCalledWith('revoked', true)          // the employee decides
  })

  it('keeps every workbench as it was when access cannot be confirmed', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'kept', version: '1.0.0' })
    await installs.record({ id: B, pluginName: 'revoked', version: '1.0.0' })
    await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [A]: true, [B]: false }), manager: manager() })
    const plugins = manager()
    const result = await checkEnterpriseWorkbenchAccess({ installs, access: async () => { throw new Error('offline') }, manager: plugins })
    expect(result).toEqual({ status: 'unknown', revoked: ['revoked'] })
    expect(plugins.setBundleEnabled).not.toHaveBeenCalled()
    expect((await installs.read())[A]).not.toHaveProperty('revoked')
  })

  it('forgets workbenches uninstalled elsewhere instead of failing every check', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'kept', version: '1.0.0' })
    await installs.record({ id: B, pluginName: 'gone', version: '1.0.0' })
    const plugins = manager(['kept'])
    const access = vi.fn(async () => ({ [A]: false }))
    expect(await checkEnterpriseWorkbenchAccess({ installs, access, manager: plugins })).toEqual({ status: 'checked', revoked: ['kept'], restored: [] })
    expect(access).toHaveBeenCalledWith([A])
    expect(plugins.setBundleEnabled).toHaveBeenCalledExactlyOnceWith('kept', false)
    expect(Object.keys(await installs.read())).toEqual([A])
  })

  it('lets a republished workbench\'s allowed record retire its denied twin instead of disabling the bundle', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'kept', version: '1.0.0' })
    await installs.setRevoked(A, true)
    await installs.record({ id: B, pluginName: 'kept', version: '1.0.1' })
    const plugins = { listBundles: vi.fn(async () => [{ name: 'kept', installed: true, enabled: false }]), setBundleEnabled: vi.fn(async () => ({ application: 'applied' })) }
    const result = await checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [A]: false, [B]: true }), manager: plugins })
    expect(result).toEqual({ status: 'checked', revoked: [], restored: ['kept'] })
    expect(plugins.setBundleEnabled).not.toHaveBeenCalled()
    expect(Object.keys(await installs.read())).toEqual([B])
  })

  it('does not ask the server when nothing came from the enterprise', async () => {
    const { installs } = await store()
    const access = vi.fn()
    expect(await checkEnterpriseWorkbenchAccess({ installs, access, manager: manager() })).toEqual({ status: 'checked', revoked: [], restored: [] })
    expect(access).not.toHaveBeenCalled()
  })

  it('reports a failed disable instead of marking the workbench revoked', async () => {
    const { installs } = await store()
    await installs.record({ id: B, pluginName: 'revoked', version: '1.0.0' })
    const plugins = { ...manager(), setBundleEnabled: vi.fn(async () => ({ application: 'failed', error: { diagnostic: 'busy' } })) }
    await expect(checkEnterpriseWorkbenchAccess({ installs, access: async () => ({ [B]: false }), manager: plugins })).rejects.toThrow(/busy/)
    expect((await installs.read())[B]).not.toHaveProperty('revoked')
  })
})

describe('adopting workbenches installed before the access records existed', () => {
  const installed = (...names) => ({ listBundles: vi.fn(async () => names.map(name => ({ name, installed: true }))) })

  it('records listed enterprise workbenches that are installed but unknown', async () => {
    const { installs } = await store()
    const result = await adoptEnterpriseInstalls({
      installs,
      manager: installed('mind-workbench'),
      items: [{ id: A, pluginName: 'mind-workbench', version: '1.0.0' }, { id: B, pluginName: 'not-installed', version: '1.0.0' }]
    })
    expect(result).toEqual({ adopted: ['mind-workbench'] })
    expect(Object.keys(await installs.read())).toEqual([A])
  })

  it('never rebinds a known install or a package that came from somewhere else', async () => {
    const { installs } = await store()
    await installs.record({ id: A, pluginName: 'mind-workbench', version: '1.0.0' })
    const manager = installed('mind-workbench', 'market-copy')
    const result = await adoptEnterpriseInstalls({
      installs,
      manager,
      items: [{ id: A, pluginName: 'mind-workbench', version: '2.0.0' }, { id: B, pluginName: 'market-copy', version: '1.0.0' }],
      excluded: new Set(['market-copy'])
    })
    expect(result).toEqual({ adopted: [] })
    expect((await installs.read())[A].version).toBe('1.0.0')
    expect(await installs.read()).not.toHaveProperty(B)
  })

  it('ignores malformed items without asking the Plugin Manager', async () => {
    const { installs } = await store()
    const manager = installed('x')
    expect(await adoptEnterpriseInstalls({ installs, manager, items: [{ id: 'bad', pluginName: 'x', version: '1' }, null] })).toEqual({ adopted: [] })
    expect(manager.listBundles).not.toHaveBeenCalled()
  })
})


describe('enterprise access service lifecycle', () => {
  it('adopts catalog installs, retains external sources, disables revoked bundles and releases subscriptions', async () => {
    const { root } = await store()
    const plugins = manager(['enterprise', 'local', 'market'])
    plugins.listBundles.mockResolvedValue([
      { name: 'enterprise', installed: true, enabled: true, source: 'enterprise@1.0.0' },
      { name: 'local', installed: true, enabled: true, source: 'link:/project' },
      { name: 'market', installed: true, enabled: true, source: 'market@1.0.0' }
    ])
    await writeFile(join(root, 'market-installs.json'), JSON.stringify({ market: { pluginName: 'market' } }))
    let dispose
    const off = vi.fn()
    const routes = new Map()
    const market = {
      catalog: async () => ({ data: [
        { id: A, packageName: 'enterprise', currentVersion: { version: '1.0.0' } },
        { id: B, packageName: 'local', currentVersion: { version: '1.0.0' } },
        { id: 'c'.repeat(32), packageName: 'market', currentVersion: { version: '1.0.0' } }
      ] }), checkAccess: vi.fn(async () => ({ [A]: false }))
    }
    const service = applyEnterpriseWorkbenchAccess({
      inject: (_, activate) => { dispose = activate({ pluginManager: plugins, on: () => off }) },
      connection: { fetch: { register: route => routes.set(route.path, route) } }
    }, { root, market, account: { state: () => ({ connected: true, connectionKey: 'a' }) } })
    try {
      expect(await service.refresh()).toEqual({ status: 'checked', revoked: ['enterprise'], restored: [] })
      expect(market.checkAccess).toHaveBeenCalledExactlyOnceWith([A])
      expect(plugins.setBundleEnabled).toHaveBeenCalledWith('enterprise', false)
      // Someone re-enabled the package through another existing Manager entry point.
      await service.refresh()
      expect(plugins.setBundleEnabled).toHaveBeenCalledTimes(2)
      expect(Object.keys(await createEnterpriseInstallStore(root).read())).toEqual([A])
    } finally { dispose() }
    expect(off).toHaveBeenCalledOnce()
    expect(await service.refresh()).toEqual({ status: 'unknown', revoked: [] })
  })

  it('rejects a stale account response before changing activation', async () => {
    const { root } = await store()
    let key = 'a', dispose
    const plugins = manager(['enterprise'])
    const service = applyEnterpriseWorkbenchAccess({
      inject: (_, activate) => { dispose = activate({ pluginManager: plugins }) },
      connection: { fetch: { register() {} } }
    }, { root, market: { catalog: async () => { key = 'b'; return { data: [] } } }, account: { state: () => ({ connected: true, connectionKey: key }) } })
    try { await expect(service.refresh()).rejects.toThrow('account changed') }
    finally { dispose() }
    expect(plugins.setBundleEnabled).not.toHaveBeenCalled()
  })
})

it('matches cloud receipts to the active account and installed archive without adopting local lookalikes', async () => {
  const { root, installs } = await store()
  const record = { id: A, pluginName: 'notes', version: '1.0.0' }
  await installs.record(record)
  const bundle = { name: 'notes', installed: true, enabled: false, version: '1.0.0', source: 'file:C:\\Temp\\dsh-enterprise-workbench-verify\\1234-abcd.tgz' }
  const plugins = manager()
  plugins.listBundles.mockResolvedValue([bundle])
  const item = { id: A, source: 'cloud', packageName: 'notes', currentVersion: { version: '2.0.0' } }
  const market = {
    catalog: async () => ({ accountKey: 'account-a', data: [item] }),
    checkAccess: async () => ({ [A]: true })
  }
  let dispose, check
  applyEnterpriseWorkbenchAccess({
    inject: (_, activate) => { dispose = activate({ pluginManager: plugins }) },
    connection: { fetch: { register: route => { if (route.path.endsWith('/enterprise-access-check')) check = async () => (await route.fetch()).json() } } }
  }, { root, market, account: { state: () => ({ connected: true, connectionKey: 'account-a' }) } })
  try {
    expect(await check()).toMatchObject({ accountKey: 'account-a', cloudInstalls: [record] })
    bundle.source = 'link:/project/notes'
    expect((await check()).cloudInstalls).toBeUndefined()
    bundle.source = 'file:/tmp/dsh-wb-123/package.tgz'
    bundle.version = '2.0.0'
    expect((await check()).cloudInstalls).toBeUndefined()
    bundle.version = '1.0.0'
    item.source = 'enterprise'
    expect((await check()).cloudInstalls).toBeUndefined()
    item.source = 'cloud'
    await installs.forget([A])
    expect((await check()).cloudInstalls).toBeUndefined()
  } finally { dispose() }
})
