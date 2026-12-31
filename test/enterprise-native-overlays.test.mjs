// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives/src/client/SegmentedTabs.tsx'
import { afterEach, expect, it, vi } from 'vitest'
import { createFallbackSegmentedTabs } from '../packages/dsh-desktop-enterprise/work-ui-client.js'
import { moduleThemeScript } from '../packages/dsh-desktop-enterprise/desktop/chat-module-theme'

const ipc = vi.hoisted(() => ({ handlers: new Map(), invoke: vi.fn(async () => ({ phase: 'idle', currentVersion: '1.0.0', manual: false })) }))
vi.mock('electron', () => ({ ipcRenderer: {
  on: (channel, listener) => ipc.handlers.set(channel, listener),
  removeListener: channel => ipc.handlers.delete(channel), invoke: ipc.invoke
} }))
const source = await readFile('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
const desktopModesCss = (() => {
  const install = source.indexOf('function installDesktopModes(')
  const start = source.indexOf('style.textContent = `', install) + 'style.textContent = `'.length
  return source.slice(start, source.indexOf('`', start))
})()
let root
const visibilityDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'checkVisibility')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  if (root) act(() => root.unmount())
  root = undefined
  if (visibilityDescriptor) Object.defineProperty(Element.prototype, 'checkVisibility', visibilityDescriptor)
  else delete Element.prototype.checkVisibility
  window.dispatchEvent(new Event('unload'))
  document.getElementById('dsh-desktop-about-root')?.remove()
  document.getElementById('dsh-desktop-update-root')?.remove()
  ipc.handlers.clear()
  document.body.replaceChildren()
  document.head.querySelectorAll('[data-test-desktop-modes]').forEach(style => style.remove())
  delete document.documentElement.dataset.platform
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.dshEnterpriseChat
  vi.useRealTimers()
})
it('raises Chat/Work tabs above the macOS loading drag strip', () => {
  document.documentElement.dataset.platform = 'darwin'
  const style = document.createElement('style')
  style.dataset.testDesktopModes = 'true'
  style.textContent = desktopModesCss
  document.head.append(style)
  const f = fixture({ initialState: { phase: 'loading', connected: false, conversationId: 'new', landing: true } })
  const header = document.querySelector('.dshModesHeader')
  const tab = document.querySelector('.dshModesTabs [role=tab]')
  expect(header).not.toBeNull()
  expect(tab).not.toBeNull()
  expect(getComputedStyle(header).zIndex).toBe('101')
  expect(desktopModesCss).toContain('.dshModesTabs{')
  expect(desktopModesCss).toContain('-webkit-app-region:no-drag')
  expect(desktopModesCss).toContain('.dshWorkContent{position:relative;z-index:101;pointer-events:none}')
  const work = document.getElementById('dsh-mode-work')
  act(() => work.click())
  expect(f.choose).toHaveBeenCalledWith('work', undefined)
})

