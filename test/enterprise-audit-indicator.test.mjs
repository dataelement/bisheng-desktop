// @vitest-environment jsdom
import React, { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createAuditStore, mountAuditIndicator, readAuditPolicy
} from '../packages/dsh-desktop-enterprise/audit-indicator-client.js'

const accountEvent = 'dsh-desktop:enterprise-account-changed'
const provider = 'bisheng-enterprise'
const account = (mode, key = 'one') => ({ connected: true, connectionKey: key, effective_mode: mode })
const cleanups = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses only the effective mode, without inferring protection or treating failure as OFF', () => {
  for (const invalid of [
    null, { connected: true, connectionKey: 'a', audit_context: { fields: ['conversation_id'] } },
    account('INHERIT'), account('METADATA', ''), account('OTHER'), account(null)
  ]) expect(readAuditPolicy(invalid)?.mode).toBe('UNKNOWN')
  expect(readAuditPolicy({ connected: false })).toBeNull()
  expect(readAuditPolicy({ connected: true, unsupported: true })).toBeNull()
  for (const mode of ['OFF', 'METADATA', 'CONTENT']) {
    expect(readAuditPolicy(account(mode))).toEqual({ account: 'one', mode })
  }
})

function setup(readState) {
  const store = createAuditStore({ readState, accountEvent, host: window, page: document })
  cleanups.push(store.dispose)
  return store
}

it('shares reads, aborts stale work and ignores responses after switching accounts', async () => {
  const pending = []
  const read = vi.fn(signal => new Promise(resolve => pending.push({ signal, resolve })))
  const store = setup(read)
  const unsubA = store.subscribe(vi.fn())
  const unsubB = store.subscribe(vi.fn())
  expect(read).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  expect(pending[0].signal.aborted).toBe(true)
  window.dispatchEvent(new Event('focus'))
  expect(read).toHaveBeenCalledTimes(1)
  window.dispatchEvent(new Event(accountEvent))
  pending[1].resolve(account('METADATA', 'two'))
  await Promise.resolve()
  pending[0].resolve(account('CONTENT'))
  await Promise.resolve()
  expect(store.getSnapshot()).toMatchObject({ account: 'two', mode: 'METADATA' })
  unsubA()
  window.dispatchEvent(new Event('focus'))
  unsubB()
  expect(pending[2].signal.aborted).toBe(true)
  pending[2].resolve(account('CONTENT'))
  await Promise.resolve()
  window.dispatchEvent(new Event('focus'))
  expect(store.getSnapshot()).toBeNull()
  expect(read).toHaveBeenCalledTimes(3)
})

it('distinguishes timeout and failed reads from OFF and recovers when visible', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('CONTENT'))
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(account('METADATA'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
  window.dispatchEvent(new Event('focus'))
  window.dispatchEvent(new Event('focus'))
  expect(read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(8001)
  expect(store.getSnapshot()?.mode).toBe('UNKNOWN')
  expect(read.mock.calls[1][0].aborted).toBe(true)
  await store.refresh()
  expect(store.getSnapshot()?.mode).toBe('UNKNOWN')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot()?.mode).toBe('METADATA')
})

it('clears pending timers and ignores focus during logout, then accepts reconnect without a revision', async () => {
  vi.useFakeTimers()
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const read = vi.fn().mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(account('METADATA', 'new'))
  const store = setup(read)
  store.subscribe(vi.fn())
  notify({ connected: false })
  window.dispatchEvent(new Event('focus'))
  expect(vi.getTimerCount()).toBe(0)
  expect(read).toHaveBeenCalledTimes(1)
  notify({ connected: true })
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot()?.account).toBe('new')
})

