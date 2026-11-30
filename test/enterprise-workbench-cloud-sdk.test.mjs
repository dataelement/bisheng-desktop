import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyWorkbenchCloud, bundleForEntry, callerEntry, configureDevPackageStore, devPackagesSettled, forgetDevPackage, isDevPackage, registerDevPackage, resetDevPackageStore } from '../packages/dsh-desktop-enterprise/workbench-cloud.js'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createWorkbenchCloudTransport, EnterpriseAuthError } from '../packages/dsh-desktop-enterprise/enterprise-auth.js'

const cleanup = []
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); vi.unstubAllGlobals() })

const BOARD = '@acme/board'
const ID = 'a'.repeat(32)
const KEY = 'c'.repeat(16)

async function fixture({ installs, bundles, state, trials } = {}) {
  const ctx = new Context()
  cleanup.push(() => ctx.fiber.dispose())
  ctx.provide('pluginManager', { listBundles: vi.fn(async () => bundles ?? [{ name: BOARD, installed: true }, { name: '@acme/board-extras', installed: true }, { name: 'local-thing', installed: true }]) })
  const transport = { request: vi.fn(async (identity, path, init = {}) => Response.json({ identity, path, method: init.method ?? 'GET', headers: Object.fromEntries(new Headers(init.headers)) })) }
  const account = { state: () => state ?? { connected: true, connectionKey: KEY, user: { id: 7 }, tenant: { id: 2 } } }
  // The enterprise plugin applies inside its own fiber, like the real Loader entry does.
  await ctx.plugin(scope => applyWorkbenchCloud(scope, { transport, account, installs: async () => installs ?? { [ID]: { id: ID, pluginName: BOARD, version: '1.0.0' } }, trials }))
  await ctx.parallel('internal/runtime')
  const caller = name => ctx.extend({ fiber: { uid: 1, entry: { options: { id: 'entry', name } } } })
  return { ctx, transport, caller }
}