it('keeps a macOS drag strip available while the enterprise page is loading or disconnected', async () => {
  document.documentElement.dataset.platform = 'darwin'
  const f = fixture({ initialState: { phase: 'loading', connected: false } })
  const modes = document.querySelector('.dshModes')
  expect(modes?.hasAttribute('data-dsh-top-drag-strip')).toBe(true)
  await f.change({ phase: 'ready', connected: true })
  expect(modes?.hasAttribute('data-dsh-top-drag-strip')).toBe(false)
  await f.change({ phase: 'error', connected: false })
  expect(modes?.hasAttribute('data-dsh-top-drag-strip')).toBe(true)
  await f.change({ settingsOpen: true })
  expect(modes?.hasAttribute('data-dsh-top-drag-strip')).toBe(false)
  await f.change({ settingsOpen: false, mode: 'work', phase: 'ready', connected: true, workLanding: true })
  expect(modes?.hasAttribute('data-dsh-top-drag-strip')).toBe(true)
})
function fixture({ capture, palette, initialState = {} } = {}) {
  // Vitest compiles the primitive’s TSX source with the classic JSX runtime.
  vi.stubGlobal('React', React)
  document.body.innerHTML = '<div id="root"></div>'
  const bounds = { x: 200, y: 48, width: 800, height: 600, right: 1000, bottom: 648 }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(bounds)
  Element.prototype.checkVisibility = function () {
    for (let node = this; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (node.hidden || style.display === 'none' || style.visibility === 'hidden') return false
    }
    return true
  }
  const ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  const context = vm.createContext({ React, SegmentedTabs, window, document, Element, HTMLDialogElement, MutationObserver, ResizeObserver,
    getComputedStyle, setTimeout, clearTimeout, requestAnimationFrame, cancelAnimationFrame, console,
    fetch: vi.fn(async () => ({})), hostPalette: () => palette })
  vm.runInContext(source.slice(source.indexOf('function observeHostOverlays('), source.indexOf('const NAV_ICON_PATHS =')), context)
  const present = vi.fn(async () => ({}))
  window.dshEnterpriseChat = { present, capture }
  let state = { mode: 'chat', phase: 'ready', connected: true, epoch: 1, conversationId: 'existing', settingsProtocolVersion: 1, ...initialState }
  const listeners = new Set()
  const empty = { subscribe: () => () => {}, getSnapshot: () => null }
  const project = { editor: null }
  const choose = vi.fn(() => true)
  const navigation = { snapshot: () => state, subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn) },
    choose, projects: { snapshot: () => project, subscribe: () => () => {} }, deletion: empty, renaming: empty, start: () => () => {} }
  const locale = { getSnapshot: () => ({ active: 'zh' }), subscribe: () => () => {} }
  root = createRoot(document.getElementById('root'))
  act(() => root.render(React.createElement(context.DesktopModes, { work: null, navigation, t: key => key, locale })))
  return { context, present, choose, change: async patch => { await act(async () => { state = { ...state, ...patch }; for (const fn of listeners) fn() }) } }
}
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }) }
it('keeps the Chat/Work switch usable when primitives omit SegmentedTabs', () => {
  vi.stubGlobal('React', React)
  const FallbackTabs = createFallbackSegmentedTabs(React)
  const selected = vi.fn()
  document.body.innerHTML = '<div id="root"></div>'
  root = createRoot(document.getElementById('root'))
  act(() => root.render(React.createElement(FallbackTabs, {
    items: [{ value: 'chat', label: '对话', id: 'dsh-mode-chat', panelId: 'dsh-panel-chat' }, { value: 'work', label: '工作', id: 'dsh-mode-work', panelId: 'dsh-panel-work' }],
    value: 'chat', onChange: selected, label: '对话与工作', size: 'sm'
  })))
  const tabs = document.querySelector('[role=tablist]')
  const [chat, work] = tabs.querySelectorAll('[role=tab]')
  expect(tabs.getAttribute('aria-label')).toBe('对话与工作')
  expect(tabs.dataset.size).toBe('sm')
  expect(chat.getAttribute('aria-controls')).toBe('dsh-panel-chat')
  act(() => chat.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  expect(document.activeElement).toBe(work)
  expect(selected).toHaveBeenCalledWith('work')
})
it('leaves spinner color bound to the platform primary on every module and transition', () => {
  const doc = document.implementation.createHTMLDocument()
  const palette = { surface: [30, 30, 30], raised: [50, 50, 50], strong: [60, 60, 60],
    labelPrimary: [240, 240, 240], labelSecondary: [180, 180, 180], labelTertiary: [150, 150, 150],
    borderBase: [70, 70, 70], borderDeep: [80, 80, 80] }
  const location = { pathname: '' }
  const context = vm.createContext({ document: doc, location, window: new EventTarget(), CustomEvent, MutationObserver: class { observe() {} } })
  document.body.innerHTML = '<svg class="bs-tick-spinner"></svg><svg></svg>'
  for (const theme of ['light', 'dark']) {
    for (const page of ['apps', 'knowledge', 'channel', 'skills', 'square', 'capabilities', 'settings', 'c/new']) {
      location.pathname = '/workspace/' + page
      vm.runInContext(moduleThemeScript(theme, palette), context)
      const style = document.createElement('style')
      style.textContent = doc.getElementById('dsh-host-palette').textContent
      document.body.append(style)
      document.documentElement.dataset.dshHostTheme = theme
      document.documentElement.dataset.dshPage = doc.documentElement.dataset.dshPage || ''
      const rule = Array.from(style.sheet.cssRules).find(rule => rule.selectorText.includes('.bs-tick-spinner'))
      expect(document.querySelectorAll(rule.selectorText)).toHaveLength(1)
      expect(rule.style.color).toBe('hsl(var(--primary))')
      style.remove()
    }
  }
  delete document.documentElement.dataset.dshHostTheme
  delete document.documentElement.dataset.dshPage
})
it('yields to the actual preload About dialog in a closed shadow root outside body', async () => {
  const f = fixture()
  vi.resetModules()
  const { mountDesktopUpdateUi } = await import('../src/preload/desktop-update-ui')
  mountDesktopUpdateUi(); await flush()
  const host = document.getElementById('dsh-desktop-about-root')
  expect(host.parentElement).toBe(document.documentElement)
  expect(host.shadowRoot).toBeNull()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  ipc.handlers.get('desktop:show-about')({}, { desktopVersion: '1.0.0', harnessVersion: '2.0.0', locale: 'zh' })
  await flush()
  expect(host.style.display).toBe('flex')
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flush()
  expect(host.style.display).toBe('none')
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})
it('yields to the actual preload update card outside body and restores Chat on idle', async () => {
  const f = fixture()
  vi.resetModules()
  const { mountDesktopUpdateUi } = await import('../src/preload/desktop-update-ui')
  mountDesktopUpdateUi(); await flush()
  const host = document.getElementById('dsh-desktop-update-root')
  expect(host.parentElement).toBe(document.documentElement)
  expect(host.shadowRoot).toBeNull()
  ipc.handlers.get('updates:status-changed')({}, { phase: 'checking', currentVersion: '1.0.0', manual: true, presentationId: 1 })
  await flush()
  expect(host.style.display).toBe('block')
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  ipc.handlers.get('updates:status-changed')({}, { phase: 'idle', currentVersion: '1.0.0', manual: false })
  await flush()
  expect(host.style.display).toBe('none')
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})
it('keeps Chat hidden when About closes while a workbench notice remains', async () => {
  const f = fixture()
  vi.resetModules()
  const { mountDesktopUpdateUi } = await import('../src/preload/desktop-update-ui')
  mountDesktopUpdateUi(); await flush()
  ipc.handlers.get('desktop:show-about')({}, { desktopVersion: '1.0.0', harnessVersion: '2.0.0', locale: 'zh' })
  const notice = document.createElement('aside')
  notice.setAttribute('data-dsh-workbench-notice', '')
  document.body.append(notice); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flush()
  expect(document.getElementById('dsh-desktop-about-root').style.display).toBe('none')
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  notice.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})

it('yields to a host modal and restores Chat when it closes', async () => {
  const f = fixture()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true')
  document.body.append(modal)
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  modal.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})
it('yields to an overlapping workbench notice and restores the native view on dismissal', async () => {
  const f = fixture()
  const notice = document.createElement('aside')
  notice.setAttribute('data-dsh-workbench-notice', '')
  document.body.append(notice); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  notice.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})

it('yields only where a workspace hover card overlaps Chat and restores Chat on dismissal', async () => {
  const f = fixture()
  const anchor = document.createElement('span')
  anchor.setAttribute('style', 'anchor-name: --dsh-hover-card-r1;')
  document.getElementById('root').append(anchor)
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)

  const portal = document.createElement('span')
  const card = document.createElement('div')
  card.setAttribute('style', 'position-anchor: --dsh-hover-card-r1;')
  card.setAttribute('role', 'button')
  card.getBoundingClientRect = () => new DOMRect(80, 160, 120, 80)
  portal.append(card)
  document.body.append(portal)
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)

  card.getBoundingClientRect = () => new DOMRect(196, 160, 244, 80)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)

  card.textContent = 'Copied'
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  portal.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})

