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

async function mount(assignments, list, primitives = {}) {
  const disposers = [], dictionaries = new Map()
  const snapshot = { connected: true, phase: 'ready', epoch: 1, conversationId: 'new', projectScope: 'account', navigation: { entries: [] } }
  const projectState = { epoch: 1, phase: 'ready', connection: 'live', revision: '1', projects: [project], assignments }
  let chatListener, projectListener, collection
  const history = vi.fn(async () => ({ epoch: 1, items: [], hasMore: false }))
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
    IconFolderCloseRegular: icon,
    IconFolderOpenRegular: icon,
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
      bind: ns => key => dictionaries.get(ns).en[key]
    },
    slots: {
      inject(name, fn) { if (name === 'sidebar.workspaces.collection') fn() },
      register(meta, Component) { collection = { Component, props: meta.inject() } }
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
  await act(async () => {
    disposers.push(collection.props.navigation.start())
    root.render(React.createElement(collection.Component, {
      ...collection.props, mode: 'projects', query: '', archivedOnly: false, items: [], projects: () => null
    }))
  })
  return {
    container, history, projectAction,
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

it('renders one submenu chevron and opens the project actions from a sidebar conversation', async () => {
  // jsdom has no layout observer for the real submenu.
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const chat = { id: 'project-chat', title: 'Project conversation', updatedAt: '' }
  const { projectRow } = await mount({ [chat.id]: project.id }, async () => [chat], loadMenuPrimitives())
  await act(async () => projectRow().querySelector('.dshChatProjectToggle').click())
  await act(async () => projectRow().querySelector('.dshCloudHistoryActions').click())

  const move = document.querySelector('.dshCloudHistoryMenu [role=menuitem][aria-haspopup=menu]')
  expect(move?.textContent).toBe('Move to project')
  // The folder is in the leading icon slot. The only top-level SVG is the menu's chevron.
  expect(move.querySelectorAll('svg')).toHaveLength(2)
  expect(move.querySelectorAll(':scope > svg[aria-hidden=true]')).toHaveLength(1)
  await act(async () => move.click())
  expect(move.getAttribute('aria-expanded')).toBe('true')
  expect([...document.querySelectorAll('[role=menu] [role=menuitem]')].map(item => item.textContent))
    .toEqual(expect.arrayContaining(['New project', 'Move out of project']))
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
