import { expect, it } from 'vitest'
import { collectionStyles } from '../packages/dsh-desktop-enterprise/workbench-card-client.js'
import { copy, createCollection, registerCollectionTabs } from '../packages/dsh-desktop-enterprise/workbench-collection-client.js'
function fixture() {
  const records = new Map(), render = props => props
  const service = { getMarketTabs: () => [], registerMarketCollection: value => { if (records.has(value.id)) throw new Error('duplicate'); records.set(value.id, value); return () => records.delete(value.id) } }
  return { records, service, render }
}
it('registers the F009 source order and replaces the existing favorites instead of adding more tabs', () => {
  const { records, service, render } = fixture()
  const disposers = registerCollectionTabs(service, key => copy.zh[key], render)
  expect([...records.keys()]).toEqual(['enterprise', 'market', 'favorites', 'mine'])
  expect([...records.values()].map(item => item.label)).toEqual(['来自企业', '工作台市场', '我的收藏', '已安装'])
  expect(records.get('favorites')).toMatchObject({ replace: true })
  expect(records.get('favorites').render()).toEqual({ kind: 'all', favoritesOnly: true, publicMarket: true })
  expect(records.get('mine').render({ renderDefault: () => 'Native installed cards' })).toEqual({ kind: 'enterprise', installedOnly: true, defaultContent: 'Native installed cards' })
  for (const dispose of disposers) dispose()
  expect(records.size).toBe(0)
})
it('omits the public market for deployments that do not allow it', () => {
  const { records, service, render } = fixture()
  registerCollectionTabs(service, key => copy.en[key], render, false)
  expect(records.get('market').visible).toBe(false)
})

async function withMarket(run) {
  const { readFile } = await import('node:fs/promises')
  const vm = await import('node:vm')
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { JSDOM } = await import('jsdom')
  const { vi } = await import('vitest')
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost' })
  vi.stubGlobal('window', dom.window); vi.stubGlobal('document', dom.window.document); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.localStorage.setItem('dsh-workbench-enabled', 'true')
  let api, root, service, disposers = []
  dom.window.__ModuleLoader__ = { load: ({ factory }) => { api = factory(name => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/cordis') return { Service: { tracker: Symbol('tracker') } }
    if (name === '@deepseek-ai/dsh-client-ui-primitives' || name === '@deepseek-ai/dsh-client-ui-primitives/client') return { Button: ({ children, icon, variant, primary, ...props }) => React.createElement('button', props, icon, children), Menu: () => null, Switch: () => null, Toast: () => null, Modal: () => null, IconDownloadOutlineRegular: () => null }
    throw new Error(name)
  }) } }
  try {
    vm.runInNewContext(await readFile(new URL('../packages/dsh-desktop-workbenches/client.js', import.meta.url), 'utf8'), { window: dom.window, document: dom.window.document, setTimeout, clearTimeout, AbortController, URL, requestAnimationFrame: callback => callback() })
    service = new api.Workbenches({ locale: { bind: () => key => key } })
    root = createRoot(document.getElementById('root'))
    await run({ React, api, dom, vi, root, service, register(render, allowed = true) {
      for (const dispose of disposers) dispose()
      disposers = registerCollectionTabs(service, key => copy.zh[key], render, allowed)
    } })
  } finally {
    if (root) await React.act(async () => root.unmount())
    for (const dispose of disposers) dispose()
    dom.window.close(); vi.unstubAllGlobals()
  }
}

