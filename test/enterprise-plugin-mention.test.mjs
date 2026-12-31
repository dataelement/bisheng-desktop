import { describe, expect, it, vi } from 'vitest'
import { mountPluginMentions } from '../packages/dsh-desktop-enterprise/plugin-mention-client.js'
import { installPluginMentions } from '../packages/dsh-desktop-enterprise/plugin-mention.js'
import { formatMention, nextMention } from '../packages/dsh-desktop-enterprise/plugin-mention-grammar.js'

const ref = 'a'.repeat(64)
const second = 'b'.repeat(64)
const item = { ref, name: 'contract-helper', title: '合同助手', description: 'Legal Review', version: '1.2.0' }
const wire = '@[合同助手](bisheng-plugin:v1:' + ref + ')'
const local = '@[合同助手](dsh-plugin:contract-helper)'
const signal = new AbortController().signal
const row = { ...item, bundle: 'enterprise:never-send-to-model', config: 'private-config' }

function client() {
  const events = new EventTarget()
  const listeners = new Map()
  const subscribe = (name, fn) => {
    listeners.set(name, fn)
    return () => listeners.delete(name)
  }
  const api = vi.fn(async (_path, body) => ({ items: body ? body.refs.map(id => id === ref ? row : { ref: id, unavailable: true }) : [item] }))
  const openBundle = vi.fn()
  let source, copy
  const unregister = vi.fn()
  const dispose = mountPluginMentions({
    locale: { register: (_, value) => { copy = value.zh; return () => {} }, bind: () => key => copy[key] },
    inputTriggers: { registerSource(value) { source = value; return unregister } },
    uiConversation: { userText: { register: () => () => {} } },
    slots: { inject: () => () => {} },
    remote: { $on: subscribe }, on: subscribe, get: () => ({ openBundle })
  }, { React: {}, primitives: {}, api, accountEvent: 'account', events })
  return { api, events, listeners, openBundle, unregister, dispose, get source() { return source } }
}

function host(resolveReferences) {
  let hook
  installPluginMentions({ on(name, handle) { expect(name).toBe('agent/pre-step'); hook = handle; return () => {} } }, { resolveReferences })
  return (messages, kind = 'enter', abort = signal) => hook({ signal: abort }, async () => ({ kind, messages }))
}
const message = (text, kind = 'user') => ({ source: { kind }, content: [{ type: 'text', text }] })

describe('enterprise plugin references', () => {
  it('round trips literal brackets and backslashes without matching old, malformed or nested references', () => {
    const title = 'a [x] \\ @['
    const value = formatMention({ title, ref })
    expect(nextMention(local + value, 0)).toMatchObject({ label: title, ref, start: local.length, end: local.length + value.length })
    for (const invalid of [local, wire.replace('v1', 'v2'), wire.replace(ref, 'abc'), wire.replace(ref, ref + '0'), wire.replace('合同助手', 'a\nb')]) {
      expect(nextMention(invalid, 0)).toBeUndefined()
    }
    expect(nextMention(formatMention({ title: local, ref }), 0).label).toBe(local)
  })

  it('leaves ordinary sources first, batches validation and resolves navigation only by current identity', async () => {
    const c = client()
    expect(c.source.order).toBeGreaterThan(1)
    for (const query of ['', '合', 'HELPER', 'review']) {
      const [candidate] = await c.source.candidates({}, { signal, query })
      expect(candidate).toMatchObject({ section: '企业插件', label: item.title, value: wire })
      expect(c.source.onPick({ candidate }).insert).toMatchObject({ ref: wire, clipboardText: wire })
    }
    c.api.mockClear()
    const validate = id => c.source.codec.serialize(wire.replace(ref, id), signal)
    const results = await Promise.allSettled([validate(ref), validate(second), validate(ref)])
    expect(results.map(x => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(c.api).toHaveBeenCalledTimes(1)
    expect(c.api.mock.calls[0][1].refs).toEqual([ref, second])
    expect(c.source.openReference({}, { ref: local })).toBe(false)
    expect(c.source.openReference({}, { ref: wire })).toBe(true)
    await vi.waitFor(() => expect(c.openBundle).toHaveBeenCalledWith(row.bundle))
    c.dispose()
    expect(c.listeners.size).toBe(0)
  })

  it('drops stale account results, failed reads and stale clicks without suppressing other sources', async () => {
    const c = client()
    const { promise, resolve } = Promise.withResolvers()
    c.api.mockReturnValueOnce(promise)
    const pending = c.source.candidates({}, { signal, query: '' })
    c.events.dispatchEvent(new Event('account'))
    resolve({ items: [item] })
    expect(await pending).toEqual([])
    expect(c.unregister).not.toHaveBeenCalled()
    c.api.mockRejectedValueOnce(new Error('offline'))
    expect(await c.source.candidates({}, { signal, query: '' })).toEqual([])
    const [candidate] = await c.source.candidates({}, { signal, query: '' })
    c.listeners.get('plugin-manager/changed')()
    expect(c.source.onPick({ candidate })).toBeUndefined()
    c.api.mockRejectedValueOnce(Object.assign(new Error(), { errorCode: 'session_expired' }))
    await expect(c.source.codec.serialize(wire, signal)).rejects.toThrow(/登录/)
    c.dispose()
    expect(c.unregister).toHaveBeenCalledOnce()
  })

  it('leaves ordinary and rejected turns alone, appends only current scope metadata once', async () => {
    const lookup = vi.fn(async () => [row])
    const run = host(lookup)
    const existing = [message(local), message(wire, 'plugin-reference')]
    expect((await run(existing)).messages).toBe(existing)
    expect((await run([message(wire)], 'reject')).kind).toBe('reject')
    expect(lookup).not.toHaveBeenCalled()
    const input = [message(wire.replace('合同助手', '伪造标题') + wire + local), ...existing]
    const { messages } = await run(input)
    expect(lookup).toHaveBeenCalledExactlyOnceWith([ref])
    expect(messages.slice(0, -1)).toEqual(input)
    expect(messages.at(-1).source).toMatchObject({ kind: 'enterprise-plugin-reference', form: 'recall' })
    const metadata = JSON.stringify(messages.at(-1))
    expect(metadata).toContain(item.name)
    expect(metadata).toContain(item.title)
    expect(metadata).not.toMatch(/private-config|never-send|伪造标题/)
  })

  it('does not reject a mixed batch when an enterprise plugin disappears or the host fails', async () => {
    for (const resolve of [async () => [{ ref, unavailable: true }], async () => { throw new Error('secret') }]) {
      const input = [message(wire), message(local)]
      const result = await host(resolve)(input)
      expect(result.kind).toBe('enter')
      expect(result.messages.slice(0, 2)).toEqual(input)
      expect(JSON.stringify(result.messages.at(-1))).toContain('unavailable')
      expect(JSON.stringify(result.messages.at(-1))).not.toMatch(/secret|contract-helper/)
    }
  })
})
