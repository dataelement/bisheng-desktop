// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
const source = readFileSync('packages/dsh-desktop-enterprise/work-ui-client.js', 'utf8')
const componentSource = source.slice(source.indexOf('function WorkKnowledgeAccess('), source.indexOf('function installWorkCompletionNotifications('))
const workResourceRequest = vi.fn()
const MenuSurface = React.forwardRef(({ children, compact, phase, ...props }, ref) => React.createElement('div', { ...props, ref }, children))
const Icon = ({ size, ...props }) => React.createElement('svg', { width: size, height: size, ...props })
const useAnchoredMaxHeight = (_ref, cap) => cap
const { WorkKnowledgeAccess, WorkKnowledgePicker, installWorkResources } = new Function(
  'React', 'MenuSurface', 'useAnchoredMaxHeight', 'Button', 'IconCheckOutlineRegular', 'workResourceRequest',
  'createWorkKnowledgeComposer', 'RESOURCE_NS', 'MAX_WORK_KNOWLEDGE_SPACES',
  `${componentSource}; return { WorkKnowledgeAccess, WorkKnowledgePicker, installWorkResources }`
)(React, MenuSurface, useAnchoredMaxHeight, 'button', Icon, workResourceRequest, () => ({
  read: () => [], prepare() {}, refresh: async () => (await workResourceRequest()).spaces, state: () => ({ subscribe: () => () => {} })
}), 'test-resources', 50)
let root, container
const panel = () => container.querySelector('[role=region][aria-label=selectKnowledge]')
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  root = undefined
  container?.remove()
  vi.useRealTimers()
})

async function mount({ catalog = [], initialSpaces = [{ id: 7, name: 'Policy' }], restoreError } = {}) {
  vi.useFakeTimers()
  workResourceRequest.mockReset().mockResolvedValue({ spaces: catalog })
  if (restoreError) workResourceRequest.mockRejectedValueOnce(restoreError)
  let phase = 'plain', spaces = initialSpaces
  const listeners = new Set()
  const state = { getSnapshot: () => ({ phase }), subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) } }
  const knowledge = {
    state: () => state, read: () => spaces, refresh: vi.fn(async () => (await workResourceRequest()).spaces),
    setSelected: vi.fn((_sessionId, space, selected) => {
      const next = spaces.filter(current => current.id !== space.id)
      if (selected) next.push(space)
      spaces = next
      listeners.forEach(listener => listener())
    })
  }
  const controls = new Map()
  const inputActions = { captureInsertion: vi.fn(() => ({ start: 3, end: 3, draftRev: 1 })) }
  const focusComposer = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(React.createElement(React.Fragment, null,
    React.createElement(WorkKnowledgeAccess, { sessionId: 'one', knowledge }),
    React.createElement(WorkKnowledgePicker, { sessionId: 'one', controls, t: key => key, inputActions, knowledge, focusComposer })
  )))
  const open = () => act(async () => controls.get('one').open())
  return { knowledge, listeners, open, focusComposer, change: async (nextPhase, nextSpaces = spaces) => {
    phase = nextPhase; spaces = nextSpaces
    await act(async () => listeners.forEach(listener => listener()))
  } }
}

async function searchFor(keyword) {
  const search = panel().querySelector('input[aria-label=search]')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(search, keyword)
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return search
}

it('refreshes restored drafts and picker opens only, ignoring phase changes, focus and timers', async () => {
  const { knowledge, change, open } = await mount()
  expect(knowledge.refresh).toHaveBeenCalledTimes(1)
  await act(async () => window.dispatchEvent(new Event('focus')))
  await change('plain', [{ id: 9, name: 'New space' }])
  await change('submitting')
  await change('plain')
  await act(async () => vi.advanceTimersByTime(30_000))
  expect(knowledge.refresh).toHaveBeenCalledTimes(1)
  await open()
  expect(knowledge.refresh).toHaveBeenCalledTimes(2)
})

it('cancels restored draft checks on unmount', async () => {
  const { knowledge, listeners } = await mount()
  const first = knowledge.refresh.mock.calls[0][1]
  await act(async () => root.unmount())
  root = undefined
  expect(first.aborted).toBe(true)
  expect(listeners.size).toBe(0)
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    vi.advanceTimersByTime(60_000)
  })
  expect(knowledge.refresh).toHaveBeenCalledTimes(1)
})

