// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import vm from 'node:vm'
import { shippedFixture } from './enterprise-harness-fixture.mjs'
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
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionFinished: true } }))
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
  let render, slot, dock, native, copy, submit
  const disconnect = vi.fn()
  const remove = vi.fn()
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { native = fn; return disconnect } })
  const ctx = {
    on(event, check) { expect(event).toBe('conversation/input-before-submit'); submit = check },
    locale: { register(_, translations) { copy = translations.zh }, bind: () => key => copy[key] },
    modelDirectories: { directoryFor: () => directory },
    sessions: { subagentAddress: id => id === 'locked' ? { mode: 'readonly' } : undefined },
    slots: {
      inject: (_, install) => install(),
      register: (options, component) => {
        if (options.name === 'conversation.composer.dock') dock = { ...options, component }
        else { expect(options.name).toBe('conversation.input.right'); slot = options; render = component }
        return remove
      }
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
  expect(button().querySelector('svg').getAttribute('width')).toBe('16')
  expect(button().querySelector('g').getAttribute('fill')).toBe('none')
  expect(dock.order).toBeGreaterThan(1)
  document.body.appendChild(container)
  cleanups.push(() => container.remove())
  container.dataset.contentPhase = 'hero'
  await act(async () => root.render(h('div', { 'data-composer-seat': '' },
    h(render, slot.inject('session')), h(dock.component, dock.inject('session')))))
  const caption = () => container.querySelector('[data-enterprise-audit-dock]')
  expect(getComputedStyle(button()).display).toBe('inline-grid')
  expect(getComputedStyle(caption()).display).toBe('none')
  container.dataset.contentPhase = 'conversation'
  expect(getComputedStyle(button()).display).toBe('none')
  expect(getComputedStyle(caption()).display).toBe('inline-flex')
  expect(caption().textContent).toBe('正文审计已开启')
  expect(caption().querySelector('g').outerHTML).toBe(button().querySelector('g').outerHTML)
  expect(caption().querySelector('svg').getAttribute('width')).toBe('14')
  state = account('METADATA')
  await act(async () => native({ connected: true, accountRevision: 2 }))
  expect(caption().textContent).toBe('仅记录元数据')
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
  await act(async () => {
    const other = { sessionId: 'second', signal: new AbortController().signal }
    await expect(Promise.all([submit(request), submit(other)])).resolves.toEqual([undefined, undefined])
  })
  // The host owns cancellation. It must never be mislabeled as an account switch.
  const aborted = new AbortController()
  aborted.abort()
  await expect(submit({ ...request, signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' })
  state = account('OFF')
  await act(async () => window.dispatchEvent(new Event('focus')))
  model = { ...model, routable: null, status: 'loading' }
  await act(async () => { for (const notify of [...listeners]) notify() })
  state = account('CONTENT')
  await act(async () => { await expect(submit(request)).rejects.toThrow(copy.moreContent) })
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
  state = { connected: true, connectionKey: 'one', unsupported: true }
  const dispatch = vi.fn()
  const send = () => submit(request).then(dispatch)
  await act(async () => { await expect(send()).rejects.toThrow(copy.recentContent) })
  expect(dispatch).not.toHaveBeenCalled()
  await act(async () => { await send() })
  expect(dispatch).toHaveBeenCalledOnce()
  state = account('CONTENT')
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(button().dataset.dshEnterpriseAudit).toBe('CONTENT')
  await act(async () => native({ connected: false }))
  expect(button()).toBeNull()
  await act(async () => root.render(null))
  expect(listeners.size).toBe(0)
  expect(disconnect).toHaveBeenCalled()
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  expect(remove).toHaveBeenCalledTimes(2)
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

it.each([
  ['OFF', 'CONTENT', 'recentContent'],
  ['OFF', 'METADATA', 'recentMetadata'],
  ['METADATA', 'CONTENT', 'recentContent']
])('warns once for a pending %s to %s change even when the endpoint becomes unsupported', async (from, to, notice) => {
  const read = vi.fn().mockResolvedValueOnce(account(from)).mockResolvedValueOnce(account(to))
    .mockResolvedValue({ connected: true, connectionKey: 'one', unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  const send = () => store.beforeSubmit(new AbortController().signal, 'session')
  expect(await send()).toBe(notice)
  expect(await send()).toBeUndefined()
})

it('allows a legacy platform that never supplied a policy', async () => {
  const store = setup(async () => ({ connected: true, connectionKey: 'one', unsupported: true }))
  store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
  expect(store.getSnapshot()).toBeNull()
})

it('does not let a concurrent unsupported result supersede a valid policy response', async () => {
  let resolvePolicy
  const read = vi.fn().mockResolvedValueOnce(account('OFF'))
    .mockImplementationOnce(() => new Promise(resolve => { resolvePolicy = resolve }))
    .mockResolvedValue({ connected: true, connectionKey: 'one', unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  const first = store.beforeSubmit(new AbortController().signal, 'a')
  expect(await store.beforeSubmit(new AbortController().signal, 'b')).toBeUndefined()
  resolvePolicy(account('CONTENT'))
  expect(await first).toBe('moreContent')
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
})

it('keeps polling after a temporary 404 and uses the latest confirmed scope', async () => {
  vi.useFakeTimers()
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
    .mockResolvedValueOnce({ connected: true, connectionKey: 'one', unsupported: true })
    .mockResolvedValueOnce(account('OFF')).mockResolvedValue({ connected: true, connectionKey: 'one', unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await vi.advanceTimersByTimeAsync(0)
  await store.refresh()
  await store.refresh()
  await vi.advanceTimersByTimeAsync(30_001)
  expect(store.getSnapshot()?.mode).toBe('OFF')
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('holds a send when an unsupported response reveals an account switch and clears the old notice', async () => {
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
    .mockResolvedValue({ connected: true, connectionKey: 'two', unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('changed')
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('holds a draft when the broker detects logout before the renderer gets the event', async () => {
  const store = setup(vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValue({ connected: false }))
  store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('changed')
  expect(store.getSnapshot()).toBeNull()
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('changed')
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

const accountApi = shippedFixture(readFileSync(join(import.meta.dirname,
  '../packages/dsh-desktop-enterprise/client.js'), 'utf8')).declarations('api')
function loadApi(fetch) {
  return vm.runInNewContext(accountApi + '\napi', { fetch, window, CustomEvent })
}

it.each(['refresh', 'state', 'abort'])('resumes sending without another account event after %s fails', async failure => {
  const controller = new AbortController()
  const api = loadApi(async path => {
    if (failure === 'abort') controller.abort()
    if (path === '/api/enterprise.' + failure) throw new Error('offline')
    return { ok: true, json: async () => account('OFF') }
  })
  const store = setup(async () => account('OFF'))
  store.subscribe(vi.fn())
  await expect(api('/api/enterprise.refresh', {}, controller.signal)).rejects.toThrow()
  for (let i = 0; i < 2; i++) expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('only the latest account action can release a pending switch', async () => {
  const queue = []
  const api = loadApi(() => new Promise((_, reject) => queue.push(reject)))
  const store = setup(async () => account('OFF'))
  store.subscribe(vi.fn())
  const first = api('/api/enterprise.refresh', {})
  const second = api('/api/enterprise.login.manual', {})
  queue[0](new Error('late'))
  await expect(first).rejects.toMatchObject({ staleAccountAction: true })
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { retryImage: true } }))
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('changed')
  queue[1](new Error('offline'))
  await expect(second).rejects.toThrow('offline')
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it.each(['profile', 'revision', 'refresh'])('retains an unacknowledged increase across a same-account %s', async kind => {
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
    .mockRejectedValue(new Error('offline'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  if (kind === 'profile') window.dispatchEvent(new CustomEvent(accountEvent, { detail: { retryImage: true } }))
  if (kind === 'revision') notify({ connected: true, accountRevision: 2, projectScope: 'one' })
  if (kind === 'refresh') await loadApi(async () => ({ ok: true, json: async () => account('CONTENT') }))('/api/enterprise.refresh', {})
  await Promise.resolve()
  expect(store.getSnapshot()?.mode).toBe('UNKNOWN')
  expect(await store.beforeSubmit(new AbortController().signal)).toBe('recentContent')
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('checks concurrent sessions independently, including cancellation and late replies', async () => {
  const queue = []
  const store = setup(signal => new Promise(resolve => queue.push({ signal, resolve })))
  store.subscribe(vi.fn())
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const send = (id, controller = new AbortController()) => store.beforeSubmit(controller.signal, id)
  const a = send('a'), b = send('b')
  queue[1].resolve(account('OFF'))
  queue[0].resolve(account('OFF'))
  expect(await Promise.all([a, b])).toEqual([undefined, undefined])
  const controller = new AbortController()
  const c = send('a', controller), d = send('b')
  controller.abort()
  expect(queue[2].signal.aborted).toBe(true)
  expect(queue[3].signal.aborted).toBe(false)
  queue[3].resolve(account('CONTENT'))
  expect(await Promise.all([c, d])).toEqual(['changed', 'moreContent'])
  queue[2].resolve(account('OFF'))
  await Promise.resolve()
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
})

it('does not carry an unacknowledged increase to another signed-in account', async () => {
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
    .mockRejectedValue(new Error('offline'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  notify({ connected: true, accountRevision: 2, projectScope: 'two' })
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal)).toBeUndefined()
})

it('ignores a late reduction from another session and cancels all checks on account change', async () => {
  const queue = []
  const store = setup(signal => new Promise(resolve => queue.push({ signal, resolve })))
  store.subscribe(vi.fn())
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const send = id => store.beforeSubmit(new AbortController().signal, id)
  const a = send('a'), b = send('b')
  queue[1].resolve(account('CONTENT'))
  expect(await b).toBe('moreContent')
  queue[0].resolve(account('OFF'))
  expect(await a).toBe('moreContent')
  expect(store.getSnapshot()?.mode).toBe('CONTENT')
  const c = send('a'), d = send('b')
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  expect(await Promise.all([c, d])).toEqual(['changed', 'changed'])
  expect(queue.slice(2).every(request => request.signal.aborted)).toBe(true)
})

it('keeps account switching active while the shield is unmounted and remounted', async () => {
  const store = setup(async () => account('OFF'))
  const stop = store.subscribe(vi.fn())
  const send = () => store.beforeSubmit(new AbortController().signal, 'a')
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  stop()
  expect(await send()).toBe('changed')
  store.subscribe(vi.fn())
  expect(await send()).toBe('changed')
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionFinished: true } }))
  expect(await send()).toBeUndefined()
})

it.each(['CONTENT', 'METADATA'])('keeps %s visible during same-account usage and profile updates', async mode => {
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const queue = []
  const store = setup(signal => new Promise(resolve => queue.push({ signal, resolve })))
  const changes = []
  store.subscribe(() => changes.push(store.getSnapshot()?.mode))
  queue.shift().resolve(account(mode))
  await Promise.resolve()
  const initial = store.getSnapshot()
  const usage = accountRevision => notify({ connected: true, projectScope: 'one', accountRevision })
  usage(1)
  const checking = queue.shift()
  expect(store.getSnapshot()).toBe(initial)
  usage(2)
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { connectionKey: 'one', retryImage: true } }))
  expect(checking.signal.aborted).toBe(false)
  expect(queue).toHaveLength(0)
  checking.resolve(account(mode))
  await Promise.resolve()
  expect(store.getSnapshot()).toBe(initial)
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { connectionKey: 'one' } }))
  expect(store.getSnapshot()).toBe(initial)
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  expect(changes).toEqual([mode, 'OFF'])
})

it('removes the previous shield immediately on account change or logout during a silent check', async () => {
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const queue = []
  const store = setup(signal => new Promise(resolve => queue.push({ signal, resolve })))
  store.subscribe(vi.fn())
  queue.shift().resolve(account('CONTENT'))
  await Promise.resolve()
  notify({ connected: true, projectScope: 'one', accountRevision: 1 })
  const old = queue.shift()
  notify({ connected: true, projectScope: 'two', accountRevision: 2 })
  expect(store.getSnapshot()).toBeNull()
  expect(old.signal.aborted).toBe(true)
  queue.shift().resolve(account('METADATA', 'two'))
  old.resolve(account('CONTENT'))
  await Promise.resolve()
  expect(store.getSnapshot()).toEqual({ account: 'two', mode: 'METADATA' })
  notify({ connected: false })
  expect(store.getSnapshot()).toBeNull()
})

it('leaves active checks alone on a confirmed same-account profile or revision update', async () => {
  let notify
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn } })
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValue(account('CONTENT'))
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  const send = store.beforeSubmit(new AbortController().signal, 'a')
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { connectionKey: 'one', retryImage: true } }))
  notify({ connected: true, projectScope: 'one', accountRevision: 2 })
  expect(await send).toBe('moreContent')
  expect(read).toHaveBeenCalledTimes(2)
})

it('does not share a cancellation key between sends without a session id', async () => {
  const store = setup(async () => account('OFF'))
  store.subscribe(vi.fn())
  const send = () => store.beforeSubmit(new AbortController().signal)
  expect(await Promise.all([send(), send()])).toEqual([undefined, undefined])
})

it.each(['unroutable', 'error', 'provider', 'model', 'session', 'signout'])('keeps the shield only while reloading the same enterprise model, until %s', async exit => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  const listeners = new Set()
  let snapshot = { current: { provider, model: 'demo' }, routable: null, status: 'loading' }
  const directory = {
    getSnapshot: () => snapshot,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) }
  }
  let render, native
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { native = fn; return () => {} } })
  const ctx = {
    on() {}, locale: { register() {}, bind: () => key => key },
    slots: { inject: (_, install) => install(), register: (_, component) => { render = component } }
  }
  const readState = vi.fn(async () => account('CONTENT'))
  const dispose = mountAuditIndicator(ctx, { React, Tooltip: ({ children }) => children, provider, readState, accountEvent })
  cleanups.push(dispose, () => act(() => root.unmount()))
  const draw = sessionId => act(async () => root.render(h(render, { directory, sessionId })))
  const change = delta => act(async () => {
    snapshot = { ...snapshot, ...delta }
    for (const notify of [...listeners]) notify()
  })
  const shield = () => container.querySelector('[data-dsh-enterprise-audit]')
  await draw('one')
  expect(shield()).toBeNull()
  await change({ routable: true, status: 'ready' })
  const original = shield()
  expect(original?.dataset.dshEnterpriseAudit).toBe('CONTENT')
  for (let i = 0; i < 3; i++) {
    await change({ routable: null, status: 'loading' })
    expect(shield()).toBe(original)
    await change({ routable: true, status: 'ready' })
    expect(shield()).toBe(original)
  }
  expect(readState).toHaveBeenCalledTimes(1)
  await change({ routable: null, status: 'loading' })
  if (exit === 'unroutable') await change({ routable: false, status: 'ready' })
  if (exit === 'error') await change({ status: 'error' })
  if (exit === 'provider') await change({ current: { provider: 'custom', model: 'demo' } })
  if (exit === 'model') await change({ current: { provider, model: 'different' } })
  if (exit === 'session') await draw('two')
  if (exit === 'signout') await act(async () => native({ connected: false }))
  expect(shield()).toBeNull()
})

function pendingAdmission() {
  let notify
  const unsubscribe = vi.fn()
  vi.stubGlobal('dshEnterpriseChat', { subscribe(fn) { notify = fn; return unsubscribe } })
  const queue = []
  const store = setup(signal => new Promise(resolve => queue.push({ signal, resolve })))
  const stop = store.subscribe(vi.fn())
  const send = (signal = new AbortController().signal) => store.beforeSubmit(signal, 'a')
  return { store, stop, send, queue, unsubscribe, chat: state => notify(state) }
}

it.each(['same', 'upgrade', 'logout', 'switch', 'dispose'])('keeps admission independent of the last composer unmount (%s)', async kind => {
  const { store, send, stop, queue, chat, unsubscribe } = pendingAdmission()
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const check = send()
  const request = queue.shift()
  stop()
  expect(request.signal.aborted).toBe(false)
  if (kind === 'logout') chat({ connected: false })
  if (kind === 'switch') chat({ connected: true, projectScope: 'two' })
  if (kind === 'dispose') store.dispose()
  if (kind === 'same' || kind === 'upgrade') store.subscribe(vi.fn())
  request.resolve(account(kind === 'upgrade' ? 'CONTENT' : 'OFF'))
  expect(await check).toBe(kind === 'same' ? undefined : kind === 'upgrade' ? 'moreContent' : 'changed')
  if (kind === 'same') expect(queue).toHaveLength(0)
  else if (kind !== 'upgrade') expect(unsubscribe).toHaveBeenCalledTimes(1)
})

it.each(['initial', 'revision', 'profile'])('does not mistake an ordinary %s notification for a different identity', async kind => {
  const { store, send, queue, chat } = pendingAdmission()
  const first = queue.shift()
  if (kind !== 'initial') {
    first.resolve(account('METADATA'))
    await Promise.resolve()
  }
  const check = send()
  const request = queue.shift()
  if (kind === 'profile') window.dispatchEvent(new CustomEvent(accountEvent, { detail: { retryImage: true } }))
  else chat({ connected: true, accountRevision: 1, projectScope: kind === 'initial' ? 'one' : undefined })
  expect(request.signal.aborted).toBe(false)
  request.resolve(account(kind === 'initial' ? 'OFF' : 'METADATA'))
  expect(await check).toBeUndefined()
  expect(queue).toHaveLength(0)
  expect(store.getSnapshot().account).toBe('one')
})

it('checks the first native account against the in-flight policy before accepting a draft', async () => {
  const { send, queue, chat } = pendingAdmission()
  const check = send()
  chat({ connected: true, projectScope: 'two', accountRevision: 1 })
  queue[1].resolve(account('OFF', 'one'))
  expect(await check).toBe('changed')
})

it.each(['same', 'switch', 'upgrade', 'failure', 'timeout'])('rechecks an ambiguous broker response once within the original deadline (%s)', async kind => {
  vi.useFakeTimers()
  const { send, queue, store } = pendingAdmission()
  queue.shift().resolve(account('METADATA'))
  await Promise.resolve()
  const check = send()
  await vi.advanceTimersByTimeAsync(6000)
  queue.shift().resolve({ connected: false })
  await vi.advanceTimersByTimeAsync(0)
  expect(queue).toHaveLength(1)
  expect(store.getSnapshot()?.mode).toBe('METADATA')
  if (kind === 'timeout') await vi.advanceTimersByTimeAsync(2000)
  else queue.shift().resolve(kind === 'failure' ? { connected: false } :
    account(kind === 'upgrade' ? 'CONTENT' : 'METADATA', kind === 'switch' ? 'two' : 'one'))
  expect(await check).toBe(kind === 'same' ? undefined : kind === 'upgrade' ? 'moreContent' : 'changed')
})

it('does not accept a completed check if a login started before the submit continuation', async () => {
  const { send, queue } = pendingAdmission()
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const check = send()
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionFinished: true, connectionKey: 'two' } }))
  expect(await check).toBe('changed')
})

