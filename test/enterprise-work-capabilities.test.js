import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { applyWorkCapabilities } from '../packages/dsh-desktop-enterprise/work-capabilities.js'
import { withWorkMcp, readMcpPages } from '../packages/dsh-desktop-enterprise/work-mcp.js'

const cleanups = []
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup() })

function bundle() {
  const files = [{ path: 'SKILL.md', data: Buffer.from('---\nname: report\ndescription: Create a report\n---\nUse the template.') },
    { path: 'templates/report.bin', data: Buffer.from([0, 255, 128, 10]) }]
  const digest = createHash('sha256')
  for (const file of files) digest.update(file.path).update('\0').update(createHash('sha256').update(file.data).digest()).update('\0')
  const version = digest.digest('hex')
  return { name: 'bisheng-2-9-report', uri: `bisheng-skill://2/9/${version}`, version,
    content: 'Use the template.', tool_ids: [7], files: files.map(file => ({ path: file.path,
      data: file.data.toString('base64'), sha256: createHash('sha256').update(file.data).digest('hex') })) }
}

function fixture() {
  const skill = bundle(), messages = [], catalog = { tools: [{ name: 'customer_query', title: 'Customer lookup', _meta: { 'bisheng.tool_id': 7 }, description: 'Search customers',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }] }
  let failure = false
  const request = vi.fn(async ({ message, connectionKey }) => {
    expect(connectionKey).toBe('account-a')
    messages.push(message)
    if (message.method.startsWith('notifications/')) return null
    let result
    if (message.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'bisheng', version: '1' } }
    else if (message.method === 'tools/list') result = catalog
    else if (message.method === 'resources/list') result = { resources: [{ name: skill.name, uri: skill.uri, description: 'A report', mimeType: 'application/json' }] }
    else if (message.method === 'resources/read') result = { contents: [{ uri: skill.uri, mimeType: 'application/json', text: JSON.stringify(skill) }] }
    else if (message.method === 'tools/call') result = { content: [{ type: 'text', text: failure ? 'denied' : 'customer result' }], isError: failure }
    else throw new Error(`Unexpected method ${message.method}`)
    return { jsonrpc: '2.0', id: message.id, result }
  })
  return { request, messages, skill, catalog, fail: () => { failure = true } }
}

it('does not poll an idle catalog and refreshes once when the picker opens', async () => {
  vi.useFakeTimers()
  try {
    const f = fixture(), routes = [], tools = new Map()
    const ctx = { connection: { fetch: { register: route => routes.push(route) } }, logger: { warn: vi.fn() },
      sessions: { get: () => undefined }, tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) }, guard: vi.fn() },
      on: vi.fn(), effect: fn => cleanups.push(fn()) }
    const api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
    await api.sync()
    const count = () => f.messages.filter(message => message.method === 'tools/list').length
    const original = tools.get('mcp__bisheng__customer_query')
    f.catalog.tools = []
    await vi.advanceTimersByTimeAsync(900_000)
    expect(count()).toBe(1)
    expect(tools.get(original.name)).toBe(original)
    const response = await routes[0].fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'catalog' }) }))
    expect(response.status).toBe(200)
    expect((await response.json()).tools).toEqual([])
    expect(count()).toBe(2)
    expect(tools.has(original.name)).toBe(false)
  } finally { vi.useRealTimers() }
})

it.each(['clear', 'compact'])('does not read the catalog for agent recreation due to %s', async source => {
  const f = fixture(), handlers = new Map(), session = { id: 'main', header: {} }
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() },
    sessions: { get: id => id === session.id ? session : undefined }, tools: { register: () => () => {}, guard: vi.fn() },
    on: (name, fn) => handlers.set(name, fn), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  f.catalog.tools = []
  vi.useFakeTimers({ toFake: ['Date'] })
  cleanups.push(() => vi.useRealTimers())
  vi.setSystemTime(Date.now() + 300_000)
  expect(handlers.get('agent/created')({ agent: { session }, source })).toBeUndefined()
  await new Promise(resolve => setImmediate(resolve))
  expect(f.messages.filter(message => message.method === 'tools/list')).toHaveLength(1)
  expect(await api.resolveToolName(7)).toBe('mcp__bisheng__customer_query')
})

