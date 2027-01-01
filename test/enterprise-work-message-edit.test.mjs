// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createWorkUi } from '../packages/dsh-desktop-enterprise/work-ui-client.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function createPlugin(Modal) {
  return createWorkUi(React, {
    Button: ({ children, ...props }) => React.createElement('button', props, children),
    Modal: Modal || (({ open, title, description, children, footer }) => open
      ? React.createElement('div', { role: 'dialog', 'aria-label': title }, description, children, footer)
      : null),
    Tooltip: ({ children }) => children,
    IconEditOutlineRegular: props => React.createElement('svg', { 'aria-hidden': true, ...props })
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

const messageNode = {
  kind: 'user',
  data: {
    messageId: 'm-1',
    seq: 5,
    content: [{ type: 'text', text: '原始问题' }, { type: 'image', attachment: {} }]
  }
}

function renderAction(props, plugin = createPlugin()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const tree = React.createElement(plugin.WorkMessageEditAction, { messageId: 'm-1', ...props })
  return { container, root, tree }
}

describe('Work user message edit action', () => {
  it('finds and extracts a durable user message from the chat snapshot', () => {
    const plugin = createPlugin()
    const nodes = new Map([['key-1', messageNode]])
    const snapshot = { order: ['other', 'key-1'], nodes }
    expect(plugin.WorkMessageEditAction).toBeTypeOf('function')
    // Exercise the pure helpers through the rendered action's copy of the data.
    const { container, root, tree } = renderAction({
      useChat: selector => selector(snapshot),
      t: key => key,
      resend: vi.fn()
    }, plugin)
    act(() => root.render(tree))
    expect(container.querySelector('[aria-label="edit"]')).not.toBeNull()
    act(() => root.unmount())
  })

  it('edits old user message text and resends it through the injected callback', async () => {
    const plugin = createPlugin()
    const resend = vi.fn(async () => {})
    const { container, root, tree } = renderAction({
      useChat: selector => selector({ order: ['key-1'], nodes: new Map([['key-1', messageNode]]) }),
      t: key => key,
      resend
    }, plugin)
    await act(async () => { root.render(tree) })
    await act(async () => container.querySelector('[aria-label="edit"]').click())
    const dialog = container.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog.textContent).toContain('editDescription')
    const input = dialog.querySelector('textarea')
    expect(input.value).toBe('原始问题')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, '编辑后的问题')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const send = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'send')
    await act(async () => { send.click() })
    expect(resend).toHaveBeenCalledExactlyOnceWith(5, '编辑后的问题')
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    act(() => root.unmount())
  })

  it('keeps the editor open with an error when resending fails, and hides edit for non-text messages', async () => {
    const plugin = createPlugin()
    const resend = vi.fn(async () => { throw new Error('fork unavailable') })
    const { container, root, tree } = renderAction({
      useChat: selector => selector({ order: ['key-1'], nodes: new Map([['key-1', messageNode]]) }),
      t: key => key,
      resend
    }, plugin)
    await act(async () => { root.render(tree) })
    await act(async () => container.querySelector('[aria-label="edit"]').click())
    const dialog = container.querySelector('[role="dialog"]')
    await act(async () => {
      const send = [...dialog.querySelectorAll('button')].find(button => button.textContent === 'send')
      send.click()
    })
    expect(dialog.querySelector('[role="alert"]').textContent).toBe('fork unavailable')
    expect(container.querySelector('[role="dialog"]')).not.toBeNull()

    const noText = {
      kind: 'user',
      data: { messageId: 'm-2', seq: 3, content: [{ type: 'image', attachment: {} }] }
    }
    const other = renderAction({
      messageId: 'm-2',
      useChat: selector => selector({ order: ['k'], nodes: new Map([['k', noText]]) }),
      t: key => key,
      resend
    }, plugin)
    await act(async () => { other.root.render(other.tree) })
    expect(other.container.querySelector('[aria-label="edit"]')).toBeNull()
    act(() => { other.root.unmount(); root.unmount() })
  })
})

describe('Work message edit resender', () => {
  it('forks before the edited message, opens the child, and submits the edited text', async () => {
    const plugin = createPlugin()
    const input = { setDraft: vi.fn(), submit: vi.fn() }
    const scope = { tagged: true }
    const forkSession = vi.fn(async () => 'session-child')
    const openSession = vi.fn()
    const using = vi.fn(async (_id, _opts, operation) => operation({ binding: { ctx: scope } }))
    const conversation = { input: { for: vi.fn(() => input) } }
    const ctx = {
      uiWorkspace: { forkSession, openSession },
      sessions: { using },
      conversation
    }
    const resend = plugin.createWorkMessageEditResender(ctx, 'failed')
    await expect(resend('session-a', 5, '  修改后的问题  ')).resolves.toBe('session-child')
    expect(forkSession).toHaveBeenCalledWith('session-a', undefined, { atSeq: 4 })
    expect(openSession).toHaveBeenCalledWith('session-child')
    expect(using).toHaveBeenCalledWith('session-child', { source: 'workMessageEdit' }, expect.any(Function))
    expect(conversation.input.for).toHaveBeenCalledWith(scope)
    expect(input.setDraft).toHaveBeenCalledWith('修改后的问题')
    expect(input.submit).toHaveBeenCalledTimes(1)
  })

  it('uses a new session in the same workspace when there is no earlier event to fork', async () => {
    const plugin = createPlugin()
    const input = { setDraft: vi.fn(), submit: vi.fn() }
    const connectWorkspace = vi.fn(async () => 'session-new')
    const ctx = {
      uiWorkspace: { forkSession: vi.fn(), openSession: vi.fn(), connectWorkspace },
      sessions: { using: async (_id, _opts, operation) => operation({ binding: { ctx: {} } }) },
      conversation: { input: { for: () => input } },
      get: name => name === 'workspaces'
        ? { list: { getSnapshot: () => ({ items: [{ workspaceId: 'ws-1', sessionIds: ['session-a'] }] }) } }
        : undefined
    }
    const resend = plugin.createWorkMessageEditResender(ctx, 'failed')
    await resend('session-a', 0, 'new text')
    expect(connectWorkspace).toHaveBeenCalledWith('ws-1')
    expect(ctx.uiWorkspace.openSession).toHaveBeenCalledWith('session-new')
    expect(input.setDraft).toHaveBeenCalledWith('new text')
    expect(input.submit).toHaveBeenCalledTimes(1)
  })

  it('rejects empty text and registers the user-actions slot with locale and resend callback', async () => {
    const plugin = createPlugin()
    const resend = plugin.createWorkMessageEditResender({}, 'failed')
    await expect(resend('s', 1, '  ')).rejects.toThrow('failed')

    let injected
    let component
    const registered = []
    const ctx = {
      locale: { bind: ns => key => `${ns}:${key}`, register: vi.fn() },
      effect: vi.fn(),
      slots: {
        inject: (name, callback) => { expect(name).toBe('conversation.chat.user-actions'); return callback() },
        register: (options, value) => { registered.push(options); component = value; return () => {} }
      },
      uiWorkspace: {},
      sessions: {},
      conversation: {}
    }
    plugin.installWorkMessageEdit(ctx)
    expect(registered).toHaveLength(1)
    expect(registered[0]).toMatchObject({ name: 'conversation.chat.user-actions', id: 'desktop-work-message-edit', order: 20 })
    expect(component).toBe(plugin.WorkMessageEditAction)
    injected = registered[0].inject('session-1')
    expect(injected.t('edit')).toBe('desktop.workMessageEdit:edit')
    expect(injected.resend).toBeTypeOf('function')
  })
})