it('does not erase a pending escalation on a broker interruption or send the draft while unverified', async () => {
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
    .mockResolvedValueOnce({ connected: false }).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ connected: true, connectionKey: 'one', unsupported: true })
  const store = setup(read)
  store.subscribe(vi.fn())
  await Promise.resolve()
  await store.refresh()
  const send = () => store.beforeSubmit(new AbortController().signal)
  expect(await send()).toBe('changed')
  expect(await send()).toBe('recentContent')
  expect(await send()).toBeUndefined()
})

it('continues to block a real switch after an initial snapshot without a baseline', async () => {
  const { queue, send, chat } = pendingAdmission()
  const check = send()
  chat({ connected: true, projectScope: 'one', accountRevision: 1 })
  chat({ connected: true, projectScope: 'two', accountRevision: 2 })
  expect(queue[1].signal.aborted).toBe(true)
  expect(await check).toBe('changed')
})

it('cancels an in-flight broker retry immediately on logout', async () => {
  const { queue, send, chat } = pendingAdmission()
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const check = send()
  queue.shift().resolve({ connected: false })
  await Promise.resolve()
  const retry = queue.shift()
  chat({ connected: false })
  expect(retry.signal.aborted).toBe(true)
  retry.resolve(account('OFF'))
  expect(await check).toBe('changed')
  expect(await send()).toBe('changed')
})

