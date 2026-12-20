import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { AgentRegistry, assembleContextFor } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { LlmRuntime, LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { applyWorkCapabilities } from '../packages/dsh-desktop-enterprise/work-capabilities.js'

const contexts = []
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })
const name = 'mcp__bisheng__bisheng_tool_38'
const tool = { name: 'bisheng_tool_38', description: 'Weather fixture', inputSchema: { type: 'object', properties: {} } }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  for (const plugin of [SessionStore, SessionProjectionRegistry, PersistedSessionDataService, AgentRegistry, SystemPrompt, ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(plugin)
  const requests = []
  let nextToolCall = false
  class Model extends LlmAdapter {
    async *stream(request) {
      requests.push(request)
      if (nextToolCall) {
        nextToolCall = false
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'bisheng_tool_38', argumentsDelta: '{}' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1', name: 'bisheng_tool_38', arguments: '{}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'Done' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['fixture'], new Model())
  let enabled = true, catalogError, hold, account = { connected: true, connectionKey: 'account-a' }
  let api, route, reads = 0
  const mounted = ctx.plugin({
    inject: ['tools', 'sessions'],
    apply(scoped) {
      api = applyWorkCapabilities({
        tools: scoped.tools, sessions: scoped.sessions, logger: scoped.logger,
        on: scoped.on.bind(scoped), effect: scoped.effect.bind(scoped),
        connection: { fetch: { register(value) { route = value } } }
      }, {
        state: () => account, refreshState: async () => {},
        request: async ({ message }) => {
          if (message.method.startsWith('notifications/')) return null
          let result
          if (message.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
          else if (message.method === 'tools/list') {
            reads++
            const snapshot = { tools: enabled ? [tool] : [] }
            if (hold) { const gate = hold; hold = undefined; gate.started.resolve(); await gate.finish.promise }
            if (catalogError) throw new Error(catalogError)
            result = snapshot
          } else if (message.method === 'tools/call') result = { content: [{ type: 'text', text: 'ok' }] }
          else throw new Error('Unexpected call: ' + message.method)
          return { jsonrpc: '2.0', id: message.id, result }
        }
      })
    }
  })
  await mounted
  await api.sync()
  let sequence = 0
  const create = options => ctx.agents.create({ sessionId: SessionId('fixture-' + ++sequence), agentOptions: { provider: 'fixture', model: 'test' }, ...options })
  const assemble = handle => ctx.systemPrompt.assemble(assembleContextFor(handle.agent))
  return {
    ctx, api, requests, mounted, create, assemble,
    setEnabled(value) { enabled = value }, setError(value) { catalogError = value },
    toolNext() { nextToolCall = true },
    logout() { account = { connected: false }; api.clear() },
    switchAccount() { account = { connected: true, connectionKey: 'account-b' }; api.clear() },
    reads: () => reads,
    holdNext() { hold = { started: deferred(), finish: deferred() }; return hold },
    refresh: () => route.fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'refresh' }) })),
    async send(handle) {
      handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '北京天气' }] }), 'next-turn', true)
      await handle.agent.whenIdle()
    }
  }
}

it('uses the saved availability in the first actual model request of a new session', async () => {
  const f = await fixture()
  f.api.clear()
  f.setEnabled(false)
  const handle = await f.create()
  await f.send(handle)
  expect(f.requests).toHaveLength(1)
  expect(f.requests[0].tools?.map(tool => tool.name) ?? []).toEqual([])
})

it('reuses warmup across agents and twenty steps', async () => {
  const f = await fixture()
  const before = f.reads()
  const handle = await f.create()
  await f.create()
  expect(f.reads()).toBe(before)
  for (let i = 0; i < 20; i++) await f.send(handle)
  expect(f.requests).toHaveLength(20)
  expect(f.requests[1].tools.map(tool => tool.name)).toContain(name)
  expect(f.reads()).toBe(before)
  f.setEnabled(false)
  expect((await f.refresh()).status).toBe(200)
  await f.send(handle)
  expect(f.requests[20].tools?.map(tool => tool.name) ?? []).toEqual([])
  expect(f.reads()).toBe(before + 1)
})

