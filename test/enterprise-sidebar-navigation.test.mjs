// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { shippedFixture } from './enterprise-harness-fixture.mjs'
import * as jsxRuntime from 'react/jsx-runtime'
import { createPortal } from 'react-dom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
const source = await readFile('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
let root
let host
globalThis.IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  if (root) act(() => root.unmount())
  root = undefined
  document.body.replaceChildren()
  delete document.documentElement.dataset.platform
})
function mount({ panels = [], entries = [{ id: 'knowledge', label: 'Knowledge' }], connected = true, wide = true, primitives = {} } = {}) {
  const state = { mode: 'work', connected, epoch: 1, activePanelId: 'tools', navigation: { entries } }
  const navigation = { snapshot: () => state, subscribe: () => () => {}, select: vi.fn(), openPage: vi.fn() }
  const selectPanel = vi.fn(), expandSidebar = vi.fn()
  const context = vm.createContext({ React, window, document, CustomEvent,
    Tooltip: ({ children }) => children,
    IconPluginPinwheelOutlineRegular: undefined, IconClockOutlineRegular: undefined,
    Menu: ({ anchor, open, items, onSelect, selectedId }) => React.createElement(React.Fragment, null, anchor,
      open && React.createElement('div', { role: 'menu' }, ...items.map(item => React.createElement('button', { key: item.id, role: 'menuitem', 'data-id': item.id, 'aria-current': selectedId === item.id, onClick: () => onSelect(item.id) }, item.label)))),
    ...primitives })
  vm.runInContext(source.slice(source.indexOf('const NAV_ICON_PATHS ='), source.indexOf('function PrimaryNavigation(')), context)
  vm.runInContext(source.slice(source.indexOf('function PrimaryNavigation('), source.indexOf('function installDesktopModes(')), context)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  function Sidebar({ width }) {
    // The Harness sidebar defines this component inside its width-dependent render.
    function NavigationRow({ id, label, icon, onClick }) {
      return React.createElement('button', { 'data-navigation-id': id, onClick }, icon, label)
    }
    return React.createElement('div', { style: { width } }, React.createElement(context.PrimaryNavigation, {
      wide, panels, navigation, selectPanel, expandSidebar,
      renderPanelIcon: () => { throw new Error("slot 'sidebar.panellist' is not declared by this entry's children") }, t: key => key,
      renderAction: props => React.createElement(NavigationRow, props)
    }))
  }
  const resize = width => act(() => root.render(React.createElement(Sidebar, { width })))
  resize(330)
  const trigger = () => host.querySelector('[data-navigation-id="more"]')
  const open = () => act(() => trigger().click())
  const select = id => act(() => host.querySelector(`[data-id="${id}"]`).click())
  return { navigation, selectPanel, expandSidebar, open, select, resize, trigger }
}
it('keeps Plugins in More when it is no longer a panel, and routes all entries', () => {
  const { open, select, navigation, selectPanel } = mount({ panels: [{ id: 'tools', label: 'Tools' }] })
  const listener = vi.fn()
  window.addEventListener('dsh-desktop:open-settings-section', listener)
  try {
    expect(host.querySelectorAll('[data-navigation-id]')).toHaveLength(1)
    const button = host.querySelector('[data-navigation-id=more]')
    expect(button.getAttribute('aria-current')).toBe('page')
    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    expect(button.querySelector('svg path').getAttribute('d')).toBe('M5 12h.01M12 12h.01M19 12h.01')
    open()
    expect(host.querySelectorAll('[role="menuitem"]')).toHaveLength(3)
    expect(host.querySelector('[data-id="local:tools"]').getAttribute('aria-current')).toBe('true')
    select('settings:plugins')
    expect(listener.mock.calls[0][0].detail).toEqual({ id: 'plugins' })
    expect(host.querySelector('[role="menu"]')).toBeNull()
    open(); select('local:tools')
    expect(navigation.select).toHaveBeenCalledWith('work')
    expect(selectPanel).toHaveBeenCalledWith('tools')
    open(); select('web:knowledge')
    expect(navigation.openPage).toHaveBeenCalledWith('knowledge')
  } finally { window.removeEventListener('dsh-desktop:open-settings-section', listener) }
})
it('preserves the More trigger and its focus while the sidebar width changes', () => {
  const { trigger, open, select, resize, navigation } = mount()
  const button = trigger()
  button.focus()

  resize(331)
  expect(trigger()).toBe(button)
  expect(document.activeElement).toBe(button)
  expect(button.getAttribute('aria-expanded')).toBe('false')

  open()
  resize(332)
  expect(trigger()).toBe(button)
  expect(button.getAttribute('aria-expanded')).toBe('true')
  expect(host.querySelector('[role="menu"]')).not.toBeNull()
  select('web:knowledge')
  expect(navigation.openPage).toHaveBeenCalledWith('knowledge')
  expect(button.getAttribute('aria-expanded')).toBe('false')
})
it('preserves one legacy Plugins panel entry in More', () => {
  const { open, select, selectPanel } = mount({ panels: [{ id: 'plugins', label: 'Plugins' }], connected: false })
  open()
  expect(host.querySelectorAll('[role="menuitem"]')).toHaveLength(1)
  select('local:plugins')
  expect(selectPanel).toHaveBeenCalledWith('plugins')
})
it('keeps More accessible without an account or panels and expands the narrow sidebar', () => {
  const { open, expandSidebar } = mount({ connected: false, wide: false })
  open()
  expect(expandSidebar).toHaveBeenCalledOnce()
  expect(host.querySelector('[data-id="settings:plugins"]')).not.toBeNull()
  expect(host.querySelector('[data-id="web:knowledge"]')).toBeNull()
})
it('allows the account settings bridge to open the Plugins section', async () => {
  const client = await readFile('packages/dsh-desktop-enterprise/client.js', 'utf8')
  const start = client.indexOf('const openSection = useCallback(id => {')
  const body = client.slice(start + 'const openSection = useCallback(id => {'.length, client.indexOf('}, [openSettingsSection', start))
  const openSettingsSection = vi.fn()
  vm.runInNewContext(`(id => {${body}})('plugins')`, { openSettingsSection, openSettings: vi.fn(), setMenuOpen: vi.fn(), setApprovalsOpen: vi.fn() })
  expect(openSettingsSection).toHaveBeenCalledWith('plugins')
})

