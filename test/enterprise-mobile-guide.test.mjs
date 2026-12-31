// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import React, { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

const source = await readFile('packages/dsh-desktop-enterprise/client.js', 'utf8')
const get = selector => document.querySelector(selector)
const mobile = name => get('[data-dsh-mobile-' + name + ']')
const click = async node => { await act(async () => node.click()) }
const user = (connectionKey, used) => ({
  connected: true, connectionKey, user: { id: connectionKey, username: 'Alex' },
  mobileApp: { qr: 'data:image/svg+xml;base64,' + connectionKey, used }
})
let root, stop
globalThis.IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  act(() => root?.unmount())
  stop?.()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.localStorage.clear()
  for (const key of ['__ModuleLoader__', 'dshDesktop', 'dshDesktopEnterprise', 'dshEnterpriseChat']) delete window[key]
})

async function fixture(account = user('first', false), pending = 0) {
  let definition, changed, status
  window.__ModuleLoader__ = { load: value => { definition = value } }
  const pair = vi.fn(async () => {})
  const unsubscribe = vi.fn()
  window.dshDesktop = {
    openMobilePairing: pair, onMobileStatus: listener => { status = listener; return unsubscribe },
    getMobileStatus: async () => ({ connected: false })
  }
  window.dshDesktopEnterprise = {}
  window.dshEnterpriseChat = {
    subscribe: () => () => {}, state: async () => ({ connected: true, navigation: { approvals: { pending } } })
  }
  const fetch = vi.fn(async () => ({ ok: true, json: async () => account }))
  vm.runInNewContext(source.replace('exports.apply = apply',
    'exports.observe = observeMobileHome; exports.apply = apply'), { window, document, CustomEvent, AbortController, fetch, Intl })
  const plugin = definition.factory(id => id === 'react' ? React : {
    Menu: ({ anchor, open, children }) => h('div', null, anchor, open && children),
    MenuItemButton: ({ children, onSelect }) => h('button', { onClick: onSelect }, children),
    Modal: ({ open, children, onClose }) => open && h('div', { role: 'dialog' }, h('button', { onClick: onClose }), children)
  })
  const slots = [], copy = new Map()
  plugin.apply({
    slots: {
      entries: name => slots.filter(slot => slot.options.name === name),
      register: (options, component) => { slots.push({ options, component }); return () => {} },
      inject: (_, fn) => fn()
    },
    locale: { register: (name, texts) => copy.set(name, texts), bind: name => key => copy.get(name)?.zh[key] ?? key },
    effect: (fn, label) => { if (label === 'enterprise: settings copy') fn() }
  })
  let nav = { connected: true, projectScope: account.connectionKey, mode: 'work', nativeWork: true, workLanding: true }
  stop = plugin.observe({ snapshot: () => nav, subscribe: fn => { changed = fn; return () => { changed = null } } })
  root = createRoot(document.body.appendChild(document.createElement('div')))
  function slot(id, props) {
    const { options, component } = slots.find(item => item.options.id === id && item.options.name !== 'settings.section.icon')
    return h(component, { ...options.inject(), ...props })
  }
  const render = async (wide = true, settingsOpen = false) => act(async () => {
    root.render(h('div', null, slot('desktop-mobile-guide', { wide }), slot('desktop-account-menu', { wide, settingsOpen }),
      settingsOpen && slot('desktop-mobile-access')))
  })
  await render()
  return {
    render, pair, unsubscribe, fetch,
    status: connected => act(() => status({ connected })),
    move: patch => act(() => { nav = { ...nav, ...patch }; changed() }),
    refresh: next => act(async () => {
      account = next
      window.dispatchEvent(new CustomEvent('dsh-desktop:enterprise-account-changed'))
    })
  }
}