it('clears an obsolete restoration error when the user edits the draft without reloading', async () => {
  const { change, knowledge } = await mount({ restoreError: new Error('List unavailable') })
  expect(container.querySelector('[role=alert]').textContent).toBe('List unavailable')
  await change('plain', [])
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(knowledge.refresh).toHaveBeenCalledTimes(1)
})

it('keeps the catalog order in a flat picker and restores rows when the query is empty', async () => {
  const policy = { id: 7, name: 'Policy', group: 'mine', updatedAt: '2026-01-01' }
  const catalog = [policy, { id: 8, name: 'Zulu', group: 'department' }, { id: 9, name: 'Alpha', group: 'mine' }]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [policy] })
  await open()
  const picker = panel()
  const names = () => [...picker.querySelectorAll('input[type=checkbox]')].map(input => input.getAttribute('aria-label'))
  expect(names()).toEqual(['Zulu', 'Alpha', 'Policy'])
  expect(picker.querySelector('h3, time')).toBeNull()

  const search = await searchFor('ALPHA')
  expect(names()).toEqual(['Alpha'])
  expect(picker.querySelector('button')).toBeNull()
  await searchFor('')
  expect(names()).toEqual(['Zulu', 'Alpha', 'Policy'])
  expect(document.activeElement).toBe(search)
  expect(picker.querySelector('[aria-label=Policy]').checked).toBe(true)
  expect(knowledge.setSelected).not.toHaveBeenCalled()
})

it('displays server-filtered visible spaces without legacy membership groups', async () => {
  const space = { id: 8, name: 'Shared', group: 'visible' }
  const { open, knowledge } = await mount({ catalog: [space], initialSpaces: [] })
  await open()
  await act(async () => panel().querySelector('[aria-label=Shared]').click())
  expect(knowledge.read()).toEqual([space])
})

it('shows configured descriptions after their names and omits empty descriptions', async () => {
  const policy = { id: 7, name: 'Policy', group: 'mine', description: '  Company procedures  ' }
  const catalog = [
    policy,
    { id: 8, name: 'Missing', group: 'mine' },
    { id: 9, name: 'Blank', group: 'mine', description: ' \n ' },
    { id: 10, name: 'Null', group: 'joined', description: null },
  ]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [] })
  await open()
  const details = panel().querySelectorAll('.dshWorkKnowledgeDescription')
  expect(details).toHaveLength(1)
  const [description] = details
  expect(description.textContent).toBe('Company procedures')
  expect(description.previousElementSibling.textContent).toBe(policy.name)
  const choice = panel().querySelector('[aria-label=Policy]')
  expect(choice.getAttribute('aria-describedby')).toBe(description.id)
  for (const name of ['Missing', 'Blank', 'Null']) {
    expect(panel().querySelector(`[aria-label=${name}]`).hasAttribute('aria-describedby')).toBe(false)
  }
  await act(async () => description.click())
  expect(choice.checked).toBe(true)
  expect(knowledge.setSelected).toHaveBeenCalledExactlyOnceWith('one', policy, true, expect.any(Function))
})

it('removes the last checked reference immediately and leaves the picker open', async () => {
  const policy = { id: 7, name: 'Policy', group: 'mine' }
  const { knowledge, open } = await mount({ catalog: [policy], initialSpaces: [policy] })
  await open()
  const choice = panel().querySelector('[aria-label=Policy]')
  await act(async () => choice.click())
  expect(knowledge.setSelected).toHaveBeenCalledExactlyOnceWith('one', policy, false, expect.any(Function))
  expect(knowledge.read()).toEqual([])
  expect(choice.checked).toBe(false)
  expect(panel()).not.toBeNull()
})

it('updates multiple references on click and keeps search first with no action footer', async () => {
  const catalog = [{ id: 7, name: 'Policy', group: 'mine' }, { id: 9, name: 'Alpha', group: 'department' }]
  const { knowledge, open, focusComposer } = await mount({ catalog, initialSpaces: [] })
  await open()
  expect(container.querySelector('[aria-modal=true]')).toBeNull()
  expect(panel().querySelector('input,button')).toBe(panel().querySelector('input[aria-label=search]'))
  expect(panel().querySelector(':scope > input[type=text][role=searchbox]')).not.toBeNull()
  expect(panel().querySelector('footer')).toBeNull()
  expect(panel().querySelector('button')).toBeNull()
  await act(async () => panel().querySelector('[aria-label=Alpha]').click())
  expect(knowledge.read().map(space => space.id)).toEqual([9])
  await searchFor('policy')
  await act(async () => panel().querySelector('[aria-label=Policy]').click())
  expect(panel().querySelector('[aria-label=Alpha]')).toBeNull()
  expect(knowledge.read().map(space => space.id)).toEqual([9, 7])
  expect(knowledge.setSelected.mock.calls.map(([, space, checked]) => [space.id, checked])).toEqual([[9, true], [7, true]])
  expect(panel()).not.toBeNull()
  expect(focusComposer).not.toHaveBeenCalled()
})

