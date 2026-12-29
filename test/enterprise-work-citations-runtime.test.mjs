import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it, vi } from 'vitest'
import { applyWorkCitations, citationProjection, citationPrompt } from '../packages/dsh-desktop-enterprise/work-citations.js'
import { citationMarkers } from '../packages/dsh-desktop-enterprise/work-citation-markdown.js'
import { numberCitations } from '../packages/dsh-desktop-enterprise/work-citations-client.js'
import { applyWorkResources } from '../packages/dsh-desktop-enterprise/work-resources.js'
import { applyWorkCapabilities } from '../packages/dsh-desktop-enterprise/work-capabilities.js'
import { EnterpriseClient } from '../packages/dsh-desktop-enterprise/enterprise-client.js'
import { parseWorkResourceRequest } from '../packages/dsh-desktop-enterprise/desktop/work-resources'
import { parseWorkMcpRequest } from '../packages/dsh-desktop-enterprise/desktop/work-mcp'

const scope = '8ab864b8-3497-4f7b-aec0-332022e234c7'
const search = 'bisheng_knowledge_search'
const web = 'mcp__bisheng__web_search'
const knowledge = 'mcp__bisheng__bisheng_knowledge_search'
const account = { connected: true, connectionKey: 'key', base: 'https://example.org', user: { id: 5 }, tenant: { id: 6 } }
const first = { ref: 'S4', kind: 'rag', citationId: 'work_' + 'c'.repeat(32), itemId: '0', groupKey: 'g_' + '1'.repeat(32), sourceKey: 's_' + '2'.repeat(32) }
const second = { ...first, ref: 'S9', itemId: '1', sourceKey: 's_' + '3'.repeat(32) }
const website = { ...first, kind: 'web', citationId: 'work_' + 'b'.repeat(32), groupKey: 'g_' + '9'.repeat(32), sourceKey: 's_' + '8'.repeat(32) }
const mapping = (...entries) => ({ version: 1, entries })
const chunks = [{ content: 'a', ref: 'S4' }, { content: 'b', ref: 'S9' }]
const request = (path, body) => new Request('http://localhost' + path, { method: 'POST', body: JSON.stringify(body) })

function fixture(history = [], inherited = 0, resultOverride) {
  const session = { id: 'task', header: { delegationDepth: 0 } }
  const events = [], tools = {}, routes = {}, hooks = {}
  let state = citationProjection.init(session.header, inherited)
  const emit = event => {
    event = { seq: events.length, ...event }
    events.push(event)
    state = citationProjection.apply(state, event)
    return event.seq
  }
  for (const event of JSON.parse(JSON.stringify(history))) emit(event)
  const ctx = {
    sessions: { get: id => id === session.id ? session : undefined },
    sessionProjections: { register: async () => ({ stateOf: () => state }) },
    connection: { fetch: { register: route => { routes[route.path] = route.fetch } } },
    tools: { register: tool => { tools[tool.name] = tool; return () => {} }, guard() {} },
    systemPrompt: { context() {} }, effect: fn => fn(), on: (name, fn) => { hooks[name] = fn }
  }
  const user = { ...account }
  const rpc = vi.fn(async body => {
    if (body.operation === 'list') return { spaces: [{ id: 1, name: 'space' }] }
    if (body.operation === 'retrieve') return resultOverride ?? { chunks, workCitations: mapping(first, second) }
    const { message } = body
    if (message.method.startsWith('notifications/')) return null
    const rag = message.params?.name === search
    const value = rag ? { chunks } : JSON.stringify({ web_results: [{ title: 'page', ref: 'S4' }] })
    const result = message.method === 'initialize'
      ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'bisheng', version: '1' } }
      : message.method === 'tools/list' ? { tools: [search, 'web_search', 'calendar'].map(name => ({ name, inputSchema: { type: 'object' } })) }
        : { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { result: value, workCitations: rag ? mapping(first, second) : mapping(website) } }
    return { jsonrpc: '2.0', id: message.id, result }
  })
  const platform = vi.fn()
  const config = { state: () => user, refreshState: async () => {}, request: rpc }
  const citations = applyWorkCitations(ctx, { ...config, request: platform })
  const resources = applyWorkResources(ctx, { ...config, citations })
  const capabilities = applyWorkCapabilities(ctx, { ...config, citations })
  const invoke = async (name, parent) => {
    if (name === search) await resources.select(session.id, [1])
    else await capabilities.sync()
    const tool = tools[name], args = { query: 'q' }
    const exec = { agent: { session }, name, parent, signal: new AbortController().signal }
    const run = async () => {
      const value = await tool.execute(args, exec)
      const content = tool.output.render(args, JSON.parse(JSON.stringify(value)))
      const meta = tool.output.presentationMeta(args, JSON.parse(JSON.stringify(value)))
      return { content, meta, value }
    }
    return hooks['tools/execute'] ? hooks['tools/execute'](exec, run) : run()
  }
  const call = async (operation, input) => {
    const path = '/api/enterprise.work-citations'
    return routes[path](request(path, { operation, sessionId: session.id, ...input }))
  }
  const log = (name, result, step = 1) => {
    const callId = 'call' + events.length, pos = { turn: 1, step }
    const seq = emit({ type: 'tool/call', data: { ...pos, name, callId } })
    emit({ type: 'tool/result', sourceEventSeqs: [seq], surfaceOp: 'append', data: { ...pos, message: { toolCallId: callId, content: result.content, isError: !!result.error }, meta: result.meta } })
  }
  const start = step => emit({ type: 'step/start', data: { turn: 1, step } })
  const answer = (id, step, text) => emit({ type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step, message: { id, content: [{ type: 'text', text }] } } })
  return { ctx, session, tools, capabilities, call, rpc, platform, invoke, log, emit, start, answer, events, user, state: () => state }
}