it.each(['offline', 'switch', 'escalated', 'stale-escalation', 'direct-switch'])(
  'does not use another session to authorize an uncertain or stricter response (%s)', async kind => {
    const { store, send, queue } = pendingAdmission()
    queue.shift().resolve(account('OFF'))
    await Promise.resolve()
    const a = send()
    const b = store.beforeSubmit(new AbortController().signal, 'b')
    const [first, second] = queue.splice(0)
    const earlyRetry = kind === 'offline' || kind === 'switch'
    if (earlyRetry) {
      first.resolve({ connected: false })
      await Promise.resolve()
    }
    second.resolve(account('OFF'))
    expect(await b).toBeUndefined()
    if (kind === 'escalated') {
      first.resolve({ connected: false })
      await Promise.resolve()
    }
    if (kind === 'direct-switch') first.resolve(account('OFF', 'two'))
    else if (kind === 'stale-escalation') first.resolve(account('CONTENT'))
    else queue.shift().resolve(kind === 'offline' ? { connected: false } :
      kind === 'switch' ? account('OFF', 'two') : account('CONTENT'))
    const higher = kind === 'escalated' || kind === 'stale-escalation'
    expect(await a).toBe(higher ? 'moreContent' : 'changed')
    // Retries were issued after b, so a failed retry hides the unverified identity.
    if (earlyRetry) expect(store.getSnapshot()).toBeNull()
    else expect(store.getSnapshot()).toEqual({ account: 'one', mode: kind === 'escalated' ? 'CONTENT' : 'OFF' })
    if (kind === 'stale-escalation') {
      const next = send()
      queue.shift().resolve(account('CONTENT'))
      expect(await next).toBe('moreContent')
    }
  })