it('limits startup and resume reads per login, including warmup and explicit refresh', async () => {
  vi.useFakeTimers()
  try {
    const f = accountSwitchFixture()
    await f.api.sync()
    const announce = source => f.events.get('agent/created')({ agent: { session: f.session }, source })
    for (let i = 0; i < 50; i++) {
      announce('resume')
      await vi.advanceTimersByTimeAsync(5_000)
    }
    await vi.advanceTimersByTimeAsync(49_999)
    announce('startup')
    await vi.advanceTimersByTimeAsync(1)
    expect(f.lists).toHaveLength(1)
    announce('startup')
    announce('resume')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lists).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(240_000)
    await f.api.refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    announce('resume')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lists).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(900_000)
    expect(f.lists).toHaveLength(3)
    announce('resume')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lists).toHaveLength(4)
    f.relogin()
    announce('startup')
    await vi.advanceTimersByTimeAsync(0)
    expect(f.lists).toHaveLength(5)
  } finally { vi.useRealTimers() }
})

it('does not queue a trailing read even if a refresh lasts over five minutes', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  cleanups.push(() => vi.useRealTimers())
  const f = fixture(), handlers = new Map(), tools = new Map()
  const sessions = [{ id: 'created', header: {} }, { id: 'restored', header: {} }, { id: 'restored2', header: {} }]
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  let stall = false
  const request = async input => {
    if (stall && input.message.method === 'tools/list') {
      started.resolve()
      await release.promise
    }
    return f.request(input)
  }
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() },
    sessions: { get: id => sessions.find(session => session.id === id) },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) }, guard: vi.fn() },
    on: (name, fn) => handlers.set(name, fn), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  const old = tools.get('mcp__bisheng__customer_query')
  f.catalog.tools = []
  vi.setSystemTime(Date.now() + 300_000)
  stall = true
  const created = handlers.get('agent/created')({ agent: { session: sessions[0] }, source: 'startup' })
  await started.promise
  try {
    vi.setSystemTime(Date.now() + 300_001)
    // Both agent creation and restoration complete before the stalled list request.
    expect(created).toBeUndefined()
    expect(handlers.get('agent/created')({ agent: { session: sessions[1] }, source: 'resume' })).toBeUndefined()
    expect(handlers.get('agent/created')({ agent: { session: sessions[2] }, source: 'resume' })).toBeUndefined()
    expect(tools.get(old.name)).toBe(old)
    expect(f.messages.filter(message => message.method === 'initialize')).toHaveLength(2)
  } finally { release.resolve() }
  await new Promise(resolve => setImmediate(resolve))
  expect(f.messages.filter(message => message.method === 'tools/list')).toHaveLength(2)
  expect(f.messages.filter(message => message.method === 'initialize')).toHaveLength(2)
  expect(tools.has(old.name)).toBe(false)
})

function requestGate() {
  const started = Promise.withResolvers(), finish = Promise.withResolvers()
  return {
    started: started.promise,
    release: finish.resolve,
    async wait(signal) {
      started.resolve()
      const abort = () => finish.reject(signal.reason)
      signal?.throwIfAborted()
      signal?.addEventListener('abort', abort, { once: true })
      try { await finish.promise }
      finally { signal?.removeEventListener('abort', abort) }
    }
  }
}