it('registers only validated search results, reserves aliases, binds actual refs at the step cut and restores after restart and rewind', async () => {
  const f = fixture()
  f.start(1)
  const a = await f.invoke(search)
  expect(JSON.stringify(a.content)).not.toContain(first.citationId)
  expect(a.meta.workCitations.entries).toEqual([first, second])
  const localScope = a.meta.workCitations.scope
  expect(f.rpc).toHaveBeenCalledWith(expect.objectContaining({ operation: 'retrieve', scope: localScope }), expect.anything())
  f.log(search, a)
  f.start(2)
  const b = await f.invoke(web)
  expect(f.rpc.mock.calls.filter(([body]) => body.scope).map(([body]) => body.message?.method || body.operation)).toEqual(['retrieve', 'tools/call'])
  expect(b.meta.workCitations).toMatchObject({ scope: localScope, entries: [{ ...website, ref: 'S10' }] })
  expect(JSON.parse(JSON.parse(b.content[0].text)).web_results[0].ref).toBe('S10')
  expect(JSON.stringify(b.content)).not.toContain('work_')
  f.log(web, b, 2)
  const seq = f.answer('a', 2, 'first [s9] [S10] `[S4]`')
  f.start(3)
  f.answer('b', 3, '[S10][S4][S9] [S4]')
  expect(citationProjection.stateSchema.safeParse(f.state()).success).toBe(true)
  expect(JSON.stringify(citationProjection.wire.view(f.state()))).not.toContain(localScope)
  for (const runtime of [f, fixture(f.events), fixture(f.events, f.events.length)]) {
    for (const selector of [{ messageId: 'a' }, { turn: 1, seq }]) {
      const index = await (await runtime.call('index', selector)).json()
      expect(index.entries).toEqual([{ ref: 'S9', kind: 'rag', groupKey: second.groupKey, sourceKey: second.sourceKey }])
    }
    const index = await (await runtime.call('index', { messageId: 'b' })).json()
    expect(index.entries.map(e => e.ref)).toEqual(['S10', 'S4', 'S9'])
  }
  expect((await fixture(f.events).invoke(search)).meta.workCitations.scope).toBe(localScope)
  expect((await fixture(f.events, f.events.length).invoke(search)).meta.workCitations.scope).not.toBe(localScope)
})

it('groups an inherited passage with its fork alias without sharing the authorization scope', async () => {
  const parent = fixture()
  const original = await parent.invoke(search)
  parent.log(search, original)
  const fork = fixture(parent.events, parent.events.length)
  const fresh = await fork.invoke(search)
  expect(fresh.meta.workCitations.scope).not.toBe(original.meta.workCitations.scope)
  const alias = fresh.meta.workCitations.entries[0].ref
  expect(alias).not.toBe(first.ref)
  fork.log(search, fresh, 2)
  fork.start(3)
  const text = '1. Parent [S4]\n    - Same passage [' + alias + ']'
  fork.answer('combined', 3, text)
  const { entries } = await (await fork.call('index', { messageId: 'combined' })).json()
  expect(entries.map(row => row.ref)).toEqual([first.ref, alias])
  const { groups, ranges } = numberCitations([{ markers: citationMarkers(text), blockIndex: 0 }], entries)
  expect(groups).toHaveLength(1)
  expect(ranges[0].map(row => row.copyText)).toEqual(['[1]', '[1]'])
  await fork.call('resolve', { messageId: 'combined', refs: [first.ref, alias] })
  expect(fork.platform.mock.calls.map(([body]) => body.scope)).toEqual([
    original.meta.workCitations.scope, fresh.meta.workCitations.scope
  ])
})

