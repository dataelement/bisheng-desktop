import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { afterEach, expect, it, vi } from 'vitest'
import { createCollection, copy } from '../packages/dsh-desktop-enterprise/workbench-collection-client.js'
let root, dom
const key = 'a'.repeat(16), id = '1'.repeat(32)
const item = { id, displayName: 'Finance', packageName: 'finance', description: 'Reports', currentVersion: { version: '1.0.0' } }
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
afterEach(async () => { if (root) await act(async () => root.unmount()); dom?.window.close(); vi.unstubAllGlobals() })
async function mount({ accessStatus = 'checked', bundles = {}, bridge, search, installedOnly = false, defaultContent, revoked = [], restored = [], reloadPage, nativeStatus = 'ready', kind = 'enterprise', market = [], marketFavorites = [], favoritesOnly = false, data = [item], saved = [], installResult = { application: 'restart-required', result: { application: 'restart-required', bundle: 'finance' } } } = {}) {
  dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'http://localhost' })
  vi.stubGlobal('window', dom.window); vi.stubGlobal('document', dom.window.document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  if (bridge) dom.window.dshEnterpriseChat = bridge
  let revision = 0
  const calls = []
  const fetcher = vi.fn(async (path, options) => {
    calls.push([path, options?.body])
    if (path.endsWith('/enterprise-access-check')) return Response.json({ status: accessStatus, revoked, restored })
    if (path.endsWith('/enterprise-enable')) return Response.json({ pluginName: JSON.parse(options.body).pluginName, application: 'applied', restartRequired: false })
    if (path.endsWith('/catalog')) return Response.json({ data, accountKey: key })
    if (path.endsWith('/favorites')) return Response.json({ items: saved, accountKey: key, revision })
    if (path.endsWith('/write')) { const body = JSON.parse(options.body); saved = body.items; revision++; return Response.json({ items: saved, accountKey: key, revision }) }
    if (path.endsWith('/enterprise-install')) return Response.json(installResult)
    throw new Error(path)
  })
  vi.stubGlobal('fetch', fetcher)
  const native = { native: { bundles, status: nativeStatus }, catalog: market, state: { favorites: marketFavorites } }
  const service = { subscribe: () => () => {}, getSnapshot: () => native, applicationOutcomes: new Map(), recordApplication: vi.fn((name, result, catalogId, stage) => service.applicationOutcomes.set(name, { ...result, catalogId, stage: stage || result?.stage })), refreshNative: vi.fn(async () => {}), toggleFavorite: vi.fn(async () => {}), open: vi.fn(async () => {}), ...(reloadPage ? { reloadPage } : {}), catalog: new Map() }
  // The collection's own context injects ``layout`` (navigation guard for 「打开」).
  const layout = { navigation: {} }
  const Component = createCollection(React, { locale: { bind: () => label => copy.zh[label] }, layout }, service)
  root = createRoot(document.getElementById('root'))
  await act(async () => { root.render(React.createElement(Component, { favoritesOnly, kind, search, installedOnly, defaultContent })); await tick() })
  // Leaves the page and comes back: a fresh collection on the same host service.
  const remount = async () => act(async () => {
    root.unmount(); root = createRoot(document.getElementById('root'))
    root.render(React.createElement(Component, { favoritesOnly, kind, search, installedOnly, defaultContent })); await tick()
  })
  // Shows another tab of the same collection (企业 / 已安装 reuse it).
  const show = async props => act(async () => { root.render(React.createElement(Component, { favoritesOnly, kind, search, installedOnly, defaultContent, ...props })); await tick() })
  return { calls, service, fetcher, layout, remount, show, search: async value => act(async () => { root.render(React.createElement(Component, { favoritesOnly, kind, search: value })); await tick() }) }
}
it('removes a revoked favorite using the persisted revision and account, without requiring catalog membership', async () => {
  const { calls } = await mount({ favoritesOnly: true, data: [], saved: [{ kind: 'enterprise', id, title: 'Retired', at: 1 }] })
  expect(document.body.textContent).toContain('已下架或你没有使用权限')
  await act(async () => { document.querySelector('[aria-label="取消收藏"]').click(); await tick() })
  const write = calls.find(([path]) => path.endsWith('/write'))
  expect(JSON.parse(write[1])).toEqual({ accountKey: key, revision: 0, items: [] })
  expect(document.body.textContent).toContain('还没有收藏工作台')
})
it('reports restart-required distinctly and forwards the outcome to the host', async () => {
  const { service } = await mount()
  await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === '安装').click(); await tick() })
  expect(document.body.textContent).toContain('重启 Harness 后生效')
  expect(service.recordApplication).toHaveBeenCalledWith('finance', expect.objectContaining({ application: 'restart-required' }), undefined, 'install')
})
it('clears the previous account immediately when logout refresh fails', async () => {
  const { fetcher } = await mount()
  expect(document.body.textContent).toContain('Finance')
  fetcher.mockImplementation(async () => Response.json({ error: 'signed out' }, { status: 401 }))
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.body.textContent).not.toContain('Finance')
  expect(document.body.textContent).toContain('请先登录企业账号')
})

