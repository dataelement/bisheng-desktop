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
const NAVIGATION_UNPINNED_KEY = 'dsh.sidebar.navigationUnpinned'
const navigationPinStorage = new Map()
Object.defineProperty(window, 'localStorage', {
  configurable: true,
  value: {
    getItem: key => navigationPinStorage.has(key) ? navigationPinStorage.get(key) : null,
    setItem: (key, value) => navigationPinStorage.set(key, String(value)),
    removeItem: key => navigationPinStorage.delete(key)
  }
})
afterEach(() => {
  if (root) act(() => root.unmount())
  root = undefined
  host = undefined
  document.body.replaceChildren()
  delete document.documentElement.dataset.platform
  window.localStorage.removeItem(NAVIGATION_UNPINNED_KEY)
})
function mount({ v2, workFiles = false, panels = [], entries = [{ id: 'knowledge', label: 'Knowledge' }], connected = true, wide = true, activePanelId = 'tools', primitives = {}, t = key => key } = {}) {
  if (root) act(() => root.unmount())
  root = undefined
  host?.remove()
  const state = { mode: 'work', workFiles, connected, epoch: 1, activePanelId, navigation: { entries, v2 } }
  const navigation = { snapshot: () => state, subscribe: () => () => {}, select: vi.fn(), open: vi.fn(), openPage: vi.fn() }
  const selectPanel = vi.fn(), expandSidebar = vi.fn()
  const context = vm.createContext({ React, window, document, CustomEvent,
    Tooltip: ({ children }) => children,
    IconPluginPinwheelOutlineRegular: undefined, IconClockOutlineRegular: undefined, IconSparkleRegular: undefined,
    focusWithoutRing: element => element.focus(),
    // Production MenuItemButton keeps onSelect and replaces any onClick with it.
    MenuItemButton: ({ onSelect, icon, children, current, ...props }) => React.createElement('button', {
      type: 'button', role: 'menuitem', ...props, onClick: onSelect
    }, icon, children),
    Menu: ({ anchor, open, items, children, onSelect, selectedId }) => React.createElement(React.Fragment, null, anchor,
      open && React.createElement('div', { role: 'menu', className: 'dshNavigationMenuList' },
        children ?? (items ?? []).map(item => React.createElement('button', { key: item.id, role: 'menuitem', 'data-id': item.id, disabled: item.disabled, 'aria-current': selectedId === item.id ? 'true' : undefined, onClick: () => onSelect?.(item.id) }, item.label)))),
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
      renderPanelIcon: () => { throw new Error("slot 'sidebar.panellist' is not declared by this entry's children") }, t,
      renderAction: props => React.createElement(NavigationRow, props)
    }))
  }
  const resize = width => act(() => root.render(React.createElement(Sidebar, { width })))
  resize(330)
  const trigger = () => host.querySelector('[data-navigation-id="more"]')
  const open = () => act(() => trigger().click())
  const select = id => act(() => host.querySelector(`[data-id="${id}"]`).click())
  return { navigation, selectPanel, expandSidebar, open, select, resize, trigger, pins: context.navigationPins }
}
const primary = id => host.querySelector(`[data-navigation-id="${id}"]`)
function pinCopy(key, params) {
  const copy = {
    unpinFromSidebar: '从左侧栏取消固定', unpinFromSidebarName: '从侧边栏取消固定{name}',
    pinToSidebar: '固定到左侧栏', pinToSidebarName: '将{name}固定到侧边栏',
    moreNavigation: '更多', plugins: '插件', navigation: '导航'
  }
  let value = copy[key] ?? key
  if (params) for (const [name, replacement] of Object.entries(params)) value = value.replaceAll(`{${name}}`, String(replacement))
  return value
}
it('promotes Plugins and Schedules before More while preserving the remaining routes', () => {
  const { open, select, navigation, selectPanel } = mount({ panels: [
    { id: 'tools', label: 'Tools' }, { id: 'schedules', label: 'Schedules' }, { id: 'market', label: 'Plugin Market' }
  ] })
  const listener = vi.fn()
  window.addEventListener('dsh-desktop:open-settings-section', listener)
  try {
    expect([...host.querySelectorAll('[data-navigation-id]')].map(row => row.dataset.navigationId)).toEqual(['plugins', 'tools', 'schedules', 'market', 'more'])
    const button = primary('more')
    expect(primary('tools').getAttribute('aria-current')).toBe('page')
    expect(button.hasAttribute('aria-current')).toBe(false)
    expect(button.getAttribute('aria-haspopup')).toBe('menu')
    act(() => primary('plugins').click())
    expect(listener.mock.calls[0][0].detail).toEqual({ id: 'plugins' })
    expect(host.querySelector('[role="menu"]')).toBeNull()
    act(() => primary('schedules').click())
    expect(selectPanel).toHaveBeenCalledExactlyOnceWith('schedules')
    act(() => host.querySelector('[data-navigation-pin="market"]').click())
    expect(selectPanel).toHaveBeenCalledOnce()
    open()
    expect([...host.querySelectorAll('[data-id]')].map(row => row.dataset.id)).toEqual(['web:knowledge', 'local:market'])
    expect(host.querySelector('[data-id="local:market"]').hasAttribute('aria-current')).toBe(false)
    select('local:market')
    expect(navigation.select).toHaveBeenCalledWith('work')
    expect(selectPanel).toHaveBeenCalledWith('market')
    open(); select('web:knowledge')
    expect(navigation.openPage).toHaveBeenCalledWith('knowledge')
  } finally { window.removeEventListener('dsh-desktop:open-settings-section', listener) }
})
it('disables More without hiding it and closes the menu if the last item disappears', () => {
  const panels = [{ id: 'schedules', label: 'Schedules' }]
  const { open, resize, trigger } = mount({ connected: false, panels })
  expect([...host.querySelectorAll('[data-navigation-id]')].map(row => row.dataset.navigationId)).toEqual(['plugins', 'schedules', 'more'])
  expect(trigger().disabled).toBe(true)
  open()
  expect(host.querySelector('[role=menu]')).toBeNull()
  const tools = { id: 'tools', label: 'Tools' }
  panels.push(tools); resize(330)
  expect(trigger().disabled).toBe(true)
  act(() => host.querySelector('[data-navigation-pin="tools"]').click())
  expect(trigger().disabled).toBe(false)
  open()
  expect(host.querySelector('[role=menuitem]').textContent).toBe('Tools')
  panels.pop(); resize(330)
  expect(trigger().disabled).toBe(true)
  expect(host.querySelector('[role=menu]')).toBeNull()
  panels.push(tools); resize(330)
  expect(trigger().disabled).toBe(false)
  expect(trigger().getAttribute('aria-expanded')).toBe('false')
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
it.each(['plugins', 'schedules'])('marks the active %s panel on its primary launcher instead of More', id => {
  const { open, selectPanel } = mount({ panels: [{ id, label: id }, { id: 'tools', label: 'Tools' }], activePanelId: id })
  expect(primary(id).getAttribute('aria-current')).toBe('page')
  expect(primary('more').hasAttribute('aria-current')).toBe(false)
  act(() => primary(id).click())
  expect(selectPanel).toHaveBeenCalledExactlyOnceWith(id)
  open()
  expect(host.querySelector(`[data-id="local:${id}"]`)).toBeNull()
})
it('retains accessible narrow navigation when disconnected and omits unavailable schedules', () => {
  const { open, expandSidebar } = mount({ connected: false, wide: false, panels: [{ id: 'tools', label: 'Tools' }] })
  expect(primary('plugins').getAttribute('aria-label')).toBeTruthy()
  expect(primary('schedules')).toBeNull()
  expect(primary('tools').getAttribute('aria-label')).toBe('Tools')
  expect(host.querySelector('[data-navigation-pin]')).toBeNull()
  expect(primary('more').disabled).toBe(true)
  open()
  expect(expandSidebar).not.toHaveBeenCalled()
  expect(host.querySelector('[data-id="local:tools"]')).toBeNull()
  expect(host.querySelector('[data-id="web:knowledge"]')).toBeNull()
})
it('expands a narrow sidebar from More when another entry is already listed', () => {
  const { open, expandSidebar } = mount({ wide: false, panels: [{ id: 'tools', label: 'Tools' }] })
  expect(host.querySelector('[data-navigation-pin]')).toBeNull()
  open()
  expect(expandSidebar).toHaveBeenCalledOnce()
  expect(host.querySelector('[data-id="web:knowledge"]')).not.toBeNull()
  expect(host.querySelector('[data-id="local:tools"]')).toBeNull()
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

it.each([false, true])('retains native primary and third-party menu icons (legacy Plugins panel: %s)', async hasPluginPanel => {
  document.documentElement.dataset.platform = 'darwin'
  const primitives = await loadNativeMenuPrimitives()
  const panels = [
    { id: 'schedules', label: 'Schedules' },
    { id: 'publisher-studio', label: 'Creator Workspace' },
    { id: 'apps', label: 'Research Workspace' }
  ]
  if (hasPluginPanel) panels.unshift({ id: 'plugins', label: 'plugins' })
  const { open, selectPanel } = mount({ entries: [{ id: 'apps', label: 'Apps' }], panels, primitives })
  open()
  const menuList = document.querySelector('.dshNavigationMenuList')
  expect(menuList).not.toBeNull()
  expect(host.contains(menuList)).toBe(false)
  expect(menuList.parentElement).toBe(document.body)
  const rows = [...document.querySelectorAll('.dshNavigationMenuList [data-id]')]
  expect(rows.map(row => row.textContent)).toEqual(['Apps'])
  expect(primary('plugins').querySelector('svg[data-icon] use')?.getAttribute('href')).toBe('#dsw-icon-plugin-pinwheel-outline-regular')
  expect(primary('schedules').querySelector('svg[data-icon] use')?.getAttribute('href')).toBe('#dsw-icon-clock-outline-regular')
  expect(primary('publisher-studio').querySelector('svg[data-icon] use')?.getAttribute('href')).toBe('#dsw-icon-sparkle-regular')
  expect(primary('apps').querySelector('svg[data-icon] use')?.getAttribute('href')).toBe('#dsw-icon-sparkle-regular')
  expect(rows[0].querySelector('svg path')).not.toBeNull()
  act(() => primary('more').click())
  act(() => host.querySelector('[data-navigation-pin="publisher-studio"]').click())
  act(() => host.querySelector('[data-navigation-pin="apps"]').click())
  open()
  const moved = [...document.querySelectorAll('.dshNavigationMenuList [data-id]')]
  expect(moved.map(row => row.textContent)).toEqual(['Apps', 'Creator Workspace', 'Research Workspace'])
  expect(moved.map(row => row.querySelector('svg[data-icon] use')?.getAttribute('href'))).toEqual([
    undefined, '#dsw-icon-sparkle-regular', '#dsw-icon-sparkle-regular'
  ])
  await act(async () => moved[1].click())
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

it('pins a sidebar panel into More and back without opening it', () => {
  const { selectPanel, navigation, pins, open } = mount({
    panels: [{ id: 'tools', label: 'Tools' }, { id: 'schedules', label: 'Schedules' }],
    activePanelId: 'schedules',
    t: pinCopy,
    primitives: {
      Tooltip: ({ label, children, side, align, delayMs }) => React.createElement('span', {
        'data-tooltip': label, 'data-side': side, 'data-align': align, 'data-delay': String(delayMs)
      }, children)
    }
  })
  expect([...host.querySelectorAll('[data-navigation-id]')].map(row => row.dataset.navigationId)).toEqual(['plugins', 'tools', 'schedules', 'more'])
  expect(host.querySelector('[data-navigation-pin="plugins"]')).toBeNull()
  act(() => pins.setPinned('tools', true))
  act(() => pins.setPinned('plugins', false))
  expect(pins.snapshot()).toEqual([])
  const unpin = host.querySelector('[data-navigation-pin="schedules"]')
  expect(unpin.getAttribute('aria-label')).toBe('从侧边栏取消固定Schedules')
  expect(unpin.closest('[data-tooltip]').dataset).toMatchObject({ tooltip: '从左侧栏取消固定', side: 'bottom', align: 'end', delay: '500' })
  act(() => unpin.click())
  expect(selectPanel).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(primary('more'))
  expect(primary('schedules')).toBeNull()
  expect(pins.snapshot()).toEqual(['schedules'])
  act(() => pins.setPinned('schedules', false))
  expect(pins.snapshot()).toEqual(['schedules'])
  open()
  expect([...host.querySelectorAll('[data-id]')].map(row => row.dataset.id)).toEqual(['web:knowledge', 'local:schedules'])
  expect(host.querySelector('[data-id="web:knowledge"]').parentElement.querySelector('[data-navigation-pin]')).toBeNull()
  const pin = host.querySelector('[data-navigation-pin="schedules"]')
  expect(pin.getAttribute('aria-label')).toBe('将Schedules固定到侧边栏')
  expect(pin.closest('[data-tooltip]').dataset).toMatchObject({ tooltip: '固定到左侧栏', side: 'bottom', align: 'end', delay: '500' })
  act(() => pin.click())
  expect(selectPanel).not.toHaveBeenCalled()
  expect(navigation.openPage).not.toHaveBeenCalled()
  expect(host.querySelector('[role=menu]')).toBeNull()
  expect(primary('schedules')).not.toBeNull()
  expect(pins.snapshot()).toEqual([])
})

it('restores the same pin placement after reload', () => {
  const panels = [{ id: 'tools', label: 'Tools' }, { id: 'schedules', label: 'Schedules' }]
  window.localStorage.setItem(NAVIGATION_UNPINNED_KEY, '{')
  const broken = mount({ panels })
  expect(broken.pins.snapshot()).toEqual([])
  expect(primary('schedules')).not.toBeNull()
  window.localStorage.setItem(NAVIGATION_UNPINNED_KEY, JSON.stringify(['plugins', 'schedules', 3]))
  const seeded = mount({ panels })
  expect(seeded.pins.snapshot()).toEqual(['schedules'])
  expect([...host.querySelectorAll('[data-navigation-id]')].map(row => row.dataset.navigationId)).toEqual(['plugins', 'tools', 'more'])
  act(() => host.querySelector('[data-navigation-pin="tools"]').click())
  expect(window.localStorage.getItem(NAVIGATION_UNPINNED_KEY)).toBe(JSON.stringify(['schedules', 'tools']))
  const reloaded = mount({ panels })
  expect(reloaded.pins.snapshot()).toEqual(['schedules', 'tools'])
  expect(primary('tools')).toBeNull()
  expect(primary('schedules')).toBeNull()
  reloaded.open()
  expect([...host.querySelectorAll('[data-id]')].map(row => row.dataset.id)).toEqual(['web:knowledge', 'local:tools', 'local:schedules'])
  act(() => host.querySelector('[data-navigation-pin="schedules"]').click())
  reloaded.open()
  act(() => host.querySelector('[data-navigation-pin="tools"]').click())
  const cleared = mount({ panels })
  expect(cleared.pins.snapshot()).toEqual([])
  expect(primary('tools')).not.toBeNull()
  expect(primary('schedules')).not.toBeNull()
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

it('keeps the workbench switcher on the same gap as the navigation rows', async () => {
  const workbenches = await readFile('packages/dsh-desktop-workbenches/client.js', 'utf8')
  const switcherRule = workbenches.match(/\.dshWbSidebarSwitcher\{([^}]+)\}/)[1]
  expect(switcherRule).toContain('margin:0 2px 8px')
  const navigationRule = source.match(/\.dshPrimaryNavigation\{([^}]+)\}/)[1]
  const navigationGap = navigationRule.match(/gap:([^;]+)/)[1]
  const alignRule = source.match(/\[data-dsh-sidebar-quick-switcher\] \.dshWbSidebarSwitcher\{([^}]+)\}/)[1]
  expect(alignRule).toBe(`margin-bottom:${navigationGap}`)
  const style = document.createElement('style')
  style.textContent = `.dshWbSidebarSwitcher{${switcherRule}}.dshPrimaryNavigation{${navigationRule}}[data-dsh-sidebar-quick-switcher] .dshWbSidebarSwitcher{${alignRule}}`
  document.head.append(style)
  const switcher = document.createElement('nav')
  switcher.className = 'dshWbSidebarSwitcher'
  const seat = document.createElement('div')
  seat.dataset.dshSidebarQuickSwitcher = ''
  const anchor = document.createElement('div')
  anchor.dataset.slot = 'sidebar.quickSwitcher'
  anchor.style.display = 'contents'
  anchor.append(switcher)
  seat.append(anchor)
  const navigation = document.createElement('nav')
  navigation.className = 'dshPrimaryNavigation'
  document.body.append(seat, navigation)
  expect(getComputedStyle(switcher).marginBottom).toBe(navigationGap)
  expect(getComputedStyle(switcher).marginLeft).toBe('2px')
  style.remove()
  seat.remove()
  navigation.remove()
})

it('exposes Library and the granted Knowledge entry side by side without duplicating More actions', () => {
  const { open, selectPanel, navigation } = mount({ workFiles: true,
    panels: [{ id: 'enterprise-work-files', label: 'Library' }, { id: 'tools', label: 'Tools' }],
    entries: [{ id: 'knowledge', label: 'Knowledge' }, { id: 'apps', label: 'Apps' }]
  })
  const links = [...host.querySelectorAll('[data-navigation-id]')]
  expect(links.map(b => b.dataset.navigationId)).toEqual(['library', 'knowledge', 'plugins', 'tools', 'more'])
  act(() => links[0].click())
  expect(selectPanel).toHaveBeenCalledWith('enterprise-work-files')
  act(() => links[1].click())
  expect(navigation.openPage).toHaveBeenCalledWith('knowledge')
  open()
  expect(host.querySelector('[data-id="web:apps"]')).toBeTruthy()
  expect(host.querySelector('[data-id="web:knowledge"]')).toBeNull()
  expect(host.querySelector('[data-id="local:enterprise-work-files"]')).toBeNull()
})

it.each([true,false])('does not invent a missing Knowledge grant, connected=%s', connected => {
  mount({ workFiles: true, connected, entries: [], wide: false })
  expect(!!host.querySelector('[data-navigation-id="library"]')).toBe(connected)
  expect(host.querySelector('[data-navigation-id="knowledge"]')).toBeNull()
})
it('uses the V2 order and delegates customization even when More is empty', () => {
  const { navigation, open, select } = mount({ workFiles: true, v2: { state: 'ready' },
    entries: [{ id: 'external_x', primary: true, label: '订单跟踪', icon: 'globe' }, { id: 'knowledge', primary: true, label: '空间' }] })
  act(() => primary('external_x').click())
  expect(navigation.openPage).toHaveBeenCalledWith('external_x')
  expect(host.querySelectorAll('[data-navigation-id="knowledge"]')).toHaveLength(1)
  open()
  expect(host.querySelectorAll('[role=menuitem]')).toHaveLength(1)
  select('web:customizeSidebar')
  expect(navigation.openPage).toHaveBeenLastCalledWith('customizeSidebar')
})
it('shows the application route for an ungranted square in More', () => {
  const { navigation, open, select } = mount({ v2: { state: 'ready' }, entries: [{ id: 'square', primary: false, apply: true, label: '广场' }] })
  open()
  expect(host.querySelector('[data-id="web:square"]').textContent).toContain('applyNavigation')
  select('web:square')
  expect(navigation.openPage).toHaveBeenCalledWith('square')
})


it('distinguishes applications in progress from requests while preserving the platform routes', () => {
  const { open, select, navigation } = mount({ v2: { state: 'ready', homeAccess: 'apply', homePending: true }, entries: [
    { id: 'square', primary: true, label: '发现广场', apply: true, pending: true },
    { id: 'channel', primary: false, label: '订阅', apply: true },
    { id: 'apps', primary: true, label: '应用' }
  ] })
  expect(primary('homeRequest').querySelector('.dshNavigationBadge').textContent).toBe('pendingNavigation')
  act(() => primary('homeRequest').click())
  expect(navigation.open).toHaveBeenCalledWith('new')
  expect(primary('square').querySelector('.dshNavigationBadge').textContent).toBe('pendingNavigation')
  expect(primary('apps').querySelector('.dshNavigationBadge')).toBeNull()
  open()
  expect(host.querySelector('.dshNavigationMenuHeading').textContent).toBe('moreEntries')
  expect(host.querySelector('[data-id="web:channel"] .dshNavigationBadge').textContent).toBe('applyNavigation')
  expect(host.querySelector('.dshNavigationMenuEmpty')).toBeNull()
  select('web:channel')
  expect(navigation.openPage).toHaveBeenCalledWith('channel')
})

it('keeps customization last with the real menu when no entries remain in More', async () => {
  const { open } = mount({ v2: { state: 'ready', homeAccess: 'hidden' }, entries: [], primitives: await loadNativeMenuPrimitives() })
  expect(primary('homeRequest')).toBeNull()
  open()
  const list = document.querySelector('.dshNavigationMenuList')
  expect(list.querySelector('.dshNavigationMenuEmpty').textContent).toBe('noMoreEntries')
  expect(list.querySelectorAll('[role="menuitem"]')).toHaveLength(1)
  expect(list.querySelector('.dshNavigationCustomize button').dataset.id).toBe('web:customizeSidebar')
})

it('uses distinct packaged app artwork unless a navigation icon was selected', () => {
  mount({ v2: { state: 'ready' }, entries: [
    { id: 'external_order', kind: 'external', primary: true, label: 'Order' },
    { id: 'hosted_buy', kind: 'hosted', primary: true, label: 'Buy' },
    { id: 'external_custom', kind: 'external', primary: true, label: 'Custom', icon: 'chart' }
  ] })
  const external = primary('external_order').querySelector('img').src
  const hosted = primary('hosted_buy').querySelector('img').src
  expect(external).toMatch(/^data:image\/svg\+xml/)
  expect(hosted).toMatch(/^data:image\/svg\+xml/)
  expect(hosted).not.toBe(external)
  expect(primary('external_custom').querySelector('svg')).not.toBeNull()
  expect(primary('external_custom').querySelector('img')).toBeNull()
})

it('edits inline without leaving the active app, handles retry and requires confirmation for reset', async () => {
  const editSidebar = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  window.dshEnterpriseChat = { editSidebar }
  const scope = { tenantId: '4', userId: '51', revision: 'r' }
  try {
    const { open, select, navigation } = mount({ v2: { ...scope, state: 'ready', inlineEditor: true },
      entries: [{ id: 'apps', label: 'Apps', primary: true }, { id: 'square', label: 'Square', primary: false }] })
    open()
    select('web:customizeSidebar')
    expect(navigation.openPage).not.toHaveBeenCalled()
    const panel = host.querySelector('[role=dialog]')
    expect(panel.querySelector('[role=checkbox]')).toBeNull()
    expect(panel.querySelector('[role=separator]').textContent).toBe('moreNavigation')
    const arrow = (id, key) => act(async () => panel.querySelector('[data-entry="' + id + '"]').dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true })))
    await arrow('apps', 'ArrowDown')
    expect(editSidebar).toHaveBeenCalledWith({ ...scope, action: 'move', id: 'apps', group: 'more', index: 0 })
    await act(async () => panel.querySelector('[role=alert] button').click())
    expect(panel.querySelector('[role=alert]')).toBeNull()
    await arrow('square', 'ArrowUp')
    expect(editSidebar).toHaveBeenLastCalledWith({ ...scope, action: 'move', id: 'square', group: 'sidebar', index: 1 })
    act(() => panel.querySelector('footer button').click())
    expect(editSidebar).toHaveBeenCalledTimes(3)
    await act(async () => panel.querySelector('footer button:last-child').click())
    expect(editSidebar).toHaveBeenLastCalledWith({ ...scope, action: 'reset' })
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(host.querySelector('[role=dialog]')).toBeNull()
  } finally {
    delete window.dshEnterpriseChat
    vi.unstubAllGlobals()
  }
})

it('drops an entire row across More and permits dropping into an empty group', async () => {
  const editSidebar = vi.fn().mockResolvedValue(true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  window.dshEnterpriseChat = { editSidebar }
  const scope = { tenantId: '4', userId: '51', revision: 'r' }
  try {
    const { open, select } = mount({ v2: { ...scope, state: 'ready', inlineEditor: true },
      entries: [{ id: 'apps', label: 'Apps', primary: true }, { id: 'square', label: 'Square', primary: true }] })
    open()
    select('web:customizeSidebar')
    const source = host.querySelector('[data-entry=apps]')
    expect(source.draggable).toBe(true)
    const transfer = { setData: vi.fn() }
    const fireDrag = (el, type) => act(async () => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: 10 })
      Object.defineProperty(event, 'dataTransfer', { value: transfer })
      el.dispatchEvent(event)
    })
    for (const [selector, group, index] of [['[data-empty=more]', 'more', 0], ['[data-entry=square]', 'sidebar', 1]]) {
      const target = host.querySelector(selector)
      await fireDrag(source, 'dragstart')
      await fireDrag(target, 'dragover')
      expect(target.hasAttribute('data-drop')).toBe(true)
      await fireDrag(target, 'drop')
      expect(editSidebar).toHaveBeenLastCalledWith({ ...scope, action: 'move', id: 'apps', group, index })
    }
  } finally {
    delete window.dshEnterpriseChat
    vi.unstubAllGlobals()
  }
})