it('limits the promotion to the active account on native Work home and leaves browser pairing independent', async () => {
  const ui = await fixture(user('first', false), 2)
  expect(get('.dshAccountBadge').textContent).toBe('2')
  for (const patch of [{ mode: 'chat' }, { nativeWork: false }, { workLanding: false }, { panelOpen: true }, { restoring: true }, { projectScope: 'other' }]) {
    ui.move(patch)
    expect(mobile('guide')).toBeNull()
    ui.move({ mode: 'work', nativeWork: true, workLanding: true, panelOpen: false, restoring: false, projectScope: 'first' })
  }
  await ui.render(false)
  expect(mobile('guide')).toBeNull()
  await ui.render()
  await click(mobile('download'))
  expect(mobile('qr').src).toBe(mobile('guide').querySelector('img').src)
  await click(get('[role=dialog] button'))
  expect(window.localStorage.length).toBe(0)
  expect(ui.pair).not.toHaveBeenCalled()
  await click(mobile('dismiss'))
  expect(mobile('hint').textContent).toContain('找回下载码')
  expect(document.activeElement).toBe(get('.dshAccountTrigger'))
  await click(get('.dshAccountTrigger'))
  expect(mobile('hint')).toBeNull()
  await click(mobile('menu'))
  expect(mobile('qr')).toBeTruthy()
  await ui.refresh(user('other', false))
  expect(mobile('qr')).toBeNull()
  ui.move({ projectScope: 'other' })
  expect(mobile('guide')).toBeTruthy()
  await ui.refresh(user('first', false))
  ui.move({ projectScope: 'first' })
  expect(mobile('guide')).toBeNull()
  expect(mobile('hint')).toBeNull()
})

it.each([true, undefined])('keeps manual download and browser access for used=%s', async used => {
  const ui = await fixture(user('first', used))
  expect(get('.dshAccountBadge')).toBeNull()
  expect(mobile('guide')).toBeNull()
  await click(get('.dshAccountTrigger'))
  expect(mobile('menu')).toBeNull()
  await ui.render(true, true)
  await click(mobile('redownload'))
  expect(mobile('qr').src).toContain('first')
  await click(get('.dshMobileBack'))
  ui.status(true)
  expect(mobile('pair').textContent).toContain('断开')
  ui.pair.mockRejectedValueOnce(new Error('unavailable'))
  await click(mobile('pair'))
  expect(get('[role=alert]')).toBeTruthy()
  await click(mobile('pair'))
  expect(get('[role=alert]')).toBeNull()
  expect(ui.pair).toHaveBeenCalledTimes(2)
  await ui.refresh({ connected: false })
  expect(mobile('redownload')).toBeNull()
  expect(mobile('pair')).toBeTruthy()
  await ui.render()
  expect(ui.unsubscribe).toHaveBeenCalled()
})

it('honors a saved dismissal in a fresh renderer and keeps the menu reachable', async () => {
  window.localStorage.setItem('dshDesktopEnterprise.mobile.dismissed.v1.first', '1')
  const ui = await fixture()
  expect(mobile('guide')).toBeNull()
  expect(mobile('hint')).toBeNull()
  expect(mobile('settings-ready')).toBeTruthy()
  await click(get('.dshAccountTrigger'))
  expect(mobile('menu')).toBeTruthy()
  await ui.refresh({ ...user('first', false), mobileApp: undefined })
  expect(mobile('settings-ready')).toBeNull()
  expect(mobile('menu')).toBeNull()
  await ui.render(true, true)
  expect(mobile('redownload')).toBeNull()
  expect(mobile('pair')).toBeTruthy()
})

it('does not replay dismissal hints on fold or retry temporary storage writes', async () => {
  vi.useFakeTimers()
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('unavailable') })
  const ui = await fixture()
  await click(mobile('dismiss'))
  expect(mobile('hint').textContent).toContain('仅本次有效')
  act(() => vi.advanceTimersByTime(3000))
  expect(mobile('hint')).toBeNull()
  await ui.refresh(user('other', false))
  ui.move({ projectScope: 'other' })
  await click(mobile('dismiss'))
  await ui.render(false)
  await ui.render()
  expect(mobile('hint')).toBeNull()
  expect(mobile('guide')).toBeNull()
})

it('withdraws stale promotion on failed identity read, recovers, and closes on first App use', async () => {
  const ui = await fixture()
  ui.fetch.mockRejectedValueOnce(new Error('offline'))
  await ui.refresh(user('first', false))
  expect(mobile('guide')).toBeNull()
  await ui.refresh(user('first', false))
  await click(mobile('download'))
  await ui.refresh(user('first', true))
  expect(mobile('guide')).toBeNull()
  expect(mobile('qr')).toBeNull()
})