// Signing in again keeps this page mounted: the login gate only detaches its overlay. The account
// event is the whole refresh, so these pages must leave the signed-out state on it.
it('restores the signed-in workbenches when the same account signs in again', async () => {
  const { fetcher } = await mount()
  const signedIn = fetcher.getMockImplementation()
  fetcher.mockImplementation(async () => Response.json({ error: 'signed out' }, { status: 401 }))
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.body.textContent).toContain('请先登录企业账号')
  fetcher.mockImplementation(signedIn)
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.body.textContent).toContain('Finance')
  expect(document.body.textContent).not.toContain('请先登录企业账号')
})

it('swaps in the next account’s workbenches when the employee signs in as someone else', async () => {
  const { fetcher } = await mount()
  expect(document.body.textContent).toContain('Finance')
  const other = 'b'.repeat(16)
  fetcher.mockImplementation(async path => {
    if (path.endsWith('/enterprise-access-check')) return Response.json({ status: 'checked', revoked: [], restored: [] })
    if (path.endsWith('/catalog')) return Response.json({ data: [{ ...item, id: '2'.repeat(32), displayName: 'HR board', packageName: 'hr' }], accountKey: other })
    if (path.endsWith('/favorites')) return Response.json({ items: [], accountKey: other, revision: 0 })
    throw new Error(path)
  })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.body.textContent).toContain('HR board')
  expect(document.body.textContent).not.toContain('Finance')
})

// The reported defect: the installed tab kept the host cards next to the signed-out prompt.
it('drops the sign-in prompt from the installed tab once the account is back', async () => {
  const defaultContent = React.createElement('div', { 'data-native-installed': true }, 'Native card')
  const { fetcher } = await mount({ installedOnly: true, search: '', defaultContent })
  const signedIn = fetcher.getMockImplementation()
  fetcher.mockImplementation(async () => Response.json({ error: 'signed out' }, { status: 401 }))
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.querySelector('[data-native-installed]')).not.toBeNull()
  expect(document.body.textContent).toContain('请先登录企业账号')
  fetcher.mockImplementation(signedIn)
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.querySelector('[data-native-installed]')).not.toBeNull()
  expect(document.body.textContent).not.toContain('请先登录企业账号')
})

it('combines enterprise and market favorites and filters without changing another source', async () => {
  const { service } = await mount({ kind: 'all', favoritesOnly: true, market: [{ id: 'team/market', title: 'Market board' }], marketFavorites: ['team/market'], saved: [{ kind: 'enterprise', id, title: 'Finance', at: 1 }] })
  expect(document.querySelectorAll('article')).toHaveLength(2)
  const filter = document.querySelector('[aria-label="全部来源"]')
  await act(async () => { filter.value = 'market'; filter.dispatchEvent(new window.Event('change', { bubbles: true })); await tick() })
  expect(document.querySelectorAll('article')).toHaveLength(1)
  expect(document.querySelector('article').textContent).toContain('Market board')
  await act(async () => { document.querySelector('[aria-label="取消收藏"]').click(); await tick() })
  expect(service.toggleFavorite).toHaveBeenCalledWith('team/market')
})


// V1.6.0 (Callum 12-16): access changes are no longer announced at the top of the page.
it('shows no notice when the access check switched workbenches off or found them usable again', async () => {
  const { service } = await mount({ revoked: ['finance'], restored: ['hr'] })
  expect(service.refreshNative).toHaveBeenCalled()
  expect(document.body.textContent).not.toContain('收回授权')
  expect(document.body.textContent).not.toContain('授权已恢复')
})

it('opens an installed workbench whoever installed it, with no extra step', async () => {
  const { service } = await mount({ bundles: { finance: { installed: true, enabled: true, removable: true, version: '1.0.0' } }, market: [{ id: 'local:finance', sourcePackage: 'finance' }] })
  const labels = [...document.querySelectorAll('article button')].map(button => button.textContent)
  expect(labels).toEqual(expect.arrayContaining(['打开', '卸载']))
  await act(async () => { [...document.querySelectorAll('article button')].find(button => button.textContent === '打开').click(); await tick() })
  expect(service.open).toHaveBeenCalledExactlyOnceWith('local:finance')
})

// Switched off while an account without access was signed in; this account may use it again. Its
// card offers 「打开」, which switches it back on (no reinstall) and opens it at once when the host
// has registered it; otherwise the card offers the usual 「打开」 next (Callum 12-16).
const off = () => ({ finance: { installed: true, enabled: false, removable: true, version: '1.0.0' } })
// What the host reports once it switched the bundle on and registered its workbench.
const registered = (service, bundles) => {
  bundles.finance.enabled = true
  service.catalog.set('local:finance', { id: 'local:finance', sourcePackage: 'finance' })
  const host = service.getSnapshot()
  host.ready = true
  host.state.added = ['local:finance']
  host.catalog = [{ id: 'local:finance', sourcePackage: 'finance', installed: true }]
}
const waitingOpen = () => [...document.querySelectorAll('article button')].find(button => button.textContent === '打开')