function accountSwitchFixture({ onList } = {}) {
  const beforeList = vi.fn(onList)
  const catalogs = {
    'account-a': { tools: [{ name: 'account_a_tool', title: 'Account A', _meta: { 'bisheng.tool_id': 7 }, description: 'A tools',
      inputSchema: { type: 'object', properties: {} } }] },
    'account-b': { tools: [{ name: 'account_b_tool', title: 'Account B', _meta: { 'bisheng.tool_id': 9 }, description: 'B tools',
      inputSchema: { type: 'object', properties: {} } }] }
  }
  const tools = new Map(), lists = [], events = new Map()
  const session = { id: 'main', header: { delegationDepth: 0 } }
  const account = { connected: true, connectionKey: 'account-a' }
  const refreshState = vi.fn(async () => {})
  const request = async ({ message, connectionKey }, signal) => {
    if (message.method.startsWith('notifications/')) return null
    let result
    if (message.method === 'initialize') {
      result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'bisheng', version: '1' } }
    } else if (message.method === 'tools/list') {
      lists.push(connectionKey)
      if (connectionKey === 'account-a') await beforeList(signal)
      result = catalogs[connectionKey]
    } else throw new Error(`Unexpected method ${message.method}`)
    return { jsonrpc: '2.0', id: message.id, result }
  }
  let route
  const ctx = { connection: { fetch: { register: value => { route = value } } }, logger: { warn: vi.fn() },
    sessions: { get: () => session }, tools: { guard: vi.fn(), register(tool) {
      tools.set(tool.name, tool)
      return () => tools.delete(tool.name)
    } }, on: (name, fn) => events.set(name, fn), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request, state: () => account, refreshState })
  const catalog = () => route.fetch(new Request('http://localhost/api/enterprise.work-tools', {
    method: 'POST', body: JSON.stringify({ operation: 'catalog' })
  }))
  function switchToB() {
    account.connectionKey = 'account-b'
    api.clear()
  }
  function relogin() {
    account.connected = false
    api.clear()
    account.connected = true
    api.clear()
  }
  return { api, tools, lists, events, session, catalog, switchToB, relogin, refreshState, beforeList }
}

async function expectAccountBCatalog(f) {
  const response = await f.catalog()
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({
    tools: [{ name: 'mcp__bisheng__account_b_tool', label: 'Account B', description: 'B tools' }],
    connectionKey: 'account-b'
  })
}

async function expectOnlyAccountB(f) {
  expect([...f.tools.keys()]).toEqual(['mcp__bisheng__account_b_tool'])
  expect(await f.api.resolveToolName(9)).toBe('mcp__bisheng__account_b_tool')
}

it('bounds picker latency without returning stale choices or cancelling a shared read', async () => {
  vi.useFakeTimers()
  const gate = requestGate()
  const f = accountSwitchFixture()
  try {
    await f.api.sync()
    f.beforeList.mockImplementationOnce(gate.wait)
    const opening = f.catalog()
    await gate.started
    await vi.advanceTimersByTimeAsync(15_000)
    const response = await opening
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ code: 'TOOL_CATALOG_REFRESHING', error: expect.any(String) })
    const shared = f.api.sync({ force: true })
    gate.release()
    await shared
    expect(f.lists).toEqual(['account-a', 'account-a'])
  } finally { gate.release(); vi.useRealTimers() }
})

it.each(['switchToB', 'relogin'])('rejects a picker opened before %s while reading its body', async change => {
  const f = accountSwitchFixture()
  await f.api.sync()
  const opening = f.catalog()
  f[change]()
  const stale = await opening
  expect(stale.status).toBe(400)
  expect(await stale.json()).toEqual({ error: expect.stringMatching(/account changed/i) })
  expect(f.lists).toEqual(['account-a'])
  if (change === 'switchToB') await expectAccountBCatalog(f)
  else expect((await f.catalog()).status).toBe(200)
})

it('never answers an old picker with a different account’s tool list', async () => {
  const f = accountSwitchFixture(), gate = requestGate()
  await f.api.sync()
  f.beforeList.mockImplementationOnce(() => gate.wait())
  const opening = f.catalog()
  await gate.started
  f.switchToB()
  try { await expectAccountBCatalog(f) }
  finally { gate.release() }
  const stale = await opening
  expect(stale.status).toBe(400)
  expect(await stale.json()).not.toHaveProperty('tools')
  await expectOnlyAccountB(f)
})

it('loads the new account catalog after switching away from an in-flight warmup', async () => {
  const gate = requestGate()
  const f = accountSwitchFixture({ onList: gate.wait })
  await gate.started
  f.switchToB()
  const warmup = f.api.sync()
  await expectAccountBCatalog(f)
  await warmup
  expect(f.lists).toEqual(['account-a', 'account-b', 'account-b'])
  await expectOnlyAccountB(f)
})

it('prepares the new account after switching away from an in-flight refresh', async () => {
  const f = accountSwitchFixture()
  await f.api.sync()
  expect(f.tools.has('mcp__bisheng__account_a_tool')).toBe(true)
  const gate = requestGate()
  f.beforeList.mockImplementationOnce(gate.wait)
  const poll = f.api.sync({ force: true, background: true })
  await gate.started
  f.switchToB()
  await f.events.get('agent/created')({ agent: { session: f.session }, source: 'startup' })
  await f.api.sync()
  await expectOnlyAccountB(f)
  await expect(poll).rejects.toThrow()
})

