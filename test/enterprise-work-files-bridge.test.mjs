// @vitest-environment jsdom
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import React, { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { installWorkFiles } from '../packages/dsh-desktop-enterprise/work-files-client.js'
import { applyWorkFiles } from '../packages/dsh-desktop-enterprise/work-files.js'
import { WorkFiles, workFileRequest } from '../packages/dsh-desktop-enterprise/desktop/work-files.ts'

// Keep both production request schemas in the path. The renderer never knows the
// broker's sessionVersion, and the broker must not repair malformed UI requests.
it('routes download, copy and hide from rendered chat rows through the endpoint and host', async ({ onTestFinished }) => {
  const dir = await mkdtemp(join(tmpdir(), 'library-bridge-'))
  const host = document.createElement('div'), root = createRoot(host)
  const cleanup = [], slots = {}, requests = [], mutations = []
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  onTestFinished(async () => {
    act(() => root.unmount())
    cleanup.forEach(dispose => dispose?.())
    vi.unstubAllGlobals()
    await rm(dir, { recursive: true, force: true })
  })
  const state = { connected: true, connectionKey: 'alice', sessionVersion: 'current:1' }
  const row = { entry_id: 'c_' + 'a'.repeat(32), revision: 'b'.repeat(32), source: 'chat',
    conversation_id: 'chat1', conversation_kind: 'chat', modified_at: '2026-12-20T10:00:00Z',
    name: '报告.docx', size_bytes: 30, actions: ['download', 'copy', 'hide'] }
  const items = '/api/v1/workstation/library/items'
  const entry = items + '/' + row.entry_id
  const save = vi.fn(async () => ({ ok: true }))
  let hidden = false
  async function platform(path, method, body, headers) {
    if (path === '/api/v1/dsh/work-files') return { items: [], next_cursor: null }
    if (path.startsWith(items + '?')) return { items: hidden ? [] : [row], history_state: 'complete', next_cursor: null }
    if (path === '/api/v1/knowledge/space/mine') return [{ id: 7, name: '产品' }]
    if (['/api/v1/knowledge/space/department', '/api/v1/knowledge/space/joined'].includes(path)) return []
    if (path === '/api/v1/permissions/check') return { allowed: true }
    if (path.startsWith('/api/v1/knowledge/space/7/children?')) return { data: [], has_more: false }
    if (path === entry + '/download-url') return { url: '/object/report?X-Amz-Signature=fixture' }
    mutations.push({ path, method, body, headers })
    if (path === entry + '/copies') return { status: 'approving' }
    if (path === entry && method === 'DELETE') {
      hidden = true
      return { removed_at: '1' }
    }
    throw new Error('Unexpected path ' + path)
  }

  const files = new WorkFiles()
  const effect = fn => cleanup.push(fn())
  let endpoint, strings
  applyWorkFiles({ effect, on() {}, desktopFiles: { hostDesktop: () => ({ available: true }) },
    connection: { fetch: { register: spec => { endpoint = spec } } }
  }, { root: dir, state: () => state, refreshState: async () => state, readSession: async () => state,
    request: async ({ connectionKey, ...args }) => {
      if (connectionKey !== state.connectionKey) throw new Error('Wrong account')
      const parsed = workFileRequest.parse(args)
      if (['chatCopy', 'chatHide'].includes(parsed.operation) && parsed.sessionVersion !== state.sessionVersion) {
        throw new Error('Wrong login')
      }
      return files.run(parsed, { account: connectionKey + ':1', check() {}, call: platform, save })
    }
  })
  const pending = new Set()
  vi.stubGlobal('fetch', (path, init) => {
    if (path !== endpoint.path || !endpoint.methods.includes(init.method)) throw new Error('Unexpected endpoint')
    requests.push(JSON.parse(init.body))
    const response = endpoint.fetch(new Request('http://localhost' + path, init))
    pending.add(response)
    return response.finally(() => pending.delete(response))
  })
  const session = { projectionsBySession: {} }, subscribe = () => () => {}
  installWorkFiles({ effect, sessions: { list: { subscribe, getSnapshot: () => session } },
    slots: { inject: (_, fn) => fn(), register: ({ name }, view) => { slots[name] = view } },
    locale: { register: (_, dict) => { strings = dict.zh }, bind: () => (key, args) => strings[key].replace('{name}', () => args?.name) }
  }, React, {
    Modal: ({ title, description, children, footer }) => h('section', { role: 'dialog' }, title, description, children, footer),
    Toast: ({ text }) => h('div', { role: 'status' }, text),
    Checkbox: ({ checked, onChange }) => h('input', { type: 'checkbox', checked, onChange: e => onChange(e.target.checked) }),
    Button: ({ onClick, children, disabled }) => h('button', { onClick, disabled }, children),
    Menu: ({ open, anchor, items, onSelect }) => h('div', null, anchor,
      open && items.map(item => h('button', { key: item.id, onClick: () => onSelect(item.id) }, item.label)))
  }, { snapshot: () => state, subscribe })
  async function flush(fn) {
    await act(async () => { fn(); await Promise.all(pending) })
    await act(async () => { await Promise.all(pending) })
  }
  const click = selector => flush(() => host.querySelector(selector).click())
  const button = label => [...host.querySelectorAll('button')].find(node => node.textContent === label)
  const choose = async label => {
    await click('tbody [aria-haspopup=menu]')
    await flush(() => button(label).click())
  }
  await flush(() => root.render(h(React.Fragment, null, h(slots.main), h(slots['shell.overlay']))))
  expect(host.textContent).toContain(row.name)
  await click('.bsDownload')
  expect(save).toHaveBeenCalledWith({ filename: row.name, size: 30, url: '/object/report?X-Amz-Signature=fixture' })
  await choose('加入知识空间')
  await flush(() => {
    const select = host.querySelector('select')
    select.value = '7'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(button('确认加入').disabled).toBe(true)
  await click('input[type=checkbox]')
  await flush(() => button('确认加入').click())
  expect(host.textContent).toContain('已提交，等待知识空间审批')
  await choose('从资料库移除')
  expect(host.textContent).toContain('仍可在原会话下载')
  await flush(() => button('确认移除').click())
  expect(host.querySelector('tbody tr')).toBeNull()
  expect(host.textContent).toContain('已从资料库移除')
  const commands = requests.filter(request => ['chatDownload', 'chatCopy', 'chatHide'].includes(request.operation))
  expect(commands.map(request => request.operation)).toEqual(['chatDownload', 'chatCopy', 'chatHide'])
  for (const command of commands) {
    expect(command).not.toHaveProperty('sessionVersion')
    expect(command).toMatchObject({ entryId: row.entry_id, revision: row.revision })
  }
  expect(mutations).toEqual([
    { path: entry + '/copies', method: 'POST', body: { request_id: commands[1].requestId,
      revision: row.revision, space_id: 7, parent_id: null }, headers: undefined },
    { path: entry, method: 'DELETE', body: undefined,
      headers: { 'If-Match': row.revision, 'Idempotency-Key': commands[2].requestId } }
  ])
})