it('switches a workbench switched off for another account back on and opens it with one click', async () => {
  const bundles = off()
  const { calls, service } = await mount({ restored: ['finance'], bundles, market: [{ id: 'local:finance', sourcePackage: 'finance' }] })
  expect([...document.querySelectorAll('article button')].map(button => button.textContent)).not.toContain('安装')
  service.refreshNative.mockImplementation(async () => { registered(service, bundles) })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(calls.find(([path]) => path.endsWith('/enterprise-enable'))[1]).toBe(JSON.stringify({ pluginName: 'finance' }))
  expect(service.open).toHaveBeenCalledExactlyOnceWith('local:finance')
})

it('asks for a second click when the switched-on workbench has not registered yet', async () => {
  const bundles = off()
  const market = [{ id: 'local:finance', sourcePackage: 'finance' }]
  const { service } = await mount({ restored: ['finance'], bundles, market })
  service.refreshNative.mockImplementation(async () => { bundles.finance.enabled = true })   // not registered yet
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  // The card now offers the usual 「打开」.
  await act(async () => { waitingOpen().click(); await tick() })
  expect(service.open).toHaveBeenCalledExactlyOnceWith('local:finance')
})

it('does not open a workbench once the account changed while it was being switched on', async () => {
  const bundles = off()
  const { fetcher, service } = await mount({ restored: ['finance'], bundles })
  service.refreshNative.mockImplementation(async () => { registered(service, bundles) })
  const answer = fetcher.getMockImplementation()
  let finish
  fetcher.mockImplementation(async (path, options) => path.endsWith('/enterprise-enable')
    ? new Promise(resolve => { finish = () => resolve(Response.json({ pluginName: 'finance', application: 'applied', restartRequired: false })) })
    : answer(path, options))
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick(); await tick() })
  await act(async () => { finish(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
})

// A previous account's response must not change another operation's progress or notice.
it('keeps the new account busy while an 「打开」 left from the previous account finishes', async () => {
  const bundles = off()
  const { fetcher } = await mount({ restored: ['finance'], bundles })
  const answer = fetcher.getMockImplementation()
  const pending = []
  fetcher.mockImplementation(async (path, options) => path.endsWith('/enterprise-enable')
    ? new Promise(resolve => { pending.push(() => resolve(Response.json({ pluginName: 'finance', application: 'applied', restartRequired: false }))) })
    : answer(path, options))
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick(); await tick() })
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { pending[0](); await tick(); await tick() })
  expect(waitingOpen().disabled).toBe(true)
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
  await act(async () => { pending[1](); await tick(); await tick() })
  // Its own result: the host still reports it off, so the card keeps a clickable 「打开」.
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  expect(waitingOpen().disabled).toBe(false)
})

it('keeps another operation of the new account busy while an 「打开」 left from the previous account finishes', async () => {
  const bundles = off()
  const { fetcher } = await mount({ restored: ['finance'], bundles })
  const answer = fetcher.getMockImplementation()
  const pending = {}
  fetcher.mockImplementation(async (path, options) => path.endsWith('/enterprise-enable') || path.endsWith('/write')
    ? new Promise(resolve => { pending[path.split('/').pop()] = () => resolve(answer(path, options)) })
    : answer(path, options))
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick(); await tick() })
  await act(async () => { document.querySelector('article [aria-label="收藏工作台"]').click(); await tick() })
  await act(async () => { pending['enterprise-enable'](); await tick(); await tick() })
  expect(document.querySelector('article [aria-label="收藏工作台"]').disabled).toBe(true)
  await act(async () => { pending.write(); await tick(); await tick() })
  expect(document.querySelector('article [aria-label="收藏工作台"], article [aria-label="取消收藏"]').disabled).toBe(false)
})

it('unlocks the cards after a favorite write that refreshed the collection fails', async () => {
  const { fetcher } = await mount()
  const answer = fetcher.getMockImplementation()
  fetcher.mockImplementation(async (path, options) => path.endsWith('/write') ? new Response('{}', { status: 409 }) : answer(path, options))
  await act(async () => { document.querySelector('article [aria-label="收藏工作台"]').click(); await tick(); await tick() })
  expect(document.body.textContent).toContain('HTTP 409')
  expect(document.querySelector('article [aria-label="收藏工作台"], article [aria-label="取消收藏"]').disabled).toBe(false)
})