it.each(['offline', 'switch'])('holds a stale retry without clearing another session’s more recent policy (%s)', async kind => {
  const { store, send, queue } = pendingAdmission()
  queue.shift().resolve(account('OFF'))
  await Promise.resolve()
  const a = send()
  queue.shift().resolve({ connected: false })
  await Promise.resolve()
  const retry = queue.shift()
  const b = store.beforeSubmit(new AbortController().signal, 'b')
  queue.shift().resolve(account('METADATA'))
  expect(await b).toBe('moreMetadata')
  retry.resolve(kind === 'offline' ? { connected: false } : account('OFF', 'two'))
  expect(await a).toBe('changed')
  expect(store.getSnapshot()).toEqual({ account: 'one', mode: 'METADATA' })
})

// Desktop has a trusted local identity snapshot. A Web host without it retains
// the existing broker-based admission tests above.
const localIdentity = (projectScope = 'one') => ({ connected: true, projectScope })
function installDesktop(overrides) {
  vi.stubGlobal('dshEnterpriseChat', {
    state: async () => localIdentity(),
    subscribe: () => () => {},
    onAccountPoll: () => () => {},
    ...overrides
  })
}

async function desktopAudit(initial = 'OFF', identity = localIdentity()) {
  vi.useFakeTimers()
  const state = vi.fn(async () => identity)
  let notify, onPoll
  installDesktop({
    state,
    subscribe(fn) { notify = fn; return () => { notify = undefined } },
    onAccountPoll(fn) { onPoll = fn; return () => { onPoll = undefined } }
  })
  const requests = []
  const read = vi.fn(signal => new Promise((resolve, reject) => requests.push({ resolve, reject, signal })))
  const store = setup(read)
  const tick = ms => vi.advanceTimersByTimeAsync(ms)
  const poll = () => onPoll?.()
  await tick(0)
  if (initial) {
    requests.shift().resolve(account(initial))
    await tick(0)
  }
  const send = (id = 's', signal = new AbortController().signal) => store.beforeSubmit(signal, id)
  return { store, send, state, read, requests, tick, poll, chat: value => notify(value) }
}