it('loads the new account catalog without waiting for the previous refreshState', async () => {
  const f = accountSwitchFixture()
  await f.api.sync()
  const gate = requestGate()
  f.refreshState.mockImplementationOnce(gate.wait)
  const refreshA = f.api.refresh()
  await gate.started
  f.switchToB()
  try {
    await expectAccountBCatalog(f)
    expect(f.lists).toEqual(['account-a', 'account-b'])
    expect(f.tools.has('mcp__bisheng__account_b_tool')).toBe(true)
  } finally {
    gate.release()
    await expect(refreshA).rejects.toThrow()
  }
  await expectOnlyAccountB(f)
})

it('ignores an in-flight refresh after signing back into the same account', async () => {
  const f = accountSwitchFixture()
  await f.api.sync()
  const gate = requestGate()
  f.refreshState.mockImplementationOnce(gate.wait)
  const old = f.api.refresh()
  await gate.started
  f.relogin()
  try {
    await f.api.sync()
    const response = await f.catalog()
    expect(response.status).toBe(200)
    expect((await response.json()).connectionKey).toBe('account-a')
    await f.api.refresh()
  } finally {
    gate.release()
    await expect(old).rejects.toThrow()
  }
  expect(f.lists).toEqual(['account-a', 'account-a', 'account-a', 'account-a'])
  expect(await f.api.resolveToolName(7)).toBe('mcp__bisheng__account_a_tool')
})

it('keeps the new account catalog when the previous account request finishes later', async () => {
  const gate = requestGate()
  // Simulate a transport that ignores cancellation and returns after B is ready.
  const f = accountSwitchFixture({ onList: () => gate.wait() })
  await gate.started
  const stale = f.api.sync()
  f.switchToB()
  try {
    await expectAccountBCatalog(f)
    expect(f.lists).toEqual(['account-a', 'account-b'])
    expect(f.tools.has('mcp__bisheng__account_b_tool')).toBe(true)
  } finally {
    gate.release()
    await expect(stale).rejects.toThrow()
  }
  await expectOnlyAccountB(f)
})

it('retains a ready catalog and its tool execution when an explicit refresh fails', async () => {
  const f = fixture(), events = new Map(), registered = new Map()
  const session = { id: 'main', header: { delegationDepth: 0 } }
  let failing = false
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() },
    sessions: { get: () => session }, tools: { register: tool => { registered.set(tool.name, tool); return () => registered.delete(tool.name) }, guard: vi.fn() },
    on: (name, fn) => events.set(name, fn), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: (...args) => failing ? Promise.reject(new Error('network unavailable')) : f.request(...args),
    state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  const tool = registered.get('mcp__bisheng__customer_query')
  failing = true
  await expect(api.refresh()).rejects.toThrow('network unavailable')
  expect(events.get('agent/created')({ agent: { session }, source: 'startup' })).toBeUndefined()
  expect(registered.get(tool.name)).toBe(tool)
  failing = false
  expect((await tool.execute({ query: 'x' }, { agent: { session }, signal: new AbortController().signal })).content[0].text).toBe('customer result')
  expect(events.has('system-prompt/prepare')).toBe(false)
})