it('ignores a previous account’s rejected favorite write while the new account is opening a workbench', async () => {
  const bundles = off()
  const { fetcher, service, calls } = await mount({ restored: ['finance'], bundles })
  const answer = fetcher.getMockImplementation()
  let rejectWrite, enable
  fetcher.mockImplementation(async (path, options) => {
    if (path.endsWith('/write')) return new Promise(resolve => { rejectWrite = () => resolve(Response.json({ error: 'old account' }, { status: 409 })) })
    if (path.endsWith('/enterprise-enable')) return new Promise(resolve => { enable = () => resolve(answer(path, options)) })
    return answer(path, options)
  })
  await act(async () => { document.querySelector('article [aria-label="收藏工作台"]').click(); await tick() })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  service.refreshNative.mockImplementation(async () => { registered(service, bundles) })
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { rejectWrite(); await tick() })
  expect(calls.filter(([path]) => path.endsWith('/favorites'))).toHaveLength(2)
  expect(document.body.textContent).not.toContain('old account')
  expect(waitingOpen().disabled).toBe(true)
  await act(async () => { enable(); await tick() })
  expect(service.open).toHaveBeenCalledExactlyOnceWith('local:finance')
})

// The 「已安装」 tab reuses this collection: an 「打开」 started on 「来自企业」 neither opens the
// workbench nor reports there once the employee switched tabs.
it('drops an 「打开」 started on another tab of the same collection', async () => {
  const bundles = off()
  const { fetcher, service, show } = await mount({ restored: ['finance'], bundles })
  service.refreshNative.mockImplementation(async () => { registered(service, bundles) })
  const answer = fetcher.getMockImplementation()
  let finish
  fetcher.mockImplementation(async (path, options) => path.endsWith('/enterprise-enable')
    ? new Promise(resolve => { finish = () => resolve(answer(path, options)) })
    : answer(path, options))
  await act(async () => { waitingOpen().click(); await tick() })
  await show({ installedOnly: true })
  await act(async () => { finish(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
})

it('clears the previous tab’s guidance even when returning to the same card', async () => {
  const { show } = await mount({ restored: ['finance'], bundles: off() })
  await act(async () => { waitingOpen().click(); await tick() })
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  await show({ installedOnly: true })
  expect(waitingOpen()).toBeUndefined()
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
  await show({})
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
})

it('drops a failure from an old account even after its enable request reached the host refresh', async () => {
  const { service } = await mount({ restored: ['finance'], bundles: off() })
  let fail
  service.refreshNative.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
  await act(async () => { waitingOpen().click(); await tick() })
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  await act(async () => { fail(new Error('old account')); await tick() })
  expect(document.body.textContent).not.toContain('old account')
  expect(waitingOpen().disabled).toBe(false)
})

it('asks for a second click instead of reporting a failure when the host still reports the workbench off', async () => {
  const bundles = off()
  const { service } = await mount({ restored: ['finance'], bundles })
  // Registered, but another refresh of the host is still in flight: its own state says off.
  service.refreshNative.mockImplementation(async () => { service.catalog.set('local:finance', { id: 'local:finance', sourcePackage: 'finance' }) })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  expect(document.body.textContent).not.toContain('打开失败')
  expect([...document.querySelectorAll('button')].some(button => button.textContent === '打开' && !button.disabled)).toBe(true)
})

it('shows the restart guidance at once when switching it on needs a restart', async () => {
  const { fetcher, service } = await mount({ restored: ['finance'], bundles: off() })
  const answer = fetcher.getMockImplementation()
  fetcher.mockImplementation(async (path, options) => path.endsWith('/enterprise-enable') ? Response.json({ pluginName: 'finance', application: 'restart-required', restartRequired: true }) : answer(path, options))
  let release
  service.refreshNative.mockImplementation(() => new Promise(resolve => { release = resolve }))
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(document.body.textContent).toContain(copy.zh.reenableRestart)
  await act(async () => { release(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
})

it('does not offer 「打开」 on a waiting card while the cards refresh', async () => {
  const { fetcher } = await mount({ restored: ['finance'], bundles: off() })
  const answer = fetcher.getMockImplementation()
  let release
  fetcher.mockImplementation(async (path, options) => { if (path.endsWith('/favorites')) await new Promise(resolve => { release = resolve }); return answer(path, options) })
  await act(async () => { document.querySelector('.bishengWorkbenchRefresh').click(); await tick() })
  expect(waitingOpen().disabled).toBe(true)
  await act(async () => { release(); await tick(); await tick() })
})

it('does not open a workbench while the host is still reloading', async () => {
  const bundles = off()
  const { service } = await mount({ restored: ['finance'], bundles })
  service.refreshNative.mockImplementation(async () => { registered(service, bundles); service.getSnapshot().ready = false })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(copy.zh.reenabled)
})

it('clears the favorites cards once the catalog answers for another account', async () => {
  const { fetcher } = await mount({ kind: 'all', favoritesOnly: true, restored: ['finance'], bundles: off(), saved: [{ kind: 'enterprise', id, title: 'Finance', at: 1 }] })
  expect(document.querySelector('article')).not.toBeNull()
  const answer = fetcher.getMockImplementation()
  fetcher.mockImplementation(async (path, options) => path.endsWith('/catalog') || path.includes('/catalog?')
    ? Response.json({ data: [item], accountKey: 'b'.repeat(16) })
    : answer(path, options))
  await act(async () => { document.querySelector('.bishengWorkbenchRefresh').click(); await tick(); await tick() })
  expect(document.querySelector('article')).toBeNull()
})

it.each([
  ['the employee chose another workbench meanwhile', service => { service.navigation = (service.navigation || 0) + 1 }],
  ['a workbench is being created', service => { service.workbenchCreation = Promise.resolve() }],
  ['the host still saves its state', service => { service.getSnapshot().pending = 1 }],
  ['the employee started a new session or switched workspace', (_, layout) => { layout.navigation = {} }]
])('does not open a workbench when %s', async (_, meanwhile) => {
  const bundles = off()
  const { service, layout } = await mount({ restored: ['finance'], bundles })
  service.navigation = 0
  service.refreshNative.mockImplementation(async () => { registered(service, bundles); meanwhile(service, layout) })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
})

it('still switches the workbench back on without a layout, and asks for a second click', async () => {
  const bundles = off()
  const { calls, service, layout } = await mount({ restored: ['finance'], bundles })
  delete layout.navigation
  service.refreshNative.mockImplementation(async () => { registered(service, bundles) })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(calls.some(([path]) => path.endsWith('/enterprise-enable'))).toBe(true)
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(copy.zh.reenabled)
})

it('offers 「打开」, not 「安装」, while the host has not read its installation state yet', async () => {
  const { service } = await mount({ restored: ['finance'], nativeStatus: 'loading' })
  const labels = [...document.querySelectorAll('article button')].map(button => button.textContent)
  expect(labels).toContain('打开')
  expect(labels).not.toContain('安装')
  expect(service.refreshNative).toHaveBeenCalled()
})

it('offers nothing to switch on for an account without access', async () => {
  await mount({ bundles: { finance: { installed: true, enabled: false, version: '1.0.0' } }, market: [{ id: 'local:finance', sourcePackage: 'finance' }] })
  const labels = [...document.querySelectorAll('article button')].map(button => button.textContent)
  expect([...document.querySelectorAll('article button')].find(button => button.textContent === '打开')?.disabled ?? true).toBe(true)
})

it('offers 「安装」 again once a workbench waiting to be switched back on was uninstalled', async () => {
  const bundles = { finance: { installed: true, enabled: false, removable: true, version: '1.0.0' } }
  const { service } = await mount({ restored: ['finance'], bundles })
  service.ctx = { remote: { pluginManager: { removeBundle: vi.fn(async () => { delete bundles.finance; return { ok: true, value: { application: 'applied' } } }) } } }
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  await act(async () => { [...document.querySelectorAll('article button')].find(button => button.textContent === '卸载').click(); await tick() })
  await act(async () => { [...document.querySelectorAll('dialog button')].find(button => button.textContent === '确认卸载').click(); await tick(); await tick() })
  const labels = [...document.querySelectorAll('article button')].map(button => button.textContent)
  expect(labels).toContain('安装')
  expect(labels).not.toContain('打开')
})

// A workbench the host does not show for another reason (its own client failed to load, or it was
// uninstalled pending a restart) gets no reload offer: only one just installed here (Callum 12-16).
it('offers no page reload for an installed workbench the host does not show on its own', async () => {
  await mount({ reloadPage: vi.fn(), bundles: { finance: { installed: true, enabled: true, removable: true, version: '1.0.0' } } })
  const labels = [...document.querySelectorAll('article button')].map(button => button.textContent)
  expect(labels).not.toContain('重新加载')
  expect(document.querySelector('.bishengWorkbenchActionHint')).toBeNull()
})

// Reinstalled after an uninstall in this session: on, its workbench registered again, but hidden by
// the host (its removedWorkbenchIds) until the page reloads.
const hiddenUntilReload = (service, bundles) => {
  bundles.finance ||= { installed: true, enabled: true, removable: true, version: '1.0.0' }
  service.catalog.set('local:finance', { id: 'local:finance', sourcePackage: 'finance' })
  service.getSnapshot().removedWorkbenchIds = ['local:finance']
}
const removedPendingRestart = service => {
  service.ctx = { remote: { pluginManager: { removeBundle: vi.fn(async () => ({ ok: true, value: { target: 'finance', stage: 'remove', application: 'restart-required' } })) } } }
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
}
const uninstallCard = async () => {
  await act(async () => { [...document.querySelectorAll('article button')].find(button => button.textContent === '卸载').click(); await tick() })
  await act(async () => { [...document.querySelectorAll('button')].find(button => button.textContent === '确认卸载').click(); await tick(); await tick() })
}
const cardLabels = () => [...document.querySelectorAll('article button')].map(button => button.textContent)

it('keeps reload available after the host reports that another uninstall failed', async () => {
  const bundles = {}
  const { service, show } = await mount({ reloadPage: vi.fn(), bundles })
  hiddenUntilReload(service, bundles)
  service.recordApplication('finance', { stage: 'remove', application: 'failed' })
  await show({})
  expect(cardLabels()).toContain('重新加载')
  expect(document.querySelector('.bishengWorkbenchActionHint').textContent).toBe(copy.zh.reloadHint)
})

it('derives the guidance from the current visible card when the host state or search changes', async () => {
  const bundles = off()
  const { service, show } = await mount({ restored: ['finance'], bundles, reloadPage: vi.fn() })
  await act(async () => { waitingOpen().click(); await tick() })
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  await show({ search: 'missing' })
  expect(document.body.textContent).not.toContain(copy.zh.reenabled)
  bundles.finance.enabled = true
  hiddenUntilReload(service, bundles)
  await show({ search: '' })
  expect(document.body.textContent).toContain(copy.zh.reenabledReload)
  expect(cardLabels()).toContain('重新加载')
  registered(service, bundles)
  await show({})
  expect(document.body.textContent).not.toContain(copy.zh.reenabledReload)
  expect(document.body.textContent).toContain(copy.zh.reenabled)
  expect(waitingOpen().disabled).toBe(false)
})

// The card offers that reload and says why right above it (12-15 自测, Callum 12-16); both go once the
// workbench is uninstalled again, even pending a restart.
it('says to reload after reinstalling a workbench the host keeps hidden until a reload', async () => {
  const bundles = {}
  const reloadPage = vi.fn()
  const { service } = await mount({ reloadPage, bundles, installResult: { application: 'applied', result: { application: 'applied', bundle: 'finance' } } })
  service.refreshNative.mockImplementation(async () => { hiddenUntilReload(service, bundles) })
  await act(async () => { [...document.querySelectorAll('article button')].find(button => button.textContent === '安装').click(); await tick(); await tick() })
  expect(document.body.textContent).toContain(copy.zh.appliedReload)
  expect(cardLabels()).not.toContain('打开')
  expect(document.querySelector('article .bishengWorkbenchActions .bishengWorkbenchActionHint').textContent).toBe(copy.zh.reloadHint)
  expect(document.querySelector('article .bishengWorkbenchDescription').textContent).not.toContain(copy.zh.reloadHint)
  await act(async () => { [...document.querySelectorAll('article button')].find(button => button.textContent === '重新加载').click(); await tick() })
  expect(reloadPage).toHaveBeenCalledOnce()
  removedPendingRestart(service)
  await uninstallCard()
  expect(service.ctx.remote.pluginManager.removeBundle).toHaveBeenCalledOnce()
  expect(cardLabels()).not.toContain('重新加载')
  expect(document.querySelector('.bishengWorkbenchActionHint')).toBeNull()
})

// Read from the host alone: entering the page again, or an install that finished while the employee
// was elsewhere, still shows it (Codex 第 27、28 轮).
it('offers the reload on a fresh page for a workbench the host keeps hidden until a reload', async () => {
  const bundles = {}
  const { service, remount } = await mount({ reloadPage: vi.fn(), bundles })
  hiddenUntilReload(service, bundles)
  await remount()
  expect(cardLabels()).toContain('重新加载')
  expect(document.querySelector('.bishengWorkbenchActionHint').textContent).toBe(copy.zh.reloadHint)
})

// Switched back on with 「打开」 but not opened at once: the notice points to what the card offers next.
it.each([
  ['the host shows it but has not registered it yet', (service, bundles) => { bundles.finance.enabled = true; service.getSnapshot().catalog = [{ id: 'local:finance', sourcePackage: 'finance', installed: true }] }, 'reenabled', '打开'],
  ['the host keeps it hidden until a reload', (service, bundles) => { bundles.finance.enabled = true; hiddenUntilReload(service, bundles) }, 'reenabledReload', '重新加载'],
  ['its workbench did not register at all', (service, bundles) => { bundles.finance.enabled = true }, 'reenableRestart', undefined]
])('points to what the card offers when %s', async (_, after, notice, button) => {
  const bundles = off()
  const { service } = await mount({ restored: ['finance'], bundles, reloadPage: vi.fn() })
  service.refreshNative.mockImplementation(async () => { after(service, bundles) })
  await act(async () => { waitingOpen().click(); await tick(); await tick() })
  expect(service.open).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain(copy.zh[notice])
  // Whatever the notice points to is there and clickable.
  const clickable = [...document.querySelectorAll('article button')].filter(item => !item.disabled).map(item => item.textContent)
  if (button) expect(clickable).toContain(button)
  else expect(cardLabels().filter(label => label === '打开' || label === '重新加载')).toEqual([])
})

it('filters enterprise with the header query and restores rows when cleared', async () => {
  const view = await mount({ kind: 'enterprise', search: '' })
  expect(document.querySelector('[aria-label="搜索工作台"]')).toBeNull()
  expect(document.querySelectorAll('article')).toHaveLength(1)
  await view.search(' Finance ')
  expect(document.querySelectorAll('article')).toHaveLength(1)
  await view.search('does-not-exist')
  expect(document.querySelectorAll('article')).toHaveLength(0)
  expect(document.body.textContent).toContain('没有找到匹配的工作台')
  await view.search('')
  expect(document.querySelectorAll('article')).toHaveLength(1)
})

it('uses the V1.3.1 card regions and places the bookmark in the footer', async () => {
  await mount()
  const card = document.querySelector('article')
  expect(card.querySelector('.bishengWorkbenchMedia button').getAttribute('aria-label')).toContain('Finance')
  expect(card.querySelector('h2').textContent).toBe('Finance')
  expect(card.querySelector('.bishengWorkbenchAuthor').textContent).toContain('v1.0.0')
  expect(card.querySelector('.bishengWorkbenchDescription').textContent).toBe('Reports')
  expect(card.querySelector('.bishengWorkbenchActions [aria-label="收藏工作台"] svg')).not.toBeNull()
  expect(card.textContent).not.toContain('☆')
})
it('filters combined favorites using the host header without a second search input', async () => {
  const view = await mount({ kind: 'all', favoritesOnly: true, search: '', saved: [{ kind: 'enterprise', id, title: 'Finance', at: 1 }] })
  expect(document.querySelectorAll('input')).toHaveLength(0)
  expect(document.querySelectorAll('article')).toHaveLength(1)
  await view.search('missing')
  expect(document.querySelectorAll('article')).toHaveLength(0)
  await view.search('Reports')
  expect(document.querySelectorAll('article')).toHaveLength(1)
})

it('keeps native installed content without adding a second toolbar or empty message', async () => {
  await mount({ kind: 'enterprise', installedOnly: true, search: '', defaultContent: React.createElement('div', { 'data-native-installed': true }, 'Native card') })
  expect(document.querySelector('[data-native-installed]').textContent).toBe('Native card')
  expect(document.querySelector('.bishengWorkbenchTools')).toBeNull()
  expect(document.body.textContent).not.toContain('企业暂未提供工作台')
})

it('lays the host installed cards and the enterprise cards out in one grid (no staircase)', async () => {
  await mount({ kind: 'enterprise', installedOnly: true, search: '', defaultContent: React.createElement('div', { className: 'dshWbGrid' }, React.createElement('article', { className: 'dshWbCard' }, 'Native card')) })
  const grid = document.querySelector('.bishengWorkbenchInstalledGrid')
  expect(grid).not.toBeNull()
  expect(grid.querySelector('.dshWbGrid > article')).not.toBeNull()
  expect(grid.querySelector('.bishengWorkbenchGrid')).not.toBeNull()
  expect(grid.parentElement.className).toBe('bishengWorkbenchContent')
})
it('opens and closes preview details without installing the workbench', async () => {
  dom = undefined
  const { calls } = await mount()
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  await act(async () => { document.querySelector('.bishengWorkbenchMediaOpen').click(); await tick() })
  expect(document.querySelector('dialog').open).toBe(true)
  expect(document.querySelector('dialog').textContent).toContain('Reports')
  expect(calls.some(([path]) => path.endsWith('/enterprise-install'))).toBe(false)
  await act(async () => { document.querySelector('dialog button').click(); await tick() })
  expect(document.querySelector('dialog')).toBeNull()
})

it('does not reset favorites for native focus notifications from the same account', async () => {
  let publish
  const { fetcher } = await mount({ bridge: { subscribe: listener => { publish = listener; return () => {} } } })
  await act(async () => { publish({ connected: true, projectScope: key, phase: 'ready' }); await tick() })
  const reads = fetcher.mock.calls.length
  await act(async () => { publish({ connected: true, projectScope: key, phase: 'loading' }); await tick() })
  expect(fetcher.mock.calls).toHaveLength(reads)
  expect(document.querySelectorAll('article')).toHaveLength(1)
  await act(async () => { publish({ connected: false }); await tick() })
  expect(fetcher.mock.calls.length).toBeGreaterThan(reads)
})

it('tags a cloud workbench inside the enterprise source and installs it like any other (F009)', async () => {
  await mount({ data: [{ ...item, source: 'cloud', cloud: { slug: 'finance', state: 'online' } }, { ...item, id: '3'.repeat(32), displayName: 'Local HR', packageName: 'hr', source: 'enterprise' }] })
  const cards = [...document.querySelectorAll('article')]
  expect(cards).toHaveLength(2)
  expect(cards[0].querySelector('.bishengWorkbenchCategory').textContent).toBe('云端')
  expect(cards[1].querySelector('.bishengWorkbenchCategory')).toBeNull()
  expect([...cards[0].querySelectorAll('button')].map(button => button.textContent)).toContain('安装')
})

it('uses the V1.3.1 uninstall title and action footer and cancels without removing data', async () => {
  const { calls } = await mount({ bundles: { finance: { version: '1.0.0', removable: true } } })
  dom.window.HTMLDialogElement.prototype.showModal = function () { this.open = true }
  await act(async () => { document.querySelector('.bishengWorkbenchUninstall').click(); await tick() })
  const dialog = document.querySelector('.bishengWorkbenchConfirm')
  expect(dialog.open).toBe(true)
  expect(dialog.querySelector('h2').textContent).toBe('卸载「Finance」？')
  expect(dialog.querySelector('p').textContent).toContain('已有会话、项目文件、工作台笔记和收藏都会保留')
  expect([...dialog.querySelectorAll('.bishengWorkbenchConfirmActions button')].map(button => button.textContent)).toEqual(['取消', '确认卸载'])
  await act(async () => { dialog.querySelector('button').click(); await tick() })
  expect(document.querySelector('.bishengWorkbenchConfirm')).toBeNull()
  expect(calls.some(([path]) => path.includes('remove'))).toBe(false)
})

it.each(['enterprise', 'all'])('keeps %s controls before status and content, with accessible icon refresh', async kind => {
  const { fetcher } = await mount({ kind, search: '', favoritesOnly: kind === 'all', data: [] })
  const collection = document.querySelector('.bishengWorkbenchCollection')
  expect(collection.hasAttribute('data-inline-tools')).toBe(true)
  expect([...collection.children].map(node => node.className)).toEqual(['bishengWorkbenchTools', 'bishengWorkbenchContent'])
  const tools = collection.querySelector('.bishengWorkbenchTools')
  expect(tools.firstElementChild.getAttribute('aria-label')).toBe('刷新')
  expect(tools.firstElementChild.querySelector('svg')).not.toBeNull()
  expect(tools.textContent).toContain(kind === 'all' ? '收藏时间' : '更新时间')
  expect(collection.querySelector('.bishengWorkbenchEmpty strong')).not.toBeNull()
  const reads = fetcher.mock.calls.length
  await act(async () => { tools.firstElementChild.click(); await tick() })
  expect(fetcher.mock.calls.length).toBeGreaterThan(reads)
})

it('keeps authorization checking and cached content without the transient authorization notice', async () => {
  const { calls } = await mount({ accessStatus: 'unknown', search: '' })
  expect(calls.some(([path]) => path.endsWith('/enterprise-access-check'))).toBe(true)
  expect(document.body.textContent).toContain('Finance')
  expect(document.body.textContent).not.toContain('暂时无法确认企业工作台授权')
})

it.each(['enterprise', 'all'])('retains %s cards and their nodes while refreshing', async kind => {
  const { fetcher } = await mount({ kind, search: '', favoritesOnly: kind === 'all', saved: [{ kind: 'enterprise', id, title: 'Finance', at: 1 }] })
  const card = document.querySelector('article')
  expect(card).not.toBeNull()
  const original = fetcher.getMockImplementation()
  let release
  const pending = new Promise(resolve => { release = resolve })
  fetcher.mockImplementationOnce(async (...args) => { await pending; return original(...args) })
  await act(async () => { document.querySelector('.bishengWorkbenchRefresh').click(); await tick() })
  expect(document.querySelector('article')).toBe(card)
  expect(document.querySelector('.bishengWorkbenchRefresh').disabled).toBe(true)
  await act(async () => { release(); await tick(); await tick() })
  expect(document.querySelector('article')).toBe(card)
  expect(document.querySelector('.bishengWorkbenchRefresh').disabled).toBe(false)
})

it('retains the empty-state container and changes its title during refresh', async () => {
  const { fetcher } = await mount({ data: [], search: '' })
  const empty = document.querySelector('.bishengWorkbenchEmpty')
  const original = fetcher.getMockImplementation()
  let release
  const pending = new Promise(resolve => { release = resolve })
  fetcher.mockImplementationOnce(async (...args) => { await pending; return original(...args) })
  await act(async () => { document.querySelector('.bishengWorkbenchRefresh').click(); await tick() })
  expect(document.querySelector('.bishengWorkbenchEmpty')).toBe(empty)
  expect(empty.textContent).toContain('正在读取企业工作台')
  await act(async () => { release(); await tick(); await tick() })
  expect(document.querySelector('.bishengWorkbenchEmpty')).toBe(empty)
  expect(empty.textContent).toContain('企业还没有可展示的工作台')
})

it('keeps previous cards on a transient refresh failure but clears them on account change', async () => {
  const { fetcher } = await mount({ search: '' })
  const card = document.querySelector('article')
  fetcher.mockImplementation(async () => Response.json({ error: 'temporary failure' }, { status: 503 }))
  await act(async () => { document.querySelector('.bishengWorkbenchRefresh').click(); await tick() })
  expect(document.querySelector('article')).toBe(card)
  expect(document.querySelector('[role=alert]').textContent).toContain('temporary failure')
  await act(async () => { window.dispatchEvent(new window.Event('dsh-desktop:enterprise-account-changed')); await tick() })
  expect(document.querySelector('article')).toBeNull()
})
