import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { shippedFixture } from './enterprise-harness-fixture.mjs'
import { afterEach, expect, it, vi } from 'vitest'

const source = readFileSync(new URL('../packages/dsh-desktop-enterprise/client.js', import.meta.url), 'utf8')
const start = source.indexOf('    function bindEnterpriseModelSync(')
const end = source.indexOf('    async function api(', start)
const accountChanged = 'dsh-desktop:enterprise-account-changed'
let dispose

afterEach(() => { dispose?.(); dispose = undefined; vi.useRealTimers() })

function fixture(realApi = false) {
  vi.useFakeTimers()
  const window = Object.assign(new EventTarget(), { setTimeout, clearTimeout, setInterval, clearInterval })
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const api = vi.fn(async () => ({}))
  const warn = vi.fn()
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }))
  const apiEnd = source.indexOf('    function usageText(', end)
  const bind = vm.runInNewContext(`${realApi ? shippedFixture(source).declarations('bindEnterpriseModelSync') : source.slice(start, end)}; bindEnterpriseModelSync`, {
    window, document, ...(realApi ? { fetch, CustomEvent: class extends Event {} } : { api }), AbortController, ACCOUNT_CHANGED_EVENT: accountChanged, console: { warn },
    MODEL_CATALOG_SYNC_TIMEOUT_MS: 90_000
  })
  return { window, document, api, fetch, warn, start(onState) { dispose = bind(onState) } }
}

it('refreshes on startup, foreground focus, account changes and the no periodic polling', async () => {
  const f = fixture()
  f.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api).toHaveBeenCalledWith('/api/enterprise.models.refresh', {}, expect.any(AbortSignal))
  f.window.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(0)
  f.window.dispatchEvent(new Event(accountChanged))
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.api).toHaveBeenCalledTimes(3)
  f.document.visibilityState = 'hidden'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.api).toHaveBeenCalledTimes(3)
  f.document.visibilityState = 'visible'
  f.document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api).toHaveBeenCalledTimes(4)
})

it('coalesces simultaneous foreground events and cancels requests and listeners on disposal', async () => {
  const f = fixture()
  f.api.mockImplementation(() => new Promise(() => {}))
  f.start()
  const signal = f.api.mock.calls[0][2]
  f.window.dispatchEvent(new Event('focus'))
  f.document.dispatchEvent(new Event('visibilitychange'))
  expect(f.api).toHaveBeenCalledTimes(1)
  dispose()
  expect(signal.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
  f.window.dispatchEvent(new Event('focus'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.api).toHaveBeenCalledTimes(1)
})

it('retries after a failed refresh and bounds each request lifetime', async () => {
  const f = fixture()
  f.api.mockRejectedValueOnce(new Error('offline'))
  f.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(f.warn).toHaveBeenCalledTimes(1)
  f.api.mockImplementation((_path, _body, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
  }))
  f.window.dispatchEvent(new Event('focus'))
  const signal = f.api.mock.calls[1][2]
  await vi.advanceTimersByTimeAsync(90_000)
  expect(signal.aborted).toBe(true)
  f.window.dispatchEvent(new Event('focus'))
  expect(f.api).toHaveBeenCalledTimes(3)
})

it('refreshes again when the account changes during an in-flight request', async () => {
  const f = fixture()
  let finish
  f.api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  f.start()
  f.window.dispatchEvent(new Event(accountChanged))
  expect(f.api).toHaveBeenCalledTimes(1)
  finish({})
  await vi.advanceTimersByTimeAsync(0)
  expect(f.api).toHaveBeenCalledTimes(2)
})

it('does not recursively refresh after a successful real API response', async () => {
  const f = fixture(true)
  f.start()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(f.fetch).toHaveBeenCalledTimes(1)
  f.window.dispatchEvent(new Event(accountChanged))
  await vi.advanceTimersByTimeAsync(0)
  expect(f.fetch).toHaveBeenCalledTimes(2)
})

it('hands each refreshed account state to the caller and stops after disposal', async () => {
  const f = fixture()
  const onState = vi.fn()
  const state = { connected: true, models: [{ id: 'bisheng:1', pricing_hint: { ratio: '2.00', base: false, free: false } }] }
  let finish
  f.api.mockResolvedValueOnce(state).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  f.start(onState)
  await vi.advanceTimersByTimeAsync(0)
  expect(onState).toHaveBeenCalledWith(state)
  f.window.dispatchEvent(new Event('focus'))
  dispose()
  finish({ connected: false, models: [] })
  await vi.advanceTimersByTimeAsync(0)
  expect(onState).toHaveBeenCalledTimes(1)
})
