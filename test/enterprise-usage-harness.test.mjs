import { afterEach, describe, expect, it, vi } from 'vitest'
import { createUsageHarness } from '../packages/dsh-desktop-enterprise/usage-harness.js'
import { createUsageTelemetry } from '../packages/dsh-desktop-enterprise/usage-telemetry.js'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { ToolRuntime } from '@deepseek-ai/dsh-tools'
import { LlmRuntime, LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseToken } from '../packages/dsh-desktop-enterprise/contract.js'
import { apply as applyEnterprise } from '../packages/dsh-desktop-enterprise/index.js'
import { formatFileMention } from '@deepseek-ai/dsh-file-reference/grammar'

// 覆盖 AC: AC-03、AC-04、AC-20、AC-21、AC-22、AC-23、AC-24、AC-25、AC-26、AC-27、AC-28、AC-41。
const handles = []
afterEach(() => { for (const h of handles.splice(0)) h.dispose(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers() })

function setup() {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-30T15:50:00Z'))
  const events = []
  const listeners = new Map()
  const sessions = new Map()
  const ctx = {
    on(name, callback, options) {
      const items = listeners.get(name) ?? []
      items.push({ callback, options })
      listeners.set(name, items)
      return () => listeners.set(name, items.filter(item => item.callback !== callback))
    },
    get(name) { if (name === 'sessions') return { get: id => sessions.get(id) } }
  }
  const h = createUsageHarness({ ctx, emit: event => events.push(event) })
  handles.push(h)
  const session = (id, header = {}, owner = true) => {
    const s = { header: { id, ...header }, firstLiveSeq: 0, inheritedEventCount: 0 }
    sessions.set(id, s)
    if (owner) for (const { callback } of listeners.get('agent/inbox/inserted') ?? []) callback({ agent: { session: s },
      message: { id: `owner-retry-${id}`, source: { kind: 'retry', rpcId: `owner-request-${id}` }, content: [] } })
    return s
  }
  const emit = async (name, ...args) => {
    const values = []
    for (const { callback } of listeners.get(name) ?? []) values.push(callback(...args))
    const settled = await Promise.all(values)
    await vi.advanceTimersByTimeAsync(0)
    return settled
  }
  const event = async (s, seq, type, data = {}, time = Date.now()) => emit('session/event', s, { seq, type, data, time })
  return { h, events, session, event, emit, listeners, ctx }
}

async function ownershipScenario(scope) {
  const h = setup(), session = h.session('ownership-root', {}, scope === 'restricted'), agent = { session }
  if (scope === 'restricted') {
    const foreign = { id: 'previous-foreign', source: { kind: 'user', rpcId: 'previous-viewer-request', principal: { kind: 'viewer' } }, content: [{ type: 'text', text: 'private viewer message' }] }
    await h.emit('agent/inbox/inserted', { agent, message: foreign })
    await h.event(session, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/inbox/claimed', { agent, message: foreign, turn: 1 })
    await h.event(session, 2, 'turn/end', { turn: 1 })
  }
  h.events.length = 0
  return { h, session, agent }
}

const ownershipCases = kinds => ['unowned', 'restricted'].flatMap(scope =>
  ['claimed', 'pre-step'].flatMap(entry => kinds.map(kind => ({ scope, entry, kind }))))

async function observeOwnershipInput(h, agent, message, entry) {
  if (entry === 'claimed') await h.emit('agent/inbox/claimed', { agent, message, turn: 2 })
  else {
    const decision = { kind: 'enter' }
    const next = vi.fn(async () => decision)
    expect(await h.emit('agent/pre-step', { agent, turn: 2, step: 1, messages: [message] }, next)).toEqual([decision])
    expect(next).toHaveBeenCalledOnce()
  }
}

describe('usage public Harness event adapter', () => {
  // F002 覆盖 AC: AC-01, AC-03, AC-04, AC-05, AC-06, AC-07, AC-08, AC-09, AC-10, AC-23, AC-27, AC-28.
  it.each([
    { label: 'original text', content: [{ type: 'text', text: '  中文\n' }, { type: 'text', text: '第二段  ' }], query: '  中文\n第二段  ', attached: false },
    { label: 'file only', content: [{ type: 'file', attachment: { name: 'not-collected.txt', attachmentId: 'file-id' } }], query: '', attached: true },
    { label: 'image only', content: [{ type: 'image', attachment: { name: 'not-collected.png', attachmentId: 'image-id' } }], query: '', attached: true },
    { label: 'mixed', content: [{ type: 'text', text: '原文' }, { type: 'file', attachment: { name: 'not-collected.txt' } }], query: '原文', attached: true },
    { label: 'desktop file reference', content: [{ type: 'text', text: '@/workspace/not-collected.txt' }], query: '', attached: true },
    { label: 'file reference across text blocks', content: [{ type: 'text', text: '@/workspace/not-' }, { type: 'text', text: 'collected.txt' }], query: '', attached: true },
    { label: 'desktop mixed reference', content: [{ type: 'text', text: '  中文\n\n第二段  @/workspace/not-collected.txt' }], query: '  中文\n\n第二段  ', attached: true },
    { label: 'quoted desktop file reference', content: [{ type: 'text', text: '@"/workspace/not-collected file.txt"' }], query: '', attached: true },
    { label: 'relative and Windows references', content: [{ type: 'text', text: '@not-collected.txt @C:\\files\\not-collected.txt' }], query: '', attached: true },
    { label: 'file reference punctuation', content: [{ type: 'text', text: '读取 @/workspace/not-collected.txt， 然后总结' }], query: '读取 ， 然后总结', attached: true },
    { label: 'ordinary paths and email', content: [{ type: 'text', text: '查看 /workspace/notes.txt 联系 user@example.com，正文 @ 符号' }], query: '查看 /workspace/notes.txt 联系 user@example.com，正文 @ 符号', attached: false },
    { label: 'email across text blocks', content: [{ type: 'text', text: 'user' }, { type: 'text', text: '@example.com' }], query: 'user@example.com', attached: false },
    { label: 'session reference', content: [{ type: 'text', text: '@[会话 标题](dsh-session:InJvb3Qi) 继续' }], query: '@[会话 标题](dsh-session:InJvb3Qi) 继续', attached: false },
    { label: 'session label with nested and escaped brackets', content: [{ type: 'text', text: '@[label [detail\\]](dsh-session:InJvb3Qi) 继续' }], query: '@[label [detail\\]](dsh-session:InJvb3Qi) 继续', attached: false },
    { label: 'session label quote cannot hide a following file', content: [{ type: 'text', text: '@[label @"open](dsh-session:InJvb3Qi) @"/workspace/not-collected file.txt"' }], query: '@[label @"open](dsh-session:InJvb3Qi) ', attached: true },
    { label: 'many unfinished session markers', content: [{ type: 'text', text: '@[x '.repeat(16384) + '@"/workspace/not-collected file.txt"' }], query: '', attached: true },
    { label: 'large text with file reference', content: [{ type: 'text', text: 'x'.repeat(65537) + ' @/workspace/not-collected.txt' }], query: null, attached: true },
    { label: 'large text', content: [{ type: 'text', text: 'x'.repeat(65537) }], query: null, attached: false },
    { label: 'escaped JSON budget', content: [{ type: 'text', text: '\u0001'.repeat(65536) }], query: null, attached: false },
    { label: 'invalid Unicode', content: [{ type: 'text', text: '\ud800' }], query: null, attached: false },
    { label: 'unsupported input part', content: [{ type: 'text', text: 'known' }, { type: 'future-content' }], query: null, attached: false }
  ])('submission details: $label', async ({ content, query, attached }) => {
    const h = setup(), session = h.session('details-root')
    await h.emit('agent/inbox/inserted', { agent: { session }, message: { id: 'details-message', source: { kind: 'user', rpcId: 'details-request' }, content } })
    expect(h.events).toHaveLength(1)
    expect(h.events[0]).toMatchObject({ event_type: 'dsh_user_submission', submission_id: 'details-request', agent_session_id: 'details-root', query_text: query, has_attachment: attached })
    expect(JSON.stringify(h.events)).not.toContain('not-collected')
  })
  it.each(ownershipCases(['retry', 'empty-user']))('does not grant Host ownership from internal $kind in $scope via $entry', async ({ scope, entry, kind }) => {
    // AC-05/08/20/23/41: generation bookkeeping alone must not admit an owner.
    const { h, session, agent } = await ownershipScenario(scope)
    const message = { id: 'internal-input', source: { kind: kind === 'retry' ? 'retry' : 'user' }, content: kind === 'retry' ? [] : [{ type: 'text', text: ' ' }] }
    await h.emit('agent/inbox/inserted', { agent, message })
    await h.event(session, 3, 'turn/start', { turn: 2 })
    await observeOwnershipInput(h, agent, message, entry)
    await h.event(session, 4, 'step/start', { turn: 2, step: 1 })
    await h.event(session, 5, 'assistant/message', { turn: 2, step: 1 })
    await h.event(session, 6, 'turn/end', { turn: 2 })
    expect(h.events).toEqual([])
  })

  it.each(ownershipCases(['user', 'explicit-retry']))('keeps trusted $kind ownership in $scope via $entry', async ({ scope, entry, kind }) => {
    // AC-20/23/24: real owner input and explicit RPC retry keep existing behavior.
    const { h, session, agent } = await ownershipScenario(scope)
    const message = kind === 'user'
      ? { id: 'owner-message', source: { kind: 'user' }, content: [{ type: 'text', text: 'private owner message' }] }
      : { id: 'owner-retry', source: { kind: 'retry', rpcId: 'explicit-owner-request' }, content: [] }
    await h.emit('agent/inbox/inserted', { agent, message })
    await h.event(session, 3, 'turn/start', { turn: 2 })
    await observeOwnershipInput(h, agent, message, entry)
    await h.event(session, 4, 'step/start', { turn: 2, step: 1 })
    await h.event(session, 5, 'assistant/message', { turn: 2, step: 1 })
    await h.event(session, 6, 'turn/end', { turn: 2 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(kind === 'user' ? 1 : 0)
    expect(h.events.filter(event => event.event_type === 'dsh_agent_span').map(event => event.span_type)).toEqual(['model', 'driver'])
    expect(JSON.stringify(h.events.filter(event => event.event_type !== 'dsh_user_submission'))).not.toContain('private owner message')
    if (kind === 'user') expect(h.events.find(event => event.event_type === 'dsh_user_submission')?.query_text).toBe('private owner message')
  })

  it.each([
    { label: 'text', text: 'private accepted input', query: 'private accepted input', attached: false },
    { label: 'Desktop TXT only', text: formatFileMention({ path: '/workspace/not-collected.txt', kind: 'file' }, false), query: '', attached: true },
    { label: 'Desktop text and TXT', text: 'private accepted input ' + formatFileMention({ path: '/workspace/not-collected file.txt', kind: 'file' }, false), query: 'private accepted input ', attached: true }
  ])('collects a real public Agent execution: $label', async ({ text, query, attached }) => {
    const ctx = new Context()
    let report
    let handle
    try {
      for (const plugin of [SessionStore, SessionProjectionRegistry, PersistedSessionDataService, AgentRegistry, SystemPrompt, ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(plugin)
      class FixtureModel extends LlmAdapter {
        async *stream() {
          yield { type: 'text-delta', index: 0, text: 'private model output' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['third-party-fixture'], new FixtureModel())
      const batches = []
      report = createUsageTelemetry({ ctx, send: async body => {
        batches.push(body.batch)
        return { status_code: 200, data: { accepted_count: body.batch.events.length, ingest_status: 'queued' } }
      } })
      report.ingest({ connected: true, connectionKey: 'real-host-connection', usageTelemetryEpoch: 1, usage_telemetry: { version: 1 } })
      handle = await ctx.agents.create({ sessionId: SessionId('e2e-usage-thirdparty'), agentOptions: { provider: 'third-party-fixture', model: 'fixture' } })
      handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), 'next-turn', true)
      await handle.agent.whenIdle()
      await new Promise(resolve => setTimeout(resolve, 1100))
      const events = batches.flatMap(batch => batch.events)
      expect(events.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(1)
      expect(events.filter(event => event.event_type === 'dsh_agent_span').map(event => event.span_type)).toEqual(expect.arrayContaining(['model', 'driver']))
      expect(events.find(event => event.event_type === 'dsh_user_submission')).toMatchObject({ query_text: query, has_attachment: attached })
      expect(JSON.stringify(events)).not.toContain('not-collected')
      expect(JSON.stringify(events.filter(event => event.event_type !== 'dsh_user_submission'))).not.toContain('private accepted input')
      expect(JSON.stringify(events)).not.toContain('private model output')
      expect(events.filter(event => event.event_type !== 'dsh_client_capture').every(event => event.root_session_id === 'e2e-usage-thirdparty')).toBe(true)
    } finally {
      report?.dispose()
      await handle?.dispose()
      await ctx.fiber.dispose()
    }
  })

  it('loads the real enterprise apply in standalone Web and reports the owner through its original bearer', async () => {
    const home = await mkdtemp(join(tmpdir(), 'e2e-usage-web-owner-'))
    const ctx = new Context()
    let handle, plugin
    try {
      vi.stubEnv('DSH_HOME', home)
      vi.stubEnv('DSH_WEB_RUNTIME', '1')
      vi.stubEnv('DSH_DESKTOP_ENTERPRISE_BROKER_URL', '')
      vi.stubEnv('DSH_DESKTOP_ENTERPRISE_BROKER_CAPABILITY', '')
      const base = 'https://usage-owner.example'
      const user = { id: '42', username: 'owner', display_name: 'Owner' }, tenant = { id: '6', name: 'Test tenant' }
      const tokens = parseToken({ token_type: 'Bearer', access_token: 'fixture-original-desktop-access',
        refresh_token: 'fixture-refresh', expires_in: 3600, refresh_expires_in: 7200,
        session_id: 'fixture-session', session_expires_at: new Date(Date.now() + 7200_000).toISOString(), user, tenant }, base)
      await writeFile(join(home, 'enterprise-session.json'), JSON.stringify({ base, user, tenant, tokens }))
      const reports = [], paths = []
      vi.stubGlobal('fetch', async (url, init) => {
        const path = new URL(url).pathname
        paths.push(path)
        if (path === '/api/v1/dsh/config') return Response.json({ enabled: true, client_id: 'dsh-desktop', contract_version: '0.5.0', usage_telemetry: { version: 1 } })
        if (path === '/api/v1/dsh/telemetry/events') {
          const batch = JSON.parse(init.body)
          reports.push({ bearer: new Headers(init.headers).get('authorization'), batch })
          return Response.json({ status_code: 200, data: { accepted_count: batch.events.length, ingest_status: 'queued' } })
        }
        if (path === '/api/v1/dsh/models') return Response.json({ object: 'list', data: [] })
        if (path === '/api/v1/dsh/usage') return Response.json({})
        return new Response(null, { status: 404 })
      })
      const routes = new Map()
      ctx.provide('connection', { fetch: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } } })
      for (const dependency of [SessionStore, SessionProjectionRegistry, PersistedSessionDataService, AgentRegistry, SystemPrompt, ToolRuntime, NativeToolRegistry, LlmRuntime, AgentLoop]) await ctx.plugin(dependency)
      class OwnerModel extends LlmAdapter {
        async *stream() {
          yield { type: 'text-delta', index: 0, text: 'private model output' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        }
      }
      ctx.llm.registerAdapter(['third-party-owner-fixture'], new OwnerModel())
      plugin = ctx.plugin({ name: 'usage-enterprise-apply-smoke', inject: ['connection', 'llm'], apply: applyEnterprise }, {})
      await plugin
      await vi.waitFor(() => expect(reports.flatMap(item => item.batch.events).some(event => event.event_type === 'dsh_client_capture')).toBe(true), { timeout: 3000 })
      handle = await ctx.agents.create({ sessionId: SessionId('e2e-real-web-owner'), agentOptions: { provider: 'third-party-owner-fixture', model: 'fixture' } })
      handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'private owner input' }] }), 'next-turn', true)
      await handle.agent.whenIdle()
      // Submission is queued at insert; model/driver spans close at turn end and can flush in the next 1s batch.
      await vi.waitFor(() => {
        const reported = reports.flatMap(item => item.batch.events)
        expect(reported.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(1)
        expect(reported.filter(event => event.event_type === 'dsh_agent_span').map(event => event.span_type)).toEqual(expect.arrayContaining(['model', 'driver']))
      }, { timeout: 3000 })
      const events = reports.flatMap(item => item.batch.events)
      expect(events.find(event => event.event_type === 'dsh_client_capture')).toMatchObject({ runtime: 'web' })
      expect(reports.every(item => item.bearer === 'Bearer fixture-original-desktop-access')).toBe(true)
      expect(events.find(event => event.event_type === 'dsh_user_submission')?.query_text).toBe('private owner input')
      expect(JSON.stringify(events.filter(event => event.event_type !== 'dsh_user_submission'))).not.toContain('private owner input')
      expect(JSON.stringify(events)).not.toMatch(/private model output|fixture-original-desktop-access/)
      expect(paths.some(path => path.includes('/oauth') || path.includes('/auth/exchange'))).toBe(false)
      if (process.env.DSH_USAGE_TEST_EVENTS_OUTPUT) await writeFile(process.env.DSH_USAGE_TEST_EVENTS_OUTPUT, JSON.stringify({ version: 1, events }, null, 2))
      await plugin.dispose()
      const count = reports.length
      handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'after plugin unload' }] }), 'next-turn', true)
      await handle.agent.whenIdle()
      await new Promise(resolve => setTimeout(resolve, 1100))
      expect(reports).toHaveLength(count)
    } finally {
      await plugin?.dispose()
      await handle?.dispose()
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })

  it('keeps the accepted query once and excludes technical retries', async () => {
    const h = setup(), s = h.session('root'), agent = { session: s }
    const message = { id: 'm1', source: { kind: 'user', rpcId: 'request-1' }, content: [{ type: 'text', text: 'private message' }] }
    await h.emit('agent/inbox/inserted', { agent, message })
    await h.emit('agent/inbox/inserted', { agent, message })
    await h.emit('agent/inbox/inserted', { agent, message: { ...message, id: 'm2', source: { kind: 'retry' } } })
    await h.emit('agent/inbox/inserted', { agent, message: { ...message, id: 'm3', content: [{ type: 'text', text: ' ' }] } })
    expect(h.events).toHaveLength(1)
    expect(h.events[0]).toMatchObject({ event_type: 'dsh_user_submission', submission_id: 'request-1', root_session_id: 'root' })
    expect(h.events[0]).toMatchObject({ query_text: 'private message', has_attachment: false })
  })

  it('follows only subagent origin and keeps ordinary forks as new roots', async () => {
    const h = setup(), root = h.session('root'), child = h.session('child', { origin: 'subagent', parentSession: 'root' }, false)
    const fork = h.session('fork', { parentSession: 'root' })
    for (const s of [root, child, fork]) {
      await h.event(s, 1, 'turn/start', { turn: 1 }, 1000)
      await h.event(s, 2, 'turn/end', { turn: 1 }, 2000)
    }
    expect(h.events.map(e => e.root_session_id)).toEqual(['root', 'root', 'fork'])
  })

  it.each([true, false])('does not count a delegated subagent user-shaped message or grant it owner identity (known owner parent: %s)', async knownOwner => {
    const h = setup(), root = h.session('root', {}, knownOwner)
    if (!knownOwner) await h.emit('agent/inbox/inserted', { agent: { session: root }, message: {
      id: 'foreign-root-input', source: { kind: 'user', rpcId: 'foreign-root-request', principal: { kind: 'viewer' } },
      content: [{ type: 'text', text: 'foreign root input' }] } })
    const child = h.session('child', { origin: 'subagent', parentSession: 'root' }, false)
    // rc.5 SubagentManager.start supplies exactly kind=user without a browser rpcId.
    const message = { id: 'delegated-task', source: { kind: 'user' }, content: [{ type: 'text', text: 'private delegated prompt' }] }
    const agent = { session: child }
    await h.emit('agent/inbox/inserted', { agent, message })
    await h.event(child, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    await h.event(child, 2, 'turn/end', { turn: 1 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toEqual([])
    expect(h.events.filter(event => event.event_type === 'dsh_agent_span')).toHaveLength(knownOwner ? 1 : 0)
    expect(JSON.stringify(h.events)).not.toContain('private delegated prompt')
    const human = { id: 'child-owner-input', source: { kind: 'user', rpcId: 'child-owner-request' }, content: [{ type: 'text', text: 'owner child input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: human })
    await h.event(child, 3, 'turn/start', { turn: 2 })
    await h.emit('agent/inbox/claimed', { agent, message: human, turn: 2 })
    await h.event(child, 4, 'turn/end', { turn: 2 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toEqual([
      expect.objectContaining({ submission_id: 'child-owner-request', root_session_id: 'root' })
    ])
  })

  it('excludes inherited replay and emits separate model/tool/driver lanes without tool data', async () => {
    const h = setup(), s = h.session('root')
    s.firstLiveSeq = 10
    await h.event(s, 2, 'turn/start', { turn: 1 }, 1000)
    await h.event(s, 3, 'turn/end', { turn: 1 }, 2000)
    await h.event(s, 10, 'turn/start', { turn: 2 }, 3000)
    await h.event(s, 11, 'step/start', { turn: 2, step: 1 }, 3100)
    await h.event(s, 12, 'assistant/message', { turn: 2, step: 1, message: { content: 'private' } }, 3200)
    await h.event(s, 13, 'tool/call', { turn: 2, step: 1, callId: 'call-a', arguments: 'secret' }, 3300)
    await h.event(s, 14, 'tool/result', { turn: 2, step: 1, message: { callId: 'call-a', content: 'secret-result' } }, 3500)
    await h.event(s, 15, 'turn/end', { turn: 2 }, 3600)
    expect(h.events.map(e => e.span_type)).toEqual(['model', 'tool', 'driver'])
    expect(h.events[1]).toMatchObject({ related_call_id: 'call-a', started_at_ms: 3300, ended_at_ms: 3500 })
    expect(JSON.stringify(h.events)).not.toMatch(/secret|private/)
  })

  it('observes human waits transparently before answerers and closes even on rejection', async () => {
    const h = setup(), s = h.session('root'), agent = { session: s }
    const error = new Error('answerer failed')
    await expect(h.emit('approval/request', { agent, callId: 'c1', reason: 'private reason' }, async () => { throw error })).rejects.toBe(error)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.listeners.get('approval/request')[0].options).toMatchObject({ prepend: true })
    expect(h.events[0]).toMatchObject({ span_type: 'wait_user', related_call_id: 'c1', wait_scope: 'call' })
    expect(JSON.stringify(h.events)).not.toContain('private reason')
  })

  it('keeps another parallel tool active while a call-scoped question is awaiting a user', async () => {
    const h = setup(), s = h.session('root'), agent = { session: s }
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.event(s, 2, 'tool/call', { turn: 1, step: 1, callId: 'waiting-tool' })
    await h.event(s, 3, 'tool/call', { turn: 1, step: 1, callId: 'working-tool' })
    let answer
    const next = vi.fn(() => new Promise(resolve => { answer = resolve }))
    const pending = h.emit('user-questions/request', { agent, wait: { callId: 'waiting-tool' }, questions: ['private question'] }, next)
    await vi.advanceTimersByTimeAsync(1000)
    await h.event(s, 4, 'tool/result', { turn: 1, step: 1, message: { callId: 'working-tool' } })
    await vi.advanceTimersByTimeAsync(1000)
    const accepted = { kind: 'answer', value: 'private answer' }
    answer(accepted)
    expect(await pending).toEqual([accepted])
    await h.event(s, 5, 'tool/result', { turn: 1, step: 1, message: { callId: 'waiting-tool' } })
    await h.event(s, 6, 'turn/end', { turn: 1 })
    expect(next).toHaveBeenCalledOnce()
    const wait = h.events.find(event => event.span_type === 'wait_user')
    const work = h.events.find(event => event.related_call_id === 'working-tool')
    expect(wait).toMatchObject({ wait_scope: 'call', related_call_id: 'waiting-tool' })
    expect(work.ended_at_ms).toBeLessThan(wait.ended_at_ms)
    expect(JSON.stringify(h.events)).not.toMatch(/private question|private answer/)
  })

  it('records retry backoff and abort cuts instead of waiting for a late turn end', async () => {
    const h = setup(), s = h.session('root'), controller = new AbortController()
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/pre-step', { agent: { session: s }, turn: 1, step: 1, signal: controller.signal }, async () => ({ kind: 'enter' }))
    await h.event(s, 2, 'llm/retry', { turn: 1, step: 1, retryId: 'r1', retry: 1 })
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await vi.advanceTimersByTimeAsync(0)
    const end = Date.now()
    await vi.advanceTimersByTimeAsync(1000)
    await h.event(s, 3, 'turn/end', { turn: 1 })
    expect(h.events).toHaveLength(2)
    expect(h.events.every(e => e.ended_at_ms === end && e.boundary_kind === 'aborted')).toBe(true)
  })

  it('splits observed active lanes at Shanghai midnight and marks stalled timers as gaps', async () => {
    const h = setup(), s = h.session('root')
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(h.events[0]).toMatchObject({ boundary_kind: 'day_split', ended_at_ms: Date.parse('2026-11-30T16:00:00Z') })
    vi.setSystemTime(new Date('2026-12-02T18:00:00Z'))
    h.h.cut(Date.parse('2026-12-01T16:00:00Z'))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.events.at(-1)).toMatchObject({ boundary_kind: 'gap', partial_reason: 'capture_gap' })
    expect(h.events.at(-1)).not.toHaveProperty('ended_at_ms')
  })

  it('reset drops open lanes and late root reads without reattributing them', async () => {
    const h = setup(), s = h.session('root')
    await h.event(s, 1, 'turn/start', { turn: 1 })
    h.h.reset()
    await h.event(s, 2, 'turn/end', { turn: 1 })
    expect(h.events).toEqual([])
    h.h.dispose()
    expect([...h.listeners.values()].every(list => list.length === 0)).toBe(true)
  })

  it('does not attribute later steps of an old running turn to a new account', async () => {
    const h = setup(), s = h.session('root'), agent = { session: s }
    await h.event(s, 1, 'turn/start', { turn: 1 })
    h.h.reset()
    const failure = new Error('original answerer failure')
    const next = vi.fn(async () => { throw failure })
    await expect(h.emit('approval/request', { agent }, next)).rejects.toBe(failure)
    expect(next).toHaveBeenCalledOnce()
    await h.event(s, 2, 'step/start', { turn: 1, step: 2 })
    await h.event(s, 3, 'assistant/message', { turn: 1, step: 2 })
    await h.event(s, 4, 'turn/end', { turn: 1 })
    expect(h.events).toEqual([])
    const fresh = { id: 'new-input', source: { kind: 'user', rpcId: 'new-request' }, content: [{ type: 'text', text: 'new input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: fresh })
    await h.event(s, 5, 'turn/start', { turn: 2 })
    await h.emit('agent/inbox/claimed', { agent, message: fresh, turn: 2 })
    await h.event(s, 6, 'turn/end', { turn: 2 })
    expect(h.events.map(event => event.event_type)).toEqual(['dsh_user_submission', 'dsh_agent_span'])
  })

  it.each([false, true].flatMap(evictRootGuard => [false, true].flatMap(duplicateEnd => [false, true].map(afterCurrentEnd => ({ evictRootGuard, duplicateEnd, afterCurrentEnd })))) )('keeps ended old-turn quarantine across late events (evicted=$evictRootGuard, duplicate=$duplicateEnd, current-ended=$afterCurrentEnd)', async ({ evictRootGuard, duplicateEnd, afterCurrentEnd }) => {
    // AC-05/08/23/41: a late end cannot grant an old turn the new owner's identity.
    const h = setup(), s = h.session('root'), agent = { session: s }
    await h.event(s, 1, 'turn/start', { turn: 1 })
    h.h.reset()
    await h.event(s, 2, 'turn/end', { turn: 1 })
    if (duplicateEnd) await h.event(s, 3, 'turn/end', { turn: 1 })
    // The independent root guard is bounded to 2048 entries. Turn quarantine
    // must remain effective after unrelated shared roots displace that entry.
    if (evictRootGuard) for (let i = 0; i < 2048; i++) {
      const other = h.session(`shared-${i}`, {}, false)
      await h.emit('agent/inbox/inserted', { agent: { session: other }, message: {
        id: `foreign-${i}`, source: { kind: 'user', principal: { kind: 'viewer' } }, content: []
      } })
    }
    const fresh = { id: 'current-input', source: { kind: 'user', rpcId: 'current-request' }, content: [{ type: 'text', text: 'new owner input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: fresh })
    await h.event(s, 4, 'turn/start', { turn: 2 })
    await h.emit('agent/inbox/claimed', { agent, message: fresh, turn: 2 })
    // A closed quarantine marker must not poison a proven current owner's continuation.
    const retry = { id: 'current-internal-retry', source: { kind: 'retry' }, content: [] }
    await h.emit('agent/inbox/inserted', { agent, message: retry })
    await h.emit('agent/inbox/claimed', { agent, message: retry, turn: 2 })
    await h.event(s, 5, 'step/start', { turn: 2, step: 1 })
    await h.event(s, 6, 'assistant/message', { turn: 2, step: 1 })
    if (afterCurrentEnd) await h.event(s, 7, 'turn/end', { turn: 2 })
    await h.event(s, 8, 'step/start', { turn: 1, step: 3 })
    await h.event(s, 9, 'tool/call', { turn: 1, step: 3, callId: 'old-tool' })
    await h.event(s, 10, 'tool/result', { turn: 1, step: 3, message: { callId: 'old-tool' } })
    await h.event(s, 11, 'assistant/message', { turn: 1, step: 3 })
    await h.event(s, 12, 'turn/end', { turn: 1 })
    if (!afterCurrentEnd) await h.event(s, 13, 'turn/end', { turn: 2 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(1)
    expect(h.events.filter(event => event.event_type === 'dsh_agent_span').map(event => [event.turn, event.span_type])).toEqual([[2, 'model'], [2, 'driver']])
  })

  it('quarantines an old accepted message claimed only after the account changes', async () => {
    const h = setup(), s = h.session('root'), agent = { session: s }
    const message = { id: 'queued-old', source: { kind: 'user', rpcId: 'old-request' }, content: [{ type: 'text', text: 'old input' }] }
    await h.emit('agent/inbox/inserted', { agent, message })
    h.h.reset()
    h.events.length = 0
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    await h.event(s, 2, 'step/start', { turn: 1, step: 1 })
    await h.event(s, 3, 'assistant/message', { turn: 1, step: 1 })
    await h.event(s, 4, 'turn/end', { turn: 1 })
    await h.emit('agent/inbox/inserted', { agent, message })
    expect(h.events).toEqual([])
  })

  it('does not transfer an old queued delegated child to a newly proven owner of the parent', async () => {
    const h = setup(), root = h.session('root', {}, false)
    const child = h.session('child', { origin: 'subagent', parentSession: 'root' }, false)
    const agent = { session: child }
    const message = { id: 'old-delegated-input', source: { kind: 'user' }, content: [{ type: 'text', text: 'old internal task' }] }
    await h.emit('agent/inbox/inserted', { agent, message })
    h.h.reset()
    const current = { id: 'new-parent-input', source: { kind: 'user', rpcId: 'new-parent-request' }, content: [{ type: 'text', text: 'new owner input' }] }
    await h.emit('agent/inbox/inserted', { agent: { session: root }, message: current })
    await h.event(root, 1, 'turn/start', { turn: 2 })
    await h.emit('agent/inbox/claimed', { agent: { session: root }, message: current, turn: 2 })
    await h.event(root, 2, 'turn/end', { turn: 2 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(1)
    h.events.length = 0
    await h.event(child, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    await h.event(child, 2, 'turn/end', { turn: 1 })
    expect(h.events).toEqual([])
  })

  it('reads only cold parent headers, disposes the lease, and drops a late root result after reset', async () => {
    const h = setup(), s = h.session('child', { origin: 'subagent', parentSession: 'cold-root' })
    let finish
    const release = vi.fn()
    const getter = h.ctx.get
    h.ctx.get = name => name === 'sessionQuery' ? { observeSession: vi.fn(async () => new Promise(resolve => { finish = resolve })) } : getter(name)
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.event(s, 2, 'turn/end', { turn: 1 })
    h.h.reset()
    finish({ header: { id: 'cold-root' }, [Symbol.dispose]: release, get events() { throw new Error('must not read full log') } })
    await vi.advanceTimersByTimeAsync(0)
    expect(release).toHaveBeenCalledOnce()
    expect(h.events).toEqual([])
  })

  it('does not guess an enterprise owner for execution without a live owner input or a known owner parent', async () => {
    const h = setup(), s = h.session('unknown-owner', {}, false)
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.event(s, 2, 'step/start', { turn: 1, step: 1 })
    await h.event(s, 3, 'assistant/message', { turn: 1, step: 1 })
    await h.event(s, 4, 'turn/end', { turn: 1 })
    expect(h.events).toEqual([])
  })

  it('excludes foreign principal input and descendants, then allows the owner next submission', async () => {
    const h = setup(), s = h.session('shared-root'), agent = { session: s }
    const foreign = { id: 'foreign-message', source: { kind: 'user', rpcId: 'foreign-request', principal: { kind: 'viewer', id: 'private-viewer' } }, content: [{ type: 'text', text: 'private viewer input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: foreign })
    await h.event(s, 1, 'turn/start', { turn: 1 })
    await h.emit('agent/inbox/claimed', { agent, message: foreign, turn: 1 })
    const child = h.session('shared-child', { origin: 'subagent', parentSession: 'shared-root' }, false)
    await h.event(child, 1, 'turn/start', { turn: 1 })
    await h.event(child, 2, 'turn/end', { turn: 1 })
    await h.event(s, 2, 'turn/end', { turn: 1 })
    expect(h.events).toEqual([])
    const owner = { id: 'owner-fresh', source: { kind: 'user', rpcId: 'owner-fresh-request' }, content: [{ type: 'text', text: 'owner input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: owner })
    await h.event(s, 3, 'turn/start', { turn: 2 })
    await h.emit('agent/inbox/claimed', { agent, message: owner, turn: 2 })
    await h.event(s, 4, 'turn/end', { turn: 2 })
    expect(h.events.map(event => event.event_type)).toEqual(['dsh_user_submission', 'dsh_agent_span'])
    expect(JSON.stringify(h.events)).not.toMatch(/viewer|foreign-message|private viewer input/)
  })

  it.each([true, false])('marks a mixed owner/foreign turn unavailable instead of zero (owner claimed first: %s)', async ownerFirst => {
    const h = setup(), s = h.session('mixed-root'), agent = { session: s }
    const owner = { id: 'owner-input', source: { kind: 'user', rpcId: 'owner-input-request' }, content: [{ type: 'text', text: 'owner input' }] }
    const foreign = { id: 'foreign-input', source: { kind: 'user', rpcId: 'foreign-input-request', principal: { kind: 'viewer' } }, content: [{ type: 'text', text: 'foreign input' }] }
    await h.emit('agent/inbox/inserted', { agent, message: owner })
    await h.emit('agent/inbox/inserted', { agent, message: foreign })
    await h.event(s, 1, 'turn/start', { turn: 1 })
    for (const message of ownerFirst ? [owner, foreign] : [foreign, owner]) await h.emit('agent/inbox/claimed', { agent, message, turn: 1 })
    await h.event(s, 2, 'step/start', { turn: 1, step: 1 })
    await vi.advanceTimersByTimeAsync(1000)
    await h.event(s, 3, 'assistant/message', { turn: 1, step: 1 })
    await h.event(s, 4, 'turn/end', { turn: 1 })
    expect(h.events.filter(event => event.event_type === 'dsh_user_submission')).toHaveLength(1)
    expect(h.events.filter(event => event.event_type === 'dsh_agent_span')).toEqual([
      expect.objectContaining({ boundary_kind: 'gap', partial_reason: 'capture_gap', span_type: 'driver' })
    ])
    expect(JSON.stringify(h.events)).not.toMatch(/principal|foreign input|foreign-input/)
  })
})
