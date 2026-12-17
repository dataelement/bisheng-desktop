// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkUi } from '../packages/dsh-desktop-enterprise/work-ui-client.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const project = { id: 'project-a', name: 'Research' }
let cleanup

afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
  try { window.localStorage?.clear() }
  catch { /* Node leaves page storage disabled unless a storage file is configured. Each mount keeps its own section state. */ }
  vi.unstubAllGlobals()
})

function loadMenuPrimitives() {
  const require = createRequire(import.meta.url)
  const chunks = new Map()
  let primitives
  const loader = { load({ chunk, factory }) {
    const exports = factory(name => chunks.get(name) ?? (name === '@deepseek-ai/dsh-client-store' ? {} : require(name)))
    if (chunk) chunks.set(`./${chunk}`, exports)
    else primitives = exports
  } }
  const bundle = require.resolve('@deepseek-ai/dsh-client-ui-primitives/client')
  new Function('__ModuleLoader__', readFileSync(bundle, 'utf8').replaceAll('window.__ModuleLoader__.load(', '__ModuleLoader__.load('))(loader)
  return primitives
}

async function mount(assignments, list, { cloudItems = [], primitives = {}, language = 'en' } = {}) {
  const disposers = [], dictionaries = new Map()
  const snapshot = { connected: true, phase: 'ready', epoch: 1, conversationId: 'new', projectScope: 'account', navigation: { entries: [] } }
  const projectState = { epoch: 1, phase: 'ready', connection: 'live', revision: '1', projects: [project], assignments }
  let chatListener, projectListener
  const slots = new Map()
  const history = vi.fn(async () => ({ epoch: 1, items: cloudItems, hasMore: false }))
  const projectAction = vi.fn(async () => ({}))
  window.dshEnterpriseChat = {
    state: async () => snapshot,
    subscribe: listener => { chatListener = listener; return () => { chatListener = undefined } },
    onProjectsChanged: listener => { projectListener = listener; return () => { projectListener = undefined } },
    history,
    projectAction,
    projectsState: async () => ({ ...projectState }),
    projectConversations: async () => ({ epoch: 1, revision: projectState.revision, items: await list(), nextCursor: null })
  }

  const icon = () => null
  createWorkUi(React, {

    Menu: function TestMenu({ anchor, open, items, onSelect }) {
      const [active, setActive] = React.useState(null)
      return React.createElement(React.Fragment, null, anchor, open && items.map(item =>
        React.createElement(React.Fragment, { key: item.id },
          React.createElement('button', { onClick: () => item.submenu ? setActive(item.id) : onSelect(item.id) }, item.icon, item.label),
          active === item.id && item.submenu.map(child => React.createElement('button', {
            key: child.id, onClick: () => { setActive(null); onSelect(child.id) }
          }, child.icon, child.label)))))
    },

    StateDot: ({ state }) => React.createElement('svg', { 'data-state': state }),
    MenuItemButton: ({ children }) => React.createElement('button', null, children),
    IconChevronRightOutlineRegular: icon,
    IconEditOutlineRegular: icon,
    IconEllipsisOutlineRegular: icon,
    IconFolderCloseRegular: () => React.createElement('svg', { 'data-icon': 'folder-closed' }),
    IconFolderOpenRegular: () => React.createElement('svg', { 'data-icon': 'folder-open' }),
    IconNewChatOutlineRegular: icon,
    IconPlusOutlineRegular: icon,
    IconTrashOutlineRegular: icon,
    IconTriangleRightFillRegular: icon,
    ...primitives,
    HoverCard: ({ anchor }) => anchor

  }).apply({
    uiWorkspace: { registerNavigationHandler: () => () => {} },
    sessions: { list: { getSnapshot: () => ({ phase: 'ready', byId: {} }), subscribe: () => () => {} } },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} } },
    inject() {},
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    locale: {
      register(ns, copy) { dictionaries.set(ns, copy) },
      bind: ns => key => dictionaries.get(ns)[language][key]
    },
    slots: {
      inject(name, fn) { if (['sidebar.workspaces.collection', 'sidebar.workspaces.title'].includes(name)) fn() },
      register(meta, Component) { slots.set(meta.name, { Component, props: meta.inject() }) }
    }
  })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  cleanup = async () => {
    await act(async () => root.unmount())
    disposers.reverse().forEach(dispose => dispose())
    container.remove()
    delete window.dshEnterpriseChat
  }
  const collection = slots.get('sidebar.workspaces.collection')
  const title = slots.get('sidebar.workspaces.title')
  const render = props => act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(title.Component, { ...title.props, flat: props?.mode === 'all' }),
    React.createElement(collection.Component, {
      ...collection.props, mode: 'projects', query: '', archivedOnly: false, items: [], projects: () => null, ...props
    }))))
  await act(async () => { disposers.push(collection.props.navigation.start()) })
  await render()
  return {
    container, history, projectAction, render,
    projectRow: () => container.querySelector('[data-chat-project="project-a"]'),
    async publishMembership(id) {
      projectState.revision = '2'
      projectState.assignments = { ...projectState.assignments, [id]: project.id }
      await act(async () => projectListener({ ...projectState }))
    },
    async showRunning(id) {
      await act(async () => chatListener({ ...snapshot, conversationId: id, running: [id] }))
    }
  }
}

