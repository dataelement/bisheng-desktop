import { afterEach, expect, it, vi } from 'vitest'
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
function expireCatalog() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 300_000)
}
afterEach(() => { vi.useRealTimers() })
afterEach(async () => { for (const ctx of contexts.splice(0)) await ctx.fiber.dispose() })
const name = 'mcp__bisheng__bisheng_tool_38'
const tool = { name: 'bisheng_tool_38', description: 'Weather fixture', inputSchema: { type: 'object', properties: {} } }
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function fixture() {
  const ctx = new Context()
  contexts.push(ctx)
  for (const plugin of [SessionStore, SessionProjectionRegistry, PersistedSessionDataService, AgentRegistry, SystemPrompt, ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(plugin)
  const requests = []
  let nextToolCall = false, modelGate, toolCalls = 0
  class Model extends LlmAdapter {
    async *stream(request) {
      requests.push(request)
      if (nextToolCall) {
        nextToolCall = false
        if (modelGate) { const gate = modelGate; modelGate = undefined; gate.started.resolve(); await gate.finish.promise }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: 'call-1', name, argumentsDelta: '{}' }
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1', name, arguments: '{}' } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }
      yield { type: 'text-delta', index: 0, text: 'Done' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  ctx.llm.registerAdapter(['fixture'], new Model())
  let enabled = true, extraTools = [], catalogError, hold, account = { connected: true, connectionKey: 'account-a' }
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
            const snapshot = { tools: enabled ? [tool, ...extraTools] : extraTools }
            if (hold) { const gate = hold; hold = undefined; gate.started.resolve(); await gate.finish.promise }
            if (catalogError) throw new Error(catalogError)
            result = snapshot
          } else if (message.method === 'tools/call') { toolCalls++; result = { content: [{ type: 'text', text: 'ok' }] } }
          else throw new Error('Unexpected call: ' + message.method)
          return { jsonrpc: '2.0', id: message.id, result }
        }
      })
    }
  })
  await mounted
  await api.sync()
  let sequence = 0
  const create = async options => {
    const handle = await ctx.agents.create({ sessionId: SessionId('fixture-' + ++sequence), agentOptions: { provider: 'fixture', model: 'test' }, ...options })
    await new Promise(resolve => setImmediate(resolve))
    return handle
  }
  const assemble = handle => ctx.systemPrompt.assemble(assembleContextFor(handle.agent))
  return {
    ctx, api, requests, mounted, create, assemble,
    setEnabled(value) { enabled = value }, setError(value) { catalogError = value },
    setExtraTools(value) { extraTools = value },
    fetch: (path, options) => route.fetch(new Request('http://localhost' + path, options)),
    toolNext() { nextToolCall = true },
    holdModelToolCall() { modelGate = { started: deferred(), finish: deferred() }; return modelGate },
    toolCalls: () => toolCalls,
    logout() { account = { connected: false }; api.clear() },
    switchAccount({ clear = true } = {}) { account = { connected: true, connectionKey: 'account-b' }; if (clear) api.clear() },
    reads: () => reads,
    holdNext() { hold = { started: deferred(), finish: deferred() }; return hold },
    refresh: () => route.fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'refresh' }) })),
    catalog: () => route.fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'catalog' }) })),
    validate: () => route.fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'validate', connectionKey: 'account-a', names: [name] }) })),
    async send(handle) {
      handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '北京天气' }] }), 'next-turn', true)
      await handle.agent.whenIdle()
    }
  }
}