it.each([false, true])('restores the old catalog after partial registration failure (rollback failure: %s)', async rollbackFails => {
  const f = fixture(), tools = new Map(), session = { id: 'main', header: {} }
  const original = f.catalog.tools[0]
  f.catalog.tools = [original, { ...original, name: 'account_detail', title: 'Account detail', _meta: { 'bisheng.tool_id': 8 } }]
  let route, replacing = false
  const ctx = { connection: { fetch: { register: value => { route = value } } }, logger: { warn: vi.fn() },
    sessions: { get: id => id === session.id ? session : undefined }, tools: {
      guard: vi.fn(), register(tool) {
        if (replacing && (tool.name === 'mcp__bisheng__new_second' || (rollbackFails && tool.name === 'mcp__bisheng__account_detail'))) {
          throw new Error('registration failed: ' + tool.name)
        }
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      }
    }, on: vi.fn(), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  const captured = tools.get('mcp__bisheng__customer_query')
  f.catalog.tools = [
    { ...original, name: 'new_first', _meta: { 'bisheng.tool_id': 10 } },
    { ...original, name: 'new_second', _meta: { 'bisheng.tool_id': 11 } }
  ]
  replacing = true
  const error = await api.refresh().catch(error => error)
  if (rollbackFails) {
    expect(error).toBeInstanceOf(AggregateError)
    expect(error.errors).toHaveLength(2)
    expect(tools.size).toBe(0)
    await expect(captured.execute({ query: 'x' }, { agent: { session }, signal: new AbortController().signal })).rejects.toThrow('authorization expired')
  } else {
    expect(error.message).toContain('new_second')
    expect([...tools.keys()].sort()).toEqual(['mcp__bisheng__account_detail', 'mcp__bisheng__customer_query'])
    expect(await api.resolveToolName(7)).toBe('mcp__bisheng__customer_query')
    expect(await api.resolveToolName(8)).toBe('mcp__bisheng__account_detail')
    expect(await api.resolveToolName(10)).toBeUndefined()
    const response = await route.fetch(workToolsRequest({ operation: 'catalog' }))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain('new_second')
    expect([...tools.keys()].sort()).toEqual(['mcp__bisheng__account_detail', 'mcp__bisheng__customer_query'])
    expect((await captured.execute({ query: 'x' }, { agent: { session }, signal: new AbortController().signal })).content[0].text).toBe('customer result')
  }
})

it('does not clear a newer generation when an old refresh fails', async () => {
  let rejectOld, entered
  const gate = new Promise((resolve, reject) => { rejectOld = reject })
  const started = new Promise(resolve => { entered = resolve })
  let calls = 0
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() }, sessions: { get: () => undefined },
    tools: { register: vi.fn(() => vi.fn()), guard: vi.fn() }, on: vi.fn(), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: vi.fn(), state: () => ({ connected: false }),
    refreshState: async () => { calls++; if (calls === 1) { entered(); await gate } } })
  await started
  const old = api.sync()
  api.clear()
  rejectOld(new Error('old request failed'))
  await expect(old).rejects.toThrow('old request failed')
  // A second refresh must succeed after the stale attempt has settled.
  await expect(api.sync()).resolves.toBeUndefined()
})

it.each(['', '   ', 'a'.repeat(129), 'duplicate'])('rejects invalid or duplicate catalog names: %s', async name => {
  const f = fixture(), register = vi.fn(() => () => {})
  f.catalog.tools[0].name = name
  if (name === 'duplicate') f.catalog.tools.push({ ...f.catalog.tools[0] })
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() }, sessions: { get: () => undefined },
    tools: { register, guard: vi.fn() }, on: vi.fn(), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await expect(api.sync()).rejects.toThrow('Invalid enterprise tool name')
  expect(register).not.toHaveBeenCalled()
})

it('accepts provider-defined MCP names using the MCP naming charset', async () => {
  const f = fixture(), tools = new Map()
  f.catalog.tools[0].name = 'weather.lookup-v2'
  const ctx = { connection: { fetch: { register: vi.fn() } }, logger: { warn: vi.fn() }, sessions: { get: () => undefined },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) }, guard: vi.fn() },
    on: vi.fn(), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  expect(tools.has('mcp__bisheng__weather.lookup-v2')).toBe(true)
})