it('keeps search focus through a primary row press so the click reaches the checkbox', async () => {
  const policy = { id: 7, name: 'Policy', group: 'mine' }
  const { knowledge, open } = await mount({ catalog: [policy], initialSpaces: [] })
  container.tabIndex = -1
  await open()
  const picker = panel()
  const search = picker.querySelector('[role=searchbox]')
  const checkbox = picker.querySelector('[aria-label=Policy]')
  const rowText = checkbox.closest('label').querySelector('.dshWorkKnowledgeName')

  await act(async () => {
    rowText.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    const defaultAllowed = rowText.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }))
    // Chromium can focus the ancestor composer card before the label activates. JSDOM does not apply this default.
    if (defaultAllowed) container.focus()
  })
  expect(document.activeElement).toBe(search)
  expect(panel()).toBe(picker)
  await act(async () => rowText.click())
  expect(knowledge.read()).toEqual([policy])
  expect(checkbox.checked).toBe(true)
  expect(panel()).toBe(picker)

  await act(async () => container.focus())
  expect(panel()).toBe(picker)
  await act(async () => container.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })))
  expect(panel()).toBeNull()
  expect(knowledge.read()).toEqual([policy])
})

it('keeps the picker open and lets the user retry after a catalog error', async () => {
  const catalog = [{ id: 7, name: 'Policy', group: 'mine' }]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [] })
  workResourceRequest.mockRejectedValueOnce(new Error('Catalog unavailable'))
  await open()
  const picker = panel()
  expect(picker.querySelector('[role=alert]').textContent).toContain('Catalog unavailable')
  expect(picker.querySelector('[type=checkbox]')).toBeNull()

  const retry = [...picker.querySelectorAll('button')].find(button => button.textContent === 'retry')
  await act(async () => retry.click())
  expect(picker.querySelector('[role=alert]')).toBeNull()
  expect(picker.querySelector('[aria-label=Policy]')).not.toBeNull()
  expect(knowledge.setSelected).not.toHaveBeenCalled()
})

it('preserves changes on Escape and outside dismissal, and displays external edits on reopen', async () => {
  const catalog = [{ id: 7, name: 'Policy', group: 'mine' }]
  const { knowledge, open, focusComposer, change } = await mount({ catalog, initialSpaces: [] })
  await open()
  await act(async () => panel().querySelector('[aria-label=Policy]').click())
  const search = panel().querySelector('input[aria-label=search]')
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(panel()).toBeNull()
  expect(focusComposer).toHaveBeenCalledTimes(1)
  expect(knowledge.read()).toEqual(catalog)

  await open()
  expect(panel().querySelector('[aria-label=Policy]').checked).toBe(true)
  await change('plain', [])
  expect(panel().querySelector('[aria-label=Policy]').checked).toBe(false)
  await act(async () => panel().querySelector('[aria-label=Policy]').click())
  await act(async () => container.dispatchEvent(new Event('pointerdown', { bubbles: true })))
  expect(panel()).toBeNull()
  expect(focusComposer).toHaveBeenCalledTimes(1)
  expect(knowledge.read()).toEqual(catalog)
})

it('surfaces a failed edit and keeps earlier selected references', async () => {
  const catalog = [{ id: 7, name: 'Policy', group: 'mine' }, { id: 9, name: 'Alpha', group: 'department' }]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [catalog[1]] })
  knowledge.setSelected.mockImplementationOnce(() => { throw new Error('The draft changed') })
  await open()
  const policy = panel().querySelector('[aria-label=Policy]')
  const alpha = panel().querySelector('[aria-label=Alpha]')
  await act(async () => policy.click())
  expect(knowledge.read()).toEqual([catalog[1]])
  expect(policy.checked).toBe(false)
  expect(alpha.checked).toBe(true)
  expect(panel().querySelector('[role=alert]').textContent).toBe('The draft changed')

  await act(async () => policy.click())
  expect(policy.checked).toBe(true)
  expect(panel().querySelector('[role=alert]')).toBeNull()
})