it.each(['OFF', 'METADATA', 'CONTENT', null])('desktop login fetches once, independent of first and parallel sends (%s)', async initial => {
  const { send, requests, store, read } = await desktopAudit(initial)
  expect(read).toHaveBeenCalledOnce()
  expect(await Promise.all([send('a'), send('b')])).toEqual([undefined, undefined])
  expect(await send()).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
  if (!initial) {
    expect(requests[0].signal.aborted).toBe(false)
    requests.shift().resolve(account('CONTENT'))
    await Promise.resolve()
  }
  expect(store.getSnapshot().mode).toBe(initial ?? 'CONTENT')
  expect(store.getNotice()?.mode).toBe(initial ? undefined : 'CONTENT')
})

it('desktop refreshes only on account polls, even hidden without a composer', async () => {
  const { store, chat, send, read, requests, tick, poll } = await desktopAudit('METADATA')
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  cleanups.push(() => visibility.mockRestore())
  expect(vi.getTimerCount()).toBe(0)
  await tick(120_000)
  for (let i = 0; i < 3; i++) {
    const stop = store.subscribe(vi.fn())
    expect(store.getSnapshot()).toEqual({ account: 'one', mode: 'METADATA' })
    chat({ ...localIdentity(), conversationId: String(i), accountRevision: i })
    window.dispatchEvent(new CustomEvent(accountEvent, { detail: { connectionKey: 'one' } }))
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(await send(String(i))).toBeUndefined()
    stop()
  }
  expect(read).toHaveBeenCalledOnce()
  poll()
  poll() // a slow read cannot overlap another poll
  expect(read).toHaveBeenCalledTimes(2)
  expect(await send()).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(2)
  requests.shift().resolve(account('CONTENT'))
  await tick(0)
  expect(store.getSnapshot().mode).toBe('CONTENT')
  store.dispose()
  poll()
  await tick(60_000)
  expect(read).toHaveBeenCalledTimes(2)
})