it('negotiates the real SDK protocol and follows all catalog pages', async () => {
  const f = fixture()
  const result = await withWorkMcp(f.request, 'account-a', undefined, client => client.listTools())
  expect(result.tools[0].name).toBe('customer_query')
  expect(f.messages.map(row => row.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list'])
  const fetchPage = vi.fn(async params => params?.cursor ? { tools: [2] } : { tools: [1], nextCursor: 'next' })
  expect(await readMcpPages(fetchPage, 'tools')).toEqual([1, 2])
  await expect(readMcpPages(async () => ({ tools: [], nextCursor: 'same' }), 'tools')).rejects.toThrow('cursor')
})

it('registers native tools without overriding approval policy, isolates children and clears identity', async () => {
  const f = fixture(), tools = new Map(), events = new Map()
  const session = { id: 'main', header: { delegationDepth: 0 } }
  let account = { connected: true, connectionKey: 'account-a' }, provider, guard
  const ctx = {
    connection: { fetch: { register: vi.fn() } },
    logger: { warn: vi.fn() }, sessions: { get: id => id === 'main' ? session : undefined },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) }, guard: fn => { guard = fn } },
    skills: { registerProvider: factory => { provider = factory({ invalidate: vi.fn(), signal: new AbortController().signal }); return vi.fn() } },
    on: (name, fn) => events.set(name, fn), effect: fn => cleanups.push(fn())
  }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => account, refreshState: async () => {} })
  await api.sync()
  const tool = tools.get('mcp__bisheng__customer_query')
  expect(await api.resolveToolName(7)).toBe('mcp__bisheng__customer_query')
  expect(await api.resolveToolName(8)).toBeUndefined()
  expect(tool.description).toContain('Customer lookup')
  const exec = { name: tool.name, agent: { session }, signal: new AbortController().signal }
  expect(guard(exec)).toBeUndefined()
  expect(guard({ ...exec, agent: { session: { id: 'child', header: { delegationDepth: 1 } } } })).toContain('main')
  // No enterprise-specific hook may override the shared policy (including full-access allow).
  expect(events.has('tools/pre-execute')).toBe(false)
  expect((await tool.execute({ query: 'customer' }, exec)).content[0].text).toBe('customer result')
  expect(f.messages.find(row => row.method === 'tools/call').params.name).toBe('customer_query')
  const catalog = f.catalog.tools
  f.catalog.tools = []
  await api.refresh()
  // An already captured definition remains usable; server authorization is checked per call.
  expect((await tool.execute({ query: 'customer' }, exec)).content[0].text).toBe('customer result')
  expect(f.messages.filter(row => row.method === 'tools/call')).toHaveLength(2)
  f.catalog.tools = catalog
  await api.refresh()
  f.fail()
  await expect(tool.execute({ query: 'customer' }, exec)).rejects.toThrow('denied')
  account = { connected: true, connectionKey: 'account-b' }
  await expect(tool.execute({ query: 'customer' }, exec)).rejects.toThrow('account changed')
  api.clear()
  expect(tools.size).toBe(0)
})

it('serves fresh picker entries and rejects disabled tools and old-account drafts', async () => {
  const f = fixture(), tools = new Map()
  let route, account = { connected: true, connectionKey: 'account-a' }
  const ctx = {
    connection: { fetch: { register: value => { route = value } } },
    logger: { warn: vi.fn() }, sessions: { get: () => undefined },
    tools: { register: tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) }, guard: vi.fn() },
    on: vi.fn(), effect: fn => cleanups.push(fn())
  }
  const api = applyWorkCapabilities(ctx, { request: f.request, state: () => account, refreshState: async () => {} })
  await api.sync()
  const send = body => route.fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify(body) }))
  const catalog = await (await send({ operation: 'catalog' })).json()
  expect(catalog.connectionKey).toBe('account-a')
  expect(catalog.tools).toEqual([{ name: 'mcp__bisheng__customer_query', label: 'Customer lookup', description: 'Search customers' }])
  const selection = { operation: 'validate', connectionKey: 'account-a', names: [catalog.tools[0].name] }
  expect((await send(selection)).status).toBe(200)
  expect((await send({ ...selection, connectionKey: 'old-account' })).status).toBe(400)
  f.catalog.tools = []
  expect((await send(selection)).status).toBe(400)
  expect(tools.size).toBe(0)
  expect((await (await send({ operation: 'catalog' })).json()).tools).toEqual([])
  expect((await send({ ...selection, names: 'all' })).status).toBe(400)
  account = { connected: false }
  expect((await send({ operation: 'catalog' })).status).toBe(400)
})