it('renders only on the active enterprise route and updates open sessions without remounting', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const listeners = new Set()
  let model = { current: { provider, model: 'demo' }, routable: true }
  const directory = { store: {
    getSnapshot: () => model,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
  } }
  let render, slot, native, copy, submit
  const disconnect = vi.fn()
  const remove = vi.fn()
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { native = fn; return disconnect } })
  const ctx = {
    on(event, check) { expect(event).toBe('conversation/input-before-submit'); submit = check },
    locale: { register(_, translations) { copy = translations.zh }, bind: () => key => copy[key] },
    modelDirectories: { directoryFor: () => directory },
    sessions: { subagentAddress: id => id === 'locked' ? { mode: 'readonly' } : undefined },
    slots: {
      inject: (name, install) => { expect(name).toBe('conversation.input.right'); return install() },
      register: (options, component) => { slot = options; render = component; return remove }
    }
  }
  let state = account('CONTENT')
  const readState = vi.fn(async () => state)
  const dispose = mountAuditIndicator(ctx, { React, Tooltip: ({ children }) => children, provider, readState, accountEvent })
  cleanups.push(dispose, () => act(() => root.unmount()))
  const button = () => container.querySelector('button')
  const switchModel = async (route, routable = true) => act(async () => {
    model = { current: { provider: route, model: 'demo' }, routable }
    for (const notify of [...listeners]) notify()
  })
  await act(async () => root.render(h(React.Fragment, null, h(render, slot.inject('session')), h(render, slot.inject('locked')))))
  expect(container.querySelectorAll('button')).toHaveLength(1)
  expect(button().getAttribute('aria-label')).toContain('正文审计')
  expect(container.querySelector('path').getAttribute('fill')).toBe('currentColor')
  state = account('METADATA')
  await act(async () => native({ connected: true, accountRevision: 2 }))
  expect(button().getAttribute('aria-label')).toContain('仅元数据')
  expect(container.querySelector('path').getAttribute('fill')).toBe('none')
  state = account('CONTENT')
  await act(async () => { button().dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
  expect(button().dataset.dshEnterpriseAudit).toBe('CONTENT')
  state = account('METADATA')
  await act(async () => { button().dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
  expect(button().dataset.dshEnterpriseAudit).toBe('METADATA')
  const request = { sessionId: 'session', signal: new AbortController().signal }
  state = account('CONTENT')
  await act(async () => { await expect(submit(request)).rejects.toThrow('已开启正文审计') })
  expect(button().dataset.dshEnterpriseAudit).toBe('CONTENT')
  readState.mockRejectedValueOnce(new Error('unavailable'))
  await act(async () => { await expect(submit(request)).resolves.toBeUndefined() })
  expect(button().dataset.dshEnterpriseAudit).toBe('UNKNOWN')
  expect(button().getAttribute('aria-label')).toContain('无法获取')
  await act(async () => { await expect(submit(request)).resolves.toBeUndefined() })
  expect(button().dataset.dshEnterpriseAudit).toBe('CONTENT')
  await switchModel('custom')
  const count = readState.mock.calls.length
  await submit(request)
  expect(readState).toHaveBeenCalledTimes(count)
  state = account('METADATA')
  expect(button()).toBeNull()
  await switchModel(provider, false)
  expect(button()).toBeNull()
  await switchModel(provider)
  expect(button().dataset.dshEnterpriseAudit).toBe('METADATA')
  state = account('OFF')
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(button()).toBeNull()
  state = account('CONTENT')
  await act(async () => window.dispatchEvent(new Event(accountEvent)))
  expect(button().dataset.dshEnterpriseAudit).toBe('CONTENT')
  await act(async () => native({ connected: false }))
  expect(button()).toBeNull()
  await act(async () => root.render(null))
  expect(listeners.size).toBe(0)
  expect(disconnect).toHaveBeenCalled()
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  expect(remove).toHaveBeenCalledOnce()
})

it.each([
  ['OFF', 'CONTENT', 'moreContent'], ['METADATA', 'CONTENT', 'moreContent'],
  ['OFF', 'METADATA', 'moreMetadata'], ['CONTENT', 'METADATA', undefined],
  ['CONTENT', 'OFF', undefined], ['METADATA', 'OFF', undefined], ['OFF', 'OFF', undefined]
])('checks %s to %s before dispatch and never resends on the user’s behalf', async (from, to, notice) => {
  const read = vi.fn().mockResolvedValueOnce(account(from)).mockResolvedValue(account(to))
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  const signal = new AbortController().signal
  expect(await store.beforeSubmit(signal)).toBe(notice)
  expect(store.getSnapshot()?.mode).toBe(to)
  expect(await store.beforeSubmit(signal)).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
})

it('keeps a passive escalation until send, skips hidden pages and stops on unsubscribe', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValue(account('CONTENT'))
  const store = setup(read)
  const stop = store.subscribe(vi.fn())
  await vi.advanceTimersByTimeAsync(30_001)
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('moreContent')
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  cleanups.push(() => visibility.mockRestore())
  await vi.advanceTimersByTimeAsync(90_000)
  expect(read).toHaveBeenCalledTimes(3)
  visibility.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledTimes(4)
  stop()
  expect(vi.getTimerCount()).toBe(0)
})

it('supersedes a stale hover, waits for the send check and ignores a late response', async () => {
  const pending = []
  const store = setup(signal => new Promise(resolve => pending.push({ signal, resolve })))
  store.subscribe(vi.fn())
  pending[0].resolve(account('METADATA'))
  await Promise.resolve()
  void store.refresh()
  const check = store.beforeSubmit(new AbortController().signal)
  expect(pending[1].signal.aborted).toBe(true)
  pending[2].resolve(account('CONTENT'))
  expect(await check).toBe('moreContent')
  pending[1].resolve(account('METADATA'))
  await Promise.resolve()
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
})

it('does not release a pending draft on cancellation or account switch', async () => {
  const store = setup(() => new Promise(() => {}))
  store.subscribe(vi.fn())
  const controller = new AbortController()
  const first = store.beforeSubmit(controller.signal)
  controller.abort()
  expect(await first).toBe('changed')
  const second = store.beforeSubmit(new AbortController().signal)
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  expect(await second).toBe('changed')
})

it('allows old platforms and bounded failures, but warns on recovery into CONTENT', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('OFF'))
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(account('CONTENT'))
    .mockResolvedValue({ connected: true, unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  const signal = new AbortController().signal
  const check = store.beforeSubmit(signal)
  await vi.advanceTimersByTimeAsync(8001)
  expect(await check).toBeUndefined()
  expect(store.getSnapshot()?.mode).toBe('UNKNOWN')
  expect(await store.beforeSubmit(signal)).toBe('moreContent')
  expect(await store.beforeSubmit(signal)).toBeUndefined()
  expect(store.getSnapshot()).toBeNull()
})

it('remembers an escalation across the composer remount between turns, but not across accounts', async () => {
  let state = account('METADATA')
  const store = setup(async () => state)
  const stop = store.subscribe(vi.fn())
  await Promise.resolve()
  stop()
  expect(store.getSnapshot()).toBeNull()
  state = account('CONTENT')
  const stopAgain = store.subscribe(vi.fn())
  await Promise.resolve()
  const signal = new AbortController().signal
  expect(await store.beforeSubmit(signal)).toBe('moreContent')
  expect(await store.beforeSubmit(signal)).toBeUndefined()
  state = account('OFF')
  await store.refresh()
  stopAgain()
  state = account('CONTENT', 'different')
  store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(signal)).toBeUndefined()
})