it('refreshes Work picker additions and removals without restarting or polling model steps', async () => {
  const f = await fixture(), handle = await f.create()
  const before = f.reads()
  const search = { ...tool, name: 'web_search', title: '联网搜索' }
  f.setExtraTools([search])
  const opened = await f.catalog()
  expect(opened.status).toBe(200)
  expect((await opened.json()).tools.map(item => item.name)).toEqual([name, 'mcp__bisheng__web_search'])
  await f.send(handle)
  expect(f.requests[0].tools.map(item => item.name)).toContain('mcp__bisheng__web_search')
  expect(f.reads()).toBe(before + 1)
  f.setExtraTools([])
  const reopened = await f.catalog()
  expect((await reopened.json()).tools.map(item => item.name)).toEqual([name])
  await f.send(handle)
  expect(f.requests[1].tools.map(item => item.name)).toEqual([name])
  expect(f.reads()).toBe(before + 2)
})

it('reports a failed picker read without exposing stale choices and retries on reopen', async () => {
  const f = await fixture()
  f.setEnabled(false)
  f.setError('catalog unavailable')
  const failed = await f.catalog()
  expect(failed.status).toBe(400)
  expect(await failed.json()).toEqual({ error: 'catalog unavailable' })
  expect(f.ctx.tools.getAll().map(item => item.name)).toEqual([name])
  f.setError(undefined)
  expect((await (await f.catalog()).json()).tools).toEqual([])
})

it('reads again after a warmup that captured the pre-change catalog', async () => {
  const f = await fixture(), gate = f.holdNext(), before = f.reads()
  const warmup = f.api.sync({ force: true })
  await gate.started.promise
  f.setEnabled(false)
  const picker = f.catalog()
  try { await new Promise(resolve => setImmediate(resolve)) }
  finally { gate.finish.resolve() }
  await warmup
  expect((await (await picker).json()).tools).toEqual([])
  expect(f.reads()).toBe(before + 2)
})