it.each([
  ['en', 'Rename', 'Move to project', 'New project', 'Move out of project'],
  ['zh', '重命名', '移入项目', '新建项目', '移出项目']
])('renders localized conversation actions and one submenu chevron (%s)', async (language, rename, moveLabel, create, remove) => {
  // jsdom has no layout observer for the real submenu.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const chat = { id: 'project-chat', title: 'Project conversation', updatedAt: '' }
  const { projectRow } = await mount({ [chat.id]: project.id }, async () => [chat], { primitives: loadMenuPrimitives(), language })
  await act(async () => projectRow().querySelector('.dshChatProjectToggle').click())
  await act(async () => projectRow().querySelector('.dshCloudHistoryActions').click())

  const move = document.querySelector('.dshCloudHistoryMenu [role=menuitem][aria-haspopup=menu]')
  expect(document.querySelector('.dshCloudHistoryMenu [role=menuitem]')?.textContent).toBe(rename)
  expect(move?.textContent).toBe(moveLabel)
  // The folder is in the leading icon slot. The only top-level SVG is the menu's chevron.
  expect(move.querySelectorAll('svg')).toHaveLength(2)
  expect(move.querySelectorAll(':scope > svg[aria-hidden=true]')).toHaveLength(1)
  await act(async () => move.click())
  expect(move.getAttribute('aria-expanded')).toBe('true')
  expect([...document.querySelectorAll('[role=menu] [role=menuitem]')].map(item => item.textContent))
    .toEqual(expect.arrayContaining([create, remove]))
})

it.each([
  ['empty', []],
  ['populated', [{ id: 'old-chat', title: 'Old project conversation', updatedAt: '' }]]
])('keeps a %s project stable while its new conversation is running', async (_label, initialItems) => {
  const created = { id: 'created-chat', title: 'Created conversation', updatedAt: '' }
  const assignments = Object.fromEntries(initialItems.map(item => [item.id, project.id]))
  const initial = Promise.withResolvers(), refresh = Promise.withResolvers()
  const list = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValue(refresh.promise)
  const { container, history, projectRow, publishMembership, showRunning } = await mount(assignments, list)

  await act(async () => projectRow().querySelector('.dshChatProjectToggle').click())
  expect(list).toHaveBeenCalledOnce()
  expect(projectRow().querySelector('[role=status]')).toBeNull()
  await act(async () => initial.resolve(initialItems))

  const initialContent = initialItems[0]?.title ?? 'No conversations yet'
  expect(projectRow().textContent).toContain(initialContent)
  await publishMembership(created.id)
  expect(list).toHaveBeenCalledTimes(2)
  expect(projectRow().querySelector('[role=status]')).toBeNull()
  expect(projectRow().textContent).toContain(initialContent)

  history.mockResolvedValue({ epoch: 1, items: [created], hasMore: false })
  await showRunning(created.id)
  const createdRow = '[data-history-kind=chat][aria-label="Created conversation"]'
  expect(projectRow().querySelector(createdRow)?.querySelector('[data-state=ongoing]')).toBeTruthy()
  expect(container.querySelectorAll(createdRow)).toHaveLength(1)
  expect(projectRow().textContent).not.toContain('No conversations yet')

  await act(async () => refresh.resolve([created, ...initialItems]))
  expect(projectRow().querySelector(createdRow)).not.toBeNull()
  expect(container.querySelectorAll(createdRow)).toHaveLength(1)
})