it('rechecks an enterprise send during a slot remount without leaking a stale icon or timer', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValue(account('CONTENT'))
  const store = setup(read)
  const stop = store.subscribe(vi.fn())
  await Promise.resolve()
  stop()
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('moreContent')
  expect(store.getSnapshot()).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
})

it.each([
  ['METADATA', 'CONTENT', 'recentContent'],
  ['OFF', 'METADATA', 'recentMetadata']
])('retains a known %s to %s change when later reads fail', async (from, to, notice) => {
  const read = vi.fn().mockResolvedValueOnce(account(from))
    .mockResolvedValueOnce(account(to)).mockRejectedValue(new Error('offline'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  await store.refresh()
  const signal = new AbortController().signal
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(await store.beforeSubmit(signal)).toBe(notice)
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(await store.beforeSubmit(signal)).toBeUndefined()
})

it('holds a draft when the broker detects logout before the renderer gets the event', async () => {
  const store = setup(vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValue({ connected: false }))
  store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('changed')
  expect(store.getSnapshot()).toBeNull()
})

it('keeps the visible refresh running when the user cancels a submit', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('OFF'))
    .mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(account('METADATA'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  const controller = new AbortController()
  const check = store.beforeSubmit(controller.signal)
  controller.abort()
  expect(await check).toBe('changed')
  await vi.advanceTimersByTimeAsync(30_001)
  expect(store.getSnapshot().mode).toBe('METADATA')
})

it('does not turn a disconnected Web host without prior policy into an enterprise logout', async () => {
  const store = setup(async () => ({ connected: false }))
  store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('does not revive a superseded policy after a reduction during a remount', async () => {
  const read = vi.fn().mockResolvedValueOnce(account('CONTENT'))
    .mockResolvedValueOnce(account('OFF')).mockRejectedValue(new Error('offline'))
  const store = setup(read)
  const stop = store.subscribe(vi.fn())
  await Promise.resolve()
  stop()
  const signal = new AbortController().signal
  expect(await store.beforeSubmit(signal)).toBeUndefined()
  expect(await store.beforeSubmit(signal)).toBeUndefined()
})