it('rejects invented refs and platform IDs, sends only referenced items, never substitutes the first passage, guards account changes', async () => {
  const f = fixture()
  f.log(search, await f.invoke(search))
  f.start(2)
  f.answer('a', 2, '[S9]')
  for (const input of [{ refs: ['S4'] }, { refs: ['S9'], scope }, { refs: ['S9'], citationId: first.citationId }]) {
    expect((await f.call('resolve', { messageId: 'a', ...input })).ok).toBe(false)
  }
  expect(f.platform).not.toHaveBeenCalled()
  const input = { messageId: 'a', refs: ['S9'] }
  const payload = { citationId: first.citationId, type: 'rag', canPreview: true, versionState: 'same', sourcePayload: { documentName: 'doc', items: [{ itemId: '0', content: 'wrong' }, { itemId: '1', content: 'right' }] } }
  f.platform.mockResolvedValueOnce({ items: [payload] })
  const result = await (await f.call('resolve', input)).json()
  expect(result.items[0].sourcePayload.items).toEqual([payload.sourcePayload.items[1]])
  expect(JSON.stringify(result)).not.toContain(first.citationId)
  expect(f.platform.mock.calls[0][0].workItems).toEqual([{ citationId: first.citationId, itemIds: ['1'] }])
  f.platform.mockResolvedValueOnce({ items: [{ ...payload, sourcePayload: { items: [payload.sourcePayload.items[0]] } }] })
  expect((await (await f.call('resolve', input)).json()).items).toEqual([])
  f.platform.mockResolvedValueOnce({ ticket: 'a'.repeat(43), expiresIn: 60 })
  expect((await (await f.call('preview', input)).json()).ticket).toBe('a'.repeat(43))
  expect(f.platform.mock.calls.at(-1)[0]).toMatchObject({ operation: 'preview', citationId: first.citationId, itemId: '1' })
  f.platform.mockImplementationOnce(async () => { f.user.tenant = { id: 7 }; return { items: [payload] } })
  expect((await f.call('resolve', input)).ok).toBe(false)
  expect((await (await f.call('index', { messageId: 'a' })).json()).entries).toEqual([])
})

it('keeps nested program values private and binds only successful model-visible run_code outputs', async () => {
  const f = fixture()
  const result = await f.invoke(search, Symbol())
  expect(result.value).toEqual({ chunks })
  const pos = { turn: 1, step: 1 }
  const seq = f.emit({ type: 'tool/call', data: { ...pos, name: 'run_code', callId: 'root' } })
  const nested = { rootCallId: 'root', parentCallId: 'root', subCallId: 'child', name: search }
  f.emit({ type: 'tool/ptc-dispatch-start', data: nested })
  f.emit({ type: 'tool/ptc-dispatch', data: { ...nested, isError: false, meta: result.meta, content: result.content } })
  f.emit({ type: 'tool/result', sourceEventSeqs: [seq], surfaceOp: 'append', data: { ...pos, message: { toolCallId: 'root', content: [{ type: 'text', text: '{"ref":"S9"}' }] } } })
  f.start(2)
  expect((await (await f.call('index', { turn: 1, step: 2 })).json()).entries.map(e => e.ref)).toEqual(['S9'])
})

it('forwards scope only through fixed broker operations and Web headers, preserving tool arguments', async () => {
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'web_search', arguments: { query: 'foo' } } }
  const rpc = { message, connectionKey: 'key', scope }
  expect(parseWorkMcpRequest(rpc)).toEqual(rpc)
  expect(() => parseWorkMcpRequest({ ...rpc, message: { ...message, method: 'tools/list' } })).toThrow()
  const resolve = { operation: 'resolve', scope, connectionKey: 'key', workItems: [{ citationId: first.citationId, itemIds: ['0'] }] }
  expect(parseWorkResourceRequest(resolve)).toEqual(resolve)
  for (const extra of [{ path: '/' }, { scope: 'bogus' }, { workItems: [{ citationId: 'id', itemIds: ['1'] }] }]) {
    expect(() => parseWorkResourceRequest({ ...resolve, ...extra })).toThrow()
  }
  const client = new EnterpriseClient({})
  client.request = vi.fn(async path => path.endsWith('/mcp') ? Response.json({ id: 1 }) : Response.json({ status_code: 200, data: { chunks } }))
  expect(await client.handleWorkResources({ operation: 'retrieve', scope, query: 'foo', spaceIds: [2] })).toEqual({ chunks })
  await client.handleWorkResources(resolve)
  await client.handleWorkCapabilities(rpc)
  expect(client.request.mock.calls.map(([path]) => path)).toEqual(['/api/v1/knowledge/space/retrieve', '/api/v1/citations/resolve', '/api/v1/dsh/work/mcp'])
  for (const [, options] of client.request.mock.calls) {
    const headers = new Headers(options.headers)
    expect(headers.get('X-Bisheng-Work-Scope')).toBe(scope)
    expect(headers.get('X-Bisheng-Work-Citations')).toBe('1')
    expect(options.body).not.toHaveProperty('scope')
  }
  expect(client.request.mock.calls.at(-1)[1].body).toEqual(message)
})