it('renders the ordered tabs without the cloud catalog, and three when the market is disabled', async () => {
  await withMarket(async ({ React, api, dom, root, service, register }) => {
    register(() => React.createElement('div', null, 'Collection'))
    await React.act(async () => { root.render(React.createElement(api.Market, { service })) })
    const tabs = () => [...document.querySelectorAll('[role="tab"]')]
    expect(tabs().map(item => item.textContent)).toEqual(['来自企业', '工作台市场', '我的收藏', '已安装'])
    expect(tabs()[0].getAttribute('aria-selected')).toBe('true')
    await React.act(async () => { register(() => null, false) })
    expect(tabs().map(item => item.textContent)).toEqual(['来自企业', '我的收藏', '已安装'])
    await React.act(async () => { tabs()[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    expect(tabs()[1].getAttribute('aria-selected')).toBe('true')
  })
})

it('uses the enterprise cloud card in place, preserving host controls, local cards and the installed version', async () => {
  await withMarket(async ({ React, api, dom, vi, root, service, register }) => {
    const accountKey = 'a'.repeat(16)
    const id = '1'.repeat(32)
    const item = { id, source: 'cloud', packageName: 'notes', displayName: 'Notes', description: 'Shared notes', currentVersion: { version: '2.0.0' } }
    const receipt = { id, pluginName: 'notes', version: '1.0.0' }
    let owner = accountKey
    vi.stubGlobal('fetch', async path => {
      if (path.endsWith('/favorites')) return Response.json({ items: [], accountKey, revision: 0 })
      if (path.endsWith('/enterprise-access-check')) return Response.json({ status: 'checked', accountKey: owner, cloudInstalls: [receipt] })
      if (path.endsWith('/catalog')) return Response.json({ data: [item], accountKey })
      throw new Error(path)
    })
    service.ready = true
    service.ctx.remote = { pluginManager: { removeBundle: vi.fn() } }
    service.native = { status: 'ready', bundles: {} }
    for (const name of ['notes', 'local-notes']) {
      const key = 'local:' + name
      service.knownProviders[key] = { id: key, title: 'Notes', sourcePackage: name }
      service.native.bundles[name] = { name, enabled: false, removable: true, installed: true, version: '1.0.0' }
    }
    service.packageEvidence = { notes: { origin: 'local' }, 'local-notes': { origin: 'local' } }
    service.setPluginEnabled = vi.fn(async () => {})
    const Collection = createCollection(React, { locale: { bind: () => key => copy.zh[key] } }, service)
    register(props => React.createElement(Collection, props))
    await React.act(async () => { root.render(React.createElement(api.Market, { service })) })
    const style = document.createElement('style')
    style.textContent = collectionStyles
    document.head.appendChild(style)
    const controlStyle = button => {
      const { padding, borderRadius, fontSize, lineHeight } = dom.window.getComputedStyle(button)
      return { padding, borderRadius, fontSize, lineHeight }
    }
    const uninstall = controlStyle(document.querySelector('.bishengWorkbenchUninstall'))
    expect(document.querySelector('.bishengWorkbenchAuthor').textContent).toBe('来自企业 · v2.0.0')
    await React.act(async () => document.getElementById('dsh-workbench-mine-tab').click())
    const card = document.querySelector('.bishengWorkbenchCard')
    expect(document.querySelectorAll('article')).toHaveLength(2)
    expect(card.querySelector('.bishengWorkbenchCategory').textContent).toBe('云端')
    expect(card.querySelector('.bishengWorkbenchAuthor').textContent).toBe('来自企业 · v1.0.0')
    expect(card.querySelector('.bishengWorkbenchDescription').textContent).toBe('Shared notes')
    expect(card.querySelector('.dshWbUninstall').disabled).toBe(false)
    expect(document.querySelectorAll('.dshWbCategory')).toHaveLength(1)
    const local = document.querySelector('.dshWbCard:not(.bishengWorkbenchCard)')
    expect(controlStyle(card.querySelector('[role=switch]'))).toEqual(controlStyle(local.querySelector('[role=switch]')))
    expect(controlStyle(card.querySelector('.dshWbUninstall'))).toEqual(uninstall)
    await React.act(async () => card.querySelector('[role=switch]').click())
    expect(service.setPluginEnabled).toHaveBeenCalledWith('notes', true)
    owner = 'other'
    await React.act(async () => dom.window.dispatchEvent(new dom.window.Event('dsh-desktop:enterprise-account-changed')))
    expect(document.querySelector('.bishengWorkbenchCard')).toBeNull()
    expect(document.querySelectorAll('.dshWbCard')).toHaveLength(2)
  })
})

it('opts the enterprise and favorites tabs into host search and forwards it only on capable hosts', () => {
  const { records, service, render } = fixture()
  registerCollectionTabs(service, key => copy.zh[key], render)
  expect(records.has('cloud')).toBe(false)
  for (const id of ['enterprise', 'favorites']) {
    expect(records.get(id)).toMatchObject({ controls: false, search: true })
    expect(records.get(id).render({ search: 'sample' }).search).toBeUndefined()
  }
  service.collectionSearch = true
  for (const id of ['enterprise', 'favorites']) expect(records.get(id).render({ search: 'sample' }).search).toBe('sample')
})
