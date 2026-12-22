import { expect, it, vi } from 'vitest'
import { createCollectionCounts } from '../packages/dsh-desktop-enterprise/workbench-counts-client.js'

it('counts saved favorites and refreshes after changes', async () => {
  let items = [{ id: 'a' }, { id: 'b' }]
  const store = createCollectionCounts(async () => ({ accountKey: 'account', items }))
  const listener = vi.fn(), stop = store.subscribe(listener)
  await store.refresh()
  expect(store.getSnapshot()).toEqual({ favorites: 2, installed: 0 })
  items = []
  await store.refresh()
  expect(store.getSnapshot().favorites).toBe(0)
  expect(listener).toHaveBeenCalledTimes(2)
  stop(); store.dispose()
})

it('discards malformed account responses and clears unavailable account counts', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let mode = 'ready'
  const store = createCollectionCounts(async () => {
    if (mode === 'denied') throw Object.assign(new Error('signed out'), { status: 401 })
    return mode === 'malformed' ? { items: [1] } : { accountKey: 'a', items: [1] }
  })
  await store.refresh()
  mode = 'malformed'; await store.refresh()
  expect(store.getSnapshot()).toEqual({ favorites: null, installed: null })
  mode = 'denied'; await store.refresh({ reset: true })
  expect(store.getSnapshot()).toEqual({ favorites: 0, installed: 0 })
  // Signing in again resets the counts once more, which is the read that brings this account back.
  mode = 'ready'; await store.refresh({ reset: true })
  expect(store.getSnapshot()).toEqual({ favorites: 1, installed: 0 })
  store.dispose(); warn.mockRestore()
})

it('does not publish an obsolete refresh or results after disposal', async () => {
  const pending = []
  const store = createCollectionCounts(() => new Promise(resolve => pending.push(resolve)))
  const first = store.refresh(), second = store.refresh()
  pending[1]({ accountKey: 'b', items: [1, 2] })
  await second
  pending[0]({ accountKey: 'a', items: [1] })
  await first
  expect(store.getSnapshot().favorites).toBe(2)
  const last = store.refresh(); store.dispose()
  pending[2]({ accountKey: 'c', items: [] })
  await last
  expect(store.getSnapshot().favorites).toBe(2)
})