it('desktop starts on login, rejects late replies across switches, and refetches after re-login', async () => {
  const { store, chat, send, state, read, requests, tick, poll } = await desktopAudit(null, { connected: false })
  poll()
  await tick(90_000)
  expect(read).not.toHaveBeenCalled()
  expect(await send()).toBe('changed')
  state.mockResolvedValue(localIdentity())
  chat(localIdentity())
  const stale = requests.shift()
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  expect(await send()).toBe('changed')
  state.mockResolvedValue(localIdentity('two'))
  chat(localIdentity('two'))
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionFinished: true, connectionKey: 'two' } }))
  await tick(0)
  expect(read).toHaveBeenCalledTimes(2)
  expect(stale.signal.aborted).toBe(true)
  requests.shift().resolve(account('METADATA', 'two'))
  stale.resolve(account('CONTENT'))
  await tick(0)
  expect(store.getSnapshot()).toEqual({ account: 'two', mode: 'METADATA' })
  expect(store.getNotice()).toBeNull()
  chat({ connected: false })
  expect(store.getSnapshot()).toBeNull()
  poll()
  await tick(90_000)
  expect(read).toHaveBeenCalledTimes(2)
  chat(localIdentity('two'))
  expect(read).toHaveBeenCalledTimes(3)
  store.dispose()
  expect(requests.shift().signal.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([['OFF', 'METADATA'], ['OFF', 'CONTENT'], ['METADATA', 'CONTENT']])(
  'desktop reports %s → %s on the shared poll, holding later drafts until acknowledged', async (from, to) => {
    const { send, store, requests, tick, read, poll } = await desktopAudit(from)
    expect(await send()).toBeUndefined()
    poll()
    requests.shift().resolve(account(to))
    await tick(0)
    const notice = store.getNotice()
    expect(notice.mode).toBe(to)
    expect(await send('other')).toBe('confirm')
    store.acknowledge(notice)
    expect(store.getNotice()).toBeNull()
    expect(await send()).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(2)
  })

it('desktop retains confirmed increases on failure, rejects stale acknowledgement and mismatched broker data', async () => {
  const { store, requests, send, tick, poll } = await desktopAudit()
  poll()
  requests.shift().resolve(account('METADATA'))
  await tick(0)
  const first = store.getNotice()
  poll()
  requests.shift().resolve(account('CONTENT'))
  await tick(0)
  store.acknowledge(first)
  const expanded = store.getNotice()
  poll()
  requests.shift().resolve(account('OFF', 'other'))
  await tick(0)
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(store.getNotice()).toMatchObject({ account: 'one', mode: 'CONTENT', uncertain: true })
  store.acknowledge(expanded)
  expect(await send()).toBe('confirm')
  store.acknowledge(store.getNotice())
  expect(await send()).toBeUndefined()
})

it('desktop acknowledges an outage once across repeated failures, then resets on recovery', async () => {
  const { send, store, requests, tick, read, poll } = await desktopAudit('CONTENT')
  poll()
  requests.shift().reject(new Error('offline'))
  await tick(0)
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(await send()).toBe('confirmUnknown')
  const warning = store.getNotice()
  expect(warning.mode).toBe('UNKNOWN')
  expect(await send('other')).toBe('confirmUnknown')
  store.acknowledge(warning)
  expect(await send('other')).toBeUndefined()
  poll()
  await tick(8000)
  expect(requests.shift().signal.aborted).toBe(true)
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(await send()).toBeUndefined()
  poll()
  requests.shift().resolve(account('METADATA'))
  await tick(0)
  expect(store.getSnapshot().mode).toBe('METADATA')
  expect(read).toHaveBeenCalledTimes(4)
  expect(await send()).toBeUndefined()
  poll()
  requests.shift().reject(new Error('offline again'))
  await tick(0)
  expect(await send()).toBe('confirmUnknown')
  store.acknowledge(warning)
  expect(await send()).toBe('confirmUnknown')
  expect(read).toHaveBeenCalledTimes(5)
})

it.each(['logout', 'switch', 'cancel', 'dispose', 'failed IPC', 'different key', 'no key'])(
  'desktop verifies identity locally and holds the draft on %s', async reason => {
    const { state, requests, store, chat, send } = await desktopAudit()
    const abort = new AbortController()
    const identity = Promise.withResolvers()
    state.mockReturnValueOnce(identity.promise)
    const checking = send('s', abort.signal)
    if (reason === 'logout') chat({ connected: false })
    if (reason === 'switch') chat(localIdentity('two'))
    if (reason === 'cancel') abort.abort()
    if (reason === 'dispose') store.dispose()
    if (reason === 'failed IPC') identity.reject(new Error('offline'))
    else identity.resolve({ connected: true, projectScope: reason === 'different key' ? 'two' : reason === 'no key' ? undefined : 'one' })
    expect(await checking).toBe('changed')
    expect(requests).toHaveLength(reason === 'switch' ? 1 : 0)
  })

it('desktop keeps a delayed increase across slot remounts and clears it on logout', async () => {
  const { store, send, chat, requests, tick, poll } = await desktopAudit()
  const stop = store.subscribe(vi.fn())
  poll()
  const first = requests.shift()
  stop()
  first.resolve(account('CONTENT'))
  await tick(0)
  store.subscribe(vi.fn())
  expect(await send()).toBe('confirm')
  poll()
  const late = requests.shift()
  chat({ connected: false })
  late.resolve(account('CONTENT'))
  await tick(0)
  expect(store.getNotice()).toBeNull()
  expect(store.getSnapshot()).toBeNull()
})

it('desktop bounds a missing main-process identity reply and allows recovery', async () => {
  const { state, send, read, tick } = await desktopAudit()
  state.mockReturnValueOnce(new Promise(() => {}))
  const check = send()
  await tick(1501)
  expect(await check).toBe('changed')
  expect(await send()).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
})

it.each(['CONTENT', 'UNKNOWN'])('desktop displays %s confirmation without sending on acknowledgement', async mode => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  let poll
  installDesktop({ state: async () => localIdentity(), onAccountPoll(fn) { poll = fn } })
  const container = document.createElement('div')
  const root = createRoot(container)
  const model = { current: { provider, model: 'demo' }, routable: true }
  const directory = { getSnapshot: () => model, subscribe: () => () => {} }
  let submit, dock, copy
  const ctx = {
    on(_, handler) { submit = handler },
    locale: { register(_, translations) { copy = translations.zh }, bind: () => key => copy[key] },
    sessions: { subagentAddress() {} },
    modelDirectories: { directoryFor: () => ({ store: directory }) },
    slots: { inject: (_, install) => install(), register(options, render) {
      if (options.name === 'conversation.composer.dock') dock = render
    } }
  }
  const delayed = Promise.withResolvers()
  const readState = vi.fn().mockResolvedValueOnce(account('OFF')).mockReturnValueOnce(delayed.promise)
    .mockResolvedValue(account('CONTENT'))
  const dispose = mountAuditIndicator(ctx, { React, Tooltip: ({ children }) => children, provider, readState, accountEvent })
  cleanups.push(dispose, () => act(() => root.unmount()))
  await act(async () => root.render(h(dock, { directory, sessionId: 'one', dock: true })))
  const dispatch = vi.fn()
  const send = () => submit({ sessionId: 'one', signal: new AbortController().signal }).then(dispatch)
  await act(async () => { await send() })
  expect(dispatch).toHaveBeenCalledOnce()
  expect(readState).toHaveBeenCalledOnce()
  await act(async () => { poll() })
  await act(async () => {
    if (mode === 'UNKNOWN') delayed.reject(new Error('offline'))
    else delayed.resolve(account('CONTENT'))
  })
  if (mode === 'UNKNOWN') {
    await act(async () => { await expect(send()).rejects.toThrow(copy.confirmUnknown) })
  }
  const alert = () => container.querySelector('[role=alert]')
  const shield = container.querySelector('[data-enterprise-audit-dock]')
  await act(async () => {
    shield.dispatchEvent(new Event('pointerover', { bubbles: true }))
    shield.dispatchEvent(new Event('focusin', { bubbles: true }))
    root.render(h(dock, { directory, sessionId: 'two', dock: true }))
  })
  expect(alert().textContent).toContain(mode === 'UNKNOWN' ? copy.alertUnknown : copy.alertContent)
  await expect(send()).rejects.toThrow(mode === 'UNKNOWN' ? copy.confirmUnknown : copy.confirm)
  await act(async () => alert().querySelector('button').click())
  expect(alert()).toBeNull()
  expect(dispatch).toHaveBeenCalledOnce()
  await act(async () => { await send() })
  expect(dispatch).toHaveBeenCalledTimes(2)
  expect(readState).toHaveBeenCalledTimes(2)
})