it.each([['settingsOpen', 'desktop-usage'], ['approvalsOpen', 'my-tasks']])('prepares %s once while capture is pending without presenting early', async (flag, section) => {
  const bounds = { x: 400, y: 130, width: 360, height: 400 }
  let finishCapture
  const capture = vi.fn(() => new Promise(resolve => { finishCapture = resolve }))
  const f = fixture({ capture })
  const prepare = window.dshEnterpriseChat.prepareSettings = vi.fn(async () => {})
  const seat = document.createElement('section')
  seat.dataset.dshNativeSurface = section
  document.body.append(seat)
  await f.change({ settingsSurface: { section, bounds } })
  expect(prepare).not.toHaveBeenCalled()
  await f.change({ [flag]: true })
  await f.change({ settingsSurface: { section, bounds: { ...bounds, width: 390 } } })
  expect(capture).toHaveBeenCalledOnce()
  expect(prepare).toHaveBeenCalledExactlyOnceWith(section)
  expect(f.present.mock.lastCall[0].settings).toBeUndefined()
  finishCapture(undefined); await flush()
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: section, bounds: { width: 390 } })
  expect(prepare).toHaveBeenCalledOnce()
})
it('prepares late-arriving sections during capture and ignores capture after close', async () => {
  let finishCapture
  const f = fixture({ capture: () => new Promise(resolve => { finishCapture = resolve }) })
  const prepare = window.dshEnterpriseChat.prepareSettings = vi.fn(async () => {})
  await f.change({ approvalsOpen: true })
  expect(prepare).not.toHaveBeenCalled()
  for (const section of ['my-tasks', 'notifications']) {
    await f.change({ settingsSurface: { section, bounds: { x: 400, y: 130, width: 360, height: 400 } } })
  }
  expect(prepare.mock.calls).toEqual([['my-tasks'], ['notifications']])
  await f.change({ approvalsOpen: false })
  finishCapture(undefined); await flush()
  expect(f.present.mock.calls.every(([value]) => value.visible && !value.settings)).toBe(true)
})
it('uses the native small tabs for Chat and Work and follows the committed mode', async () => {
  const f = fixture({ initialState: { conversationId: 'new', landing: true, nativeWork: true, workLanding: true } })
  const tabs = document.querySelector('.dshModesHeader [role=tablist]')
  expect(tabs.dataset.size).toBe('sm')
  const [chat, work] = tabs.querySelectorAll('[role=tab]')
  expect(chat.getAttribute('aria-controls')).toBe('dsh-panel-chat')
  expect(work.getAttribute('aria-controls')).toBe('dsh-panel-work')
  expect(tabs.getAttribute('aria-label')).toBe('label')
  expect(document.getElementById('dsh-panel-chat').getAttribute('aria-labelledby')).toBe('dsh-mode-chat')
  expect(document.getElementById('dsh-panel-work').getAttribute('aria-labelledby')).toBe('dsh-mode-work')
  expect(document.getElementById('dsh-panel-chat').getAttribute('role')).toBe('tabpanel')
  expect(document.getElementById('dsh-panel-work').getAttribute('role')).toBe('tabpanel')
  act(() => chat.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  expect(f.choose).toHaveBeenCalledWith('work', undefined)
  expect(document.activeElement).toBe(work)
  expect(chat.getAttribute('aria-selected')).toBe('true')
  await f.change({ mode: 'work' })
  expect(work.getAttribute('aria-selected')).toBe('true')
  expect([chat.tabIndex, work.tabIndex]).toEqual([-1, 0])
  act(() => chat.click())
  expect(f.choose).toHaveBeenLastCalledWith('chat', undefined)
})
it.each(['settingsOpen', 'approvalsOpen'])('keeps the original Chat frame and tabs throughout %s', async flag => {
  const bounds = { x: 400, y: 130, width: 360, height: 400 }
  const capture = vi.fn(async () => ({ dataURL: 'data:image/png;base64,YQ==' }))
  const f = fixture({ capture, initialState: { conversationId: 'new', landing: true } })
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...args) => {
    const node = create(tag, ...args)
    if (tag === 'img') node.decode = async () => {}
    return node
  })
  const tabs = document.querySelector('.dshModesTabs')
  expect(tabs).not.toBeNull()
  const modal = create('div')
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true')
  modal.innerHTML = '<section data-dsh-native-surface="notifications"></section>'
  document.body.append(modal)
  await f.change({ [flag]: true })
  expect(document.querySelector('.dshModesTabs')).toBe(tabs)
  await f.change({ settingsSurface: { section: 'notifications', bounds } })
  await vi.waitFor(() => expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: 'notifications' }))
  const frame = document.querySelector('#dsh-panel-chat [data-dsh-native-frame]')
  expect(frame.style.width).toBe('800px')
  await f.change({ settingsSurface: undefined })
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  expect(document.querySelector('.dshModesTabs')).toBe(tabs)
  expect(document.querySelector('[data-dsh-native-frame]')).toBe(frame)
  expect(capture).toHaveBeenCalledTimes(1)
  modal.remove()
  await f.change({ [flag]: false })
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true })
  expect(frame.isConnected).toBe(false)
  expect(document.querySelector('.dshModesTabs')).toBe(tabs)
})
it.each([['settingsOpen', 'ai-access', 'tooltip'], ['approvalsOpen', 'my-tasks', 'menu']])(
  'backs %s independently of Chat until its overlapping %s surface is restored', async (flag, section, role) => {
    const bounds = { x: 400, y: 130, width: 360, height: 400 }
    const chat = { dataURL: 'data:image/png;base64,YQ==' }
    const settings = { dataURL: 'data:image/png;base64,Yg==' }
    const capture = vi.fn().mockResolvedValueOnce(chat).mockResolvedValueOnce(settings)
    const f = fixture({ capture })
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag, ...args) => {
      const node = create(tag, ...args)
      if (tag === 'img') node.decode = async () => {}
      return node
    })
    const seat = create('section')
    seat.dataset.dshNativeSurface = section
    document.body.append(seat)
    await f.change({ [flag]: true, settingsSurface: { section, bounds } })
    await vi.waitFor(() => expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: section }))
    const background = document.querySelector('#dsh-panel-chat [data-dsh-native-frame]')
    const overlay = create('div')
    overlay.setAttribute('role', role)
    overlay.getBoundingClientRect = () => ({ x: 390, y: 150, width: 90, height: 30 })
    document.body.append(overlay)
    await vi.waitFor(() => expect(f.present.mock.lastCall[0]).toMatchObject({ visible: false, settings: section }))
    expect(seat.querySelector('img').src).toBe(settings.dataURL)
    expect(background.src).toBe(chat.dataURL)
    expect(overlay.hasAttribute('data-dsh-native-overlay-pending')).toBe(false)
    overlay.remove()
    await vi.waitFor(() => expect(seat.querySelector('img')).toBeNull())
    expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: section })
    expect(background.isConnected).toBe(true)
    expect(capture).toHaveBeenCalledTimes(2)

    let finish
    capture.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    document.body.append(overlay)
    await vi.waitFor(() => expect(capture).toHaveBeenCalledTimes(3))
    await f.change({ settingsSurface: undefined })
    finish(settings)
    await flush()
    expect(seat.querySelector('img')).toBeNull()
    expect(f.present.mock.lastCall[0].settings).toBeUndefined()
    expect(overlay.hasAttribute('data-dsh-native-overlay-pending')).toBe(false)
  })