describe('workbenchCloud SDK', () => {
  it('maps a Loader entry module to the installed bundle that owns it', () => {
    const names = [BOARD, '@acme/board-extras', 'plain']
    expect(bundleForEntry(BOARD, names)).toBe(BOARD)
    expect(bundleForEntry(`${BOARD}/server`, names)).toBe(BOARD)
    expect(bundleForEntry('@acme/board-extras/entry', names)).toBe('@acme/board-extras')
    expect(bundleForEntry('@acme/boardroom', names)).toBeUndefined()
    expect(bundleForEntry('plain/sub/deep', names)).toBe('plain')
    const ctx = new Context()
    cleanup.push(() => ctx.fiber.dispose())
    expect(callerEntry(ctx)).toBeUndefined()
    const entry = ctx.extend({ fiber: { uid: 3, entry: { options: { name: 'x/y' } } } })
    expect(callerEntry(entry.extend({}))).toMatchObject({ name: 'x/y' })
  })

  it('lets an installed enterprise workbench call its own service with the current account', async () => {
    const { transport, caller } = await fixture()
    const response = await caller(`${BOARD}/server`).workbenchCloud.request('/api/visits', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })
    expect(await response.json()).toMatchObject({ identity: { packageName: BOARD, connectionKey: KEY }, path: '/api/visits', method: 'POST' })
    expect(transport.request).toHaveBeenCalledTimes(1)
    expect(caller(BOARD).workbenchCloud.getState()).toEqual({ connected: true, userId: '7', enterpriseId: '2' })
  })

  it('denies contexts outside an enterprise-installed workbench and stopped instances', async () => {
    const { ctx, caller } = await fixture()
    await expect(ctx.workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied', status: 403 })
    await expect(caller('local-thing/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    await expect(caller('@acme/unknown/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    const stopped = ctx.extend({ fiber: { uid: null, entry: { options: { name: BOARD } } } })
    await expect(stopped.workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
  })

  it('lets a package installed by a confirmed local trial call through without an enterprise record', async () => {
    const { transport, caller } = await fixture({ installs: {} })
    await expect(caller('local-thing/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    registerDevPackage('local-thing')
    try {
      const response = await caller('local-thing/server').workbenchCloud.request('/api/visits')
      expect(await response.json()).toMatchObject({ identity: { packageName: 'local-thing' } })
      expect(transport.request).toHaveBeenCalledTimes(1)
    } finally { forgetDevPackage('local-thing') }
    await expect(caller('local-thing/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
  })

  it('re-admits a trial package after a Harness restart by asking the Desktop which trials still run', async () => {
    const trials = vi.fn(async () => [{ packageName: 'local-thing', slug: 'local-thing' }])
    const { transport, caller } = await fixture({ installs: {}, trials })
    try {
      const response = await caller('local-thing/server').workbenchCloud.request('/api/visits')
      expect(await response.json()).toMatchObject({ identity: { packageName: 'local-thing' } })
      await caller('local-thing/server').workbenchCloud.request('/api/visits')
      expect(trials).toHaveBeenCalledTimes(1)                                   // remembered after the first answer
      expect(transport.request).toHaveBeenCalledTimes(2)
      await expect(caller('other-thing/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
      trials.mockRejectedValueOnce(new Error('offline'))
      await expect(caller('other-thing/server').workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    } finally { forgetDevPackage('local-thing') }
  })

  it('denies a workbench whose enterprise grant was revoked and reports a signed-out account', async () => {
    const revoked = await fixture({ installs: { [ID]: { id: ID, pluginName: BOARD, revoked: true } } })
    await expect(revoked.caller(BOARD).workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'authorization_denied' })
    const offline = await fixture({ state: { connected: false } })
    expect(offline.caller(BOARD).workbenchCloud.getState()).toEqual({ connected: false })
    await expect(offline.caller(BOARD).workbenchCloud.request('/api/visits')).rejects.toMatchObject({ errorCode: 'not_connected', status: 401 })
    expect(offline.transport.request).not.toHaveBeenCalled()
  })

  it('posts the channel envelope to the broker route and surfaces broker error codes', async () => {
    const calls = []
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body), authorization: init.headers.authorization })
      if (calls.length === 1) return Response.json({ ok: true })
      return new Response(JSON.stringify({ errorCode: 'workbench_unbound', error: 'no service' }), { status: 404, headers: { 'x-dsh-enterprise-error': 'workbench_unbound' } })
    }))
    const transport = createWorkbenchCloudTransport('http://127.0.0.1:1', 'owner-capability')
    const ok = await transport.request({ packageName: BOARD, connectionKey: KEY }, '/api/visits?x=1', { method: 'PUT', headers: { accept: 'text/event-stream' }, body: new Uint8Array([1, 2, 3]) })
    expect(await ok.json()).toEqual({ ok: true })
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:1/v1/workbench-cloud', authorization: 'Bearer owner-capability',
      body: { packageName: BOARD, connectionKey: KEY, path: '/api/visits?x=1', method: 'PUT', headers: { accept: 'text/event-stream' }, body: 'AQID', bodyEncoding: 'base64' }
    })
    const failure = await transport.request({ packageName: BOARD, connectionKey: KEY }, '/api/visits').catch(error => error)
    expect(failure).toBeInstanceOf(EnterpriseAuthError)
    expect(failure).toMatchObject({ errorCode: 'workbench_unbound', status: 404 })
  })
})

describe('development package memory', () => {
  it('remembers trial packages in a file and reloads them after a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dev-packages-'))
    cleanup.push(() => rm(root, { recursive: true, force: true }))
    const file = join(root, 'nested', 'dev-packages.json')
    resetDevPackageStore()
    try {
      expect(await configureDevPackageStore(file)).toEqual([])                       // no file yet
      registerDevPackage('local-thing'); registerDevPackage('local-thing'); registerDevPackage('@acme/other')
      await devPackagesSettled()
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(['local-thing', '@acme/other'])
      resetDevPackageStore()
      expect(isDevPackage('local-thing')).toBe(false)
      expect((await configureDevPackageStore(file)).sort()).toEqual(['@acme/other', 'local-thing'])  // the restart
      expect(isDevPackage('local-thing')).toBe(true)
      forgetDevPackage('local-thing'); forgetDevPackage('@acme/other')
      await devPackagesSettled()
      await expect(readFile(file, 'utf8')).rejects.toThrow()                            // empty set → no file
    } finally { resetDevPackageStore() }
  })
})