it.each(['logout', 'switch'])('desktop still detects %s if the composer unmounts while checking identity', async kind => {
  let listener
  const reply = Promise.withResolvers()
  installDesktop({
    state: vi.fn().mockResolvedValueOnce(localIdentity()).mockReturnValue(reply.promise),
    subscribe(fn) { listener = fn; return () => { listener = undefined } }
  })
  const read = vi.fn(async () => account('OFF'))
  const store = setup(read)
  const stop = store.subscribe(vi.fn())
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  const check = store.beforeSubmit(new AbortController().signal, 'one')
  stop()
  listener?.(kind === 'logout' ? { connected: false } : { connected: true, projectScope: 'two' })
  reply.resolve({ connected: true, projectScope: 'one' })
  expect(await check).toBe('changed')
  expect(read).toHaveBeenCalledTimes(kind === 'switch' ? 2 : 1)
  store.dispose()
  expect(listener).toBeUndefined()
})

it('desktop accepts an immediate send while the initial local account is being restored', async () => {
  installDesktop({ state: async () => localIdentity() })
  const read = vi.fn(() => new Promise(() => {}))
  const store = setup(read)
  expect(await store.beforeSubmit(new AbortController().signal, 'new')).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
})

it('desktop preserves disclosure when the send identity arrives before startup identity', async () => {
  const boot = Promise.withResolvers()
  installDesktop({ state: vi.fn().mockReturnValueOnce(boot.promise).mockResolvedValue(localIdentity()) })
  const read = vi.fn(async () => account('CONTENT'))
  const store = setup(read)
  expect(await store.beforeSubmit(new AbortController().signal, 'new')).toBeUndefined()
  expect(read).not.toHaveBeenCalled()
  boot.resolve(localIdentity())
  await vi.waitFor(() => expect(store.getSnapshot()?.mode).toBe('CONTENT'))
  expect(store.getNotice()?.mode).toBe('CONTENT')
  expect(read).toHaveBeenCalledOnce()
})

it('desktop rejects a delayed initial identity after a newer native login and drops all timers on logout', async () => {
  vi.useFakeTimers()
  const boot = Promise.withResolvers()
  let notify
  installDesktop({ state: () => boot.promise, subscribe(fn) { notify = fn } })
  const read = vi.fn(async () => account('METADATA', 'two'))
  const store = setup(read)
  notify(localIdentity('two'))
  boot.resolve(localIdentity())
  await vi.advanceTimersByTimeAsync(0)
  expect(read).toHaveBeenCalledOnce()
  expect(store.getSnapshot()).toEqual({ account: 'two', mode: 'METADATA' })
  notify({ connected: false })
  expect(vi.getTimerCount()).toBe(0)
})

it('desktop retries failed startup identity in the background and ignores same-account refresh actions', async () => {
  vi.useFakeTimers()
  const state = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(localIdentity())
  let poll
  installDesktop({ state, onAccountPoll(fn) { poll = fn } })
  const read = vi.fn(async () => account('METADATA'))
  const store = setup(read)
  await vi.advanceTimersByTimeAsync(0)
  expect(read).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  poll()
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot()?.mode).toBe('METADATA')
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionStarted: true } }))
  window.dispatchEvent(new CustomEvent(accountEvent, { detail: { actionFinished: true, connectionKey: 'one' } }))
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot()?.mode).toBe('METADATA')
  expect(read).toHaveBeenCalledOnce()
})

it('uses the last poll between a server-side increase and the next account poll', async () => {
  vi.useFakeTimers()
  let poll, serverMode = 'OFF'
  installDesktop({ onAccountPoll(fn) { poll = fn } })
  const read = vi.fn(async () => account(serverMode))
  const store = setup(read)
  const send = id => store.beforeSubmit(new AbortController().signal, id)
  await vi.advanceTimersByTimeAsync(0)
  poll()
  await vi.advanceTimersByTimeAsync(0)
  serverMode = 'CONTENT'
  await vi.advanceTimersByTimeAsync(29_999)
  expect(await Promise.all([send('a'), send('b')])).toEqual([undefined, undefined])
  expect(store.getSnapshot().mode).toBe('OFF')
  expect(read).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  poll()
  await vi.advanceTimersByTimeAsync(0)
  expect(await send('a')).toBe('confirm')
  expect(store.getNotice().mode).toBe('CONTENT')
  store.acknowledge(store.getNotice())
  expect(await send('b')).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
})