it('bounds failed background catalog attempts while allowing explicit refresh and account reset', async () => {
  vi.useFakeTimers()
  try {
    const f = fixture()
    let failing = true
    const failure = Object.assign(new Error('Missing endpoint'), { status: 404 })
    const routes = [], events = new Map()
    const session = { id: 'main', header: { delegationDepth: 0 } }
    const request = vi.fn((...args) => failing ? Promise.reject(failure) : f.request(...args))
    const ctx = { connection: { fetch: { register: route => routes.push(route) } }, logger: { warn: vi.fn() },
      sessions: { get: () => session }, tools: { register: () => () => {}, guard: vi.fn() },
      on: (name, fn) => events.set(name, fn), effect: fn => cleanups.push(fn()) }
    const api = applyWorkCapabilities(ctx, { request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
    await expect(api.sync()).rejects.toThrow('Missing endpoint')
    const count = request.mock.calls.length
    const outcomes = await Promise.allSettled(Array.from({ length: 20 }, () => api.sync()))
    expect(outcomes.every(result => result.status === 'rejected' && result.reason === failure)).toBe(true)
    expect(request).toHaveBeenCalledTimes(count)
    const response = await routes[0].fetch(new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify({ operation: 'catalog' }) }))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'Missing endpoint' })
    expect(request).toHaveBeenCalledTimes(count + 1)
    events.get('agent/created')({ agent: { session }, source: 'startup' })
    await vi.advanceTimersByTimeAsync(0)
    expect(request).toHaveBeenCalledTimes(count + 1)
    expect(ctx.logger.warn).toHaveBeenCalledWith('Enterprise Work capabilities: %s', 'Missing endpoint')
    await vi.advanceTimersByTimeAsync(299_999)
    await expect(api.sync()).rejects.toThrow('Missing endpoint')
    expect(request).toHaveBeenCalledTimes(count + 1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(api.sync()).rejects.toThrow('Missing endpoint')
    expect(request.mock.calls.length).toBe(count + 2)
    failing = false
    await api.refresh()
    expect(f.messages.some(message => message.method === 'tools/list')).toBe(true)
    api.clear()
    const before = f.messages.length
    await api.sync()
    expect(f.messages.length).toBeGreaterThan(before)
  } finally { vi.useRealTimers() }
})

function workToolsRequest(body) {
  return new Request('http://localhost/api/enterprise.work-tools', { method: 'POST', body: JSON.stringify(body) })
}

it('joins one catalog read when refreshing state synchronously requests another sync', async () => {
  const f = fixture(), routes = []
  const ctx = { connection: { fetch: { register: route => routes.push(route) } }, logger: { warn: vi.fn() },
    sessions: { get: () => undefined }, tools: { register: () => () => {}, guard: vi.fn() },
    on: vi.fn(), effect: fn => cleanups.push(fn()) }
  let api
  // Web readBrokerState starts a catalog warmup before its first await.
  const refreshState = async () => { void api?.sync().catch(() => undefined) }
  api = applyWorkCapabilities(ctx, { request: f.request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState })
  await api.sync()
  const count = () => f.messages.filter(message => message.method === 'tools/list').length
  expect(count()).toBe(1)
  api.clear()
  await api.sync()
  expect(count()).toBe(2)
  expect((await routes[0].fetch(workToolsRequest({ operation: 'refresh' }))).status).toBe(200)
  expect(count()).toBe(3)
})

it('does not gate session creation while another session validates a selected tool', async () => {
  const f = fixture(), routes = [], handlers = new Map()
  let gate, started
  const request = async input => {
    if (gate && input.message.method === 'tools/list') { started.resolve(); await gate.promise }
    return f.request(input)
  }
  const session = { id: 'session-b', header: {} }
  const ctx = { connection: { fetch: { register: route => routes.push(route) } }, logger: { warn: vi.fn() },
    sessions: { get: id => id === session.id ? session : undefined }, tools: { register: () => () => {}, guard: vi.fn() },
    on: (name, handler) => handlers.set(name, handler), effect: fn => cleanups.push(fn()) }
  const api = applyWorkCapabilities(ctx, { request, state: () => ({ connected: true, connectionKey: 'account-a' }), refreshState: async () => {} })
  await api.sync()
  gate = Promise.withResolvers(); started = Promise.withResolvers()
  const validating = routes[0].fetch(workToolsRequest({ operation: 'validate', connectionKey: 'account-a', names: ['mcp__bisheng__customer_query'] }))
  try {
    await started.promise
    expect(handlers.has('system-prompt/prepare')).toBe(false)
    expect(handlers.get('agent/created')({ agent: { session }, source: 'startup' })).toBeUndefined()
  } finally { gate.resolve() }
  expect((await validating).status).toBe(200)
  await new Promise(resolve => setImmediate(resolve))
  expect(f.messages.filter(message => message.method === 'tools/list')).toHaveLength(2)
})