it('reuses a ready catalog on model steps without polling', async () => {
  const f = await fixture(), handle = await f.create()
  const before = f.reads()
  for (let i = 0; i < 20; i++) await f.send(handle)
  expect(f.requests).toHaveLength(20)
  expect(f.requests[1].tools.map(tool => tool.name)).toContain(name)
  expect(f.reads()).toBe(before)
  f.setEnabled(false)
  expect((await f.refresh()).status).toBe(200)
  await f.send(handle)
  expect(f.requests[20].tools ?? []).toEqual([])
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

it('continues running sessions while a new session refreshes the catalog in the background', async () => {
  const f = await fixture(), first = await f.create()
  const before = f.reads()
  const previous = f.ctx.tools.getAll().find(entry => entry.name === name)
  f.setEnabled(false)
  await f.send(first)
  expect(f.reads()).toBe(before)
  expect(f.requests[0].tools.map(entry => entry.name)).toContain(name)
  expect((await previous.execute({}, { agent: first.agent, signal: new AbortController().signal })).content[0].text).toBe('ok')
  const gate = f.holdNext()
  expireCatalog()
  const second = await f.create()
  await gate.started.promise
  try {
    await f.send(first)
    await f.send(second)
    expect(f.requests[1].tools.map(entry => entry.name)).toContain(name)
    expect(f.requests[2].tools.map(entry => entry.name)).toContain(name)
    expect(f.ctx.tools.getAll().map(entry => entry.name)).toContain(name)
    expect((await previous.execute({}, { agent: first.agent, signal: new AbortController().signal })).content[0].text).toBe('ok')
  } finally { gate.finish.resolve() }
  await vi.waitFor(() => expect(f.ctx.tools.getAll()).toEqual([]))
  await f.send(first)
  expect(f.requests[3].tools ?? []).toEqual([])
  // A captured definition still executes: the server must reject a disabled tool.
  expect((await previous.execute({}, { agent: first.agent, signal: new AbortController().signal })).content[0].text).toBe('ok')
  expect(f.reads()).toBe(before + 1)
})

it('shares an in-flight read and picks up later changes on the next eligible session', async () => {
  const f = await fixture(), before = f.reads(), gate = f.holdNext()
  const oldRead = f.api.sync({ force: true })
  await gate.started.promise
  // The in-flight request has already captured the old enabled value.
  f.setEnabled(false)
  const handle = await f.create()
  await f.send(handle)
  expect(f.requests[0].tools.map(entry => entry.name)).toContain(name)
  gate.finish.resolve()
  await oldRead
  await new Promise(resolve => setImmediate(resolve))
  expect(f.reads()).toBe(before + 1)
  expireCatalog()
  await f.create()
  expect(f.reads()).toBe(before + 2)
  await vi.waitFor(() => expect(f.ctx.tools.getAll()).toEqual([]))
  await f.send(handle)
  expect(f.requests[1].tools ?? []).toEqual([])
})

it('executes a captured unchanged tool after a background refresh changes, removes and adds other tools', async () => {
  const f = await fixture()
  f.setExtraTools([{ ...tool, name: 'another_tool' }, { ...tool, name: 'removed_tool' }])
  await f.api.refresh()
  const handle = await f.create(), gate = f.holdModelToolCall()
  const before = f.ctx.tools.getAll().find(entry => entry.name === name)
  f.toolNext()
  const turn = f.send(handle)
  await gate.started.promise
  try {
    f.setExtraTools([{ ...tool, name: 'another_tool', description: 'Changed description' }, { ...tool, name: 'new_tool' }])
    expireCatalog()
    const refresh = await f.create()
    expect(refresh).toBeDefined()
    await vi.waitFor(() => expect(f.ctx.tools.getAll().map(entry => entry.name)).toContain('mcp__bisheng__new_tool'))
    expect(f.ctx.tools.getAll().find(entry => entry.name === 'mcp__bisheng__another_tool').description).toContain('Changed description')
    expect(f.ctx.tools.getAll().map(entry => entry.name)).not.toContain('mcp__bisheng__removed_tool')
    expect(f.ctx.tools.getAll().find(entry => entry.name === name)).toBe(before)
  } finally { gate.finish.resolve(); await turn }
  expect(f.toolCalls()).toBe(1)
  expect(f.requests).toHaveLength(2)
})

it('keeps a captured tool callable after a save with no local refresh', async () => {
  const f = await fixture(), handle = await f.create(), gate = f.holdModelToolCall(), before = f.reads()
  f.toolNext()
  const turn = f.send(handle)
  await gate.started.promise
  // The simulated setting save does not notify or refresh this client.
  f.setEnabled(false)
  gate.finish.resolve()
  await turn
  expect(f.reads()).toBe(before)
  expect(f.toolCalls()).toBe(1)
  expect(f.requests).toHaveLength(2)
})

it('retains the same account catalog after an explicit refresh fails', async () => {
  const f = await fixture(), handle = await f.create()
  f.setEnabled(false)
  f.setError('catalog unavailable')
  expect((await f.refresh()).status).toBe(400)
  await f.send(handle)
  expect(f.requests[0].tools.map(entry => entry.name)).toContain(name)
  f.setError(undefined)
  expect((await f.refresh()).status).toBe(200)
  await f.send(handle)
  expect(f.requests[1].tools ?? []).toEqual([])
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
  const reads = f.reads()
  expireCatalog()
  const child = await f.create({ parentAgent: parent.agent, meta: { origin: 'subagent', delegationDepth: 1 }, setup: async scoped => {
    scoped.tools.restrict({ allow: [] })
  } })
  expect((await f.assemble(child)).tools).toEqual([])
  expect(f.reads()).toBe(reads)
})


it('does not block a cold session while its catalog loads', async () => {
  const host = await fixture(), gate = host.holdNext()
  host.api.clear()
  try {
    const handle = await host.create()
    await gate.started.promise
    await host.send(handle)
    expect(host.requests).toHaveLength(1)
    expect(host.requests[0].tools ?? []).toEqual([])
  } finally { gate.finish.resolve() }
  await vi.waitFor(() => expect(host.ctx.tools.getAll().map(tool => tool.name)).toContain(name))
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