it('applies a picker choice without another catalog request and keeps it on an immediate outside click', async () => {
  const catalog = [{ id: 7, name: 'Policy', group: 'mine' }, { id: 9, name: 'Alpha', group: 'department' }]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [] })
  expect(knowledge.refresh).not.toHaveBeenCalled()
  await open()
  await act(async () => {
    panel().querySelector('[aria-label=Policy]').click()
    expect(knowledge.read()).toEqual([catalog[0]])
    container.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  })
  expect(panel()).toBeNull()
  expect(knowledge.refresh).toHaveBeenCalledTimes(1)
  expect(knowledge.read()).toEqual([catalog[0]])
})

it('uses Enter to toggle the first match or the focused result and keeps arrow navigation', async () => {
  const catalog = [{ id: 7, name: 'Alpha', group: 'mine' }, { id: 8, name: 'Beta', group: 'mine' }]
  const { knowledge, open } = await mount({ catalog, initialSpaces: [] })
  await open()
  const keydown = key => act(async () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })))
  expect(document.activeElement.getAttribute('aria-label')).toBe('search')
  await keydown('Enter')
  expect(panel().querySelector('[aria-label=Alpha]').checked).toBe(true)
  expect(document.activeElement.getAttribute('aria-label')).toBe('search')
  await keydown('ArrowDown')
  expect(document.activeElement.getAttribute('aria-label')).toBe('Alpha')
  await keydown('Enter')
  expect(panel().querySelector('[aria-label=Alpha]').checked).toBe(false)
  await keydown('ArrowDown')
  expect(document.activeElement.getAttribute('aria-label')).toBe('Beta')
  await keydown('ArrowUp')
  await keydown('ArrowUp')
  expect(document.activeElement.getAttribute('aria-label')).toBe('search')
  expect(knowledge.setSelected.mock.calls.map(([, space, checked]) => [space.id, checked])).toEqual([[7, true], [7, false]])
})

it.each(['plain', 'claimed'])('opens from the registered Work command and restores composer focus on Escape with a %s draft', async phase => {
  const commands = new Map()
  const slots = new Map()
  const scope = {}
  const inputActions = { captureInsertion: vi.fn() }
  const input = { focus: vi.fn(), state: { getSnapshot: () => ({ phase }) } }
  const context = {
    commandUi: { register: command => commands.set(command.name, command) },
    slots: {
      inject: (_name, register) => register(),
      register: (definition, Component) => slots.set(definition.name, { definition, Component })
    },
    sessions: { scope: vi.fn(() => scope), subagentAddress: () => undefined },
    conversation: { input: { for: vi.fn(() => input) } },
    locale: { bind: () => key => key },
    effect() {}, on() {}
  }
  installWorkResources(context)
  const overlay = slots.get('conversation.input.overlay')
  expect(overlay.definition.id).toBe('desktop-work-knowledge-picker')
  const command = commands.get('knowledge')
  expect(command.ui.kind).toBe('action')
  expect(commands.get('skills').ui.kind).toBe('popupSelect')
  expect(commands.get('tools').ui.kind).toBe('popupSelect')
  expect(command.available({ sessionId: 'one' })).toBe(true)

  workResourceRequest.mockReset().mockResolvedValue({ spaces: [] })
  container = document.createElement('div')
  container.dataset.composerOverlay = ''
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => root.render(React.createElement(overlay.Component, { ...overlay.definition.inject('one'), inputActions })))
  await act(async () => command.ui.run({ sessionId: 'other' }))
  expect(panel()).toBeNull()
  await act(async () => command.ui.run({ sessionId: 'one' }))
  expect(panel()?.closest('[data-composer-overlay]')).toBe(container)
  const search = panel().querySelector('input[aria-label=search]')
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(panel()).toBeNull()
  expect(context.sessions.scope).toHaveBeenCalledExactlyOnceWith('one')
  expect(context.conversation.input.for).toHaveBeenCalledExactlyOnceWith(scope)
  expect(inputActions.captureInsertion).not.toHaveBeenCalled()
  expect(input.focus).toHaveBeenCalledTimes(1)
})