it('dispatches the registered knowledge tool through the installed Harness pipeline and replays its committed event shape', async () => {
  const f = fixture()
  const ctx = new Context()
  try {
    ctx.provide('sessionProjections', f.ctx.sessionProjections)
    await ctx.plugin(SystemPrompt).await()
    await ctx.plugin(ToolsService).await()
    ctx.tools.setRoot(new NativeToolRegistry())
    f.session.append = (type, data, options) => ({ seq: f.emit({ type, data, ...options }) })
    const config = { state: () => account, refreshState: async () => {}, request: f.rpc }
    const runtime = { ...f.ctx, on: ctx.on.bind(ctx), tools: ctx.tools, systemPrompt: ctx.systemPrompt }
    const citations = applyWorkCitations(runtime, config)
    const selected = applyWorkResources(runtime, { ...config, citations })
    await selected.select(f.session.id, [1])
    const result = await ctx.tools.execute({
      calls: [{ type: 'tool-call', name: search, id: ToolCallId('real'), arguments: '{"query":"test"}' }],
      agent: { session: f.session }, signal: new AbortController().signal, log: { turn: 1, step: 1 }
    })
    expect(result.results[0].result).toMatchObject({ isError: false, meta: { workCitations: { entries: [first, second] } } })
    expect(f.events.at(-1).data.message.content).toEqual([{ type: 'text', text: JSON.stringify({ chunks }) }])
    f.start(2)
    f.answer('answer', 2, '[S9]')
    expect((await (await f.call('index', { messageId: 'answer' })).json()).entries.map(entry => entry.ref)).toEqual(['S9'])
  } finally { await ctx.fiber.dispose() }
})

it('splits an oversized detail batch, retaining successful passages without another search', async () => {
  const f = fixture()
  f.log(search, await f.invoke(search))
  f.start(2)
  f.answer('answer', 2, '[S4][S9]')
  const searches = () => f.rpc.mock.calls.filter(([body]) => body.operation === 'retrieve' || body.message?.method === 'tools/call').length
  const count = searches()
  f.platform.mockRejectedValueOnce(Object.assign(new Error(), { status: 413 }))
    .mockRejectedValueOnce(new Error('temporary'))
    .mockResolvedValueOnce({ items: [{ type: 'rag', citationId: first.citationId, sourcePayload: { items: [{ itemId: '1', content: 'visible' }] } }] })
  const result = await (await f.call('resolve', { messageId: 'answer', refs: ['S4', 'S9'] })).json()
  expect(result.items.map(row => row.ref)).toEqual(['S9'])
  expect(result.unresolved).toEqual([{ ref: 'S4', reason: 'retryable' }])
  expect(searches()).toBe(count)
})

it('leaves old, malformed, unreferenced and failed search results without interactive citations', async () => {
  for (const workCitations of [undefined, { version: 2, entries: [first] }, mapping(first), mapping(first, first), mapping({ ...first, itemId: '' }, second)]) {
    const f = fixture([], 0, { chunks, ...(workCitations ? { workCitations } : {}) })
    const result = await f.invoke(search)
    expect(result.meta).toEqual({})
    if (workCitations) expect(JSON.stringify(result.content)).not.toContain('S4')
    expect(JSON.parse(result.content[0].text).chunks.map(row => row.content)).toEqual(['a', 'b'])
    f.log(search, result)
    const valid = await fixture().invoke(search)
    f.log('third_party', valid)
    f.log(search, { ...valid, error: true })
    f.start(2)
    f.answer('untrusted', 2, '[S9][S4]')
    expect((await (await f.call('index', { messageId: 'untrusted' })).json()).entries).toEqual([])
  }
})

