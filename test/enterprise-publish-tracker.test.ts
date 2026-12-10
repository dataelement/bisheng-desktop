import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isActivePublishState, PublishTracker, TRACKER_FIRST_DELAY_MS, TRACKER_MAX_DELAY_MS, type TrackerEvent } from '../packages/dsh-desktop-enterprise/desktop/publish-tracker'

const roots: string[] = []
beforeEach(() => { vi.useFakeTimers() })
afterEach(async () => { vi.useRealTimers(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function fixture(states: Record<string, string[]>) {
  const root = await mkdtemp(join(tmpdir(), 'publish-tracker-')); roots.push(root)
  const file = join(root, 'tracking.json')
  const polls: string[] = []
  const events: TrackerEvent[] = []
  const poll = vi.fn(async (item: { path: string }) => {
    polls.push(item.path)
    const queue = states[item.path] ?? []
    const state = queue.length > 1 ? queue.shift()! : queue[0]
    return state === undefined ? null : { state, approvers: ['王五'], packageName: '@acme/visits' }
  })
  const tracker = new PublishTracker({ file, poll, changed: event => { events.push(event) } })
  return { root, file, tracker, poll, polls, events }
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

describe('publish progress tracker', () => {
  it('knows which states are still in flight', () => {
    expect(isActivePublishState('publish', 'waiting_approval')).toBe(true)
    expect(isActivePublishState('publish', 'online')).toBe(false)
    expect(isActivePublishState('apply', 'pending')).toBe(true)
    expect(isActivePublishState('apply', 'approved')).toBe(false)
  })

  it('polls only while something is in flight, slows down while nothing changes and resets on change', async () => {
    const { tracker, poll, events, file } = await fixture({ '/p': ['submitted', 'submitted', 'waiting_approval', 'waiting_approval', 'online'] })
    await tracker.track('/p', 'publish', 'submitted', { name: 'visits' })
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject([{ path: '/p', action: 'publish', state: 'submitted', name: 'visits' }])
    expect(poll).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(TRACKER_FIRST_DELAY_MS)
    expect(poll).toHaveBeenCalledTimes(1)                       // 10s: still submitted → back off to 15s
    await vi.advanceTimersByTimeAsync(14_000)
    expect(poll).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(poll).toHaveBeenCalledTimes(2)                       // 25s: still submitted → 22.5s
    await vi.advanceTimersByTimeAsync(22_500)
    expect(poll).toHaveBeenCalledTimes(3)                       // change to waiting_approval → notify, back to 10s
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ previous: 'submitted', item: { state: 'waiting_approval', packageName: '@acme/visits' } })
    await vi.advanceTimersByTimeAsync(TRACKER_FIRST_DELAY_MS)
    expect(poll).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(poll).toHaveBeenCalledTimes(5)                       // online → finished, untracked, no more polling
    expect(events[1]).toMatchObject({ previous: 'waiting_approval', item: { state: 'online' } })
    expect(tracker.list()).toEqual([])
    await tracker.settled()
    await expect(readFile(file, 'utf8')).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(TRACKER_MAX_DELAY_MS * 3)
    expect(poll).toHaveBeenCalledTimes(5)
  })

  it('caps the interval at one minute and tolerates poll failures', async () => {
    const { tracker, poll } = await fixture({ '/q': ['pending'] })
    await tracker.track('/q', 'apply', 'pending')
    for (const delay of [10_000, 15_000, 22_500, 33_750, 50_625, 60_000, 60_000]) {
      const before = poll.mock.calls.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(poll).toHaveBeenCalledTimes(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(poll).toHaveBeenCalledTimes(before + 1)
    }
    poll.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(TRACKER_MAX_DELAY_MS)
    expect(tracker.list()).toHaveLength(1)
    tracker.stop()
    await vi.advanceTimersByTimeAsync(TRACKER_MAX_DELAY_MS * 2)
    expect(poll).toHaveBeenCalledTimes(8)
  })

  it('restores in-flight items after a restart, drops finished ones and untracks on a terminal state', async () => {
    const first = await fixture({})
    await first.tracker.track('/a', 'publish', 'waiting_approval', { packageName: '@acme/a' })
    await first.tracker.track('/b', 'apply', 'pending')
    await first.tracker.track('/c', 'publish', 'online')
    first.tracker.stop()
    const polls: string[] = []
    const events: TrackerEvent[] = []
    const second = new PublishTracker({ file: first.file, poll: async item => { polls.push(item.path); return item.path === '/a' ? { state: 'rejected', rejectReason: '再改改' } : { state: 'pending' } }, changed: event => { events.push(event) } })
    await second.restore()
    expect(second.list().map(item => item.path).sort()).toEqual(['/a', '/b'])
    await vi.advanceTimersByTimeAsync(TRACKER_FIRST_DELAY_MS)
    await flush()
    expect(polls.sort()).toEqual(['/a', '/b'])
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ item: { path: '/a', state: 'rejected', packageName: '@acme/a' }, progress: { rejectReason: '再改改' } })
    expect(second.list().map(item => item.path)).toEqual(['/b'])
    await second.settled()
    expect(JSON.parse(await readFile(first.file, 'utf8'))).toMatchObject([{ path: '/b' }])
    await second.track('/b', 'apply', 'approved')
    expect(second.list()).toEqual([])
    second.stop()
  })
})