it('does not refresh the shared catalog between steps of one turn', async () => {
  const f = await fixture()
  const handle = await f.create()
  const before = f.reads()
  f.toolNext()
  await f.send(handle)
  expect(f.requests).toHaveLength(2)
  expect(f.requests[0].tools.map(tool => tool.name)).toContain(name)
  expect(f.requests[1].tools.map(tool => tool.name)).toContain(name)
  expect(f.reads()).toBe(before)
})

it('holds a model request through rapid saves and coalesces trailing reads', async () => {
  const f = await fixture(), handle = await f.create(), gate = f.holdNext()
  const first = f.api.refresh()
  await gate.started.promise
  const send = f.send(handle)
  await new Promise(resolve => setImmediate(resolve))
  expect(f.requests).toHaveLength(0)
  const saves = [false, true, false].map(value => {
    f.setEnabled(value)
    return f.api.refresh()
  })
  gate.finish.resolve()
  await Promise.all([first, send, ...saves])
  expect(f.reads()).toBe(3)
  expect(f.requests[0].tools ?? []).toEqual([])
})

it('refreshes immediately after save and waits past a pre-save catalog response', async () => {
  const f = await fixture()
  const handle = await f.create()
  const hold = f.holdNext()
  // The restored V1.3 catalog cache only re-reads on an explicit refresh.
  const background = f.api.sync({ force: true })
  await hold.started.promise
  f.setEnabled(false)
  const refreshed = f.refresh()
  hold.finish.resolve()
  await background
  expect((await refreshed).status).toBe(200)
  expect((await f.assemble(handle)).tools.map(tool => tool.name)).toEqual([])
  expect(f.ctx.tools.getAll()).toEqual([])
  // initial sync + background refresh + saved-availability refresh
  expect(f.reads()).toBe(3)
})

it('clears stale registrations when the save refresh fails and recovers through an explicit refresh', async () => {
  const f = await fixture()
  expect(f.ctx.tools.getAll().map(tool => tool.name)).toContain(name)
  f.setError('catalog unavailable')
  expect((await f.refresh()).status).toBe(400)
  const handle = await f.create()
  expect(f.ctx.tools.getAll()).toEqual([])
  await f.send(handle)
  expect(f.requests[0].tools?.map(tool => tool.name) ?? []).toEqual([])
  f.setError(undefined)
  expect((await f.refresh()).status).toBe(200)
  f.setEnabled(false)
  expect((await f.refresh()).status).toBe(200)
  expect((await f.assemble(handle)).tools).toEqual([])
  f.setEnabled(true)
  expect((await f.refresh()).status).toBe(200)
  expect((await f.assemble(handle)).tools.map(tool => tool.name)).toContain(name)
})

it('lets a later step retry after the failure backoff, but not every step', async () => {
  const f = await fixture()
  f.setError('catalog unavailable')
  expect((await f.refresh()).status).toBe(400)
  const handle = await f.create()
  const reads = f.reads()
  await f.send(handle)
  // The failed save cleared the registration; within the backoff a step performs no I/O.
  expect(f.requests[0].tools?.map(tool => tool.name) ?? []).toEqual([])
  expect(f.reads()).toBe(reads)
  f.setError(undefined)
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_001)
  try {
    await f.send(handle)
    // Preparation precedes the tool snapshot, so the retried catalog is visible to this same step.
    expect(f.reads()).toBe(reads + 1)
    expect(f.requests[1].tools.map(tool => tool.name)).toContain(name)
    await f.send(handle)
    expect(f.reads()).toBe(reads + 1)
  } finally { now.mockRestore() }
})