it.each(['settingsOpen', 'approvalsOpen'])('preserves Work landing and non-landing tab visibility for %s', async flag => {
  const f = fixture({ initialState: { mode: 'work', nativeWork: true, workLanding: true } })
  const tabs = document.querySelector('.dshModesTabs')
  expect(tabs).not.toBeNull()
  await f.change({ [flag]: true })
  expect(document.querySelector('.dshModesTabs')).toBe(tabs)
  await f.change({ [flag]: false, workLanding: false })
  await f.change({ [flag]: true })
  expect(document.querySelector('.dshModesTabs')).toBeNull()
})
it('yields to host settings and work pages', async () => {
  const f = fixture()
  await f.change({ settingsOpen: true })
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  await f.change({ settingsOpen: false, mode: 'work', panelOpen: true })
  expect(f.present.mock.lastCall[0].visible).toBe(false)
})
it.each(['my-tasks', 'my-requests', 'notifications'])('shows the native %s page inside the actual approval dialog surface', async section => {
  const f = fixture({ initialState: { mode: 'work', approvalsOpen: true } })
  const client = await readFile('packages/dsh-desktop-enterprise/client.js', 'utf8')
  const RemoteSettings = vm.runInNewContext(
    client.slice(client.indexOf('function remoteLoading('), client.indexOf('// Mirrors src/shared/enterprise-usage.ts')) + '\nRemoteSettings',
    { ...React, h: React.createElement, openAccount: vi.fn(), window, CustomEvent, ResizeObserver: f.context.ResizeObserver }
  )
  Object.assign(window.dshEnterpriseChat, {
    subscribe: () => () => {},
    state: async () => ({ connected: true, settingsProtocolVersion: 1, settingsSection: section, settingsReady: true })
  })
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  document.body.append(dialog)
  const content = createRoot(dialog)
  const published = vi.fn()
  window.addEventListener('dsh-desktop:settings-surface', published)
  try {
    await act(async () => content.render(React.createElement(RemoteSettings, { section, t: key => key })))
    const surface = published.mock.lastCall[0].detail
    expect(surface.section).toBe(section)
    await f.change({ settingsSurface: surface })
    expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: section })
  } finally {
    window.removeEventListener('dsh-desktop:settings-surface', published)
    act(() => content.unmount())
  }
})
it('keeps a remote settings surface visible inside its own modal but yields to a nested confirmation', async () => {
  const f = fixture()
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true')
  modal.innerHTML = '<section data-dsh-native-surface="account"></section>'
  document.body.append(modal)
  await f.change({ settingsOpen: true, settingsSurface: { section: 'account', bounds: { x: 200, y: 48, width: 800, height: 600 } } })
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, settings: 'account' })
  const surface = modal.querySelector('section')
  surface.hidden = true; await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  surface.hidden = false; await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  const confirmation = document.createElement('div')
  confirmation.setAttribute('role', 'dialog'); confirmation.setAttribute('aria-modal', 'true')
  document.body.append(confirmation); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  confirmation.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})
