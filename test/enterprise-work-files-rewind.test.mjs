import { expect, it, vi } from 'vitest'
import { observeWorkTurns } from '../packages/dsh-desktop-enterprise/work-files.js'

const rewind = {
  id: 'replacement', header: { origin: 'rewind', parentSession: 'archived', isSeeded: true },
  inheritedEventCount: 3, firstLiveSeq: 7
}

function delivery(turn, seq) {
  return [
    { type: 'turn/start', seq, data: { turn } },
    { type: 'deliverables/presented', seq: seq + 1, data: { turn, callId: 'call', files: [{ path: '/team/report.xlsx' }] } },
    { type: 'turn/end', seq: seq + 2, time: 1000, data: { turn, reason: { kind: 'completed' } } }
  ]
}

it('attributes only a new live turn to the replacement session after rewind and restore', () => {
  const receive = vi.fn()
  const emit = observeWorkTurns(receive)
  // A restored rewind has an inherited prefix, a seed marker, then its own prior turns.
  for (const event of [...delivery(1, 0), ...delivery(2, 4)]) emit(rewind, event, 'bob')
  expect(receive).not.toHaveBeenCalled()
  for (const event of delivery(3, 7)) emit(rewind, event, 'bob')
  expect(receive.mock.calls).toEqual([['bob', [
    { sessionId: 'replacement', seq: 8, index: 0, end: 9, time: 1000 }
  ]]])
})

it('does not assign a turn across accounts or promote side and delegated sessions', () => {
  const receive = vi.fn()
  const emit = observeWorkTurns(receive)
  const [start, file, end] = delivery(3, 7)
  emit(rewind, start, 'alice')
  emit(rewind, file, 'bob')
  emit(rewind, end, 'bob')
  for (const header of [{ origin: 'side' }, { origin: 'subagent' }, { origin: 'rewind', delegationDepth: 1 }]) {
    const child = { ...rewind, header: { ...rewind.header, ...header } }
    for (const event of [start, file, end]) emit(child, event, 'bob')
  }
  expect(receive).not.toHaveBeenCalled()
})