it('keeps historical citations after compaction while excluding dropped sources from follow-ups', async () => {
  const f = fixture()
  f.log(search, await f.invoke(search))
  f.start(2)
  const seq = f.answer('first', 2, '[S4]')
  f.emit({ type: 'user/message', surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 }, data: {} })
  f.start(3)
  f.answer('second', 3, '[S4][S9]')
  f.emit({ type: 'user/message', surfaceOp: { op: 'replace', startSeq: seq, endSeq: f.events.length - 1 }, data: {} })
  f.start(4)
  f.answer('third', 4, '[S4][S9]')
  for (const messageId of ['first', 'second', 'third']) {
    const { entries } = await (await f.call('index', { messageId })).json()
    expect(entries.map(entry => entry.ref)).toEqual(messageId === 'third' ? [] : ['S4'])
  }
})


it('shares a scope on concurrent MCP searches and reserves distinct aliases for colliding handles', async () => {
  const f = fixture()
  const results = await Promise.all([f.invoke(knowledge), f.invoke(web)])
  const [rag, site] = results.map(result => result.meta.workCitations)
  expect(rag.scope).toEqual(site.scope)
  expect(new Set([...rag.entries, ...site.entries].map(row => row.ref)).size).toBe(3)
  for (const value of results) expect(JSON.stringify(value.content)).not.toContain('workCitations')
  expect(JSON.parse(results[0].content[0].text).chunks.map(chunk => chunk.ref)).toEqual(rag.entries.map(row => row.ref))
  f.log(knowledge, results[0])
  f.log(web, results[1])
  f.start(2)
  f.answer('mixed', 2, '[' + rag.entries[1].ref + '][' + site.entries[0].ref + ']')
  const { entries } = await (await f.call('index', { messageId: 'mixed' })).json()
  expect(entries.map(row => row.kind)).toEqual(['rag', 'web'])
  expect((await f.call('preview', { messageId: 'mixed', refs: [site.entries[0].ref] })).ok).toBe(false)
})

it.each([1, 129])('bounds requests by group and passage count for %s groups', async groups => {
  const rows = Array.from({ length: 129 }, (_, index) => ({
    ...first, ref: 'S' + (index + 1), itemId: String(index), citationId: 'work_' + (index % groups).toString(16).padStart(32, '0')
  }))
  const f = fixture([], 0, { chunks: rows.map(({ ref }) => ({ ref })), workCitations: mapping(...rows) })
  f.log(search, await f.invoke(search))
  f.start(2)
  f.answer('many', 2, rows.map(row => '[' + row.ref + ']').join(' '))
  f.platform.mockImplementation(async ({ workItems }) => ({
    unresolved: workItems.map(({ citationId }) => ({ reason: 'expired', citationId }))
  }))
  const result = await (await f.call('resolve', { messageId: 'many', refs: rows.map(row => row.ref) })).json()
  expect(result.unresolved).toEqual(rows.map(row => ({ reason: 'expired', ref: row.ref })))
  expect(f.platform).toHaveBeenCalledTimes(groups === 1 ? 2 : 5)
  for (const [{ workItems }] of f.platform.mock.calls) {
    expect(workItems.length).toBeLessThanOrEqual(32)
    expect(workItems.flatMap(item => item.itemIds).length).toBeLessThanOrEqual(128)
  }
})


it('drops a late response to a retried generation, then allows details for the committed message', async () => {
  const f = fixture()
  f.log(search, await f.invoke(search))
  f.start(2)
  f.platform.mockImplementationOnce(async () => {
    f.emit({ type: 'assistant/attempt', data: { turn: 1, step: 2 } })
    return { items: [{ type: 'rag', citationId: first.citationId, sourcePayload: { items: [{ itemId: '0', content: 'stale' }] } }] }
  })
  const reply = await f.call('resolve', { turn: 1, step: 2, refs: ['S4'] })
  expect(reply.ok).toBe(false)
  expect(await reply.text()).not.toContain('stale')
  f.answer('final', 2, '[S9]')
  f.platform.mockResolvedValueOnce({ unresolved: [{ citationId: first.citationId, reason: 'forbidden' }] })
  expect(await (await f.call('resolve', { messageId: 'final', refs: ['S9'] })).json())
    .toEqual({ items: [], unresolved: [{ ref: 'S9', reason: 'forbidden' }] })
})

it('puts citation instructions only on registered search tool descriptions, independent of the composer picker', async () => {
  const f = fixture()
  expect(f.tools[web]).toBeUndefined()
  await f.capabilities.sync()
  for (const name of [web, knowledge]) expect(f.tools[name].description).toContain(citationPrompt)
  expect(f.tools.mcp__bisheng__calendar.description).not.toContain(citationPrompt)
  expect(f.tools[search].description).not.toContain(citationPrompt)
  expect(f.rpc.mock.calls.some(([body]) => body.message?.method === 'tools/call')).toBe(false)
})