it('releases a menu even if its native screenshot never resolves, and ignores a late frame', async () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let resolveCapture
  const f = fixture({ capture: vi.fn(() => new Promise(resolve => { resolveCapture = resolve })) })
  const menu = document.createElement('div'); menu.setAttribute('role', 'menu')
  document.body.append(menu); await flush()
  expect(menu.hasAttribute('data-dsh-native-overlay-pending')).toBe(true)
  await act(async () => { await vi.advanceTimersByTimeAsync(1501) })
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  expect(menu.hasAttribute('data-dsh-native-overlay-pending')).toBe(false)
  menu.remove(); await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  const count = f.present.mock.calls.length
  resolveCapture({ dataURL: 'data:image/png;base64,late', bounds: {} }); await flush()
  expect(f.present).toHaveBeenCalledTimes(count)
  expect(document.querySelector('[data-dsh-native-frame]')).toBeNull()
})
it.each(['/knowledge', '/knowledge/12', '/channel', '/apps', '/skills', '/capabilities', '/square'])('keeps the macOS drag strip outside the native view on %s', async path => {
  document.documentElement.dataset.platform = 'darwin'
  const f = fixture({ initialState: { path } })
  const panel = document.getElementById('dsh-panel-chat')
  panel.getBoundingClientRect = () => new DOMRect(264, 0, 736, 600)
  const divider = document.createElement('div')
  divider.dataset.side = 'sidebar'
  divider.getBoundingClientRect = () => new DOMRect(260, 0, 8, 600)
  document.body.append(divider)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0].bounds).toEqual({ x: 268, y: 48, width: 732, height: 552 })
  expect(panel.style.getPropertyValue('--dsh-module-chrome-height')).toBe('48px')
  expect(panel.style.getPropertyValue('--dsh-module-drag-left')).toBe('4px')

  divider.remove()
  panel.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600)
  const leading = document.createElement('div')
  leading.dataset.shellLeading = ''
  leading.getBoundingClientRect = () => new DOMRect(88, 11, 64, 28)
  document.body.append(leading)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0].bounds).toEqual({ x: 0, y: 48, width: 1000, height: 552 })
  expect(panel.style.getPropertyValue('--dsh-module-drag-left')).toBe('152px')
  await f.change({ path: '/c/existing' })
  expect(panel.style.getPropertyValue('--dsh-module-chrome-height')).toBe('')
  expect(f.present.mock.lastCall[0].bounds).toEqual({ x: 152, y: 0, width: 848, height: 600 })
})
it('does not add module chrome over the Windows caption', async () => {
  document.documentElement.dataset.platform = 'win32'
  const f = fixture({ initialState: { path: '/knowledge' } })
  const panel = document.getElementById('dsh-panel-chat')
  panel.getBoundingClientRect = () => new DOMRect(200, 32, 800, 600)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0].bounds.y).toBe(32)
  expect(panel.style.getPropertyValue('--dsh-module-chrome-height')).toBe('')
})
it('stabilizes square banner presentation without feeding back its own style mutations', async () => {
  document.documentElement.dataset.platform = 'darwin'
  const f = fixture({ palette: { squareBanner: [20, 30, 40] }, initialState: { path: '/square' } })
  await flush()
  expect(document.getElementById('dsh-panel-chat').style.getPropertyValue('--dsh-square-chrome-fill')).toBe('rgb(20 30 40)')
  const count = f.present.mock.calls.length
  await flush()
  expect(f.present).toHaveBeenCalledTimes(count)
})
it('follows the macOS landing panel when the sidebar collapses with its inner width frozen', async () => {
  document.documentElement.dataset.platform = 'darwin'
  const f = fixture({ initialState: { conversationId: 'new', landing: true } })
  const panel = document.getElementById('dsh-panel-chat')
  let panelBounds = new DOMRect(264, 56, 761, 544)
  panel.getBoundingClientRect = () => panelBounds
  const sidebar = document.createElement('div')
  sidebar.dataset.dshSidebarRoot = ''
  sidebar.getBoundingClientRect = () => new DOMRect(0, 0, 264, 600)
  const divider = document.createElement('div')
  divider.dataset.side = 'sidebar'
  divider.getBoundingClientRect = () => new DOMRect(260, 0, 8, 600)
  document.body.append(sidebar, divider)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, bounds: { x: 268, y: 56, width: 757, height: 544 } })

  // The frame has collapsed its grid track, but the fading sidebar retains its former width.
  divider.remove()
  const leading = document.createElement('div')
  leading.dataset.shellLeading = ''
  leading.getBoundingClientRect = () => new DOMRect(88, 11, 64, 28)
  document.body.append(leading)
  panelBounds = new DOMRect(0, 56, 849, 544)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, bounds: { x: 0, y: 56, width: 849, height: 544 } })

  // A manual reopen at the same narrow width keeps the measured sidebar edge.
  leading.remove()
  panelBounds = new DOMRect(264, 56, 585, 544)
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0]).toMatchObject({ visible: true, bounds: { x: 264, y: 56, width: 585, height: 544 } })
})
it('does not reveal Chat when its host seat is hidden by another page', async () => {
  const f = fixture()
  document.querySelector('.dshModes').hidden = true
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  document.querySelector('.dshModes').hidden = false
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})