it('discards catalog responses after logout or plugin disposal', async () => {
  for (const action of ['logout', 'dispose']) {
    const f = await fixture(), hold = f.holdNext()
    const pending = f.api.sync({ force: true })
    const rejected = expect(pending).rejects.toThrow()
    await hold.started.promise
    if (action === 'logout') f.logout()
    else await f.mounted.dispose()
    hold.finish.resolve()
    await rejected
    expect(f.ctx.tools.getAll()).toEqual([])
  }
})

it('preserves scope restrictions and avoids enterprise refresh for child agents', async () => {
  const f = await fixture()
  const parent = await f.create({ setup: async scoped => { scoped.tools.restrict({ allow: [] }) } })
  expect((await f.assemble(parent)).tools).toEqual([])
  const child = await f.create({ parentAgent: parent.agent, meta: { origin: 'subagent', delegationDepth: 1 }, setup: async scoped => {
    scoped.tools.restrict({ allow: [] })
  } })
  const reads = f.reads()
  expect((await f.assemble(child)).tools).toEqual([])
  expect(f.reads()).toBe(reads)
})


it('starts a separate save when a new login replaces an in-flight save', async () => {
  const f = await fixture(), gate = f.holdNext()
  const old = f.refresh()
  await gate.started.promise
  f.switchAccount()
  const next = f.refresh()
  gate.finish.resolve()
  expect((await old).status).toBe(400)
  expect((await next).status).toBe(200)
  expect(f.ctx.tools.getAll().map(tool => tool.name)).toContain(name)
})

function clientFixture() {
  const source = readFileSync('packages/dsh-desktop-enterprise/client.js', 'utf8')
  const ast = ts.createSourceFile('client.js', source, ts.ScriptTarget.Latest, true)
  let binder
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'bindWorkToolChanges') binder = node.getText(ast)
    ts.forEachChild(node, visit)
  }
  visit(ast)
  let changed, account
  const initial = deferred(), unsubscribeAccount = vi.fn()
  const unsubscribe = vi.fn(), cancel = vi.fn(), warn = vi.fn()
  const fetch = vi.fn(async () => ({ ok: true, body: { cancel } }))
  const bind = new Function('window', 'fetch', 'AbortController', 'console', binder + '; return bindWorkToolChanges')(
    { dshEnterpriseChat: {
      state: () => initial.promise,
      subscribe(callback) { account = callback; return unsubscribeAccount },
      onToolsChanged(callback) { changed = callback; return unsubscribe }
    } }, fetch, AbortController, { warn })
  let submit
  const off = vi.fn()
  const dispose = bind({ on(event, fn) {
    expect(event).toBe('conversation/input-before-submit')
    submit = fn
    return off
  } }, key => key)
  const input = { signal: new AbortController().signal }
  return { changed, account, initial, fetch, submit, input, dispose, off, unsubscribe, unsubscribeAccount, cancel, warn }
}

it('refreshes on native notifications and releases the listener and pending request on unload', async () => {
  const { changed, fetch, submit, input, dispose, off, unsubscribe, unsubscribeAccount, cancel, warn } = clientFixture()
  const gate = deferred()
  await submit(input)
  expect(fetch).toHaveBeenCalledTimes(0)
  fetch.mockReturnValueOnce(gate.promise)
  changed()
  const sent = vi.fn()
  const sending = submit(input).then(sent)
  await new Promise(resolve => setImmediate(resolve))
  expect(sent).not.toHaveBeenCalled()
  gate.resolve({ ok: true, body: { cancel } })
  await sending
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/api/enterprise.work-tools', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ operation: 'refresh' })
  }))
  expect(cancel).toHaveBeenCalledOnce()
  const firstSignal = fetch.mock.calls[0][1].signal
  fetch.mockRejectedValueOnce(new Error('offline'))
  changed()
  await new Promise(resolve => setImmediate(resolve))
  expect(warn).toHaveBeenCalledOnce()
  fetch.mockRejectedValueOnce(new Error('offline'))
  await expect(submit(input)).rejects.toThrow('toolRefreshFailed')
  await submit(input)
  expect(fetch).toHaveBeenCalledTimes(4)
  dispose()
  expect(off).toHaveBeenCalledOnce()
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(unsubscribeAccount).toHaveBeenCalledOnce()
  expect(firstSignal.aborted).toBe(true)
})