async function loadNativeMenuPrimitives() {
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const primitives = await readFile('node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js', 'utf8')
  const context = vm.createContext({ react: React, react_jsx_runtime: jsxRuntime, react_dom: { createPortal },
    window, document, navigator, Element, HTMLElement, HTMLButtonElement, Node, MutationObserver, getComputedStyle, queueMicrotask, setTimeout, clearTimeout,
    clsx: (...args) => args.filter(Boolean).join(' ') })
  const primitiveNames = ['Menu', 'Tooltip', 'IconPluginPinwheelOutlineRegular', 'IconClockOutlineRegular', 'IconSparkleRegular']
  vm.runInContext(shippedFixture(primitives).declarations(...primitiveNames), context)
  return vm.runInContext(`({ ${primitiveNames.join(', ')} })`, context)
}

it('renders the five BiSheng menu glyphs with theme-aware outline and fill', async () => {
  const ids = ['knowledge', 'channel', 'apps', 'skills', 'square']
  const { open } = mount({ entries: ids.map(id => ({ id, label: id })), primitives: await loadNativeMenuPrimitives() })
  open()
  const icons = [...document.querySelectorAll('.dshNavigationMenuList [role="menuitem"]')].slice(0, 5).map(row => row.querySelector('svg'))
  expect(icons.map(icon => icon.querySelectorAll('path').length)).toEqual([3, 3, 6, 8, 5])
  expect(icons.every(icon => icon.getAttribute('stroke') === 'currentColor' && icon.getAttribute('stroke-width') === '2')).toBe(true)
  expect(icons[2].querySelectorAll('path[fill="currentColor"][stroke="none"]')).toHaveLength(3)
})

it.each([false, true])('renders native and third-party panel icons in More (legacy Plugins panel: %s)', async hasPluginPanel => {
  const primitives = await loadNativeMenuPrimitives()
  const panels = [
    { id: 'schedules', label: 'Schedules' },
    { id: 'publisher-studio', label: 'Creator Workspace' },
    { id: 'apps', label: 'Research Workspace' }
  ]
  if (hasPluginPanel) panels.unshift({ id: 'plugins', label: 'plugins' })
  const { open, selectPanel } = mount({ entries: [{ id: 'apps', label: 'Apps' }], panels, primitives })
  open()
  const rows = [...document.querySelectorAll('.dshNavigationMenuList [role="menuitem"]')]
  expect(rows.map(row => row.textContent)).toEqual(['Apps', 'plugins', 'Schedules', 'Creator Workspace', 'Research Workspace'])
  expect(rows[0].querySelector('svg path')).not.toBeNull()
  expect(rows.map(row => row.querySelector('svg[data-icon] use')?.getAttribute('href'))).toEqual([
    undefined, '#dsw-icon-plugin-pinwheel-outline-regular', '#dsw-icon-clock-outline-regular',
    '#dsw-icon-sparkle-regular', '#dsw-icon-sparkle-regular'
  ])
  await act(async () => rows[3].click())
  expect(selectPanel).toHaveBeenCalledExactlyOnceWith('publisher-studio')
})

it.each(['darwin', 'win32'])('keeps More usable with its platform-specific menu placement (%s)', async platform => {
  document.documentElement.dataset.platform = platform
  const { open, trigger, navigation } = mount({ primitives: await loadNativeMenuPrimitives() })
  open()
  const list = document.querySelector('.dshNavigationMenuList')
  const anchor = trigger().closest('.dshNavigationMenu')
  // On macOS the popup must escape the sidebar's backdrop root for the native blur to work.
  expect(list.parentElement).toBe(platform === 'darwin' ? document.body : anchor)
  expect(list.getAttribute('data-anchor-side')).toBe(platform === 'darwin' ? 'bottom' : null)

  const firstItem = list.querySelector('[role=menuitem]')
  expect(document.activeElement).toBe(firstItem)
  await act(async () => firstItem.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('.dshNavigationMenuList')).toBeNull()
  expect(document.activeElement).toBe(trigger())

  open()
  await act(async () => document.querySelector('.dshNavigationMenuList [role=menuitem]').click())
  expect(navigation.openPage).toHaveBeenCalledWith('knowledge')
  expect(document.querySelector('.dshNavigationMenuList')).toBeNull()
})

it('places the More launcher in the shipped navigation grid seat rather than the gutter', async () => {
  const sidebar = await readFile('node_modules/@deepseek-ai/dsh-client-ui-sidebar/lib/client.js', 'utf8')
  const panelListClass = sidebar.match(/"panelList":`([^`]+)`/)[1]
  const nativeRule = sidebar.match(new RegExp('\\.' + panelListClass + '\\{([^}]+)\\}'))[1]
  const nativeSeat = nativeRule.match(/grid-area:([^;]+)/)[1]
  const enterpriseRule = source.match(/\.dshPrimaryNavigation\{([^}]+)\}/)[1]
  expect(enterpriseRule).toContain(`grid-area:${nativeSeat};`)
  expect(enterpriseRule).toContain('min-width:0;')
})