it.each(['held', 'in-flight'])('discards the %s subscription backing when the document fails and retries in place', async kind => {
  const frame = { dataURL: 'data:image/png;base64,YQ==', bounds: { x: 200, y: 48, width: 800, height: 600 } }
  let resolveCapture
  const capture = vi.fn(() => kind === 'held' ? Promise.resolve(frame) : new Promise(resolve => { resolveCapture = resolve }))
  const f = fixture({ capture, initialState: { path: '/channel', pageId: 'channel', conversationId: undefined } })
  window.dshEnterpriseChat.retry = vi.fn(async () => {})
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation((tag, ...args) => {
    const node = create(tag, ...args)
    if (tag === 'img') node.decode = async () => {}
    return node
  })
  const tip = create('div')
  tip.setAttribute('role', 'tooltip')
  document.body.append(tip)
  await flush()
  await vi.waitFor(() => expect(capture).toHaveBeenCalled())
  if (kind === 'held') await vi.waitFor(() => expect(document.querySelector('[data-dsh-native-frame]')).not.toBeNull())
  await f.change({ documentFailed: true })
  resolveCapture?.(frame)
  await flush()
  expect(document.querySelector('[data-dsh-native-frame]')).toBeNull()
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  const status = document.querySelector('#dsh-panel-chat .dshChatStatus')
  expect(status.textContent).toContain('documentError')
  expect(status.querySelector('button').textContent).toBe('reloadPage')
  status.querySelector('button').click()
  expect(window.dshEnterpriseChat.retry).toHaveBeenCalledOnce()
  tip.remove(); await flush()
  await f.change({ documentFailed: false })
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  expect(status.querySelector('button')).toBeNull()
})