it('drops failed retries on logout, ignores late snapshots and resumes after login', async () => {
  const f = clientFixture()
  f.account({ connected: true, projectScope: 'a' })
  f.fetch.mockRejectedValueOnce(new Error('offline'))
  f.changed()
  await new Promise(resolve => setImmediate(resolve))
  expect(f.warn).toHaveBeenCalledOnce()
  f.account({ connected: false })
  f.initial.resolve({ connected: true, projectScope: 'a' })
  await f.submit(f.input)
  f.changed()
  await f.submit(f.input)
  expect(f.fetch).toHaveBeenCalledTimes(1)
  f.account({ connected: true, projectScope: 'b' })
  f.changed()
  await f.submit(f.input)
  expect(f.fetch).toHaveBeenCalledTimes(2)
  f.dispose()
})

it('wakes waiters on account switch and ignores late errors from the old login', async () => {
  const f = clientFixture(), gate = deferred()
  f.initial.resolve({ connected: true, projectScope: 'a' })
  await Promise.resolve()
  f.fetch.mockReturnValueOnce(gate.promise)
  f.changed()
  const sending = f.submit(f.input)
  f.account({ connected: true, projectScope: 'a', accountRevision: 2 })
  expect(f.fetch.mock.calls[0][1].signal.aborted).toBe(false)
  f.account({ connected: true, projectScope: 'b' })
  await sending
  expect(f.fetch.mock.calls[0][1].signal.aborted).toBe(true)
  gate.resolve({ ok: false, status: 503 })
  await new Promise(resolve => setImmediate(resolve))
  await f.submit(f.input)
  expect(f.fetch).toHaveBeenCalledOnce()
  f.dispose()
})

it('holds concurrent submissions through one shared retry after a timeout', async () => {
  const f = clientFixture(), gate = deferred()
  f.fetch.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError')).mockReturnValueOnce(gate.promise)
  f.changed()
  await new Promise(resolve => setImmediate(resolve))
  const sent = vi.fn()
  const submissions = [f.submit(f.input).then(sent), f.submit(f.input).then(sent)]
  await new Promise(resolve => setImmediate(resolve))
  expect(sent).not.toHaveBeenCalled()
  expect(f.fetch).toHaveBeenCalledTimes(2)
  gate.resolve({ ok: true })
  await Promise.all(submissions)
  expect(sent).toHaveBeenCalledTimes(2)
  f.dispose()
})

it('cancels one submission promptly without cancelling a shared refresh', async () => {
  const f = clientFixture(), gate = deferred(), abort = new AbortController()
  f.fetch.mockReturnValueOnce(gate.promise)
  f.changed()
  const first = f.submit({ signal: abort.signal })
  const second = f.submit(f.input)
  abort.abort()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  expect(f.fetch.mock.calls[0][1].signal.aborted).toBe(false)
  gate.resolve({ ok: true })
  await second
  expect(f.fetch).toHaveBeenCalledOnce()
  f.dispose()
})

it('runs preparation before tool providers and respects preparation failure and cancellation', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const order = []
  const plugin = ctx.plugin({
    inject: ['systemPrompt'],
    apply(scoped) {
      scoped.on('system-prompt/prepare', async () => { order.push('prepare'); await Promise.resolve() })
      scoped.systemPrompt.tools(() => { order.push('collect'); return { schemas: [] } })
    }
  })
  await plugin
  await ctx.systemPrompt.assemble()
  expect(order).toEqual(['prepare', 'collect'])
  order.length = 0
  const abort = new AbortController()
  abort.abort()
  await expect(ctx.systemPrompt.assemble({ signal: abort.signal })).rejects.toThrow()
  expect(order).toEqual([])
  await plugin.dispose()
  await ctx.systemPrompt.assemble()
  expect(order).toEqual([])
})