it('shows a decorative return icon for the move-out action and clears the project assignment when selected', async () => {
  const chat = { id: 'project-chat', title: 'Project conversation', updatedAt: '' }
  const { container, projectRow, projectAction } = await mount({ [chat.id]: project.id }, async () => [chat])
  await act(async () => projectRow().querySelector('.dshChatProjectToggle').click())
  await act(async () => projectRow().querySelector('.dshCloudHistoryActions').click())
  const button = label => [...container.querySelectorAll('button')].find(node => node.textContent === label)
  await act(async () => button('Move to project').click())
  const moveOut = button('Move out of project')
  expect(moveOut?.firstElementChild?.matches('svg[aria-hidden="true"]')).toBe(true)
  await act(async () => moveOut.click())
  expect(projectAction).toHaveBeenCalledExactlyOnceWith({ operation: 'assign', chat_id: chat.id, project_id: null }, 1)
  expect(button('Move out of project')).toBeUndefined()
})

it('keeps local sessions in Workspaces / Ungrouped when the host removes their project', async () => {
  const cloud = { id: 'cloud-chat', title: 'Ordinary cloud chat', updatedAt: '' }
  const { container, render } = await mount({}, async () => [], { cloudItems: [cloud] })
  const open = vi.fn()
  const session = { id: 'work-session', updatedAt: 0, render: () => React.createElement('button', { onClick: open }, 'Local session') }
  const localRow = '[data-history-kind=work]'
  const bucket = () => container.querySelector('section[aria-label=Ungrouped]')
  const conversations = () => container.querySelector('section[aria-label=Conversations]')

  await render({ projects: active => React.createElement('div', { 'data-test-workspace': '' }, session.render(active)) })
  expect(container.querySelector('[data-test-workspace]').textContent).toBe('Local session')
  expect(bucket()).toBeNull()

  // The grouped host slot now supplies the same session via its ungrouped items.
  await render({ items: [session], projects: () => React.createElement('div', { 'data-test-workspace': '' }, 'Other workspace') })
  expect(container.querySelectorAll('[data-test-workspace]')).toHaveLength(1)
  expect(bucket().previousElementSibling.textContent).toBe('Other workspace')
  expect(bucket().querySelector(localRow).textContent).toBe('Local session')
  expect(conversations().querySelector(localRow)).toBeNull()
  expect(conversations().querySelector('[aria-label="Ordinary cloud chat"]')).not.toBeNull()
  const toggle = bucket().querySelector('button[aria-controls]')
  const rows = document.getElementById(toggle.getAttribute('aria-controls'))
  expect(toggle.textContent).toBe('Ungrouped')
  expect(bucket().querySelector('[aria-haspopup=menu]')).toBeNull()
  expect(toggle.querySelector('[data-icon=folder-closed]')).not.toBeNull()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(rows.hidden).toBe(true)
  await act(async () => toggle.click())
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(toggle.querySelector('[data-icon=folder-open]')).not.toBeNull()
  expect(rows.hidden).toBe(false)
  const ungroupedList = bucket().querySelector('.dshRecentHistoryRows')
  const historyList = conversations().querySelector('.dshRecentHistoryRows')
  expect(window.getComputedStyle(ungroupedList).paddingInlineStart)
    .toBe(window.getComputedStyle(historyList).paddingInlineStart)
  await act(async () => bucket().querySelector(`${localRow} button`).click())
  expect(open).toHaveBeenCalledOnce()
  await act(async () => toggle.click())
  expect(rows.hidden).toBe(true)

  const workspaceToggle = [...container.querySelectorAll('button')].find(button => button.textContent === 'Workspaces')
  await act(async () => workspaceToggle.click())
  expect(bucket()).toBeNull()
  expect(conversations().querySelector(localRow)).toBeNull()
  await act(async () => workspaceToggle.click())
  expect(bucket().querySelector(localRow)).not.toBeNull()
})

it.each([['all', ''], ['search', 'Local session']])('keeps local session rows in %s mode', async (mode, query) => {
  const { container, render } = await mount({}, async () => [])
  const session = { id: 'work-session', updatedAt: 0, render: () => 'Local session' }
  await render({ mode, query, items: [session] })
  expect(container.querySelector('section[aria-label=Ungrouped]')).toBeNull()
  expect(container.querySelector('.dshRecentHistory [data-history-kind=work]').textContent).toBe('Local session')
})

it('renders archived ungrouped rows supplied by the host in archived-only mode', async () => {
  const { container, render } = await mount({}, async () => [], {
    cloudItems: [{ id: 'cloud-chat', title: 'Ordinary cloud chat', updatedAt: '' }]
  })
  const archived = { id: 'archived-work', updatedAt: 0, render: () => 'Archived local session' }
  await render({ archivedOnly: true, items: [archived] })
  expect(container.querySelector('[aria-label=Ungrouped] [data-history-kind=work]').textContent).toBe('Archived local session')
  expect(container.querySelector('[data-history-kind=chat]')).toBeNull()
})