it.each(['workspace', 'tooltip'])('restores a reloaded page under the previous %s hint without pointer movement', async kind => {
  const f = fixture({ capture: vi.fn(), initialState: { pageId: 'channel', documentFailed: true } })
  const makeHint = () => {
    const hint = document.createElement('div')
    if (kind === 'workspace') {
      hint.setAttribute('style', 'position-anchor: --dsh-hover-card-r1;')
      hint.setAttribute('role', 'button')
    } else hint.setAttribute('role', 'tooltip')
    document.body.append(hint)
    return hint
  }
  const old = makeHint()
  await flush()
  await f.change({ documentFailed: false })
  window.dispatchEvent(new Event('resize'))
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
  expect(getComputedStyle(old).display).toBe('none')
  old.remove()
  const next = makeHint()
  await flush()
  expect(getComputedStyle(next).display).not.toBe('none')
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  next.remove()
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})

it.each(['menu', 'pinned', 'focused'])('preserves a %s overlay when a failed document recovers', async kind => {
  const f = fixture({ capture: vi.fn(), initialState: { documentFailed: true } })
  const el = document.createElement('div')
  el.setAttribute('role', kind === 'menu' ? 'menu' : 'tooltip')
  if (kind === 'pinned') el.dataset.pinned = 'true'
  document.body.append(el)
  if (kind === 'focused') { el.tabIndex = 0; el.focus() }
  await flush()
  await f.change({ documentFailed: false })
  await flush()
  expect(getComputedStyle(el).display).not.toBe('none')
  expect(f.present.mock.lastCall[0].visible).toBe(false)
  el.remove()
  await flush()
  expect(f.present.mock.lastCall[0].visible).toBe(true)
})