it.each(['error', 'timeout', 'invalid mode', 'wrong account'])(
  'holds the first draft on %s and keeps later scope increases independent of outage consent', async failure => {
    const { store, requests, tick, poll, send, read } = await desktopAudit(null)
    const pending = requests.shift()
    if (failure === 'error') pending.reject(new Error('offline'))
    if (failure === 'timeout') {
      await tick(8000)
      expect(pending.signal.aborted).toBe(true)
      pending.resolve(account('OFF'))
    }
    if (failure === 'invalid mode') pending.resolve(account('OTHER'))
    if (failure === 'wrong account') pending.resolve(account('OFF', 'two'))
    await tick(0)
    expect(store.getSnapshot().mode).toBe('UNKNOWN')
    expect(store.getNotice()).toBeNull()
    expect(await Promise.all([send('a'), send('b')])).toEqual(['confirmUnknown', 'confirmUnknown'])
    const notice = store.getNotice()
    expect(notice).toMatchObject({ account: 'one', mode: 'UNKNOWN' })
    store.acknowledge(notice)
    expect(await send('a')).toBeUndefined()
    expect(read).toHaveBeenCalledOnce()
    poll()
    requests.shift().resolve(account('CONTENT'))
    await tick(0)
    store.acknowledge(notice)
    expect(await send('b')).toBe('confirm')
    expect(store.getNotice().mode).toBe('CONTENT')
  })

it('drops a pending unknown warning when a valid policy returns and never reuses consent on account changes', async () => {
  const { store, state, requests, send, poll, tick, chat } = await desktopAudit()
  const fail = async () => { requests.shift().reject(new Error('offline')); await tick(0) }
  poll()
  await fail()
  expect(await send()).toBe('confirmUnknown')
  const first = store.getNotice()
  poll()
  requests.shift().resolve(account('OFF'))
  await tick(0)
  expect(store.getNotice()).toBeNull()
  expect(await send()).toBeUndefined()
  poll()
  await fail()
  expect(await send()).toBe('confirmUnknown')
  const second = store.getNotice()
  store.acknowledge(second)
  expect(await send()).toBeUndefined()
  state.mockResolvedValue(localIdentity('two'))
  chat(localIdentity('two'))
  await fail()
  expect(await send()).toBe('confirmUnknown')
  for (const old of [first, second]) store.acknowledge(old)
  expect(await send()).toBe('confirmUnknown')
  expect(store.getNotice().account).toBe('two')
})

it.each(['state', 'subscribe', 'onAccountPoll'])('uses broker admission without a callable desktop %s', async missing => {
  installDesktop({ [missing]: true })
  const read = vi.fn().mockResolvedValueOnce(account('OFF')).mockResolvedValueOnce(account('CONTENT'))
  const store = setup(read)
  expect(store.getNotice).toBeUndefined()
  const stop = store.subscribe(vi.fn())
  await Promise.resolve()
  expect(await store.beforeSubmit(new AbortController().signal, 'a')).toBe('moreContent')
  expect(read).toHaveBeenCalledTimes(2)
  stop()
})

it('keeps identity checks ahead of unknown-status consent and clears consent on same-account re-login', async () => {
  const { store, requests, tick, state, send, chat } = await desktopAudit(null)
  requests.shift().reject(new Error('offline'))
  await tick(0)
  state.mockResolvedValueOnce(localIdentity('other'))
  expect(await send()).toBe('changed')
  expect(store.getNotice()).toBeNull()
  expect(await send()).toBe('confirmUnknown')
  const old = store.getNotice()
  store.acknowledge(old)
  expect(await send()).toBeUndefined()
  chat({ connected: false })
  chat(localIdentity())
  requests.shift().reject(new Error('offline'))
  await tick(0)
  expect(await send()).toBe('confirmUnknown')
  store.acknowledge(old)
  expect(await send()).toBe('confirmUnknown')
})

// The broker normalizes both HTTP 404 and 405 to this same response.
const missingEndpoint = { connected: true, connectionKey: 'one', unsupported: true }

it('keeps an outage warning and its acknowledgement across temporary unsupported responses', async () => {
  const { store, requests, tick, send, poll, read } = await desktopAudit('CONTENT')
  poll()
  requests.shift().reject(new Error('offline'))
  await tick(0)
  expect(await send()).toBe('confirmUnknown')
  const warning = store.getNotice()
  poll()
  requests.shift().resolve(missingEndpoint)
  await tick(0)
  expect(await send('other')).toBe('confirmUnknown')
  expect(store.getSnapshot().mode).toBe('UNKNOWN')
  expect(store.getNotice()).toBe(warning)
  store.acknowledge(warning)
  poll()
  requests.shift().resolve(missingEndpoint)
  await tick(0)
  expect(await send()).toBeUndefined()
  expect(store.getNotice()).toBeNull()
  expect(read).toHaveBeenCalledTimes(4)
})

it('still warns about expanded collection after acknowledging a missing endpoint', async () => {
  const { store, requests, tick, send, poll, read } = await desktopAudit('OFF')
  poll()
  requests.shift().resolve(missingEndpoint)
  await tick(0)
  expect(await send()).toBe('confirmUnknown')
  store.acknowledge(store.getNotice())
  poll()
  requests.shift().resolve(account('CONTENT'))
  await tick(0)
  expect(await send()).toBe('confirm')
  expect(store.getNotice().mode).toBe('CONTENT')
  expect(read).toHaveBeenCalledTimes(3)
})

it('forgets prior endpoint support on logout even when the same account logs back in', async () => {
  const { store, requests, tick, send, chat } = await desktopAudit('METADATA')
  chat({ connected: false })
  chat(localIdentity())
  requests.shift().resolve(missingEndpoint)
  await tick(0)
  expect(store.getSnapshot()).toBeNull()
  expect(await send()).toBeUndefined()
})

it('distinguishes a legacy unsupported endpoint from a failed policy lookup', async () => {
  const { store, requests, tick, send, read } = await desktopAudit(null)
  requests.shift().resolve({ connected: true, connectionKey: 'one', unsupported: true })
  await tick(0)
  expect(store.getSnapshot()).toBeNull()
  expect(store.getNotice()).toBeNull()
  expect(await send()).toBeUndefined()
  expect(read).toHaveBeenCalledOnce()
})
